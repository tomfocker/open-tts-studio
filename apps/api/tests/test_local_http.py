import importlib.util
from pathlib import Path

import httpx

from tts_api.adapters.breeze_tts2 import BreezeTts2Adapter, BreezeTts2ServiceManager
from tts_api.adapters.local_http import DirectLocalHttpClient, LOCAL_HTTP_CLIENT
from tts_api.adapters.sensevoice import SenseVoiceServiceManager, SenseVoiceTranscriber
from tts_api.adapters.voxcpm2 import VoxCpm2Adapter, VoxCpm2ServiceManager
from tts_api.adapters.whispera_streaming import WhisperaStreamingServiceManager
from tts_api.config import Settings


def test_direct_local_http_client_bypasses_env_proxy_and_skips_tls_bundle_for_http(monkeypatch):
    recorded_clients = []

    class FakeClient:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.calls = []
            recorded_clients.append(self)

        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return False

        def get(self, url, **kwargs):
            self.calls.append(("GET", url, kwargs))
            return httpx.Response(200, json={"ok": True}, request=httpx.Request("GET", url))

        def post(self, url, **kwargs):
            self.calls.append(("POST", url, kwargs))
            return httpx.Response(200, content=b"wav", request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "Client", FakeClient)

    client = DirectLocalHttpClient()
    res_get = client.get("http://127.0.0.1:8000/health", timeout=0.25)
    res_post = client.post("https://127.0.0.1:8443/tts", data={"text": "hi"}, timeout=30.0)

    assert res_get.status_code == 200
    assert res_post.status_code == 200
    assert len(recorded_clients) == 2
    assert recorded_clients[0].kwargs == {"trust_env": False, "verify": False, "timeout": 0.25}
    assert recorded_clients[0].calls == [("GET", "http://127.0.0.1:8000/health", {})]
    assert recorded_clients[1].kwargs == {"trust_env": False, "verify": True, "timeout": 30.0}
    assert recorded_clients[1].calls == [("POST", "https://127.0.0.1:8443/tts", {"data": {"text": "hi"}})]


def test_all_local_adapters_and_managers_default_to_proxy_bypass_http_client(tmp_path):
    settings = Settings(storage_root=tmp_path, output_dir=tmp_path / "outputs")
    instances = [
        VoxCpm2ServiceManager(settings=settings),
        VoxCpm2Adapter(settings=settings, service_manager=None),
        BreezeTts2ServiceManager(settings=settings),
        BreezeTts2Adapter(settings=settings, service_manager=None),
        SenseVoiceServiceManager(settings=settings),
        SenseVoiceTranscriber(settings=settings, service_manager=SenseVoiceServiceManager(settings=settings)),
        WhisperaStreamingServiceManager(settings=settings),
    ]
    for obj in instances:
        assert obj.http_client is LOCAL_HTTP_CLIENT, f"{type(obj).__name__} must default to LOCAL_HTTP_CLIENT"


def test_voxcpm2_server_keeps_prompt_cache_when_denoiser_not_loaded():
    server_path = Path(__file__).resolve().parents[1] / "tools" / "voxcpm2_server.py"
    spec = importlib.util.spec_from_file_location("voxcpm2_server_prompt_cache_check", server_path)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)

    class DummyTtsModel:
        def build_prompt_cache(self, **_kwargs):
            return {}

        def generate_with_prompt_cache(self, **_kwargs):
            return None, None, None

    class DummyModel:
        def __init__(self, denoiser):
            self.tts_model = DummyTtsModel()
            self.denoiser = denoiser

    runtime = module._ManagedVoxCpm2Runtime(model_dir=".", prompt_cache_capacity=4)
    runtime.model = DummyModel(denoiser=None)
    assert runtime._can_use_prompt_cache(denoise=False) is True
    assert runtime._can_use_prompt_cache(denoise=True) is True

    runtime.model = DummyModel(denoiser=object())
    assert runtime._can_use_prompt_cache(denoise=False) is True
    assert runtime._can_use_prompt_cache(denoise=True) is False


def test_should_probe_loopback_port_only_skips_known_unbound_loopback():
    from tts_api.adapters.local_http import is_loopback_host, should_probe_loopback_port

    assert is_loopback_host("127.0.0.1") is True
    assert is_loopback_host("localhost") is True
    assert is_loopback_host("::1") is True
    assert is_loopback_host("192.168.1.10") is False

    listening = frozenset({8006, 8765})
    assert should_probe_loopback_port("127.0.0.1", 8006, listening) is True
    assert should_probe_loopback_port("127.0.0.1", 8004, listening) is False
    assert should_probe_loopback_port("localhost", 8000, listening) is False
    # Non-loopback host or unknown listening table must still probe.
    assert should_probe_loopback_port("192.168.1.10", 8004, listening) is True
    assert should_probe_loopback_port("127.0.0.1", 8004, None) is True


def test_runtime_workers_prefilters_unbound_loopback_ports(monkeypatch, tmp_path):
    from tts_api import runtime_memory

    probed_timeouts: dict[str, list[float | None]] = {}

    class FakeManager:
        def __init__(self, name: str, host: str = "127.0.0.1", port: int = 8000):
            self.name = name
            self.host = host
            self.port = port
            self.process = None
            self.http_client = LOCAL_HTTP_CLIENT

        def status(self, probe_timeout_seconds=None):
            probed_timeouts.setdefault(self.name, []).append(probe_timeout_seconds)
            return {"loaded": probe_timeout_seconds is not None and self.port == 8006, "managed": False}

    settings = Settings(storage_root=tmp_path, output_dir=tmp_path / "outputs")
    monkeypatch.setattr(runtime_memory, "resolve_runtime_settings", lambda s: s)
    monkeypatch.setattr(runtime_memory, "get_listening_loopback_ports", lambda: frozenset({8006}))
    monkeypatch.setattr(runtime_memory, "get_voxcpm2_service_manager", lambda _s: FakeManager("voxcpm2", port=8000))
    monkeypatch.setattr(runtime_memory, "get_breeze_tts2_service_manager", lambda _s: FakeManager("breeze_tts2", port=8006))
    monkeypatch.setattr(runtime_memory, "get_sensevoice_service_manager", lambda _s: FakeManager("sensevoice", port=8004))

    class FakeIndex:
        def status(self):
            return {"loaded": False, "managed": False}

    monkeypatch.setattr(runtime_memory, "get_indextts2_worker_client", lambda _s: FakeIndex())

    workers = runtime_memory.runtime_workers(settings, detect_external=True)
    assert probed_timeouts == {
        "voxcpm2": [None],
        "breeze_tts2": [0.25],
        "sensevoice": [None],
    }
    assert workers["breeze_tts2"]["loaded"] is True
    assert workers["voxcpm2"]["loaded"] is False


def test_voxcpm2_and_indextts2_shutdown_wait_for_child_exit(tmp_path):
    from tts_api.adapters.indextts2_worker import IndexTts2WorkerClient

    waits: list[float | None] = []

    class FakeStdin:
        def write(self, _data):
            return 0

        def flush(self):
            return None

    class FakeProcess:
        def __init__(self):
            self.terminated = False
            self.stdin = FakeStdin()

        def poll(self):
            return None

        def terminate(self):
            self.terminated = True

        def wait(self, timeout=None):
            waits.append(timeout)
            return 0

    settings = Settings(storage_root=tmp_path, output_dir=tmp_path / "outputs")
    vox = VoxCpm2ServiceManager(settings=settings)
    vox_proc = FakeProcess()
    vox.process = vox_proc
    assert vox.shutdown() is True
    assert vox_proc.terminated is True
    assert waits == [5]

    idx = IndexTts2WorkerClient(settings=settings)
    idx_proc = FakeProcess()
    idx.process = idx_proc
    assert idx.shutdown() is True
    assert waits == [5, 5]


def test_speech_route_reports_synthesizing_stage_for_warm_local_model(monkeypatch, tmp_path):
    from tts_api.routes import speech
    from tts_api.schemas import ModelInfo, SpeechRequest, SpeechResult

    events: list[tuple[str, int, str]] = []
    fake_model = ModelInfo(
        id="breeze_tts2",
        display_name="Breeze TTS 2",
        priority="P1",
        source_url="https://example.com",
        code_license="Apache-2.0",
        weights_license="test",
        commercial_use="restricted",
        recommended_vram_gb=12,
        features=["plain_tts"],
        request_capabilities=[],
        requires_reference_audio=False,
        native_sample_rate=24000,
        adapter="breeze_tts2",
    )

    class FakeRegistry:
        def __init__(self, *_args, **_kwargs):
            pass

        def get_model(self, _model_id):
            return fake_model

    class FakeAdapter:
        def __init__(self, **_kwargs):
            self.on_inference_started = None

        def synthesize(self, _request):
            if callable(self.on_inference_started):
                self.on_inference_started()
            return SpeechResult(
                audio_url="/outputs/test.wav",
                file_path=str(tmp_path / "test.wav"),
                model="breeze_tts2",
                sample_rate=24000,
                duration_seconds=1.5,
            )

    settings = Settings(storage_root=tmp_path, output_dir=tmp_path / "outputs")
    monkeypatch.setattr(speech, "get_settings", lambda: settings)
    monkeypatch.setattr(speech, "ModelRegistry", FakeRegistry)
    monkeypatch.setattr(speech, "get_model_instance", lambda *_a, **_kw: (_ for _ in ()).throw(KeyError("breeze_tts2")))
    monkeypatch.setattr(speech, "release_conflicting_runtimes", lambda *_a, **_kw: [])
    monkeypatch.setattr(speech, "runtime_workers", lambda *_a, **_kw: {"breeze_tts2": {"loaded": True}})
    monkeypatch.setattr(speech, "BreezeTts2Adapter", FakeAdapter)

    speech.synthesize_with_registered_adapter(
        SpeechRequest(model="breeze_tts2", input="测试热态推理阶段"),
        progress_reporter=lambda stage, progress, message: events.append((stage, progress, message)),
    )

    stages = [stage for stage, _pct, _msg in events]
    assert "starting_adapter" in stages
    assert "synthesizing" in stages
    assert stages.count("synthesizing") == 1
    assert stages.index("synthesizing") < stages.index("finalizing")


