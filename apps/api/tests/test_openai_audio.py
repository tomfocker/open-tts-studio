from pathlib import Path

from fastapi.testclient import TestClient

from tts_api.config import get_settings
from tts_api.main import create_app


def _client(tmp_path: Path, monkeypatch) -> TestClient:
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_TASKS_FILE", str(tmp_path / "tasks.json"))
    monkeypatch.setenv("OPEN_TTS_TASK_LOG_DIR", str(tmp_path / "task-logs"))
    get_settings.cache_clear()
    return TestClient(create_app())


def test_audio_speech_preserves_json_default_and_supports_binary_stream_modes(tmp_path: Path, monkeypatch):
    client = _client(tmp_path, monkeypatch)

    # 1. Default JSON contract stays unchanged for asset-hub and desktop callers.
    json_resp = client.post(
        "/v1/audio/speech",
        json={"model": "mock-tts", "input": "默认返回 JSON", "response_format": "wav"},
    )
    assert json_resp.status_code == 200
    assert json_resp.headers["content-type"].startswith("application/json")
    assert json_resp.json()["audio_url"].endswith(".wav")

    # 2. stream=True returns raw WAV audio stream with metadata headers.
    stream_resp = client.post(
        "/v1/audio/speech",
        json={"model": "mock-tts", "input": "流式返回 WAV", "response_format": "wav", "stream": True},
    )
    assert stream_resp.status_code == 200
    assert stream_resp.headers["content-type"].startswith("audio/wav")
    assert stream_resp.content[:4] == b"RIFF"
    assert stream_resp.headers["x-opentts-model"] == "mock-tts"
    assert stream_resp.headers["x-opentts-audio-url"].endswith(".wav")
    assert float(stream_resp.headers["x-opentts-duration-seconds"]) > 0

    # 3. Accept: audio/wav returns binary WAV bytes.
    accept_resp = client.post(
        "/v1/audio/speech",
        json={"model": "mock-tts", "input": "按 Accept 返回音频", "response_format": "wav"},
        headers={"Accept": "audio/wav"},
    )
    assert accept_resp.status_code == 200
    assert accept_resp.headers["content-type"].startswith("audio/wav")
    assert accept_resp.content[:4] == b"RIFF"

    # 4. ?raw_audio=true returns binary WAV bytes.
    query_resp = client.post(
        "/v1/audio/speech?raw_audio=true",
        json={"model": "mock-tts", "input": "查询参数返回音频", "response_format": "wav"},
    )
    assert query_resp.status_code == 200
    assert query_resp.headers["content-type"].startswith("audio/wav")
    assert query_resp.content[:4] == b"RIFF"


def test_strict_openai_endpoints_work_without_custom_headers(tmp_path: Path, monkeypatch):
    client = _client(tmp_path, monkeypatch)

    models_resp = client.get("/v1/openai/models")
    assert models_resp.status_code == 200
    body = models_resp.json()
    assert body["object"] == "list"
    assert any(item["id"] == "doubao-web" for item in body["data"])

    audio_resp = client.post(
        "/v1/openai/audio/speech",
        json={"model": "mock-tts", "input": "标准 OpenAI SDK 直连", "response_format": "wav"},
    )
    assert audio_resp.status_code == 200
    assert audio_resp.headers["content-type"].startswith("audio/wav")
    assert audio_resp.content[:4] == b"RIFF"
    assert int(audio_resp.headers["content-length"]) == len(audio_resp.content)
