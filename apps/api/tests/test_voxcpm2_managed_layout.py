from __future__ import annotations

from io import BytesIO
import importlib.util
from pathlib import Path
import wave

from fastapi.testclient import TestClient
import numpy as np

from tts_api.adapters import voxcpm2 as voxcpm2_module
from tts_api.adapters.indextts2_worker import IndexTts2WorkerClient
from tts_api.adapters.voxcpm2 import VoxCpm2ServiceManager
from tts_api.adapters.whispera_streaming import WhisperaStreamingServiceManager
from tts_api.config import Settings
from tts_api.model_health import check_model_instance
from tts_api.model_instances import ModelInstanceProfile, ModelInstanceStatus, RuntimeType
from tts_api.model_layouts import (
    INDEXTTS2_V25_CHECKPOINTS,
    resolve_indextts2_layout,
    resolve_indextts2_python,
    resolve_voxcpm2_layout,
)


def _load_voxcpm2_server_module():
    script_path = Path(__file__).resolve().parents[1] / "tools" / "voxcpm2_server.py"
    spec = importlib.util.spec_from_file_location("opentts_voxcpm2_server_test", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _create_managed_voxcpm2_root(root: Path) -> tuple[Path, Path]:
    venv_python = root / ".venv" / "Scripts" / "python.exe"
    venv_python.parent.mkdir(parents=True, exist_ok=True)
    venv_python.write_text("", encoding="utf-8")
    weights_dir = root / "weights" / "openbmb__VoxCPM2"
    weights_dir.mkdir(parents=True, exist_ok=True)
    (weights_dir / "config.json").write_text('{"architecture": "voxcpm2"}', encoding="utf-8")
    return venv_python, weights_dir


def _create_legacy_voxcpm2_root(root: Path) -> Path:
    legacy_python = root / "MWAI" / "python.exe"
    legacy_python.parent.mkdir(parents=True, exist_ok=True)
    legacy_python.write_text("", encoding="utf-8")
    (root / "api.py").write_text("# legacy lazy pack\n", encoding="utf-8")
    (root / "models").mkdir(parents=True, exist_ok=True)
    return legacy_python


def test_resolve_voxcpm2_layout_and_health_dual_modes(tmp_path: Path):
    managed_root = tmp_path / "VoxCPM2-managed"
    venv_python, weights_dir = _create_managed_voxcpm2_root(managed_root)

    managed_layout = resolve_voxcpm2_layout(managed_root)
    assert managed_layout.mode == "managed"
    assert managed_layout.python_executable == venv_python
    assert managed_layout.weights_dir == weights_dir
    assert managed_layout.legacy_api_script is None

    managed_health = check_model_instance(
        ModelInstanceProfile(
            model_id="voxcpm2",
            display_name="VoxCPM2",
            runtime_type=RuntimeType.lazy_pack_api,
            root_path=managed_root,
            enabled=True,
        )
    )
    assert managed_health.status == ModelInstanceStatus.ready
    assert managed_health.repair_hint is None

    legacy_root = tmp_path / "VoxCPM2-legacy"
    legacy_python = _create_legacy_voxcpm2_root(legacy_root)
    legacy_layout = resolve_voxcpm2_layout(legacy_root)
    assert legacy_layout.mode == "legacy_lazy_pack"
    assert legacy_layout.python_executable == legacy_python
    assert legacy_layout.legacy_api_script == legacy_root / "api.py"

    legacy_health = check_model_instance(
        ModelInstanceProfile(
            model_id="voxcpm2",
            display_name="VoxCPM2",
            runtime_type=RuntimeType.lazy_pack_api,
            root_path=legacy_root,
            enabled=True,
        )
    )
    assert legacy_health.status == ModelInstanceStatus.ready

    # Interrupted download: .venv + empty weights folder (no config.json) must NOT be ready.
    incomplete_root = tmp_path / "VoxCPM2-incomplete"
    incomplete_python = incomplete_root / ".venv" / "Scripts" / "python.exe"
    incomplete_python.parent.mkdir(parents=True, exist_ok=True)
    incomplete_python.write_text("", encoding="utf-8")
    (incomplete_root / "weights" / "openbmb__VoxCPM2").mkdir(parents=True, exist_ok=True)

    incomplete_layout = resolve_voxcpm2_layout(incomplete_root)
    assert incomplete_layout.mode == "incomplete"
    incomplete_health = check_model_instance(
        ModelInstanceProfile(
            model_id="voxcpm2",
            display_name="VoxCPM2",
            runtime_type=RuntimeType.lazy_pack_api,
            root_path=incomplete_root,
            enabled=True,
        )
    )
    assert incomplete_health.status == ModelInstanceStatus.broken
    assert incomplete_health.repair_hint is not None


def _create_managed_indextts2_root(root: Path) -> tuple[Path, Path, Path]:
    venv_python = root / ".venv" / "Scripts" / "python.exe"
    venv_python.parent.mkdir(parents=True, exist_ok=True)
    venv_python.write_text("", encoding="utf-8")
    source_dir = root / "Index-TTS"
    (source_dir / "indextts").mkdir(parents=True, exist_ok=True)
    (source_dir / "indextts" / "infer_v2_5.py").write_text("# stub\n", encoding="utf-8")
    checkpoints = source_dir / "checkpoints"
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
    (root / "opentts-managed.json").write_text('{"schema": "opentts-managed-model"}', encoding="utf-8")
    return venv_python, source_dir, hf_cache


def test_indextts2_health_accepts_managed_venv_python_and_rejects_incomplete(tmp_path: Path):
    managed_root = tmp_path / "IndexTTS2-managed"
    venv_python, _source_dir, hf_cache = _create_managed_indextts2_root(managed_root)

    assert resolve_indextts2_python(managed_root) == venv_python
    managed_layout = resolve_indextts2_layout(managed_root)
    assert managed_layout.mode == "managed"
    assert managed_layout.model_version == "2.5"
    assert managed_layout.hf_cache_dir == hf_cache

    health = check_model_instance(
        ModelInstanceProfile(
            model_id="indextts2",
            display_name="IndexTTS2",
            runtime_type=RuntimeType.worker_lazy_pack,
            root_path=managed_root,
            enabled=True,
        )
    )
    assert health.status == ModelInstanceStatus.ready

    # Missing an aux file in hf_cache breaks 2.5 readiness.
    (hf_cache / "campplus_cn_common.bin").unlink()
    missing_aux_health = check_model_instance(
        ModelInstanceProfile(
            model_id="indextts2",
            display_name="IndexTTS2",
            runtime_type=RuntimeType.worker_lazy_pack,
            root_path=managed_root,
            enabled=True,
        )
    )
    assert missing_aux_health.status == ModelInstanceStatus.broken

    # Removing a required checkpoint breaks managed layout + readiness.
    (managed_root / "Index-TTS" / "checkpoints" / "gpt.pth").unlink()
    assert resolve_indextts2_layout(managed_root).mode == "incomplete"
    broken_health = check_model_instance(
        ModelInstanceProfile(
            model_id="indextts2",
            display_name="IndexTTS2",
            runtime_type=RuntimeType.worker_lazy_pack,
            root_path=managed_root,
            enabled=True,
        )
    )
    assert broken_health.status == ModelInstanceStatus.broken
    assert broken_health.repair_hint is not None

    # Legacy 2.0 WPy64-310110 pack stays ready without requiring managed manifest or 2.5 files.
    legacy_root = tmp_path / "IndexTTS2-legacy"
    legacy_python = legacy_root / "WPy64-310110" / "python-3.10.11.amd64" / "python.exe"
    legacy_python.parent.mkdir(parents=True, exist_ok=True)
    legacy_python.write_text("", encoding="utf-8")
    (legacy_root / "Index-TTS" / "checkpoints").mkdir(parents=True, exist_ok=True)
    assert resolve_indextts2_layout(legacy_root).mode == "legacy_lazy_pack"
    assert resolve_indextts2_layout(legacy_root).model_version == "2.0"
    legacy_health = check_model_instance(
        ModelInstanceProfile(
            model_id="indextts2",
            display_name="IndexTTS2",
            runtime_type=RuntimeType.worker_lazy_pack,
            root_path=legacy_root,
            enabled=True,
        )
    )
    assert legacy_health.status == ModelInstanceStatus.ready


def test_indextts2_worker_client_managed_environment_and_status(tmp_path: Path):
    managed_root = tmp_path / "IndexTTS2-managed"
    venv_python, _source_dir, hf_cache = _create_managed_indextts2_root(managed_root)
    ffmpeg_dir = tmp_path / "bundled-ffmpeg"
    ffmpeg_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_exe = ffmpeg_dir / "ffmpeg.exe"
    ffmpeg_exe.write_text("", encoding="utf-8")

    settings = Settings(
        workspace_root=tmp_path,
        indextts2_root=managed_root,
        ffmpeg_path=str(ffmpeg_exe),
        task_log_dir=tmp_path / "logs" / "tasks",
    )
    client = IndexTts2WorkerClient(settings=settings)
    assert Path(client.python_executable) == venv_python
    assert client.worker_script.name == "indextts2_worker.py"
    assert client.worker_script.is_file()
    env = client.build_environment()
    assert env["HF_HUB_CACHE"] == str(hf_cache)
    assert str(ffmpeg_dir) in env["PATH"]
    assert client.status()["layout_mode"] == "managed"


def test_voxcpm2_service_manager_launches_managed_server_without_legacy_patches(tmp_path: Path, monkeypatch):
    managed_root = tmp_path / "VoxCPM2-managed"
    venv_python, weights_dir = _create_managed_voxcpm2_root(managed_root)
    settings = Settings(
        workspace_root=tmp_path,
        voxcpm2_root=managed_root,
        task_log_dir=tmp_path / "logs" / "tasks",
        local_api_idle_timeout_seconds=0,
    )

    patch_called = {"asr": False, "compile": False}

    def fail_asr(_root: Path):
        patch_called["asr"] = True

    def fail_compile(_root: Path):
        patch_called["compile"] = True

    monkeypatch.setattr(voxcpm2_module, "ensure_voxcpm2_asr_detached", fail_asr)
    monkeypatch.setattr(voxcpm2_module, "ensure_voxcpm2_windows_compile_safe", fail_compile)

    captured: dict = {}

    class FakeProcess:
        def poll(self):
            return None

        def terminate(self):
            pass

    def fake_popen(cmd, **kwargs):
        captured["cmd"] = cmd
        captured["kwargs"] = kwargs
        return FakeProcess()

    manager = VoxCpm2ServiceManager(settings=settings, popen=fake_popen)
    manager.start()
    try:
        assert patch_called == {"asr": False, "compile": False}
        assert captured["cmd"][0] == str(venv_python)
        assert Path(captured["cmd"][1]).name == "voxcpm2_server.py"
        assert "--model-dir" in captured["cmd"]
        assert str(weights_dir) in captured["cmd"]
        assert captured["kwargs"]["env"]["OPEN_TTS_VOXCPM2_MODEL_DIR"] == str(weights_dir)
        assert captured["kwargs"]["env"]["HF_HOME"] == str(managed_root / "weights")
        assert captured["kwargs"]["env"]["TORCHINDUCTOR_CACHE_DIR"] == str(managed_root / ".cache" / "torchinductor")
        assert captured["kwargs"]["env"]["TRITON_CACHE_DIR"] == str(managed_root / ".cache" / "triton")
        assert manager.status()["layout_mode"] == "managed"
    finally:
        manager.shutdown()


def test_voxcpm2_service_manager_preserves_legacy_lazy_pack_launch(tmp_path: Path, monkeypatch):
    legacy_root = tmp_path / "VoxCPM2-legacy"
    legacy_python = _create_legacy_voxcpm2_root(legacy_root)
    settings = Settings(
        workspace_root=tmp_path,
        voxcpm2_root=legacy_root,
        task_log_dir=tmp_path / "logs" / "tasks",
        local_api_idle_timeout_seconds=0,
    )

    patch_called = {"asr": False, "compile": False}
    monkeypatch.setattr(voxcpm2_module, "ensure_voxcpm2_asr_detached", lambda _root: patch_called.__setitem__("asr", True))
    monkeypatch.setattr(
        voxcpm2_module,
        "ensure_voxcpm2_windows_compile_safe",
        lambda _root: patch_called.__setitem__("compile", True),
    )

    captured: dict = {}

    class FakeProcess:
        def poll(self):
            return None

        def terminate(self):
            pass

    def fake_popen(cmd, **kwargs):
        captured["cmd"] = cmd
        captured["kwargs"] = kwargs
        return FakeProcess()

    manager = VoxCpm2ServiceManager(settings=settings, popen=fake_popen)
    manager.start()
    try:
        assert patch_called == {"asr": True, "compile": True}
        assert captured["cmd"][:4] == [str(legacy_python), "-m", "uvicorn", "api:app"]
        assert captured["kwargs"]["env"]["HF_HOME"] == str(legacy_root / "models")
        assert manager.status()["layout_mode"] == "legacy_lazy_pack"
    finally:
        manager.shutdown()


def test_whispera_streaming_manager_resolves_managed_voxcpm2(tmp_path: Path):
    managed_root = tmp_path / "VoxCPM2-managed"
    venv_python, weights_dir = _create_managed_voxcpm2_root(managed_root)
    repo_root = Path(__file__).resolve().parents[3]
    settings = Settings(
        workspace_root=repo_root,
        voxcpm2_root=managed_root,
        task_log_dir=tmp_path / "logs" / "tasks",
    )

    manager = WhisperaStreamingServiceManager(settings=settings)
    assert manager.python_executable == venv_python
    assert manager.model_path == weights_dir
    env = manager.build_environment()
    assert env["HF_HOME"] == str(managed_root / "weights")


def test_managed_voxcpm2_server_contract_and_modes():
    server_mod = _load_voxcpm2_server_module()

    calls: list[dict] = []

    class FakeTtsModel:
        sample_rate = 48000

    class FakeVoxCpm:
        tts_model = FakeTtsModel()

        def generate(self, **kwargs):
            calls.append(dict(kwargs))
            return np.zeros(4800, dtype=np.float32)

    runtime = server_mod._ManagedVoxCpm2Runtime(model_dir="unused", device="cpu", optimize=False)
    # Prevent background lifespan loader from importing real voxcpm.
    runtime.load = lambda: None  # type: ignore[method-assign]

    app = server_mod.create_server_app(runtime)
    with TestClient(app) as client:
        # Before ready: health reports all_ready=False, /tts returns 503.
        pre_health = client.get("/health")
        assert pre_health.status_code == 200
        assert pre_health.json()["models_loaded"]["all_ready"] is False
        assert client.post("/tts", data={"text": "测试"}).status_code == 503

        # Mark ready with fake model.
        runtime.model = FakeVoxCpm()
        runtime.sample_rate = 48000
        runtime.ready = True

        ready_health = client.get("/health")
        assert ready_health.status_code == 200
        assert ready_health.json()["models_loaded"]["all_ready"] is True
        assert ready_health.json()["managed_server"] == "opentts"

        # 1) Voice design mode
        resp1 = client.post(
            "/tts",
            data={
                "text": "你好世界",
                "control_instruction": "温柔女声，语速偏慢",
                "cfg_value": "2.5",
                "inference_timesteps": "12",
                "normalize": "true",
                "denoise": "false",
            },
        )
        assert resp1.status_code == 200
        assert resp1.headers["content-type"].startswith("audio/wav")
        with wave.open(BytesIO(resp1.content), "rb") as wf:
            assert wf.getnchannels() == 1
            assert wf.getsampwidth() == 2
            assert wf.getframerate() == 48000
            assert wf.getnframes() == 4800
        assert calls[-1]["text"] == "(温柔女声，语速偏慢) 你好世界"
        assert "reference_wav_path" not in calls[-1]
        assert "prompt_wav_path" not in calls[-1]

        # 2) Controllable cloning (audio without prompt_text keeps control_instruction)
        resp2 = client.post(
            "/tts",
            data={"text": "克隆一句", "control_instruction": "播音腔"},
            files={"prompt_audio": ("ref.wav", b"RIFFfakewav", "audio/wav")},
        )
        assert resp2.status_code == 200
        assert calls[-1]["text"] == "(播音腔) 克隆一句"
        assert calls[-1].get("reference_wav_path")
        assert "prompt_wav_path" not in calls[-1]

        # 3) Ultimate cloning (audio + prompt_text drops control_instruction prefix)
        resp3 = client.post(
            "/tts",
            data={"text": "极致克隆", "control_instruction": "应被忽略", "prompt_text": "参考文本"},
            files={"prompt_audio": ("ref.wav", b"RIFFfakewav", "audio/wav")},
        )
        assert resp3.status_code == 200
        assert calls[-1]["text"] == "极致克隆"
        assert calls[-1]["prompt_text"] == "参考文本"
        assert calls[-1].get("prompt_wav_path")
        assert calls[-1].get("reference_wav_path") == calls[-1]["prompt_wav_path"]

        # 4) Empty text -> 400
        assert client.post("/tts", data={"text": "   "}).status_code == 400


def test_managed_voxcpm2_server_prompt_cache_lru_and_safe_compile(monkeypatch):
    server_mod = _load_voxcpm2_server_module()
    build_calls: list[dict] = []
    gen_calls: list[dict] = []

    class FakeWav:
        def __init__(self, arr):
            self._arr = arr

        def squeeze(self, _dim):
            return self

        def cpu(self):
            return self

        def numpy(self):
            return self._arr

    class FakeTtsModel:
        sample_rate = 48000
        device = "cuda:0"

        def __init__(self):
            self.base_lm = type("LM", (), {"forward_step": lambda _self: "base"})()
            self.residual_lm = type("LM", (), {"forward_step": lambda _self: "res"})()
            self.feat_decoder = type("Dec", (), {"estimator": lambda: "est"})()
            self.feat_encoder = lambda: "enc"
            self.warmups = 0

        def generate(self, **_kwargs):
            self.warmups += 1
            return FakeWav(np.zeros(480, dtype=np.float32))

        def build_prompt_cache(self, **kwargs):
            build_calls.append(dict(kwargs))
            return {"tag": len(build_calls), "prompt_text": kwargs.get("prompt_text")}

        def generate_with_prompt_cache(self, **kwargs):
            gen_calls.append(dict(kwargs))
            return FakeWav(np.zeros(4800, dtype=np.float32)), None, None

    class FakeVoxCpm:
        def __init__(self):
            self.tts_model = FakeTtsModel()
            self.text_normalizer = type("Norm", (), {"normalize": lambda _self, s: s})()

    runtime = server_mod._ManagedVoxCpm2Runtime(
        model_dir="unused",
        device="cuda",
        optimize="auto",
        prompt_cache_capacity=2,
    )
    runtime.load = lambda: None  # type: ignore[method-assign]
    runtime.model = FakeVoxCpm()
    runtime.sample_rate = 48000
    runtime.ready = True

    # Test selective safe compile: compiles only the 3 fixed-shape hot loops, never feat_encoder.
    compiled_targets: list[tuple[object, dict]] = []
    orig_encoder = runtime.model.tts_model.feat_encoder

    def fake_compile(fn, **kwargs):
        compiled_targets.append((fn, kwargs))
        return lambda *a, **kw: fn(*a, **kw)

    fake_torch = type(
        "FakeTorch",
        (),
        {
            "cuda": type("FakeCuda", (), {"is_available": staticmethod(lambda: True)})(),
            "compile": staticmethod(fake_compile),
        },
    )()
    monkeypatch.setattr(server_mod.importlib.util, "find_spec", lambda name: object() if name == "triton" else None)
    mode = runtime._maybe_apply_safe_compile(fake_torch)
    assert mode == "triton_reduce_overhead"
    assert len(compiled_targets) == 3
    assert all(kw == {"mode": "reduce-overhead", "fullgraph": True} for _, kw in compiled_targets)
    assert runtime.model.tts_model.feat_encoder is orig_encoder
    assert runtime.model.tts_model.warmups == 1

    # Test Prompt Cache LRU hits/misses across repeated requests and eviction.
    app = server_mod.create_server_app(runtime)
    with TestClient(app) as client:
        for txt in ("第一句", "第二句"):
            resp = client.post(
                "/tts",
                data={"text": txt, "prompt_text": "参考文本"},
                files={"prompt_audio": ("a.wav", b"AUDIO_A", "audio/wav")},
            )
            assert resp.status_code == 200
        # Same audio, controllable clone (no prompt_text) is a distinct cache key.
        resp_ref = client.post(
            "/tts",
            data={"text": "第三句", "control_instruction": "温柔"},
            files={"prompt_audio": ("a.wav", b"AUDIO_A", "audio/wav")},
        )
        assert resp_ref.status_code == 200
        # Third distinct audio evicts the oldest entry (capacity=2).
        resp_b = client.post(
            "/tts",
            data={"text": "第四句"},
            files={"prompt_audio": ("b.wav", b"AUDIO_B", "audio/wav")},
        )
        assert resp_b.status_code == 200
        health = client.get("/health").json()

    assert len(build_calls) == 3
    assert len(gen_calls) == 4
    assert gen_calls[0]["prompt_cache"] is gen_calls[1]["prompt_cache"]
    assert health["prompt_cache_size"] == 2
    assert health["prompt_cache_hits"] == 1
    assert health["prompt_cache_misses"] == 3
