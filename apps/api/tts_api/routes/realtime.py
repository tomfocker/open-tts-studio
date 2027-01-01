"""Realtime voice-conversation WebSocket & unified local runtime controls.

Architecture (Plan B — Zero-Bloat Modular Realtime Pipeline)
------------------------------------------------------------
- **Ears (CPU, 0 VRAM)**: Silero VAD + optional Pipecat Smart Turn v3 ONNX
  semantic endpointing + CPU-pinned SenseVoice (in-memory ``/transcribe-pcm16``)
  or optional ``sherpa-onnx`` live streaming ASR. Because ASR stays off the GPU,
  it never competes with TTS for VRAM or ``local_gpu_generation_lock``.
- **Brain (Async LLM)**: Persistent ``httpx.AsyncClient`` SSE streaming with
  incremental ``<think>...</think>`` stripping and two-stage sentence chunking
  (short first clause for low TTFA, natural sentences thereafter).
- **Mouth (Unified GPU Streaming TTS)**: Streams raw mono PCM16LE chunks from
  the *same* managed ``breeze_tts2_server.py`` (pure clone ``cfg=1.0``, ~0.18s
  TTFA) or ``voxcpm2_server.py`` (6-step fast streaming + LRU Prompt Cache)
  used by Studio mode — zero duplicate weights and cooperative per-step cancel
  that never kills the warmed GPU process on barge-in.
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import json
import logging
import os
import random
import tempfile
import threading
import wave
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from time import perf_counter
from typing import AsyncIterator, Iterator, Literal
from urllib.parse import quote
from uuid import uuid4

import httpx
import numpy as np
from fastapi import APIRouter, Body, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import PlainTextResponse

from tts_api.adapters.asr import get_local_transcriber
from tts_api.adapters.doubao_web import DoubaoWebAdapter
from tts_api.batch_audio import _float_to_pcm16_bytes, load_mono_audio
from tts_api.lexicon import apply_lexicon
from tts_api.realtime_sessions import (
    RealtimeSessionRecord,
    RealtimeSessionSaveRequest,
    delete_realtime_session,
    export_realtime_session_text,
    get_realtime_session,
    list_realtime_sessions,
    save_realtime_session,
)
from tts_api.adapters.breeze_tts2 import (
    get_breeze_tts2_service_manager,
    get_breeze_tts2_status,
    release_breeze_tts2_service,
)
from tts_api.adapters.realtime_tts import (
    REALTIME_VOXCPM2_DEFAULT_STEPS,
    RealtimeTtsGenerationError,
    RealtimeTtsUnavailable,
    reset_breeze_session_context,
    stream_breeze_tts2_pcm16,
    stream_voxcpm2_pcm16,
    warmup_realtime_voice_sync,
)
from tts_api.adapters.sensevoice import SenseVoiceTranscriber
from tts_api.adapters.voxcpm2 import (
    VoxCpm2Adapter,
    get_voxcpm2_service_manager,
    get_voxcpm2_status,
    release_voxcpm2_service,
)
from tts_api.adapters.whispera_streaming import (
    WhisperaStreamingGenerationError,
    WhisperaStreamingUnavailable,
    get_whispera_streaming_service_manager,
    release_whispera_streaming_service,
    stream_whispera_tts,
)
from tts_api.config import MODEL_STORE_ROOT, Settings, get_settings
from tts_api.llm import DEFAULT_SYSTEM_PROMPT, normalize_base_url
from tts_api.model_health import check_model_instance
from tts_api.model_instances import get_model_instance
from tts_api.realtime_asr import (
    create_realtime_asr_stream,
    get_sherpa_holder,
    resolve_sherpa_onnx_model_dir,
)
from tts_api.realtime_text_segmenter import (
    StreamingTextSegmenter,
    ThinkingTagStripper,
    sanitize_for_speech,
)
from tts_api.realtime_turn_detector import SmartTurnDetector, resolve_smart_turn_model_path
from tts_api.realtime_vad import RealtimeSession as WhisperaRealtimeSession, VADConfig, VADTurnTiming
from tts_api.runtime_memory import (
    get_realtime_asr_settings,
    get_reserved_realtime_tts_engine,
    is_realtime_runtime_reserved,
    local_gpu_generation_lock,
    prewarm_realtime_asr,
    release_conflicting_runtimes,
    release_realtime_asr,
    release_realtime_runtime_reservation,
    reserve_realtime_runtime,
    resolve_runtime_settings,
)
from tts_api.schemas import SpeechRequest
from tts_api.voice_library import find_stored_voice


router = APIRouter()
LOGGER = logging.getLogger("uvicorn.error")

_prewarm_progress_lock = threading.Lock()
_prewarm_progress: dict[str, object] = {
    "active": False,
    "stage": "idle",
    "percent": 0,
    "label": "待预热",
    "detail": "",
    "engine": "breeze_tts2",
    "started_at": None,
    "steps": [],
    "error": None,
}


def _set_prewarm_progress(
    *,
    active: bool | None = None,
    stage: str | None = None,
    percent: int | None = None,
    label: str | None = None,
    detail: str | None = None,
    engine: str | None = None,
    started_at: float | None = None,
    reset_started: bool = False,
    steps: list[dict[str, str]] | None = None,
    error: str | None = None,
    clear_error: bool = False,
) -> None:
    with _prewarm_progress_lock:
        if active is not None:
            _prewarm_progress["active"] = active
        if stage is not None:
            _prewarm_progress["stage"] = stage
        if percent is not None:
            _prewarm_progress["percent"] = max(0, min(100, int(percent)))
        if label is not None:
            _prewarm_progress["label"] = label
        if detail is not None:
            _prewarm_progress["detail"] = detail
        if engine is not None:
            _prewarm_progress["engine"] = engine
        if reset_started:
            _prewarm_progress["started_at"] = perf_counter()
        elif started_at is not None:
            _prewarm_progress["started_at"] = started_at
        if steps is not None:
            _prewarm_progress["steps"] = [dict(step) for step in steps]
        if clear_error:
            _prewarm_progress["error"] = None
        elif error is not None:
            _prewarm_progress["error"] = error


def _update_prewarm_step(step_id: str, status: str, detail: str | None = None, *, percent: int | None = None) -> None:
    with _prewarm_progress_lock:
        steps = _prewarm_progress.get("steps")
        if isinstance(steps, list):
            for step in steps:
                if isinstance(step, dict) and step.get("id") == step_id:
                    step["status"] = status
                    if detail is not None:
                        step["detail"] = detail
                    break
        if percent is not None:
            cur = int(_prewarm_progress.get("percent") or 0)
            _prewarm_progress["percent"] = max(cur, min(100, int(percent)))


@router.get("/v1/realtime/runtime/prewarm-status")
def get_realtime_prewarm_status() -> dict:
    """Return live multi-stage progress during realtime prewarm for crisp UI feedback."""
    with _prewarm_progress_lock:
        started_at = _prewarm_progress.get("started_at")
        elapsed = round(perf_counter() - started_at, 1) if isinstance(started_at, float) else 0.0
        return {
            "active": bool(_prewarm_progress.get("active")),
            "stage": str(_prewarm_progress.get("stage") or "idle"),
            "percent": int(_prewarm_progress.get("percent") or 0),
            "label": str(_prewarm_progress.get("label") or ""),
            "detail": str(_prewarm_progress.get("detail") or ""),
            "engine": str(_prewarm_progress.get("engine") or "breeze_tts2"),
            "elapsed_seconds": elapsed,
            "steps": [dict(step) for step in (_prewarm_progress.get("steps") or []) if isinstance(step, dict)],
            "error": _prewarm_progress.get("error"),
        }

PCM_SAMPLE_RATE = 16_000
PCM_BYTES_PER_SAMPLE = 2
PCM_CHUNK_FRAMES = 2_048
MAX_PENDING_TURNS = 3
MAX_QUEUED_TTS_SEGMENTS = 6
DEFAULT_SILENCE_MS = 550
DEFAULT_VAD_THRESHOLD = 0.5
SMART_TURN_MODEL_FILENAME = "smart-turn-v3.2-cpu.onnx"
SMART_TURN_DOWNLOAD_URLS = (
    "https://hf-mirror.com/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx",
    "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx",
)
# Legacy seam filter constants kept for backward compatibility & unit tests.
SEAM_LEADING_LOOKAHEAD_SECONDS = 0.14
SEAM_MAX_LEADING_SILENCE_SECONDS = 0.12
SEAM_TAIL_HOLD_SECONDS = 0.28
SEAM_EDGE_SECONDS = 0.025
SEAM_SILENCE_THRESHOLD = 0.0025

# Compatibility whole-WAV executor.
_tts_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="opentts-realtime-tts")
# Shared persistent HTTP clients (created lazily per active event loop).
_llm_async_client: httpx.AsyncClient | None = None
_tts_loopback_client: httpx.AsyncClient | None = None
_smart_turn_cache: dict[str, SmartTurnDetector] = {}


def _get_llm_async_client() -> httpx.AsyncClient:
    global _llm_async_client
    if _llm_async_client is None or _llm_async_client.is_closed:
        _llm_async_client = httpx.AsyncClient(
            timeout=httpx.Timeout(connect=12.0, read=120.0, write=20.0, pool=20.0),
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
        )
    return _llm_async_client


def _get_tts_loopback_client() -> httpx.AsyncClient:
    global _tts_loopback_client
    if _tts_loopback_client is None or _tts_loopback_client.is_closed:
        _tts_loopback_client = httpx.AsyncClient(
            trust_env=False,
            timeout=httpx.Timeout(connect=10.0, read=90.0, write=30.0, pool=15.0),
            limits=httpx.Limits(max_connections=8, max_keepalive_connections=4),
        )
    return _tts_loopback_client


async def shutdown_realtime_clients() -> None:
    """Close shared persistent AsyncClients cleanly during application shutdown."""
    global _llm_async_client, _tts_loopback_client
    clients = (_llm_async_client, _tts_loopback_client)
    _llm_async_client = None
    _tts_loopback_client = None
    for client in clients:
        if client is not None and not client.is_closed:
            with contextlib.suppress(Exception):
                await client.aclose()


def _is_engine_ready(settings: Settings, model_id: str) -> tuple[bool, str | None]:
    try:
        instance = get_model_instance(model_id, settings=settings)
    except Exception as exc:
        return False, str(exc)
    if not instance.enabled:
        return False, f"{model_id} 已在模型设置中被禁用。"
    health = check_model_instance(instance)
    if health.status != "ready":
        return False, health.repair_hint or f"{model_id} 模型目录尚未准备完成。"
    return True, None


def _resolve_preferred_tts_engine(settings: Settings, requested: str | None) -> str:
    choice = (requested or "auto").strip().lower()
    if choice in {"breeze_tts2", "voxcpm2", "whispera"}:
        return choice
    # Auto prefers Breeze TTS 2.0 (0.18s TTFA pure clone, pure CUDA Graph),
    # then falls back to unified VoxCPM2 (6-step fast streaming).
    breeze_ok, _ = _is_engine_ready(settings, "breeze_tts2")
    if breeze_ok:
        return "breeze_tts2"
    vox_ok, _ = _is_engine_ready(settings, "voxcpm2")
    if vox_ok:
        return "voxcpm2"
    return "breeze_tts2"


def _get_smart_turn_detector(settings: Settings) -> SmartTurnDetector | None:
    model_path = resolve_smart_turn_model_path(settings)
    if model_path is None:
        return None
    key = str(model_path.resolve())
    cached = _smart_turn_cache.get(key)
    if cached is not None:
        return cached
    try:
        detector = SmartTurnDetector(model_path)
    except Exception:
        return None
    _smart_turn_cache[key] = detector
    return detector


@router.get("/v1/realtime/sessions", response_model=list[RealtimeSessionRecord])
def get_realtime_sessions_endpoint(
    mode: Literal["local", "cloud"] | None = Query(default=None),
) -> list[RealtimeSessionRecord]:
    return list_realtime_sessions(mode=mode)


@router.post("/v1/realtime/sessions", response_model=RealtimeSessionRecord)
def save_realtime_session_endpoint(payload: RealtimeSessionSaveRequest) -> RealtimeSessionRecord:
    return save_realtime_session(payload)


@router.delete("/v1/realtime/sessions/{session_id}")
def delete_realtime_session_endpoint(session_id: str) -> dict[str, object]:
    deleted = delete_realtime_session(session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="找不到指定的实时对话会话。")
    return {"deleted": True, "id": session_id}


@router.get("/v1/realtime/sessions/{session_id}/export", response_class=PlainTextResponse)
def export_realtime_session_endpoint(
    session_id: str,
    format: Literal["md", "txt"] = Query(default="md"),
) -> PlainTextResponse:
    record = get_realtime_session(session_id)
    if record is None:
        raise HTTPException(status_code=404, detail="找不到指定的实时对话会话。")
    content = export_realtime_session_text(record, fmt=format)
    safe_ascii = "".join(ch if ch.isascii() and (ch.isalnum() or ch in "._- ") else "_" for ch in record.title).strip("._ ")
    ascii_name = f"{safe_ascii or 'realtime-session'}.{format}"
    utf8_name = quote(f"{record.title}.{format}", safe="")
    media_type = "text/markdown; charset=utf-8" if format == "md" else "text/plain; charset=utf-8"
    return PlainTextResponse(
        content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_name}'},
    )


@router.get("/v1/realtime/capabilities")
def get_realtime_capabilities() -> dict:
    """Inspect local realtime engines, Smart Turn v3, and CPU ASR readiness without loading VRAM."""
    settings = resolve_runtime_settings(get_settings())
    breeze_ready, breeze_hint = _is_engine_ready(settings, "breeze_tts2")
    vox_ready, vox_hint = _is_engine_ready(settings, "voxcpm2")
    smart_turn_path = resolve_smart_turn_model_path(settings)
    sherpa_dir = resolve_sherpa_onnx_model_dir(settings)
    sherpa_importable = False
    if sherpa_dir is not None:
        try:
            import sherpa_onnx  # noqa: F401
            sherpa_importable = True
        except Exception:
            sherpa_importable = False
    sensevoice_ready = settings.sensevoice_model_dir.is_dir() and settings.sensevoice_python.is_file()

    vad_available = True
    vad_error: str | None = None
    try:
        _resolve_vad_model_path(settings)
    except Exception as exc:
        vad_available = False
        vad_error = str(exc)

    recommended_engine = "breeze_tts2" if breeze_ready else ("voxcpm2" if vox_ready else "breeze_tts2")
    return {
        "recommended_engine": recommended_engine,
        "engines": {
            "breeze_tts2": {
                "ready": breeze_ready,
                "hint": breeze_hint,
                "label": "Breeze TTS 2.0（纯克隆首选 · 0.18s 首音）",
                "requires_reference_text": True,
                "supports_vocal_events": True,
                "sample_rate": 24_000,
            },
            "voxcpm2": {
                "ready": vox_ready,
                "hint": vox_hint,
                "label": "VoxCPM2（6 步极速流式 · 48kHz）",
                "requires_reference_text": False,
                "supports_vocal_events": False,
                "sample_rate": 48_000,
            },
        },
        "smart_turn": {
            "available": smart_turn_path is not None,
            "model": smart_turn_path.name if smart_turn_path else None,
        },
        "asr": {
            "recommended": "sherpa_onnx" if (sherpa_dir is not None and sherpa_importable) else "sensevoice_cpu",
            "sherpa_available": bool(sherpa_dir is not None and sherpa_importable),
            "sherpa_model": sherpa_dir.name if sherpa_dir else None,
            "sensevoice_available": sensevoice_ready,
        },
        "vad": {
            "available": vad_available,
            "error": vad_error,
        },
    }


@router.post("/v1/realtime/runtime/reserve")
def reserve_realtime_runtime_worker(payload: dict | None = Body(default=None)) -> dict:
    settings = resolve_runtime_settings(get_settings())
    requested_engine = (payload or {}).get("engine") if isinstance(payload, dict) else None
    try:
        if requested_engine is None:
            released_models = reserve_realtime_runtime(settings)
            return {"reserved": True, "released_models": released_models}
        resolved_engine = _resolve_preferred_tts_engine(settings, str(requested_engine))
        target_runtime_id = "voxcpm2_streaming" if resolved_engine == "whispera" else resolved_engine
        released_models = reserve_realtime_runtime(settings, tts_engine=target_runtime_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"reserved": True, "engine": resolved_engine, "released_models": released_models}


@router.post("/v1/realtime/runtime/prewarm")
def prewarm_realtime_runtime_worker(payload: dict | None = Body(default=None)) -> dict:
    """Warm up the selected realtime TTS server (unified Breeze/VoxCPM2 or legacy Whispera) + CPU ASR."""
    if not is_realtime_runtime_reserved():
        raise HTTPException(status_code=409, detail="请先进入实时语音模式并预约显存。")

    settings = resolve_runtime_settings(get_settings())
    requested_engine = (payload or {}).get("engine") if isinstance(payload, dict) else None
    asr_device = str((payload or {}).get("asr_device") or "cpu").strip().lower() if isinstance(payload, dict) else "cpu"

    # Legacy no-body call with default whispera reservation keeps exact backward compatibility.
    reserved_engine = get_reserved_realtime_tts_engine()
    if requested_engine is None and reserved_engine == "voxcpm2_streaming":
        manager = get_whispera_streaming_service_manager(settings)
        try:
            with local_gpu_generation_lock:
                release_conflicting_runtimes("voxcpm2_streaming", settings)
                warmup = manager.prewarm_model()
                asr = prewarm_realtime_asr(settings)
        except Exception as exc:
            with contextlib.suppress(Exception):
                manager.shutdown(force=True)
            with contextlib.suppress(Exception):
                release_realtime_asr()
            raise HTTPException(status_code=409, detail=f"实时语音模型预热失败：{exc}") from exc
        return {
            "ready": True,
            "worker": manager.status(),
            "compile_enabled": warmup.get("compile_enabled"),
            "compile_warmed": warmup.get("compile_warmed"),
            "compile_seconds": warmup.get("compile_seconds"),
            "asr": asr,
        }

    resolved_engine = _resolve_preferred_tts_engine(
        settings,
        str(requested_engine) if requested_engine is not None else reserved_engine,
    )
    if resolved_engine == "whispera":
        manager = get_whispera_streaming_service_manager(settings)
        try:
            with local_gpu_generation_lock:
                release_conflicting_runtimes("voxcpm2_streaming", settings)
                warmup = manager.prewarm_model()
                asr = prewarm_realtime_asr(settings, prefer_cpu=(asr_device != "gpu"))
        except Exception as exc:
            with contextlib.suppress(Exception):
                manager.shutdown(force=True)
            with contextlib.suppress(Exception):
                release_realtime_asr()
            raise HTTPException(status_code=409, detail=f"实时语音模型预热失败：{exc}") from exc
        return {
            "ready": True,
            "engine": "whispera",
            "worker": manager.status(),
            "compile_enabled": warmup.get("compile_enabled"),
            "compile_warmed": warmup.get("compile_warmed"),
            "compile_seconds": warmup.get("compile_seconds"),
            "asr": asr,
            "smart_turn": {"available": _get_smart_turn_detector(settings) is not None},
        }

    ready_ok, hint = _is_engine_ready(settings, resolved_engine)
    if not ready_ok:
        raise HTTPException(status_code=409, detail=hint or f"{resolved_engine} 尚未准备完成。")

    def _prewarm_asr_cpu_safe() -> dict:
        sherpa = get_sherpa_holder(settings)
        if sherpa is not None:
            return {
                "ready": True,
                "backend": "sherpa_onnx",
                "device": "cpu",
                "cpu_fallback": False,
                "streaming_partial": True,
                "worker": {"loaded": True, "managed": True, "state": "loaded", "device": "cpu"},
            }
        return prewarm_realtime_asr(settings, prefer_cpu=(asr_device != "gpu"))

    raw_voice_id = (payload or {}).get("voice_id") if isinstance(payload, dict) else None
    voice_id = str(raw_voice_id).strip() if raw_voice_id else None
    vox_steps_raw = (payload or {}).get("voxcpm_steps") if isinstance(payload, dict) else None
    vox_steps = max(4, min(15, int(vox_steps_raw))) if isinstance(vox_steps_raw, (int, float)) else REALTIME_VOXCPM2_DEFAULT_STEPS
    voice_warmup: dict[str, object] | None = None

    engine_short = "Breeze TTS 2.0" if resolved_engine == "breeze_tts2" else "VoxCPM2 6步"
    prewarm_started = perf_counter()
    _set_prewarm_progress(
        active=True,
        stage="releasing",
        percent=10,
        label="正在准备实时运行环境…",
        detail="清理冲突显存并初始化并行加载队列",
        engine=resolved_engine,
        reset_started=True,
        clear_error=True,
        steps=[
            {"id": "release", "label": "显存整理", "status": "running", "detail": "释放冲突模型"},
            {"id": "tts", "label": f"GPU 发声 · {engine_short}", "status": "pending", "detail": "等待启动"},
            {"id": "asr", "label": "CPU 识别 · 零显存 ASR", "status": "pending", "detail": "等待启动"},
            {"id": "voice", "label": "音色热缓存", "status": "pending", "detail": "就绪后预热"},
        ],
    )

    try:
        with local_gpu_generation_lock:
            released = release_conflicting_runtimes(resolved_engine, settings, preserve_realtime_pair=True)
            _update_prewarm_step(
                "release",
                "done",
                f"已释放 {'、'.join(released)}" if released else "显存通道已就绪",
                percent=18,
            )
            _set_prewarm_progress(
                stage="loading_models",
                percent=22,
                label="并行加载语音引擎与 CPU 识别…",
                detail=f"GPU 加载 {engine_short} 的同时，CPU 同步加载零显存语音识别（耗时减半）",
            )
            _update_prewarm_step("tts", "running", "加载权重与 CUDA Graph…")
            _update_prewarm_step("asr", "running", "CPU 并行加载中…")

            def _load_tts_worker() -> dict:
                if resolved_engine == "breeze_tts2":
                    breeze_mgr = get_breeze_tts2_service_manager(settings)
                    breeze_mgr.ensure_started()
                    st = get_breeze_tts2_status(settings, probe_timeout_seconds=1.0)
                else:
                    vox_mgr = get_voxcpm2_service_manager(settings)
                    vox_mgr.ensure_started()
                    st = get_voxcpm2_status(settings, probe_timeout_seconds=1.0)
                _update_prewarm_step("tts", "done", "CUDA 就绪", percent=66)
                return st

            def _load_asr_and_turn() -> tuple[dict, SmartTurnDetector | None]:
                asr_res = _prewarm_asr_cpu_safe()
                st_det = _get_smart_turn_detector(settings)
                asr_tag = "sherpa-onnx 流式" if asr_res.get("backend") == "sherpa_onnx" else "SenseVoice CPU"
                turn_tag = " + Smart Turn" if st_det is not None else ""
                _update_prewarm_step("asr", "done", f"{asr_tag}{turn_tag} 就绪", percent=62)
                return asr_res, st_det

            # GPU TTS and CPU-pinned ASR share zero GPU resources: load them in parallel!
            with ThreadPoolExecutor(max_workers=2, thread_name_prefix="opentts-rt-prewarm") as pool:
                tts_future = pool.submit(_load_tts_worker)
                asr_future = pool.submit(_load_asr_and_turn)
                worker_status = tts_future.result()
                asr_result, smart_turn = asr_future.result()

            _set_prewarm_progress(
                stage="warming_voice",
                percent=86,
                label="正在预热首句流式与音色缓存…",
                detail="提前编码参考音频与声码器，确保第一句即可秒出声",
            )
            _update_prewarm_step("voice", "running", "编码参考音色…")
            try:
                ref_audio, ref_text = (
                    _resolve_realtime_voice(settings, voice_id, tts_engine=resolved_engine)
                    if voice_id is not None
                    else (None, None)
                )
                voice_warmup = warmup_realtime_voice_sync(
                    settings,
                    engine=resolved_engine,
                    reference_audio=ref_audio,
                    reference_text=ref_text,
                    inference_steps=vox_steps,
                )
                _update_prewarm_step(
                    "voice",
                    "done",
                    "缓存命中" if voice_warmup.get("cached") else "首句热路径就绪",
                    percent=96,
                )
            except Exception:
                voice_warmup = {"warmed": False, "reason": "voice_unavailable"}
                _update_prewarm_step("voice", "done", "首句自动预热", percent=96)
    except Exception as exc:
        _set_prewarm_progress(
            active=False,
            stage="error",
            label="实时引擎预热失败",
            detail=str(exc),
            error=str(exc),
        )
        with contextlib.suppress(Exception):
            release_realtime_asr()
        with contextlib.suppress(Exception):
            if resolved_engine == "breeze_tts2":
                release_breeze_tts2_service(settings, force=True)
            elif resolved_engine == "voxcpm2":
                release_voxcpm2_service(settings, force=True)
        with contextlib.suppress(Exception):
            release_realtime_runtime_reservation()
        raise HTTPException(status_code=409, detail=f"实时语音模型预热失败：{exc}") from exc

    total_prewarm_s = round(perf_counter() - prewarm_started, 2)
    _set_prewarm_progress(
        active=False,
        stage="ready",
        percent=100,
        label="实时语音已就绪",
        detail=f"{engine_short} + CPU 识别并行预热完成（{total_prewarm_s}s）",
    )
    LOGGER.info(
        "[realtime] prewarm ready engine=%s elapsed=%.2fs asr=%s smart_turn=%s voice_warmed=%s",
        resolved_engine,
        total_prewarm_s,
        (asr_result.get("backend") or "sensevoice_cpu") if isinstance(asr_result, dict) else "unknown",
        bool(smart_turn is not None),
        bool(voice_warmup and voice_warmup.get("warmed")),
    )

    return {
        "ready": True,
        "engine": resolved_engine,
        "elapsed_seconds": total_prewarm_s,
        "worker": worker_status,
        "voice_warmup": voice_warmup,
        "asr": asr_result,
        "smart_turn": {
            "available": smart_turn is not None,
            "model": smart_turn.model_path.name if smart_turn is not None else None,
        },
    }


@router.post("/v1/realtime/runtime/warmup-voice")
def warmup_realtime_voice_endpoint(payload: dict | None = Body(default=None)) -> dict:
    """Warm up the reference audio cache and first-call streaming kernels for the chosen voice."""
    settings = resolve_runtime_settings(get_settings())
    requested_engine = (payload or {}).get("engine") if isinstance(payload, dict) else None
    resolved_engine = _resolve_preferred_tts_engine(
        settings,
        str(requested_engine) if requested_engine else get_reserved_realtime_tts_engine(),
    )
    if resolved_engine not in {"breeze_tts2", "voxcpm2"}:
        return {"warmed": False, "engine": resolved_engine, "reason": "unsupported_engine"}
    raw_voice_id = (payload or {}).get("voice_id") if isinstance(payload, dict) else None
    voice_id = str(raw_voice_id).strip() if raw_voice_id else None
    vox_steps_raw = (payload or {}).get("voxcpm_steps") if isinstance(payload, dict) else None
    vox_steps = max(4, min(15, int(vox_steps_raw))) if isinstance(vox_steps_raw, (int, float)) else REALTIME_VOXCPM2_DEFAULT_STEPS

    ref_audio: str | None = None
    ref_text: str | None = None
    if voice_id:
        try:
            ref_audio, ref_text = _resolve_realtime_voice(settings, voice_id, tts_engine=resolved_engine)
        except Exception as exc:
            return {"warmed": False, "engine": resolved_engine, "reason": str(exc)}

    if not local_gpu_generation_lock.acquire(blocking=True, timeout=1.5):
        return {"warmed": False, "engine": resolved_engine, "reason": "gpu_busy"}
    try:
        result = warmup_realtime_voice_sync(
            settings,
            engine=resolved_engine,
            reference_audio=ref_audio,
            reference_text=ref_text,
            inference_steps=vox_steps,
        )
        return {"engine": resolved_engine, "voice_id": voice_id, **result}
    finally:
        local_gpu_generation_lock.release()


def _resolve_smart_turn_install_dir(settings: Settings) -> Path:
    if os.environ.get("OPEN_TTS_MODEL_STORE_ROOT", "").strip():
        return MODEL_STORE_ROOT / "realtime"
    return settings.storage_root / "models" / "realtime"


@router.post("/v1/realtime/smart-turn/download")
def download_smart_turn_model() -> dict:
    """Download the 8 MB int8 CPU Pipecat Smart Turn v3.2 ONNX model (BSD-2-Clause)."""
    settings = resolve_runtime_settings(get_settings())
    existing = resolve_smart_turn_model_path(settings)
    if existing is not None:
        detector = _get_smart_turn_detector(settings)
        return {
            "available": detector is not None,
            "downloaded": False,
            "model": existing.name,
            "size_bytes": existing.stat().st_size,
        }

    target_dir = _resolve_smart_turn_install_dir(settings)
    target_dir.mkdir(parents=True, exist_ok=True)
    dest = target_dir / SMART_TURN_MODEL_FILENAME
    tmp = dest.with_suffix(".onnx.part")
    last_error: str | None = None

    for url in SMART_TURN_DOWNLOAD_URLS:
        try:
            total = 0
            with httpx.Client(
                follow_redirects=True,
                timeout=httpx.Timeout(connect=15.0, read=60.0, write=15.0, pool=15.0),
            ) as client:
                with client.stream("GET", url) as response:
                    response.raise_for_status()
                    with tmp.open("wb") as handle:
                        for chunk in response.iter_bytes(65_536):
                            handle.write(chunk)
                            total += len(chunk)
            if total < 1_000_000:
                raise RuntimeError(f"下载文件不完整（仅 {total} 字节）。")
            tmp.replace(dest)
            detector = SmartTurnDetector(dest)
            _smart_turn_cache[str(dest.resolve())] = detector
            return {
                "available": True,
                "downloaded": True,
                "model": dest.name,
                "size_bytes": total,
            }
        except Exception as exc:
            last_error = str(exc)
            with contextlib.suppress(OSError):
                tmp.unlink(missing_ok=True)

    raise HTTPException(
        status_code=502,
        detail=f"无法下载 Smart Turn v3 模型（约 8 MB）：{last_error or '网络不可达'}",
    )


@router.post("/v1/realtime/llm/test")
async def test_realtime_llm(payload: dict = Body(...)) -> dict:
    """Quick connectivity & first-token latency (TTFT) probe for the configured LLM."""
    try:
        base_url = _normalise_llm_endpoint(payload.get("llm_base_url"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    model = str(payload.get("llm_model") or "").strip()
    api_key = str(payload.get("llm_api_key") or "")
    if not base_url or not model:
        raise HTTPException(status_code=400, detail="请先填写 LLM 地址和模型名。")

    endpoint = f"{base_url}/chat/completions"
    headers = {"Accept": "text/event-stream"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    body = {
        "model": model,
        "messages": [{"role": "user", "content": "hi"}],
        "stream": True,
        "max_tokens": 8,
        "temperature": 0.1,
    }
    started = perf_counter()
    ttft_ms: float | None = None
    client = _get_llm_async_client()
    try:
        async with client.stream(
            "POST",
            endpoint,
            json=body,
            headers=headers,
            timeout=httpx.Timeout(connect=10.0, read=25.0, write=10.0, pool=10.0),
        ) as response:
            if response.status_code >= 400:
                detail = (await response.aread()).decode("utf-8", errors="replace").strip()[:300]
                raise HTTPException(
                    status_code=502,
                    detail=f"LLM 返回 HTTP {response.status_code}{': ' + detail if detail else ''}",
                )
            async for line in response.aiter_lines():
                if not line:
                    continue
                value = line[5:].strip() if line.startswith("data:") else line.strip()
                if value == "[DONE]":
                    break
                try:
                    item = json.loads(value)
                except json.JSONDecodeError:
                    continue
                choices = item.get("choices") if isinstance(item, dict) else None
                if isinstance(choices, list) and choices:
                    delta = choices[0].get("delta") if isinstance(choices[0], dict) else None
                    if isinstance(delta, dict) and (delta.get("content") or delta.get("reasoning_content")):
                        ttft_ms = round((perf_counter() - started) * 1000.0, 1)
                        break
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"LLM 连接失败：{exc}") from exc

    elapsed_ms = round((perf_counter() - started) * 1000.0, 1)
    return {
        "ok": True,
        "model": model,
        "ttft_ms": ttft_ms if ttft_ms is not None else elapsed_ms,
        "elapsed_ms": elapsed_ms,
    }


@router.post("/v1/realtime/runtime/release")
def release_realtime_runtime_worker(payload: dict | None = Body(default=None)) -> dict:
    settings = resolve_runtime_settings(get_settings())
    keep_tts_warm = bool((payload or {}).get("keep_tts_warm", True)) if isinstance(payload, dict) else False
    reserved_engine = get_reserved_realtime_tts_engine()
    released_worker = release_whispera_streaming_service(settings)
    if not keep_tts_warm:
        if reserved_engine == "breeze_tts2":
            released_worker = release_breeze_tts2_service(settings) or released_worker
        elif reserved_engine == "voxcpm2":
            released_worker = release_voxcpm2_service(settings) or released_worker
    released_asr = release_realtime_asr()
    release_realtime_runtime_reservation()
    _set_prewarm_progress(active=False, stage="idle", percent=0, label="待预热", detail="", steps=[], clear_error=True)
    return {"reserved": False, "released_worker": released_worker, "released_asr": released_asr}


@dataclass
class RealtimeOptions:
    llm_base_url: str = ""
    llm_model: str = ""
    llm_api_key: str = ""
    system_prompt: str = DEFAULT_SYSTEM_PROMPT
    temperature: float = 0.7
    max_tokens: int = 512
    voice_id: str | None = None
    tts_enabled: bool = True
    tts_engine: str = "whispera"
    tts_backend: str = "auto"
    voxcpm_steps: int = REALTIME_VOXCPM2_DEFAULT_STEPS
    asr_language: str = "auto"
    asr_backend: str = "auto"
    smart_turn_enabled: bool = True
    silence_ms: int = DEFAULT_SILENCE_MS
    vad_threshold: float = DEFAULT_VAD_THRESHOLD
    prosody_continuation: bool = True


@dataclass
class ActiveTurnState:
    turn_id: str
    cancel_event: asyncio.Event
    total_audio_ms_sent: float = 0.0
    spoken_segments: list[str] = field(default_factory=list)
    interrupt_played_ms: float | None = None


@dataclass
class RealtimeConversation:
    options: RealtimeOptions = field(default_factory=RealtimeOptions)
    history: list[dict[str, str]] = field(default_factory=list)
    vad: WhisperaRealtimeSession | None = None
    pending_turns: deque[tuple[str, str | bytes, VADTurnTiming | None]] = field(default_factory=deque)

    def build_messages(self, user_text: str, system_prompt: str | None = None) -> list[dict[str, str]]:
        system = (system_prompt if system_prompt is not None else self.options.system_prompt).strip()
        system = system or DEFAULT_SYSTEM_PROMPT
        cleaned = user_text.strip()
        recent = list(self.history[-16:])
        if recent and recent[-1].get("role") == "user" and recent[-1].get("content") == cleaned:
            return [{"role": "system", "content": system}, *recent]
        return [{"role": "system", "content": system}, *recent, {"role": "user", "content": cleaned}]

    def add_turn(self, role: str, content: str) -> None:
        value = content.strip()
        if value:
            self.history.append({"role": role, "content": value})
            self.history = self.history[-16:]


def _resolve_vad_model_path(settings: Settings) -> Path:
    """Find the Silero asset copied from Whispera without downloading a model."""
    configured = os.environ.get("OPEN_TTS_REALTIME_VAD_MODEL", "").strip()
    candidates = [
        Path(configured).expanduser() if configured else None,
        MODEL_STORE_ROOT / "realtime" / "silero_vad.onnx",
        settings.workspace_root / "models" / "realtime" / "silero_vad.onnx",
        settings.workspace_root / ".research" / "Whispera" / "model" / "vad" / "silero_vad.onnx",
    ]
    for candidate in candidates:
        if candidate is not None and candidate.is_file():
            return candidate
    raise RuntimeError(
        "未找到 Silero VAD 模型。请把 Whispera 的 model/vad/silero_vad.onnx 放到 models/realtime/，"
        "或设置 OPEN_TTS_REALTIME_VAD_MODEL。"
    )


def _create_vad_session(
    *,
    silence_ms: int = DEFAULT_SILENCE_MS,
    smart_turn_enabled: bool = True,
    vad_threshold: float = DEFAULT_VAD_THRESHOLD,
) -> WhisperaRealtimeSession:
    settings = get_settings()
    turn_detector = _get_smart_turn_detector(settings) if smart_turn_enabled else None
    return WhisperaRealtimeSession(
        str(_resolve_vad_model_path(settings)),
        VADConfig(
            threshold=max(0.2, min(0.85, float(vad_threshold))),
            min_silence_ms=max(250, min(2000, int(silence_ms))),
        ),
        turn_detector=turn_detector,
    )


def _pcm16_to_float32(payload: bytes) -> np.ndarray:
    usable = len(payload) - (len(payload) % PCM_BYTES_PER_SAMPLE)
    if usable <= 0:
        return np.array([], dtype=np.float32)
    return np.frombuffer(payload[:usable], dtype="<i2").astype(np.float32) / 32768.0


def _float32_to_pcm16(payload: np.ndarray) -> bytes:
    samples = np.asarray(payload, dtype=np.float32).reshape(-1)
    return (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


class StreamingPcmSeamFilter:
    """Legacy seam filter retained for backward compatibility and unit tests."""

    def __init__(self, sample_rate: int):
        self.sample_rate = sample_rate
        self._leading_pending = np.array([], dtype=np.float32)
        self._tail = np.array([], dtype=np.float32)
        self._started = False
        self._leading_lookahead_frames = max(1, round(sample_rate * SEAM_LEADING_LOOKAHEAD_SECONDS))
        self._max_leading_silence_frames = max(0, round(sample_rate * SEAM_MAX_LEADING_SILENCE_SECONDS))
        self._tail_hold_frames = max(1, round(sample_rate * SEAM_TAIL_HOLD_SECONDS))
        self._edge_frames = max(1, round(sample_rate * SEAM_EDGE_SECONDS))

    @staticmethod
    def _as_mono_float32(samples: np.ndarray) -> np.ndarray:
        return np.ascontiguousarray(np.asarray(samples, dtype=np.float32).reshape(-1))

    def _trim_leading_padding(self, samples: np.ndarray) -> np.ndarray:
        if not samples.size:
            return samples
        search_end = min(samples.size, self._max_leading_silence_frames)
        active = np.flatnonzero(np.abs(samples[:search_end]) >= SEAM_SILENCE_THRESHOLD)
        if active.size:
            cut = max(0, int(active[0]) - self._edge_frames)
        else:
            cut = max(0, search_end - self._edge_frames)
        return samples[cut:]

    def _hold_tail(self, samples: np.ndarray) -> list[np.ndarray]:
        combined = samples if not self._tail.size else np.concatenate((self._tail, samples))
        if combined.size <= self._tail_hold_frames:
            self._tail = combined
            return []
        output = combined[:-self._tail_hold_frames]
        self._tail = combined[-self._tail_hold_frames:]
        return [output]

    def push(self, samples: np.ndarray) -> list[np.ndarray]:
        values = self._as_mono_float32(samples)
        if not values.size:
            return []
        if not self._started:
            self._leading_pending = np.concatenate((self._leading_pending, values))
            if self._leading_pending.size < self._leading_lookahead_frames:
                return []
            values = self._trim_leading_padding(self._leading_pending)
            self._leading_pending = np.array([], dtype=np.float32)
            self._started = True
            return self._hold_tail(values)
        return self._hold_tail(values)

    def finish(self) -> list[np.ndarray]:
        if not self._started and self._leading_pending.size:
            self._tail = self._trim_leading_padding(self._leading_pending)
            self._leading_pending = np.array([], dtype=np.float32)
            self._started = True
        if not self._tail.size:
            return []
        active = np.flatnonzero(np.abs(self._tail) >= SEAM_SILENCE_THRESHOLD)
        if active.size:
            end = min(self._tail.size, int(active[-1]) + self._edge_frames + 1)
        else:
            end = min(self._tail.size, self._edge_frames)
        output = self._tail[:end]
        self._tail = np.array([], dtype=np.float32)
        return [output] if output.size else []


class LowLatencyCrossfadeFilter:
    """Zero-tail-hold onset trimmer + short Hann fade-in/out for click-free streaming."""

    def __init__(self, sample_rate: int, *, max_leading_trim_ms: float = 55.0, fade_ms: float = 8.0):
        self.sample_rate = sample_rate
        self._max_trim_frames = max(0, round(sample_rate * max_leading_trim_ms / 1000.0))
        self._fade_frames = max(1, round(sample_rate * fade_ms / 1000.0))
        self._trimmed_leading = False
        self._trimmed_so_far = 0

    def process_pcm16(self, pcm16: bytes) -> bytes:
        if not pcm16:
            return b""
        samples = _pcm16_to_float32(pcm16)
        if not samples.size:
            return b""
        if not self._trimmed_leading:
            active = np.flatnonzero(np.abs(samples) >= SEAM_SILENCE_THRESHOLD)
            if active.size:
                keep_margin = min(int(active[0]), max(1, self._fade_frames // 2))
                cut = min(int(active[0]) - keep_margin, max(0, self._max_trim_frames - self._trimmed_so_far))
                samples = samples[max(0, cut) :]
                self._trimmed_leading = True
                # Gentle onset ramp avoids DC step click at sentence start.
                ramp_len = min(self._fade_frames, samples.size)
                if ramp_len > 1:
                    ramp = np.linspace(0.0, 1.0, num=ramp_len, dtype=np.float32)
                    samples = samples.copy()
                    samples[:ramp_len] *= ramp
            else:
                remaining_budget = self._max_trim_frames - self._trimmed_so_far
                if remaining_budget >= samples.size:
                    self._trimmed_so_far += samples.size
                    return b""
                samples = samples[max(0, remaining_budget) :]
                self._trimmed_leading = True
        return _float32_to_pcm16(samples)


def _next_or_done(iterator: Iterator[str]) -> tuple[bool, str]:
    try:
        return False, next(iterator)
    except StopIteration:
        return True, ""


def _normalise_llm_endpoint(raw_value: object) -> str:
    return normalize_base_url(raw_value)


def _stream_openai_compatible(options: RealtimeOptions, messages: list[dict[str, str]]) -> Iterator[str]:
    if not options.llm_base_url or not options.llm_model:
        raise RuntimeError("请先填写 OpenAI 兼容 LLM 地址和模型名。")
    endpoint = f"{options.llm_base_url}/chat/completions"
    headers = {"Accept": "text/event-stream"}
    if options.llm_api_key:
        headers["Authorization"] = f"Bearer {options.llm_api_key}"
    payload = {
        "model": options.llm_model,
        "messages": messages,
        "stream": True,
        "temperature": max(0.0, min(2.0, float(options.temperature))),
        "max_tokens": max(32, min(4096, int(options.max_tokens))),
    }
    timeout = httpx.Timeout(connect=12.0, read=120.0, write=20.0, pool=20.0)
    with httpx.Client(timeout=timeout) as client:
        with client.stream("POST", endpoint, json=payload, headers=headers) as response:
            response.raise_for_status()
            for line in response.iter_lines():
                if not line:
                    continue
                value = line[5:].strip() if line.startswith("data:") else line.strip()
                if value == "[DONE]":
                    return
                try:
                    item = json.loads(value)
                except json.JSONDecodeError:
                    continue
                choices = item.get("choices") if isinstance(item, dict) else None
                if not isinstance(choices, list) or not choices:
                    continue
                delta = choices[0].get("delta") if isinstance(choices[0], dict) else None
                text = delta.get("content") if isinstance(delta, dict) else None
                if isinstance(text, str) and text:
                    yield text


_DEFAULT_SYNC_LLM_STREAM = _stream_openai_compatible


async def _astream_openai_compatible(
    options: RealtimeOptions,
    messages: list[dict[str, str]],
    cancel_event: asyncio.Event,
) -> AsyncIterator[str]:
    """True async SSE streaming over a persistent HTTP pool (falls back if sync hook monkeypatched)."""
    if _stream_openai_compatible is not _DEFAULT_SYNC_LLM_STREAM:
        sync_iter = _stream_openai_compatible(options, messages)
        while not cancel_event.is_set():
            done, delta = await asyncio.to_thread(_next_or_done, sync_iter)
            if cancel_event.is_set() or done:
                return
            if delta:
                yield delta
        return

    if not options.llm_base_url or not options.llm_model:
        raise RuntimeError("请先填写 OpenAI 兼容 LLM 地址和模型名。")
    endpoint = f"{options.llm_base_url}/chat/completions"
    headers = {"Accept": "text/event-stream"}
    if options.llm_api_key:
        headers["Authorization"] = f"Bearer {options.llm_api_key}"
    payload = {
        "model": options.llm_model,
        "messages": messages,
        "stream": True,
        "temperature": max(0.0, min(2.0, float(options.temperature))),
        "max_tokens": max(32, min(4096, int(options.max_tokens))),
    }
    client = _get_llm_async_client()
    async with client.stream("POST", endpoint, json=payload, headers=headers) as response:
        if response.status_code >= 400:
            body = (await response.aread()).decode("utf-8", errors="replace").strip()[:400]
            raise RuntimeError(f"LLM 返回 HTTP {response.status_code}{': ' + body if body else ''}")
        async for line in response.aiter_lines():
            if cancel_event.is_set():
                return
            if not line:
                continue
            value = line[5:].strip() if line.startswith("data:") else line.strip()
            if value == "[DONE]":
                return
            try:
                item = json.loads(value)
            except json.JSONDecodeError:
                continue
            choices = item.get("choices") if isinstance(item, dict) else None
            if not isinstance(choices, list) or not choices:
                continue
            delta = choices[0].get("delta") if isinstance(choices[0], dict) else None
            # Deliberately ignore reasoning_content / reasoning deltas so thinking
            # models never speak internal chain-of-thought.
            text = delta.get("content") if isinstance(delta, dict) else None
            if isinstance(text, str) and text:
                yield text


def _save_pcm16_wav(payload: bytes) -> Path:
    temporary = tempfile.NamedTemporaryFile(prefix="opentts-realtime-", suffix=".wav", delete=False)
    path = Path(temporary.name)
    temporary.close()
    try:
        with wave.open(str(path), "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(PCM_BYTES_PER_SAMPLE)
            output.setframerate(PCM_SAMPLE_RATE)
            output.writeframes(payload)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return path


def _run_asr(payload: bytes, *, language: str = "auto") -> str:
    """Transcribe a completed microphone utterance without evicting realtime TTS."""
    settings = get_realtime_asr_settings(resolve_runtime_settings(get_settings()))
    # Always pin SenseVoice unless a test explicitly monkeypatches get_local_transcriber.
    pinned_settings = settings.model_copy(update={"asr_backend": "sensevoice"})
    transcriber = get_local_transcriber(pinned_settings)
    is_cpu_sensevoice = isinstance(transcriber, SenseVoiceTranscriber) and pinned_settings.sensevoice_device == "cpu"

    if is_cpu_sensevoice:
        # Pure CPU memory-direct ASR: zero GPU VRAM, zero temp WAV, zero ffmpeg,
        # and does not contend with local_gpu_generation_lock!
        return transcriber.transcribe_pcm16(payload, language=language)

    if hasattr(transcriber, "transcribe_pcm16") and isinstance(transcriber, SenseVoiceTranscriber):
        with local_gpu_generation_lock:
            release_conflicting_runtimes(
                transcriber.runtime_model_id,
                pinned_settings,
                preserve_realtime_pair=True,
            )
            return transcriber.transcribe_pcm16(payload, language=language)

    # Legacy fallback path (also exercised by monkeypatched FakeTranscriber unit tests).
    audio_path = _save_pcm16_wav(payload)
    try:
        with local_gpu_generation_lock:
            release_conflicting_runtimes(
                transcriber.runtime_model_id,
                pinned_settings,
                preserve_realtime_pair=True,
            )
            return transcriber.transcribe_path(audio_path, language="zh" if language == "auto" else language)
    finally:
        audio_path.unlink(missing_ok=True)


def _resolve_realtime_voice(
    settings: Settings,
    voice_id: str | None,
    *,
    tts_engine: str = "breeze_tts2",
) -> tuple[str | None, str | None]:
    if not voice_id:
        return None, None
    voice = find_stored_voice(voice_id, settings)
    if voice is None:
        raise RuntimeError("选择的音色已不存在，请重新选择。")
    if voice.model_binding is not None:
        raise RuntimeError("模型专属音色暂不支持实时本地语音对话。")
    if not voice.reference_audio:
        raise RuntimeError("所选角色缺少参考音频，请在音色库中检查。")
    if tts_engine in {"breeze_tts2", "whispera"} and not voice.reference_text:
        if tts_engine == "breeze_tts2":
            raise RuntimeError("Breeze TTS 2.0 纯克隆需要参考音频和参考原文；请先在音色库识别原文，或切换 VoxCPM2。")
        raise RuntimeError("实时克隆需要音色库中的参考音频和已校对的参考文本。")
    return voice.reference_audio, voice.reference_text or None


def _run_tts(text: str, options: RealtimeOptions):
    settings = resolve_runtime_settings(get_settings())
    instance = get_model_instance("voxcpm2", settings=settings)
    if not instance.enabled:
        raise RuntimeError("VoxCPM2 已被禁用，请先在模型设置中启用它。")
    health = check_model_instance(instance)
    if health.status != "ready":
        raise RuntimeError(health.repair_hint or "VoxCPM2 模型目录尚未准备完成。")
    reference_audio, reference_text = _resolve_realtime_voice(settings, options.voice_id, tts_engine="voxcpm2")
    request = SpeechRequest(
        model="voxcpm2",
        input=text,
        reference_audio=reference_audio,
        reference_text=reference_text,
        cfg=2.0,
        inference_steps=options.voxcpm_steps,
        normalize=True,
        denoise=False,
    )
    with local_gpu_generation_lock:
        release_conflicting_runtimes("voxcpm2", settings, preserve_realtime_pair=True)
        return VoxCpm2Adapter(settings=settings).synthesize(request)


def _read_pcm16_wav(path: str) -> tuple[int, list[bytes]]:
    with wave.open(path, "rb") as source:
        if source.getnchannels() != 1 or source.getsampwidth() != PCM_BYTES_PER_SAMPLE or source.getcomptype() != "NONE":
            raise RuntimeError("实时播放目前需要单声道 PCM16 WAV。")
        sample_rate = source.getframerate()
        chunks: list[bytes] = []
        while frames := source.readframes(PCM_CHUNK_FRAMES):
            chunks.append(frames)
        return sample_rate, chunks


def _truncate_interrupted_text(
    full_text: str,
    played_ms: float | None,
    total_audio_ms: float,
    *,
    tts_finished: bool = False,
) -> str:
    """Truncate assistant reply to roughly what the user actually heard before barge-in."""
    cleaned = full_text.strip()
    if not cleaned:
        return ""
    if played_ms is None or played_ms <= 0 or total_audio_ms <= 0:
        return ""
    # The user cannot have heard more audio than the server actually transmitted.
    heard_ms = min(float(played_ms), float(total_audio_ms))
    audible_chars = sum(1 for ch in cleaned if not ch.isspace())
    # If interrupted mid-synthesis, total_audio_ms only covers the prefix sent so far;
    # bound the denominator with an estimated full-utterance duration (~185 ms/char)
    # so cutting off after one 85ms chunk never falsely commits the entire reply.
    denom_ms = float(total_audio_ms) if tts_finished else max(float(total_audio_ms), audible_chars * 185.0)
    if denom_ms <= 0:
        return ""
    ratio = min(1.0, max(0.0, heard_ms / denom_ms))
    if ratio < 0.08:
        return ""
    if ratio >= 0.96:
        return cleaned
    char_count = max(2, int(round(len(cleaned) * ratio)))
    return f"{cleaned[:char_count].rstrip()}……（被打断）"


def _normalize_echo_text(text: str) -> str:
    cleaned = sanitize_for_speech(text, preserve_vocal_events=False)
    return "".join(ch.lower() for ch in cleaned if ch.isalnum() or ("\u4e00" <= ch <= "\u9fff"))


def _is_probable_self_echo(
    asr_text: str,
    last_spoken_text: str,
    elapsed_since_spoken: float,
    *,
    window_seconds: float = 5.0,
) -> bool:
    """Detect when ASR accidentally transcribed the assistant's own recent speaker output."""
    if elapsed_since_spoken < 0 or elapsed_since_spoken > window_seconds:
        return False
    norm_asr = _normalize_echo_text(asr_text)
    norm_spoken = _normalize_echo_text(last_spoken_text)
    if len(norm_asr) < 3 or len(norm_spoken) < 3:
        return False
    if norm_asr in norm_spoken:
        return True
    # Check character-bigram overlap so slight ASR mishearings of speaker echo are also caught.
    if len(norm_asr) >= 5:
        asr_bigrams = {norm_asr[i : i + 2] for i in range(len(norm_asr) - 1)}
        spoken_bigrams = {norm_spoken[i : i + 2] for i in range(len(norm_spoken) - 1)}
        if asr_bigrams and (len(asr_bigrams & spoken_bigrams) / len(asr_bigrams)) >= 0.65:
            return True
    return False


def _is_websocket_authorized(websocket: WebSocket) -> bool:
    required_key = get_settings().api_access_key
    if not required_key:
        return True
    bearer_token = websocket.headers.get("authorization", "").removeprefix("Bearer ")
    provided_key = (
        websocket.headers.get("x-opentts-key")
        or websocket.headers.get("x-open-tts-key")
        or bearer_token
        or websocket.query_params.get("api_key")
        or websocket.query_params.get("token")
        or ""
    )
    return provided_key == required_key


@router.websocket("/v1/realtime")
async def realtime_websocket(websocket: WebSocket) -> None:
    if not _is_websocket_authorized(websocket):
        await websocket.close(code=4401, reason="Missing or invalid OpenTTS API key.")
        return
    await websocket.accept()
    settings_snapshot = resolve_runtime_settings(get_settings())
    conversation = RealtimeConversation()
    vad_error: str | None = None
    try:
        conversation.vad = _create_vad_session()
    except Exception as exc:
        vad_error = str(exc)

    asr_settings = get_realtime_asr_settings(settings_snapshot)
    asr_stream, asr_caps = create_realtime_asr_stream(asr_settings, preferred_backend="auto")
    recommended_engine = _resolve_preferred_tts_engine(settings_snapshot, "auto")
    smart_turn_available = bool(conversation.vad and conversation.vad.turn_detector is not None)

    send_lock = asyncio.Lock()
    active_task: asyncio.Task[None] | None = None
    active_turn: ActiveTurnState | None = None
    continuation_tasks: set[asyncio.Task[None]] = set()
    client_playing = False
    tts_session_id = f"rt-{uuid4().hex[:10]}"
    tts_session_seed = random.randint(1_000, 999_999)
    tts_segment_seq = 0
    last_assistant_spoken_text = ""
    last_assistant_spoken_at = 0.0
    closed = False

    async def send_event(event_type: str, **payload: object) -> None:
        async with send_lock:
            await websocket.send_json({"type": event_type, **payload})

    async def send_audio(payload: bytes) -> None:
        async with send_lock:
            await websocket.send_bytes(payload)

    async def acquire_generation_slot(cancel_event: asyncio.Event) -> bool:
        while not cancel_event.is_set():
            acquired = await asyncio.to_thread(local_gpu_generation_lock.acquire, True, 0.05)
            if acquired:
                return True
        return False

    async def emit_compatibility_audio(
        turn_state: ActiveTurnState,
        text: str,
        options: RealtimeOptions,
        metrics: dict[str, object],
    ) -> None:
        cancel_event = turn_state.cancel_event
        loop = asyncio.get_running_loop()
        tts_started = perf_counter()
        result = await loop.run_in_executor(_tts_executor, _run_tts, text, options)
        if cancel_event.is_set():
            return
        sample_rate, chunks = await asyncio.to_thread(_read_pcm16_wav, result.file_path)
        audio_id = f"audio-{uuid4().hex[:10]}"
        await send_event(
            "assistant.audio.start",
            turn_id=turn_state.turn_id,
            audio_id=audio_id,
            sample_rate=sample_rate,
            audio_format="pcm_s16le",
            text=text,
            engine="voxcpm2",
        )
        sent_chunks = 0
        for chunk in chunks:
            if cancel_event.is_set():
                break
            if metrics.get("first_audio_at") is None:
                metrics["first_audio_at"] = perf_counter()
                metrics["tts_ttfa_ms"] = round((perf_counter() - tts_started) * 1000.0, 1)
            await send_audio(chunk)
            sent_chunks += 1
            turn_state.total_audio_ms_sent += (len(chunk) / (sample_rate * PCM_BYTES_PER_SAMPLE)) * 1000.0
            await asyncio.sleep(len(chunk) / (sample_rate * PCM_BYTES_PER_SAMPLE))
        await send_event(
            "assistant.audio.completed",
            turn_id=turn_state.turn_id,
            audio_id=audio_id,
            chunks=sent_chunks,
            interrupted=cancel_event.is_set(),
        )

    async def emit_managed_streaming_audio(
        turn_state: ActiveTurnState,
        text: str,
        options: RealtimeOptions,
        resolved_engine: str,
        metrics: dict[str, object],
    ) -> None:
        cancel_event = turn_state.cancel_event
        settings = resolve_runtime_settings(get_settings())
        ready_ok, hint = _is_engine_ready(settings, resolved_engine)
        if not ready_ok:
            raise RealtimeTtsUnavailable(hint or f"{resolved_engine} 模型目录尚未准备完成。")
        reference_audio, reference_text = _resolve_realtime_voice(settings, options.voice_id, tts_engine=resolved_engine)
        if not await acquire_generation_slot(cancel_event):
            return

        audio_id = f"audio-{uuid4().hex[:10]}"
        sample_rate: int | None = None
        crossfade: LowLatencyCrossfadeFilter | None = None
        sent_chunks = 0
        sent_bytes = 0
        started_audio = False
        seg_started = perf_counter()
        if metrics.get("tts_started_at") is None:
            metrics["tts_started_at"] = seg_started

        try:
            # When the realtime reservation already owns this engine, conflicting workers
            # were released during reserve/prewarm; skip redundant per-sentence /health probes.
            if not (is_realtime_runtime_reserved() and get_reserved_realtime_tts_engine() == resolved_engine):
                released_models = await asyncio.to_thread(
                    release_conflicting_runtimes,
                    resolved_engine,
                    settings,
                    preserve_realtime_pair=True,
                )
                if released_models:
                    await send_event(
                        "assistant.audio.preparing",
                        turn_id=turn_state.turn_id,
                        backend="streaming",
                        engine=resolved_engine,
                        message=f"已释放 {'、'.join(released_models)}，正在启动 {resolved_engine} 流式语音…",
                        released_models=released_models,
                    )

            loopback_client = _get_tts_loopback_client()
            if resolved_engine == "breeze_tts2":
                nonlocal tts_segment_seq
                breeze_kwargs: dict[str, object] = {
                    "text": text,
                    "reference_audio": reference_audio,
                    "reference_text": reference_text,
                    "cancel_event": cancel_event,
                    "client": loopback_client,
                }
                try:
                    breeze_sig = inspect.signature(stream_breeze_tts2_pcm16)
                    has_var_kw = any(
                        p.kind == inspect.Parameter.VAR_KEYWORD for p in breeze_sig.parameters.values()
                    )
                    if has_var_kw or "session_id" in breeze_sig.parameters:
                        breeze_kwargs["session_id"] = tts_session_id
                    if has_var_kw or "continuation" in breeze_sig.parameters:
                        breeze_kwargs["continuation"] = options.prosody_continuation
                    if has_var_kw or "seed" in breeze_sig.parameters:
                        breeze_kwargs["seed"] = tts_session_seed + tts_segment_seq
                except (TypeError, ValueError):
                    pass
                tts_segment_seq += 1
                chunk_stream = stream_breeze_tts2_pcm16(settings, **breeze_kwargs)  # type: ignore[arg-type]
            else:
                chunk_stream = stream_voxcpm2_pcm16(
                    settings,
                    text=text,
                    reference_audio=reference_audio,
                    reference_text=reference_text,
                    cancel_event=cancel_event,
                    inference_steps=options.voxcpm_steps,
                    client=loopback_client,
                )

            async for chunk in chunk_stream:
                if cancel_event.is_set():
                    break
                if sample_rate is None:
                    sample_rate = chunk.sample_rate
                    crossfade = LowLatencyCrossfadeFilter(sample_rate)
                assert crossfade is not None
                processed = crossfade.process_pcm16(chunk.pcm16)
                if not processed:
                    continue
                if not started_audio:
                    await send_event(
                        "assistant.audio.start",
                        turn_id=turn_state.turn_id,
                        audio_id=audio_id,
                        sample_rate=sample_rate,
                        audio_format="pcm_s16le",
                        text=text,
                        streaming=True,
                        engine=resolved_engine,
                    )
                    started_audio = True
                    now = perf_counter()
                    if metrics.get("first_audio_at") is None:
                        metrics["first_audio_at"] = now
                        metrics["tts_ttfa_ms"] = round((now - seg_started) * 1000.0, 1)
                await send_audio(processed)
                sent_chunks += 1
                sent_bytes += len(processed)
                turn_state.total_audio_ms_sent += (len(processed) / (sample_rate * PCM_BYTES_PER_SAMPLE)) * 1000.0

            if not started_audio and not cancel_event.is_set():
                raise RealtimeTtsGenerationError(f"{resolved_engine} 流式合成未返回可播放音频。")
        finally:
            local_gpu_generation_lock.release()

        if started_audio and sample_rate:
            elapsed_s = max(0.001, perf_counter() - seg_started)
            audio_s = sent_bytes / (sample_rate * PCM_BYTES_PER_SAMPLE)
            if audio_s > 0.05:
                metrics["tts_audio_seconds"] = float(metrics.get("tts_audio_seconds") or 0.0) + audio_s
                metrics["tts_elapsed_seconds"] = float(metrics.get("tts_elapsed_seconds") or 0.0) + elapsed_s
            await send_event(
                "assistant.audio.completed",
                turn_id=turn_state.turn_id,
                audio_id=audio_id,
                chunks=sent_chunks,
                interrupted=cancel_event.is_set(),
                streaming=True,
                engine=resolved_engine,
            )

    async def emit_whispera_streaming_audio(
        turn_state: ActiveTurnState,
        text: str,
        options: RealtimeOptions,
        metrics: dict[str, object],
    ) -> None:
        cancel_event = turn_state.cancel_event
        settings = resolve_runtime_settings(get_settings())
        instance = get_model_instance("voxcpm2", settings=settings)
        if not instance.enabled:
            raise RuntimeError("VoxCPM2 已被禁用，请先在模型设置中启用它。")
        health = check_model_instance(instance)
        if health.status != "ready":
            raise RuntimeError(health.repair_hint or "VoxCPM2 模型目录尚未准备完成。")
        reference_audio, reference_text = _resolve_realtime_voice(settings, options.voice_id, tts_engine="whispera")
        if not await acquire_generation_slot(cancel_event):
            return

        audio_id = f"audio-{uuid4().hex[:10]}"
        sample_rate: int | None = None
        seam_filter: StreamingPcmSeamFilter | None = None
        sent_chunks = 0
        started_audio = False
        seg_started = perf_counter()

        async def send_samples(samples: np.ndarray, current_sample_rate: int) -> None:
            nonlocal started_audio, sent_chunks
            payload = _float32_to_pcm16(samples)
            if not payload:
                return
            if not started_audio:
                await send_event(
                    "assistant.audio.start",
                    turn_id=turn_state.turn_id,
                    audio_id=audio_id,
                    sample_rate=current_sample_rate,
                    audio_format="pcm_s16le",
                    text=text,
                    streaming=True,
                    engine="whispera",
                )
                started_audio = True
                if metrics.get("first_audio_at") is None:
                    metrics["first_audio_at"] = perf_counter()
                    metrics["tts_ttfa_ms"] = round((perf_counter() - seg_started) * 1000.0, 1)
            await send_audio(payload)
            sent_chunks += 1
            turn_state.total_audio_ms_sent += (len(payload) / (current_sample_rate * PCM_BYTES_PER_SAMPLE)) * 1000.0

        try:
            await send_event(
                "assistant.audio.preparing",
                turn_id=turn_state.turn_id,
                backend="streaming",
                message="正在准备 Whispera 流式 VoxCPM2…",
            )
            released_models = await asyncio.to_thread(
                release_conflicting_runtimes,
                "voxcpm2_streaming",
                settings,
                preserve_realtime_pair=True,
            )
            if released_models:
                await send_event(
                    "assistant.audio.preparing",
                    turn_id=turn_state.turn_id,
                    backend="streaming",
                    message=f"已释放 {'、'.join(released_models)}，正在加载实时流式 VoxCPM2…",
                    released_models=released_models,
                )
            async for chunk in stream_whispera_tts(
                settings,
                text=text,
                reference_audio=reference_audio,
                reference_text=reference_text,
                cancel_event=cancel_event,
            ):
                if cancel_event.is_set():
                    break
                if sample_rate is None:
                    sample_rate = chunk.sample_rate
                    seam_filter = StreamingPcmSeamFilter(sample_rate)
                elif sample_rate != chunk.sample_rate:
                    raise WhisperaStreamingGenerationError("Whispera 流式 TTS 在同一请求中改变了采样率。")
                assert seam_filter is not None
                for filtered in seam_filter.push(chunk.samples):
                    await send_samples(filtered, sample_rate)
            if seam_filter is not None and sample_rate is not None and not cancel_event.is_set():
                for filtered in seam_filter.finish():
                    await send_samples(filtered, sample_rate)
            if not started_audio and not cancel_event.is_set():
                raise WhisperaStreamingGenerationError("Whispera 流式 TTS 未生成可播放音频。")
        finally:
            local_gpu_generation_lock.release()

        if started_audio:
            await send_event(
                "assistant.audio.completed",
                turn_id=turn_state.turn_id,
                audio_id=audio_id,
                chunks=sent_chunks,
                interrupted=cancel_event.is_set(),
                streaming=True,
            )

    async def emit_doubao_cloud_audio(
        turn_state: ActiveTurnState,
        text: str,
        options: RealtimeOptions,
        metrics: dict[str, object],
    ) -> None:
        cancel_event = turn_state.cancel_event
        if cancel_event.is_set():
            return
        settings = get_settings()
        spoken_text, _ = apply_lexicon(text, engine="doubao-web", settings=settings)
        tts_started = perf_counter()

        def _synth_and_decode() -> tuple[int, list[bytes]]:
            req = SpeechRequest(
                model="doubao-web",
                input=spoken_text or text,
                voice=options.voice_id or None,
                response_format="mp3",
                speed=1.0,
            )
            res = DoubaoWebAdapter(settings=settings).synthesize(req)
            try:
                samples, sr = load_mono_audio(Path(res.file_path), target_sr=24000, ffmpeg_path=settings.ffmpeg_path)
            finally:
                with contextlib.suppress(OSError):
                    Path(res.file_path).unlink(missing_ok=True)
            pcm = _float_to_pcm16_bytes(samples)
            chunk_bytes = max(1920, int(sr * PCM_BYTES_PER_SAMPLE * 0.08))
            chunks = [pcm[i : i + chunk_bytes] for i in range(0, len(pcm), chunk_bytes) if pcm[i : i + chunk_bytes]]
            return sr, chunks

        sample_rate, chunks = await asyncio.to_thread(_synth_and_decode)
        if cancel_event.is_set():
            return
        audio_id = f"audio-{uuid4().hex[:10]}"
        await send_event(
            "assistant.audio.start",
            turn_id=turn_state.turn_id,
            audio_id=audio_id,
            sample_rate=sample_rate,
            audio_format="pcm_s16le",
            text=text,
            engine="doubao-web",
        )
        sent_chunks = 0
        for chunk in chunks:
            if cancel_event.is_set():
                break
            if metrics.get("first_audio_at") is None:
                metrics["first_audio_at"] = perf_counter()
                metrics["tts_ttfa_ms"] = round((perf_counter() - tts_started) * 1000.0, 1)
            await send_audio(chunk)
            sent_chunks += 1
            turn_state.total_audio_ms_sent += (len(chunk) / (sample_rate * PCM_BYTES_PER_SAMPLE)) * 1000.0
            await asyncio.sleep(0.01)
        await send_event(
            "assistant.audio.completed",
            turn_id=turn_state.turn_id,
            audio_id=audio_id,
            chunks=sent_chunks,
            interrupted=cancel_event.is_set(),
            streaming=True,
        )

    async def emit_audio(
        turn_state: ActiveTurnState,
        text: str,
        options: RealtimeOptions,
        resolved_engine: str,
        metrics: dict[str, object],
    ) -> None:
        if resolved_engine == "doubao-web":
            await emit_doubao_cloud_audio(turn_state, text, options, metrics)
            return

        if options.tts_backend == "compatibility":
            await emit_compatibility_audio(turn_state, text, options, metrics)
            return

        if resolved_engine in {"breeze_tts2", "voxcpm2"}:
            try:
                await emit_managed_streaming_audio(turn_state, text, options, resolved_engine, metrics)
                return
            except RealtimeTtsUnavailable as exc:
                if options.tts_backend == "streaming" or turn_state.cancel_event.is_set():
                    if not turn_state.cancel_event.is_set():
                        raise
                    return
                # Automatic fallback: try the alternate unified local engine before whole-WAV compatibility.
                alternate = "voxcpm2" if resolved_engine == "breeze_tts2" else "breeze_tts2"
                alt_ready, _ = _is_engine_ready(resolve_runtime_settings(get_settings()), alternate)
                if alt_ready:
                    await send_event(
                        "assistant.audio.fallback",
                        turn_id=turn_state.turn_id,
                        message=f"{resolved_engine} 流式暂不可用（{exc}），已自动切换到 {alternate}。",
                    )
                    await emit_managed_streaming_audio(turn_state, text, options, alternate, metrics)
                    return
                await send_event(
                    "assistant.audio.fallback",
                    turn_id=turn_state.turn_id,
                    message=f"{resolved_engine} 流式暂不可用，已切换到兼容模式：{exc}",
                )
                await emit_compatibility_audio(turn_state, text, options, metrics)
                return

        # Legacy Whispera streaming path.
        try:
            await emit_whispera_streaming_audio(turn_state, text, options, metrics)
            return
        except WhisperaStreamingUnavailable as exc:
            if options.tts_backend == "streaming":
                raise
            if turn_state.cancel_event.is_set():
                return
            await send_event(
                "assistant.audio.fallback",
                turn_id=turn_state.turn_id,
                message=f"Whispera 流式 TTS 暂不可用，已切换到兼容模式：{exc}",
            )
        await emit_compatibility_audio(turn_state, text, options, metrics)

    async def run_text_turn(
        user_text: str,
        turn_state: ActiveTurnState,
        *,
        vad_timing: VADTurnTiming | None = None,
        asr_ms: float | None = None,
    ) -> None:
        turn_id = turn_state.turn_id
        cancel_event = turn_state.cancel_event
        request_id = f"assistant-{uuid4().hex[:10]}"
        turn_options = RealtimeOptions(**conversation.options.__dict__)
        settings = resolve_runtime_settings(get_settings())
        resolved_engine = (
            turn_options.tts_engine
            if turn_options.tts_engine in {"whispera", "doubao-web"}
            else _resolve_preferred_tts_engine(settings, turn_options.tts_engine)
        )
        use_incremental_chunking = resolved_engine in {"breeze_tts2", "voxcpm2", "doubao-web"}
        preserve_vocal_events = resolved_engine == "breeze_tts2"

        history_before_turn = list(conversation.history)
        history_committed = False
        tts_all_finished = False
        messages = conversation.build_messages(user_text, system_prompt=turn_options.system_prompt)
        conversation.add_turn("user", user_text)
        await send_event("assistant.started", turn_id=turn_id, request_id=request_id, engine=resolved_engine)

        turn_started = perf_counter()
        metrics: dict[str, object] = {
            "engine": resolved_engine,
            "asr_backend": asr_caps.backend,
            "vad_tail_ms": round(vad_timing.vad_tail_ms, 1) if vad_timing and vad_timing.vad_tail_ms is not None else None,
            "turn_detect_ms": round(vad_timing.turn_detect_ms, 1) if vad_timing and vad_timing.turn_detect_ms is not None else None,
            "turn_probability": round(vad_timing.turn_probability, 3) if vad_timing and vad_timing.turn_probability is not None else None,
            "asr_ms": round(asr_ms, 1) if asr_ms is not None else None,
            "llm_ttft_ms": None,
            "tts_ttfa_ms": None,
            "first_audio_at": None,
            "tts_started_at": None,
            "tts_audio_seconds": 0.0,
            "tts_elapsed_seconds": 0.0,
        }
        full_text = ""
        think_stripper = ThinkingTagStripper()
        segmenter = StreamingTextSegmenter(
            hard_limit=160,
            min_chunk_chars=42,
            preferred_chunk_chars=84,
            first_chunk_min_chars=6,
            first_chunk_soft_chars=14,
        )
        audio_queue: asyncio.Queue[str | None] | None = None
        audio_worker: asyncio.Task[None] | None = None

        if turn_options.tts_enabled:
            audio_queue = asyncio.Queue(maxsize=MAX_QUEUED_TTS_SEGMENTS)

            async def synthesize_queued_audio() -> None:
                nonlocal last_assistant_spoken_text, last_assistant_spoken_at
                assert audio_queue is not None
                while True:
                    segment = await audio_queue.get()
                    try:
                        if segment is None or cancel_event.is_set():
                            return
                        turn_state.spoken_segments.append(segment)
                        last_assistant_spoken_text = f"{last_assistant_spoken_text} {segment}".strip()[-240:]
                        last_assistant_spoken_at = perf_counter()
                        await emit_audio(turn_state, segment, turn_options, resolved_engine, metrics)
                        last_assistant_spoken_at = perf_counter()
                    except asyncio.CancelledError:
                        raise
                    except Exception as exc:
                        if not cancel_event.is_set():
                            await send_event(
                                "assistant.audio.error",
                                turn_id=turn_id,
                                text=segment,
                                message=str(exc),
                            )
                    finally:
                        audio_queue.task_done()

            audio_worker = asyncio.create_task(synthesize_queued_audio())

        async def queue_audio(segment: str) -> None:
            cleaned = sanitize_for_speech(segment, preserve_vocal_events=preserve_vocal_events) if use_incremental_chunking else segment.strip()
            if not cleaned or cancel_event.is_set() or audio_queue is None:
                return
            await send_event("assistant.audio.generating", turn_id=turn_id, text=cleaned, engine=resolved_engine)
            while not cancel_event.is_set():
                try:
                    await asyncio.wait_for(audio_queue.put(cleaned), timeout=0.05)
                    return
                except TimeoutError:
                    continue

        try:
            llm_started = perf_counter()
            async for raw_delta in _astream_openai_compatible(turn_options, messages, cancel_event):
                if cancel_event.is_set():
                    break
                delta = think_stripper.feed(raw_delta)
                if not delta:
                    continue
                if metrics["llm_ttft_ms"] is None:
                    metrics["llm_ttft_ms"] = round((perf_counter() - llm_started) * 1000.0, 1)
                full_text += delta
                await send_event("assistant.delta", turn_id=turn_id, request_id=request_id, text=delta)
                if use_incremental_chunking and audio_queue is not None:
                    for seg in segmenter.feed(delta):
                        await queue_audio(seg)

            if not cancel_event.is_set():
                tail = think_stripper.flush()
                if tail:
                    full_text += tail
                    await send_event("assistant.delta", turn_id=turn_id, request_id=request_id, text=tail)
                    if use_incremental_chunking and audio_queue is not None:
                        for seg in segmenter.feed(tail):
                            await queue_audio(seg)

                if audio_queue is not None:
                    if use_incremental_chunking:
                        remaining = segmenter.flush()
                        if remaining:
                            await queue_audio(remaining)
                    elif full_text:
                        await queue_audio(full_text)
                    await audio_queue.put(None)
                    if audio_worker is not None:
                        await audio_worker
                    if not cancel_event.is_set():
                        tts_all_finished = True

            if full_text and not cancel_event.is_set():
                conversation.add_turn("assistant", full_text)
                history_committed = True

            # Emit turn latency & RTF telemetry.
            first_audio_at = metrics.get("first_audio_at")
            total_first_audio_ms: float | None = None
            if isinstance(first_audio_at, float):
                anchor = (
                    vad_timing.speech_finished_at_est
                    if vad_timing and vad_timing.speech_finished_at_est is not None
                    else turn_started
                )
                total_first_audio_ms = round(max(0.0, (first_audio_at - anchor) * 1000.0), 1)
            audio_s = float(metrics.get("tts_audio_seconds") or 0.0)
            elapsed_s = float(metrics.get("tts_elapsed_seconds") or 0.0)
            tts_rtf = round(elapsed_s / audio_s, 3) if audio_s > 0.05 else None
            await send_event(
                "turn.metrics",
                turn_id=turn_id,
                engine=resolved_engine,
                asr_backend=asr_caps.backend,
                vad_tail_ms=metrics["vad_tail_ms"],
                turn_detect_ms=metrics["turn_detect_ms"],
                turn_probability=metrics["turn_probability"],
                asr_ms=metrics["asr_ms"],
                llm_ttft_ms=metrics["llm_ttft_ms"],
                tts_ttfa_ms=metrics["tts_ttfa_ms"],
                total_first_audio_ms=total_first_audio_ms,
                tts_rtf=tts_rtf,
            )
            LOGGER.info(
                "[realtime] turn=%s engine=%s asr=%s vad_tail_ms=%s turn_ms=%s asr_ms=%s llm_ttft_ms=%s tts_ttfa_ms=%s total_ms=%s rtf=%s interrupted=%s",
                turn_id,
                resolved_engine,
                asr_caps.backend,
                metrics["vad_tail_ms"],
                metrics["turn_detect_ms"],
                metrics["asr_ms"],
                metrics["llm_ttft_ms"],
                metrics["tts_ttfa_ms"],
                total_first_audio_ms,
                tts_rtf,
                cancel_event.is_set(),
            )
            await send_event(
                "assistant.completed",
                turn_id=turn_id,
                request_id=request_id,
                interrupted=cancel_event.is_set(),
                elapsed_ms=round((perf_counter() - turn_started) * 1000),
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            await send_event("assistant.error", turn_id=turn_id, request_id=request_id, message=str(exc))
        finally:
            if not history_committed:
                effective_played_ms = turn_state.interrupt_played_ms
                if effective_played_ms is None and cancel_event.is_set():
                    first_audio_at_val = metrics.get("first_audio_at")
                    if isinstance(first_audio_at_val, float):
                        effective_played_ms = max(0.0, (perf_counter() - first_audio_at_val) * 1000.0 - 260.0)
                truncated = (
                    _truncate_interrupted_text(
                        full_text,
                        effective_played_ms,
                        turn_state.total_audio_ms_sent,
                        tts_finished=tts_all_finished,
                    )
                    if cancel_event.is_set()
                    else ""
                )
                if truncated:
                    conversation.add_turn("assistant", truncated)
                else:
                    conversation.history = history_before_turn
            if audio_worker is not None and not audio_worker.done():
                audio_worker.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await audio_worker

    async def run_audio_turn(audio: bytes, turn_state: ActiveTurnState, vad_timing: VADTurnTiming | None) -> None:
        turn_id = turn_state.turn_id
        cancel_event = turn_state.cancel_event
        await send_event("asr.started", turn_id=turn_id, backend=asr_caps.backend, device=asr_caps.device)
        asr_started = perf_counter()
        try:
            if asr_caps.streaming_partial:
                text = await asyncio.to_thread(asr_stream.finalize, audio, language=conversation.options.asr_language)
            else:
                text = await asyncio.to_thread(_run_asr, audio, language=conversation.options.asr_language)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            await send_event("asr.error", turn_id=turn_id, message=str(exc))
            return
        asr_ms = (perf_counter() - asr_started) * 1000.0
        if cancel_event.is_set():
            return
        cleaned_text = text.strip()
        if not cleaned_text:
            await send_event("asr.empty", turn_id=turn_id, asr_ms=round(asr_ms, 1))
            return
        if _is_probable_self_echo(cleaned_text, last_assistant_spoken_text, perf_counter() - last_assistant_spoken_at):
            LOGGER.info("[realtime] suppressed probable self-echo asr_len=%d", len(cleaned_text))
            await send_event("asr.empty", turn_id=turn_id, asr_ms=round(asr_ms, 1), reason="echo_suppressed")
            return
        await send_event("asr.completed", turn_id=turn_id, text=cleaned_text, asr_ms=round(asr_ms, 1))
        await run_text_turn(cleaned_text, turn_state, vad_timing=vad_timing, asr_ms=asr_ms)

    async def start_queued_turn(
        kind: str,
        value: str | bytes,
        turn_id: str | None = None,
        vad_timing: VADTurnTiming | None = None,
    ) -> None:
        nonlocal active_task, active_turn
        resolved_turn_id = turn_id or f"turn-{uuid4().hex[:10]}"
        turn_state = ActiveTurnState(turn_id=resolved_turn_id, cancel_event=asyncio.Event())
        active_turn = turn_state
        if kind == "audio":
            active_task = asyncio.create_task(
                run_audio_turn(value if isinstance(value, bytes) else b"", turn_state, vad_timing)
            )
        else:
            active_task = asyncio.create_task(
                run_text_turn(value if isinstance(value, str) else "", turn_state, vad_timing=vad_timing)
            )

        async def continue_after_turn(task: asyncio.Task[None], state: ActiveTurnState) -> None:
            nonlocal active_task, active_turn
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
            if active_task is task:
                active_task = None
                if active_turn is state:
                    active_turn = None
            if closed or not conversation.pending_turns:
                return
            next_kind, next_value, next_timing = conversation.pending_turns.popleft()
            await start_queued_turn(next_kind, next_value, vad_timing=next_timing)

        cont_task = asyncio.create_task(continue_after_turn(active_task, turn_state))
        continuation_tasks.add(cont_task)
        cont_task.add_done_callback(continuation_tasks.discard)

    async def interrupt(reason: str, *, played_ms: float | None = None) -> None:
        nonlocal client_playing
        accepted = bool((active_task and not active_task.done()) or client_playing)
        if active_turn is not None:
            if played_ms is not None:
                active_turn.interrupt_played_ms = played_ms
            active_turn.cancel_event.set()
        client_playing = False
        await send_event(
            "interrupt.ack",
            accepted=accepted,
            reason=reason,
        )

    async def enqueue_pending_turn(
        kind: str,
        value: str | bytes,
        source: str,
        vad_timing: VADTurnTiming | None = None,
    ) -> None:
        if len(conversation.pending_turns) >= MAX_PENDING_TURNS:
            conversation.pending_turns.popleft()
            await send_event(
                "turn.dropped",
                source=source,
                message="排队输入过多，已丢弃最早的一条未处理输入。",
            )
        conversation.pending_turns.append((kind, value, vad_timing))

    async def dispatch_completed_speech(vad: WhisperaRealtimeSession) -> None:
        vad_timing = vad.consume_completed_timing()
        await send_event(
            "vad",
            speaking=False,
            transition="speech_end",
            vad_tail_ms=round(vad_timing.vad_tail_ms, 1) if vad_timing and vad_timing.vad_tail_ms is not None else None,
            turn_probability=round(vad_timing.turn_probability, 3) if vad_timing and vad_timing.turn_probability is not None else None,
            turn_detector_used=bool(vad_timing.turn_detector_used) if vad_timing else False,
        )
        audio = _float32_to_pcm16(vad.get_audio())
        if not audio:
            return
        if active_task is not None and not active_task.done():
            await enqueue_pending_turn("audio", audio, "microphone", vad_timing)
            await send_event("turn.queued", source="microphone")
        else:
            await start_queued_turn("audio", audio, vad_timing=vad_timing)

    await send_event(
        "server.ready",
        protocol="opentts-realtime-v1",
        protocol_version=2,
        microphone_format={"sample_rate": PCM_SAMPLE_RATE, "audio_format": "pcm_s16le", "channels": 1},
        capabilities={
            "vad": "silero" if conversation.vad else "unavailable",
            "turn_detector": "smart-turn-v3" if smart_turn_available else "silero-silence",
            "asr": asr_caps.backend,
            "asr_device": asr_caps.device,
            "streaming_partial_asr": asr_caps.streaming_partial,
            "tts": recommended_engine,
            "tts_engines": ["auto", "breeze_tts2", "voxcpm2", "whispera", "doubao-web"],
            "recommended_tts_engine": recommended_engine,
            "tts_backends": ["auto", "streaming", "compatibility"],
            "llm": "openai-compatible",
        },
        vad_error=vad_error,
    )
    try:
        while True:
            message = await websocket.receive()
            if message.get("type") == "websocket.disconnect":
                break
            raw_audio = message.get("bytes")
            if isinstance(raw_audio, bytes):
                vad = conversation.vad
                if vad is None:
                    await send_event("error", message=vad_error or "Silero VAD 尚未准备完成，无法处理麦克风音频。")
                    continue
                samples = _pcm16_to_float32(raw_audio)
                was_speaking = vad.speaking
                ai_active = bool(active_task and not active_task.done()) or client_playing
                vad.generating = ai_active
                transition = await asyncio.to_thread(vad.push_chunk, samples)
                if transition == "duck" and ai_active:
                    await send_event("barge_in.duck", target_gain=0.14)
                elif transition == "unduck":
                    await send_event("barge_in.unduck")
                if not was_speaking and vad.speaking:
                    if asr_caps.streaming_partial:
                        asr_stream.reset()
                    await send_event("vad", speaking=True, transition="speech_start")
                if vad.speaking and asr_caps.streaming_partial and samples.size:
                    partial = await asyncio.to_thread(asr_stream.accept_chunk, samples)
                    if partial:
                        await send_event("asr.partial", text=partial)
                if transition == "interrupt":
                    has_running_turn = active_turn is not None and not active_turn.cancel_event.is_set()
                    if has_running_turn or client_playing:
                        conversation.pending_turns.clear()
                        await interrupt("vad_barge_in")
                if transition == "speech_end":
                    await dispatch_completed_speech(vad)
                continue

            text_message = message.get("text")
            if not isinstance(text_message, str):
                await send_event("error", message="只支持 JSON 控制帧或 PCM16LE 二进制音频帧。")
                continue
            try:
                payload = json.loads(text_message)
            except json.JSONDecodeError:
                await send_event("error", message="控制帧必须是 JSON。")
                continue
            if not isinstance(payload, dict):
                await send_event("error", message="控制帧必须是 JSON 对象。")
                continue
            message_type = payload.get("type")
            if message_type == "session.configure":
                try:
                    conversation.options.llm_base_url = _normalise_llm_endpoint(payload.get("llm_base_url"))
                    conversation.options.llm_model = str(payload.get("llm_model") or "").strip()
                    conversation.options.llm_api_key = str(payload.get("llm_api_key") or "")
                    if "system_prompt" in payload:
                        conversation.options.system_prompt = str(payload.get("system_prompt") or "").strip() or DEFAULT_SYSTEM_PROMPT
                    if "temperature" in payload and payload.get("temperature") is not None:
                        conversation.options.temperature = max(0.0, min(2.0, float(payload["temperature"])))
                    if "max_tokens" in payload and payload.get("max_tokens") is not None:
                        conversation.options.max_tokens = max(32, min(4096, int(payload["max_tokens"])))
                    raw_voice_id = payload.get("voice_id")
                    conversation.options.voice_id = str(raw_voice_id).strip() if raw_voice_id else None
                    conversation.options.tts_enabled = bool(payload.get("tts_enabled", True))
                    requested_backend = str(payload.get("tts_backend") or "auto").strip().lower()
                    if requested_backend not in {"auto", "streaming", "compatibility"}:
                        raise ValueError("TTS 后端只支持 auto、streaming 或 compatibility。")
                    conversation.options.tts_backend = requested_backend
                    if "tts_engine" in payload and payload.get("tts_engine"):
                        requested_engine = str(payload.get("tts_engine")).strip().lower()
                        if requested_engine not in {"auto", "breeze_tts2", "voxcpm2", "whispera", "doubao-web"}:
                            raise ValueError("实时 TTS 引擎只支持 auto、breeze_tts2、voxcpm2、whispera 或 doubao-web。")
                        conversation.options.tts_engine = requested_engine
                    # Partial session.configure updates omitting tts_engine retain the
                    # active engine (which defaults to "whispera" on first configure for
                    # legacy clients).
                    if "voxcpm_steps" in payload and payload.get("voxcpm_steps") is not None:
                        conversation.options.voxcpm_steps = max(4, min(15, int(payload["voxcpm_steps"])))
                    if "asr_language" in payload and payload.get("asr_language"):
                        conversation.options.asr_language = str(payload.get("asr_language")).strip() or "auto"
                    if "vad_threshold" in payload and payload.get("vad_threshold") is not None:
                        vad_threshold = max(0.2, min(0.85, float(payload["vad_threshold"])))
                        conversation.options.vad_threshold = vad_threshold
                        if conversation.vad is not None:
                            conversation.vad.config.threshold = vad_threshold
                    if "prosody_continuation" in payload and payload.get("prosody_continuation") is not None:
                        conversation.options.prosody_continuation = bool(payload["prosody_continuation"])
                    if "smart_turn_enabled" in payload or "silence_ms" in payload:
                        smart_turn_enabled = bool(payload.get("smart_turn_enabled", conversation.options.smart_turn_enabled))
                        silence_ms = max(250, min(2000, int(payload.get("silence_ms", conversation.options.silence_ms))))
                        needs_smart_turn_attach = (
                            smart_turn_enabled
                            and conversation.vad is not None
                            and conversation.vad.turn_detector is None
                            and resolve_smart_turn_model_path(resolve_runtime_settings(get_settings())) is not None
                        )
                        if (
                            smart_turn_enabled != conversation.options.smart_turn_enabled
                            or silence_ms != conversation.options.silence_ms
                            or needs_smart_turn_attach
                        ):
                            conversation.options.smart_turn_enabled = smart_turn_enabled
                            conversation.options.silence_ms = silence_ms
                            if conversation.vad is not None:
                                with contextlib.suppress(Exception):
                                    conversation.vad = _create_vad_session(
                                        silence_ms=silence_ms,
                                        smart_turn_enabled=smart_turn_enabled,
                                        vad_threshold=conversation.options.vad_threshold,
                                    )
                    if not conversation.options.llm_model:
                        raise ValueError("请填写 LLM 模型名。")
                except (ValueError, TypeError) as exc:
                    await send_event("error", message=str(exc))
                    continue
                effective_engine = (
                    conversation.options.tts_engine
                    if conversation.options.tts_engine in {"whispera", "doubao-web"}
                    else _resolve_preferred_tts_engine(resolve_runtime_settings(get_settings()), conversation.options.tts_engine)
                )
                await send_event(
                    "session.ready",
                    llm_base_url=conversation.options.llm_base_url,
                    llm_model=conversation.options.llm_model,
                    tts_enabled=conversation.options.tts_enabled,
                    tts_backend=conversation.options.tts_backend,
                    tts_engine=effective_engine,
                    voxcpm_steps=conversation.options.voxcpm_steps,
                    asr_backend=asr_caps.backend,
                    turn_detector="smart-turn-v3" if (conversation.vad and conversation.vad.turn_detector) else "silero-silence",
                    vad_threshold=conversation.options.vad_threshold,
                    prosody_continuation=conversation.options.prosody_continuation,
                    api_key_persisted=False,
                )
                continue
            if message_type == "playback.state":
                now_playing = bool(payload.get("playing"))
                if client_playing and not now_playing:
                    last_assistant_spoken_at = max(last_assistant_spoken_at, perf_counter())
                client_playing = now_playing
                continue
            if message_type == "audio.commit":
                vad = conversation.vad
                if vad is not None and vad.force_end_speech():
                    await dispatch_completed_speech(vad)
                continue
            if message_type == "vad.reset":
                if conversation.vad is not None:
                    conversation.vad.reset()
                asr_stream.reset()
                await send_event("vad", speaking=False, transition="reset")
                continue
            if message_type == "text.input":
                user_text = str(payload.get("text") or "").strip()
                if not user_text:
                    await send_event("error", message="请输入要发送的内容。")
                    continue
                played_ms_raw = payload.get("played_ms")
                played_ms = float(played_ms_raw) if isinstance(played_ms_raw, (int, float)) else None
                if active_task is not None and not active_task.done():
                    conversation.pending_turns.clear()
                    await enqueue_pending_turn("text", user_text, "text")
                    await interrupt("new_text_input", played_ms=played_ms)
                    await send_event("turn.queued", source="text")
                else:
                    await start_queued_turn("text", user_text)
                continue
            if message_type == "interrupt":
                played_ms_raw = payload.get("played_ms")
                played_ms = float(played_ms_raw) if isinstance(played_ms_raw, (int, float)) else None
                await interrupt("client_request", played_ms=played_ms)
                continue
            if message_type == "context.clear":
                await interrupt("context_clear")
                conversation.history.clear()
                conversation.pending_turns.clear()
                if conversation.vad is not None:
                    conversation.vad.reset()
                asr_stream.reset()
                old_session_id = tts_session_id
                tts_session_id = f"rt-{uuid4().hex[:10]}"
                tts_session_seed = random.randint(1_000, 999_999)
                tts_segment_seq = 0
                with contextlib.suppress(Exception):
                    await reset_breeze_session_context(
                        resolve_runtime_settings(get_settings()),
                        old_session_id,
                        client=_get_tts_loopback_client(),
                    )
                await send_event("context.cleared")
                continue
            if message_type == "ping":
                await send_event("pong")
                continue
            if message_type == "session.stop":
                await interrupt("session_stop")
                break
            await send_event("error", message=f"不支持的消息类型：{message_type}")
    except WebSocketDisconnect:
        pass
    finally:
        closed = True
        if active_turn is not None:
            active_turn.cancel_event.set()
        if active_task is not None:
            active_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await active_task
        for cont_task in list(continuation_tasks):
            cont_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await cont_task
        continuation_tasks.clear()
        with contextlib.suppress(Exception):
            await reset_breeze_session_context(
                resolve_runtime_settings(get_settings()),
                tts_session_id,
                client=_get_tts_loopback_client(),
            )
