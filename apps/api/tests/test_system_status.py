from fastapi.testclient import TestClient

from tts_api import runtime_memory
from tts_api.config import Settings, get_settings
from tts_api.main import app, create_app


def test_system_status_returns_resource_and_worker_state():
    client = TestClient(app)

    response = client.get("/v1/system/status")

    assert response.status_code == 200
    body = response.json()
    assert body["api"]["status"] == "ok"
    assert "uptime_seconds" in body["api"]
    assert "cpu_percent" in body["system"]
    assert "memory_percent" in body["system"]
    assert "gpu" in body
    assert "indextts2" in body["workers"]
    assert "loaded" in body["workers"]["indextts2"]
    assert "idle_timeout_seconds" in body["workers"]["indextts2"]
    assert "breeze_tts2" in body["workers"]
    assert "loaded" in body["workers"]["breeze_tts2"]
    assert "api_base" in body["workers"]["breeze_tts2"]
    assert "gptsovits" not in body["workers"]
    assert "model_instances" in body
    assert "breeze_tts2" in body["model_instances"]
    assert "status" in body["model_instances"]["breeze_tts2"]
    assert "enabled" in body["model_instances"]["breeze_tts2"]
    assert "gptsovits" not in body["model_instances"]


def test_system_status_worker_roots_use_active_model_instance_paths(tmp_path, monkeypatch):
    settings_file = tmp_path / "settings.json"
    old_breeze_root = tmp_path / "old-breeze"
    stable_breeze_root = tmp_path / "stable-breeze"
    old_breeze_root.mkdir()
    stable_breeze_root.mkdir()
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(settings_file))
    monkeypatch.setenv("OPEN_TTS_BREEZE_TTS2_ROOT", str(old_breeze_root))
    get_settings.cache_clear()
    client = TestClient(create_app())
    update_response = client.patch(
        "/v1/model-instances/breeze_tts2",
        json={"root_path": str(stable_breeze_root), "api_port": 8017},
    )
    assert update_response.status_code == 200

    response = client.get("/v1/system/status")

    assert response.status_code == 200
    body = response.json()
    assert body["workers"]["breeze_tts2"]["root"] == str(stable_breeze_root)
    assert body["workers"]["breeze_tts2"]["api_base"] == "http://127.0.0.1:8017"


def test_system_monitor_skips_optional_model_probes(monkeypatch):
    calls = []
    monkeypatch.setattr(runtime_memory, "get_indextts2_worker_status", lambda _settings: {"model": "indextts2"})
    monkeypatch.setattr(
        runtime_memory,
        "get_voxcpm2_status",
        lambda _settings: calls.append("voxcpm2") or {"model": "voxcpm2"},
    )
    monkeypatch.setattr(
        runtime_memory,
        "get_breeze_tts2_status",
        lambda _settings: calls.append("breeze_tts2") or {"model": "breeze_tts2"},
    )
    monkeypatch.setattr(
        runtime_memory,
        "get_sensevoice_status",
        lambda _settings: calls.append("sensevoice") or {"model": "sensevoice"},
    )

    workers = runtime_memory.runtime_workers(Settings())

    assert set(workers) == {"indextts2", "voxcpm2", "breeze_tts2", "sensevoice"}
    assert calls == ["voxcpm2", "breeze_tts2", "sensevoice"]
