"""Breeze host/HTTP contract tests with no CUDA, checkpoint or real worker."""

from io import BytesIO
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock, call
import wave

from fastapi.testclient import TestClient
import httpx
import pytest

from tools import breeze_tts2_server as server
from tts_api.adapters import breeze_tts2 as breeze
from tts_api.config import Settings
from tts_api.schemas import SpeechRequest


def wav_bytes(sample_rate: int = 22050, frames: int = 11025) -> bytes:
    buffer = BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(sample_rate)
        output.writeframes(b"\x00\x00" * frames)
    return buffer.getvalue()


@pytest.fixture
def settings(tmp_path, monkeypatch):
    for key in ("ROOT", "API_HOST", "API_PORT"):
        monkeypatch.delenv(f"OPEN_TTS_BREEZE_TTS2_{key}", raising=False)
    monkeypatch.delenv("OPEN_TTS_MODEL_STORE_ROOT", raising=False)
    return Settings(
        workspace_root=tmp_path,
        storage_root=tmp_path,
        output_dir=tmp_path / "outputs",
        task_log_dir=tmp_path / "logs" / "tasks",
        ffmpeg_path=str(tmp_path / "ffmpeg" / "ffmpeg.exe"),
        local_api_idle_timeout_seconds=10,
    )


@pytest.mark.parametrize(
    ("with_reference", "prompt", "emotion", "instruction", "explicit_cfg", "effective_cfg"),
    [
        (True, None, None, None, None, 1.0),
        (False, "清亮", None, "清亮", None, 4.0),
        (True, "清亮", "轻声", "清亮\n轻声", None, 4.0),
        (False, None, None, None, None, 1.0),
        (True, None, "轻声", "轻声", 2.5, 2.5),
    ],
)
def test_adapter_multipart_and_wav(
    settings, tmp_path, monkeypatch, with_reference, prompt, emotion, instruction, explicit_cfg, effective_cfg
):
    reference = tmp_path / "参考音频.wav"
    reference.write_bytes(wav_bytes(24000, 2400))
    result_wav = wav_bytes()
    runtime = Mock(spec=server.BreezeTts2Runtime)

    def generate(request, cfg, audio):
        assert request["text"] == "[笑] 你好。(laugh) Hello!"
        assert request.get("instruction") == instruction
        assert cfg == effective_cfg
        if with_reference:
            assert request["ref_text"] == "准确原文。"
            assert audio.read() == reference.read_bytes()
        else:
            assert audio is None
            assert "ref_text" not in request
        return result_wav

    runtime.synthesize.side_effect = generate
    manager = Mock(spec=breeze.BreezeTts2ServiceManager)
    metadata = Mock(wraps=breeze.probe_audio_metadata)
    monkeypatch.setattr(breeze, "probe_audio_metadata", metadata)

    with TestClient(server.create_server_app(runtime), base_url="http://127.0.0.1:8006") as client:
        # The ASGI application parses the adapter's actual multipart encoding.
        http = SimpleNamespace(post=lambda url, files, timeout: client.post(url, files=files))
        adapter = breeze.BreezeTts2Adapter(settings, http_client=http, service_manager=manager)
        result = adapter.synthesize(SpeechRequest(
            model=breeze.MODEL_ID,
            input="[笑] 你好。(laugh) Hello!",
            reference_audio=str(reference) if with_reference else None,
            reference_text="准确原文。" if with_reference else None,
            voice_prompt=prompt,
            emotion=emotion,
            cfg=explicit_cfg,
        ))

    assert manager.method_calls == [call.begin_request(), call.ensure_started(), call.finish_request()]
    runtime.synthesize.assert_called_once()
    output = Path(result.file_path)
    assert output.read_bytes() == result_wav
    assert output.name.endswith("-[笑] 你好.wav")
    metadata.assert_called_once_with(output, settings.ffmpeg_path)
    assert result.model == breeze.MODEL_ID
    assert result.audio_url == f"/outputs/{output.name}"
    assert (result.sample_rate, result.duration_seconds) == (22050, 0.5)


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"reference_audio": "missing.wav"}, "必须同时提供"),
        ({"reference_text": "参考文字"}, "必须同时提供"),
        ({"reference_audio": "missing.wav", "reference_text": "  "}, "必须同时提供"),
        ({"cfg": 2.0}, "只支持 cfg=1.0"),
        ({"cfg": 2.0, "reference_audio": "missing.wav", "reference_text": "有原文"}, "只支持 cfg=1.0"),
    ],
)
def test_adapter_rejects_invalid_modes_before_warming_up(settings, overrides, message):
    manager = Mock(spec=breeze.BreezeTts2ServiceManager)
    client = Mock()
    adapter = breeze.BreezeTts2Adapter(settings, http_client=client, service_manager=manager)
    with pytest.raises(ValueError, match=message):
        adapter.synthesize(SpeechRequest(model=breeze.MODEL_ID, input="你好。", **overrides))
    assert not manager.method_calls
    client.post.assert_not_called()


@pytest.mark.parametrize(
    ("data", "files", "message"),
    [
        ({"ref_text": "参考文字"}, {}, "必须同时提供"),
        ({}, {"ref_audio": ("audio.wav", b"audio")}, "必须同时提供"),
        ({"cfg_scale": "2"}, {}, "只支持 cfg_scale=1.0"),
        (
            {"cfg_scale": "2", "ref_text": "参考文字"},
            {"ref_audio": ("audio.wav", b"audio")},
            "只支持 cfg_scale=1.0",
        ),
        ({"cfg_scale": "7", "instruction": "轻声"}, {}, "1.0 到 6.0"),
    ],
)
def test_server_rejects_invalid_modes_before_inference(data, files, message):
    runtime = Mock(spec=server.BreezeTts2Runtime)
    with TestClient(server.create_server_app(runtime)) as client:
        response = client.post("/tts", data={"text": "你好", **data}, files=files)
    assert response.status_code == 400
    assert message in response.json()["detail"]
    runtime.synthesize.assert_not_called()


def test_adapter_inference_timeout_forces_shutdown_and_releases_request(settings):
    manager = Mock(spec=breeze.BreezeTts2ServiceManager, log_path=Path("breeze.log"))
    manager.force_shutdown.return_value = True
    client = Mock()
    client.post.side_effect = httpx.ReadTimeout("inference timed out")
    adapter = breeze.BreezeTts2Adapter(settings, http_client=client, service_manager=manager)
    with pytest.raises(RuntimeError, match="推理超过 180 秒"):
        adapter.synthesize(SpeechRequest(model=breeze.MODEL_ID, input="你好。"))
    assert manager.method_calls == [
        call.begin_request(), call.ensure_started(), call.force_shutdown(), call.finish_request()
    ]
    assert not settings.output_dir.exists()


def make_snapshot(directory: Path) -> None:
    for name in (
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
        path = directory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"dummy")
    (directory / "model.safetensors.index.json").write_text(
        '{"weight_map":{"layer1":"model-00001-of-00002.safetensors","layer2":"model-00002-of-00002.safetensors"}}',
        encoding="utf-8",
    )


@pytest.fixture
def layout_root(settings):
    root = settings.workspace_root / "models" / "Breeze-TTS-2"
    python = root / ".venv" / "Scripts" / "python.exe"
    python.parent.mkdir(parents=True)
    python.touch()
    make_snapshot(root / "weights" / "mirror" / "snapshots" / "release")
    (root / "opentts-managed.json").write_text(
        '{"schema":"opentts-managed-model","version":1,"weights_dir":"X:/old/path"}', encoding="utf-8"
    )
    return root


def test_layout_recognizes_manifest_and_prefers_complete_flat_weights(layout_root):
    layout = breeze.resolve_breeze_tts2_layout(layout_root)
    assert layout.mode == "managed"
    assert layout.weights_dir == layout_root / "weights" / "mirror" / "snapshots" / "release"
    assert layout.manifest_path == layout_root / "opentts-managed.json"

    make_snapshot(layout_root / "weights")
    assert breeze.resolve_breeze_tts2_layout(layout_root).weights_dir == layout_root / "weights"
    (layout_root / "weights" / "model-00002-of-00002.safetensors").write_bytes(b"")
    assert breeze.resolve_breeze_tts2_layout(layout_root).weights_dir == layout.weights_dir


def test_layout_can_use_posix_venv(tmp_path):
    python = tmp_path / ".venv" / "bin" / "python"
    python.parent.mkdir(parents=True)
    python.touch()
    assert breeze.resolve_breeze_tts2_layout(tmp_path).python_executable == python


class ManualTimer:
    def __init__(self, delay, callback):
        self.delay = delay
        self.callback = callback
        self.start = Mock()
        self.cancel = Mock()
        self.daemon = False


@pytest.fixture
def worker(settings, layout_root, monkeypatch):
    now = [0.0]

    def advance(interval):
        now[0] += interval

    process = Mock(spec=subprocess.Popen)
    process.poll.return_value = None

    def terminate():
        process.poll.return_value = 0

    process.terminate.side_effect = terminate
    spawn = Mock(return_value=process)
    client = Mock()
    timers = []

    def create_timer(delay, callback):
        timer = ManualTimer(delay, callback)
        timers.append(timer)
        return timer

    manager = breeze.BreezeTts2ServiceManager(
        settings=settings,
        popen=spawn,
        http_client=client,
        startup_timeout_seconds=2.0,
        timer_factory=create_timer,
        now_factory=lambda: now[0],
        monotonic_factory=lambda: now[0],
        sleep=Mock(side_effect=advance),
    )
    repo = layout_root / "repo"
    for name in ("breeze_infer/runtime.py", "models/fast_streaming.py"):
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    monkeypatch.setenv("PYTHONPATH", "X:/launcher")
    yield SimpleNamespace(
        manager=manager, process=process, spawn=spawn, client=client, timers=timers,
        advance=advance, now=now, root=layout_root,
    )
    manager.force_shutdown()


def health(*, ready=False, error=None, status_code=200):
    return httpx.Response(
        status_code, request=httpx.Request("GET", "http://127.0.0.1:8006/health"),
        json={
            "managed_server": breeze.SERVER_ID,
            "models_loaded": {"tts": ready, "all_ready": ready},
            "error": error,
            "loading": not ready and not error,
            "fast_mode": False,
            "sample_rate": 24000 if ready else None,
        },
    )


def test_worker_distinguishes_health_from_readiness(worker):
    worker.client.get.return_value = health()
    assert worker.manager.is_healthy()
    assert not worker.manager.is_ready()
    worker.client.get.return_value = health(ready=True)
    assert worker.manager.is_ready()


def test_worker_warmup_and_child_environment(worker):
    worker.client.get.side_effect = [httpx.ConnectError("starting"), health(), health(ready=True)]
    worker.manager.ensure_started()

    worker.spawn.assert_called_once()
    command, = worker.spawn.call_args.args
    options = worker.spawn.call_args.kwargs
    assert command[0] == str(worker.root / ".venv" / "Scripts" / "python.exe")
    assert Path(command[1]).name == "breeze_tts2_server.py"
    assert command[2:] == [
        "--model-dir", str(worker.root / "weights" / "mirror" / "snapshots" / "release"),
        "--host", "127.0.0.1", "--port", "8006",
    ]
    assert options["creationflags"] == (subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    environment = options["env"]
    assert environment["PYTHONPATH"] == str(worker.root / "repo")
    assert environment["PYTHONIOENCODING"] == "utf-8"
    assert environment["HF_HUB_OFFLINE"] == environment["TRANSFORMERS_OFFLINE"] == "1"
    for key in ("HF_HOME", "TORCH_HOME", "MODELSCOPE_CACHE"):
        assert Path(environment[key]).is_relative_to(worker.root)
    path = environment["PATH"].split(os.pathsep)
    assert path[0] == str(worker.root / ".venv" / "Lib" / "site-packages" / "torch" / "lib")
    assert path[1] == str(worker.root / ".venv" / "Scripts")
    assert str(Path(worker.manager.settings.ffmpeg_path).parent) in path
    assert worker.manager.sleep.call_count == 2
    assert worker.manager.status()["loaded"] is True


def test_worker_reports_mid_start_crash(worker):
    def check_health(url, timeout):
        if worker.client.get.call_count == 1:
            raise httpx.ConnectError("not started")
        if worker.client.get.call_count == 2:
            return health()
        worker.process.poll.return_value = 27
        raise httpx.ConnectError("child exited")

    worker.client.get.side_effect = check_health
    with pytest.raises(RuntimeError, match="退出码 27"):
        worker.manager.ensure_started()
    assert worker.manager.process is None
    worker.process.terminate.assert_not_called()


@pytest.mark.parametrize("status_code", [200, 503])
def test_worker_exits_immediately_on_reported_load_error(worker, status_code):
    worker.client.get.side_effect = [
        httpx.ConnectError("not started"), health(error="此 GPU 不支持 BF16", status_code=status_code)
    ]
    with pytest.raises(RuntimeError, match="此 GPU 不支持 BF16"):
        worker.manager.ensure_started()
    worker.manager.sleep.assert_called_once()
    worker.process.terminate.assert_called_once()
    assert worker.manager.active_requests == 0


def test_worker_times_out_and_releases_stuck_child(worker):
    worker.client.get.side_effect = httpx.ConnectError("not listening")
    with pytest.raises(TimeoutError, match="模型加载超时"):
        worker.manager.ensure_started()
    assert worker.now[0] == pytest.approx(2.0)
    worker.process.terminate.assert_called_once()
    assert worker.manager.process is None


def test_idle_timer_and_manual_release_respect_the_active_request(worker):
    worker.manager.start()
    old_timer = worker.timers[-1]
    worker.manager.begin_request()
    old_timer.cancel.assert_called_once()

    worker.advance(15)
    old_timer.callback()
    assert not worker.manager.shutdown()
    worker.process.terminate.assert_not_called()

    worker.manager.finish_request()
    new_timer = worker.timers[-1]
    assert new_timer.delay == 10.0
    worker.advance(10)
    new_timer.callback()
    worker.process.terminate.assert_called_once()
    worker.process.wait.assert_called_once_with(timeout=5)
    assert worker.manager.status()["state"] == "released"


@pytest.mark.parametrize(
    ("cuda", "bf16", "message"), [(False, False, "NVIDIA CUDA"), (True, False, "原生 BF16")]
)
def test_cuda_preflight_reports_health_without_loading_weights(tmp_path, monkeypatch, cuda, bf16, message):
    check_bf16 = Mock(return_value=bf16)
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(cuda=SimpleNamespace(
        is_available=Mock(return_value=cuda), is_bf16_supported=check_bf16
    )))
    thread = Mock()
    make_thread = Mock(return_value=thread)
    monkeypatch.setattr(server, "Thread", make_thread)
    runtime = server.BreezeTts2Runtime(tmp_path / "missing-weights")

    with TestClient(server.create_server_app(runtime)) as client:
        thread.start.assert_called_once()
        assert client.get("/health").json()["loading"] is True
        make_thread.call_args.kwargs["target"]()
        payload = client.get("/health").json()
        assert message in payload["error"]
        assert payload["loading"] is False
        assert payload["models_loaded"] == {"tts": False, "all_ready": False}
        assert payload["fast_mode"] is False
    if cuda:
        check_bf16.assert_called_once_with(including_emulation=False)
    else:
        check_bf16.assert_not_called()


def test_worker_calls_pinned_runtime_in_eager_and_uses_its_sample_rate(tmp_path, monkeypatch):
    tokenizer, model, audio_tokenizer = object(), object(), object()
    load_runtime = Mock(return_value=(tokenizer, model, audio_tokenizer))
    update_generation = Mock()
    load_config = Mock()
    waveform = object()
    upstream = Mock(sample_rate=32000)
    upstream.iter_audio_chunks.return_value = iter([SimpleNamespace(audio=waveform)])
    build_runtime = Mock(return_value=upstream)
    cuda = SimpleNamespace(is_available=lambda: True, is_bf16_supported=Mock(return_value=True))
    template = object()
    encoded = {"inputs": object()}
    reference_paths = []

    def prepare(text_tokenizer, speech_tokenizer, network, requests, selected, **guidance):
        assert (text_tokenizer, speech_tokenizer, network, selected) == (tokenizer, audio_tokenizer, model, template)
        assert guidance == {"guidance_scale": 4.0, "guidance_scale_ref": None, "guidance_scale_ins": None}
        request, = requests
        assert request["text"] == "[笑]你好。(laugh)"
        assert request["instruction"] == "轻声"
        assert request["ref_text"] == "原文"
        ref_path = Path(request["ref_audio_path"])
        assert ref_path.read_bytes() == b"mock audio"
        reference_paths.append(ref_path)
        return encoded

    expected = wav_bytes(32000, 16000)
    wav = Mock()
    wav.tell.return_value = 16000
    wav_context = Mock()
    wav_context.__enter__ = Mock(return_value=wav)
    wav_context.__exit__ = Mock(return_value=False)

    def open_wav(buffer, **options):
        assert options == {"mode": "w", "samplerate": 32000, "channels": 1, "format": "WAV", "subtype": "PCM_16"}
        wav.write.side_effect = lambda _audio: buffer.write(expected)
        return wav_context

    select_template = Mock(return_value="ref_edit_tata")
    get_template = Mock(return_value=template)
    for name, module in {
        "torch": SimpleNamespace(cuda=cuda),
        "soundfile": SimpleNamespace(SoundFile=open_wav),
        "breeze_infer.runtime": SimpleNamespace(
            load_runtime=load_runtime, update_generation_config_for_breeze=update_generation
        ),
        "breeze_infer.templates": SimpleNamespace(
            prepare_inputs=prepare, select_template_name=select_template, get_template=get_template
        ),
        "models.fast_streaming": SimpleNamespace(
            FastBreezeStreamingRuntime=build_runtime, FastStreamingConfig=load_config
        ),
    }.items():
        monkeypatch.setitem(sys.modules, name, module)

    runtime = server.BreezeTts2Runtime(tmp_path, fast_mode="eager")
    runtime._load()
    with TestClient(server.create_server_app(runtime)) as client:
        health_payload = client.get("/health").json()
        response = client.post(
            "/tts",
            data={"text": "[笑]你好。(laugh)", "instruction": "轻声", "ref_text": "原文"},
            files={"ref_audio": ("ignored.wav", b"mock audio")},
        )

    assert health_payload["models_loaded"]["all_ready"] is True
    assert health_payload["sample_rate"] == 32000
    load_runtime.assert_called_once_with(tmp_path, device="cuda:0", attn_implementation="eager")
    update_generation.assert_called_once_with(model)
    assert load_config.call_args.kwargs["fast_all"] is False
    build_runtime.assert_called_once_with(model, audio_tokenizer, load_config.return_value, tokenizer=tokenizer)
    get_template.assert_called_once_with("ref_edit_tata")
    upstream.iter_audio_chunks.assert_called_once_with(encoded, request_id=select_template.call_args.args[0]["id"])
    wav.write.assert_called_once_with(waveform)
    assert response.headers["content-type"] == "audio/wav"
    assert response.content == expected
    assert not reference_paths[0].exists()


def test_force_release_kills_child_if_terminate_does_not_finish(worker):
    worker.manager.start()
    worker.manager.begin_request()
    worker.process.wait.side_effect = [subprocess.TimeoutExpired("breeze", 5), 0]
    assert worker.manager.force_shutdown()
    worker.process.kill.assert_called_once()
    assert worker.manager.active_requests == 1
    worker.manager.finish_request()
    assert worker.manager.active_requests == 0
    assert worker.manager.process is None


def test_settings_fallback_honors_model_store_and_endpoint(settings, tmp_path, monkeypatch):
    model_store = tmp_path / "custom store"
    monkeypatch.setenv("OPEN_TTS_MODEL_STORE_ROOT", str(model_store))
    monkeypatch.setenv("OPEN_TTS_BREEZE_TTS2_API_HOST", "localhost")
    monkeypatch.setenv("OPEN_TTS_BREEZE_TTS2_API_PORT", "8016")
    status = breeze.get_breeze_tts2_status(settings)
    assert status["api_base"] == "http://localhost:8016"
    assert status["root"] == str(model_store / "Breeze-TTS-2")
    assert not status["managed"]
    assert not breeze.release_breeze_tts2_service(settings)


def test_breeze_server_preserves_whitelisted_reference_suffix(tmp_path, monkeypatch):
    tokenizer, model, audio_tokenizer = object(), object(), object()
    load_runtime = Mock(return_value=(tokenizer, model, audio_tokenizer))
    update_generation = Mock()
    load_config = Mock()
    upstream = Mock(sample_rate=24000)
    upstream.iter_audio_chunks.return_value = iter([SimpleNamespace(audio=b"pcm")])
    build_runtime = Mock(return_value=upstream)
    cuda = SimpleNamespace(is_available=lambda: True, is_bf16_supported=Mock(return_value=True))
    captured_suffixes: list[str] = []

    def prepare(_tk, _atk, _m, requests, _tpl, **_kwargs):
        captured_suffixes.append(Path(requests[0]["ref_audio_path"]).suffix)
        return {"ok": True}

    expected = wav_bytes(24000, 12000)
    wav = Mock()
    wav.tell.return_value = 12000
    wav_ctx = Mock()
    wav_ctx.__enter__ = Mock(return_value=wav)
    wav_ctx.__exit__ = Mock(return_value=False)

    def open_wav(buffer, **_options):
        wav.write.side_effect = lambda _audio: buffer.write(expected)
        return wav_ctx

    for name, module in {
        "torch": SimpleNamespace(cuda=cuda),
        "soundfile": SimpleNamespace(SoundFile=open_wav),
        "breeze_infer.runtime": SimpleNamespace(
            load_runtime=load_runtime, update_generation_config_for_breeze=update_generation
        ),
        "breeze_infer.templates": SimpleNamespace(
            prepare_inputs=prepare,
            select_template_name=Mock(return_value="ref_clone_tata"),
            get_template=Mock(return_value=object()),
        ),
        "models.fast_streaming": SimpleNamespace(
            FastBreezeStreamingRuntime=build_runtime, FastStreamingConfig=load_config
        ),
    }.items():
        monkeypatch.setitem(sys.modules, name, module)

    runtime = server.BreezeTts2Runtime(tmp_path, fast_mode="eager")
    runtime._load()
    with TestClient(server.create_server_app(runtime)) as client:
        response = client.post(
            "/tts",
            data={"text": "测试", "ref_text": "原文"},
            files={"ref_audio": ("clip.mp3", b"fake-mp3")},
        )
    assert response.status_code == 200
    assert captured_suffixes == [".mp3"]


def test_capability_and_batch_project_cfg_bounds_for_voxcpm2_and_breeze(tmp_path, monkeypatch):
    from tts_api.config import get_settings
    from tts_api.main import create_app
    from tts_api.model_capabilities import validate_speech_request_capabilities
    from tts_api.registry import ModelRegistry

    registry = ModelRegistry(get_settings().model_registry_path)
    vox_model = registry.get_model("voxcpm2")
    breeze_model = registry.get_model("breeze_tts2")

    # VoxCPM2 keeps its <= 3.0 cap even though SpeechRequest allows up to 6.0.
    with pytest.raises(ValueError, match="3.0"):
        validate_speech_request_capabilities(vox_model, SpeechRequest(model="voxcpm2", input="你好", cfg=4.0))
    validate_speech_request_capabilities(vox_model, SpeechRequest(model="voxcpm2", input="你好", cfg=3.0))

    # Breeze accepts cfg=4.0 with voice_prompt/emotion, rejects non-1.0 cfg without instruction.
    validate_speech_request_capabilities(
        breeze_model, SpeechRequest(model="breeze_tts2", input="你好", voice_prompt="清亮女声", cfg=4.0)
    )
    with pytest.raises(ValueError, match="cfg=1.0"):
        validate_speech_request_capabilities(breeze_model, SpeechRequest(model="breeze_tts2", input="你好", cfg=4.0))

    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    get_settings.cache_clear()
    with TestClient(create_app()) as client:
        bad_vox = client.post(
            "/v1/projects",
            json={"title": "vox-bad", "model": "voxcpm2", "segments": [{"text": "你好"}], "cfg": 4.0},
        )
        assert bad_vox.status_code == 422

        ok_breeze = client.post(
            "/v1/projects",
            json={"title": "breeze-ok", "model": "breeze_tts2", "segments": [{"text": "你好"}], "emotion": "轻声", "cfg": 4.0},
        )
        assert ok_breeze.status_code == 200
        project_id = ok_breeze.json()["id"]

        bad_patch = client.patch(f"/v1/projects/{project_id}", json={"model": "voxcpm2"})
        assert bad_patch.status_code == 422


def test_verify_breeze_tts2_weight_digests_detects_mismatch_and_passes(tmp_path):
    import hashlib
    from tts_api.model_layouts import verify_breeze_tts2_weight_digests

    make_snapshot(tmp_path)
    sample = tmp_path / "tokenizer.json"
    data = b"verified-tokenizer-bytes"
    sample.write_bytes(data)
    digest = hashlib.sha256(data).hexdigest()

    assert verify_breeze_tts2_weight_digests(tmp_path, (("tokenizer.json", len(data), digest),)) == []
    size_errors = verify_breeze_tts2_weight_digests(tmp_path, (("tokenizer.json", len(data) + 1, digest),))
    assert size_errors and "大小不匹配" in size_errors[0]
    sha_errors = verify_breeze_tts2_weight_digests(tmp_path, (("tokenizer.json", len(data), "0" * 64),))
    assert sha_errors and "SHA-256" in sha_errors[0]


def test_breeze_auto_fast_mode_uses_sdpa_pure_cudagraphs_and_ref_cache(tmp_path, monkeypatch):
    tokenizer, model, audio_tokenizer = object(), object(), object()
    load_runtime = Mock(return_value=(tokenizer, model, audio_tokenizer))
    update_generation = Mock()
    config_calls = []

    def fake_config(**kwargs):
        config_calls.append(kwargs)
        return SimpleNamespace(**kwargs)

    depth_init_kwargs = []

    class FakeDepthDecoderGraph:
        def __init__(self, *args, **kwargs):
            depth_init_kwargs.append(dict(kwargs))

    upstream = Mock(sample_rate=24000)
    upstream.iter_audio_chunks.side_effect = [
        iter([SimpleNamespace(audio=b"pcm1")]),
        iter([SimpleNamespace(audio=b"pcm2")]),
    ]
    build_runtime = Mock(return_value=upstream)

    matmul_cfg = SimpleNamespace(allow_tf32=False)
    cudnn_cfg = SimpleNamespace(allow_tf32=False, benchmark=True)
    precision_calls = []
    fake_torch = SimpleNamespace(
        cuda=SimpleNamespace(is_available=lambda: True, is_bf16_supported=Mock(return_value=True)),
        backends=SimpleNamespace(cuda=SimpleNamespace(matmul=matmul_cfg), cudnn=cudnn_cfg),
        set_float32_matmul_precision=lambda mode: precision_calls.append(mode),
    )

    class FakeTensor:
        def __init__(self, tag):
            self.tag = tag

        def detach(self):
            return self

        def cpu(self):
            return self

        def contiguous(self):
            return self

        def clone(self):
            return FakeTensor(self.tag)

    encode_calls = []

    def raw_encode(_audio_tok, audio_path):
        encode_calls.append(Path(audio_path).read_bytes())
        return FakeTensor("codes")

    templates_mod = SimpleNamespace(
        _encode_prompt_audio=raw_encode,
        select_template_name=Mock(return_value="ref_edit_tata"),
        get_template=Mock(return_value=object()),
    )

    def prepare(_tk, atk, _m, requests, _tpl, **_kwargs):
        # Simulate ref_edit_tata calling _encode_prompt_audio twice (positive + negative CFG branches).
        ref_path = requests[0]["ref_audio_path"]
        c1 = templates_mod._encode_prompt_audio(atk, ref_path)
        c2 = templates_mod._encode_prompt_audio(atk, ref_path)
        assert c1.tag == c2.tag == "codes"
        return {"ok": True}

    templates_mod.prepare_inputs = prepare

    expected = wav_bytes(24000, 12000)
    wav = Mock()
    wav.tell.return_value = 12000
    wav_ctx = Mock()
    wav_ctx.__enter__ = Mock(return_value=wav)
    wav_ctx.__exit__ = Mock(return_value=False)

    def open_wav(buffer, **_options):
        wav.write.side_effect = lambda _audio: buffer.write(expected)
        return wav_ctx

    fast_streaming_mod = SimpleNamespace(
        FastBreezeStreamingRuntime=build_runtime,
        FastStreamingConfig=fake_config,
        DepthDecoderGraph=FakeDepthDecoderGraph,
    )
    for name, module in {
        "torch": fake_torch,
        "soundfile": SimpleNamespace(SoundFile=open_wav),
        "breeze_infer.runtime": SimpleNamespace(
            load_runtime=load_runtime, update_generation_config_for_breeze=update_generation
        ),
        "breeze_infer.templates": templates_mod,
        "models.fast_streaming": fast_streaming_mod,
    }.items():
        monkeypatch.setitem(sys.modules, name, module)

    runtime = server.BreezeTts2Runtime(tmp_path)
    runtime._load()

    # Pure CUDA Graph wrapper must force fast=False on DepthDecoderGraph without Triton.
    fast_streaming_mod.DepthDecoderGraph(fast=True)
    assert depth_init_kwargs == [{"fast": False}]
    assert matmul_cfg.allow_tf32 is True
    assert cudnn_cfg.allow_tf32 is True
    assert cudnn_cfg.benchmark is False
    assert precision_calls == ["high"]
    load_runtime.assert_called_once_with(tmp_path, device="cuda:0", attn_implementation="sdpa")
    assert config_calls[-1]["fast_all"] is None
    assert config_calls[-1]["fast_backbone_decode"] is True
    assert config_calls[-1]["fast_depth_decoder"] is True
    assert config_calls[-1]["fast_codec"] is False

    with TestClient(server.create_server_app(runtime)) as client:
        r1 = client.post(
            "/tts",
            data={"text": "第一句", "instruction": "轻声", "ref_text": "原文"},
            files={"ref_audio": ("ref.wav", b"same-audio-bytes")},
        )
        r2 = client.post(
            "/tts",
            data={"text": "第二句", "instruction": "轻声", "ref_text": "原文"},
            files={"ref_audio": ("ref.wav", b"same-audio-bytes")},
        )
        health_payload = client.get("/health").json()

    assert r1.status_code == 200 and r2.status_code == 200
    # 2 requests x 2 CFG branches = 4 lookups, but only 1 actual audio_tokenizer encode call.
    assert len(encode_calls) == 1
    assert health_payload["fast_mode"] is True
    assert health_payload["attn_implementation"] == "sdpa"
    assert health_payload["cuda_graphs"] == ["backbone_decode", "depth_decoder"]
    assert health_payload["ref_cache_size"] == 1
    assert health_payload["ref_cache_misses"] == 1
    assert health_payload["ref_cache_hits"] == 3


def test_breeze_falls_back_to_eager_on_sdpa_and_cudagraph_errors(tmp_path, monkeypatch):
    tokenizer, model, audio_tokenizer = object(), object(), object()
    load_runtime = Mock(
        side_effect=[RuntimeError("sdpa unsupported"), (tokenizer, model, audio_tokenizer)]
    )
    update_generation = Mock()

    fast_upstream = Mock(sample_rate=24000)
    fast_upstream.iter_audio_chunks.side_effect = RuntimeError("CUDA out of memory during capture")
    eager_upstream = Mock(sample_rate=24000)
    eager_upstream.iter_audio_chunks.return_value = iter([SimpleNamespace(audio=b"ok")])
    build_runtime = Mock(side_effect=[fast_upstream, eager_upstream])

    fake_torch = SimpleNamespace(
        cuda=SimpleNamespace(
            is_available=lambda: True,
            is_bf16_supported=Mock(return_value=True),
            empty_cache=Mock(),
        )
    )
    expected = wav_bytes(24000, 12000)
    wav = Mock()
    wav.tell.return_value = 12000
    wav_ctx = Mock()
    wav_ctx.__enter__ = Mock(return_value=wav)
    wav_ctx.__exit__ = Mock(return_value=False)

    def open_wav(buffer, **_options):
        wav.write.side_effect = lambda _audio: buffer.write(expected)
        return wav_ctx

    for name, module in {
        "torch": fake_torch,
        "soundfile": SimpleNamespace(SoundFile=open_wav),
        "breeze_infer.runtime": SimpleNamespace(
            load_runtime=load_runtime, update_generation_config_for_breeze=update_generation
        ),
        "breeze_infer.templates": SimpleNamespace(
            prepare_inputs=Mock(return_value={"ok": True}),
            select_template_name=Mock(return_value="tts_plain"),
            get_template=Mock(return_value=object()),
        ),
        "models.fast_streaming": SimpleNamespace(
            FastBreezeStreamingRuntime=build_runtime,
            FastStreamingConfig=lambda **kwargs: SimpleNamespace(**kwargs),
        ),
    }.items():
        monkeypatch.setitem(sys.modules, name, module)

    runtime = server.BreezeTts2Runtime(tmp_path)
    runtime._load()
    assert load_runtime.call_count == 2
    assert runtime.health()["attn_implementation"] == "eager"
    assert runtime.health()["fast_mode"] is True

    with TestClient(server.create_server_app(runtime)) as client:
        resp = client.post("/tts", data={"text": "测试自动回退"})
        health_after = client.get("/health").json()

    assert resp.status_code == 200
    assert resp.content == expected
    assert build_runtime.call_count == 2
    assert health_after["fast_mode"] is False
    assert health_after["cuda_graphs"] == []
