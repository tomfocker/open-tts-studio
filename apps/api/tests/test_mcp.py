from pathlib import Path
import json

from fastapi.testclient import TestClient

from tts_api.audio import write_sine_wav
from tts_api.config import get_settings
from tts_api.main import create_app
from tts_api.routes import mcp as mcp_routes
from tts_api.schemas import SpeechResult


def _build_client(tmp_path: Path, monkeypatch, *, api_key: str | None = None) -> TestClient:
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_TASKS_FILE", str(tmp_path / "config" / "tasks.json"))
    monkeypatch.setenv("OPEN_TTS_TASK_LOG_DIR", str(tmp_path / "logs" / "tasks"))
    monkeypatch.setenv("OPEN_TTS_VOICE_LIBRARY_FILE", str(tmp_path / "config" / "voices.json"))
    monkeypatch.setenv("OPEN_TTS_VOICE_ASSET_DIR", str(tmp_path / "voices"))
    monkeypatch.setenv("OPEN_TTS_DOUBAO_COOKIE_FILE", str(tmp_path / "config" / "doubao-cookies.json"))
    monkeypatch.setenv("OPEN_TTS_TRANSCRIPTION_INPUT_DIR", str(tmp_path / "transcriptions" / "inputs"))
    monkeypatch.setenv("OPEN_TTS_TRANSCRIPTION_JOBS_FILE", str(tmp_path / "transcriptions" / "jobs.json"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_ENHANCEMENT_INPUT_DIR", str(tmp_path / "enhancements" / "inputs"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_ENHANCEMENT_JOBS_FILE", str(tmp_path / "enhancements" / "jobs.json"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_SEPARATION_ROOT", str(tmp_path / "separations"))
    if api_key is not None:
        monkeypatch.setenv("OPEN_TTS_API_KEY", api_key)
    else:
        monkeypatch.delenv("OPEN_TTS_API_KEY", raising=False)
    get_settings.cache_clear()
    return TestClient(create_app())


def _rpc(client: TestClient, method: str, params: dict | None = None, *, req_id: int | None = 1, headers: dict | None = None):
    body: dict = {"jsonrpc": "2.0", "method": method}
    if req_id is not None:
        body["id"] = req_id
    if params is not None:
        body["params"] = params
    return client.post("/mcp/", json=body, headers=headers or {})


def test_mcp_discovery_initialize_and_protocol_handshake(tmp_path: Path, monkeypatch):
    client = _build_client(tmp_path, monkeypatch)

    discovery = client.get("/mcp/")
    assert discovery.status_code == 200
    assert discovery.json()["server"] == "open-tts-studio"
    assert "generate_speech" in discovery.json()["tools"]

    init = _rpc(client, "initialize", {"protocolVersion": "2025-03-26", "clientInfo": {"name": "test"}})
    assert init.status_code == 200
    assert init.headers.get("mcp-session-id")
    result = init.json()["result"]
    assert result["protocolVersion"] == "2025-03-26"
    assert result["serverInfo"]["name"] == "open-tts-studio"
    assert "tools" in result["capabilities"]
    assert "resources" in result["capabilities"]

    notified = _rpc(client, "notifications/initialized", {}, req_id=None)
    assert notified.status_code == 202

    ping = _rpc(client, "ping")
    assert ping.status_code == 200
    assert ping.json()["result"] == {}

    unknown = _rpc(client, "no/such/method")
    assert unknown.status_code == 200
    assert unknown.json()["error"]["code"] == -32601

    assert client.delete("/mcp/").status_code == 204


def test_mcp_lists_tools_models_voices_and_resources_safely(tmp_path: Path, monkeypatch):
    client = _build_client(tmp_path, monkeypatch)
    ref_wav = tmp_path / "secret-source.wav"
    write_sine_wav(ref_wav, duration_seconds=0.3)

    # Seed one authorized and one pending voice in the library.
    client.post(
        "/v1/tts/voices",
        json={
            "name": "已授权旁白",
            "reference_audio": str(ref_wav),
            "reference_text": "你好世界",
            "authorization_status": "authorized",
        },
    )
    client.post(
        "/v1/tts/voices",
        json={
            "name": "未授权样例",
            "reference_audio": str(ref_wav),
            "authorization_status": "pending",
        },
    )

    tools = _rpc(client, "tools/list").json()["result"]["tools"]
    names = {item["name"] for item in tools}
    assert {
        "check_health",
        "list_models",
        "list_voices",
        "generate_speech",
        "get_job_status",
        "get_alignment",
        "transcribe_media",
        "enhance_audio",
        "separate_audio",
    } <= names

    health_call = _rpc(client, "tools/call", {"name": "check_health", "arguments": {}}).json()["result"]
    assert health_call["isError"] is False
    assert health_call["structuredContent"]["status"] == "ok"

    models_call = _rpc(client, "tools/call", {"name": "list_models", "arguments": {}}).json()["result"]
    model_ids = {item["id"] for item in models_call["structuredContent"]["models"]}
    assert "doubao-web" in model_ids
    assert "mock-tts" not in model_ids

    voices_call = _rpc(client, "tools/call", {"name": "list_voices", "arguments": {"provider": "all"}}).json()["result"]
    local_voices = voices_call["structuredContent"]["local_voices"]
    assert any(v["name"] == "已授权旁白" for v in local_voices)
    assert all(v["name"] != "未授权样例" for v in local_voices)
    # Must never leak raw file paths in MCP voice listings.
    raw_text = voices_call["content"][0]["text"]
    assert "secret-source.wav" not in raw_text
    assert len(voices_call["structuredContent"]["doubao_voices"]) == 29

    resources = _rpc(client, "resources/list").json()["result"]["resources"]
    assert {item["uri"] for item in resources} == {"opentts://status", "opentts://models", "opentts://voices"}
    read_models = _rpc(client, "resources/read", {"uri": "opentts://models"}).json()["result"]["contents"][0]
    assert read_models["mimeType"] == "application/json"
    assert "models" in json.loads(read_models["text"])


def test_mcp_generate_speech_sync_async_and_authorized_voice_routing(tmp_path: Path, monkeypatch):
    client = _build_client(tmp_path, monkeypatch)
    ref_wav = tmp_path / "narrator.wav"
    write_sine_wav(ref_wav, duration_seconds=0.3)

    auth_voice = client.post(
        "/v1/tts/voices",
        json={
            "name": "授权主讲",
            "reference_audio": str(ref_wav),
            "reference_text": "参考文本",
            "authorization_status": "authorized",
        },
    ).json()
    pending_voice = client.post(
        "/v1/tts/voices",
        json={
            "name": "未授权角色",
            "reference_audio": str(ref_wav),
            "authorization_status": "pending",
        },
    ).json()

    # Sync generation with mock-tts
    sync_call = _rpc(
        client,
        "tools/call",
        {"name": "generate_speech", "arguments": {"model": "mock-tts", "input": "你好 MCP"}},
    ).json()["result"]
    assert sync_call["isError"] is False
    data = sync_call["structuredContent"]
    assert data["mode"] == "sync"
    assert data["audio_url"].endswith(".wav")
    assert data["duration_seconds"] > 0

    # Refuses unauthorized local voice role
    blocked = _rpc(
        client,
        "tools/call",
        {"name": "generate_speech", "arguments": {"model": "voxcpm2", "input": "测试", "voice": pending_voice["id"]}},
    ).json()["result"]
    assert blocked["isError"] is True
    assert "尚未获得授权" in blocked["content"][0]["text"]

    # Authorized voice routes reference_audio in memory without exposing voice field to VoxCPM2
    captured = {}

    def fake_synth(speech_request, progress_reporter=None):
        captured["request"] = speech_request
        out = tmp_path / "outputs" / "vox.wav"
        out.parent.mkdir(parents=True, exist_ok=True)
        write_sine_wav(out, duration_seconds=0.5)
        return SpeechResult(
            audio_url="/outputs/vox.wav",
            file_path=str(out),
            model=speech_request.model,
            sample_rate=24000,
            duration_seconds=0.5,
        )

    monkeypatch.setattr(mcp_routes, "synthesize_with_registered_adapter", fake_synth)
    routed = _rpc(
        client,
        "tools/call",
        {"name": "generate_speech", "arguments": {"model": "voxcpm2", "input": "你好克隆", "voice": auth_voice["id"]}},
    ).json()["result"]
    assert routed["isError"] is False
    assert routed["structuredContent"]["voice_routing"] == "managed_reference_in_memory"
    assert captured["request"].voice is None
    assert captured["request"].reference_audio is not None
    assert captured["request"].reference_text == "参考文本"

    # Async speech job + job status query
    async_call = _rpc(
        client,
        "tools/call",
        {"name": "generate_speech", "arguments": {"model": "mock-tts", "input": "异步任务", "async_job": True}},
    ).json()["result"]
    assert async_call["isError"] is False
    job_id = async_call["structuredContent"]["job_id"]
    status_call = _rpc(
        client,
        "tools/call",
        {"name": "get_job_status", "arguments": {"kind": "speech", "job_id": job_id}},
    ).json()["result"]
    assert status_call["isError"] is False
    assert status_call["structuredContent"]["id"] == job_id


def test_mcp_stages_local_media_for_transcription_enhancement_and_separation(tmp_path: Path, monkeypatch):
    client = _build_client(tmp_path, monkeypatch)
    sample = tmp_path / "sample-clip.wav"
    write_sine_wav(sample, duration_seconds=0.2)

    # Stub enqueuing so tests verify staging & contract without running heavy external ML workers.
    class FakeRunner:
        def __init__(self, prefix: str):
            self.prefix = prefix
            self.requests = []

        def enqueue(self, req):
            self.requests.append(req)
            from types import SimpleNamespace

            class StubJob:
                def __init__(self, job_id: str, payload: dict):
                    self.id = job_id
                    self.status = SimpleNamespace(value="queued")
                    self.output_format = getattr(req, "output_format", None)
                    self._payload = payload

                def model_dump(self, **_kwargs):
                    return {"id": self.id, "status": "queued", **self._payload}

            return StubJob(f"{self.prefix}-1", req.model_dump(mode="json"))

    tr_runner = FakeRunner("tr")
    en_runner = FakeRunner("en")
    sp_runner = FakeRunner("sp")
    monkeypatch.setattr(mcp_routes, "get_transcription_runner", lambda: tr_runner)
    monkeypatch.setattr(mcp_routes, "get_audio_enhancement_runner", lambda: en_runner)
    monkeypatch.setattr(mcp_routes, "get_audio_separation_runner", lambda: sp_runner)

    tr = _rpc(
        client,
        "tools/call",
        {"name": "transcribe_media", "arguments": {"file_path": str(sample), "backend": "qwen3", "output_format": "srt"}},
    ).json()["result"]
    assert tr["isError"] is False
    assert tr["structuredContent"]["source_file_name"] == "sample-clip.wav"
    assert (tmp_path / "transcriptions" / "inputs" / f"{tr_runner.requests[0].input_id}.wav").is_file()

    en = _rpc(
        client,
        "tools/call",
        {"name": "enhance_audio", "arguments": {"file_path": str(sample), "backends": ["deepfilternet3"], "preset": "standard"}},
    ).json()["result"]
    assert en["isError"] is False
    assert (tmp_path / "enhancements" / "inputs" / f"{en_runner.requests[0].input_id}.wav").is_file()

    sp = _rpc(
        client,
        "tools/call",
        {"name": "separate_audio", "arguments": {"file_path": str(sample), "model": "mdx-vocals"}},
    ).json()["result"]
    assert sp["isError"] is False
    assert (tmp_path / "separations" / "inputs" / f"{sp_runner.requests[0].input_id}.wav").is_file()


def test_mcp_respects_optional_api_key(tmp_path: Path, monkeypatch):
    client = _build_client(tmp_path, monkeypatch, api_key="top-secret-key")

    denied = _rpc(client, "ping")
    assert denied.status_code == 401

    allowed = _rpc(client, "ping", headers={"Authorization": "Bearer top-secret-key"})
    assert allowed.status_code == 200
    assert allowed.json()["result"] == {}
