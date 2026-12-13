import threading
from pathlib import Path

from fastapi.testclient import TestClient

from tts_api.config import get_settings
from tts_api.main import create_app
from tts_api.projects import BatchProjectRunner, BatchProjectStore
from tts_api.schemas import BatchProjectCreate, BatchSegmentDraft, SpeechResult


def make_result(request) -> SpeechResult:
    return SpeechResult(
        audio_url=f"/outputs/{request.input}.wav",
        file_path=f"D:/outputs/{request.input}.wav",
        model=request.model,
        sample_rate=24000,
        duration_seconds=0.5,
    )


def test_batch_project_runner_tracks_segment_results_and_retries(tmp_path: Path):
    store = BatchProjectStore(tmp_path / "projects.json")
    project = store.create(
        BatchProjectCreate(
            title="旁白草稿",
            model="mock-tts",
            segments=[BatchSegmentDraft(text="第一段"), BatchSegmentDraft(text="第二段")],
        )
    )
    attempts = {"第二段": 0}

    def synthesize(request):
        if request.input == "第二段" and attempts["第二段"] == 0:
            attempts["第二段"] += 1
            raise RuntimeError("temporary failure")
        return make_result(request)

    runner = BatchProjectRunner(store, synthesize)
    store.queue(project.id)
    first = runner.run_project(project.id)

    assert first.status == "failed"
    assert [segment.status for segment in first.segments] == ["succeeded", "failed"]
    assert first.segments[1].attempts == 1

    store.reset_failed(project.id)
    store.queue(project.id)
    retried = runner.run_project(project.id)

    assert retried.status == "completed"
    assert [segment.status for segment in retried.segments] == ["succeeded", "succeeded"]
    assert retried.segments[1].attempts == 2
    assert retried.segments[1].result is not None


def test_projects_api_persists_project_without_starting_tts(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    get_settings.cache_clear()
    client = TestClient(create_app())

    create_response = client.post(
        "/v1/projects",
        json={
            "title": "SRT 导入草稿",
            "model": "indextts2",
            "segments": [{"text": "第一句。"}, {"text": "第二句。"}],
        },
    )

    assert create_response.status_code == 200
    project = create_response.json()
    assert project["status"] == "draft"
    assert len(project["segments"]) == 2

    list_response = client.get("/v1/projects")

    assert list_response.status_code == 200
    assert list_response.json()[0]["id"] == project["id"]


def test_batch_project_forwards_doubao_voice_pitch_and_format(tmp_path: Path):
    store = BatchProjectStore(tmp_path / "projects.json")
    project = store.create(
        BatchProjectCreate(
            title="豆包批量旁白",
            model="doubao-web",
            segments=[BatchSegmentDraft(text="第一段")],
            voice="zh_female_wenroutaozi_uranus_bigtts",
            speed=1.15,
            pitch=3,
            response_format="mp3",
        )
    )
    requests = []

    def synthesize(request):
        requests.append(request)
        return make_result(request)

    runner = BatchProjectRunner(store, synthesize)
    store.queue(project.id)
    completed = runner.run_project(project.id)

    assert completed.status == "completed"
    assert len(requests) == 1
    assert requests[0].voice == "zh_female_wenroutaozi_uranus_bigtts"
    assert requests[0].speed == 1.15
    assert requests[0].pitch == 3
    assert requests[0].response_format == "mp3"


def test_batch_project_stops_after_current_segment_and_resumes_from_the_boundary(tmp_path: Path):
    store = BatchProjectStore(tmp_path / "projects.json")
    project = store.create(
        BatchProjectCreate(
            title="可安全停止的旁白",
            model="mock-tts",
            segments=[BatchSegmentDraft(text="第一段"), BatchSegmentDraft(text="第二段")],
        )
    )
    first_segment_started = threading.Event()
    allow_first_segment_to_finish = threading.Event()
    generated: list[str] = []

    def synthesize(request):
        generated.append(request.input)
        if request.input == "第一段":
            first_segment_started.set()
            if not allow_first_segment_to_finish.wait(timeout=2):
                raise RuntimeError("test did not release the active segment")
        return make_result(request)

    runner = BatchProjectRunner(store, synthesize)
    store.queue(project.id)
    worker = threading.Thread(target=runner.run_project, args=(project.id,))
    worker.start()
    assert first_segment_started.wait(timeout=1)

    stopping = runner.cancel(project.id)
    assert stopping.status == "cancelling"
    allow_first_segment_to_finish.set()
    worker.join(timeout=2)
    assert not worker.is_alive()

    cancelled = store.get(project.id)
    assert cancelled is not None
    assert cancelled.status == "cancelled"
    assert [segment.status for segment in cancelled.segments] == ["succeeded", "pending"]
    assert generated == ["第一段"]

    store.resume(project.id)
    resumed = runner.run_project(project.id)

    assert resumed.status == "completed"
    assert [segment.status for segment in resumed.segments] == ["succeeded", "succeeded"]
    assert generated == ["第一段", "第二段"]


def test_batch_project_restart_recovery_preserves_queued_work_and_marks_active_work_stopped(tmp_path: Path):
    store = BatchProjectStore(tmp_path / "projects.json")
    queued = store.create(
        BatchProjectCreate(title="等待恢复", model="mock-tts", segments=[BatchSegmentDraft(text="排队段落")])
    )
    interrupted = store.create(
        BatchProjectCreate(title="中断恢复", model="mock-tts", segments=[BatchSegmentDraft(text="运行段落")])
    )
    store.queue(queued.id)
    store.queue(interrupted.id)
    store.mark_running(interrupted.id)
    store.mark_segment_running(interrupted.id, interrupted.segments[0].id)

    queued_project_ids = store.recover_after_restart()

    recovered = store.get(interrupted.id)
    assert queued_project_ids == [queued.id]
    assert recovered is not None
    assert recovered.status == "cancelled"
    assert recovered.segments[0].status == "pending"


def _write_voiced_speaker_wav(
    path: Path,
    *,
    f0_hz: float,
    formants: tuple[tuple[float, float], ...],
    duration_sec: float = 2.0,
    sr: int = 24000,
    amplitude: float = 0.25,
    lead_silence_sec: float = 0.05,
    trail_silence_sec: float = 0.05,
) -> Path:
    import wave
    import numpy as np

    n_voiced = int(sr * duration_sec)
    t = np.arange(n_voiced, dtype=np.float64) / sr
    # Harmonic glottal pulse train shaped by formant resonances to emulate speaker timbre
    signal = np.zeros(n_voiced, dtype=np.float64)
    for k in range(1, 30):
        freq = f0_hz * k
        if freq >= sr * 0.45:
            break
        gain = 0.05
        for f_center, bw in formants:
            gain += 1.0 / (1.0 + ((freq - f_center) / bw) ** 2)
        # Gentle natural pitch micro-vibrato
        phase = 2.0 * np.pi * freq * t + 0.015 * np.sin(2.0 * np.pi * 5.0 * t)
        signal += (gain / (k ** 0.7)) * np.sin(phase)
    # Syllabic amplitude envelope
    env = 0.65 + 0.35 * np.sin(2.0 * np.pi * 3.5 * t)
    signal = signal * env
    rms = float(np.sqrt(np.mean(signal * signal) + 1e-12))
    signal = np.clip((signal / rms) * amplitude, -0.95, 0.95)

    lead = np.zeros(int(sr * lead_silence_sec), dtype=np.float64)
    trail = np.zeros(int(sr * trail_silence_sec), dtype=np.float64)
    full = np.concatenate([lead, signal, trail])
    pcm = np.clip(np.round(full * 32767.0), -32768, 32767).astype("<i2")

    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    return path


def test_batch_incremental_update_preserves_unedited_succeeded_segments(tmp_path: Path):
    from tts_api.schemas import BatchProjectUpdate

    store = BatchProjectStore(tmp_path / "projects.json")
    project = store.create(
        BatchProjectCreate(
            title="连续配音项目",
            model="mock-tts",
            segments=[
                BatchSegmentDraft(text="第一段完整旁白。"),
                BatchSegmentDraft(text="第二段需要改错别字。"),
                BatchSegmentDraft(text="第三段保持不动。"),
            ],
        )
    )
    runner = BatchProjectRunner(store, make_result)
    store.queue(project.id)
    done = runner.run_project(project.id)
    assert done.status == "completed"
    seg0_id, seg1_id, seg2_id = [s.id for s in done.segments]

    # Edit only segment #2 text -> segments #1 and #3 keep succeeded results!
    updated = store.update(
        project.id,
        BatchProjectUpdate(
            segments=[
                BatchSegmentDraft(id=seg0_id, text="第一段完整旁白。"),
                BatchSegmentDraft(id=seg1_id, text="第二段已修正文字。"),
                BatchSegmentDraft(id=seg2_id, text="第三段保持不动。"),
            ]
        ),
    )
    assert updated.status == "draft"
    assert [s.status for s in updated.segments] == ["succeeded", "pending", "succeeded"]
    assert updated.segments[0].result is not None
    assert updated.segments[1].result is None
    assert updated.segments[2].result is not None

    # Changing core synthesis parameter (e.g. speed) resets all segments
    reset_all = store.update(project.id, BatchProjectUpdate(speed=1.25))
    assert [s.status for s in reset_all.segments] == ["pending", "pending", "pending"]


def test_batch_timbre_consistency_detection_merge_srt_and_folder_export(tmp_path: Path, monkeypatch):
    import wave

    output_dir = tmp_path / "outputs"
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(output_dir))
    get_settings.cache_clear()

    # Speaker A (warm low voice, F0 ~145 Hz) vs Speaker B (bright high drifted voice, F0 ~310 Hz + loud)
    speaker_a_formants = ((500.0, 90.0), (1250.0, 140.0), (2450.0, 200.0))
    speaker_b_formants = ((820.0, 110.0), (2350.0, 170.0), (3600.0, 220.0))
    ref_wav = _write_voiced_speaker_wav(
        tmp_path / "ref.wav", f0_hz=145.0, formants=speaker_a_formants, duration_sec=2.2, amplitude=0.16
    )

    store = BatchProjectStore(tmp_path / "projects.json")
    project = store.create(
        BatchProjectCreate(
            title="音色检测实测项目",
            model="voxcpm2",
            reference_audio=str(ref_wav),
            segments=[
                BatchSegmentDraft(text="第一段正常旁白，声线温暖稳定，用来建立项目音色基准。"),
                BatchSegmentDraft(text="第二段延续同样声线，语速和响度保持自然连贯。"),
                BatchSegmentDraft(text="第三段发生严重音色漂移和音高跳变，应当被自动识别。"),
                BatchSegmentDraft(text="第四段恢复原有声线，完成整篇内容的自然收尾。"),
            ],
        )
    )

    call_idx = {"n": 0}

    def fake_synth(request):
        idx = call_idx["n"]
        call_idx["n"] += 1
        out_path = output_dir / f"seg-{idx + 1}.wav"
        if idx == 2:
            # Segment 3 intentionally drifts in timbre, pitch, and loudness
            _write_voiced_speaker_wav(
                out_path, f0_hz=310.0, formants=speaker_b_formants, duration_sec=2.1, amplitude=0.38
            )
        else:
            _write_voiced_speaker_wav(
                out_path,
                f0_hz=144.0 + idx * 1.5,
                formants=speaker_a_formants,
                duration_sec=2.0,
                amplitude=0.16,
            )
        return SpeechResult(
            audio_url=f"/outputs/{out_path.name}",
            file_path=str(out_path),
            model=request.model,
            sample_rate=24000,
            duration_seconds=2.0,
        )

    runner = BatchProjectRunner(store, fake_synth)
    store.queue(project.id)
    finished = runner.run_project(project.id)

    assert finished.status == "completed"
    assert finished.consistency_summary is not None
    assert finished.consistency_summary.checked_count == 4
    assert finished.consistency_summary.reference_checked is True
    assert finished.consistency_summary.drift_count >= 1
    assert finished.segments[2].consistency is not None
    assert finished.segments[2].consistency.status == "drift"
    assert finished.segments[2].id in finished.consistency_summary.flagged_segment_ids
    assert any("音高" in issue or "音色" in issue for issue in finished.segments[2].consistency.issues)
    assert finished.segments[0].consistency is not None
    assert finished.segments[0].consistency.status == "consistent"
    assert finished.segments[1].consistency is not None
    assert finished.segments[1].consistency.status == "consistent"

    # Test API endpoints: check-consistency, merge WAV + SRT, and export-folder
    client = TestClient(create_app())
    chk = client.post(f"/v1/projects/{project.id}/check-consistency")
    assert chk.status_code == 200
    assert chk.json()["consistency_summary"]["drift_count"] >= 1

    merge_resp = client.post(
        f"/v1/projects/{project.id}/merge",
        json={
            "pause_ms": 300,
            "normalize_loudness": True,
            "trim_silence": True,
            "output_format": "wav",
            "generate_srt": True,
        },
    )
    assert merge_resp.status_code == 200, merge_resp.text
    merged = merge_resp.json()
    merged_path = Path(merged["file_path"])
    srt_path = Path(merged["srt_path"])
    assert merged_path.is_file()
    assert srt_path.is_file()
    assert merged["segment_count"] == 4
    assert merged["duration_seconds"] > 7.5
    with wave.open(str(merged_path), "rb") as wf:
        assert wf.getnchannels() == 1
        assert wf.getsampwidth() == 2
        assert wf.getframerate() == 24000
    srt_text = srt_path.read_text(encoding="utf-8")
    assert "-->" in srt_text
    assert "第一段正常旁白" in srt_text

    # Merged master audio is streamable via /outputs/<filename>
    audio_resp = client.get(merged["audio_url"])
    assert audio_resp.status_code == 200
    assert audio_resp.content[:4] == b"RIFF"

    folder_resp = client.post(
        f"/v1/projects/{project.id}/export-folder",
        json={"include_merged": True, "pause_ms": 250, "output_format": "wav", "generate_srt": True},
    )
    assert folder_resp.status_code == 200, folder_resp.text
    folder = folder_resp.json()
    assert folder["segment_count"] == 4
    assert Path(folder["export_dir"]).is_dir()
    assert all(Path(p).is_file() for p in folder["files"])
    assert folder["merged_file_path"] and Path(folder["merged_file_path"]).is_file()
    assert folder["srt_path"] and Path(folder["srt_path"]).is_file()


def _build_minimal_epub_bytes() -> bytes:
    from io import BytesIO
    from zipfile import ZipFile

    buf = BytesIO()
    with ZipFile(buf, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip")
        zf.writestr(
            "META-INF/container.xml",
            '<?xml version="1.0"?>'
            '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>'
            "</container>",
        )
        zf.writestr(
            "OEBPS/content.opf",
            '<?xml version="1.0" encoding="utf-8"?>'
            '<package xmlns="http://www.idpf.org/2007/opf" version="2.0">'
            "<manifest>"
            '<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>'
            '<item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>'
            "</manifest>"
            '<spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>'
            "</package>",
        )
        zf.writestr(
            "OEBPS/ch1.xhtml",
            "<html><body><h1>第一章 启程</h1>"
            "<p>清晨的薄雾笼罩着老旧的火车站，铁轨在微光中泛着冷冽的银色，广播里正播报着早班列车的检票通知。</p>"
            "<p>主角拎起沉重的帆布包穿过检票口，心里盘算着这一趟远行将会彻底改变今后十年的命运轨迹。</p>"
            "</body></html>",
        )
        zf.writestr(
            "OEBPS/ch2.xhtml",
            "<html><body><h1>第二章 重逢</h1>"
            "<p>列车穿过漫长的隧道后豁然开朗，窗外出现连绵起伏的青山与错落有致的白墙黛瓦，阳光洒满整节车厢。</p>"
            "<p>月台尽头那位多年未见的老友正举着旧木牌向他招手，仿佛时间从未在两人之间留下隔阂。</p>"
            "</body></html>",
        )
    return buf.getvalue()


def test_import_gb18030_novel_txt_and_paginated_chapter_api(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    get_settings.cache_clear()
    client = TestClient(create_app())

    novel_text = (
        "第一章 初入山谷\n\n"
        "山谷深处常年云雾缭绕，沿着青石台阶一路向上，能听见山泉敲打石壁发出的清脆回响。"
        "旅人停下脚步整理行囊，准备在天黑之前赶到半山腰的旧客栈歇脚。\n\n"
        "第二章 客栈夜话\n\n"
        "客栈大堂里炭火烧得正旺，掌柜端来两碗热腾腾的姜汤，笑着说起十年前那场大雪封山的往事。"
        "窗外北风呼啸，屋内的灯影却晃得人心头格外安稳。\n\n"
        "第三章 拂晓出发\n\n"
        "天刚蒙蒙亮，院子里的公鸡便叫了起来，屋檐上挂着一排晶莹剔透的冰棱。"
        "推开木门望向远方，雪后的山脊在朝霞映照下闪耀着淡淡的金光。\n"
    )
    gb_bytes = novel_text.encode("gb18030")

    resp = client.post(
        "/v1/projects/import-file",
        files={"file": ("山谷行记.txt", gb_bytes, "text/plain")},
        data={
            "model": "voxcpm2",
            "split_preset": "paragraph_balanced",
            "include_chapter_heading": "true",
            "auto_reroll_drift": "true",
            "auto_run": "false",
        },
    )
    assert resp.status_code == 200, resp.text
    imported = resp.json()
    assert imported["encoding"] == "gb18030"
    assert imported["chapter_count"] == 3
    assert imported["segment_count"] == 3
    assert imported["truncated"] is False
    project_id = imported["project"]["id"]
    assert imported["project"]["title"] == "山谷行记"
    assert imported["project"]["source_file_name"] == "山谷行记.txt"
    assert len(imported["project"]["chapters"]) == 3

    summaries_resp = client.get("/v1/projects/summaries")
    assert summaries_resp.status_code == 200
    summaries = summaries_resp.json()
    assert len(summaries) == 1
    assert summaries[0]["id"] == project_id
    assert "segments" not in summaries[0]
    assert summaries[0]["chapter_count"] == 3

    page_ch2 = client.get(f"/v1/projects/{project_id}/segments", params={"chapter_index": 1, "offset": 0, "limit": 10})
    assert page_ch2.status_code == 200
    page_data = page_ch2.json()
    assert page_data["total_segments"] == 3
    assert page_data["filtered_total"] == 1
    seg_ch2 = page_data["segments"][0]
    assert "客栈夜话" in (seg_ch2["chapter_title"] or "")
    assert "姜汤" in seg_ch2["text"]

    patch_resp = client.patch(
        f"/v1/projects/{project_id}/segments/{seg_ch2['id']}",
        json={"text": "第二章 客栈夜话。\n客栈里炭火旺盛，掌柜端来了热茶，讲述起多年前的故事。"},
    )
    assert patch_resp.status_code == 200
    assert "热茶" in patch_resp.json()["text"]


def test_import_epub_novel_and_export_chapters_audiobook(tmp_path: Path, monkeypatch):
    import wave

    output_dir = tmp_path / "outputs"
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(output_dir))
    get_settings.cache_clear()

    client = TestClient(create_app())
    epub_bytes = _build_minimal_epub_bytes()
    resp = client.post(
        "/v1/projects/import-file",
        files={"file": ("列车奇旅.epub", epub_bytes, "application/epub+zip")},
        data={"model": "voxcpm2", "auto_run": "false"},
    )
    assert resp.status_code == 200, resp.text
    imported = resp.json()
    assert imported["encoding"] == "epub"
    assert imported["chapter_count"] == 2
    project_id = imported["project"]["id"]

    # Synthesize real WAV audio for every parsed EPUB segment
    speaker_formants = ((500.0, 90.0), (1250.0, 140.0), (2450.0, 200.0))
    store = BatchProjectStore(tmp_path / "projects.json")
    seq = {"n": 0}

    def fake_synth(request):
        seq["n"] += 1
        wav_path = output_dir / f"epub-seg-{seq['n']}.wav"
        _write_voiced_speaker_wav(wav_path, f0_hz=150.0, formants=speaker_formants, duration_sec=1.5, amplitude=0.18)
        return SpeechResult(
            audio_url=f"/outputs/{wav_path.name}",
            file_path=str(wav_path),
            model=request.model,
            sample_rate=24000,
            duration_seconds=1.5,
        )

    runner = BatchProjectRunner(store, fake_synth)
    store.queue(project_id)
    finished = runner.run_project(project_id)
    assert finished.status == "completed"

    # Export per-chapter audiobook (WAV + SRT, CI-safe without system ffmpeg)
    ch_resp = client.post(
        f"/v1/projects/{project_id}/export-chapters",
        json={
            "pause_ms": 250,
            "normalize_loudness": True,
            "trim_silence": True,
            "output_format": "wav",
            "generate_srt": True,
        },
    )
    assert ch_resp.status_code == 200, ch_resp.text
    exported = ch_resp.json()
    assert exported["chapter_count"] == 2
    assert Path(exported["export_dir"]).is_dir()
    for ch_item in exported["chapters"]:
        audio_p = Path(ch_item["file_path"])
        srt_p = Path(ch_item["srt_path"])
        assert audio_p.is_file()
        assert srt_p.is_file()
        with wave.open(str(audio_p), "rb") as wf:
            assert wf.getnchannels() == 1
            assert wf.getframerate() == 24000
        assert "-->" in srt_p.read_text(encoding="utf-8")

    # Single-chapter streaming merge
    single_ch = client.post(
        f"/v1/projects/{project_id}/merge",
        json={"output_format": "wav", "generate_srt": True, "chapter_index": 0},
    )
    assert single_ch.status_code == 200, single_ch.text
    assert Path(single_ch.json()["file_path"]).is_file()


def test_online_drift_auto_reroll_keeps_consistent_take_and_deletes_drifted_take(tmp_path: Path, monkeypatch):
    output_dir = tmp_path / "outputs"
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(output_dir))
    get_settings.cache_clear()

    speaker_a_formants = ((500.0, 90.0), (1250.0, 140.0), (2450.0, 200.0))
    speaker_b_formants = ((820.0, 110.0), (2350.0, 170.0), (3600.0, 220.0))
    ref_wav = _write_voiced_speaker_wav(
        tmp_path / "ref.wav", f0_hz=145.0, formants=speaker_a_formants, duration_sec=2.0, amplitude=0.16
    )

    store = BatchProjectStore(tmp_path / "projects.json")
    project = store.create(
        BatchProjectCreate(
            title="漂移自动重抽测试",
            model="voxcpm2",
            reference_audio=str(ref_wav),
            auto_reroll_drift=True,
            max_drift_rerolls=2,
            segments=[
                BatchSegmentDraft(text="第一段作为稳定基线，音色温暖清晰自然。"),
                BatchSegmentDraft(text="第二段首抽刻意发生音色漂移，应触发在线自动重抽并替换为一致版本。"),
            ],
        )
    )

    seg2_calls = {"n": 0}
    drifted_file = output_dir / "seg2-drift.wav"
    clean_file = output_dir / "seg2-clean.wav"

    def fake_synth(request):
        if "第一段" in request.input:
            p = output_dir / "seg1.wav"
            _write_voiced_speaker_wav(p, f0_hz=145.0, formants=speaker_a_formants, duration_sec=2.0, amplitude=0.16)
        else:
            seg2_calls["n"] += 1
            if seg2_calls["n"] == 1:
                p = drifted_file
                _write_voiced_speaker_wav(p, f0_hz=315.0, formants=speaker_b_formants, duration_sec=2.0, amplitude=0.38)
            else:
                p = clean_file
                _write_voiced_speaker_wav(p, f0_hz=146.0, formants=speaker_a_formants, duration_sec=2.0, amplitude=0.16)
        return SpeechResult(
            audio_url=f"/outputs/{p.name}",
            file_path=str(p),
            model=request.model,
            sample_rate=24000,
            duration_seconds=2.0,
        )

    runner = BatchProjectRunner(store, fake_synth, retry_backoff_seconds=(0.0, 0.0))
    store.queue(project.id)
    finished = runner.run_project(project.id)

    assert finished.status == "completed"
    assert seg2_calls["n"] == 2
    assert finished.segments[1].attempts == 2
    assert finished.segments[1].result is not None
    assert Path(finished.segments[1].result.file_path) == clean_file
    assert clean_file.is_file()
    assert not drifted_file.exists()
    assert finished.segments[1].consistency is not None
    assert finished.segments[1].consistency.status == "consistent"


def test_transient_retry_and_cloud_circuit_breaker(tmp_path: Path):
    store = BatchProjectStore(tmp_path / "projects.json")

    # Part A: transient failure recovers automatically when max_retries=2
    retry_proj = store.create(
        BatchProjectCreate(
            title="瞬时重试测试",
            model="voxcpm2",
            max_retries=2,
            segments=[BatchSegmentDraft(text="测试瞬时网络抖动自动重试。")],
        )
    )
    retry_calls = {"n": 0}

    def flaky_synth(request):
        retry_calls["n"] += 1
        if retry_calls["n"] < 3:
            raise RuntimeError("transient timeout")
        return make_result(request)

    runner_a = BatchProjectRunner(store, flaky_synth, retry_backoff_seconds=(0.0, 0.0))
    store.queue(retry_proj.id)
    done_a = runner_a.run_project(retry_proj.id)
    assert done_a.status == "completed"
    assert done_a.segments[0].attempts == 3

    # Part B: cloud 3-consecutive-failure circuit breaker auto-pauses cleanly
    cloud_proj = store.create(
        BatchProjectCreate(
            title="云端熔断保护测试",
            model="doubao-web",
            voice="zh_female_test",
            max_retries=0,
            segments=[BatchSegmentDraft(text=f"云端测试段落 {i}") for i in range(1, 6)],
        )
    )
    cloud_calls = {"n": 0}

    def always_fail_cloud(request):
        cloud_calls["n"] += 1
        raise RuntimeError("upstream 503 busy")

    runner_b = BatchProjectRunner(store, always_fail_cloud, retry_backoff_seconds=(0.0, 0.0))
    store.queue(cloud_proj.id)
    paused = runner_b.run_project(cloud_proj.id)

    assert paused.status == "cancelled"
    assert cloud_calls["n"] == 3
    assert paused.pause_reason and "3 次" in paused.pause_reason
    assert [seg.status for seg in paused.segments] == ["failed", "failed", "failed", "pending", "pending"]


def test_multi_role_drama_per_role_synthesis_timbre_isolation_incremental_recast_and_srt(tmp_path: Path, monkeypatch):
    from tts_api.schemas import BatchProjectUpdate, BatchRoleVoiceConfig

    output_dir = tmp_path / "outputs"
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(output_dir))
    get_settings.cache_clear()

    male_formants = ((480.0, 90.0), (1200.0, 140.0), (2400.0, 200.0))
    female_formants = ((780.0, 110.0), (2250.0, 170.0), (3500.0, 220.0))
    ref_male = _write_voiced_speaker_wav(tmp_path / "male_ref.wav", f0_hz=142.0, formants=male_formants, duration_sec=1.8, amplitude=0.18)
    ref_female = _write_voiced_speaker_wav(tmp_path / "female_ref.wav", f0_hz=285.0, formants=female_formants, duration_sec=1.8, amplitude=0.18)
    ref_female_alt = _write_voiced_speaker_wav(tmp_path / "female_alt.wav", f0_hz=260.0, formants=female_formants, duration_sec=1.8, amplitude=0.18)

    store = BatchProjectStore(tmp_path / "projects.json")
    project = store.create(
        BatchProjectCreate(
            title="深夜便利店",
            model="voxcpm2",
            project_mode="drama",
            roles=[
                BatchRoleVoiceConfig(role_name="林默", color="#3b82f6", reference_audio=str(ref_male), emotion="冷静"),
                BatchRoleVoiceConfig(role_name="苏晚", color="#ec4899", reference_audio=str(ref_female), emotion="神秘"),
            ],
            segments=[
                BatchSegmentDraft(text="这么晚了，你一直站在关东煮柜台前不冷吗？", speaker_name="林默", emotion="疑惑", pause_after_ms=250),
                BatchSegmentDraft(text="十年前的今天，你也问过我一模一样的话。", speaker_name="苏晚", emotion="轻笑", pause_after_ms=400),
                BatchSegmentDraft(text="十年前我还在外地念书，你肯定认错人了。", speaker_name="林默", pause_after_ms=220),
                BatchSegmentDraft(text="那你摸摸外套口袋里，是不是有一枚缺角的硬币？", speaker_name="苏晚", emotion="认真", pause_after_ms=350),
            ],
        )
    )

    seen_requests = []
    seq = {"n": 0}

    def drama_synth(request):
        seen_requests.append(request)
        seq["n"] += 1
        out_p = output_dir / f"drama-line-{seq['n']}.wav"
        if request.reference_audio == str(ref_female):
            _write_voiced_speaker_wav(out_p, f0_hz=286.0, formants=female_formants, duration_sec=1.6, amplitude=0.18)
        else:
            _write_voiced_speaker_wav(out_p, f0_hz=143.0, formants=male_formants, duration_sec=1.6, amplitude=0.18)
        return SpeechResult(
            audio_url=f"/outputs/{out_p.name}",
            file_path=str(out_p),
            model=request.model,
            sample_rate=24000,
            duration_seconds=1.6,
        )

    runner = BatchProjectRunner(store, drama_synth)
    store.queue(project.id)
    finished = runner.run_project(project.id)

    assert finished.status == "completed"
    # Verify per-role routing and per-line emotion fallback
    assert [r.reference_audio for r in seen_requests] == [str(ref_male), str(ref_female), str(ref_male), str(ref_female)]
    assert [r.emotion for r in seen_requests] == ["疑惑", "轻笑", "冷静", "认真"]

    # Alternating male (142Hz) and female (285Hz) must NOT false-flag timbre drift!
    assert finished.consistency_summary is not None
    assert finished.consistency_summary.checked_count == 4
    assert finished.consistency_summary.drift_count == 0
    assert all(seg.consistency and seg.consistency.status == "consistent" for seg in finished.segments)

    # Merge with include_speaker_in_srt=True
    client = TestClient(create_app())
    merge_resp = client.post(
        f"/v1/projects/{project.id}/merge",
        json={"output_format": "wav", "generate_srt": True, "include_speaker_in_srt": True, "pause_ms": 300},
    )
    assert merge_resp.status_code == 200, merge_resp.text
    srt_text = Path(merge_resp.json()["srt_path"]).read_text(encoding="utf-8")
    assert "[林默]" in srt_text
    assert "[苏晚]" in srt_text

    # Changing ONLY 苏晚's voice resets ONLY 苏晚's lines; 林默's lines stay succeeded!
    recast = store.update(
        project.id,
        BatchProjectUpdate(
            roles=[
                BatchRoleVoiceConfig(role_name="林默", color="#3b82f6", reference_audio=str(ref_male), emotion="冷静"),
                BatchRoleVoiceConfig(role_name="苏晚", color="#ec4899", reference_audio=str(ref_female_alt), emotion="神秘"),
            ]
        ),
    )
    assert [seg.status for seg in recast.segments] == ["succeeded", "pending", "succeeded", "pending"]


def test_llm_generate_drama_endpoint_json_and_plain_fallback(tmp_path: Path, monkeypatch):
    import json
    from tts_api.routes import llm as llm_routes

    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    get_settings.cache_clear()
    client = TestClient(create_app())

    # 1. Structured JSON output (including stripping accidental speaker prefix inside text)
    fake_json_reply = json.dumps(
        {
            "title": "时钟反转",
            "roles": [
                {"name": "旁白", "persona": "低沉克制", "suggested_emotion": "沉稳"},
                {"name": "林默", "persona": "冷静程序员", "suggested_emotion": "疑惑"},
            ],
            "lines": [
                {"speaker": "旁白", "emotion": "沉稳", "pause_after_ms": 400, "text": "午夜十二点，办公室只剩下一盏台灯。"},
                {"speaker": "林默", "emotion": "惊讶", "pause_after_ms": 250, "text": "林默：奇怪，这台旧电脑怎么自己开机了？"},
                {"speaker": "未知来电", "emotion": "急促", "pause_after_ms": 300, "text": "别关机，听我说完！"},
            ],
        },
        ensure_ascii=False,
    )
    monkeypatch.setattr(
        llm_routes,
        "chat_completion",
        lambda **kwargs: {"content": fake_json_reply, "model": "mock-drama-llm"},
    )

    resp = client.post(
        "/v1/llm/generate-drama",
        json={
            "base_url": "https://example.test/v1",
            "model": "mock-drama-llm",
            "api_key": "sk-test",
            "topic": "午夜办公室电脑突然自动开机",
            "genre": "悬疑反转",
            "line_count": 8,
            "include_narrator": True,
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["title"] == "时钟反转"
    assert [r["name"] for r in data["roles"]] == ["旁白", "林默", "未知来电"]
    assert data["lines"][1]["text"] == "奇怪，这台旧电脑怎么自己开机了？"

    # 2. Plain text fallback when model omits JSON wrapper
    plain_reply = "[旁白](温柔)：阳光洒在咖啡馆窗台上。\n小周（开心）：今天终于把大版本发完了！"
    monkeypatch.setattr(
        llm_routes,
        "chat_completion",
        lambda **kwargs: {"content": plain_reply, "model": "mock-drama-llm"},
    )
    resp2 = client.post(
        "/v1/llm/generate-drama",
        json={
            "base_url": "https://example.test/v1",
            "model": "mock-drama-llm",
            "topic": "发版庆祝",
        },
    )
    assert resp2.status_code == 200, resp2.text
    data2 = resp2.json()
    assert len(data2["lines"]) == 2
    assert data2["lines"][1]["speaker"] == "小周"
    assert data2["lines"][1]["emotion"] == "开心"



