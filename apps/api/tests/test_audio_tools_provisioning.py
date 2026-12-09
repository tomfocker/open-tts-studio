from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import zipfile

import pytest

from tts_api.config import Settings, get_settings
from tts_api.model_provisioner import (
    PROVISION_RECIPES,
    DirectDownloadSpec,
    ModelProvisionJobStore,
    ModelProvisionRunner,
    ProvisionDevice,
    ProvisionEnvironment,
    ProvisionJobRequest,
    ProvisionJobStatus,
    ProvisionMirror,
    _build_direct_download_script,
    list_provision_catalog,
)


def _exe_name() -> str:
    return "deep-filter.exe" if os.name == "nt" else "deep-filter"


def _py_rel() -> Path:
    return Path("Scripts") / "python.exe" if os.name == "nt" else Path("bin") / "python"


def _make_tool_settings(tmp_path: Path) -> Settings:
    models = tmp_path / "models"
    return Settings(
        storage_root=tmp_path,
        output_dir=tmp_path / "outputs",
        bundled_models_root=tmp_path / "bundled",
        settings_file=tmp_path / "config" / "user-settings.json",
        model_packages_file=tmp_path / "config" / "model-packages.json",
        tasks_file=tmp_path / "config" / "tasks.json",
        task_log_dir=tmp_path / "logs" / "tasks",
        deepfilternet3_root=models / "DeepFilterNet3",
        mossformer2_se_root=models / "MossFormer2-SE-48K",
        audio_enhancement_python=models / "audio-enhancement-runtime" / _py_rel(),
        audio_separation_root=models / "MDX_Net_Models",
        audio_separation_python=models / "audio-separation-runtime" / _py_rel(),
        sensevoice_model_dir=models / "SenseVoiceSmall",
        sensevoice_python=models / "SenseVoiceSmall" / "runtime" / _py_rel(),
        qwen_asr_model_dir=models / "Qwen3-ASR-1.7B",
        qwen_asr_capswriter_root=models / "CapsWriter-Offline",
        qwen_asr_python=models / "Qwen3-runtime" / _py_rel(),
        alignment_aligner_model_dir=models / "Qwen3-ForcedAligner-0.6B",
        alignment_capswriter_root=models / "CapsWriter-Offline",
        alignment_python=models / "Qwen3-runtime" / _py_rel(),
        qwen_cuda_python=models / "Qwen3-runtime-cuda" / "python.exe",
        qwen_cuda_backend_dir=models / "CapsWriter-Offline" / ".open-tts-backends" / "cuda",
    )


def _fake_cuda_env(settings: Settings) -> ProvisionEnvironment:
    return ProvisionEnvironment(
        os_name=os.name,
        python_executable=sys.executable,
        python_version="3.12.10",
        uv_available=True,
        uv_path="C:/Users/Test/.local/bin/uv.exe",
        nvidia_gpu_detected=True,
        gpu_name="NVIDIA GeForce RTX 4070 SUPER",
        gpu_vram_mb=12288,
        driver_version="572.42",
        cuda_version="12.6",
        recommended_torch_index="cu124",
        model_store_root=str(settings.storage_root / "models"),
        free_disk_gb=120.0,
        warnings=[],
    )


def test_catalog_reports_bundled_deepfilternet3_and_category_filtering(tmp_path: Path):
    settings = _make_tool_settings(tmp_path)
    bundled_df = settings.bundled_models_root / "DeepFilterNet3"
    bundled_df.mkdir(parents=True)
    (bundled_df / _exe_name()).write_bytes(b"exe")
    (bundled_df / "DeepFilterNet3_onnx.tar.gz").write_bytes(b"tar")

    all_items = list_provision_catalog(settings)
    by_id = {item.model_id: item for item in all_items}

    df = by_id["deepfilternet3"]
    assert df.category == "enhancement"
    assert df.bundled is True
    assert df.installed is True
    assert df.ready is True
    assert df.current_layout_mode == "bundled"
    assert df.instance_status == "ready"
    assert df.missing_items == []
    assert Path(df.target_dir or "") == bundled_df

    moss = by_id["mossformer2_se_48k"]
    assert moss.category == "enhancement"
    assert moss.ready is False
    assert "last_best_checkpoint.pt" in moss.missing_items
    assert "audio-enhancement-runtime" in moss.missing_items

    assert {item.model_id for item in list_provision_catalog(settings, category="asr")} == {
        "sensevoice",
        "qwen3_asr",
        "qwen3_aligner",
    }
    assert {item.model_id for item in list_provision_catalog(settings, category="separation")} == {
        "mdx_vocals",
        "mdx23c_instvoc_hq",
        "mdx_karaoke",
    }


def test_direct_download_script_verifies_sha256_and_extracts_zip(tmp_path: Path):
    source_file = tmp_path / "src-bin.bin"
    payload = b"hello-deepfilter-payload-bytes"
    source_file.write_bytes(payload)
    expected_sha = hashlib.sha256(payload).hexdigest()

    zip_source = tmp_path / "src-bundle.zip"
    with zipfile.ZipFile(zip_source, "w") as zf:
        zf.writestr("Qwen3-Bundle/qwen3_asr_encoder_frontend.onnx", b"onnx-front")
        zf.writestr("Qwen3-Bundle/qwen3_asr_llm.gguf", b"gguf-llm")

    target_dir = tmp_path / "target"
    store_root = tmp_path / "store"
    script = _build_direct_download_script(
        specs=(
            DirectDownloadSpec(
                rel_path="deep-filter.exe",
                urls=(source_file.resolve().as_uri(),),
                sha256=expected_sha,
                min_bytes=10,
            ),
            DirectDownloadSpec(
                rel_path="Qwen3-Bundle.zip",
                urls=(zip_source.resolve().as_uri(),),
                min_bytes=20,
                extract_zip=True,
                extract_subdir="Qwen3-ASR-1.7B",
                strip_top_dir=True,
                marker_relpaths=("qwen3_asr_encoder_frontend.onnx",),
                target_base="model_store_root",
            ),
        ),
        mirror=ProvisionMirror.auto,
        target_dir=target_dir,
        model_store_root=store_root,
    )
    completed = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert completed.returncode == 0, completed.stderr or completed.stdout
    assert (target_dir / "deep-filter.exe").read_bytes() == payload
    assert (store_root / "Qwen3-ASR-1.7B" / "qwen3_asr_encoder_frontend.onnx").read_bytes() == b"onnx-front"
    assert (store_root / "Qwen3-ASR-1.7B" / "qwen3_asr_llm.gguf").read_bytes() == b"gguf-llm"


def test_provision_deepfilternet3_skips_python_venv_and_triggers_settings_reload(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "user-settings.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(tmp_path / "models"))
    monkeypatch.setenv("OPEN_TTS_BUNDLED_MODELS_ROOT", str(tmp_path / "bundled"))
    get_settings.cache_clear()

    settings = _make_tool_settings(tmp_path)
    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")
    recorded_commands: list[list[str]] = []
    reloaded_settings: list[Settings] = []

    def fake_command_runner(cmd: list[str], cwd: Path, _env: dict[str, str], _log_file: Path, _job_id: str) -> None:
        recorded_commands.append(cmd)
        (cwd / _exe_name()).write_bytes(b"x" * 200)
        (cwd / "DeepFilterNet3_onnx.tar.gz").write_bytes(b"y" * 200)

    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        command_runner=fake_command_runner,
        smoke_tester=lambda _r, _t, _s: None,
        on_settings_reloaded=reloaded_settings.append,
        start_worker=False,
    )
    queued = runner.enqueue(ProvisionJobRequest(model_id="deepfilternet3", activate=True, run_smoke_test=True))
    finished = runner.run_job(queued.id)

    assert finished.status == ProvisionJobStatus.completed, finished.error
    assert finished.torch_index == "native"
    # Zero venv/pip commands: only the single direct-download script runs.
    assert len(recorded_commands) == 1
    assert recorded_commands[0][1] == "-c"
    assert "download_with_resume" in recorded_commands[0][2]
    assert len(reloaded_settings) == 1
    assert (Path(finished.target_dir) / "opentts-managed-deepfilternet3.json").is_file()


def test_provision_separation_tools_reuse_shared_runtime_and_install_pytorch_for_mdx23c(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "user-settings.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(tmp_path / "models"))
    get_settings.cache_clear()

    settings = _make_tool_settings(tmp_path)
    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")
    commands_by_job: list[list[str]] = []

    def fake_command_runner(cmd: list[str], cwd: Path, _env: dict[str, str], _log_file: Path, _job_id: str) -> None:
        commands_by_job.append(cmd)
        if len(cmd) >= 3 and cmd[1] == "venv":
            py = Path(cmd[2]) / _py_rel()
            py.parent.mkdir(parents=True, exist_ok=True)
            py.write_text("", encoding="utf-8")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "UVR-MDX-NET-Voc_FT.onnx" in cmd[2]:
            (cwd / "UVR-MDX-NET-Voc_FT.onnx").write_bytes(b"v" * 200)
            (cwd / "model_data").mkdir(parents=True, exist_ok=True)
            (cwd / "model_data" / "model_data.json").write_text('{"abc": {}}', encoding="utf-8")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "UVR_MDXNET_KARA_2.onnx" in cmd[2]:
            (cwd / "UVR_MDXNET_KARA_2.onnx").write_bytes(b"k" * 200)
        elif len(cmd) >= 3 and cmd[1] == "-c" and "MDX23C-8KFFT-InstVoc_HQ.ckpt" in cmd[2]:
            (cwd / "MDX23C-8KFFT-InstVoc_HQ.ckpt").write_bytes(b"m" * 200)
            (cwd / "model_data" / "mdx_c_configs").mkdir(parents=True, exist_ok=True)
            (cwd / "model_data" / "mdx_c_configs" / "model_2_stem_full_band_8k.yaml").write_text("audio: {}\n", encoding="utf-8")

    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        command_runner=fake_command_runner,
        smoke_tester=lambda _r, _t, _s: None,
        start_worker=False,
    )

    # 1. mdx_vocals creates audio-separation-runtime without PyTorch, installs onnxruntime-gpu + audio-separator.
    job1 = runner.enqueue(ProvisionJobRequest(model_id="mdx_vocals", activate=True, run_smoke_test=True))
    res1 = runner.run_job(job1.id)
    assert res1.status == ProvisionJobStatus.completed, res1.error
    assert len(commands_by_job) == 3  # venv + pip deps + direct download (no pytorch stage)
    assert "venv" in commands_by_job[0]
    assert "audio-separation-runtime" in commands_by_job[0][2]
    assert any("onnxruntime-gpu" in arg for arg in commands_by_job[1])
    assert "UVR-MDX-NET-Voc_FT.onnx" in commands_by_job[2][2]

    # 2. mdx_karaoke reuses existing audio-separation-runtime (no venv command).
    commands_by_job.clear()
    job2 = runner.enqueue(ProvisionJobRequest(model_id="mdx_karaoke", activate=True, run_smoke_test=True))
    res2 = runner.run_job(job2.id)
    assert res2.status == ProvisionJobStatus.completed, res2.error
    assert not any("venv" in cmd for cmd in commands_by_job)
    assert any("UVR_MDXNET_KARA_2.onnx" in " ".join(cmd) for cmd in commands_by_job)

    # 3. mdx23c_instvoc_hq reuses audio-separation-runtime and installs CUDA PyTorch + checkpoint + YAML.
    commands_by_job.clear()
    job3 = runner.enqueue(ProvisionJobRequest(model_id="mdx23c_instvoc_hq", activate=True, run_smoke_test=True))
    res3 = runner.run_job(job3.id)
    assert res3.status == ProvisionJobStatus.completed, res3.error
    assert not any("venv" in cmd for cmd in commands_by_job)
    assert any("mirrors.nju.edu.cn/pytorch/whl/cu124" in " ".join(cmd) for cmd in commands_by_job)
    assert any("MDX23C-8KFFT-InstVoc_HQ.ckpt" in " ".join(cmd) for cmd in commands_by_job)


def test_provision_sensevoice_and_mossformer2_and_qwen3_tools(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "user-settings.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(tmp_path / "models"))
    get_settings.cache_clear()

    settings = _make_tool_settings(tmp_path)
    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")
    recorded: list[list[str]] = []

    def fake_command_runner(cmd: list[str], cwd: Path, _env: dict[str, str], _log_file: Path, _job_id: str) -> None:
        recorded.append(cmd)
        if len(cmd) >= 3 and cmd[1] == "venv":
            py = Path(cmd[2]) / _py_rel()
            py.parent.mkdir(parents=True, exist_ok=True)
            py.write_text("", encoding="utf-8")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "iic/SenseVoiceSmall" in cmd[2]:
            (cwd / "model.pt").write_bytes(b"sv-pt")
            (cwd / "config.yaml").write_text("model: sv\n", encoding="utf-8")
            (cwd / "tokens.json").write_text("[]", encoding="utf-8")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "alibabasglab/MossFormer2_SE_48K" in cmd[2]:
            (cwd / "last_best_checkpoint").write_text("last_best_checkpoint.pt\n", encoding="utf-8")
            (cwd / "last_best_checkpoint.pt").write_bytes(b"mf-pt")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "CapsWriter-Offline-20260914.zip" in cmd[2]:
            cw = tmp_path / "models" / "CapsWriter-Offline"
            for rel in (
                "core/server/engines/qwen_asr_gguf/asr_engine.py",
                "core/server/engines/force_aligner_gguf/align_engine.py",
            ):
                p = cw / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("# stub\n", encoding="utf-8")
            if "Qwen3-ASR-1.7B-q5_k.zip" in cmd[2]:
                (cwd / "qwen3_asr_encoder_frontend.onnx").write_bytes(b"f")
                (cwd / "qwen3_asr_encoder_backend.onnx").write_bytes(b"b")
                (cwd / "qwen3_asr_llm.q5_k.gguf").write_bytes(b"g")
            if "Qwen3-ForcedAligner-0.6B.zip" in cmd[2]:
                (cwd / "qwen3_aligner_encoder_frontend.int4.onnx").write_bytes(b"f")
                (cwd / "qwen3_aligner_encoder_backend.int4.onnx").write_bytes(b"b")
                (cwd / "qwen3_aligner_llm.q5_k.gguf").write_bytes(b"g")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "qwen-cuda" in cmd[2]:
            raise RuntimeError("simulated optional cuda overlay failure")

    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        command_runner=fake_command_runner,
        smoke_tester=lambda _r, _t, _s: None,
        start_worker=False,
    )

    # SenseVoiceSmall -> SenseVoiceSmall/runtime + ModelScope iic/SenseVoiceSmall
    sv_job = runner.run_job(runner.enqueue(ProvisionJobRequest(model_id="sensevoice", activate=True, run_smoke_test=True)).id)
    assert sv_job.status == ProvisionJobStatus.completed, sv_job.error
    assert (tmp_path / "models" / "SenseVoiceSmall" / "runtime" / _py_rel()).is_file()

    # MossFormer2_SE_48K -> audio-enhancement-runtime + alibabasglab/MossFormer2_SE_48K
    mf_job = runner.run_job(runner.enqueue(ProvisionJobRequest(model_id="mossformer2_se_48k", activate=True, run_smoke_test=True)).id)
    assert mf_job.status == ProvisionJobStatus.completed, mf_job.error
    assert (tmp_path / "models" / "audio-enhancement-runtime" / _py_rel()).is_file()

    # Qwen3-ASR with device=auto tolerates optional CUDA overlay failure and stays ready via DirectML.
    qwen_asr_job = runner.run_job(
        runner.enqueue(ProvisionJobRequest(model_id="qwen3_asr", device=ProvisionDevice.auto, activate=True, run_smoke_test=True)).id
    )
    assert qwen_asr_job.status == ProvisionJobStatus.completed, qwen_asr_job.error
    if os.name == "nt":
        assert any("DirectML + Vulkan" in line for line in qwen_asr_job.recent_logs)

    # Qwen3-ForcedAligner reuses CapsWriter-Offline and Qwen3-runtime.
    recorded.clear()
    qwen_align_job = runner.run_job(
        runner.enqueue(ProvisionJobRequest(model_id="qwen3_aligner", device=ProvisionDevice.cpu, activate=True, run_smoke_test=True)).id
    )
    assert qwen_align_job.status == ProvisionJobStatus.completed, qwen_align_job.error
    assert not any("venv" in cmd for cmd in recorded)

    # Explicit CUDA device fails strictly if CUDA overlay installation fails on Windows.
    if os.name == "nt":
        strict_cuda = runner.run_job(
            runner.enqueue(ProvisionJobRequest(model_id="qwen3_aligner", device=ProvisionDevice.cuda, activate=True, run_smoke_test=False)).id
        )
        assert strict_cuda.status == ProvisionJobStatus.failed
        assert "CUDA 12.4" in (strict_cuda.error or "")

    # Verify catalog now reflects all newly installed tools as ready.
    get_settings.cache_clear()
    refreshed = get_settings()
    by_id = {item.model_id: item for item in list_provision_catalog(refreshed)}
    for tool_id in ("sensevoice", "mossformer2_se_48k", "qwen3_asr", "qwen3_aligner"):
        assert by_id[tool_id].ready is True, f"{tool_id} expected ready, missing={by_id[tool_id].missing_items}"


def test_all_audio_tool_recipes_have_valid_metadata():
    expected_categories = {
        "voxcpm2": "tts",
        "indextts2": "tts",
        "breeze_tts2": "tts",
        "deepfilternet3": "enhancement",
        "mossformer2_se_48k": "enhancement",
        "sensevoice": "asr",
        "qwen3_asr": "asr",
        "qwen3_aligner": "asr",
        "mdx_vocals": "separation",
        "mdx23c_instvoc_hq": "separation",
        "mdx_karaoke": "separation",
    }
    assert set(PROVISION_RECIPES) == set(expected_categories)
    for model_id, expected_cat in expected_categories.items():
        recipe = PROVISION_RECIPES[model_id]
        assert recipe.category == expected_cat
        assert recipe.installable is True
        assert recipe.modelscope_repo or recipe.huggingface_repo or recipe.direct_downloads


def test_real_deepfilternet3_provision_default_tool_smoke_probe(tmp_path: Path):
    from tts_api.config import WORKSPACE_ROOT

    bundled_root = WORKSPACE_ROOT / "apps" / "desktop" / ".runtime" / "bundled-models"
    real_exe = bundled_root / "DeepFilterNet3" / _exe_name()
    real_archive = bundled_root / "DeepFilterNet3" / "DeepFilterNet3_onnx.tar.gz"
    if not (real_exe.is_file() and real_archive.is_file()):
        pytest.skip("Bundled DeepFilterNet3 binary not prepared in .runtime/bundled-models")

    settings = _make_tool_settings(tmp_path).model_copy(update={"bundled_models_root": bundled_root})
    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")
    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        start_worker=False,
    )
    audio_url, duration, note = runner._default_tool_smoke_test(
        PROVISION_RECIPES["deepfilternet3"],
        bundled_root / "DeepFilterNet3",
        None,
        settings,
    )
    assert audio_url is None
    assert duration == pytest.approx(0.5, abs=0.05)
    assert "DeepFilterNet3" in note
