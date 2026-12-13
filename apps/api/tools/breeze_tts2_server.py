"""OpenTTS HTTP worker for Breeze TTS 2, run by the model's isolated Python."""

import argparse
import asyncio
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, contextmanager
import gc
import hashlib
import importlib
from io import BytesIO
import logging
import math
import os
from pathlib import Path
import sys
import tempfile
from threading import Event, Lock, Thread
from typing import BinaryIO, Iterator
from uuid import uuid4

from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool
import uvicorn


LOGGER = logging.getLogger("uvicorn.error")
SERVER_ID = "opentts-breeze-tts2"

ALLOWED_REFERENCE_SUFFIXES = {".wav", ".flac", ".ogg", ".mp3"}
DEFAULT_REF_CACHE_CAPACITY = 16


def _import_submodule(name: str):
    """Import a submodule cleanly even when unit tests stub only the leaf entry in sys.modules."""
    loaded = sys.modules.get(name)
    if loaded is not None:
        return loaded
    return importlib.import_module(name)


def _safe_reference_suffix(filename: str | None) -> str:
    suffix = Path(filename or "").suffix.lower()
    return suffix if suffix in ALLOWED_REFERENCE_SUFFIXES else ".wav"


def _parse_fast_mode(value: str | bool | None) -> str:
    if isinstance(value, bool):
        return "auto" if value else "eager"
    if value is None:
        return "auto"
    lowered = str(value).strip().lower()
    if lowered in {"0", "false", "no", "off", "eager"}:
        return "eager"
    if lowered in {"1", "true", "yes", "on", "auto", "fast", "cudagraph"}:
        return "auto"
    return "auto"


def _enable_cuda_tf32(torch_mod) -> bool:
    """Enable TF32 matmul/cuDNN on Ampere/Ada/Blackwell while keeping cudnn.benchmark off.

    TTS audio lengths vary on every sentence; enabling ``cudnn.benchmark`` causes
    repeated algorithm searches and large workspace VRAM spikes on variable-length
    1D convolutions. TF32 alone speeds up FP32 projections/vocoders with zero VRAM cost.
    """
    enabled = False
    backends = getattr(torch_mod, "backends", None)
    cuda_backend = getattr(backends, "cuda", None)
    matmul = getattr(cuda_backend, "matmul", None)
    if matmul is not None and hasattr(matmul, "allow_tf32"):
        try:
            matmul.allow_tf32 = True
            enabled = True
        except Exception:
            pass
    cudnn = getattr(backends, "cudnn", None)
    if cudnn is not None:
        if hasattr(cudnn, "allow_tf32"):
            try:
                cudnn.allow_tf32 = True
                enabled = True
            except Exception:
                pass
        if hasattr(cudnn, "benchmark"):
            try:
                cudnn.benchmark = False
            except Exception:
                pass
    set_precision = getattr(torch_mod, "set_float32_matmul_precision", None)
    if callable(set_precision):
        try:
            set_precision("high")
            enabled = True
        except Exception:
            pass
    return enabled


def _install_pure_cudagraph_depth_decoder(fast_streaming_mod) -> bool:
    """Allow DepthDecoderGraph CUDA Graph capture without requiring Triton/torch.compile.

    Upstream ``FastBreezeStreamingRuntime`` passes ``fast=self._fast_depth_decoder`` to
    ``DepthDecoderGraph``, which enables ``torch.compile`` (requiring Triton) *and* calls
    ``capture()``. Wrapping ``DepthDecoderGraph`` to keep ``fast=False`` skips Triton
    compilation while still capturing the full 15-codebook pure PyTorch CUDA Graph,
    delivering 3x-4.5x faster inference on Windows with ~4s load time and +67 MB VRAM.
    """
    depth_cls = getattr(fast_streaming_mod, "DepthDecoderGraph", None)
    if depth_cls is None or not isinstance(depth_cls, type):
        return False
    if getattr(depth_cls, "_opentts_pure_cudagraph", False):
        return True

    class _PureCudaGraphDepthDecoder(depth_cls):
        _opentts_pure_cudagraph = True

        def __init__(self, *args, **kwargs):
            kwargs["fast"] = False
            super().__init__(*args, **kwargs)

    fast_streaming_mod.DepthDecoderGraph = _PureCudaGraphDepthDecoder
    return True


class BreezeTts2Runtime:
    def __init__(
        self,
        model_dir: Path,
        *,
        fast_mode: str | bool = "auto",
        ref_cache_capacity: int = DEFAULT_REF_CACHE_CAPACITY,
    ):
        self.model_dir = model_dir
        self.fast_mode = _parse_fast_mode(fast_mode)
        self.ref_cache_capacity = max(0, int(ref_cache_capacity))
        self._loaded = None
        self._loading = False
        self._sample_rate: int | None = None
        self._error: str | None = None
        self._fast_active = False
        self._attn_implementation = "eager"
        self._tf32_enabled = False
        self._cuda_graphs: list[str] = []
        self._ref_code_cache: OrderedDict[str, object] = OrderedDict()
        self._ref_cache_hits = 0
        self._ref_cache_misses = 0
        self._codec_warmed = False
        self._ref_stream_warmed = False
        self._state_lock = Lock()
        self._infer_lock = Lock()
        self._cancel_lock = Lock()
        self._cancel_events: OrderedDict[str, Event] = OrderedDict()
        self._stream_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="breeze-stream")

    def start_loading(self) -> None:
        with self._state_lock:
            if self._loading or self._loaded is not None:
                return
            self._loading = True
            self._error = None
        Thread(target=self._load, name="breeze-tts2-load", daemon=True).start()

    def _build_streaming_runtime(
        self,
        model,
        audio_tokenizer,
        tokenizer,
        fast_streaming_mod,
        *,
        use_fast_graphs: bool,
    ) -> tuple[object, bool, list[str]]:
        FastBreezeStreamingRuntime = fast_streaming_mod.FastBreezeStreamingRuntime
        FastStreamingConfig = fast_streaming_mod.FastStreamingConfig
        if use_fast_graphs:
            _install_pure_cudagraph_depth_decoder(fast_streaming_mod)
            try:
                config = FastStreamingConfig(
                    fast_all=None,
                    fast_text_encoder=False,
                    fast_backbone_prefill=False,
                    fast_backbone_decode=True,
                    fast_depth_decoder=True,
                    fast_codec=False,
                    max_new_tokens=1500,
                    max_seq_len=2048,
                    repetition_penalty=1.1,
                )
                runtime = FastBreezeStreamingRuntime(model, audio_tokenizer, config, tokenizer=tokenizer)
                return runtime, True, ["backbone_decode", "depth_decoder"]
            except TypeError:
                LOGGER.warning("Breeze FastStreamingConfig 不支持分阶段 CUDA Graph 参数，回退到 eager 档位。")
        config = FastStreamingConfig(
            fast_all=False, max_new_tokens=1500, max_seq_len=2048, repetition_penalty=1.1
        )
        runtime = FastBreezeStreamingRuntime(model, audio_tokenizer, config, tokenizer=tokenizer)
        return runtime, False, []

    def _load(self) -> None:
        try:
            # Heavy imports and device checks run off the HTTP event loop.
            import torch

            if not torch.cuda.is_available():
                raise RuntimeError("Breeze TTS 2 需要可用的 NVIDIA CUDA。请检查驱动与 PyTorch CUDA wheel。")
            if not torch.cuda.is_bf16_supported(including_emulation=False):
                raise RuntimeError("Breeze TTS 2 需要 GPU 原生 BF16 支持。请检查当前 NVIDIA 显卡。")

            from breeze_infer.runtime import load_runtime, update_generation_config_for_breeze
            fast_streaming_mod = _import_submodule("models.fast_streaming")
            import soundfile

            if not self.model_dir.is_dir():
                raise FileNotFoundError(f"Breeze TTS 2 权重目录不存在：{self.model_dir}")

            want_fast = self.fast_mode != "eager"
            tf32_enabled = _enable_cuda_tf32(torch) if want_fast else False

            attn_impl = "sdpa" if want_fast else "eager"
            try:
                tokenizer, model, audio_tokenizer = load_runtime(
                    self.model_dir, device="cuda:0", attn_implementation=attn_impl
                )
            except Exception as exc:
                if attn_impl != "sdpa":
                    raise
                LOGGER.warning("Breeze TTS 2 加载 sdpa 注意力失败（%s），自动回退到 eager。", exc)
                attn_impl = "eager"
                tokenizer, model, audio_tokenizer = load_runtime(
                    self.model_dir, device="cuda:0", attn_implementation=attn_impl
                )

            update_generation_config_for_breeze(model)
            runtime, fast_active, cuda_graphs = self._build_streaming_runtime(
                model,
                audio_tokenizer,
                tokenizer,
                fast_streaming_mod,
                use_fast_graphs=want_fast,
            )
            # Release temporary safetensors/load allocator blocks before graph capture
            # so 12 GB WDDM GPUs stay below the shared-memory spill threshold.
            gc.collect()
            if hasattr(torch.cuda, "empty_cache"):
                torch.cuda.empty_cache()

            # Pre-capture single-branch (cfg=1.0) CUDA Graphs on the dedicated streaming
            # thread so turn 1 gets hot TTFA without paying lazy capture latency.
            ensure_graphs = getattr(runtime, "_ensure_graphs", None)
            if fast_active and callable(ensure_graphs):
                try:
                    self._stream_executor.submit(ensure_graphs, 1, 1.0).result()
                except Exception as exc:
                    LOGGER.warning(
                        "Breeze TTS 2 启动预捕获单分支 CUDA Graph 失败（将延迟到首句捕获）：%s",
                        exc,
                    )
                finally:
                    gc.collect()
                    if hasattr(torch.cuda, "empty_cache"):
                        torch.cuda.empty_cache()
            sample_rate = int(runtime.sample_rate)
            if sample_rate <= 0:
                raise ValueError(f"Breeze TTS 2 的模型采样率无效：{sample_rate}")
        except Exception as exc:
            LOGGER.exception("Breeze TTS 2 模型加载失败")
            with self._state_lock:
                self._error = f"{type(exc).__name__}: {exc}"
                self._loading = False
            return

        with self._state_lock:
            self._loaded = (tokenizer, model, audio_tokenizer, runtime, soundfile)
            self._sample_rate = sample_rate
            self._fast_active = fast_active
            self._attn_implementation = attn_impl
            self._tf32_enabled = tf32_enabled
            self._cuda_graphs = cuda_graphs
            self._loading = False
        LOGGER.info(
            "Breeze TTS 2 已就绪（attn=%s, fast_mode=%s, cuda_graphs=%s, tf32=%s, %s Hz）",
            attn_impl,
            fast_active,
            cuda_graphs,
            tf32_enabled,
            sample_rate,
        )

    def health(self) -> dict:
        with self._state_lock:
            ready = self._loaded is not None
            return {
                "status": "error" if self._error else "ok",
                "managed_server": SERVER_ID,
                "streaming": True,
                "models_loaded": {"tts": ready, "all_ready": ready},
                "loading": self._loading,
                "error": self._error,
                "sample_rate": self._sample_rate,
                "fast_mode": self._fast_active,
                "attn_implementation": self._attn_implementation,
                "tf32": self._tf32_enabled,
                "cuda_graphs": list(self._cuda_graphs),
                "ref_cache_size": len(self._ref_code_cache),
                "ref_cache_hits": self._ref_cache_hits,
                "ref_cache_misses": self._ref_cache_misses,
            }

    @contextmanager
    def _scoped_reference_code_cache(self, templates_mod, ref_path: str | None, ref_sha256: str | None):
        """Deduplicate reference audio tokenization across CFG branches and repeated requests."""
        original = getattr(templates_mod, "_encode_prompt_audio", None)
        if not callable(original) or not ref_path or not ref_sha256 or self.ref_cache_capacity <= 0:
            yield
            return

        def cached_encode(audio_tokenizer, audio_path):
            if str(audio_path) == ref_path:
                cached = self._ref_code_cache.get(ref_sha256)
                if cached is not None:
                    self._ref_code_cache.move_to_end(ref_sha256)
                    self._ref_cache_hits += 1
                    return cached.clone() if hasattr(cached, "clone") else cached
                codes = original(audio_tokenizer, audio_path)
                stored = codes.detach().cpu().contiguous() if hasattr(codes, "detach") else codes
                self._ref_code_cache[ref_sha256] = stored
                self._ref_code_cache.move_to_end(ref_sha256)
                while len(self._ref_code_cache) > self.ref_cache_capacity:
                    self._ref_code_cache.popitem(last=False)
                self._ref_cache_misses += 1
                return stored.clone() if hasattr(stored, "clone") else stored
            return original(audio_tokenizer, audio_path)

        templates_mod._encode_prompt_audio = cached_encode
        try:
            yield
        finally:
            templates_mod._encode_prompt_audio = original

    def _fallback_to_eager_runtime(self) -> object:
        fast_streaming_mod = _import_submodule("models.fast_streaming")
        import torch

        with self._state_lock:
            loaded = self._loaded
        assert loaded is not None
        tokenizer, model, audio_tokenizer, _old_runtime, soundfile = loaded
        empty_cache = getattr(getattr(torch, "cuda", None), "empty_cache", None)
        if callable(empty_cache):
            try:
                empty_cache()
            except Exception:
                pass
        eager_runtime, _, _ = self._build_streaming_runtime(
            model,
            audio_tokenizer,
            tokenizer,
            fast_streaming_mod,
            use_fast_graphs=False,
        )
        with self._state_lock:
            self._loaded = (tokenizer, model, audio_tokenizer, eager_runtime, soundfile)
            self._fast_active = False
            self._cuda_graphs = []
        return eager_runtime

    def synthesize(self, request: dict[str, str], cfg: float, reference: BinaryIO | None) -> bytes:
        with self._state_lock:
            loaded = self._loaded
            error = self._error
        if loaded is None:
            raise HTTPException(status_code=503, detail=error or "Breeze TTS 2 正在加载模型。")

        templates_mod = _import_submodule("breeze_infer.templates")

        prepare_inputs = templates_mod.prepare_inputs
        select_template_name = templates_mod.select_template_name
        get_template = templates_mod.get_template

        tokenizer, model, audio_tokenizer, runtime, soundfile = loaded
        libsndfile_error = getattr(soundfile, "LibsndfileError", None)
        audio_read_errors = (
            (libsndfile_error,)
            if isinstance(libsndfile_error, type) and issubclass(libsndfile_error, BaseException)
            else ()
        )
        reference_filename = getattr(reference, "_opentts_filename", None) if reference is not None else None
        with self._infer_lock, tempfile.TemporaryDirectory(prefix="opentts-breeze-") as directory:
            ref_path_str: str | None = None
            ref_sha256: str | None = None
            if reference is not None:
                raw_bytes = reference.read()
                ref_sha256 = hashlib.sha256(raw_bytes).hexdigest()
                ref_path = Path(directory) / f"reference{_safe_reference_suffix(reference_filename)}"
                # Close the file before SoundFile opens it on Windows.
                ref_path.write_bytes(raw_bytes)
                ref_path_str = str(ref_path)
                request["ref_audio_path"] = ref_path_str

            template = get_template(select_template_name(request))
            try:
                with self._scoped_reference_code_cache(templates_mod, ref_path_str, ref_sha256):
                    inputs = prepare_inputs(
                        tokenizer,
                        audio_tokenizer,
                        model,
                        [request],
                        template,
                        guidance_scale=cfg,
                        guidance_scale_ref=None,
                        guidance_scale_ins=None,
                    )
            except audio_read_errors as exc:
                raise ValueError(f"Breeze TTS 2 无法读取参考音频：{exc}") from exc

            def _render(active_runtime) -> bytes:
                buffer = BytesIO()
                with soundfile.SoundFile(
                    buffer, mode="w", samplerate=active_runtime.sample_rate, channels=1, format="WAV", subtype="PCM_16"
                ) as wav:
                    for chunk in active_runtime.iter_audio_chunks(inputs, request_id=request["id"]):
                        wav.write(chunk.audio)
                    if wav.tell() == 0:
                        raise RuntimeError("Breeze TTS 2 未生成任何音频帧。")
                return buffer.getvalue()

            try:
                return _render(runtime)
            except Exception as exc:
                if not self._fast_active:
                    raise
                LOGGER.warning(
                    "Breeze TTS 2 CUDA Graph 加速推理异常（%s），自动回退到 eager 档位并重试一次。",
                    exc,
                )
                fallback_runtime = self._fallback_to_eager_runtime()
                return _render(fallback_runtime)

    def get_sample_rate(self) -> int:
        with self._state_lock:
            loaded = self._loaded
            error = self._error
            sample_rate = self._sample_rate
        if loaded is None:
            raise HTTPException(status_code=503, detail=error or "Breeze TTS 2 正在加载模型。")
        return int(sample_rate or 24000)

    def register_cancel_event(self, request_id: str) -> Event:
        with self._cancel_lock:
            event = self._cancel_events.get(request_id)
            if event is None:
                event = Event()
                self._cancel_events[request_id] = event
            else:
                self._cancel_events.move_to_end(request_id)
            while len(self._cancel_events) > 128:
                self._cancel_events.popitem(last=False)
            return event

    def cancel_request(self, request_id: str) -> bool:
        event = self.register_cancel_event(request_id)
        event.set()
        return True

    def clear_cancel_event(self, request_id: str) -> None:
        with self._cancel_lock:
            self._cancel_events.pop(request_id, None)

    @staticmethod
    def _audio_to_pcm16(audio: object) -> bytes:
        import numpy as np

        data = audio
        if hasattr(data, "detach"):
            data = data.detach()
        if hasattr(data, "cpu"):
            data = data.cpu()
        if hasattr(data, "numpy"):
            data = data.numpy()
        arr = np.asarray(data)
        if arr.size == 0:
            return b""
        if arr.ndim > 1:
            arr = arr.reshape(-1)
        if arr.dtype == np.int16:
            return arr.astype("<i2", copy=False).tobytes()
        clipped = np.clip(arr.astype(np.float32, copy=False), -1.0, 1.0)
        return (clipped * 32767.0).astype("<i2").tobytes()

    def stream_pcm16(
        self,
        request: dict[str, str],
        cfg: float,
        reference_bytes: bytes | None,
        reference_filename: str | None = None,
        cancel_event: Event | None = None,
    ) -> Iterator[bytes]:
        with self._state_lock:
            loaded = self._loaded
            error = self._error
        if loaded is None:
            raise HTTPException(status_code=503, detail=error or "Breeze TTS 2 正在加载模型。")
        if cancel_event is not None and cancel_event.is_set():
            return

        templates_mod = _import_submodule("breeze_infer.templates")
        prepare_inputs = templates_mod.prepare_inputs
        select_template_name = templates_mod.select_template_name
        get_template = templates_mod.get_template

        tokenizer, model, audio_tokenizer, runtime, soundfile = loaded
        libsndfile_error = getattr(soundfile, "LibsndfileError", None)
        audio_read_errors = (
            (libsndfile_error,)
            if isinstance(libsndfile_error, type) and issubclass(libsndfile_error, BaseException)
            else ()
        )
        with self._infer_lock, tempfile.TemporaryDirectory(prefix="opentts-breeze-") as directory:
            if cancel_event is not None and cancel_event.is_set():
                return
            ref_path_str: str | None = None
            ref_sha256: str | None = None
            if reference_bytes:
                ref_sha256 = hashlib.sha256(reference_bytes).hexdigest()
                ref_path = Path(directory) / f"reference{_safe_reference_suffix(reference_filename)}"
                ref_path.write_bytes(reference_bytes)
                ref_path_str = str(ref_path)
                request["ref_audio_path"] = ref_path_str

            template = get_template(select_template_name(request))
            try:
                with self._scoped_reference_code_cache(templates_mod, ref_path_str, ref_sha256):
                    inputs = prepare_inputs(
                        tokenizer,
                        audio_tokenizer,
                        model,
                        [request],
                        template,
                        guidance_scale=cfg,
                        guidance_scale_ref=None,
                        guidance_scale_ins=None,
                    )
            except audio_read_errors as exc:
                raise ValueError(f"Breeze TTS 2 无法读取参考音频：{exc}") from exc

            emitted_any = False

            def _iter_once(active_runtime) -> Iterator[bytes]:
                nonlocal emitted_any
                stream = active_runtime.iter_audio_chunks(inputs, request_id=request["id"])
                try:
                    for chunk in stream:
                        if cancel_event is not None and cancel_event.is_set():
                            return
                        pcm = self._audio_to_pcm16(chunk.audio)
                        if pcm:
                            emitted_any = True
                            self._codec_warmed = True
                            if reference_bytes:
                                self._ref_stream_warmed = True
                            yield pcm
                        if cancel_event is not None and cancel_event.is_set():
                            return
                finally:
                    close = getattr(stream, "close", None)
                    if callable(close):
                        close()

            try:
                yield from _iter_once(runtime)
            except Exception as exc:
                if emitted_any or not self._fast_active or (cancel_event is not None and cancel_event.is_set()):
                    raise
                LOGGER.warning(
                    "Breeze TTS 2 流式 CUDA Graph 推理异常（%s），自动回退到 eager 档位并重试一次。",
                    exc,
                )
                fallback_runtime = self._fallback_to_eager_runtime()
                yield from _iter_once(fallback_runtime)

    def warmup_reference(
        self,
        *,
        ref_text: str | None = None,
        reference_bytes: bytes | None = None,
        reference_filename: str | None = None,
    ) -> dict[str, object]:
        """Pre-encode reference audio into the LRU cache and warm streaming codec kernels."""
        import time

        started = time.perf_counter()
        with self._state_lock:
            loaded = self._loaded
            error = self._error
        if loaded is None:
            raise HTTPException(status_code=503, detail=error or "Breeze TTS 2 正在加载模型。")

        cleaned_ref_text = (ref_text or "").strip() or None
        has_ref = bool(reference_bytes and cleaned_ref_text)
        ref_sha256 = hashlib.sha256(reference_bytes).hexdigest() if has_ref and reference_bytes else None
        if self._codec_warmed and (
            not has_ref
            or (self._ref_stream_warmed and ref_sha256 is not None and ref_sha256 in self._ref_code_cache)
        ):
            return {
                "warmed": True,
                "cached": True,
                "codec_warmed": True,
                "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 1),
            }

        if self._codec_warmed and self._ref_stream_warmed and has_ref and reference_bytes and cleaned_ref_text:
            templates_mod = _import_submodule("breeze_infer.templates")
            tokenizer, model, audio_tokenizer, _runtime, _soundfile = loaded
            with self._infer_lock, tempfile.TemporaryDirectory(prefix="opentts-breeze-warm-") as directory:
                ref_path = Path(directory) / f"reference{_safe_reference_suffix(reference_filename)}"
                ref_path.write_bytes(reference_bytes)
                req = {
                    "id": f"warmup-{uuid4().hex[:8]}",
                    "speaker": "S0",
                    "text": "你好",
                    "ref_text": cleaned_ref_text,
                    "ref_audio_path": str(ref_path),
                }
                template = templates_mod.get_template(templates_mod.select_template_name(req))
                with self._scoped_reference_code_cache(templates_mod, str(ref_path), ref_sha256):
                    templates_mod.prepare_inputs(
                        tokenizer,
                        audio_tokenizer,
                        model,
                        [req],
                        template,
                        guidance_scale=1.0,
                        guidance_scale_ref=None,
                        guidance_scale_ins=None,
                    )
            return {
                "warmed": True,
                "cached": False,
                "codec_warmed": True,
                "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 1),
            }

        # First-time streaming warmup: emit 1 chunk and stop immediately so both
        # _ref_code_cache and streaming codec/SDPA kernels are ready before turn 1.
        req = {"id": f"warmup-{uuid4().hex[:8]}", "speaker": "S0", "text": "你好"}
        if has_ref and cleaned_ref_text:
            req["ref_text"] = cleaned_ref_text
        cancel_ev = Event()
        stream = self.stream_pcm16(
            req,
            1.0,
            reference_bytes if has_ref else None,
            reference_filename if has_ref else None,
            cancel_event=cancel_ev,
        )
        try:
            for _chunk in stream:
                cancel_ev.set()
                break
        finally:
            close = getattr(stream, "close", None)
            if callable(close):
                close()
        return {
            "warmed": True,
            "cached": False,
            "codec_warmed": self._codec_warmed,
            "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 1),
        }


def create_server_app(runtime: BreezeTts2Runtime) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        runtime.start_loading()
        yield

    app = FastAPI(title="OpenTTS Managed Breeze TTS 2", lifespan=lifespan)

    @app.get("/health")
    async def health() -> dict:
        return runtime.health()

    @app.post("/tts")
    async def tts(
        text: str = Form(...),
        instruction: str | None = Form(None),
        ref_text: str | None = Form(None),
        ref_audio: UploadFile | None = File(None),
        cfg_scale: float | None = Form(None),
    ) -> Response:
        try:
            if not text.strip():
                raise ValueError("待合成文本不能为空。")
            instruction = (instruction or "").strip()
            ref_text = (ref_text or "").strip()
            if (ref_audio is not None) != bool(ref_text):
                raise ValueError("ref_audio 和 ref_text 必须同时提供。")
            if ref_audio is not None and ref_audio.size == 0:
                raise ValueError("ref_audio 不能为空文件。")

            # The upstream instruction templates supply negative prompts for CFG.
            # ref_clone_tata and tts_plain have only their positive branch.
            cfg = cfg_scale if cfg_scale is not None else (4.0 if instruction else 1.0)
            if not instruction and cfg != 1.0:
                raise ValueError("纯克隆和纯文本模式只支持 cfg_scale=1.0。")
            if not math.isfinite(cfg) or not 1.0 <= cfg <= 6.0:
                raise ValueError("cfg_scale 必须是 1.0 到 6.0 之间的有限数值。")

            request = {"id": uuid4().hex, "speaker": "S0", "text": text}
            if instruction:
                request["instruction"] = instruction
            if ref_text:
                request["ref_text"] = ref_text
            reference = ref_audio.file if ref_audio is not None else None
            if reference is not None and ref_audio is not None and ref_audio.filename:
                try:
                    setattr(reference, "_opentts_filename", ref_audio.filename)
                except AttributeError:
                    pass
            audio = await run_in_threadpool(runtime.synthesize, request, cfg, reference)
            return Response(content=audio, media_type="audio/wav")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except HTTPException:
            raise
        except Exception as exc:
            LOGGER.exception("Breeze TTS 2 合成失败")
            raise HTTPException(status_code=500, detail=f"Breeze TTS 2 合成失败：{exc}") from exc
        finally:
            if ref_audio is not None:
                await ref_audio.close()

    @app.post("/tts/cancel/{request_id}")
    async def cancel_tts(request_id: str) -> dict:
        return {"cancelled": runtime.cancel_request(request_id), "request_id": request_id}

    @app.post("/tts/warmup")
    async def warmup_tts(
        ref_text: str | None = Form(None),
        ref_audio: UploadFile | None = File(None),
    ) -> dict:
        try:
            cleaned_ref_text = (ref_text or "").strip() or None
            ref_bytes: bytes | None = None
            ref_name: str | None = None
            if ref_audio is not None:
                ref_bytes = await ref_audio.read()
                ref_name = ref_audio.filename
                if not ref_bytes:
                    ref_bytes = None
            loop = asyncio.get_running_loop()
            return await loop.run_in_executor(
                runtime._stream_executor,
                lambda: runtime.warmup_reference(
                    ref_text=cleaned_ref_text,
                    reference_bytes=ref_bytes,
                    reference_filename=ref_name,
                ),
            )
        except HTTPException:
            raise
        except Exception as exc:
            LOGGER.warning("Breeze TTS 2 音色预热失败：%s", exc)
            raise HTTPException(status_code=500, detail=f"Breeze TTS 2 音色预热失败：{exc}") from exc
        finally:
            if ref_audio is not None:
                await ref_audio.close()

    @app.post("/tts/stream")
    async def tts_stream(
        http_request: Request,
        text: str = Form(...),
        instruction: str | None = Form(None),
        ref_text: str | None = Form(None),
        ref_audio: UploadFile | None = File(None),
        cfg_scale: float | None = Form(None),
        request_id: str | None = Form(None),
    ) -> StreamingResponse:
        try:
            if not text.strip():
                raise ValueError("待合成文本不能为空。")
            instruction = (instruction or "").strip()
            ref_text = (ref_text or "").strip()
            if (ref_audio is not None) != bool(ref_text):
                raise ValueError("ref_audio 和 ref_text 必须同时提供。")
            if ref_audio is not None and ref_audio.size == 0:
                raise ValueError("ref_audio 不能为空文件。")

            cfg = cfg_scale if cfg_scale is not None else (4.0 if instruction else 1.0)
            if not instruction and cfg != 1.0:
                raise ValueError("纯克隆和纯文本模式只支持 cfg_scale=1.0。")
            if not math.isfinite(cfg) or not 1.0 <= cfg <= 6.0:
                raise ValueError("cfg_scale 必须是 1.0 到 6.0 之间的有限数值。")

            sample_rate = runtime.get_sample_rate()
            req_id = (request_id or "").strip() or uuid4().hex
            payload_request = {"id": req_id, "speaker": "S0", "text": text}
            if instruction:
                payload_request["instruction"] = instruction
            if ref_text:
                payload_request["ref_text"] = ref_text

            ref_bytes: bytes | None = None
            ref_filename: str | None = None
            if ref_audio is not None:
                ref_bytes = await ref_audio.read()
                ref_filename = ref_audio.filename
                if not ref_bytes:
                    raise ValueError("ref_audio 不能为空文件。")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except HTTPException:
            raise
        finally:
            if ref_audio is not None:
                await ref_audio.close()

        cancel_event = runtime.register_cancel_event(req_id)
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[tuple[str, object]] = asyncio.Queue(maxsize=32)

        def _producer() -> None:
            try:
                for pcm in runtime.stream_pcm16(
                    payload_request,
                    cfg,
                    ref_bytes,
                    ref_filename,
                    cancel_event=cancel_event,
                ):
                    if cancel_event.is_set():
                        break
                    fut = asyncio.run_coroutine_threadsafe(queue.put(("chunk", pcm)), loop)
                    fut.result(timeout=30.0)
            except Exception as exc:
                if not cancel_event.is_set():
                    try:
                        asyncio.run_coroutine_threadsafe(queue.put(("error", exc)), loop).result(timeout=5.0)
                    except Exception:
                        pass
            finally:
                try:
                    asyncio.run_coroutine_threadsafe(queue.put(("done", None)), loop).result(timeout=5.0)
                except Exception:
                    pass

        producer_future = loop.run_in_executor(runtime._stream_executor, _producer)

        async def _chunk_iterator():
            try:
                while True:
                    if await http_request.is_disconnected():
                        cancel_event.set()
                        break
                    try:
                        kind, item = await asyncio.wait_for(queue.get(), timeout=0.1)
                    except TimeoutError:
                        if cancel_event.is_set():
                            break
                        continue
                    if kind == "chunk":
                        yield item
                    elif kind == "error":
                        raise item  # type: ignore[misc]
                    elif kind == "done":
                        break
            finally:
                cancel_event.set()
                try:
                    await producer_future
                except Exception:
                    pass
                runtime.clear_cancel_event(req_id)

        return StreamingResponse(
            _chunk_iterator(),
            media_type="application/octet-stream",
            headers={
                "X-Sample-Rate": str(sample_rate),
                "X-Request-Id": req_id,
                "X-Audio-Format": "pcm_s16le",
                "Cache-Control": "no-store",
            },
        )

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default=os.environ.get("OPEN_TTS_BREEZE_TTS2_API_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("OPEN_TTS_BREEZE_TTS2_API_PORT", "8006")))
    parser.add_argument("--model-dir", type=Path, default=os.environ.get("OPEN_TTS_BREEZE_TTS2_MODEL_DIR"))
    parser.add_argument(
        "--fast-mode",
        default=os.environ.get("OPEN_TTS_BREEZE_TTS2_FAST_MODE", "auto"),
        help="Inference acceleration mode: auto (sdpa + pure CUDA Graphs + TF32) or eager.",
    )
    args = parser.parse_args()
    if args.model_dir is None:
        parser.error("--model-dir 或 OPEN_TTS_BREEZE_TTS2_MODEL_DIR 必须指定")
    uvicorn.run(
        create_server_app(BreezeTts2Runtime(args.model_dir, fast_mode=args.fast_mode)),
        host=args.host,
        port=args.port,
    )


if __name__ == "__main__":
    main()
