"""Iteration 3 targeted tests: Pronunciation lexicon, Breeze TATA sync continuation, realtime sessions & cloud WS, RFC 5987 exports & deletes."""

from __future__ import annotations

from pathlib import Path
from urllib.parse import quote

from fastapi.testclient import TestClient
import pytest

from tts_api.adapters.breeze_tts2 import BreezeTts2Adapter
from tts_api.config import get_settings
from tts_api.enhancement import get_audio_enhancement_store
from tts_api.main import create_app
from tts_api.schemas import (
    AudioEnhancementBackend,
    AudioEnhancementJobInfo,
    AudioEnhancementJobStatus,
    AudioEnhancementPreset,
    SpeechRequest,
    TranscriptionBackend,
    TranscriptionJobInfo,
    TranscriptionJobStatus,
    TranscriptionOutputFormat,
    TranscriptionSegment,
)
from tts_api.transcription import get_transcription_store


def _configure_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "app-settings.json"))
    monkeypatch.setenv("OPEN_TTS_VOICE_LIBRARY_FILE", str(tmp_path / "config" / "voices.json"))
    monkeypatch.setenv("OPEN_TTS_VOICE_ASSET_DIR", str(tmp_path / "voices"))
    monkeypatch.setenv("OPEN_TTS_TRANSCRIPTION_JOBS_FILE", str(tmp_path / "transcriptions" / "jobs.json"))
    monkeypatch.setenv("OPEN_TTS_TRANSCRIPTION_INPUT_DIR", str(tmp_path / "transcriptions" / "inputs"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_ENHANCEMENT_JOBS_FILE", str(tmp_path / "enhancements" / "jobs.json"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_ENHANCEMENT_INPUT_DIR", str(tmp_path / "enhancements" / "inputs"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_SEPARATION_ROOT", str(tmp_path / "separations"))
    monkeypatch.setenv("OPEN_TTS_DOUBAO_DATA_DIR", str(tmp_path / "doubao-data"))
    get_settings.cache_clear()
    return get_settings()


def test_lexicon_crud_preview_and_project_override(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _configure_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    # Invalid regex rejected with 422
    bad = client.post("/v1/lexicon", json={"pattern": "[unclosed", "replacement": "x", "is_regex": True})
    assert bad.status_code == 422

    # Create global plain rule, engine-specific rule, regex rule, and project override
    r1 = client.post("/v1/lexicon", json={"pattern": "OpenTTS", "replacement": "欧朋语音", "engines": ["all"]})
    assert r1.status_code == 201
    r1_id = r1.json()["id"]

    r2 = client.post("/v1/lexicon", json={"pattern": "API", "replacement": "诶皮艾", "engines": ["breeze_tts2"]})
    assert r2.status_code == 201

    r3 = client.post(
        "/v1/lexicon",
        json={"pattern": r"v(\d+)\.(\d+)", "replacement": r"版本\1点\2", "is_regex": True, "engines": ["all"]},
    )
    assert r3.status_code == 201

    r4 = client.post(
        "/v1/lexicon",
        json={"pattern": "OpenTTS", "replacement": "专属工作台", "project_id": "proj-alpha", "engines": ["all"]},
    )
    assert r4.status_code == 201

    # Preview for voxcpm2 (no project): r1 & r3 apply, r2 (breeze-only) does NOT
    p1 = client.post("/v1/lexicon/preview", json={"text": "OpenTTS API v2.5", "engine": "voxcpm2"})
    assert p1.status_code == 200
    assert p1.json()["transformed"] == "欧朋语音 API 版本2点5"

    # Preview for breeze_tts2 with project override: r4 beats r1, r2 applies, r3 applies
    p2 = client.post(
        "/v1/lexicon/preview",
        json={"text": "OpenTTS API v2.5", "engine": "breeze_tts2", "project_id": "proj-alpha"},
    )
    assert p2.status_code == 200
    assert p2.json()["transformed"] == "专属工作台 诶皮艾 版本2点5"

    # Toggle disable & delete
    upd = client.patch(f"/v1/lexicon/{r1_id}", json={"enabled": False})
    assert upd.status_code == 200 and upd.json()["enabled"] is False
    p3 = client.post("/v1/lexicon/preview", json={"text": "OpenTTS", "engine": "voxcpm2"})
    assert p3.json()["transformed"] == "OpenTTS"

    rem = client.delete(f"/v1/lexicon/{r1_id}")
    assert rem.status_code == 200 and rem.json()["deleted"] is True


def test_lexicon_applied_in_speech_synthesis(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _configure_env(monkeypatch, tmp_path)
    captured: list[str] = []

    from tts_api.adapters.mock import MockTtsAdapter

    orig_synth = MockTtsAdapter.synthesize

    def spy_synth(self, req: SpeechRequest):
        captured.append(req.input)
        return orig_synth(self, req)

    monkeypatch.setattr(MockTtsAdapter, "synthesize", spy_synth)
    client = TestClient(create_app())

    client.post("/v1/lexicon", json={"pattern": "重(chong)", "replacement": "虫", "engines": ["all"]})
    resp = client.post("/v1/audio/speech", json={"model": "mock-tts", "input": "这是一个重(chong)复测试"})
    assert resp.status_code == 200, resp.text
    assert captured == ["这是一个虫复测试"]


def test_breeze_adapter_forwards_continuation_and_sampling(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    settings = _configure_env(monkeypatch, tmp_path)
    sent_fields: dict[str, str] = {}

    class _FakeResp:
        status_code = 200

        def __init__(self):
            # Minimal valid 0.1s 24kHz mono WAV
            import io, wave
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(24000)
                wf.writeframes(b"\x00\x00" * 2400)
            self.content = buf.getvalue()

        def raise_for_status(self):
            return None

    class _FakeHttp:
        def post(self, url, files=None, timeout=None):
            assert url.endswith("/tts")
            for k, v in (files or {}).items():
                if isinstance(v, tuple) and v[0] is None:
                    sent_fields[k] = str(v[1])
            return _FakeResp()

    adapter = BreezeTts2Adapter(settings=settings, http_client=_FakeHttp(), service_manager=None)
    res = adapter.synthesize(
        SpeechRequest(
            model="breeze_tts2",
            input="续接测试文本",
            session_id="batch-p1-narrator",
            continuation=True,
            seed=42,
            temperature=0.65,
            top_p=0.85,
            top_k=30,
        )
    )
    assert Path(res.file_path).is_file()
    assert sent_fields["session_id"] == "batch-p1-narrator"
    assert sent_fields["continuation"] == "true"
    assert sent_fields["seed"] == "42"
    assert sent_fields["temperature"] == "0.65"
    assert sent_fields["top_p"] == "0.85"
    assert sent_fields["top_k"] == "30"


def test_realtime_sessions_crud_and_export(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _configure_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    saved = client.post(
        "/v1/realtime/sessions",
        json={
            "title": "晚间语音复盘",
            "mode": "cloud",
            "engine": "doubao-web",
            "voice_name": "温柔桃子",
            "messages": [
                {"role": "user", "text": "帮我总结一下今天的进度"},
                {"role": "assistant", "text": "今天完成了跨工作台流转与自动闪避混音。"},
            ],
        },
    )
    assert saved.status_code == 200, saved.text
    sid = saved.json()["id"]

    listed = client.get("/v1/realtime/sessions?mode=cloud")
    assert listed.status_code == 200
    assert any(item["id"] == sid for item in listed.json())

    md = client.get(f"/v1/realtime/sessions/{sid}/export?format=md")
    assert md.status_code == 200
    assert "# 晚间语音复盘" in md.text
    assert quote("晚间语音复盘.md", safe="") in md.headers["content-disposition"]

    txt = client.get(f"/v1/realtime/sessions/{sid}/export?format=txt")
    assert txt.status_code == 200
    assert "[温柔桃子]" in txt.text

    deleted = client.delete(f"/v1/realtime/sessions/{sid}")
    assert deleted.status_code == 200 and deleted.json()["deleted"] is True


def test_realtime_ws_supports_doubao_web_engine(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _configure_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    with client.websocket_connect("/v1/realtime") as ws:
        ready = ws.receive_json()
        assert ready["type"] == "server.ready"
        assert "doubao-web" in ready["capabilities"]["tts_engines"]

        ws.send_json(
            {
                "type": "session.configure",
                "llm_base_url": "http://127.0.0.1:11434/v1",
                "llm_model": "qwen2.5:7b",
                "tts_engine": "doubao-web",
                "voice_id": "zh_female_taozi",
            }
        )
        session_ready = ws.receive_json()
        assert session_ready["type"] == "session.ready"
        assert session_ready["tts_engine"] == "doubao-web"


def test_transcription_rfc5987_export_and_delete_endpoints(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    settings = _configure_env(monkeypatch, tmp_path)
    client = TestClient(create_app())

    # Seed a completed transcription job with Chinese filename
    t_store = get_transcription_store(settings)
    src_file = settings.transcription_input_dir / "inp123.wav"
    src_file.parent.mkdir(parents=True, exist_ok=True)
    src_file.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00")
    t_job = TranscriptionJobInfo(
        id="tr-chinese-1",
        status=TranscriptionJobStatus.completed,
        input_id="inp123",
        source_file_name="访谈录音第一期.wav",
        source_file_size_bytes=44,
        backend=TranscriptionBackend.sensevoice,
        output_format=TranscriptionOutputFormat.srt,
        language="zh",
        text="大家好，欢迎收听本期节目。",
        segments=[TranscriptionSegment(id="seg-1", start_seconds=0.0, end_seconds=2.5, text="大家好，欢迎收听本期节目。")],
    )
    t_store._save_job(t_job)

    txt_res = client.get("/v1/transcriptions/tr-chinese-1/export.txt")
    assert txt_res.status_code == 200
    assert quote("访谈录音第一期.txt", safe="") in txt_res.headers["content-disposition"]

    srt_res = client.get("/v1/transcriptions/tr-chinese-1/export.srt")
    assert srt_res.status_code == 200
    assert quote("访谈录音第一期.srt", safe="") in srt_res.headers["content-disposition"]

    src_res = client.get("/v1/transcriptions/tr-chinese-1/source")
    assert src_res.status_code == 200

    del_t = client.delete("/v1/transcriptions/tr-chinese-1")
    assert del_t.status_code == 200 and del_t.json()["deleted"] is True

    # Enhancement delete & source check
    e_store = get_audio_enhancement_store(settings)
    e_src = settings.audio_enhancement_input_dir / "enh123.wav"
    e_src.parent.mkdir(parents=True, exist_ok=True)
    e_src.write_bytes(src_file.read_bytes())
    e_job = AudioEnhancementJobInfo(
        id="enh-1",
        status=AudioEnhancementJobStatus.completed,
        input_id="enh123",
        source_file_name="干声素材.wav",
        source_file_size_bytes=44,
        backends=[AudioEnhancementBackend.deepfilternet3],
        preset=AudioEnhancementPreset.light,
    )
    e_store._save_job(e_job)
    assert client.get("/v1/audio-enhancements/enh-1/source").status_code == 200
    assert client.delete("/v1/audio-enhancements/enh-1").status_code == 200
    assert client.delete("/v1/audio-separations/nonexistent").status_code == 404
