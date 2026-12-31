"""OpenTTS-managed HTTP inference server for official OpenBMB/VoxCPM2.

Runs inside the engine's isolated ``.venv`` without depending on any third-party
Windows lazy-pack ``api.py`` or regex startup patches. Exposes the exact
``GET /health`` and ``POST /tts`` contract expected by ``VoxCpm2Adapter``.
"""

from __future__ import annotations

import argparse
import asyncio
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
import hashlib
import importlib.util
from io import BytesIO
import os
from pathlib import Path
import re
import tempfile
import threading
import time
import traceback
from typing import Iterator
from uuid import uuid4
import wave

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
import uvicorn


DEFAULT_PROMPT_CACHE_CAPACITY = 16


def _parse_bool(value: str | bool | None, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    lowered = str(value).strip().lower()
    if lowered in {"1", "true", "yes", "on"}:
        return True
    if lowered in {"0", "false", "no", "off"}:
        return False
    return default


def _parse_optimize_mode(value: str | bool | None, default: str = "auto") -> str:
    if isinstance(value, bool):
        return "on" if value else "off"
    if value is None:
        return default
    lowered = str(value).strip().lower()
    if lowered in {"auto"}:
        return "auto"
    if lowered in {"1", "true", "yes", "on", "compile", "triton"}:
        return "on"
    if lowered in {"0", "false", "no", "off", "eager"}:
        return "off"
    return default


def _enable_cuda_tf32(torch_mod) -> bool:
    """Enable TF32 matmul/cuDNN while keeping cudnn.benchmark disabled for variable-length audio."""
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


class _ManagedVoxCpm2Runtime:
    def __init__(
        self,
        model_dir: str,
        device: str = "auto",
        optimize: str | bool = False,
        prompt_cache_capacity: int = DEFAULT_PROMPT_CACHE_CAPACITY,
    ):
        self.model_dir = model_dir
        self.device = device
        self.optimize_mode = _parse_optimize_mode(optimize, default="off")
        self.optimize = self.optimize_mode != "off"
        self.prompt_cache_capacity = max(0, int(prompt_cache_capacity))
        self.model = None
        self.sample_rate: int | None = None
        self.ready = False
        self.loading = False
        self.error: str | None = None
        self.tf32_enabled = False
        self.active_optimize_mode = "eager"
        self._text_normalizer = None
        self._prompt_cache: OrderedDict[tuple[str, str, bool], dict] = OrderedDict()
        self._prompt_cache_hits = 0
        self._prompt_cache_misses = 0
        self._stream_warmed = False
        self._infer_lock = threading.Lock()
        self._load_lock = threading.Lock()
        self._cancel_lock = threading.Lock()
        self._cancel_events: OrderedDict[str, threading.Event] = OrderedDict()
        # Keep model load, torch.compile warmup, and every inference call on the
        # exact same OS thread so PyTorch reduce-overhead CUDA Graph trees never
        # hit Windows TLS assertion errors across thread-pool hops.
        self._gpu_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="voxcpm2-gpu")

    def _maybe_apply_safe_compile(self, torch_mod) -> str:
        """Compile only the 3 fixed-shape per-step hot loops when Triton + CUDA are present.

        Keeping ``feat_encoder`` eager avoids Windows CUDA Graph TLS crashes and
        recompilation stalls on variable-length reference audio, while still delivering
        2.6x-4.5x faster generation (RTF ~0.85) with negligible VRAM overhead.
        """
        if self.optimize_mode == "off":
            return "eager_tf32" if self.tf32_enabled else "eager"

        tts_model = getattr(self.model, "tts_model", None)
        if tts_model is None:
            return "eager_tf32" if self.tf32_enabled else "eager"

        model_device = str(getattr(tts_model, "device", self.device) or "")
        cuda_mod = getattr(torch_mod, "cuda", None)
        cuda_ok = bool(cuda_mod and callable(getattr(cuda_mod, "is_available", None)) and cuda_mod.is_available())
        if not cuda_ok or not model_device.startswith("cuda"):
            return "eager"

        has_triton = importlib.util.find_spec("triton") is not None
        if not has_triton:
            if self.optimize_mode == "on":
                print(
                    "[OpenTTS-VoxCPM2] triton 未安装，自动回退到 eager+TF32 模式（Windows 可安装 triton-windows 开启编译加速）。",
                    flush=True,
                )
            return "eager_tf32" if self.tf32_enabled else "eager"

        if os.name == "nt":
            os.environ.setdefault("TORCHINDUCTOR_USE_STATIC_CUDA_LAUNCHER", "0")

        base_lm = getattr(tts_model, "base_lm", None)
        residual_lm = getattr(tts_model, "residual_lm", None)
        feat_decoder = getattr(tts_model, "feat_decoder", None)
        if (
            base_lm is None
            or residual_lm is None
            or feat_decoder is None
            or not hasattr(base_lm, "forward_step")
            or not hasattr(residual_lm, "forward_step")
            or not hasattr(feat_decoder, "estimator")
        ):
            return "eager_tf32" if self.tf32_enabled else "eager"

        raw_base_step = base_lm.forward_step
        raw_res_step = residual_lm.forward_step
        raw_estimator = feat_decoder.estimator
        try:
            compile_fn = getattr(torch_mod, "compile", None)
            if not callable(compile_fn):
                return "eager_tf32" if self.tf32_enabled else "eager"
            print("[OpenTTS-VoxCPM2] Enabling Windows-safe Triton reduce-overhead compile...", flush=True)
            base_lm.forward_step = compile_fn(raw_base_step, mode="reduce-overhead", fullgraph=True)
            residual_lm.forward_step = compile_fn(raw_res_step, mode="reduce-overhead", fullgraph=True)
            feat_decoder.estimator = compile_fn(raw_estimator, mode="reduce-overhead", fullgraph=True)
            # Warm up compiled graphs during preload so the first user request is fast.
            tts_model.generate(target_text="Hello, this is a warmup sentence.", max_len=10)
            return "triton_reduce_overhead"
        except Exception as exc:
            print(
                f"[OpenTTS-VoxCPM2] Warning: Triton compile failed ({type(exc).__name__}: {exc}); falling back to eager.",
                flush=True,
            )
            base_lm.forward_step = raw_base_step
            residual_lm.forward_step = raw_res_step
            feat_decoder.estimator = raw_estimator
            return "eager_tf32" if self.tf32_enabled else "eager"

    def load(self) -> None:
        with self._load_lock:
            if self.ready and self.model is not None:
                return
            self.loading = True
            self.error = None
            try:
                import torch
                from voxcpm import VoxCPM

                device_arg = None if self.device in {"", "auto"} else self.device
                if device_arg is None or str(device_arg).startswith("cuda"):
                    self.tf32_enabled = _enable_cuda_tf32(torch)

                # Always load with optimize=False so upstream never compiles feat_encoder
                # with reduce-overhead on Windows; we apply selective compilation below.
                try:
                    self.model = VoxCPM.from_pretrained(
                        self.model_dir,
                        load_denoiser=False,
                        local_files_only=True,
                        optimize=False,
                        device=device_arg,
                    )
                except TypeError:
                    # Older voxcpm builds may omit ``device`` or ``optimize``.
                    self.model = VoxCPM.from_pretrained(
                        self.model_dir,
                        load_denoiser=False,
                        local_files_only=True,
                    )
                tts_model = getattr(self.model, "tts_model", None)
                self.sample_rate = int(getattr(tts_model, "sample_rate", 48000) or 48000)
                self.active_optimize_mode = self._maybe_apply_safe_compile(torch)
                self.ready = True
                print(
                    f"[OpenTTS-VoxCPM2] Ready (sample_rate={self.sample_rate}, device={self.device}, "
                    f"optimize_mode={self.active_optimize_mode}, tf32={self.tf32_enabled})",
                    flush=True,
                )
            except Exception as exc:
                self.error = f"{type(exc).__name__}: {exc}"
                traceback.print_exc()
            finally:
                self.loading = False

    def _normalize_target_text(self, text: str, normalize: bool) -> str:
        cleaned = re.sub(r"\s+", " ", text.replace("\n", " "))
        if not normalize:
            return cleaned
        if self._text_normalizer is None:
            existing = getattr(self.model, "text_normalizer", None)
            if existing is not None:
                self._text_normalizer = existing
            else:
                try:
                    from voxcpm.utils.text_normalize import TextNormalizer

                    self._text_normalizer = TextNormalizer()
                except Exception:
                    return cleaned
        return self._text_normalizer.normalize(cleaned)

    def _can_use_prompt_cache(self, denoise: bool) -> bool:
        if self.prompt_cache_capacity <= 0:
            return False
        # When the managed server is loaded with ``load_denoiser=False``,
        # ``denoise=True`` is a no-op and must not disable Prompt Cache for
        # API/MCP callers that omit the ``denoise`` parameter.
        if denoise and getattr(self.model, "denoiser", None) is not None:
            return False
        tts_model = getattr(self.model, "tts_model", None)
        return bool(
            tts_model is not None
            and callable(getattr(tts_model, "build_prompt_cache", None))
            and callable(getattr(tts_model, "generate_with_prompt_cache", None))
        )

    def _get_or_build_prompt_cache(
        self,
        *,
        audio_sha256: str,
        prompt_audio_bytes: bytes | None,
        prompt_audio_suffix: str,
        prompt_audio_path: str | None,
        cleaned_prompt_text: str,
        is_ultimate_clone: bool,
    ) -> dict:
        cache_key = (audio_sha256, cleaned_prompt_text if is_ultimate_clone else "", is_ultimate_clone)
        cached = self._prompt_cache.get(cache_key)
        if cached is not None:
            self._prompt_cache.move_to_end(cache_key)
            self._prompt_cache_hits += 1
            return cached

        temp_path: Path | None = None
        try:
            resolved_path = prompt_audio_path
            if resolved_path is None:
                if not prompt_audio_bytes:
                    raise ValueError("参考音频内容为空。")
                with tempfile.NamedTemporaryFile(delete=False, suffix=prompt_audio_suffix or ".wav") as handle:
                    handle.write(prompt_audio_bytes)
                    temp_path = Path(handle.name)
                resolved_path = str(temp_path)

            tts_model = self.model.tts_model
            if is_ultimate_clone:
                built = tts_model.build_prompt_cache(
                    prompt_text=cleaned_prompt_text,
                    prompt_wav_path=resolved_path,
                    reference_wav_path=resolved_path,
                )
            else:
                built = tts_model.build_prompt_cache(
                    reference_wav_path=resolved_path,
                )
        finally:
            if temp_path is not None:
                temp_path.unlink(missing_ok=True)

        self._prompt_cache[cache_key] = built
        self._prompt_cache.move_to_end(cache_key)
        while len(self._prompt_cache) > self.prompt_cache_capacity:
            self._prompt_cache.popitem(last=False)
        self._prompt_cache_misses += 1
        return built

    def synthesize(
        self,
        *,
        text: str,
        control_instruction: str = "",
        prompt_audio_path: str | None = None,
        prompt_audio_bytes: bytes | None = None,
        prompt_audio_suffix: str = ".wav",
        prompt_text: str | None = None,
        cfg_value: float = 2.0,
        inference_timesteps: int = 10,
        normalize: bool = True,
        denoise: bool = False,
    ) -> bytes:
        if not self.ready or self.model is None:
            if self.error:
                raise RuntimeError(f"VoxCPM2 模型加载失败：{self.error}")
            raise RuntimeError("VoxCPM2 模型仍在预热中，请稍候。")

        cleaned_text = text.strip()
        if not cleaned_text:
            raise ValueError("待合成文本不能为空。")

        has_audio = bool(prompt_audio_path or prompt_audio_bytes)
        cleaned_instruction = (control_instruction or "").strip()
        cleaned_prompt_text = (prompt_text or "").strip()
        is_ultimate_clone = bool(has_audio and cleaned_prompt_text)

        target_text = cleaned_text
        if not is_ultimate_clone and cleaned_instruction:
            target_text = f"({cleaned_instruction}) {cleaned_text}"

        with self._infer_lock:
            if has_audio and self._can_use_prompt_cache(denoise=bool(denoise)):
                raw_bytes = prompt_audio_bytes
                if raw_bytes is None and prompt_audio_path is not None:
                    raw_bytes = Path(prompt_audio_path).read_bytes()
                audio_sha256 = hashlib.sha256(raw_bytes or b"").hexdigest()
                prompt_cache = self._get_or_build_prompt_cache(
                    audio_sha256=audio_sha256,
                    prompt_audio_bytes=prompt_audio_bytes,
                    prompt_audio_suffix=prompt_audio_suffix,
                    prompt_audio_path=prompt_audio_path,
                    cleaned_prompt_text=cleaned_prompt_text,
                    is_ultimate_clone=is_ultimate_clone,
                )
                normalized_text = self._normalize_target_text(target_text, normalize=bool(normalize))
                wav_tensor, _, _ = self.model.tts_model.generate_with_prompt_cache(
                    target_text=normalized_text,
                    prompt_cache=prompt_cache,
                    cfg_value=float(cfg_value),
                    inference_timesteps=int(inference_timesteps),
                    retry_badcase=True,
                )
                wav = (
                    wav_tensor.squeeze(0).cpu().numpy()
                    if hasattr(wav_tensor, "squeeze")
                    else wav_tensor
                )
            else:
                temp_path: Path | None = None
                try:
                    resolved_audio_path = prompt_audio_path
                    if resolved_audio_path is None and prompt_audio_bytes:
                        with tempfile.NamedTemporaryFile(delete=False, suffix=prompt_audio_suffix or ".wav") as handle:
                            handle.write(prompt_audio_bytes)
                            temp_path = Path(handle.name)
                        resolved_audio_path = str(temp_path)

                    kwargs: dict = {
                        "text": target_text,
                        "cfg_value": float(cfg_value),
                        "inference_timesteps": int(inference_timesteps),
                        "normalize": bool(normalize),
                        "denoise": bool(denoise),
                    }
                    if is_ultimate_clone and resolved_audio_path:
                        kwargs["prompt_wav_path"] = resolved_audio_path
                        kwargs["prompt_text"] = cleaned_prompt_text
                        kwargs["reference_wav_path"] = resolved_audio_path
                    elif resolved_audio_path:
                        kwargs["reference_wav_path"] = resolved_audio_path

                    try:
                        wav = self.model.generate(**kwargs)
                    except TypeError:
                        # Fallback if an older voxcpm version does not accept reference_wav_path.
                        kwargs.pop("reference_wav_path", None)
                        wav = self.model.generate(**kwargs)
                finally:
                    if temp_path is not None:
                        temp_path.unlink(missing_ok=True)

        samples = np.asarray(wav, dtype=np.float32).reshape(-1)
        pcm16 = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
        sample_rate = self.sample_rate or 48000
        buffer = BytesIO()
        with wave.open(buffer, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(sample_rate)
            wav_file.writeframes(pcm16)
        return buffer.getvalue()

    def register_cancel_event(self, request_id: str) -> threading.Event:
        with self._cancel_lock:
            event = self._cancel_events.get(request_id)
            if event is None:
                event = threading.Event()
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
    def _chunk_to_pcm16(chunk: object) -> bytes:
        data = chunk
        if hasattr(data, "detach"):
            data = data.detach()
        if hasattr(data, "cpu"):
            data = data.cpu()
        if hasattr(data, "numpy"):
            data = data.numpy()
        samples = np.asarray(data, dtype=np.float32).reshape(-1)
        if samples.size == 0:
            return b""
        return (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()

    def _can_use_prompt_cache_streaming(self, denoise: bool) -> bool:
        if not self._can_use_prompt_cache(denoise=denoise):
            return False
        tts_model = getattr(self.model, "tts_model", None)
        return bool(tts_model is not None and callable(getattr(tts_model, "generate_with_prompt_cache_streaming", None)))

    def stream_pcm16(
        self,
        *,
        text: str,
        control_instruction: str = "",
        prompt_audio_path: str | None = None,
        prompt_audio_bytes: bytes | None = None,
        prompt_audio_suffix: str = ".wav",
        prompt_text: str | None = None,
        cfg_value: float = 2.0,
        inference_timesteps: int = 6,
        normalize: bool = True,
        denoise: bool = False,
        cancel_event: threading.Event | None = None,
    ) -> Iterator[bytes]:
        if not self.ready or self.model is None:
            if self.error:
                raise RuntimeError(f"VoxCPM2 模型加载失败：{self.error}")
            raise RuntimeError("VoxCPM2 模型仍在预热中，请稍候。")

        cleaned_text = text.strip()
        if not cleaned_text:
            raise ValueError("待合成文本不能为空。")
        if cancel_event is not None and cancel_event.is_set():
            return

        has_audio = bool(prompt_audio_path or prompt_audio_bytes)
        cleaned_instruction = (control_instruction or "").strip()
        cleaned_prompt_text = (prompt_text or "").strip()
        is_ultimate_clone = bool(has_audio and cleaned_prompt_text)

        target_text = cleaned_text
        if not is_ultimate_clone and cleaned_instruction:
            target_text = f"({cleaned_instruction}) {cleaned_text}"

        with self._infer_lock:
            if cancel_event is not None and cancel_event.is_set():
                return
            if has_audio and self._can_use_prompt_cache_streaming(denoise=bool(denoise)):
                raw_bytes = prompt_audio_bytes
                if raw_bytes is None and prompt_audio_path is not None:
                    raw_bytes = Path(prompt_audio_path).read_bytes()
                audio_sha256 = hashlib.sha256(raw_bytes or b"").hexdigest()
                prompt_cache = self._get_or_build_prompt_cache(
                    audio_sha256=audio_sha256,
                    prompt_audio_bytes=prompt_audio_bytes,
                    prompt_audio_suffix=prompt_audio_suffix,
                    prompt_audio_path=prompt_audio_path,
                    cleaned_prompt_text=cleaned_prompt_text,
                    is_ultimate_clone=is_ultimate_clone,
                )
                normalized_text = self._normalize_target_text(target_text, normalize=bool(normalize))
                stream = self.model.tts_model.generate_with_prompt_cache_streaming(
                    target_text=normalized_text,
                    prompt_cache=prompt_cache,
                    cfg_value=float(cfg_value),
                    inference_timesteps=int(inference_timesteps),
                    retry_badcase=False,
                )
                try:
                    for item in stream:
                        if cancel_event is not None and cancel_event.is_set():
                            return
                        wav_chunk = item[0] if isinstance(item, tuple) else item
                        pcm = self._chunk_to_pcm16(wav_chunk)
                        if pcm:
                            self._stream_warmed = True
                            yield pcm
                        if cancel_event is not None and cancel_event.is_set():
                            return
                finally:
                    close = getattr(stream, "close", None)
                    if callable(close):
                        close()
                return

            if callable(getattr(self.model, "generate_streaming", None)):
                temp_path: Path | None = None
                try:
                    resolved_audio_path = prompt_audio_path
                    if resolved_audio_path is None and prompt_audio_bytes:
                        with tempfile.NamedTemporaryFile(delete=False, suffix=prompt_audio_suffix or ".wav") as handle:
                            handle.write(prompt_audio_bytes)
                            temp_path = Path(handle.name)
                        resolved_audio_path = str(temp_path)

                    kwargs: dict = {
                        "text": target_text,
                        "cfg_value": float(cfg_value),
                        "inference_timesteps": int(inference_timesteps),
                        "normalize": bool(normalize),
                        "denoise": bool(denoise),
                        "retry_badcase": False,
                    }
                    if is_ultimate_clone and resolved_audio_path:
                        kwargs["prompt_wav_path"] = resolved_audio_path
                        kwargs["prompt_text"] = cleaned_prompt_text
                        kwargs["reference_wav_path"] = resolved_audio_path
                    elif resolved_audio_path:
                        kwargs["reference_wav_path"] = resolved_audio_path

                    try:
                        stream = self.model.generate_streaming(**kwargs)
                    except TypeError:
                        kwargs.pop("reference_wav_path", None)
                        stream = self.model.generate_streaming(**kwargs)
                    try:
                        for chunk in stream:
                            if cancel_event is not None and cancel_event.is_set():
                                return
                            pcm = self._chunk_to_pcm16(chunk)
                            if pcm:
                                yield pcm
                            if cancel_event is not None and cancel_event.is_set():
                                return
                    finally:
                        close = getattr(stream, "close", None)
                        if callable(close):
                            close()
                finally:
                    if temp_path is not None:
                        temp_path.unlink(missing_ok=True)
                return

        # Fallback if a mock/older VoxCPM model only implements non-streaming generate().
        wav_bytes = self.synthesize(
            text=text,
            control_instruction=control_instruction,
            prompt_audio_path=prompt_audio_path,
            prompt_audio_bytes=prompt_audio_bytes,
            prompt_audio_suffix=prompt_audio_suffix,
            prompt_text=prompt_text,
            cfg_value=cfg_value,
            inference_timesteps=inference_timesteps,
            normalize=normalize,
            denoise=denoise,
        )
        with wave.open(BytesIO(wav_bytes), "rb") as source:
            while frames := source.readframes(2048):
                if cancel_event is not None and cancel_event.is_set():
                    return
                yield frames

    def warmup_reference(
        self,
        *,
        prompt_audio_bytes: bytes | None = None,
        prompt_audio_suffix: str = ".wav",
        prompt_text: str | None = None,
        inference_timesteps: int = 6,
    ) -> dict[str, object]:
        """Pre-build Prompt Cache and finish one-time streaming JIT warmup on the GPU thread."""
        import time

        started = time.perf_counter()
        if not self.ready or self.model is None:
            if self.error:
                raise RuntimeError(f"VoxCPM2 模型加载失败：{self.error}")
            raise RuntimeError("VoxCPM2 模型仍在预热中，请稍候。")

        cleaned_prompt_text = (prompt_text or "").strip()
        has_audio = bool(prompt_audio_bytes)
        is_ultimate = bool(has_audio and cleaned_prompt_text)
        audio_sha256 = hashlib.sha256(prompt_audio_bytes).hexdigest() if prompt_audio_bytes else ""
        cache_key = (audio_sha256, cleaned_prompt_text if is_ultimate else "", is_ultimate)

        if self._stream_warmed and (not has_audio or cache_key in self._prompt_cache):
            return {
                "warmed": True,
                "cached": True,
                "stream_warmed": True,
                "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 1),
            }

        if self._stream_warmed and has_audio and self._can_use_prompt_cache_streaming(denoise=False):
            with self._infer_lock:
                self._get_or_build_prompt_cache(
                    audio_sha256=audio_sha256,
                    prompt_audio_bytes=prompt_audio_bytes,
                    prompt_audio_suffix=prompt_audio_suffix,
                    prompt_audio_path=None,
                    cleaned_prompt_text=cleaned_prompt_text,
                    is_ultimate_clone=is_ultimate,
                )
            return {
                "warmed": True,
                "cached": False,
                "stream_warmed": True,
                "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 1),
            }

        cancel_ev = threading.Event()
        stream = self.stream_pcm16(
            text="你好",
            prompt_audio_bytes=prompt_audio_bytes,
            prompt_audio_suffix=prompt_audio_suffix,
            prompt_text=cleaned_prompt_text or None,
            cfg_value=2.0,
            inference_timesteps=max(4, min(15, int(inference_timesteps))),
            normalize=True,
            denoise=False,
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
            "stream_warmed": self._stream_warmed,
            "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 1),
        }


def create_server_app(runtime: _ManagedVoxCpm2Runtime) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        runtime._gpu_executor.submit(runtime.load)
        yield

    app = FastAPI(title="OpenTTS Managed VoxCPM2 Server", lifespan=lifespan)

    @app.get("/health")
    def health() -> dict:
        return {
            "status": "ok" if not runtime.error else "error",
            "managed_server": "opentts",
            "streaming": True,
            "models_loaded": {
                "tts": runtime.ready,
                "all_ready": runtime.ready,
            },
            "loading": runtime.loading,
            "sample_rate": runtime.sample_rate,
            "device": runtime.device,
            "optimize_mode": runtime.active_optimize_mode,
            "tf32": runtime.tf32_enabled,
            "prompt_cache_size": len(runtime._prompt_cache),
            "prompt_cache_hits": runtime._prompt_cache_hits,
            "prompt_cache_misses": runtime._prompt_cache_misses,
            "error": runtime.error,
        }

    @app.post("/tts")
    async def synthesize_tts(
        text: str = Form(...),
        control_instruction: str = Form(default=""),
        prompt_text: str | None = Form(default=None),
        cfg_value: float = Form(default=2.0),
        inference_timesteps: int = Form(default=10),
        normalize: str = Form(default="true"),
        denoise: str = Form(default="false"),
        prompt_audio: UploadFile | None = File(default=None),
    ) -> Response:
        try:
            raw_audio: bytes | None = None
            audio_suffix = ".wav"
            if prompt_audio is not None:
                audio_suffix = Path(prompt_audio.filename or "prompt.wav").suffix or ".wav"
                raw = await prompt_audio.read()
                if raw:
                    raw_audio = raw
            loop = asyncio.get_running_loop()
            wav_bytes = await loop.run_in_executor(
                runtime._gpu_executor,
                lambda: runtime.synthesize(
                    text=text,
                    control_instruction=control_instruction,
                    prompt_audio_bytes=raw_audio,
                    prompt_audio_suffix=audio_suffix,
                    prompt_text=prompt_text,
                    cfg_value=cfg_value,
                    inference_timesteps=inference_timesteps,
                    normalize=_parse_bool(normalize, True),
                    denoise=_parse_bool(denoise, False),
                ),
            )
            return Response(content=wav_bytes, media_type="audio/wav")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"VoxCPM2 推理失败：{exc}") from exc
        finally:
            if prompt_audio is not None:
                await prompt_audio.close()

    @app.post("/tts/cancel/{request_id}")
    async def cancel_tts(request_id: str) -> dict:
        return {"cancelled": runtime.cancel_request(request_id), "request_id": request_id}

    @app.post("/tts/warmup")
    async def warmup_tts(
        prompt_text: str | None = Form(default=None),
        inference_timesteps: int = Form(default=6),
        prompt_audio: UploadFile | None = File(default=None),
    ) -> dict:
        try:
            raw_audio: bytes | None = None
            audio_suffix = ".wav"
            if prompt_audio is not None:
                audio_suffix = Path(prompt_audio.filename or "prompt.wav").suffix or ".wav"
                raw = await prompt_audio.read()
                if raw:
                    raw_audio = raw
            loop = asyncio.get_running_loop()
            return await loop.run_in_executor(
                runtime._gpu_executor,
                lambda: runtime.warmup_reference(
                    prompt_audio_bytes=raw_audio,
                    prompt_audio_suffix=audio_suffix,
                    prompt_text=prompt_text,
                    inference_timesteps=inference_timesteps,
                ),
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"VoxCPM2 音色预热失败：{exc}") from exc
        finally:
            if prompt_audio is not None:
                await prompt_audio.close()

    @app.post("/tts/stream")
    async def synthesize_tts_stream(
        http_request: Request,
        text: str = Form(...),
        control_instruction: str = Form(default=""),
        prompt_text: str | None = Form(default=None),
        cfg_value: float = Form(default=2.0),
        inference_timesteps: int = Form(default=6),
        normalize: str = Form(default="true"),
        denoise: str = Form(default="false"),
        request_id: str | None = Form(default=None),
        prompt_audio: UploadFile | None = File(default=None),
    ) -> StreamingResponse:
        try:
            if not text.strip():
                raise ValueError("待合成文本不能为空。")
            if not runtime.ready or runtime.model is None:
                if runtime.error:
                    raise RuntimeError(f"VoxCPM2 模型加载失败：{runtime.error}")
                raise RuntimeError("VoxCPM2 模型仍在预热中，请稍候。")
            raw_audio: bytes | None = None
            audio_suffix = ".wav"
            if prompt_audio is not None:
                audio_suffix = Path(prompt_audio.filename or "prompt.wav").suffix or ".wav"
                raw = await prompt_audio.read()
                if raw:
                    raw_audio = raw
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        finally:
            if prompt_audio is not None:
                await prompt_audio.close()

        req_id = (request_id or "").strip() or uuid4().hex
        sample_rate = int(runtime.sample_rate or 48000)
        cancel_event = runtime.register_cancel_event(req_id)
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[tuple[str, object]] = asyncio.Queue(maxsize=32)
        parsed_normalize = _parse_bool(normalize, True)
        parsed_denoise = _parse_bool(denoise, False)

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
                    text=text,
                    control_instruction=control_instruction,
                    prompt_audio_bytes=raw_audio,
                    prompt_audio_suffix=audio_suffix,
                    prompt_text=prompt_text,
                    cfg_value=cfg_value,
                    inference_timesteps=inference_timesteps,
                    normalize=parsed_normalize,
                    denoise=parsed_denoise,
                    cancel_event=cancel_event,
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

        producer_future = loop.run_in_executor(runtime._gpu_executor, _producer)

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


def main() -> int:
    parser = argparse.ArgumentParser(description="OpenTTS managed VoxCPM2 HTTP server.")
    parser.add_argument("--host", default=os.environ.get("OPEN_TTS_VOXCPM2_API_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("OPEN_TTS_VOXCPM2_API_PORT", "8000")))
    parser.add_argument("--model-dir", default=os.environ.get("OPEN_TTS_VOXCPM2_MODEL_DIR", ""))
    parser.add_argument("--device", default=os.environ.get("OPEN_TTS_VOXCPM2_DEVICE", "auto"))
    parser.add_argument(
        "--optimize",
        action="store_true",
        default=None,
        help="Force enable Windows-safe Triton reduce-overhead compilation.",
    )
    parser.add_argument(
        "--optimize-mode",
        default=os.environ.get("OPEN_TTS_VOXCPM2_OPTIMIZE", "auto"),
        help="Compilation mode: auto (enable when Triton+CUDA present), on, or off.",
    )
    args = parser.parse_args()

    model_dir = args.model_dir.strip()
    if not model_dir or not Path(model_dir).is_dir():
        raise SystemExit(f"VoxCPM2 模型权重目录不存在：{model_dir or '<empty>'}")

    optimize_setting: str | bool = "on" if args.optimize else args.optimize_mode
    runtime = _ManagedVoxCpm2Runtime(
        model_dir=model_dir,
        device=args.device,
        optimize=optimize_setting,
    )
    app = create_server_app(runtime)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
