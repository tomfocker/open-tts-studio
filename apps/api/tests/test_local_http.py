import importlib.util
from pathlib import Path

import httpx

from tts_api.adapters.breeze_tts2 import BreezeTts2Adapter, BreezeTts2ServiceManager
from tts_api.adapters.gptsovits import GptSoVitsAdapter, GptSoVitsServiceManager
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
        GptSoVitsServiceManager(settings=settings),
        GptSoVitsAdapter(settings=settings, service_manager=None),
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
