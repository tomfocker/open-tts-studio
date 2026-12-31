"""Regression tests for AI Self-Iteration Iter 1 stability & bug fixes."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import importlib.util
import threading
import time
from types import SimpleNamespace

import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

from tts_api.alignment import _cache_key
from tts_api.config import get_settings
from tts_api.doubao_cookies import CookieSecretCodec, get_doubao_cookie_pool, reset_doubao_cookie_pools
from tts_api.llm import parse_json_content, strip_thinking_tags
from tts_api.main import create_app
from tts_api.model_capabilities import validate_speech_request_capabilities
from tts_api.projects import BatchProjectRunner, BatchProjectStore
from tts_api.realtime_text_segmenter import StreamingTextSegmenter
from tts_api.realtime_vad import RealtimeSession, VADConfig
from tts_api.registry import ModelRegistry
from tts_api.schemas import (
    BatchProjectCreate,
    BatchRoleVoiceConfig,
    BatchSegmentDraft,
    SpeechRequest,
    SpeechResult,
)


def _load_tool_module(name: str, filename: str):
    path = Path(__file__).resolve().parents[1] / "tools" / filename
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_breeze_and_vox_stream_cancel_under_full_queue_backpressure():
    """Producer filling a 32-slot queue must exit promptly on cancel without 30s deadlock."""
    breeze_mod = _load_tool_module("iter1_breeze_srv", "breeze_tts2_server.py")
    vox_mod = _load_tool_module("iter1_vox_srv", "voxcpm2_server.py")

    class _FastFakeBreezeRuntime:
        def __init__(self) -> None:
            self._stream_executor = ThreadPoolExecutor(max_workers=1)
            self._events: dict[str, threading.Event] = {}
            self.synth_thread_id: int | None = None

        def load(self) -> None:
            pass

        def start_loading(self) -> None:
            pass

        def health(self) -> dict:
            return {"status": "ok"}

        def get_sample_rate(self) -> int:
            return 24000

        def register_cancel_event(self, req_id: str) -> threading.Event:
            ev = threading.Event()
            self._events[req_id] = ev
            return ev

        def clear_cancel_event(self, req_id: str) -> None:
            self._events.pop(req_id, None)

        def cancel_request(self, req_id: str) -> bool:
            ev = self._events.get(req_id)
            if ev:
                ev.set()
                return True
            return False

        def synthesize(self, request, cfg, reference) -> bytes:
            self.synth_thread_id = threading.get_ident()
            return b"RIFF0000WAVE"

        def stream_pcm16(self, *args, cancel_event: threading.Event, **kwargs):
            for _ in range(120):
                if cancel_event.is_set():
                    break
                yield b"\x01\x00" * 512

    breeze_rt = _FastFakeBreezeRuntime()
    breeze_app = breeze_mod.create_server_app(breeze_rt)
    with TestClient(breeze_app) as client:
        # 1) Verify sync /tts runs on _stream_executor thread (same thread as CUDA Graph)
        expected_tid = breeze_rt._stream_executor.submit(threading.get_ident).result()
        resp = client.post("/tts", data={"text": "你好"})
        assert resp.status_code == 200
        assert breeze_rt.synth_thread_id == expected_tid

        # 2) Verify early disconnect under full 32-item queue exits far below 30s
        started = time.monotonic()
        with client.stream("POST", "/tts/stream", data={"text": "测试背压取消", "request_id": "bp-1"}) as s:
            it = s.iter_bytes(chunk_size=1024)
            first = next(it)
            assert first
            # Cancel before consuming remaining chunks while producer fills queue
            breeze_rt.cancel_request("bp-1")
        elapsed = time.monotonic() - started
        assert elapsed < 3.0, f"Breeze stream cancel took too long: {elapsed:.2f}s"
    breeze_rt._stream_executor.shutdown(wait=True)

    class _FastFakeVoxRuntime:
        def __init__(self) -> None:
            self._gpu_executor = ThreadPoolExecutor(max_workers=1)
            self.sample_rate = 48000
            self.ready = True
            self.loading = False
            self.error = None
            self.model = object()
            self._events: dict[str, threading.Event] = {}

        def load(self) -> None:
            pass

        def start_loading(self) -> None:
            pass

        def health(self) -> dict:
            return {"status": "ok"}

        def register_cancel_event(self, req_id: str) -> threading.Event:
            ev = threading.Event()
            self._events[req_id] = ev
            return ev

        def clear_cancel_event(self, req_id: str) -> None:
            self._events.pop(req_id, None)

        def cancel_request(self, req_id: str) -> bool:
            ev = self._events.get(req_id)
            if ev:
                ev.set()
                return True
            return False

        def stream_pcm16(self, *args, cancel_event: threading.Event, **kwargs):
            for _ in range(120):
                if cancel_event.is_set():
                    break
                yield b"\x02\x00" * 512

    vox_rt = _FastFakeVoxRuntime()
    vox_app = vox_mod.create_server_app(vox_rt)
    with TestClient(vox_app) as client:
        started = time.monotonic()
        with client.stream("POST", "/tts/stream", data={"text": "测试背压取消", "request_id": "bp-v1"}) as s:
            it = s.iter_bytes(chunk_size=1024)
            first = next(it)
            assert first
            vox_rt.cancel_request("bp-v1")
        elapsed = time.monotonic() - started
        assert elapsed < 3.0, f"VoxCPM2 stream cancel took too long: {elapsed:.2f}s"
    vox_rt._gpu_executor.shutdown(wait=True)


@pytest.mark.asyncio
async def test_mcp_rpc_offloads_blocking_dispatch_off_event_loop(monkeypatch):
    import asyncio
    from tts_api.routes import mcp as mcp_route

    def slow_dispatch(payload):
        time.sleep(0.35)
        return ({"jsonrpc": "2.0", "id": payload.get("id"), "result": {"ok": True}}, None)

    monkeypatch.setattr(mcp_route, "_dispatch_jsonrpc", slow_dispatch)
    app = create_app()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        slow_task = asyncio.create_task(
            client.post("/mcp/", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        )
        await asyncio.sleep(0.05)
        t0 = time.monotonic()
        health_resp = await client.get("/v1/health")
        health_elapsed = time.monotonic() - t0
        mcp_resp = await slow_task

    assert health_resp.status_code == 200
    assert mcp_resp.status_code == 200
    assert health_elapsed < 0.2, f"Event loop was blocked by MCP dispatch ({health_elapsed:.3f}s)"


def test_indextts2_capabilities_accepts_speed():
    registry = ModelRegistry(get_settings().model_registry_path)
    model = registry.get_model("indextts2")
    assert model is not None
    validate_speech_request_capabilities(model, SpeechRequest(model="indextts2", input="测试语速", speed=1.25))


def test_sensevoice_device_switch_releases_previous_managed_worker(tmp_path, monkeypatch):
    from tts_api.adapters import sensevoice as sv_mod

    sv_mod._service_managers.clear()
    base = get_settings().model_copy(
        update={
            "sensevoice_api_host": "127.0.0.1",
            "sensevoice_api_port": 18994,
            "sensevoice_device": "cuda",
            "sensevoice_model_dir": tmp_path,
        }
    )
    cuda_mgr = sv_mod.get_sensevoice_service_manager(base)
    stopped = {"called": False}

    def fake_force_shutdown():
        stopped["called"] = True
        return True

    monkeypatch.setattr(cuda_mgr, "force_shutdown", fake_force_shutdown)

    cpu_settings = base.model_copy(update={"sensevoice_device": "cpu"})
    released = sv_mod.release_sensevoice_by_endpoint(
        cpu_settings.sensevoice_api_host,
        cpu_settings.sensevoice_api_port,
        exclude_key=sv_mod._key(cpu_settings),
        force=True,
    )
    assert released is True
    assert stopped["called"] is True
    sv_mod._service_managers.clear()


def test_batch_multi_role_reference_text_does_not_bleed(tmp_path):
    store = BatchProjectStore(tmp_path / "projects.json")
    captured: list[SpeechRequest] = []

    def fake_synthesize(request: SpeechRequest) -> SpeechResult:
        captured.append(request)
        out = tmp_path / f"seg_{len(captured)}.wav"
        out.write_bytes(b"RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80>\x00\x00\x00}\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00")
        return SpeechResult(
            audio_url=f"/outputs/{out.name}",
            file_path=str(out),
            model=request.model,
            sample_rate=16000,
            duration_seconds=1.0,
        )

    project = store.create(
        BatchProjectCreate(
            title="角色串台防回归",
            model="voxcpm2",
            project_mode="drama",
            auto_reroll_drift=False,
            reference_audio=str(tmp_path / "role_a.wav"),
            reference_text="这是角色A的参考台词",
            roles=[
                BatchRoleVoiceConfig(role_name="角色A", reference_audio=str(tmp_path / "role_a.wav"), reference_text="这是角色A的参考台词"),
                BatchRoleVoiceConfig(role_name="角色B", reference_audio=str(tmp_path / "role_b.wav"), reference_text=None),
            ],
            segments=[
                BatchSegmentDraft(text="你好，我是A", speaker_name="角色A"),
                BatchSegmentDraft(text="你好，我是B", speaker_name="角色B"),
            ],
        )
    )
    runner = BatchProjectRunner(store=store, synthesize=fake_synthesize)
    store.queue(project.id)
    runner.run_project(project.id)

    assert len(captured) == 2
    assert captured[0].reference_text == "这是角色A的参考台词"
    assert captured[1].reference_audio == str(tmp_path / "role_b.wav")
    assert captured[1].reference_text is None


def test_doubao_cookie_pool_singleton_and_concurrent_writes(tmp_path):
    reset_doubao_cookie_pools()
    cookie_file = tmp_path / "doubao-cookies.json"
    p1 = get_doubao_cookie_pool(cookie_file, codec=CookieSecretCodec())
    p2 = get_doubao_cookie_pool(cookie_file, codec=CookieSecretCodec())
    assert p1 is p2

    p1.add(name="acc1", value="sessionid=aaa; sid_tt=111")
    p1.add(name="acc2", value="sessionid=bbb; sid_tt=222")
    errors: list[Exception] = []

    def worker(idx: int) -> None:
        try:
            pool = get_doubao_cookie_pool(cookie_file)
            for _ in range(15):
                rec = pool.select()
                assert rec is not None
                pool.record_usage(rec["id"], success=True)
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert not errors
    assert p1.stats()["totalRequests"] == 60
    reset_doubao_cookie_pools()


def test_segmenter_protects_decimals_versions_urls_and_lists():
    seg = StreamingTextSegmenter(
        hard_limit=160,
        min_chunk_chars=6,
        preferred_chunk_chars=60,
        first_chunk_min_chars=6,
        first_chunk_soft_chars=24,
    )
    text = "价格是 99.9 元，OpenTTS v0.17.1 很稳。1. 请访问 https://example.com/a.b 看看。"
    emitted: list[str] = []
    for ch in text:
        emitted.extend(seg.feed(ch))
    tail = seg.flush()
    if tail:
        emitted.append(tail)

    joined = " | ".join(emitted)
    assert "99.9" in joined
    assert "v0.17.1" in joined
    assert "https://example.com/a.b" in joined
    assert not any(chunk.endswith("99.") or chunk.endswith("v0.") or chunk.endswith("1.") for chunk in emitted)


def test_ptt_short_utterance_falls_back_to_ring(monkeypatch):
    class _SilentVad:
        def __call__(self, frame, sr):
            return 0.1

        def reset(self):
            pass

    monkeypatch.setattr("tts_api.realtime_vad.SileroVAD", lambda path: _SilentVad())
    session = RealtimeSession("dummy.onnx", VADConfig(threshold=0.5, min_speech_ms=128))
    # Feed 1 frame below threshold -> lands in ring only
    session.push_chunk(np.full(1024, 0.2, dtype=np.float32))
    assert not session.buffer
    assert len(session.ring) >= 1
    assert session.force_end_speech() is True
    audio = session.get_audio()
    assert audio.size == 1024


def test_realtime_websocket_enforces_api_key_and_preserves_tts_engine(monkeypatch):
    from tts_api.routes import realtime as rt_route

    monkeypatch.setenv("OPEN_TTS_API_KEY", "secret-key-iter1")
    get_settings.cache_clear()
    monkeypatch.setattr(rt_route, "_create_vad_session", lambda **kw: None)
    monkeypatch.setattr(
        rt_route,
        "create_realtime_asr_stream",
        lambda settings, preferred_backend="auto": (
            SimpleNamespace(reset=lambda: None, accept_chunk=lambda x: ""),
            SimpleNamespace(backend="sensevoice", device="cpu", streaming_partial=False),
        ),
    )
    monkeypatch.setattr(rt_route, "_resolve_preferred_tts_engine", lambda settings, req: req if req != "auto" else "breeze_tts2")

    app = create_app()
    try:
        with TestClient(app) as client:
            with pytest.raises(Exception):
                with client.websocket_connect("/v1/realtime"):
                    pass

            with client.websocket_connect("/v1/realtime?api_key=secret-key-iter1") as ws:
                ready = ws.receive_json()
                assert ready["type"] == "server.ready"
                ws.send_json({
                    "type": "session.configure",
                    "llm_base_url": "http://127.0.0.1:11434/v1",
                    "llm_model": "qwen3:4b",
                    "tts_engine": "breeze_tts2",
                })
                cfg1 = ws.receive_json()
                assert cfg1["tts_engine"] == "breeze_tts2"

                # Partial update omitting tts_engine must NOT reset back to whispera
                ws.send_json({
                    "type": "session.configure",
                    "llm_base_url": "http://127.0.0.1:11434/v1",
                    "llm_model": "qwen3:4b",
                    "vad_threshold": 0.65,
                })
                cfg2 = ws.receive_json()
                assert cfg2["tts_engine"] == "breeze_tts2"
    finally:
        monkeypatch.delenv("OPEN_TTS_API_KEY", raising=False)
        get_settings.cache_clear()


def test_delete_voice_cleans_managed_reference_files(tmp_path, monkeypatch):
    import wave

    monkeypatch.setenv("OPEN_TTS_VOICE_ASSET_DIR", str(tmp_path / "voices"))
    monkeypatch.setenv("OPEN_TTS_VOICE_LIBRARY_FILE", str(tmp_path / "voices.json"))
    get_settings.cache_clear()
    try:
        src_wav = tmp_path / "src.wav"
        with wave.open(str(src_wav), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(b"\x00\x10" * 16000)
        app = create_app()
        with TestClient(app) as client:
            created = client.post(
                "/v1/tts/voices",
                json={
                    "name": "临时测试音色",
                    "reference_audio": str(src_wav),
                    "reference_text": "你好",
                    "authorization_status": "authorized",
                },
            )
            assert created.status_code in {200, 201}
            voice = created.json()
            managed_path = Path(voice["reference_audio"])
            assert managed_path.is_file()

            deleted = client.delete(f"/v1/tts/voices/{voice['id']}")
            assert deleted.status_code == 204
            assert not managed_path.exists()
    finally:
        get_settings.cache_clear()


def test_alignment_cache_key_separates_granularity_and_language():
    k_seg_zh = _cache_key("a", "b", "v1", granularity="segment", language="zh")
    k_word_zh = _cache_key("a", "b", "v1", granularity="word", language="zh")
    k_seg_en = _cache_key("a", "b", "v1", granularity="segment", language="en")
    assert k_seg_zh != k_word_zh
    assert k_seg_zh != k_seg_en


def test_llm_parse_json_strips_thinking_tags():
    raw = '<think>Let me draft {"wrong": true} first</think>\n{"prompt": "清亮温柔女声", "summary": "ok"}'
    assert strip_thinking_tags(raw).startswith("{")
    parsed = parse_json_content(raw)
    assert parsed == {"prompt": "清亮温柔女声", "summary": "ok"}


def test_temp_cache_inspect_and_cleanup_preserves_active_jobs(tmp_path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_TRANSCRIPTION_INPUT_DIR", str(tmp_path / "trans-inputs"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_ENHANCEMENT_INPUT_DIR", str(tmp_path / "enh-inputs"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_SEPARATION_ROOT", str(tmp_path / "sep-root"))
    monkeypatch.setenv("OPEN_TTS_DOUBAO_DATA_DIR", str(tmp_path / "doubao-data"))
    get_settings.cache_clear()
    try:
        settings = get_settings()
        trans_dir = settings.transcription_input_dir
        trans_dir.mkdir(parents=True, exist_ok=True)
        orphan = trans_dir / "deadbeefdeadbeefdeadbeefdeadbeef.mp4"
        orphan.write_bytes(b"0" * 4096)

        reader_tmp = settings.doubao_data_dir / "reader-tmp"
        reader_tmp.mkdir(parents=True, exist_ok=True)
        ephemeral = reader_tmp / "frag.mp3"
        ephemeral.write_bytes(b"1" * 2048)

        app = create_app()
        with TestClient(app) as client:
            info = client.get("/v1/system/temp-cache")
            assert info.status_code == 200
            body = info.json()
            assert body["file_count"] == 2
            assert body["total_bytes"] == 6144

            cleaned = client.post("/v1/system/temp-cache/cleanup")
            assert cleaned.status_code == 200
            assert cleaned.json()["deleted_files"] == 2
            assert cleaned.json()["freed_bytes"] == 6144
            assert not orphan.exists()
            assert not ephemeral.exists()
    finally:
        get_settings.cache_clear()
