"""OpenTTS HTTP worker for Breeze TTS 2, run by the model's isolated Python."""

import argparse
import asyncio
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, contextmanager
import gc
import hashlib
import importlib
import inspect
from io import BytesIO
import logging
import math
import os
from pathlib import Path
import sys
import tempfile
from threading import Event, Lock, Thread
import time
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
DEFAULT_SESSION_CONTEXT_CAPACITY = 8
CONTINUATION_MIN_FRAMES = 4
CONTINUATION_MAX_SEGMENT_FRAMES = 125
CONTINUATION_MAX_TOTAL_PROMPT_FRAMES = 280
INLINE_ANCHOR_AUDIO_KEY = "__opentts_anchor_codes__"
INLINE_PREV_AUDIO_KEY = "__opentts_prev_codes__"


def _codec_frame_count(codes: object) -> int:
    shape = getattr(codes, "shape", None)
    if shape is not None and len(shape) >= 1:
        return int(shape[0])
    try:
        return len(codes)  # type: ignore[arg-type]
    except TypeError:
        return 0


def _pack_collected_codec_frames(frames: list[object], model: object) -> object | None:
    """Stack observed per-step codec frames into a CPU contiguous (T, C) int16 tensor."""
    if not frames:
        return None
    config = getattr(model, "config", None)
    pad_token_id = getattr(config, "codebook_pad_token_id", None)
    codec_cfg = getattr(config, "codec_config", None)
    codebook_size = getattr(codec_cfg, "codebook_size", None)

    first = frames[0]
    if hasattr(first, "detach") and hasattr(first, "dim"):
        import torch

        stacked = torch.stack([f.detach() for f in frames], dim=0).cpu()
        if stacked.ndim != 2:
            return None
        valid_mask = torch.ones(stacked.shape[0], dtype=torch.bool)
        if pad_token_id is not None:
            valid_mask &= ~(stacked == int(pad_token_id)).all(dim=1)
        valid_mask &= (stacked >= 0).all(dim=1)
        if codebook_size is not None:
            valid_mask &= (stacked < int(codebook_size)).all(dim=1)
        filtered = stacked[valid_mask]
        if filtered.shape[0] < CONTINUATION_MIN_FRAMES:
            return None
        return filtered.to(dtype=torch.int16).contiguous()

    import numpy as np

    arr = np.stack([np.asarray(f) for f in frames], axis=0)
    if arr.ndim != 2:
        return None
    valid_mask = np.ones(arr.shape[0], dtype=bool)
    if pad_token_id is not None:
        valid_mask &= ~np.all(arr == int(pad_token_id), axis=1)
    valid_mask &= np.all(arr >= 0, axis=1)
    if codebook_size is not None:
        valid_mask &= np.all(arr < int(codebook_size), axis=1)
    filtered = arr[valid_mask]
    if filtered.shape[0] < CONTINUATION_MIN_FRAMES:
        return None
    return np.ascontiguousarray(filtered.astype(np.int16, copy=False))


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
        self._session_context: OrderedDict[str, dict[str, object]] = OrderedDict()
        self._session_context_capacity = DEFAULT_SESSION_CONTEXT_CAPACITY
        self._continuation_hits = 0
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
                "session_context_count": len(self._session_context),
                "continuation_hits": self._continuation_hits,
            }

    def reset_session_context(self, session_id: str | None = None) -> bool:
        with self._infer_lock:
            if session_id:
                return self._session_context.pop(session_id, None) is not None
            had_any = bool(self._session_context)
            self._session_context.clear()
            return had_any

    @contextmanager
    def _scoped_sampling_overrides(
        self,
        model: object,
        *,
        temperature: float | None = None,
        depth_temperature: float | None = None,
        top_p: float | None = None,
        top_k: int | None = None,
    ):
        """Temporarily override Breeze backbone & depth decoder sampling params without recapturing CUDA Graphs."""
        if temperature is None and depth_temperature is None and top_p is None and top_k is None:
            yield
            return

        saved: list[tuple[object, str, bool, object]] = []

        def _set_attr(cfg: object | None, name: str, value: object | None) -> None:
            if cfg is None or value is None:
                return
            existed = hasattr(cfg, name)
            prev = getattr(cfg, name, None)
            saved.append((cfg, name, existed, prev))
            setattr(cfg, name, value)

        backbone_cfg = getattr(model, "generation_config", None)
        depth_decoder = getattr(model, "depth_decoder", None)
        depth_cfg = getattr(depth_decoder, "generation_config", None) if depth_decoder is not None else None

        _set_attr(backbone_cfg, "temperature", temperature)
        _set_attr(backbone_cfg, "top_p", top_p)
        _set_attr(backbone_cfg, "top_k", top_k)

        resolved_depth_temp = depth_temperature if depth_temperature is not None else temperature
        _set_attr(depth_cfg, "temperature", resolved_depth_temp)
        _set_attr(depth_cfg, "top_p", top_p)
        _set_attr(depth_cfg, "top_k", top_k)

        try:
            yield
        finally:
            for cfg, name, existed, prev in reversed(saved):
                if existed:
                    setattr(cfg, name, prev)
                else:
                    try:
                        delattr(cfg, name)
                    except AttributeError:
                        pass

    @contextmanager
    def _scoped_reference_code_cache(
        self,
        templates_mod,
        ref_path: str | None,
        ref_sha256: str | None,
        *,
        inline_codes: dict[str, object] | None = None,
    ):
        """Deduplicate reference audio tokenization and inject cached session continuation codes."""
        original = getattr(templates_mod, "_encode_prompt_audio", None)
        has_ref_cache = bool(ref_path and ref_sha256 and self.ref_cache_capacity > 0)
        if not callable(original) or (not has_ref_cache and not inline_codes):
            yield
            return

        def cached_encode(audio_tokenizer, audio_path):
            key = str(audio_path)
            if inline_codes and key in inline_codes:
                cached_inline = inline_codes[key]
                return cached_inline.clone() if hasattr(cached_inline, "clone") else cached_inline
            if has_ref_cache and key == ref_path and ref_sha256 is not None:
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

    def _build_continuation_template(
        self,
        templates_mod,
        request: dict[str, str],
        *,
        session_id: str | None,
        ref_sha256: str | None,
        continuation: bool,
        cfg: float,
    ) -> tuple[object | None, dict[str, object]]:
        """Build a native TATA multi-segment prompt chaining fixed ref/anchor + previous segment codes."""
        if not session_id or not continuation or cfg != 1.0 or request.get("instruction"):
            return None, {}
        template_spec_cls = getattr(templates_mod, "TemplateSpec", None)
        if template_spec_cls is None:
            return None, {}
        entry = self._session_context.get(session_id)
        if entry is None:
            return None, {}
        if entry.get("ref_sha256") != ref_sha256:
            self._session_context.pop(session_id, None)
            return None, {}
        self._session_context.move_to_end(session_id)

        speaker_prefix_fn = getattr(templates_mod, "_speaker_prefix", None)
        prefix = speaker_prefix_fn(request) if callable(speaker_prefix_fn) else f"[{request.get('speaker', 'S0')}]"

        inline_codes: dict[str, object] = {}
        has_ref = bool(request.get("ref_audio_path") and request.get("ref_text") and ref_sha256)
        prev_text = str(entry.get("prev_text") or "").strip()
        prev_codes = entry.get("prev_codes")
        prev_frames = _codec_frame_count(prev_codes) if prev_codes is not None else 0

        if has_ref:
            if not prev_text or prev_codes is None or not (CONTINUATION_MIN_FRAMES <= prev_frames <= CONTINUATION_MAX_SEGMENT_FRAMES):
                return None, {}
            cached_ref = self._ref_code_cache.get(ref_sha256) if ref_sha256 else None
            ref_frames = _codec_frame_count(cached_ref) if cached_ref is not None else 0
            if ref_frames + prev_frames > CONTINUATION_MAX_TOTAL_PROMPT_FRAMES:
                return None, {}
            inline_codes[INLINE_PREV_AUDIO_KEY] = prev_codes

            def _build_ref_cont_segments(req: dict[str, str]) -> list[dict[str, object]]:
                return [
                    {"type": "text", "text": f"{prefix}{req['ref_text']}"},
                    {"type": "audio", "audio_path": req["ref_audio_path"], "append_eos": True, "drop_last_frame": False},
                    {"type": "text", "text": f"{prefix}{prev_text}"},
                    {"type": "audio", "audio_path": INLINE_PREV_AUDIO_KEY, "append_eos": True, "drop_last_frame": False},
                    {"type": "text", "text": f"{prefix}{req['text']}"},
                ]

            self._continuation_hits += 1
            return (
                template_spec_cls(
                    name="ref_clone_tata_cont",
                    required_fields=("text", "ref_audio_path", "ref_text"),
                    build_segments=_build_ref_cont_segments,
                ),
                inline_codes,
            )

        # Default Breeze voice (no ref_audio): lock speaker identity to turn-1 anchor + optional prev segment.
        anchor_text = str(entry.get("anchor_text") or "").strip()
        anchor_codes = entry.get("anchor_codes")
        anchor_frames = _codec_frame_count(anchor_codes) if anchor_codes is not None else 0
        if not anchor_text or anchor_codes is None or anchor_frames < CONTINUATION_MIN_FRAMES:
            return None, {}
        inline_codes[INLINE_ANCHOR_AUDIO_KEY] = anchor_codes
        use_prev = (
            bool(prev_text)
            and prev_codes is not None
            and prev_codes is not anchor_codes
            and CONTINUATION_MIN_FRAMES <= prev_frames <= CONTINUATION_MAX_SEGMENT_FRAMES
            and (anchor_frames + prev_frames) <= CONTINUATION_MAX_TOTAL_PROMPT_FRAMES
        )
        if use_prev and prev_codes is not None:
            inline_codes[INLINE_PREV_AUDIO_KEY] = prev_codes

        def _build_default_cont_segments(req: dict[str, str]) -> list[dict[str, object]]:
            segs: list[dict[str, object]] = [
                {"type": "text", "text": f"{prefix}{anchor_text}"},
                {"type": "audio", "audio_path": INLINE_ANCHOR_AUDIO_KEY, "append_eos": True, "drop_last_frame": False},
            ]
            if use_prev:
                segs.extend(
                    [
                        {"type": "text", "text": f"{prefix}{prev_text}"},
                        {"type": "audio", "audio_path": INLINE_PREV_AUDIO_KEY, "append_eos": True, "drop_last_frame": False},
                    ]
                )
            segs.append({"type": "text", "text": f"{prefix}{req['text']}"})
            return segs

        self._continuation_hits += 1
        return (
            template_spec_cls(
                name="tts_plain_tata_cont",
                required_fields=("text",),
                build_segments=_build_default_cont_segments,
            ),
            inline_codes,
        )

    def _record_session_continuation(
        self,
        session_id: str | None,
        ref_sha256: str | None,
        text: str,
        collected_frames: list[object],
        model: object,
    ) -> None:
        if not session_id or not collected_frames:
            return
        cleaned_text = text.strip()
        if len(cleaned_text) < 2:
            return
        packed = _pack_collected_codec_frames(collected_frames, model)
        if packed is None:
            return
        frame_count = _codec_frame_count(packed)
        if not (CONTINUATION_MIN_FRAMES <= frame_count <= CONTINUATION_MAX_SEGMENT_FRAMES):
            return
        entry = self._session_context.get(session_id)
        if entry is None or entry.get("ref_sha256") != ref_sha256:
            entry = {
                "ref_sha256": ref_sha256,
                "anchor_text": cleaned_text if ref_sha256 is None else None,
                "anchor_codes": packed if ref_sha256 is None else None,
                "prev_text": cleaned_text,
                "prev_codes": packed,
            }
            self._session_context[session_id] = entry
        else:
            if ref_sha256 is None and entry.get("anchor_codes") is None:
                entry["anchor_text"] = cleaned_text
                entry["anchor_codes"] = packed
            entry["prev_text"] = cleaned_text
            entry["prev_codes"] = packed
        self._session_context.move_to_end(session_id)
        while len(self._session_context) > self._session_context_capacity:
            self._session_context.popitem(last=False)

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

    def synthesize(
        self,
        request: dict[str, str],
        cfg: float,
        reference: BinaryIO | None,
        *,
        session_id: str | None = None,
        continuation: bool = True,
        seed: int | None = None,
        temperature: float | None = None,
        top_p: float | None = None,
        top_k: int | None = None,
    ) -> bytes:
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
        cleaned_session_id = (session_id or "").strip() or None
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

            cont_template, inline_codes = self._build_continuation_template(
                templates_mod,
                request,
                session_id=cleaned_session_id,
                ref_sha256=ref_sha256,
                continuation=continuation,
                cfg=cfg,
            )
            template = cont_template if cont_template is not None else get_template(select_template_name(request))
            try:
                with self._scoped_reference_code_cache(
                    templates_mod,
                    ref_path_str,
                    ref_sha256,
                    inline_codes=inline_codes or None,
                ):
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
                collected_frames: list[object] = []
                should_collect = bool(cleaned_session_id and continuation and cfg == 1.0 and not request.get("instruction"))

                def _observe_frame(frame: object) -> None:
                    collected_frames.append(frame.detach() if hasattr(frame, "detach") else frame)

                iter_fn = active_runtime.iter_audio_chunks
                iter_kwargs: dict[str, object] = {"request_id": request["id"]}
                try:
                    sig = inspect.signature(iter_fn)
                    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
                    if seed is not None and (has_var_kw or "seed" in sig.parameters):
                        iter_kwargs["seed"] = int(seed)
                    if should_collect and (has_var_kw or "token_observer" in sig.parameters):
                        iter_kwargs["token_observer"] = _observe_frame
                except (TypeError, ValueError):
                    pass

                buffer = BytesIO()
                with self._scoped_sampling_overrides(
                    model,
                    temperature=temperature,
                    top_p=top_p,
                    top_k=top_k,
                ):
                    with soundfile.SoundFile(
                        buffer, mode="w", samplerate=active_runtime.sample_rate, channels=1, format="WAV", subtype="PCM_16"
                    ) as wav:
                        for chunk in iter_fn(inputs, **iter_kwargs):
                            wav.write(chunk.audio)
                        if wav.tell() == 0:
                            raise RuntimeError("Breeze TTS 2 未生成任何音频帧。")

                if should_collect and collected_frames:
                    try:
                        self._record_session_continuation(
                            cleaned_session_id,
                            ref_sha256,
                            request.get("text", ""),
                            collected_frames,
                            model,
                        )
                    except Exception as exc:
                        LOGGER.warning("Breeze TTS 2 记录跨句声学续接状态失败（已忽略）：%s", exc)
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
        *,
        session_id: str | None = None,
        continuation: bool = True,
        seed: int | None = None,
        temperature: float | None = None,
        depth_temperature: float | None = None,
        top_p: float | None = None,
        top_k: int | None = None,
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
        cleaned_session_id = (session_id or "").strip() or None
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

            cont_template, inline_codes = self._build_continuation_template(
                templates_mod,
                request,
                session_id=cleaned_session_id,
                ref_sha256=ref_sha256,
                continuation=continuation,
                cfg=cfg,
            )
            template = cont_template if cont_template is not None else get_template(select_template_name(request))
            try:
                with self._scoped_reference_code_cache(
                    templates_mod,
                    ref_path_str,
                    ref_sha256,
                    inline_codes=inline_codes or None,
                ):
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
                collected_frames: list[object] = []
                should_collect = bool(cleaned_session_id and continuation and cfg == 1.0 and not request.get("instruction"))

                def _observe_frame(frame: object) -> None:
                    if cancel_event is not None and cancel_event.is_set():
                        return
                    # Detach on-device without forcing a per-step GPU->CPU sync.
                    collected_frames.append(frame.detach() if hasattr(frame, "detach") else frame)

                iter_fn = active_runtime.iter_audio_chunks
                iter_kwargs: dict[str, object] = {"request_id": request["id"]}
                try:
                    sig = inspect.signature(iter_fn)
                    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
                    if seed is not None and (has_var_kw or "seed" in sig.parameters):
                        iter_kwargs["seed"] = int(seed)
                    if should_collect and (has_var_kw or "token_observer" in sig.parameters):
                        iter_kwargs["token_observer"] = _observe_frame
                except (TypeError, ValueError):
                    pass

                completed_cleanly = False
                with self._scoped_sampling_overrides(
                    model,
                    temperature=temperature,
                    depth_temperature=depth_temperature,
                    top_p=top_p,
                    top_k=top_k,
                ):
                    stream = iter_fn(inputs, **iter_kwargs)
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
                        completed_cleanly = cancel_event is None or not cancel_event.is_set()
                    finally:
                        close = getattr(stream, "close", None)
                        if callable(close):
                            close()

                if completed_cleanly and should_collect and collected_frames:
                    try:
                        self._record_session_continuation(
                            cleaned_session_id,
                            ref_sha256,
                            request.get("text", ""),
                            collected_frames,
                            model,
                        )
                    except Exception as exc:
                        LOGGER.warning("Breeze TTS 2 记录跨句声学续接状态失败（已忽略）：%s", exc)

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
        session_id: str | None = Form(None),
        continuation: bool | None = Form(None),
        seed: int | None = Form(None),
        temperature: float | None = Form(None),
        top_p: float | None = Form(None),
        top_k: int | None = Form(None),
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
            cleaned_session_id = (session_id or "").strip() or None

            def _invoke_synth() -> bytes:
                synth_kwargs: dict[str, object] = {}
                try:
                    sig = inspect.signature(runtime.synthesize)
                    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
                    for key, value in (
                        ("session_id", cleaned_session_id),
                        ("continuation", continuation),
                        ("seed", seed),
                        ("temperature", temperature),
                        ("top_p", top_p),
                        ("top_k", top_k),
                    ):
                        if value is not None and (has_var_kw or key in sig.parameters):
                            synth_kwargs[key] = value
                except (TypeError, ValueError):
                    pass
                return runtime.synthesize(request, cfg, reference, **synth_kwargs)

            executor = getattr(runtime, "_stream_executor", None)
            if executor is not None:
                loop = asyncio.get_running_loop()
                audio = await loop.run_in_executor(executor, _invoke_synth)
            else:
                audio = await run_in_threadpool(_invoke_synth)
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

    @app.post("/tts/session/reset")
    async def reset_tts_session(session_id: str | None = Form(None)) -> dict:
        cleaned = (session_id or "").strip() or None
        cleared = await run_in_threadpool(runtime.reset_session_context, cleaned)
        return {"cleared": cleared, "session_id": cleaned}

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
        session_id: str | None = Form(None),
        continuation: bool = Form(True),
        seed: int | None = Form(None),
        temperature: float | None = Form(None),
        depth_temperature: float | None = Form(None),
        top_p: float | None = Form(None),
        top_k: int | None = Form(None),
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
            if temperature is not None and (not math.isfinite(temperature) or not 0.05 <= temperature <= 2.0):
                raise ValueError("temperature 必须是 0.05 到 2.0 之间的有限数值。")
            if depth_temperature is not None and (not math.isfinite(depth_temperature) or not 0.05 <= depth_temperature <= 2.0):
                raise ValueError("depth_temperature 必须是 0.05 到 2.0 之间的有限数值。")
            if top_p is not None and (not math.isfinite(top_p) or not 0.05 <= top_p <= 1.0):
                raise ValueError("top_p 必须是 0.05 到 1.0 之间的有限数值。")
            if top_k is not None and not 0 <= top_k <= 1024:
                raise ValueError("top_k 必须是 0 到 1024 之间的整数。")

            sample_rate = runtime.get_sample_rate()
            req_id = (request_id or "").strip() or uuid4().hex
            cleaned_session_id = (session_id or "").strip() or None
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

        def _put_cancellable(item: tuple[str, object], *, max_wait_s: float = 30.0) -> bool:
            deadline = time.monotonic() + max_wait_s
            while not cancel_event.is_set():
                async def _try_put() -> bool:
                    try:
                        queue.put_nowait(item)
                        return True
                    except asyncio.QueueFull:
                        return False

                try:
                    placed = asyncio.run_coroutine_threadsafe(_try_put(), loop).result(timeout=1.0)
                except Exception:
                    return False
                if placed:
                    return True
                if time.monotonic() >= deadline:
                    return False
                cancel_event.wait(0.02)
            return False

        def _producer() -> None:
            try:
                for pcm in runtime.stream_pcm16(
                    payload_request,
                    cfg,
                    ref_bytes,
                    ref_filename,
                    cancel_event=cancel_event,
                    session_id=cleaned_session_id,
                    continuation=continuation,
                    seed=seed,
                    temperature=temperature,
                    depth_temperature=depth_temperature,
                    top_p=top_p,
                    top_k=top_k,
                ):
                    if cancel_event.is_set():
                        break
                    if not _put_cancellable(("chunk", pcm), max_wait_s=30.0):
                        cancel_event.set()
                        break
            except Exception as exc:
                if not cancel_event.is_set():
                    _put_cancellable(("error", exc), max_wait_s=5.0)
            finally:
                if not cancel_event.is_set():
                    _put_cancellable(("done", None), max_wait_s=2.0)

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
                while True:
                    try:
                        queue.get_nowait()
                    except asyncio.QueueEmpty:
                        break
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
