from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import zipfile

from fastapi.testclient import TestClient
import pytest

from tts_api.audio import write_sine_wav
from tts_api.config import Settings, get_settings
from tts_api.main import create_app
from tts_api.model_instances import ModelInstanceStatus, get_model_instance
from tts_api.model_layouts import INDEXTTS2_V25_CHECKPOINTS
from tts_api.model_packages import ModelPackageState, get_model_package_store
from tts_api.model_provisioner import (
    PROVISION_RECIPES,
    ModelProvisionJobStore,
    ModelProvisionRunner,
    ProvisionDevice,
    ProvisionEnvironment,
    ProvisionError,
    ProvisionJobRequest,
    ProvisionJobStatus,
    ProvisionMirror,
    _build_source_download_script,
    _hf_repo_cache_dirname,
    recommend_torch_cuda_index,
    resolve_default_target_dir,
)
from tts_api.routes import mcp as mcp_routes
from tts_api.routes import model_provisioning as provisioning_routes
from tts_api.schemas import SpeechResult


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
        storage_root=tmp_path,
        output_dir=tmp_path / "outputs",
        settings_file=tmp_path / "config" / "settings.json",
        model_packages_file=tmp_path / "config" / "model-packages.json",
        tasks_file=tmp_path / "config" / "tasks.json",
        task_log_dir=tmp_path / "logs" / "tasks",
        voxcpm2_root=tmp_path / "models" / "VoxCPM2",
        indextts2_root=tmp_path / "models" / "IndexTTS2",
        breeze_tts2_root=tmp_path / "models" / "Breeze-TTS-2",
    )


def _fake_cuda_env(settings: Settings) -> ProvisionEnvironment:
    return ProvisionEnvironment(
        os_name="nt",
        python_executable="C:/Python312/python.exe",
        python_version="3.12.14",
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


def test_recommend_torch_cuda_index_matrix():
    from tts_api.model_provisioner import _CUDA_VERSION_RE

    assert recommend_torch_cuda_index("13.3", "NVIDIA GeForce RTX 4070 SUPER") == "cu124"
    assert recommend_torch_cuda_index("12.8", "NVIDIA GeForce RTX 5090") == "cu128"
    assert recommend_torch_cuda_index("12.6", "NVIDIA GeForce RTX 4070 SUPER") == "cu124"
    assert recommend_torch_cuda_index("12.4", "NVIDIA GeForce RTX 4060") == "cu124"
    assert recommend_torch_cuda_index("12.2", "NVIDIA GeForce RTX 3090") == "cu121"
    assert recommend_torch_cuda_index("11.8", "NVIDIA GeForce RTX 3060") == "cu118"
    assert recommend_torch_cuda_index("11.4", "NVIDIA GTX 1080") == "cpu"
    assert recommend_torch_cuda_index(None, None) == "cpu"

    classic = _CUDA_VERSION_RE.search("| NVIDIA-SMI 566.36   Driver Version: 566.36   CUDA Version: 12.7 |")
    modern = _CUDA_VERSION_RE.search("| NVIDIA-SMI 610.62   KMD Version: 610.62      CUDA UMD Version: 13.3 |")
    assert classic is not None and (classic.group(1), classic.group(2)) == ("12", "7")
    assert modern is not None and (modern.group(1), modern.group(2)) == ("13", "3")


def test_legacy_pack_protection_and_non_installable_guard(tmp_path: Path):
    settings = _make_settings(tmp_path)
    recipe = PROVISION_RECIPES["voxcpm2"]

    # Clean store defaults to <store>/VoxCPM2.
    default_dir, protected = resolve_default_target_dir(recipe, settings)
    assert default_dir == settings.storage_root / "models" / "VoxCPM2"
    assert protected is False

    # Existing legacy MWAI pack redirects default target to VoxCPM2-managed.
    legacy_dir = settings.storage_root / "models" / "VoxCPM2"
    (legacy_dir / "MWAI").mkdir(parents=True, exist_ok=True)
    default_dir2, protected2 = resolve_default_target_dir(recipe, settings)
    assert default_dir2 == settings.storage_root / "models" / "VoxCPM2-managed"
    assert protected2 is True

    # Existing legacy IndexTTS2 pack redirects default target to IndexTTS2-managed.
    idx_recipe = PROVISION_RECIPES["indextts2"]
    legacy_idx_dir = settings.storage_root / "models" / "IndexTTS2"
    (legacy_idx_dir / "WPy64-310110").mkdir(parents=True, exist_ok=True)
    idx_default_dir, idx_protected = resolve_default_target_dir(idx_recipe, settings)
    assert idx_default_dir == settings.storage_root / "models" / "IndexTTS2-managed"
    assert idx_protected is True

    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")
    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        start_worker=False,
    )

    # Explicit targeting of either legacy pack is refused.
    with pytest.raises(ProvisionError, match="懒人包"):
        runner.enqueue(ProvisionJobRequest(model_id="voxcpm2", target_dir=str(legacy_dir)))
    with pytest.raises(ProvisionError, match="懒人包"):
        runner.enqueue(ProvisionJobRequest(model_id="indextts2", target_dir=str(legacy_idx_dir)))

    # Unknown / retired model id is refused cleanly.
    with pytest.raises(ProvisionError, match="未知模型"):
        runner.enqueue(ProvisionJobRequest(model_id="unknown-model"))


def test_provision_runner_end_to_end_install_activate_and_smoke_test(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_PACKAGES_FILE", str(tmp_path / "config" / "model-packages.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(tmp_path / "models"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    get_settings.cache_clear()
    settings = _make_settings(tmp_path)
    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")
    recorded_commands: list[list[str]] = []

    def fake_command_runner(cmd: list[str], cwd: Path, _env: dict[str, str], _log_file: Path, _job_id: str) -> None:
        recorded_commands.append(cmd)
        if len(cmd) >= 2 and cmd[1] == "venv":
            venv_python = cwd / ".venv" / "Scripts" / "python.exe"
            venv_python.parent.mkdir(parents=True, exist_ok=True)
            venv_python.write_text("", encoding="utf-8")
        elif len(cmd) >= 2 and cmd[1] == "-c":
            weights_dir = cwd / "weights" / "openbmb__VoxCPM2"
            weights_dir.mkdir(parents=True, exist_ok=True)
            (weights_dir / "config.json").write_text('{"model_type": "voxcpm2"}', encoding="utf-8")
            (weights_dir / "model.safetensors").write_bytes(b"fake-weights")

    def fake_smoke_tester(recipe, target_dir: Path, active_settings: Settings) -> SpeechResult:
        wav_path = active_settings.output_dir / "smoke.wav"
        wav_path.parent.mkdir(parents=True, exist_ok=True)
        write_sine_wav(wav_path, duration_seconds=0.6)
        return SpeechResult(
            id="smoke-1",
            model=recipe.model_id,
            voice="default",
            format="wav",
            audio_url="/outputs/smoke.wav",
            file_path=str(wav_path),
            duration_seconds=0.6,
            sample_rate=48000,
        )

    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        command_runner=fake_command_runner,
        smoke_tester=fake_smoke_tester,
        start_worker=False,
    )

    queued = runner.enqueue(
        ProvisionJobRequest(
            model_id="voxcpm2",
            mirror=ProvisionMirror.auto,
            device=ProvisionDevice.auto,
            activate=True,
            run_smoke_test=True,
        )
    )
    assert queued.status == ProvisionJobStatus.queued

    finished = runner.run_job(queued.id)
    assert finished.status == ProvisionJobStatus.completed
    assert finished.progress_percent == 100
    assert finished.torch_index == "cu124"
    assert finished.smoke_test_audio_url == "/outputs/smoke.wav"
    assert finished.smoke_test_duration_seconds == pytest.approx(0.6, abs=0.05)

    # Verify commands: venv + torch cu124 (China mirror first) + deps + optional Windows Triton + download script.
    expected_cmd_count = 5 if sys.platform == "win32" else 4
    assert len(recorded_commands) == expected_cmd_count
    assert "venv" in recorded_commands[0]
    assert "https://mirrors.nju.edu.cn/pytorch/whl/cu124" in recorded_commands[1]
    assert "--default-index" in recorded_commands[2]
    assert "--extra-index-url" in recorded_commands[2]
    assert "https://mirrors.nju.edu.cn/pytorch/whl/cu124" in recorded_commands[2]
    if sys.platform == "win32":
        assert any("triton-windows" in item for item in recorded_commands[3])
    assert recorded_commands[-1][1] == "-c"

    # Verify manifest written.
    target_dir = Path(finished.target_dir)
    manifest = json.loads((target_dir / "opentts-managed.json").read_text(encoding="utf-8"))
    assert manifest["schema"] == "opentts-managed-model"
    assert manifest["model_id"] == "voxcpm2"
    assert manifest["torch_index"] == "cu124"

    # Verify ModelPackageStore registered & promoted to stable, and ModelInstanceProfile is ready.
    packages = [item for item in get_model_package_store(settings).list() if item.model_id == "voxcpm2"]
    assert len(packages) == 1
    assert packages[0].state == ModelPackageState.stable
    assert packages[0].path.resolve() == target_dir.resolve()

    instance = get_model_instance("voxcpm2", settings=get_settings())
    assert instance.status == ModelInstanceStatus.ready
    assert instance.root_path is not None and instance.root_path.resolve() == target_dir.resolve()


def test_provision_runner_indextts2_end_to_end_source_checkpoints_hf_cache_and_smoke(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_PACKAGES_FILE", str(tmp_path / "config" / "model-packages.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(tmp_path / "models"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    get_settings.cache_clear()
    settings = _make_settings(tmp_path)
    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")
    recorded_commands: list[list[str]] = []

    def fake_command_runner(cmd: list[str], cwd: Path, _env: dict[str, str], _log_file: Path, _job_id: str) -> None:
        recorded_commands.append(cmd)
        if len(cmd) >= 2 and cmd[1] == "venv":
            venv_python = cwd / ".venv" / "Scripts" / "python.exe"
            venv_python.parent.mkdir(parents=True, exist_ok=True)
            venv_python.write_text("", encoding="utf-8")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "archive_urls" in cmd[2]:
            source_dir = cwd / "Index-TTS"
            (source_dir / "indextts").mkdir(parents=True, exist_ok=True)
            (source_dir / "indextts" / "infer_v2_5.py").write_text("# stub\n", encoding="utf-8")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "aux_flat_assets" in cmd[2]:
            checkpoints = cwd / "Index-TTS" / "checkpoints"
            checkpoints.mkdir(parents=True, exist_ok=True)
            for filename in INDEXTTS2_V25_CHECKPOINTS:
                (checkpoints / filename).write_text("stub", encoding="utf-8")
            hf_cache = checkpoints / "hf_cache"
            (hf_cache / "w2v-bert-2.0").mkdir(parents=True, exist_ok=True)
            (hf_cache / "w2v-bert-2.0" / "config.json").write_text("{}", encoding="utf-8")
            (hf_cache / "campplus_cn_common.bin").write_bytes(b"campplus")
            (hf_cache / "bigvgan").mkdir(parents=True, exist_ok=True)
            (hf_cache / "bigvgan" / "config.json").write_text("{}", encoding="utf-8")
            (hf_cache / "bigvgan" / "bigvgan_generator.pt").write_bytes(b"bigvgan")

    def fake_smoke_tester(recipe, target_dir: Path, active_settings: Settings) -> SpeechResult:
        wav_path = active_settings.output_dir / "indextts2-smoke.wav"
        wav_path.parent.mkdir(parents=True, exist_ok=True)
        write_sine_wav(wav_path, duration_seconds=0.8)
        return SpeechResult(
            id="smoke-idx-1",
            model=recipe.model_id,
            voice="default",
            format="wav",
            audio_url="/outputs/indextts2-smoke.wav",
            file_path=str(wav_path),
            duration_seconds=0.8,
            sample_rate=22050,
        )

    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        command_runner=fake_command_runner,
        smoke_tester=fake_smoke_tester,
        start_worker=False,
    )

    queued = runner.enqueue(
        ProvisionJobRequest(
            model_id="indextts2",
            mirror=ProvisionMirror.auto,
            device=ProvisionDevice.auto,
            activate=True,
            run_smoke_test=True,
        )
    )
    finished = runner.run_job(queued.id)
    assert finished.status == ProvisionJobStatus.completed, f"failed: {finished.error}"
    assert finished.progress_percent == 100
    assert finished.torch_index == "cu124"
    assert finished.smoke_test_audio_url == "/outputs/indextts2-smoke.wav"

    # 5 commands: venv (3.10) + source archive + torch cu124 + 2.5 inference deps + weights+aux_flat_assets
    assert len(recorded_commands) == 5
    assert "3.10" in recorded_commands[0]
    assert "archive_urls" in recorded_commands[1][2]
    assert "https://mirrors.nju.edu.cn/pytorch/whl/cu124" in recorded_commands[2]
    assert "transformers==4.52.1" in recorded_commands[3]
    assert "AI-ModelScope/w2v-bert-2.0" in recorded_commands[4][2]
    assert "IndexTeam/IndexTTS-2.5" in recorded_commands[4][2]

    target_dir = Path(finished.target_dir)
    manifest = json.loads((target_dir / "opentts-managed.json").read_text(encoding="utf-8"))
    assert manifest["model_id"] == "indextts2"
    assert Path(manifest["source_dir"]) == target_dir / "Index-TTS"
    assert Path(manifest["aux_hf_cache_dir"]) == target_dir / "Index-TTS" / "checkpoints" / "hf_cache"

    packages = [item for item in get_model_package_store(settings).list() if item.model_id == "indextts2"]
    assert len(packages) == 1
    assert packages[0].state == ModelPackageState.stable

    instance = get_model_instance("indextts2", settings=get_settings())
    assert instance.status == ModelInstanceStatus.ready
    assert instance.root_path is not None and instance.root_path.resolve() == target_dir.resolve()


def test_source_download_script_extracts_local_zip_and_preserves_checkpoints(tmp_path: Path):
    archive = tmp_path / "index-tts-main.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("index-tts-main/indextts/infer_v2.py", "# upstream infer_v2\n")
        zf.writestr("index-tts-main/examples/voice_01.wav", b"RIFFdemo")

    source_dir = tmp_path / "IndexTTS2" / "Index-TTS"
    # Pre-existing checkpoints must not be wiped during source extraction.
    existing_ckpt = source_dir / "checkpoints" / "gpt.pth"
    existing_ckpt.parent.mkdir(parents=True, exist_ok=True)
    existing_ckpt.write_bytes(b"keep-me")

    script = _build_source_download_script(
        archive_urls=[archive.resolve().as_uri()],
        source_dir=source_dir,
        source_marker="indextts/infer_v2.py",
    )
    completed = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert completed.returncode == 0, completed.stderr or completed.stdout
    assert (source_dir / "indextts" / "infer_v2.py").is_file()
    assert (source_dir / "examples" / "voice_01.wav").read_bytes() == b"RIFFdemo"
    assert existing_ckpt.read_bytes() == b"keep-me"


def test_provision_failure_cancel_retry_and_restart_recovery(tmp_path: Path):
    settings = _make_settings(tmp_path)
    jobs_file = tmp_path / "config" / "model-provisions.json"
    store = ModelProvisionJobStore(jobs_file)

    def failing_runner(_cmd, _cwd, _env, _log_file, _job_id):
        raise ProvisionError("模拟网络超时")

    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        command_runner=failing_runner,
        start_worker=False,
    )

    job = runner.enqueue(ProvisionJobRequest(model_id="voxcpm2", run_smoke_test=False))
    failed = runner.run_job(job.id)
    assert failed.status == ProvisionJobStatus.failed
    assert "模拟网络超时" in (failed.error or "")

    # Retry creates a fresh queued job referencing the failed job.
    retried = runner.retry(failed.id)
    assert retried.id != failed.id
    assert retried.retry_of == failed.id
    assert retried.status == ProvisionJobStatus.queued

    # Cancel prevents execution.
    cancelled = runner.cancel(retried.id)
    assert cancelled.status == ProvisionJobStatus.cancelled
    after_run = runner.run_job(cancelled.id)
    assert after_run.status == ProvisionJobStatus.cancelled

    # Restart recovery converts running/queued jobs into retryable interrupted failures.
    interrupted = runner.enqueue(ProvisionJobRequest(model_id="voxcpm2", run_smoke_test=False))
    store.report_stage(interrupted.id, "downloading_weights", 72, "下载中")
    recovered_store = ModelProvisionJobStore(jobs_file)
    recovered_store.recover_after_restart()
    after_restart = recovered_store.get(interrupted.id)
    assert after_restart is not None
    assert after_restart.status == ProvisionJobStatus.failed
    assert after_restart.stage == "interrupted"


def test_provisioning_rest_and_mcp_endpoints(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_TASKS_FILE", str(tmp_path / "config" / "tasks.json"))
    monkeypatch.setenv("OPEN_TTS_TASK_LOG_DIR", str(tmp_path / "logs" / "tasks"))
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(tmp_path / "models"))
    monkeypatch.setenv("OPEN_TTS_MODEL_PROVISIONS_FILE", str(tmp_path / "config" / "model-provisions.json"))
    monkeypatch.delenv("OPEN_TTS_API_KEY", raising=False)
    get_settings.cache_clear()

    settings = get_settings()
    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")
    stub_runner = ModelProvisionRunner(
        store,
        settings_provider=get_settings,
        env_detector=_fake_cuda_env,
        start_worker=False,
    )

    monkeypatch.setattr(provisioning_routes, "detect_provision_environment", _fake_cuda_env)
    monkeypatch.setattr(provisioning_routes, "get_provision_store", lambda _s=None: store)
    monkeypatch.setattr(provisioning_routes, "get_provision_runner", lambda _s=None: stub_runner)
    monkeypatch.setattr(mcp_routes, "detect_provision_environment", _fake_cuda_env)
    monkeypatch.setattr(mcp_routes, "get_provision_store", lambda _s=None: store)
    monkeypatch.setattr(mcp_routes, "get_provision_runner", lambda _s=None: stub_runner)

    with TestClient(create_app()) as client:
        # REST environment & catalog
        env_resp = client.get("/v1/model-provisioning/environment")
        assert env_resp.status_code == 200
        assert env_resp.json()["recommended_torch_index"] == "cu124"

        cat_resp = client.get("/v1/model-provisioning/catalog")
        assert cat_resp.status_code == 200
        by_id = {item["model_id"]: item for item in cat_resp.json()}
        assert {
            "voxcpm2",
            "indextts2",
            "breeze_tts2",
            "deepfilternet3",
            "mossformer2_se_48k",
            "sensevoice",
            "qwen3_asr",
            "qwen3_aligner",
            "mdx_vocals",
            "mdx23c_instvoc_hq",
            "mdx_karaoke",
        }.issubset(set(by_id))
        assert by_id["voxcpm2"]["installable"] is True
        assert by_id["voxcpm2"]["category"] == "tts"
        assert by_id["indextts2"]["installable"] is True
        assert by_id["breeze_tts2"]["installable"] is True
        assert by_id["breeze_tts2"]["requires_cuda"] is True

        tts_only = client.get("/v1/model-provisioning/catalog", params={"category": "tts"})
        assert tts_only.status_code == 200
        assert {item["model_id"] for item in tts_only.json()} == {"voxcpm2", "indextts2", "breeze_tts2"}

        enh_only = client.get("/v1/model-provisioning/catalog", params={"category": "enhancement"})
        assert enh_only.status_code == 200
        assert {item["model_id"] for item in enh_only.json()} == {"deepfilternet3", "mossformer2_se_48k"}

        sep_only = client.get("/v1/model-provisioning/catalog", params={"category": "separation"})
        assert sep_only.status_code == 200
        assert {item["model_id"] for item in sep_only.json()} == {"mdx_vocals", "mdx23c_instvoc_hq", "mdx_karaoke"}

        asr_only = client.get("/v1/model-provisioning/catalog", params={"category": "asr"})
        assert asr_only.status_code == 200
        assert {item["model_id"] for item in asr_only.json()} == {"sensevoice", "qwen3_asr", "qwen3_aligner"}

        # REST create -> get -> cancel -> retry
        created = client.post(
            "/v1/model-provisioning/jobs",
            json={"model_id": "voxcpm2", "mirror": "modelscope", "device": "auto", "run_smoke_test": False},
        )
        assert created.status_code == 202
        job_id = created.json()["id"]
        assert client.get(f"/v1/model-provisioning/jobs/{job_id}").status_code == 200

        cancelled = client.post(f"/v1/model-provisioning/jobs/{job_id}/cancel")
        assert cancelled.status_code == 200
        assert cancelled.json()["status"] == "cancelled"

        # MCP list_installable_models + install_local_model + get_job_status(kind='provision')
        mcp_list = client.post(
            "/mcp/",
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": "list_installable_models", "arguments": {}},
            },
        )
        assert mcp_list.status_code == 200
        mcp_list_res = mcp_list.json()["result"]
        assert mcp_list_res["isError"] is False
        assert mcp_list_res["structuredContent"]["environment"]["recommended_torch_index"] == "cu124"

        mcp_install = client.post(
            "/mcp/",
            json={
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "install_local_model",
                    "arguments": {"model_id": "voxcpm2", "mirror": "auto", "run_smoke_test": False},
                },
            },
        )
        assert mcp_install.status_code == 200
        install_res = mcp_install.json()["result"]
        assert install_res["isError"] is False
        mcp_job_id = install_res["structuredContent"]["id"]

        mcp_status = client.post(
            "/mcp/",
            json={
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "get_job_status", "arguments": {"job_id": mcp_job_id, "kind": "provision"}},
            },
        )
        assert mcp_status.status_code == 200
        status_res = mcp_status.json()["result"]
        assert status_res["isError"] is False
        assert status_res["structuredContent"]["id"] == mcp_job_id
        assert status_res["structuredContent"]["model_id"] == "voxcpm2"


def test_breeze_tts2_provisioning_flow_and_cuda_guards(tmp_path: Path, monkeypatch):
    settings = _make_settings(tmp_path)
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(settings.settings_file))
    monkeypatch.setenv("OPEN_TTS_MODEL_PACKAGES_FILE", str(settings.model_packages_file))
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(tmp_path / "models"))
    monkeypatch.setenv("OPEN_TTS_BREEZE_TTS2_ROOT", str(tmp_path / "models" / "Breeze-TTS-2"))
    get_settings.cache_clear()

    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")

    # 1. CPU mode is rejected for Breeze TTS 2.
    def cuda133_env(active_settings: Settings) -> ProvisionEnvironment:
        return _fake_cuda_env(active_settings).model_copy(
            update={"cuda_version": "13.3", "recommended_torch_index": "cu124"}
        )

    cpu_runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=cuda133_env,
        start_worker=False,
    )
    cpu_job = cpu_runner.enqueue(
        ProvisionJobRequest(model_id="breeze_tts2", device=ProvisionDevice.cpu, run_smoke_test=False)
    )
    cpu_failed = cpu_runner.run_job(cpu_job.id)
    assert cpu_failed.status == ProvisionJobStatus.failed
    assert "不支持 CPU" in (cpu_failed.error or "")

    # 2. Driver CUDA < 12.8 is rejected.
    old_cuda_runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,  # reports CUDA 12.6
        start_worker=False,
    )
    old_job = old_cuda_runner.enqueue(
        ProvisionJobRequest(model_id="breeze_tts2", device=ProvisionDevice.auto, run_smoke_test=False)
    )
    old_failed = old_cuda_runner.run_job(old_job.id)
    assert old_failed.status == ProvisionJobStatus.failed
    assert "12.8" in (old_failed.error or "")

    # 3. Full end-to-end cu128 provisioning, activation and smoke test.
    recorded_commands: list[list[str]] = []

    def fake_command_runner(cmd: list[str], cwd: Path, env: dict[str, str], log_file: Path, job_id: str) -> None:
        recorded_commands.append(cmd)
        if "venv" in cmd:
            py = cwd / ".venv" / "Scripts" / "python.exe"
            py.parent.mkdir(parents=True, exist_ok=True)
            py.write_text("fake python", encoding="utf-8")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "archive_urls" in cmd[2]:
            for rel in ("repo/breeze_infer/runtime.py", "repo/models/fast_streaming.py"):
                p = cwd / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("# breeze\n", encoding="utf-8")
        elif len(cmd) >= 3 and cmd[1] == "-c" and "snapshot_download" in cmd[2]:
            weights = cwd / "weights"
            for rel in (
                "config.json",
                "generation_config.json",
                "tokenizer.json",
                "tokenizer_config.json",
                "special_tokens_map.json",
                "audio_tokenizer/config.json",
                "audio_tokenizer/preprocessor_config.json",
                "audio_tokenizer/model.safetensors",
                "model-00001-of-00002.safetensors",
                "model-00002-of-00002.safetensors",
            ):
                p = weights / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(b"ok")
            (weights / "model.safetensors.index.json").write_text(
                '{"weight_map":{"w1":"model-00001-of-00002.safetensors","w2":"model-00002-of-00002.safetensors"}}',
                encoding="utf-8",
            )

    def fake_smoke_tester(recipe, target_dir: Path, active_settings: Settings) -> SpeechResult:
        wav_path = active_settings.output_dir / "breeze-smoke.wav"
        wav_path.parent.mkdir(parents=True, exist_ok=True)
        write_sine_wav(wav_path, duration_seconds=0.9)
        return SpeechResult(
            audio_url="/outputs/breeze-smoke.wav",
            file_path=str(wav_path),
            model=recipe.model_id,
            sample_rate=24000,
            duration_seconds=0.9,
        )

    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=cuda133_env,
        command_runner=fake_command_runner,
        smoke_tester=fake_smoke_tester,
        weight_verifier=lambda _recipe, _weights_dir: [],
        start_worker=False,
    )
    queued = runner.enqueue(
        ProvisionJobRequest(
            model_id="breeze_tts2",
            mirror=ProvisionMirror.auto,
            device=ProvisionDevice.auto,
            activate=True,
            run_smoke_test=True,
        )
    )
    finished = runner.run_job(queued.id)
    assert finished.status == ProvisionJobStatus.completed, f"failed: {finished.error}"
    assert finished.torch_index == "cu128"
    assert finished.smoke_test_audio_url == "/outputs/breeze-smoke.wav"

    assert len(recorded_commands) == 5
    assert "3.12" in recorded_commands[0]
    assert "a43d19e718b322e1cb3b2aa66f6d37d7945f4b21.zip" in recorded_commands[1][2]
    assert "torch==2.9.1+cu128" in recorded_commands[2]
    assert "torch==2.9.1+cu128" in recorded_commands[3]
    assert "qwen-tts==0.1.1" in recorded_commands[3]
    assert "BreezeBlue/Breeze-TTS-2" in recorded_commands[4][2]

    target_dir = Path(finished.target_dir)
    manifest = json.loads((target_dir / "opentts-managed.json").read_text(encoding="utf-8"))
    assert manifest["model_id"] == "breeze_tts2"
    assert manifest["torch_index"] == "cu128"
    assert manifest["source_revision"] == "a43d19e718b322e1cb3b2aa66f6d37d7945f4b21"
    assert manifest["weights_revision"] == "3e28c5151381a722f1d8661b4118c298caa77aa4"

    instance = get_model_instance("breeze_tts2", settings=get_settings())
    assert instance.status == ModelInstanceStatus.ready
    assert instance.root_path is not None and instance.root_path.resolve() == target_dir.resolve()


def test_provision_recipes_include_accel_packages_and_tolerate_optional_triton_failure(tmp_path: Path, monkeypatch):
    assert any(pkg.startswith("ninja") for pkg in PROVISION_RECIPES["indextts2"].pip_packages)
    assert any(pkg.startswith("triton-windows") for pkg in PROVISION_RECIPES["voxcpm2"].windows_cuda_optional_packages)

    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_PACKAGES_FILE", str(tmp_path / "config" / "model-packages.json"))
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(tmp_path / "models"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    get_settings.cache_clear()
    settings = _make_settings(tmp_path)
    store = ModelProvisionJobStore(tmp_path / "config" / "model-provisions.json")

    def fake_command_runner(cmd: list[str], cwd: Path, _env: dict[str, str], _log_file: Path, _job_id: str) -> None:
        if any("triton-windows" in item for item in cmd):
            raise ProvisionError("triton wheel mirror offline")
        if len(cmd) >= 2 and cmd[1] == "venv":
            venv_python = cwd / ".venv" / "Scripts" / "python.exe"
            venv_python.parent.mkdir(parents=True, exist_ok=True)
            venv_python.write_text("", encoding="utf-8")
        elif len(cmd) >= 2 and cmd[1] == "-c":
            weights_dir = cwd / "weights" / "openbmb__VoxCPM2"
            weights_dir.mkdir(parents=True, exist_ok=True)
            (weights_dir / "config.json").write_text('{"model_type": "voxcpm2"}', encoding="utf-8")
            (weights_dir / "model.safetensors").write_bytes(b"fake-weights")

    runner = ModelProvisionRunner(
        store,
        settings_provider=lambda: settings,
        env_detector=_fake_cuda_env,
        command_runner=fake_command_runner,
        start_worker=False,
    )
    queued = runner.enqueue(
        ProvisionJobRequest(model_id="voxcpm2", activate=False, run_smoke_test=False)
    )
    finished = runner.run_job(queued.id)
    assert finished.status == ProvisionJobStatus.completed
    if sys.platform == "win32":
        assert any("可选加速依赖" in line for line in finished.recent_logs)
