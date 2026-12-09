import json
from pathlib import Path

from fastapi.testclient import TestClient

from tts_api.config import DEFAULT_BREEZE_TTS2_ROOT, DEFAULT_INDEXTTS2_ROOT, DEFAULT_VOXCPM2_ROOT, MODEL_STORE_ROOT, get_settings
from tts_api.main import create_app
from tts_api.transcription import get_transcription_runner


def make_settings_client(tmp_path: Path, monkeypatch):
    settings_file = tmp_path / "user-settings.json"
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(settings_file))
    monkeypatch.setenv("OPEN_TTS_MODEL_PACKAGES_FILE", str(tmp_path / "model-packages.json"))
    get_settings.cache_clear()
    return TestClient(create_app()), settings_file


def test_settings_endpoint_returns_runtime_defaults(tmp_path: Path, monkeypatch):
    client, settings_file = make_settings_client(tmp_path, monkeypatch)

    response = client.get("/v1/settings")

    assert response.status_code == 200
    body = response.json()
    assert body["api_host"] == "127.0.0.1"
    assert body["api_port"] == 8765
    assert body["model_store_root"] == str(MODEL_STORE_ROOT)
    assert body["indextts2_root"] == str(DEFAULT_INDEXTTS2_ROOT)
    assert body["voxcpm2_root"] == str(DEFAULT_VOXCPM2_ROOT)
    assert body["breeze_tts2_root"] == str(DEFAULT_BREEZE_TTS2_ROOT)
    assert "gptsovits_root" not in body
    assert body["indextts2_idle_timeout_seconds"] == 600
    assert body["local_api_idle_timeout_seconds"] == 600
    assert body["default_model_id"] == "indextts2"
    assert body["prewarm_default_model_on_startup"] is False
    assert body["settings_file"] == str(settings_file)
    assert "api_port" in body["restart_required_fields"]


def test_settings_migrate_legacy_doubao_default_to_local_model(tmp_path: Path, monkeypatch):
    client, settings_file = make_settings_client(tmp_path, monkeypatch)
    settings_file.write_text(
        '{"default_model_id":"doubao-web","prewarm_default_model_on_startup":true}',
        encoding="utf-8",
    )
    get_settings.cache_clear()

    response = client.get("/v1/settings")

    assert response.status_code == 200
    assert response.json()["default_model_id"] == "indextts2"
    assert response.json()["prewarm_default_model_on_startup"] is False


def test_settings_migrate_legacy_gptsovits_keys_and_default_model(tmp_path: Path, monkeypatch):
    client, settings_file = make_settings_client(tmp_path, monkeypatch)
    settings_file.write_text(
        json.dumps(
            {
                "default_model_id": "gptsovits",
                "prewarm_default_model_on_startup": True,
                "gptsovits_root": str(tmp_path / "GPT-SoVITS"),
                "gptsovits_api_host": "127.0.0.1",
                "gptsovits_api_port": 9880,
                "model_instances": {
                    "gptsovits": {"enabled": True, "root_path": str(tmp_path / "GPT-SoVITS")},
                    "voxcpm2": {"enabled": True, "root_path": str(tmp_path / "VoxCPM2")},
                },
            }
        ),
        encoding="utf-8",
    )
    get_settings.cache_clear()

    response = client.get("/v1/settings")

    assert response.status_code == 200
    body = response.json()
    assert body["default_model_id"] == "voxcpm2"
    assert body["prewarm_default_model_on_startup"] is False
    assert "gptsovits" not in body["model_instances"]
    assert "voxcpm2" in body["model_instances"]


def test_settings_recovers_asr_companions_from_an_existing_legacy_model_root(tmp_path: Path, monkeypatch):
    _, settings_file = make_settings_client(tmp_path, monkeypatch)
    legacy_root = tmp_path / "legacy-models"
    for directory in (
        legacy_root / "IndexTTS2",
        legacy_root / "Qwen3-ASR-1.7B",
        legacy_root / "Qwen3-ForcedAligner-0.6B",
        legacy_root / "CapsWriter-Offline",
        legacy_root / "SenseVoiceSmall",
    ):
        directory.mkdir(parents=True)
    qwen_python = legacy_root / "Qwen3-runtime" / "python.exe"
    sensevoice_python = legacy_root / "SenseVoiceSmall" / "runtime" / "python.exe"
    qwen_python.parent.mkdir(parents=True)
    sensevoice_python.parent.mkdir(parents=True)
    qwen_python.touch()
    sensevoice_python.touch()
    settings_file.write_text(json.dumps({"indextts2_root": str(legacy_root / "IndexTTS2")}), encoding="utf-8")
    get_settings.cache_clear()

    settings = get_settings()

    assert settings.qwen_asr_model_dir == legacy_root / "Qwen3-ASR-1.7B"
    assert settings.qwen_asr_capswriter_root == legacy_root / "CapsWriter-Offline"
    assert settings.qwen_asr_python == qwen_python
    assert settings.alignment_capswriter_root == legacy_root / "CapsWriter-Offline"
    assert settings.alignment_aligner_model_dir == legacy_root / "Qwen3-ForcedAligner-0.6B"
    assert settings.sensevoice_model_dir == legacy_root / "SenseVoiceSmall"
    assert settings.sensevoice_python == sensevoice_python


def test_settings_recovers_optional_audio_tools_from_an_existing_legacy_model_root(tmp_path: Path, monkeypatch):
    _, settings_file = make_settings_client(tmp_path, monkeypatch)
    legacy_root = tmp_path / "legacy-models"
    (legacy_root / "IndexTTS2").mkdir(parents=True)
    # One existing ASR sibling makes this a migrated legacy model store rather
    # than an arbitrary custom IndexTTS2 folder.
    (legacy_root / "SenseVoiceSmall").mkdir()
    (legacy_root / "DeepFilterNet3" / "checkpoints").mkdir(parents=True)
    (legacy_root / "DeepFilterNet3" / "config.ini").write_text("[train]\n", encoding="utf-8")
    moss_root = legacy_root / "MossFormer2-SE-48K"
    moss_root.mkdir()
    (moss_root / "last_best_checkpoint").write_text("last_best_checkpoint.pt\n", encoding="utf-8")
    (moss_root / "last_best_checkpoint.pt").write_bytes(b"weights")
    mdx_root = legacy_root / "MDX_Net_Models"
    (mdx_root / "model_data" / "mdx_c_configs").mkdir(parents=True)
    (mdx_root / "UVR-MDX-NET-Voc_FT.onnx").write_bytes(b"onnx")
    (mdx_root / "model_data" / "model_data.json").write_text("{}", encoding="utf-8")
    enhancement_python = legacy_root / "audio-enhancement-runtime" / "Scripts" / "python.exe"
    separation_python = legacy_root / "audio-separation-runtime-full" / "Scripts" / "python.exe"
    enhancement_python.parent.mkdir(parents=True)
    separation_python.parent.mkdir(parents=True)
    enhancement_python.touch()
    separation_python.touch()
    settings_file.write_text(json.dumps({"indextts2_root": str(legacy_root / "IndexTTS2")}), encoding="utf-8")
    get_settings.cache_clear()

    settings = get_settings()

    assert settings.deepfilternet3_root == legacy_root / "DeepFilterNet3"
    assert settings.mossformer2_se_root == moss_root
    assert settings.audio_enhancement_python == enhancement_python
    assert settings.audio_separation_root == mdx_root
    assert settings.audio_separation_python == separation_python


def test_settings_endpoint_persists_updates_and_refreshes_runtime(tmp_path: Path, monkeypatch):
    client, settings_file = make_settings_client(tmp_path, monkeypatch)
    custom_output = tmp_path / "outputs"
    custom_index = tmp_path / "IndexTTS2"

    response = client.patch(
        "/v1/settings",
        json={
            "output_dir": str(custom_output),
            "indextts2_root": str(custom_index),
            "indextts2_idle_timeout_seconds": 120,
            "local_api_idle_timeout_seconds": 150,
            "api_port": 8877,
            "default_model_id": "voxcpm2",
            "prewarm_default_model_on_startup": True,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["output_dir"] == str(custom_output)
    assert body["indextts2_root"] == str(custom_index)
    assert body["indextts2_idle_timeout_seconds"] == 120
    assert body["local_api_idle_timeout_seconds"] == 150
    assert body["api_port"] == 8877
    assert body["default_model_id"] == "voxcpm2"
    assert body["prewarm_default_model_on_startup"] is True
    assert "api_port" in body["restart_required_fields"]
    assert settings_file.exists()

    settings = get_settings()
    assert settings.output_dir == custom_output
    assert settings.indextts2_root == custom_index
    assert settings.indextts2_idle_timeout_seconds == 120
    assert settings.local_api_idle_timeout_seconds == 150
    assert settings.default_model_id == "voxcpm2"
    assert settings.prewarm_default_model_on_startup is True


def test_settings_update_refreshes_existing_transcription_runner(tmp_path: Path, monkeypatch):
    client, _ = make_settings_client(tmp_path, monkeypatch)
    original_runner = get_transcription_runner()
    updated_qwen_model = tmp_path / "Qwen3-ASR-1.7B"

    response = client.patch("/v1/settings", json={"qwen_asr_model_dir": str(updated_qwen_model)})

    assert response.status_code == 200
    assert get_transcription_runner() is original_runner
    assert original_runner.settings.qwen_asr_model_dir == updated_qwen_model


def test_settings_endpoint_syncs_model_instance_profiles(tmp_path: Path, monkeypatch):
    client, _ = make_settings_client(tmp_path, monkeypatch)
    old_vox = tmp_path / "old-VoxCPM2"
    old_breeze = tmp_path / "old-Breeze-TTS-2"
    custom_index = tmp_path / "IndexTTS2"
    custom_vox = tmp_path / "VoxCPM2"
    custom_breeze = tmp_path / "Breeze-TTS-2"
    vox_profile_response = client.patch(
        "/v1/model-instances/voxcpm2",
        json={"root_path": str(old_vox), "api_port": 8001},
    )
    breeze_profile_response = client.patch(
        "/v1/model-instances/breeze_tts2",
        json={"root_path": str(old_breeze), "api_port": 8016},
    )
    assert vox_profile_response.status_code == 200
    assert breeze_profile_response.status_code == 200

    response = client.patch(
        "/v1/settings",
        json={
            "indextts2_root": str(custom_index),
            "voxcpm2_root": str(custom_vox),
            "voxcpm2_api_port": 8012,
            "breeze_tts2_root": str(custom_breeze),
            "breeze_tts2_api_port": 8026,
        },
    )
    assert response.status_code == 200

    instances_response = client.get("/v1/model-instances")

    assert instances_response.status_code == 200
    instances = {item["model_id"]: item for item in instances_response.json()["instances"]}
    assert instances["indextts2"]["root_path"] == str(custom_index)
    assert instances["voxcpm2"]["root_path"] == str(custom_vox)
    assert instances["voxcpm2"]["api_port"] == 8012
    assert instances["breeze_tts2"]["root_path"] == str(custom_breeze)
    assert instances["breeze_tts2"]["api_port"] == 8026


def test_generated_audio_is_served_from_updated_output_dir(tmp_path: Path, monkeypatch):
    client, _ = make_settings_client(tmp_path, monkeypatch)
    custom_output = tmp_path / "custom-outputs"

    settings_response = client.patch("/v1/settings", json={"output_dir": str(custom_output)})
    assert settings_response.status_code == 200

    speech_response = client.post(
        "/v1/audio/speech",
        json={"model": "mock-tts", "input": "hello", "response_format": "wav"},
    )

    assert speech_response.status_code == 200
    audio_url = speech_response.json()["audio_url"]
    audio_response = client.get(audio_url)
    assert audio_response.status_code == 200
    assert audio_response.content.startswith(b"RIFF")


def test_settings_endpoint_rejects_too_short_idle_timeout(tmp_path: Path, monkeypatch):
    client, _ = make_settings_client(tmp_path, monkeypatch)

    response = client.patch("/v1/settings", json={"indextts2_idle_timeout_seconds": 5})

    assert response.status_code == 422


def test_settings_export_contains_only_safe_versioned_migration_data(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_API_KEY", "must-not-be-exported")
    client, _ = make_settings_client(tmp_path, monkeypatch)
    stable_root = tmp_path / "stable" / "IndexTTS2"
    update_response = client.patch(
        "/v1/model-instances/indextts2",
        headers={"X-OpenTTS-Key": "must-not-be-exported"},
        json={
            "root_path": str(stable_root),
            "package_label": "本机稳定包",
            "user_note": "导出时保留该维护备注。",
        },
    )
    assert update_response.status_code == 200

    response = client.get("/v1/settings/export", headers={"X-OpenTTS-Key": "must-not-be-exported"})

    assert response.status_code == 200
    body = response.json()
    assert body["schema"] == "open-tts-studio-settings"
    assert body["version"] == 1
    assert body["settings"]["indextts2_idle_timeout_seconds"] == 600
    assert body["settings"]["default_model_id"] == "indextts2"
    assert body["settings"]["prewarm_default_model_on_startup"] is False
    assert {package["model_id"] for package in body["model_packages"]} == {"indextts2", "voxcpm2", "breeze_tts2"}
    assert body["model_instances"]["indextts2"] == {
        "enabled": True,
        "root_path": str(stable_root),
        "package_label": "本机稳定包",
        "user_note": "导出时保留该维护备注。",
    }
    serialized = str(body)
    assert "must-not-be-exported" not in serialized
    assert "settings_file" not in serialized
    assert "health_history" not in serialized
    assert "last_error" not in serialized


def test_settings_import_restores_portable_settings_and_model_profiles(tmp_path: Path, monkeypatch):
    client, settings_file = make_settings_client(tmp_path, monkeypatch)
    export_response = client.get("/v1/settings/export")
    assert export_response.status_code == 200
    backup = export_response.json()
    imported_output = tmp_path / "migrated-outputs"
    imported_root = tmp_path / "migrated" / "VoxCPM2"
    backup["settings"].update(
        {
            "api_host": "0.0.0.0",
            "api_port": 8899,
            "output_dir": str(imported_output),
            "indextts2_idle_timeout_seconds": 180,
            "local_api_idle_timeout_seconds": 240,
            "default_model_id": "breeze_tts2",
            "prewarm_default_model_on_startup": True,
        }
    )
    backup["model_instances"]["voxcpm2"] = {
        "enabled": True,
        "root_path": str(imported_root),
        "api_host": "127.0.0.1",
        "api_port": 8010,
        "package_label": "已验证的稳定包",
        "user_note": "迁移后先执行检查。",
    }

    import_response = client.post("/v1/settings/import", json=backup)

    assert import_response.status_code == 200
    assert import_response.json()["output_dir"] == str(imported_output)
    assert import_response.json()["api_port"] == 8899
    assert import_response.json()["indextts2_idle_timeout_seconds"] == 180
    assert import_response.json()["local_api_idle_timeout_seconds"] == 240
    assert import_response.json()["default_model_id"] == "breeze_tts2"
    assert import_response.json()["prewarm_default_model_on_startup"] is True

    instances_response = client.get("/v1/model-instances")
    instances = {item["model_id"]: item for item in instances_response.json()["instances"]}
    assert instances["voxcpm2"]["root_path"] == str(imported_root)
    assert instances["voxcpm2"]["api_port"] == 8010
    assert instances["voxcpm2"]["package_label"] == "已验证的稳定包"
    assert instances["voxcpm2"]["user_note"] == "迁移后先执行检查。"
    assert instances["voxcpm2"]["status"] == "untested"
    assert "api_access_key" not in settings_file.read_text(encoding="utf-8")


def test_settings_import_rejects_an_unknown_model_profile(tmp_path: Path, monkeypatch):
    client, _ = make_settings_client(tmp_path, monkeypatch)
    backup = client.get("/v1/settings/export").json()
    backup["model_instances"]["future-tts"] = {"enabled": True, "root_path": "D:/models/future-tts"}

    response = client.post("/v1/settings/import", json=backup)

    assert response.status_code == 422
    assert "future-tts" in response.json()["detail"]


def test_settings_import_migrates_legacy_backup_containing_retired_gptsovits(tmp_path: Path, monkeypatch):
    client, _ = make_settings_client(tmp_path, monkeypatch)
    backup = client.get("/v1/settings/export").json()
    backup["settings"]["default_model_id"] = "gptsovits"
    backup["settings"]["prewarm_default_model_on_startup"] = True
    backup["model_instances"]["gptsovits"] = {
        "enabled": True,
        "root_path": str(tmp_path / "GPT-SoVITS"),
        "api_host": "127.0.0.1",
        "api_port": 9880,
    }
    backup["model_packages"].append(
        {
            "id": "legacy-gptsovits-pkg",
            "model_id": "gptsovits",
            "path": str(tmp_path / "GPT-SoVITS"),
            "source_kind": "directory",
            "state": "stable",
            "inspection": {
                "exists": False,
                "path_type": "missing",
                "adapter_status": "incomplete",
                "ready_for_activation": False,
                "summary": "missing",
            },
        }
    )

    response = client.post("/v1/settings/import", json=backup)

    assert response.status_code == 200
    body = response.json()
    assert body["default_model_id"] == "voxcpm2"
    assert body["prewarm_default_model_on_startup"] is False
    assert "gptsovits" not in body["model_instances"]
    packages = client.get("/v1/model-packages").json()["packages"]
    assert all(pkg["model_id"] != "gptsovits" for pkg in packages)
