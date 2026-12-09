import wave
from pathlib import Path

from fastapi.testclient import TestClient

from tts_api import vocal_cleaner, voice_library
from tts_api.audio import write_sine_wav
from tts_api.config import get_settings
from tts_api.main import create_app


def _setup_isolated_env(tmp_path: Path, monkeypatch):
    data_root = tmp_path / "data"
    output_dir = data_root / "outputs"
    output_dir.mkdir(parents=True, exist_ok=True)
    voice_library_file = data_root / "config" / "voices.json"
    voice_asset_dir = data_root / "voices"
    settings_file = data_root / "config" / "user-settings.json"
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(output_dir))
    monkeypatch.setenv("OPEN_TTS_VOICE_LIBRARY_FILE", str(voice_library_file))
    monkeypatch.setenv("OPEN_TTS_VOICE_ASSET_DIR", str(voice_asset_dir))
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(settings_file))
    monkeypatch.setenv("OPEN_TTS_AUDIO_SEPARATION_PYTHON", str(tmp_path / "missing-sep-python.exe"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_ENHANCEMENT_PYTHON", str(tmp_path / "missing-enh-python.exe"))
    monkeypatch.setenv("OPEN_TTS_DEEPFILTERNET3_ROOT", str(tmp_path / "missing-df3"))
    monkeypatch.setenv("OPEN_TTS_MOSSFORMER2_SE_ROOT", str(tmp_path / "missing-moss"))
    monkeypatch.setenv("OPEN_TTS_MDX_MODEL_ROOT", str(tmp_path / "missing-mdx"))
    get_settings.cache_clear()
    return data_root, TestClient(create_app())


def test_clean_capabilities_reports_fallback_when_no_optional_models_installed(tmp_path: Path, monkeypatch):
    _data_root, client = _setup_isolated_env(tmp_path, monkeypatch)

    response = client.get("/v1/tts/voices/clean-capabilities")

    assert response.status_code == 200
    body = response.json()
    assert body["separation_ready"] is False
    assert body["enhancement_ready"] is False
    assert body["recommended_mode"] == "ffmpeg_basic"


def test_clean_capabilities_detects_native_deepfilter_and_mdx_models(tmp_path: Path, monkeypatch):
    _data_root, client = _setup_isolated_env(tmp_path, monkeypatch)
    df_root = tmp_path / "df3"
    df_root.mkdir()
    exe_name = "deep-filter.exe" if vocal_cleaner.os.name == "nt" else "deep-filter"
    (df_root / exe_name).write_bytes(b"bin")
    (df_root / "DeepFilterNet3_onnx.tar.gz").write_bytes(b"tar")

    sep_python = tmp_path / "sep-python.exe"
    sep_python.write_bytes(b"py")
    mdx_root = tmp_path / "mdx"
    (mdx_root / "model_data").mkdir(parents=True)
    (mdx_root / "UVR-MDX-NET-Voc_FT.onnx").write_bytes(b"onnx")
    (mdx_root / "model_data" / "model_data.json").write_text("{}", encoding="utf-8")

    monkeypatch.setenv("OPEN_TTS_DEEPFILTERNET3_ROOT", str(df_root))
    monkeypatch.setenv("OPEN_TTS_AUDIO_SEPARATION_PYTHON", str(sep_python))
    monkeypatch.setenv("OPEN_TTS_MDX_MODEL_ROOT", str(mdx_root))
    get_settings.cache_clear()

    response = client.get("/v1/tts/voices/clean-capabilities")

    assert response.status_code == 200
    body = response.json()
    assert body["separation_ready"] is True
    assert "mdx-vocals" in body["separation_models"]
    assert body["enhancement_ready"] is True
    assert body["native_deepfilter_ready"] is True
    assert body["recommended_mode"] == "separate_and_denoise"


def test_clean_sample_rejects_paths_outside_allowed_directories(tmp_path: Path, monkeypatch):
    _data_root, client = _setup_isolated_env(tmp_path, monkeypatch)
    outside = tmp_path / "outside.wav"
    write_sine_wav(outside, sample_rate=24000, duration_seconds=2.0)

    response = client.post(
        "/v1/tts/voices/clean-sample",
        json={"source_path": str(outside), "mode": "ffmpeg_basic"},
    )

    assert response.status_code == 403


def test_clean_sample_and_preview_endpoint_work_for_bilibili_clips(tmp_path: Path, monkeypatch):
    data_root, client = _setup_isolated_env(tmp_path, monkeypatch)
    clip_path = data_root / "bilibili" / "clips" / "sample.wav"
    clip_path.parent.mkdir(parents=True, exist_ok=True)
    write_sine_wav(clip_path, sample_rate=48000, duration_seconds=2.0)

    def fake_run_ffmpeg(_settings, args, **_kwargs):
        write_sine_wav(Path(args[-1]), sample_rate=48000, duration_seconds=2.0)

    monkeypatch.setattr(vocal_cleaner, "_run_ffmpeg", fake_run_ffmpeg)

    response = client.post(
        "/v1/tts/voices/clean-sample",
        json={"source_path": str(clip_path), "mode": "ffmpeg_basic"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["mode"] == "ffmpeg_basic"
    assert Path(payload["audio_path"]).is_file()
    assert payload["sample_rate"] == 48000
    assert payload["duration_seconds"] == 2.0

    preview_response = client.get(payload["audio_url"])
    assert preview_response.status_code == 200
    assert preview_response.headers["content-type"].startswith("audio/wav")


def test_clean_voice_reference_supports_append_and_replace_and_audio_stream(tmp_path: Path, monkeypatch):
    _data_root, client = _setup_isolated_env(tmp_path, monkeypatch)
    source_a = tmp_path / "clip_a.wav"
    source_b = tmp_path / "clip_b.wav"
    write_sine_wav(source_a, sample_rate=24000, duration_seconds=4.0)
    write_sine_wav(source_b, sample_rate=24000, duration_seconds=5.0)

    created = client.post(
        "/v1/tts/voices",
        json={
            "name": "测试角色",
            "reference_audio": str(source_a),
            "reference_text": "原始参考文本",
            "authorization_status": "authorized",
        },
    ).json()
    voice_id = created["id"]
    first_ref_id = created["references"][0]["id"]

    # Add a second reference so we can test quality/repair on non-active clips too.
    appended = client.post(
        f"/v1/tts/voices/{voice_id}/references",
        json={"name": "第二片段", "reference_audio": str(source_b), "reference_text": "第二段文字"},
    ).json()
    second_ref_id = next(item["id"] for item in appended["references"] if item["id"] != first_ref_id)

    quality_second = client.get(f"/v1/tts/voices/{voice_id}/quality", params={"reference_id": second_ref_id})
    assert quality_second.status_code == 200
    assert quality_second.json()["reference_id"] == second_ref_id
    assert quality_second.json()["duration_seconds"] == 5.0

    stream_second = client.get(f"/v1/tts/voices/{voice_id}/references/{second_ref_id}/audio")
    assert stream_second.status_code == 200
    assert len(stream_second.content) > 44

    # Repair a non-active clip directly by reference_id.
    repair_second = client.post(f"/v1/tts/voices/{voice_id}/repair-audio", params={"reference_id": second_ref_id})
    assert repair_second.status_code == 200
    assert repair_second.json()["converted"] is False

    def fake_run_ffmpeg(_settings, args, **_kwargs):
        write_sine_wav(Path(args[-1]), sample_rate=48000, duration_seconds=4.0)

    monkeypatch.setattr(vocal_cleaner, "_run_ffmpeg", fake_run_ffmpeg)

    # Clean in append mode: creates a new active reference while keeping the original.
    clean_append = client.post(
        f"/v1/tts/voices/{voice_id}/references/{first_ref_id}/clean",
        json={"mode": "ffmpeg_basic", "apply_mode": "append", "activate_new": True},
    )
    assert clean_append.status_code == 200
    append_payload = clean_append.json()
    new_ref_id = append_payload["reference_id"]
    assert new_ref_id != first_ref_id
    assert append_payload["voice"]["active_reference_id"] == new_ref_id
    assert len(append_payload["voice"]["references"]) == 3
    new_ref = next(item for item in append_payload["voice"]["references"] if item["id"] == new_ref_id)
    assert "干净人声" in new_ref["name"]
    assert new_ref["reference_text"] == "原始参考文本"

    # Clean in replace mode: overwrites the targeted clip in place.
    clean_replace = client.post(
        f"/v1/tts/voices/{voice_id}/references/{second_ref_id}/clean",
        json={"mode": "ffmpeg_basic", "apply_mode": "replace"},
    )
    assert clean_replace.status_code == 200
    replace_payload = clean_replace.json()
    assert replace_payload["reference_id"] == second_ref_id
    assert len(replace_payload["voice"]["references"]) == 3
    replaced_ref = next(item for item in replace_payload["voice"]["references"] if item["id"] == second_ref_id)
    with wave.open(replaced_ref["reference_audio"], "rb") as wav_file:
        assert wav_file.getframerate() == 48000
        assert wav_file.getnchannels() == 1
        assert wav_file.getsampwidth() == 2


def test_settings_recovers_dot_placeholder_for_separation_and_enhancement_python(tmp_path: Path, monkeypatch):
    storage_root = tmp_path / "managed-open-tts"
    enh_py = storage_root / "models" / "audio-enhancement-runtime" / "Scripts" / "python.exe"
    sep_py = storage_root / "models" / "audio-separation-runtime-full" / "Scripts" / "python.exe"
    enh_py.parent.mkdir(parents=True)
    sep_py.parent.mkdir(parents=True)
    enh_py.touch()
    sep_py.touch()

    from tts_api import config as config_mod

    monkeypatch.setattr(config_mod, "MANAGED_STORAGE_ROOT", storage_root)
    repaired = config_mod._apply_managed_storage_layout(
        {
            "audio_enhancement_python": ".",
            "audio_separation_python": ".",
        }
    )

    assert repaired["audio_enhancement_python"] == str(enh_py)
    assert repaired["audio_separation_python"] == str(sep_py)


def test_patch_settings_ignores_empty_or_dot_paths(tmp_path: Path, monkeypatch):
    _data_root, client = _setup_isolated_env(tmp_path, monkeypatch)

    response = client.patch(
        "/v1/settings",
        json={
            "audio_enhancement_python": "",
            "audio_separation_python": ".",
            "deepfilternet3_root": "   ",
            "default_model_id": "voxcpm2",
        },
    )

    assert response.status_code == 200
    saved_file = tmp_path / "data" / "config" / "user-settings.json"
    stored = saved_file.read_text(encoding="utf-8")
    assert '"audio_enhancement_python": "."' not in stored
    assert '"audio_separation_python": "."' not in stored
    assert '"deepfilternet3_root": "."' not in stored
    assert response.json()["default_model_id"] == "voxcpm2"


def test_managed_storage_layout_consolidates_all_models_and_runtimes_on_drive_change(
    tmp_path: Path, monkeypatch
):
    new_root = tmp_path / "E-open-tts"
    models_root = new_root / "models"
    expected_paths = {
        "voxcpm2_root": models_root / "VoxCPM2-managed",
        "indextts2_root": models_root / "IndexTTS2",
        "breeze_tts2_root": models_root / "Breeze-TTS-2",
        "deepfilternet3_root": models_root / "DeepFilterNet3",
        "mossformer2_se_root": models_root / "MossFormer2_SE_48K",
        "audio_separation_root": models_root / "MDX_Net_Models",
        "sensevoice_model_dir": models_root / "SenseVoiceSmall",
        "qwen_asr_model_dir": models_root / "Qwen3-ASR-1.7B",
    }
    for folder in expected_paths.values():
        folder.mkdir(parents=True, exist_ok=True)

    enh_py = models_root / "audio-enhancement-runtime" / "Scripts" / "python.exe"
    sep_py = models_root / "audio-separation-runtime-full" / "Scripts" / "python.exe"
    enh_py.parent.mkdir(parents=True, exist_ok=True)
    sep_py.parent.mkdir(parents=True, exist_ok=True)
    enh_py.touch()
    sep_py.touch()

    from tts_api import config as config_mod

    monkeypatch.setattr(config_mod, "MANAGED_STORAGE_ROOT", new_root)
    stale_settings = {
        "voxcpm2_root": r"D:\old-open-tts\models\VoxCPM2",
        "indextts2_root": r"D:\old-open-tts\models\IndexTTS2",
        "breeze_tts2_root": r"D:\old-open-tts\models\Breeze-TTS-2",
        "deepfilternet3_root": r"D:\old-open-tts\models\DeepFilterNet3",
        "mossformer2_se_root": r"D:\old-open-tts\models\MossFormer2_SE_48K",
        "audio_separation_root": r"D:\old-open-tts\models\MDX_Net_Models",
        "sensevoice_model_dir": r"D:\old-open-tts\models\SenseVoiceSmall",
        "qwen_asr_model_dir": r"D:\old-open-tts\models\Qwen3-ASR-1.7B",
        "audio_enhancement_python": r"D:\old-open-tts\models\audio-enhancement-runtime\Scripts\python.exe",
        "audio_separation_python": r"D:\old-open-tts\models\audio-separation-runtime-full\Scripts\python.exe",
        "model_instances": {
            "voxcpm2": {"root_path": r"D:\old-open-tts\models\VoxCPM2", "enabled": True},
            "indextts2": {"root_path": r"D:\old-open-tts\models\IndexTTS2", "enabled": True},
            "breeze_tts2": {"root_path": r"D:\old-open-tts\models\Breeze-TTS-2", "enabled": True},
        },
    }

    consolidated = config_mod._apply_managed_storage_layout(stale_settings)

    for key, target in expected_paths.items():
        assert consolidated[key] == str(target), f"{key} was not consolidated to {target}"
    assert consolidated["audio_enhancement_python"] == str(enh_py)
    assert consolidated["audio_separation_python"] == str(sep_py)
    assert consolidated["model_instances"]["voxcpm2"]["root_path"] == str(expected_paths["voxcpm2_root"])
    assert consolidated["model_instances"]["indextts2"]["root_path"] == str(expected_paths["indextts2_root"])
    assert consolidated["model_instances"]["breeze_tts2"]["root_path"] == str(expected_paths["breeze_tts2_root"])
