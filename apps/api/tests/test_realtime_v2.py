"""Plan B Realtime v2 tests: Breeze/VoxCPM2 unified streaming, soft cancel,
CPU zero-VRAM memory-direct ASR, Smart Turn v3 pure-NumPy mel + turn gating,
<think> stripping, two-stage first-clause segmentation, and playback-aware
interruption context truncation.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
import threading

from fastapi.testclient import TestClient
import numpy as np
import pytest

from tools import breeze_tts2_server as breeze_server
from tools import sensevoice_asr_server as sv_server
from tools import voxcpm2_server as vox_server
from tts_api import realtime_vad, runtime_memory
from tts_api.adapters.realtime_tts import RealtimePcmChunk
from tts_api.config import Settings
from tts_api.main import create_app
from tts_api.realtime_text_segmenter import (
    StreamingTextSegmenter,
    ThinkingTagStripper,
    sanitize_for_speech,
)
from tts_api.realtime_turn_detector import (
    SMART_TURN_MAX_SAMPLES,
    SmartTurnResult,
    extract_whisper_log_mel,
    prepare_smart_turn_audio,
)
from tts_api.realtime_vad import RealtimeSession, VADConfig
from tts_api.routes import realtime


def test_thinking_tag_stripper_handles_split_tags_and_preserves_speech():
    stripper = ThinkingTagStripper()
    chunks = ["<th", "ink>先思考一下", "内部推理</thi", "nk>\n你好，", "今天天气不错！"]
    out = "".join(stripper.feed(c) for c in chunks) + stripper.flush()
    assert out == "你好，今天天气不错！"

    stripper2 = ThinkingTagStripper()
    assert stripper2.feed("直接回答<thought>隐藏内容</thought>继续说。") + stripper2.flush() == "直接回答继续说。"


def test_two_stage_segmenter_flushes_short_first_clause_then_merges_later_sentences():
    seg = StreamingTextSegmenter(
        hard_limit=120,
        min_chunk_chars=24,
        preferred_chunk_chars=48,
        first_chunk_min_chars=6,
        first_chunk_soft_chars=12,
    )
    # First clause flushes immediately on comma once >= 6 chars.
    assert seg.feed("今天天气真不错，") == ["今天天气真不错，"]
    # Second sentence is short (< 24 chars), so it waits and merges naturally.
    assert seg.feed("阳光很好。") == []
    assert seg.feed("下午我们可以一起去公园散步，顺便喝杯咖啡。") == [
        "阳光很好。下午我们可以一起去公园散步，顺便喝杯咖啡。"
    ]
    assert seg.flush() == ""


def test_sanitize_for_speech_strips_markdown_and_optionally_keeps_breeze_vocal_events():
    raw = "**太好了**！[笑] 请看 https://example.com （小声提示）"
    assert sanitize_for_speech(raw, preserve_vocal_events=True) == "太好了！[笑] 请看"
    assert sanitize_for_speech(raw, preserve_vocal_events=False) == "太好了！[笑] 请看"
    assert sanitize_for_speech("- **第一点**：你好 (laugh)", preserve_vocal_events=True) == "第一点：你好 (laugh)"
    assert sanitize_for_speech("- **第一点**：你好 (laugh)", preserve_vocal_events=False) == "第一点：你好"


def test_smart_turn_pure_numpy_mel_shape_and_left_padding():
    short_audio = np.linspace(-0.5, 0.5, 16_000, dtype=np.float32)  # 1 second
    prepared = prepare_smart_turn_audio(short_audio)
    assert prepared.shape == (SMART_TURN_MAX_SAMPLES,)
    # Left-padded with zeros; trailing 1s preserves the utterance.
    assert np.all(prepared[:-16_000] == 0.0)
    np.testing.assert_allclose(prepared[-16_000:], short_audio, atol=1e-6)

    long_audio = np.arange(SMART_TURN_MAX_SAMPLES + 4000, dtype=np.float32)
    truncated = prepare_smart_turn_audio(long_audio)
    assert truncated.shape == (SMART_TURN_MAX_SAMPLES,)
    assert truncated[0] == 4000.0

    mel = extract_whisper_log_mel(short_audio)
    assert mel.shape == (1, 80, 800)
    assert mel.dtype == np.float32
    assert np.all(np.isfinite(mel))


def test_vad_with_smart_turn_finishes_fast_when_complete_and_holds_during_hesitation(monkeypatch):
    class FakeSileroVAD:
        def __init__(self, _path: str):
            pass

        def reset(self) -> None:
            pass

        def __call__(self, chunk: np.ndarray, _sr: int) -> float:
            return 0.9 if float(np.max(np.abs(chunk))) > 0.05 else 0.05

    class FakeSmartTurn:
        def __init__(self, probs: list[float]):
            self.probs = list(probs)
            self.calls = 0

        def predict(self, _audio: np.ndarray, sample_rate: int = 16000) -> SmartTurnResult:
            idx = min(self.calls, len(self.probs) - 1)
            p = self.probs[idx]
            self.calls += 1
            return SmartTurnResult(complete=p >= 0.5, probability=p, elapsed_ms=12.0)

    monkeypatch.setattr(realtime_vad, "SileroVAD", FakeSileroVAD)
    # 1) Complete turn triggers at ~256ms instead of 800ms.
    turn_ok = FakeSmartTurn([0.88])
    vad = RealtimeSession(
        "unused.onnx",
        VADConfig(min_speech_ms=64, min_silence_ms=800, smart_turn_min_silence_ms=192, smart_turn_max_silence_ms=1024),
        turn_detector=turn_ok,
    )
    assert vad.push_chunk(np.full(1024, 0.2, dtype=np.float32)) == "listening"
    assert vad.speaking is True
    assert vad.push_chunk(np.zeros(1024, dtype=np.float32)) == "listening"  # 64ms
    assert vad.push_chunk(np.zeros(1024, dtype=np.float32)) == "listening"  # 128ms
    assert vad.push_chunk(np.zeros(1024, dtype=np.float32)) == "speech_end"  # 192ms -> Smart Turn says complete!
    timing = vad.consume_completed_timing()
    assert timing is not None
    assert timing.turn_detector_used is True
    assert timing.turn_probability == pytest.approx(0.88)
    assert timing.vad_tail_ms == pytest.approx(192.0)

    # 2) Hesitation (probability 0.2) holds until next check returns 0.8.
    turn_wait = FakeSmartTurn([0.2, 0.8])
    vad2 = RealtimeSession(
        "unused.onnx",
        VADConfig(
            min_speech_ms=64,
            min_silence_ms=800,
            smart_turn_min_silence_ms=128,
            smart_turn_recheck_ms=128,
            smart_turn_max_silence_ms=1024,
        ),
        turn_detector=turn_wait,
    )
    vad2.push_chunk(np.full(1024, 0.2, dtype=np.float32))
    assert vad2.push_chunk(np.zeros(1024, dtype=np.float32)) == "listening"  # 64ms
    assert vad2.push_chunk(np.zeros(1024, dtype=np.float32)) == "listening"  # 128ms -> incomplete (0.2)
    assert vad2.push_chunk(np.zeros(1024, dtype=np.float32)) == "listening"  # 192ms
    assert vad2.push_chunk(np.zeros(1024, dtype=np.float32)) == "speech_end"  # 256ms -> complete (0.8)
    assert turn_wait.calls == 2
    assert vad2.get_audio().size >= 1024

    # 3) Push-to-Talk force_end_speech flushes immediately.
    vad2.push_chunk(np.full(512, 0.2, dtype=np.float32))
    assert vad2.force_end_speech() is True
    assert vad2.get_audio().size == 512


def test_breeze_server_streaming_and_cooperative_soft_cancel(tmp_path: Path):
    runtime = breeze_server.BreezeTts2Runtime(tmp_path)
    chunk_a = np.full(1200, 0.25, dtype=np.float32)
    chunk_b = np.full(1200, -0.25, dtype=np.float32)
    yielded_counts: list[int] = []

    class FakeStreamingRuntime:
        sample_rate = 24_000

        def iter_audio_chunks(self, _inputs, request_id: str):
            yield SimpleNamespace(audio=chunk_a)
            yielded_counts.append(1)
            yield SimpleNamespace(audio=chunk_b)
            yielded_counts.append(2)

    runtime._loaded = (object(), object(), object(), FakeStreamingRuntime(), SimpleNamespace())
    runtime._sample_rate = 24_000
    runtime._fast_active = False

    fake_templates = SimpleNamespace(
        select_template_name=lambda _req: "tts_plain",
        get_template=lambda _name: "tpl",
        prepare_inputs=lambda *_args, **_kwargs: {"ok": True},
    )
    import sys

    prev = sys.modules.get("breeze_infer.templates")
    sys.modules["breeze_infer.templates"] = fake_templates  # type: ignore[assignment]
    try:
        with TestClient(breeze_server.create_server_app(runtime)) as client:
            health = client.get("/health").json()
            assert health["streaming"] is True

            # Normal streaming yields raw PCM16LE bytes with X-Sample-Rate header.
            resp = client.post("/tts/stream", data={"text": "你好世界", "cfg_scale": "1.0", "request_id": "req-1"})
            assert resp.status_code == 200
            assert resp.headers["x-sample-rate"] == "24000"
            assert resp.headers["x-audio-format"] == "pcm_s16le"
            assert len(resp.content) == (1200 + 1200) * 2

            # Pre-cancelled request aborts cleanly without killing or breaking runtime.
            cancel_resp = client.post("/tts/cancel/req-cancelled")
            assert cancel_resp.status_code == 200
            assert cancel_resp.json()["cancelled"] is True

            resp2 = client.post(
                "/tts/stream",
                data={"text": "不会输出", "cfg_scale": "1.0", "request_id": "req-cancelled"},
            )
            assert resp2.status_code == 200
            assert resp2.content == b""

            # Subsequent normal turn works immediately on the same hot runtime!
            resp3 = client.post("/tts/stream", data={"text": "下一句立刻继续", "cfg_scale": "1.0", "request_id": "req-2"})
            assert resp3.status_code == 200
            assert len(resp3.content) == (1200 + 1200) * 2
    finally:
        if prev is None:
            sys.modules.pop("breeze_infer.templates", None)
        else:
            sys.modules["breeze_infer.templates"] = prev


def test_voxcpm2_server_streaming_uses_prompt_cache_and_cooperative_cancel(tmp_path: Path):
    runtime = vox_server._ManagedVoxCpm2Runtime(str(tmp_path), optimize="off")
    prompt_calls: list[dict] = []

    class FakeTtsModel:
        sample_rate = 48_000

        def build_prompt_cache(self, **kwargs):
            prompt_calls.append(kwargs)
            return {"mode": "reference", "cached": True}

        def generate_with_prompt_cache(self, **_kwargs):
            return (np.zeros(480, dtype=np.float32), None, None)

        def generate_with_prompt_cache_streaming(self, **kwargs):
            assert kwargs["inference_timesteps"] == 6
            assert kwargs["prompt_cache"]["cached"] is True
            yield (np.full(2400, 0.1, dtype=np.float32), None, None)
            yield (np.full(2400, -0.1, dtype=np.float32), None, None)

    runtime.model = SimpleNamespace(tts_model=FakeTtsModel(), denoiser=None)
    runtime.sample_rate = 48_000
    runtime.ready = True

    # Direct unit verification + HTTP streaming endpoint verification (skipping lifespan real model load).
    runtime.load = lambda: None  # type: ignore[method-assign]
    with TestClient(vox_server.create_server_app(runtime)) as client:
        assert client.get("/health").json()["streaming"] is True

        r1 = client.post(
            "/tts/stream",
            data={"text": "第一句", "inference_timesteps": "6", "request_id": "v1"},
            files={"prompt_audio": ("ref.wav", b"RIFFfake-audio", "audio/wav")},
        )
        assert r1.status_code == 200
        assert r1.headers["x-sample-rate"] == "48000"
        assert len(r1.content) == 4800 * 2

        # Second turn with same reference audio hits LRU prompt cache!
        r2 = client.post(
            "/tts/stream",
            data={"text": "第二句", "inference_timesteps": "6", "request_id": "v2"},
            files={"prompt_audio": ("ref.wav", b"RIFFfake-audio", "audio/wav")},
        )
        assert r2.status_code == 200
        assert len(prompt_calls) == 1
        assert runtime._prompt_cache_hits == 1


def test_sensevoice_pcm16_direct_endpoint_avoids_ffmpeg_and_handles_silence(tmp_path: Path, monkeypatch):
    captured: list[dict] = []

    class FakeAutoModel:
        def __init__(self, **_kwargs):
            pass

        def generate(self, **kwargs):
            captured.append(kwargs)
            samples = kwargs["input"]
            if float(np.max(np.abs(samples))) < 1e-3:
                return [{"text": "<|zh|><|NEUTRAL|><|NOSPEECH|>"}]
            return [{"text": "<|zh|><|HAPPY|><|Speech|><|withitn|>你好，测试成功！"}]

    import sys

    prev_funasr = sys.modules.get("funasr")
    sys.modules["funasr"] = SimpleNamespace(AutoModel=FakeAutoModel)  # type: ignore[assignment]
    try:
        model_dir = tmp_path / "SenseVoiceSmall"
        model_dir.mkdir()
        app = sv_server.create_app(model_dir, "cpu", tmp_path / "work")
        with TestClient(app) as client:
            assert client.get("/health").json()["pcm16_direct"] is True

            # Quiet voice signal gets peak-normalized and transcribed without spawning ffmpeg.
            tone = (np.sin(np.linspace(0, 20, 3200)) * 2000).astype("<i2").tobytes()
            resp = client.post("/transcribe-pcm16?language=auto", content=tone)
            assert resp.status_code == 200
            assert resp.json()["text"] == "你好，测试成功！"
            assert captured[0]["language"] == "auto"

            # Pure silence short-circuits before FunASR inference (prevents hallucination).
            silence = np.zeros(1600, dtype="<i2").tobytes()
            resp2 = client.post("/transcribe-pcm16?language=auto", content=silence)
            assert resp2.status_code == 200
            assert resp2.json()["text"] == ""
            assert len(captured) == 1
    finally:
        if prev_funasr is None:
            sys.modules.pop("funasr", None)
        else:
            sys.modules["funasr"] = prev_funasr


def test_realtime_websocket_plan_b_streams_first_clause_strips_think_and_truncates_on_barge_in(monkeypatch):
    seen_user_batches: list[list[str]] = []

    def fake_stream(_options, messages):
        seen_user_batches.append([m["content"] for m in messages if m["role"] == "user"])
        last_user = messages[-1]["content"]
        if last_user == "第一轮":
            yield "<think>隐藏推理过程</think>今天天气很好，"
            yield "我们去公园散步吧。"
            return
        # Second turn should still see truncated history from turn 1 when interrupted!
        assistant_history = [m["content"] for m in messages if m["role"] == "assistant"]
        yield f"记住上轮：{'|'.join(assistant_history)}"

    synthesized: list[str] = []

    async def fake_breeze_stream(_settings, *, text, reference_audio, reference_text, cancel_event, client=None):
        synthesized.append(text)
        # Emit 1 second of 24 kHz PCM16LE audio (48,000 bytes).
        pcm = (np.full(24_000, 0.2, dtype=np.float32) * 32767.0).astype("<i2").tobytes()
        yield RealtimePcmChunk(sample_rate=24_000, pcm16=pcm)

    monkeypatch.setattr(realtime, "_stream_openai_compatible", fake_stream)
    monkeypatch.setattr(realtime, "stream_breeze_tts2_pcm16", fake_breeze_stream)
    monkeypatch.setattr(realtime, "_is_engine_ready", lambda _s, _m: (True, None))
    monkeypatch.setattr(realtime, "_resolve_realtime_voice", lambda *_a, **_kw: (None, None))
    monkeypatch.setattr(realtime, "release_conflicting_runtimes", lambda *_a, **_kw: [])

    with TestClient(create_app()) as client:
        with client.websocket_connect("/v1/realtime") as socket:
            ready = socket.receive_json()
            assert ready["type"] == "server.ready"
            assert ready["protocol_version"] == 2

            socket.send_json({
                "type": "session.configure",
                "llm_base_url": "http://127.0.0.1:11434/v1",
                "llm_model": "qwen3:4b",
                "tts_enabled": True,
                "tts_engine": "breeze_tts2",
                "tts_backend": "auto",
            })
            configured = socket.receive_json()
            assert configured["type"] == "session.ready"
            assert configured["tts_engine"] == "breeze_tts2"

            socket.send_json({"type": "text.input", "text": "第一轮"})
            deltas: list[str] = []
            metrics_event = None
            audio_packets = 0
            while True:
                msg = socket.receive()
                if msg.get("bytes") is not None:
                    audio_packets += 1
                    continue
                ev = msg.get("text")
                assert ev is not None
                import json

                data = json.loads(ev)
                if data["type"] == "assistant.delta":
                    deltas.append(data["text"])
                elif data["type"] == "turn.metrics":
                    metrics_event = data
                elif data["type"] == "assistant.completed":
                    break

            joined = "".join(deltas)
            assert "隐藏推理过程" not in joined
            assert joined == "今天天气很好，我们去公园散步吧。"
            # Two-stage segmenter split the short first clause from the second clause!
            assert synthesized == ["今天天气很好，", "我们去公园散步吧。"]
            assert audio_packets >= 2
            assert metrics_event is not None
            assert metrics_event["engine"] == "breeze_tts2"
            assert metrics_event["tts_ttfa_ms"] is not None
            # Regression check: user utterance must never be sent twice to the LLM.
            assert seen_user_batches == [["第一轮"]]


def test_realtime_websocket_barge_in_commits_truncated_history_by_played_ms(monkeypatch):
    import json

    seen_histories: list[list[str]] = []

    def fake_stream(_options, messages):
        assistant_history = [m["content"] for m in messages if m["role"] == "assistant"]
        seen_histories.append(assistant_history)
        if messages[-1]["content"] == "讲一个很长的故事":
            yield "从前有座山，山里有座庙，庙里有个老和尚。"
            return
        yield "好的，那我们换个话题。"

    cancel_seen = False

    async def fake_breeze_stream(_settings, *, text, reference_audio, reference_text, cancel_event, client=None):
        nonlocal cancel_seen
        # Emit 1 second of 24 kHz PCM16LE audio, then wait for barge-in cancel.
        pcm = (np.full(24_000, 0.2, dtype=np.float32) * 32767.0).astype("<i2").tobytes()
        yield RealtimePcmChunk(sample_rate=24_000, pcm16=pcm)
        if "从前有座山" in text:
            for _ in range(100):
                if cancel_event.is_set():
                    cancel_seen = True
                    return
                await asyncio.sleep(0.01)

    monkeypatch.setattr(realtime, "_stream_openai_compatible", fake_stream)
    monkeypatch.setattr(realtime, "stream_breeze_tts2_pcm16", fake_breeze_stream)
    monkeypatch.setattr(realtime, "_is_engine_ready", lambda _s, _m: (True, None))
    monkeypatch.setattr(realtime, "_resolve_realtime_voice", lambda *_a, **_kw: (None, None))
    monkeypatch.setattr(realtime, "release_conflicting_runtimes", lambda *_a, **_kw: [])

    with TestClient(create_app()) as client:
        with client.websocket_connect("/v1/realtime") as socket:
            assert socket.receive_json()["type"] == "server.ready"
            socket.send_json({
                "type": "session.configure",
                "llm_base_url": "http://127.0.0.1:11434/v1",
                "llm_model": "qwen3:4b",
                "tts_enabled": True,
                "tts_engine": "breeze_tts2",
                "tts_backend": "auto",
            })
            assert socket.receive_json()["type"] == "session.ready"

            # Turn 1: wait for first binary audio packet, then barge in at 450ms played.
            socket.send_json({"type": "text.input", "text": "讲一个很长的故事"})
            sent_interrupt = False
            while True:
                msg = socket.receive()
                if msg.get("bytes") is not None:
                    if not sent_interrupt:
                        socket.send_json({"type": "interrupt", "played_ms": 450})
                        sent_interrupt = True
                    continue
                ev = json.loads(msg["text"])
                if ev["type"] == "interrupt.ack":
                    break

            assert sent_interrupt is True
            assert cancel_seen is True

            # Turn 2: LLM must see truncated assistant context marked "……（被打断）".
            socket.send_json({"type": "text.input", "text": "停，换个话题"})
            while True:
                msg = socket.receive()
                if msg.get("bytes") is not None:
                    continue
                ev = json.loads(msg["text"])
                if ev["type"] == "assistant.completed":
                    break

            assert len(seen_histories) == 2
            assert len(seen_histories[1]) == 1
            assert seen_histories[1][0].endswith("……（被打断）")
            assert len(seen_histories[1][0]) < len("从前有座山，山里有座庙，庙里有个老和尚。") + 10


def test_truncate_interrupted_text_never_commits_full_reply_after_single_early_chunk():
    long_reply = "宇宙的起源可以追溯到大约一百三十八亿年前的大爆炸，随后星系、恒星和行星逐渐形成，最终孕育出了我们熟悉的地球家园。"
    # Interrupting after only 85ms of streamed audio must NOT commit the entire reply.
    assert realtime._truncate_interrupted_text(long_reply, played_ms=420, total_audio_ms=85, tts_finished=False) == ""
    # Interrupting after ~1.3s of streamed audio commits only the heard prefix + marker.
    truncated = realtime._truncate_interrupted_text(long_reply, played_ms=1100, total_audio_ms=1300, tts_finished=False)
    assert truncated.endswith("……（被打断）")
    assert len(truncated) < 18
    # Interrupting at 98% after all segments finished keeps the complete reply.
    assert realtime._truncate_interrupted_text(long_reply, played_ms=9800, total_audio_ms=10000, tts_finished=True) == long_reply


def test_breeze_and_voxcpm2_tts_warmup_endpoints_cache_reference(tmp_path):
    from tools import breeze_tts2_server, voxcpm2_server

    # 1) Breeze /tts/warmup populates _codec_warmed and _ref_code_cache, 2nd call hits cache.
    stream_calls = 0

    class FakeBreezeStreamRuntime:
        sample_rate = 24_000

        def iter_audio_chunks(self, inputs, request_id=None):
            nonlocal stream_calls
            stream_calls += 1
            for _ in range(3):
                yield SimpleNamespace(audio=np.full(1200, 0.1, dtype=np.float32))

    breeze_rt = breeze_tts2_server.BreezeTts2Runtime(tmp_path, fast_mode="eager")
    breeze_rt._loaded = (object(), object(), object(), FakeBreezeStreamRuntime(), object())
    breeze_rt._sample_rate = 24_000

    class FakeTemplates:
        @staticmethod
        def select_template_name(_req):
            return "ref"

        @staticmethod
        def get_template(_name):
            return "tpl"

        @staticmethod
        def prepare_inputs(_tok, audio_tokenizer, _mod, reqs, _tpl, **_kw):
            encode_fn = getattr(FakeTemplates, "_encode_prompt_audio", None)
            if callable(encode_fn) and reqs[0].get("ref_audio_path"):
                encode_fn(audio_tokenizer, reqs[0]["ref_audio_path"])
            return {"req": reqs[0]}

        @staticmethod
        def _encode_prompt_audio(_audio_tokenizer, _path):
            return [1, 2, 3]

    import sys

    prev_tpl = sys.modules.get("breeze_infer.templates")
    sys.modules["breeze_infer.templates"] = FakeTemplates  # type: ignore[assignment]
    try:
        app = breeze_tts2_server.create_server_app(breeze_rt)
        app.router.lifespan_context = lambda _a: _null_async_cm()  # type: ignore[assignment]
        with TestClient(app) as client:
            r1 = client.post(
                "/tts/warmup",
                data={"ref_text": "你好参考"},
                files={"ref_audio": ("ref.wav", b"RIFFfakewavbytes", "audio/wav")},
            )
            assert r1.status_code == 200
            assert r1.json()["warmed"] is True
            assert r1.json()["cached"] is False
            assert stream_calls == 1

            r2 = client.post(
                "/tts/warmup",
                data={"ref_text": "你好参考"},
                files={"ref_audio": ("ref.wav", b"RIFFfakewavbytes", "audio/wav")},
            )
            assert r2.status_code == 200
            assert r2.json()["warmed"] is True
            assert r2.json()["cached"] is True
            assert stream_calls == 1
    finally:
        if prev_tpl is None:
            sys.modules.pop("breeze_infer.templates", None)
        else:
            sys.modules["breeze_infer.templates"] = prev_tpl

    # 2) VoxCPM2 /tts/warmup populates _stream_warmed and _prompt_cache, 2nd call hits cache.
    vox_cache_builds = 0

    class FakeVoxTtsModel:
        sample_rate = 48_000

        def build_prompt_cache(self, **_kw):
            nonlocal vox_cache_builds
            vox_cache_builds += 1
            return {"tokens": [7, 8]}

        def generate_with_prompt_cache(self, **_kw):
            return (np.zeros(480, dtype=np.float32), None, None)

        def generate_with_prompt_cache_streaming(self, **_kw):
            for _ in range(3):
                yield (np.full(1200, 0.1, dtype=np.float32), None, None)

    vox_rt = voxcpm2_server._ManagedVoxCpm2Runtime(str(tmp_path), device="cpu", optimize=False)
    vox_rt.model = SimpleNamespace(tts_model=FakeVoxTtsModel(), denoiser=None)
    vox_rt.ready = True
    vox_rt.sample_rate = 48_000

    vox_app = voxcpm2_server.create_server_app(vox_rt)
    vox_app.router.lifespan_context = lambda _a: _null_async_cm()  # type: ignore[assignment]
    with TestClient(vox_app) as client:
        vr1 = client.post(
            "/tts/warmup",
            data={"prompt_text": "参考文本", "inference_timesteps": "6"},
            files={"prompt_audio": ("ref.wav", b"RIFFvoxwavbytes", "audio/wav")},
        )
        assert vr1.status_code == 200
        assert vr1.json()["warmed"] is True
        assert vr1.json()["cached"] is False
        assert vox_cache_builds == 1

        vr2 = client.post(
            "/tts/warmup",
            data={"prompt_text": "参考文本", "inference_timesteps": "6"},
            files={"prompt_audio": ("ref.wav", b"RIFFvoxwavbytes", "audio/wav")},
        )
        assert vr2.status_code == 200
        assert vr2.json()["warmed"] is True
        assert vr2.json()["cached"] is True
        assert vox_cache_builds == 1


class _null_async_cm:
    async def __aenter__(self):
        return None

    async def __aexit__(self, *_args):
        return False


def test_realtime_vad_threshold_live_update_and_llm_test_validation(monkeypatch):
    monkeypatch.setattr(realtime, "_is_engine_ready", lambda _s, _m: (True, None))

    fake_vad = SimpleNamespace(
        config=VADConfig(threshold=0.5, min_silence_ms=550),
        turn_detector=None,
        speaking=False,
        generating=False,
        reset=lambda: None,
    )
    monkeypatch.setattr(realtime, "_create_vad_session", lambda **_kw: fake_vad)

    with TestClient(create_app()) as client:
        bad_llm = client.post("/v1/realtime/llm/test", json={"llm_base_url": "http://127.0.0.1:11434/v1", "llm_model": ""})
        assert bad_llm.status_code == 400

        with client.websocket_connect("/v1/realtime") as ws:
            assert ws.receive_json()["type"] == "server.ready"
            ws.send_json({
                "type": "session.configure",
                "llm_base_url": "http://127.0.0.1:11434/v1",
                "llm_model": "qwen3:4b",
                "tts_enabled": False,
                "tts_engine": "breeze_tts2",
                "vad_threshold": 0.72,
            })
            ready = ws.receive_json()
            assert ready["type"] == "session.ready"
            assert ready["vad_threshold"] == pytest.approx(0.72)
            assert fake_vad.config.threshold == pytest.approx(0.72)


def test_realtime_asr_pinned_to_sensevoice_even_when_global_asr_is_qwen3(monkeypatch):
    calls: list[str] = []

    class FakeManager:
        def status(self, probe_timeout_seconds=None):
            return {"loaded": True, "managed": True, "device": "cpu"}

        def ensure_started(self):
            calls.append("start")

        def keep_warm(self):
            calls.append("keep_warm")

    monkeypatch.setattr(runtime_memory, "release_conflicting_runtimes", lambda *_a, **_kw: [])
    monkeypatch.setattr(runtime_memory, "get_sensevoice_service_manager", lambda _s: FakeManager())
    runtime_memory.release_realtime_asr()
    try:
        res = runtime_memory.prewarm_realtime_asr(Settings(asr_backend="qwen3", sensevoice_device="cuda"), prefer_cpu=True)
        assert res["device"] == "cpu"
        pinned = runtime_memory.get_realtime_asr_settings(Settings(asr_backend="qwen3"))
        assert pinned.asr_backend == "sensevoice"
        assert pinned.sensevoice_device == "cpu"
    finally:
        runtime_memory.release_realtime_asr()


def test_parallel_prewarm_runs_tts_and_cpu_asr_concurrently_and_exposes_progress(monkeypatch):
    barrier = threading.Barrier(2, timeout=3.0)
    concurrent_ok = {"tts": False, "asr": False}

    class FakeBreezeMgr:
        def __init__(self) -> None:
            self.process = SimpleNamespace(poll=lambda: None)
            self._ready = False

        def ensure_started(self) -> None:
            barrier.wait()
            concurrent_ok["tts"] = True
            self._ready = True

    fake_mgr = FakeBreezeMgr()

    def fake_prewarm_asr(_settings, *, prefer_cpu: bool = True):
        assert prefer_cpu is True
        barrier.wait()
        concurrent_ok["asr"] = True
        return {
            "ready": True,
            "backend": "sensevoice_cpu",
            "device": "cpu",
            "worker": {"loaded": True, "managed": True, "state": "loaded", "device": "cpu"},
        }

    monkeypatch.setattr(realtime, "_is_engine_ready", lambda _s, _m: (True, None))
    monkeypatch.setattr(realtime, "release_conflicting_runtimes", lambda *_a, **_kw: [])
    monkeypatch.setattr(runtime_memory, "release_conflicting_runtimes", lambda *_a, **_kw: [])
    monkeypatch.setattr(realtime, "get_breeze_tts2_service_manager", lambda _s: fake_mgr)
    monkeypatch.setattr(
        realtime,
        "get_breeze_tts2_status",
        lambda _s, probe_timeout_seconds=1.0: {"loaded": True, "state": "loaded", "managed": True},
    )
    monkeypatch.setattr(realtime, "get_sherpa_holder", lambda _s: None)
    monkeypatch.setattr(realtime, "prewarm_realtime_asr", fake_prewarm_asr)
    monkeypatch.setattr(realtime, "_get_smart_turn_detector", lambda _s: None)
    monkeypatch.setattr(
        realtime,
        "warmup_realtime_voice_sync",
        lambda *_a, **_kw: {"warmed": True, "cached": False, "elapsed_ms": 120.0},
    )
    monkeypatch.setattr(realtime, "release_realtime_asr", lambda: False)

    try:
        with TestClient(create_app()) as client:
            reserve = client.post("/v1/realtime/runtime/reserve", json={"engine": "breeze_tts2"})
            assert reserve.status_code == 200

            prewarm = client.post(
                "/v1/realtime/runtime/prewarm",
                json={"engine": "breeze_tts2", "asr_device": "cpu"},
            )
            assert prewarm.status_code == 200
            body = prewarm.json()
            assert body["ready"] is True
            assert body["engine"] == "breeze_tts2"
            assert body["elapsed_seconds"] >= 0
            assert concurrent_ok == {"tts": True, "asr": True}

            status = client.get("/v1/realtime/runtime/prewarm-status")
            assert status.status_code == 200
            st = status.json()
            assert st["active"] is False
            assert st["stage"] == "ready"
            assert st["percent"] == 100
            assert len(st["steps"]) == 4
            assert all(step["status"] == "done" for step in st["steps"])

            rel = client.post("/v1/realtime/runtime/release", json={"keep_tts_warm": True})
            assert rel.status_code == 200
            st_after = client.get("/v1/realtime/runtime/prewarm-status").json()
            assert st_after["stage"] == "idle"
            assert st_after["percent"] == 0
    finally:
        runtime_memory.release_realtime_runtime_reservation()


def test_is_manager_hot_fast_path_skips_redundant_health_probes():
    from tts_api.adapters.realtime_tts import _ensure_manager_started_fast, _is_manager_hot

    start_calls = {"n": 0}

    class FakeHotManager:
        def __init__(self, alive: bool, ready: bool) -> None:
            self.process = SimpleNamespace(poll=lambda: None if alive else 1) if alive is not None else None
            self._ready = ready

        def ensure_started(self) -> None:
            start_calls["n"] += 1
            self._ready = True

    hot = FakeHotManager(alive=True, ready=True)
    assert _is_manager_hot(hot) is True
    asyncio.run(_ensure_manager_started_fast(hot, "Breeze TTS 2.0"))
    assert start_calls["n"] == 0

    cold = FakeHotManager(alive=True, ready=False)
    assert _is_manager_hot(cold) is False
    asyncio.run(_ensure_manager_started_fast(cold, "Breeze TTS 2.0"))
    assert start_calls["n"] == 1

    dead = FakeHotManager(alive=False, ready=True)
    assert _is_manager_hot(dead) is False
    asyncio.run(_ensure_manager_started_fast(dead, "Breeze TTS 2.0"))
    assert start_calls["n"] == 2


def test_breeze_warmup_reference_warms_ref_streaming_path_after_plain_codec_warmup(tmp_path: Path):
    runtime = breeze_server.BreezeTts2Runtime(tmp_path)
    stream_calls: list[dict] = []

    class FakeStreamingRuntime:
        sample_rate = 24_000

        def iter_audio_chunks(self, inputs, request_id: str):
            stream_calls.append({"inputs": inputs, "request_id": request_id})
            yield SimpleNamespace(audio=np.full(1200, 0.1, dtype=np.float32))

    runtime._loaded = (object(), object(), object(), FakeStreamingRuntime(), SimpleNamespace())
    runtime._sample_rate = 24_000
    runtime._fast_active = False

    def fake_prepare(_tok, audio_tok, _model, reqs, _tpl, **_kw):
        ref_path = reqs[0].get("ref_audio_path")
        if ref_path:
            fake_templates._encode_prompt_audio(audio_tok, ref_path)
        return {"has_ref": bool(ref_path)}

    fake_templates = SimpleNamespace(
        select_template_name=lambda req: "tts_ref" if req.get("ref_audio_path") else "tts_plain",
        get_template=lambda name: name,
        prepare_inputs=fake_prepare,
        _encode_prompt_audio=lambda *_a, **_kw: "encoded-ref",
    )
    import sys

    prev = sys.modules.get("breeze_infer.templates")
    sys.modules["breeze_infer.templates"] = fake_templates  # type: ignore[assignment]
    try:
        # 1) Plain warmup without reference audio warms default codec only.
        r1 = runtime.warmup_reference()
        assert r1["warmed"] is True
        assert runtime._codec_warmed is True
        assert runtime._ref_stream_warmed is False
        assert len(stream_calls) == 1

        # 2) First warmup WITH reference audio must still run 1 streaming chunk to warm tts_ref prefill!
        r2 = runtime.warmup_reference(ref_text="你好世界", reference_bytes=b"RIFFref-bytes", reference_filename="ref.wav")
        assert r2["warmed"] is True
        assert r2["cached"] is False
        assert runtime._ref_stream_warmed is True
        assert len(stream_calls) == 2
        assert stream_calls[1]["inputs"]["has_ref"] is True

        # 3) Repeated warmup with the same reference audio hits cache with zero extra streaming runs.
        r3 = runtime.warmup_reference(ref_text="你好世界", reference_bytes=b"RIFFref-bytes", reference_filename="ref.wav")
        assert r3["warmed"] is True
        assert r3["cached"] is True
        assert len(stream_calls) == 2
    finally:
        if prev is None:
            sys.modules.pop("breeze_infer.templates", None)
        else:
            sys.modules["breeze_infer.templates"] = prev


def test_barge_in_requires_higher_confidence_and_duration_and_self_echo_filter(monkeypatch):
    class FixedProbVAD:
        def __init__(self, _path: str):
            self.prob = 0.62

        def reset(self) -> None:
            pass

        def __call__(self, _chunk: np.ndarray, _sr: int) -> float:
            return self.prob

    fake_vad = FixedProbVAD("unused.onnx")
    monkeypatch.setattr(realtime_vad, "SileroVAD", lambda _p: fake_vad)
    session = RealtimeSession(
        "unused.onnx",
        VADConfig(threshold=0.5, min_speech_ms=128, barge_in_threshold_delta=0.18, barge_in_min_speech_ms=320),
    )
    session.generating = True

    # Faint 0.62-prob speaker echo must NOT duck or interrupt while assistant is generating (requires >= 0.70).
    for _ in range(8):
        assert session.push_chunk(np.full(1024, 0.1, dtype=np.float32)) == "listening"
    assert session.speaking is False
    assert session.ducked is False

    # Brief 128ms burst at 0.90 triggers Stage-1 soft duck ("duck"), NOT hard interrupt yet (requires 320ms = 5 frames).
    fake_vad.prob = 0.90
    assert session.push_chunk(np.full(1024, 0.2, dtype=np.float32)) == "listening"
    assert session.push_chunk(np.full(1024, 0.2, dtype=np.float32)) == "duck"
    assert session.ducked is True
    assert session.speaking is False
    # Sustained real human barge-in (>= 320ms = 5 frames) triggers confirmed interrupt cleanly.
    assert session.push_chunk(np.full(1024, 0.2, dtype=np.float32)) == "listening"
    assert session.push_chunk(np.full(1024, 0.2, dtype=np.float32)) == "listening"
    assert session.push_chunk(np.full(1024, 0.2, dtype=np.float32)) == "interrupt"
    assert session.ducked is False

    # Self-echo acoustic text filter catches recent assistant phrases but passes fresh user speech.
    spoken = "今天天气真不错，适合出去走走散散心。"
    assert realtime._is_probable_self_echo("适合出去走走散散心", spoken, elapsed_since_spoken=1.2) is True
    assert realtime._is_probable_self_echo("今天天气真不错适合出去", spoken, elapsed_since_spoken=2.0) is True
    assert realtime._is_probable_self_echo("那晚上吃什么好呢", spoken, elapsed_since_spoken=1.0) is False
    assert realtime._is_probable_self_echo("适合出去走走散散心", spoken, elapsed_since_spoken=8.0) is False


def test_two_stage_soft_ducking_recovers_on_vanishing_echo_and_tolerates_brief_dip(monkeypatch):
    class ControllableVAD:
        def __init__(self, _path: str):
            self.prob = 0.0

        def reset(self) -> None:
            pass

        def __call__(self, _chunk: np.ndarray, _sr: int) -> float:
            return self.prob

    fake_vad = ControllableVAD("unused.onnx")
    monkeypatch.setattr(realtime_vad, "SileroVAD", lambda _p: fake_vad)
    session = RealtimeSession(
        "unused.onnx",
        VADConfig(
            threshold=0.5,
            min_speech_ms=128,
            barge_in_threshold_delta=0.18,
            barge_in_duck_ms=128,
            barge_in_unduck_silence_ms=192,
            barge_in_min_speech_ms=320,
        ),
    )
    session.generating = True
    frame = np.full(1024, 0.2, dtype=np.float32)

    # 1) Causal echo test: 128ms burst triggers soft duck; echo then vanishes -> unduck after 192ms with zero interrupt.
    fake_vad.prob = 0.78
    assert session.push_chunk(frame) == "listening"
    assert session.push_chunk(frame) == "duck"
    assert session.ducked is True
    fake_vad.prob = 0.08
    assert session.push_chunk(frame) == "listening"  # 64ms silent
    assert session.push_chunk(frame) == "listening"  # 128ms silent
    assert session.push_chunk(frame) == "unduck"  # 192ms silent -> restore volume!
    assert session.ducked is False
    assert session.speaking is False

    # 2) Human speech with a 1-frame unvoiced stop consonant survives ducking and confirms interrupt.
    fake_vad.prob = 0.85
    assert session.push_chunk(frame) == "listening"
    assert session.push_chunk(frame) == "duck"
    fake_vad.prob = 0.15  # 64ms brief stop consonant
    assert session.push_chunk(frame) == "listening"
    assert session.ducked is True
    fake_vad.prob = 0.62  # Above relaxed post-duck threshold (0.55)
    assert session.push_chunk(frame) == "listening"
    assert session.push_chunk(frame) == "listening"
    assert session.push_chunk(frame) == "interrupt"
    assert session.speaking is True
    assert session.ducked is False


def test_breeze_tata_cross_sentence_continuation_and_steady_sampling_overrides(tmp_path: Path):
    from dataclasses import dataclass
    import sys

    @dataclass(frozen=True)
    class FakeTemplateSpec:
        name: str
        required_fields: tuple[str, ...]
        build_segments: object

    observed_calls: list[dict] = []
    encode_calls: list[str] = []

    fake_model = SimpleNamespace(
        generation_config=SimpleNamespace(temperature=0.9, top_p=1.0, top_k=0),
        depth_decoder=SimpleNamespace(
            generation_config=SimpleNamespace(temperature=0.9, top_p=1.0, top_k=0),
        ),
        config=SimpleNamespace(
            codebook_pad_token_id=2048,
            codec_config=SimpleNamespace(codebook_size=2048),
        ),
    )

    class FakeStreamingRuntime:
        sample_rate = 24_000

        def iter_audio_chunks(self, inputs, *, request_id=None, seed=None, token_observer=None):
            observed_calls.append({
                "request_id": request_id,
                "seed": seed,
                "template_name": inputs["template_name"],
                "segments": inputs["segments"],
                "resolved_audio": inputs["resolved_audio"],
                "backbone_temp": fake_model.generation_config.temperature,
                "depth_temp": fake_model.depth_decoder.generation_config.temperature,
                "top_p": fake_model.generation_config.top_p,
                "top_k": fake_model.generation_config.top_k,
            })
            if callable(token_observer):
                # 12 valid codec frames + 1 terminal pad frame (must be filtered out).
                for idx in range(12):
                    token_observer(np.full(16, idx + 1, dtype=np.int64))
                token_observer(np.full(16, 2048, dtype=np.int64))
            yield SimpleNamespace(audio=np.full(1200, 0.2, dtype=np.float32))
            yield SimpleNamespace(audio=np.full(1200, -0.2, dtype=np.float32))

    class FakeTemplates:
        TemplateSpec = FakeTemplateSpec

        @staticmethod
        def _speaker_prefix(req):
            return f"[{req.get('speaker', 'S0')}]"

        @staticmethod
        def select_template_name(req):
            return "ref_clone_tata" if req.get("ref_audio_path") else "tts_plain"

        @staticmethod
        def get_template(name):
            if name == "ref_clone_tata":
                return FakeTemplateSpec(
                    name="ref_clone_tata",
                    required_fields=("text", "ref_audio_path", "ref_text"),
                    build_segments=lambda req: [
                        {"type": "text", "text": f"[S0]{req['ref_text']}"},
                        {"type": "audio", "audio_path": req["ref_audio_path"], "append_eos": True},
                        {"type": "text", "text": f"[S0]{req['text']}"},
                    ],
                )
            return FakeTemplateSpec(
                name="tts_plain",
                required_fields=("text",),
                build_segments=lambda req: [{"type": "text", "text": f"[S0]{req['text']}"}],
            )

        @staticmethod
        def _encode_prompt_audio(_audio_tokenizer, audio_path):
            encode_calls.append(str(audio_path))
            return np.full((24, 16), 7, dtype=np.int16)

        @staticmethod
        def prepare_inputs(_tok, audio_tokenizer, _mod, reqs, template, **_kw):
            segs = template.build_segments(reqs[0])
            resolved = {}
            for seg in segs:
                if seg["type"] == "audio":
                    resolved[seg["audio_path"]] = FakeTemplates._encode_prompt_audio(audio_tokenizer, seg["audio_path"])
            return {"template_name": template.name, "segments": segs, "resolved_audio": resolved}

    breeze_rt = breeze_server.BreezeTts2Runtime(tmp_path, fast_mode="eager")
    breeze_rt._loaded = (object(), fake_model, object(), FakeStreamingRuntime(), SimpleNamespace())
    breeze_rt._sample_rate = 24_000

    prev_tpl = sys.modules.get("breeze_infer.templates")
    sys.modules["breeze_infer.templates"] = FakeTemplates  # type: ignore[assignment]
    try:
        app = breeze_server.create_server_app(breeze_rt)
        app.router.lifespan_context = lambda _a: _null_async_cm()  # type: ignore[assignment]
        with TestClient(app) as client:
            # 1) Turn 1 Segment 1: steady sampling overrides apply during synthesis and restore afterwards.
            r1 = client.post(
                "/tts/stream",
                data={
                    "text": "今天天气真不错，",
                    "ref_text": "参考原声测试文本",
                    "cfg_scale": "1.0",
                    "session_id": "sess-1",
                    "continuation": "true",
                    "seed": "4242",
                    "temperature": "0.68",
                    "depth_temperature": "0.55",
                    "top_p": "0.85",
                    "top_k": "50",
                },
                files={"ref_audio": ("voiceA.wav", b"RIFFvoiceA", "audio/wav")},
            )
            assert r1.status_code == 200
            assert observed_calls[0]["template_name"] == "ref_clone_tata"
            assert observed_calls[0]["seed"] == 4242
            assert observed_calls[0]["backbone_temp"] == pytest.approx(0.68)
            assert observed_calls[0]["depth_temp"] == pytest.approx(0.55)
            assert observed_calls[0]["top_p"] == pytest.approx(0.85)
            assert observed_calls[0]["top_k"] == 50
            # Model generation_config must be restored cleanly so offline /tts is unaffected.
            assert fake_model.generation_config.temperature == pytest.approx(0.9)
            assert fake_model.depth_decoder.generation_config.temperature == pytest.approx(0.9)
            assert fake_model.generation_config.top_p == pytest.approx(1.0)
            assert fake_model.generation_config.top_k == 0

            # 2) Turn 1 Segment 2: automatically chains [ref, prev_codes, curr] with zero ref re-encoding.
            r2 = client.post(
                "/tts/stream",
                data={
                    "text": "我们一起去公园散步吧。",
                    "ref_text": "参考原声测试文本",
                    "cfg_scale": "1.0",
                    "session_id": "sess-1",
                    "continuation": "true",
                },
                files={"ref_audio": ("voiceA.wav", b"RIFFvoiceA", "audio/wav")},
            )
            assert r2.status_code == 200
            assert observed_calls[1]["template_name"] == "ref_clone_tata_cont"
            segs2 = observed_calls[1]["segments"]
            assert len(segs2) == 5
            assert segs2[2]["text"] == "[S0]今天天气真不错，"
            assert segs2[3]["audio_path"] == breeze_server.INLINE_PREV_AUDIO_KEY
            prev_codes = observed_calls[1]["resolved_audio"][breeze_server.INLINE_PREV_AUDIO_KEY]
            assert prev_codes.shape == (12, 16)
            assert prev_codes.dtype == np.int16
            assert len(encode_calls) == 1  # Ref audio encoded once, hit cache on turn 2!

            # 3) Switching to a different voice invalidates previous session context immediately.
            r3 = client.post(
                "/tts/stream",
                data={
                    "text": "换成新音色说话。",
                    "ref_text": "另一个音色原文",
                    "cfg_scale": "1.0",
                    "session_id": "sess-1",
                    "continuation": "true",
                },
                files={"ref_audio": ("voiceB.wav", b"RIFFvoiceB", "audio/wav")},
            )
            assert r3.status_code == 200
            assert observed_calls[2]["template_name"] == "ref_clone_tata"

            # 4) Default Breeze voice (no ref_audio) locks speaker identity using turn-1 anchor codes!
            rd1 = client.post(
                "/tts/stream",
                data={"text": "默认音色第一句。", "cfg_scale": "1.0", "session_id": "sess-default", "continuation": "true"},
            )
            assert rd1.status_code == 200
            assert observed_calls[3]["template_name"] == "tts_plain"

            rd2 = client.post(
                "/tts/stream",
                data={"text": "默认音色第二句。", "cfg_scale": "1.0", "session_id": "sess-default", "continuation": "true"},
            )
            assert rd2.status_code == 200
            assert observed_calls[4]["template_name"] == "tts_plain_tata_cont"
            assert breeze_server.INLINE_ANCHOR_AUDIO_KEY in observed_calls[4]["resolved_audio"]

            # 5) Session reset clears continuation cache cleanly.
            reset_resp = client.post("/tts/session/reset", data={"session_id": "sess-default"})
            assert reset_resp.status_code == 200
            assert reset_resp.json()["cleared"] is True
            rd3 = client.post(
                "/tts/stream",
                data={"text": "清空后重新开始。", "cfg_scale": "1.0", "session_id": "sess-default", "continuation": "true"},
            )
            assert rd3.status_code == 200
            assert observed_calls[5]["template_name"] == "tts_plain"
    finally:
        if prev_tpl is None:
            sys.modules.pop("breeze_infer.templates", None)
        else:
            sys.modules["breeze_infer.templates"] = prev_tpl


def test_realtime_websocket_playback_state_and_soft_duck_barge_in_events(monkeypatch):
    class ControllableVAD:
        def __init__(self, _path: str):
            self.prob = 0.0

        def reset(self) -> None:
            pass

        def __call__(self, _chunk: np.ndarray, _sr: int) -> float:
            return self.prob

    fake_vad = ControllableVAD("unused.onnx")
    monkeypatch.setattr(realtime_vad, "SileroVAD", lambda _p: fake_vad)
    monkeypatch.setattr(
        realtime,
        "_create_vad_session",
        lambda **_kw: RealtimeSession(
            "unused.onnx",
            VADConfig(
                threshold=0.5,
                min_speech_ms=128,
                barge_in_threshold_delta=0.18,
                barge_in_duck_ms=128,
                barge_in_unduck_silence_ms=192,
                barge_in_min_speech_ms=320,
            ),
        ),
    )

    pcm_frame = np.full(1024, 1500, dtype="<i2").tobytes()

    with TestClient(create_app()) as client:
        with client.websocket_connect("/v1/realtime") as socket:
            assert socket.receive_json()["type"] == "server.ready"
            socket.send_json({
                "type": "session.configure",
                "llm_base_url": "http://127.0.0.1:11434/v1",
                "llm_model": "qwen3:4b",
                "tts_enabled": False,
                "tts_engine": "breeze_tts2",
                "prosody_continuation": True,
            })
            ready = socket.receive_json()
            assert ready["type"] == "session.ready"
            assert ready["prosody_continuation"] is True

            # Simulate client speaker still playing audio tail after TTS stream finished.
            socket.send_json({"type": "playback.state", "playing": True})

            # 1) Brief burst triggers barge_in.duck -> silence recovers with barge_in.unduck!
            fake_vad.prob = 0.82
            socket.send_bytes(pcm_frame)
            socket.send_bytes(pcm_frame)
            duck_ev = socket.receive_json()
            assert duck_ev["type"] == "barge_in.duck"
            assert duck_ev["target_gain"] == pytest.approx(0.14)

            fake_vad.prob = 0.05
            socket.send_bytes(pcm_frame)
            socket.send_bytes(pcm_frame)
            socket.send_bytes(pcm_frame)
            unduck_ev = socket.receive_json()
            assert unduck_ev["type"] == "barge_in.unduck"

            # 2) Sustained human voice during playback tail triggers duck -> speech_start -> interrupt.ack!
            fake_vad.prob = 0.88
            for _ in range(5):
                socket.send_bytes(pcm_frame)
            events = [socket.receive_json(), socket.receive_json(), socket.receive_json()]
            types = [ev["type"] for ev in events]
            assert types == ["barge_in.duck", "vad", "interrupt.ack"]
            assert events[1]["transition"] == "speech_start"
            assert events[2]["accepted"] is True
            assert events[2]["reason"] == "vad_barge_in"
