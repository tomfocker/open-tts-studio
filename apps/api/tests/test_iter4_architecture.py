from __future__ import annotations

from io import BytesIO
import json
from pathlib import Path
import threading
import time
from zipfile import ZipFile

from fastapi.testclient import TestClient

from tts_api.batch_book import parse_batch_source_file
from tts_api.config import Settings, get_settings
from tts_api.main import create_app
from tts_api.model_provisioner import clean_model_provision_cache, list_provision_catalog
from tts_api.projects import BatchProjectRunner, BatchProjectStore
from tts_api.routes.doubao_books import _import_book
from tts_api.schemas import (
    BatchProjectCreate,
    BatchProjectStatus,
    BatchSegmentDraft,
    BatchSegmentStatus,
    SpeechRequest,
    SpeechResult,
)


def _make_epub_bytes() -> bytes:
    buf = BytesIO()
    with ZipFile(buf, "w") as zf:
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content/package.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>""",
        )
        zf.writestr(
            "OEBPS/content/package.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="ch1" href="../text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="../text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>""",
        )
        # Chapter 1 has a short first dialogue line with NO <h1> heading — must NOT be swallowed!
        zf.writestr(
            "OEBPS/text/ch1.xhtml",
            "<html><body><p>他笑了。</p><p>窗外的雨刚刚停歇，远山笼罩在一层薄雾之中。</p></body></html>",
        )
        # Chapter 2 has an explicit <h1> heading — title should be extracted cleanly.
        zf.writestr(
            "OEBPS/text/ch2.xhtml",
            "<html><body><h1>第二章 重逢</h1><p>街角的路灯悄然亮起，映出两个熟悉的身影。</p></body></html>",
        )
    return buf.getvalue()


def _make_docx_bytes() -> bytes:
    doc_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>第一章 开端</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>这是第一段完整的故事正文内容。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>第二章 转折</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>夜色渐深，故事迎来了意想不到的转折。</w:t></w:r>
    </w:p>
  </w:body>
</w:document>"""
    buf = BytesIO()
    with ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", doc_xml)
    return buf.getvalue()


def test_split_file_migration_and_corrupt_backup(tmp_path: Path) -> None:
    legacy_file = tmp_path / "projects.json"
    legacy_payload = {
        "projects": [
            {
                "id": "legacy-p1",
                "title": "旧版单体项目一",
                "model": "mock-tts",
                "segments": [{"id": "s1", "position": 1, "text": "旧正文一"}],
            },
            {
                "id": "legacy-p2",
                "title": "旧版单体项目二",
                "model": "mock-tts",
                "segments": [{"id": "s2", "position": 1, "text": "旧正文二"}],
            },
        ]
    }
    legacy_file.write_text(json.dumps(legacy_payload, ensure_ascii=False), encoding="utf-8")

    store = BatchProjectStore(legacy_file)
    summaries = store.list_summaries()
    assert {s.id for s in summaries} == {"legacy-p1", "legacy-p2"}
    assert (tmp_path / "projects-index.json").is_file()
    assert (tmp_path / "projects" / "legacy-p1.json").is_file()
    assert (tmp_path / "projects" / "legacy-p2.json").is_file()
    assert (tmp_path / "projects.json.migrated").is_file()
    assert not legacy_file.exists()

    # Corrupt one individual project file — must back up to .corrupt without breaking the other project
    p1_path = tmp_path / "projects" / "legacy-p1.json"
    p1_path.write_text("{broken-json", encoding="utf-8")
    assert store.get("legacy-p1") is None
    assert (tmp_path / "projects" / "legacy-p1.json.corrupt").is_file()
    p2 = store.get("legacy-p2")
    assert p2 is not None and p2.title == "旧版单体项目二"

    # Corrupt legacy projects.json on a fresh directory
    bad_legacy = tmp_path / "bad_store" / "projects.json"
    bad_legacy.parent.mkdir(parents=True)
    bad_legacy.write_text("{corrupt-monolith", encoding="utf-8")
    bad_store = BatchProjectStore(bad_legacy)
    assert bad_store.list_summaries() == []
    assert (bad_legacy.parent / "projects.json.corrupt").is_file()


def test_dual_queue_cloud_does_not_block_behind_local_gpu(tmp_path: Path) -> None:
    store = BatchProjectStore(tmp_path / "projects.json")
    local_proj = store.create(
        BatchProjectCreate(
            title="本地长任务",
            model="voxcpm2",
            segments=[BatchSegmentDraft(text="本地 GPU 段落")],
        )
    )
    cloud_proj = store.create(
        BatchProjectCreate(
            title="云端长任务",
            model="doubao-web",
            segments=[BatchSegmentDraft(text="云端豆包段落")],
        )
    )

    local_started = threading.Event()
    cloud_finished = threading.Event()

    def fake_synth(req: SpeechRequest) -> SpeechResult:
        if req.model == "voxcpm2":
            local_started.set()
            # Hold local GPU queue until cloud finishes (proves parallel non-blocking execution!)
            assert cloud_finished.wait(timeout=4.0), "Cloud queue was blocked behind local GPU queue!"
        else:
            cloud_finished.set()
        out = tmp_path / f"{req.model}.wav"
        out.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt ")
        return SpeechResult(
            model=req.model,
            file_path=str(out),
            audio_url=f"/outputs/{out.name}",
            sample_rate=24000,
            duration_seconds=1.0,
        )

    runner = BatchProjectRunner(store, fake_synth, retry_backoff_seconds=())
    runner.enqueue(local_proj.id)
    assert local_started.wait(timeout=2.0)
    runner.enqueue(cloud_proj.id)

    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        c = store.get(cloud_proj.id)
        l = store.get(local_proj.id)
        if c and l and c.status == BatchProjectStatus.completed and l.status == BatchProjectStatus.completed:
            break
        time.sleep(0.05)

    assert store.get(cloud_proj.id).status == BatchProjectStatus.completed
    assert store.get(local_proj.id).status == BatchProjectStatus.completed


def test_chapter_trial_run_voice_prompt_and_scoped_delete_files(tmp_path: Path, monkeypatch) -> None:
    out_dir = tmp_path / "outputs"
    out_dir.mkdir()
    outside_file = tmp_path / "precious_external.wav"
    outside_file.write_bytes(b"DO_NOT_DELETE")

    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(out_dir))
    monkeypatch.setenv("OPEN_TTS_CONFIG_DIR", str(tmp_path / "config"))

    captured_prompts: list[str | None] = []
    store = BatchProjectStore(tmp_path / "projects.json")

    def fake_synth(req: SpeechRequest) -> SpeechResult:
        captured_prompts.append(req.voice_prompt)
        target = out_dir / f"seg_{len(captured_prompts)}.wav"
        target.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt ")
        return SpeechResult(
            model=req.model,
            file_path=str(target),
            audio_url=f"/outputs/{target.name}",
            sample_rate=24000,
            duration_seconds=1.2,
        )

    project = store.create(
        BatchProjectCreate(
            title="分章试跑测试",
            model="voxcpm2",
            voice_prompt="沉稳温和的播音男声",
            segments=[
                BatchSegmentDraft(text="第一章第一段", chapter_index=0, chapter_title="第一章"),
                BatchSegmentDraft(text="第二章第一段", chapter_index=1, chapter_title="第二章"),
            ],
        )
    )
    runner = BatchProjectRunner(store, fake_synth, retry_backoff_seconds=())
    finished = runner.run_project(
        store.queue(project.id).id,
        chapter_indices=[0],
    )
    assert finished.status == BatchProjectStatus.draft
    assert finished.segments[0].status == BatchSegmentStatus.succeeded
    assert finished.segments[1].status == BatchSegmentStatus.pending
    assert captured_prompts == ["沉稳温和的播音男声"]

    created_managed_file = Path(finished.segments[0].result.file_path)
    assert created_managed_file.is_file()

    # Inject an external path on segment 1 to ensure delete_files refuses out-of-root paths
    store.mark_segment_succeeded(
        project.id,
        finished.segments[1].id,
        SpeechResult(
            model="voxcpm2",
            file_path=str(outside_file),
            audio_url="/outputs/fake.wav",
            sample_rate=24000,
            duration_seconds=1.0,
        ),
    )

    deleted_info = store.delete_terminal(project.id, delete_files=True, output_dir=out_dir)
    assert deleted_info["deleted_files"] == 1
    assert not created_managed_file.exists()
    assert outside_file.is_file()


def test_epub_relative_path_short_first_line_docx_and_drama_import(tmp_path: Path, monkeypatch) -> None:
    epub_bytes = _make_epub_bytes()
    parsed_epub = parse_batch_source_file(filename="novel.epub", data=epub_bytes)
    assert parsed_epub.encoding == "epub"
    assert parsed_epub.chapter_count == 2
    full_ch0 = " ".join(s.text for s in parsed_epub.segments if s.chapter_index == 0)
    assert "他笑了。" in full_ch0
    assert "窗外的雨刚刚停歇" in full_ch0
    ch1_segs = [s for s in parsed_epub.segments if s.chapter_index == 1]
    assert ch1_segs and ch1_segs[0].chapter_title == "第二章 重逢"

    # Shared fix in Doubao ebook importer too
    doubao_book = _import_book("novel.epub", epub_bytes)
    assert len(doubao_book["chaptersInfo"]) == 2
    assert "他笑了。" in doubao_book["chaptersInfo"][0]["content"]
    assert doubao_book["chaptersInfo"][1]["chapterTitle"] == "第二章 重逢"

    # Zero-dependency DOCX parsing
    docx_bytes = _make_docx_bytes()
    parsed_docx = parse_batch_source_file(filename="story.docx", data=docx_bytes)
    assert parsed_docx.encoding == "docx"
    assert parsed_docx.chapter_count == 2
    assert parsed_docx.segments[0].chapter_title == "第一章 开端"
    assert parsed_docx.segments[-1].chapter_title == "第二章 转折"

    # Multi-role drama script auto-detection via HTTP endpoint
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    monkeypatch.setenv("OPEN_TTS_CONFIG_DIR", str(tmp_path / "config"))
    get_settings.cache_clear()
    app = create_app()
    client = TestClient(app)

    script_text = (
        "林晚（温柔）：欢迎回家，路上冷不冷？\n"
        "沈舟（低沉）：外面下着小雨，还好带了伞。\n"
        "林晚：快进来喝杯热茶暖暖身子。\n"
        "旁白：窗外的灯光微微摇曳。\n"
    ).encode("utf-8")
    resp = client.post(
        "/v1/projects/import-file",
        files={"file": ("rainy_night.txt", script_text, "text/plain")},
        data={"model": "voxcpm2"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["project_mode"] == "drama"
    assert body["roles"] == ["林晚", "沈舟", "旁白"]
    detail = client.get(f"/v1/projects/{body['project']['id']}").json()
    assert detail["project_mode"] == "drama"
    assert detail["segments"][0]["speaker_name"] == "林晚"
    assert detail["segments"][0]["emotion"] == "温柔"
    assert detail["segments"][1]["speaker_name"] == "沈舟"
    assert detail["segments"][1]["emotion"] == "低沉"

    # Capability pre-validation: voice_prompt rejected on indextts2
    bad_resp = client.post(
        "/v1/projects",
        json={
            "title": "不合法参数",
            "model": "indextts2",
            "voice_prompt": "温暖男声",
            "segments": [{"text": "测试文本"}],
        },
    )
    assert bad_resp.status_code == 422


def test_audio_asset_rename_and_provision_cache_cleanup(tmp_path: Path, monkeypatch) -> None:
    out_dir = tmp_path / "outputs"
    out_dir.mkdir()
    sample = out_dir / "old_take.wav"
    sample.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt ")

    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(out_dir))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_JOBS_FILE", str(tmp_path / "jobs.json"))
    monkeypatch.setenv("OPEN_TTS_CONFIG_DIR", str(tmp_path / "config"))
    get_settings.cache_clear()

    app = create_app()
    client = TestClient(app)
    res = client.post("/v1/audio-assets/rename", json={"asset_id": "old_take.wav", "new_name": "final_hero"})
    assert res.status_code == 200, res.text
    assert res.json()["file_name"] == "final_hero.wav"
    assert (out_dir / "final_hero.wav").is_file()
    assert not sample.exists()

    # Path traversal blocked
    bad_res = client.post("/v1/audio-assets/rename", json={"asset_id": "../escape.wav", "new_name": "x.wav"})
    assert bad_res.status_code == 404

    # Model provision disk size & safe cache cleanup
    model_store = tmp_path / "models"
    vox_dir = model_store / "voxcpm2"
    (vox_dir / "weights").mkdir(parents=True)
    (vox_dir / "weights" / "model.safetensors").write_bytes(b"W" * 4096)
    (vox_dir / ".cache").mkdir()
    (vox_dir / ".cache" / "junk.bin").write_bytes(b"C" * 2048)
    (vox_dir / "partial.part").write_bytes(b"P" * 512)

    settings = Settings(
        storage_root=tmp_path,
        config_dir=tmp_path / "config",
        output_dir=out_dir,
        projects_file=tmp_path / "projects.json",
        jobs_file=tmp_path / "jobs.json",
        voxcpm2_root=vox_dir,
    )
    catalog = list_provision_catalog(settings, category="tts")
    vox_item = next(item for item in catalog if item.model_id == "voxcpm2")
    assert vox_item.installed_size_bytes is not None and vox_item.installed_size_bytes >= 4096 + 2048 + 512
    assert vox_item.cache_size_bytes == 2048 + 512

    cleaned = clean_model_provision_cache("voxcpm2", settings)
    assert cleaned["removed_count"] == 2
    assert cleaned["freed_bytes"] == 2048 + 512
    assert (vox_dir / "weights" / "model.safetensors").is_file()
    assert not (vox_dir / ".cache").exists()
    assert not (vox_dir / "partial.part").exists()
