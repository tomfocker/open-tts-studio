"""Unified loopback HTTP streaming client for managed Breeze TTS 2 & VoxCPM2.

Both managed servers expose ``POST /tts/stream`` (raw mono PCM16LE chunks with
``X-Sample-Rate`` header) and ``POST /tts/cancel/{request_id}`` (cooperative
per-step cancellation). Unlike the legacy Whispera sidecar, interrupting a turn
never terminates the GPU worker process; weights, CUDA Graphs, and prompt/ref
caches remain hot for the next turn.
"""

from __future__ import annotations

import asyncio
import contextlib
from dataclasses import dataclass
from pathlib import Path
from typing import AsyncIterator
from uuid import uuid4

import httpx

from tts_api.adapters.breeze_tts2 import get_breeze_tts2_service_manager
from tts_api.adapters.voxcpm2 import get_voxcpm2_service_manager
from tts_api.config import Settings


REALTIME_VOXCPM2_DEFAULT_STEPS = 6
REALTIME_BREEZE_TEMPERATURE = 0.68
REALTIME_BREEZE_DEPTH_TEMPERATURE = 0.55
REALTIME_BREEZE_TOP_P = 0.85
REALTIME_BREEZE_TOP_K = 50
STREAM_CONNECT_TIMEOUT = 10.0
STREAM_FIRST_CHUNK_TIMEOUT = 45.0
STREAM_READ_TIMEOUT = 90.0


class RealtimeTtsUnavailable(RuntimeError):
    """The managed local streaming TTS endpoint is unavailable or unsupported."""


class RealtimeTtsGenerationError(RuntimeError):
    """The managed streaming TTS worker failed while synthesising audio."""


@dataclass(frozen=True)
class RealtimePcmChunk:
    sample_rate: int
    pcm16: bytes


def _build_loopback_async_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        trust_env=False,
        timeout=httpx.Timeout(
            connect=STREAM_CONNECT_TIMEOUT,
            read=STREAM_READ_TIMEOUT,
            write=30.0,
            pool=15.0,
        ),
        limits=httpx.Limits(max_connections=8, max_keepalive_connections=4),
    )


async def _cancel_remote_request(client: httpx.AsyncClient, api_base: str, request_id: str) -> None:
    with contextlib.suppress(Exception):
        await client.post(f"{api_base}/tts/cancel/{request_id}", timeout=1.5)


async def _iter_pcm16_response(
    client: httpx.AsyncClient,
    api_base: str,
    request_id: str,
    url: str,
    *,
    data: dict[str, str],
    files: dict[str, tuple[str, bytes, str]] | None,
    cancel_event: asyncio.Event,
    default_sample_rate: int,
    engine_label: str,
) -> AsyncIterator[RealtimePcmChunk]:
    cancel_sent = False
    started = False
    remainder = b""

    async def notify_cancel() -> None:
        nonlocal cancel_sent
        if not cancel_sent:
            cancel_sent = True
            await _cancel_remote_request(client, api_base, request_id)

    stream_timeout = httpx.Timeout(
        connect=STREAM_CONNECT_TIMEOUT,
        read=STREAM_READ_TIMEOUT,
        write=30.0,
        pool=15.0,
    )
    try:
        async with client.stream("POST", url, data=data, files=files, timeout=stream_timeout) as response:
            if response.status_code == 404:
                raise RealtimeTtsUnavailable(f"{engine_label} 当前运行的服务端不支持 /tts/stream 流式接口。")
            if response.status_code >= 400:
                raw_body = await response.aread()
                detail = raw_body.decode("utf-8", errors="replace").strip()[:300]
                if response.status_code == 503:
                    raise RealtimeTtsUnavailable(f"{engine_label} 尚未就绪：{detail or response.status_code}")
                raise RealtimeTtsGenerationError(f"{engine_label} 流式合成失败（HTTP {response.status_code}）：{detail}")

            sample_rate = int(response.headers.get("x-sample-rate") or default_sample_rate)
            if sample_rate <= 0:
                sample_rate = default_sample_rate
            started = True

            byte_iter = response.aiter_bytes(chunk_size=4096)
            cancel_waiter = asyncio.create_task(cancel_event.wait())
            received_first_chunk = False
            try:
                while True:
                    if cancel_event.is_set():
                        await notify_cancel()
                        return
                    next_task = asyncio.create_task(anext(byte_iter, None))
                    done, _pending = await asyncio.wait(
                        {next_task, cancel_waiter},
                        timeout=STREAM_FIRST_CHUNK_TIMEOUT if not received_first_chunk else STREAM_READ_TIMEOUT,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if cancel_waiter in done or cancel_event.is_set():
                        next_task.cancel()
                        with contextlib.suppress(asyncio.CancelledError, Exception):
                            await next_task
                        await notify_cancel()
                        return
                    if next_task not in done:
                        next_task.cancel()
                        with contextlib.suppress(asyncio.CancelledError, Exception):
                            await next_task
                        await notify_cancel()
                        raise RealtimeTtsGenerationError(f"{engine_label} 流式输出等待超时。")
                    chunk = next_task.result()
                    if chunk is None:
                        break
                    if not chunk:
                        continue
                    received_first_chunk = True
                    combined = remainder + chunk
                    usable = len(combined) - (len(combined) % 2)
                    remainder = combined[usable:]
                    if usable > 0:
                        yield RealtimePcmChunk(sample_rate=sample_rate, pcm16=combined[:usable])
            finally:
                if not cancel_waiter.done():
                    cancel_waiter.cancel()
                    with contextlib.suppress(asyncio.CancelledError, Exception):
                        await cancel_waiter
    except (RealtimeTtsUnavailable, RealtimeTtsGenerationError):
        raise
    except httpx.HTTPError as exc:
        if cancel_event.is_set():
            return
        err_cls = RealtimeTtsGenerationError if started else RealtimeTtsUnavailable
        raise err_cls(f"{engine_label} 流式连接异常：{exc}") from exc


def _is_manager_hot(manager) -> bool:
    """Fast-path check to skip redundant synchronous /health roundtrips per sentence."""
    proc = getattr(manager, "process", None)
    if proc is None or proc.poll() is not None:
        return False
    return bool(getattr(manager, "_ready", False))


async def _ensure_manager_started_fast(manager, engine_label: str) -> None:
    if _is_manager_hot(manager):
        return
    try:
        await asyncio.to_thread(manager.ensure_started)
    except Exception as exc:
        raise RealtimeTtsUnavailable(f"{engine_label} 启动失败：{exc}") from exc


async def stream_breeze_tts2_pcm16(
    settings: Settings,
    *,
    text: str,
    reference_audio: str | None,
    reference_text: str | None,
    cancel_event: asyncio.Event,
    client: httpx.AsyncClient | None = None,
    session_id: str | None = None,
    continuation: bool = True,
    seed: int | None = None,
    temperature: float | None = REALTIME_BREEZE_TEMPERATURE,
    depth_temperature: float | None = REALTIME_BREEZE_DEPTH_TEMPERATURE,
    top_p: float | None = REALTIME_BREEZE_TOP_P,
    top_k: int | None = REALTIME_BREEZE_TOP_K,
) -> AsyncIterator[RealtimePcmChunk]:
    """Stream mono PCM16LE from managed Breeze TTS 2.0 in single-branch cfg=1.0 mode."""
    cleaned_ref_audio = (reference_audio or "").strip() or None
    cleaned_ref_text = (reference_text or "").strip() or None
    if bool(cleaned_ref_audio) != bool(cleaned_ref_text):
        raise ValueError("Breeze TTS 2.0 纯克隆需要同时提供参考音频和参考原文；请先在音色库识别原文，或切换 VoxCPM2。")

    manager = get_breeze_tts2_service_manager(settings)
    await _ensure_manager_started_fast(manager, "Breeze TTS 2.0")

    request_id = f"breeze-{uuid4().hex[:12]}"
    data: dict[str, str] = {
        "text": text,
        "cfg_scale": "1.0",
        "request_id": request_id,
        "continuation": "true" if continuation else "false",
    }
    if session_id and session_id.strip():
        data["session_id"] = session_id.strip()
    if seed is not None:
        data["seed"] = str(int(seed))
    if temperature is not None:
        data["temperature"] = f"{float(temperature):.3f}"
    if depth_temperature is not None:
        data["depth_temperature"] = f"{float(depth_temperature):.3f}"
    if top_p is not None:
        data["top_p"] = f"{float(top_p):.3f}"
    if top_k is not None:
        data["top_k"] = str(int(top_k))
    files: dict[str, tuple[str, bytes, str]] | None = None
    if cleaned_ref_audio and cleaned_ref_text:
        ref_path = Path(cleaned_ref_audio)
        if not ref_path.is_file():
            raise ValueError("所选角色的参考音频文件不存在。")
        data["ref_text"] = cleaned_ref_text
        files = {"ref_audio": (ref_path.name, await asyncio.to_thread(ref_path.read_bytes), "application/octet-stream")}

    manager.begin_request()
    owns_client = client is None
    active_client = client or _build_loopback_async_client()
    try:
        async for chunk in _iter_pcm16_response(
            active_client,
            manager.api_base,
            request_id,
            f"{manager.api_base}/tts/stream",
            data=data,
            files=files,
            cancel_event=cancel_event,
            default_sample_rate=24_000,
            engine_label="Breeze TTS 2.0",
        ):
            yield chunk
    finally:
        manager.finish_request()
        if owns_client:
            await active_client.aclose()


async def reset_breeze_session_context(
    settings: Settings,
    session_id: str | None,
    *,
    client: httpx.AsyncClient | None = None,
) -> None:
    """Best-effort reset of Breeze TATA acoustic continuation cache for a session."""
    manager = get_breeze_tts2_service_manager(settings)
    if not _is_manager_hot(manager):
        return
    owns_client = client is None
    active_client = client or _build_loopback_async_client()
    try:
        payload = {"session_id": session_id.strip()} if session_id and session_id.strip() else {}
        with contextlib.suppress(Exception):
            await active_client.post(f"{manager.api_base}/tts/session/reset", data=payload, timeout=1.5)
    finally:
        if owns_client:
            await active_client.aclose()


async def stream_voxcpm2_pcm16(
    settings: Settings,
    *,
    text: str,
    reference_audio: str | None,
    reference_text: str | None,
    cancel_event: asyncio.Event,
    inference_steps: int = REALTIME_VOXCPM2_DEFAULT_STEPS,
    cfg_value: float = 2.0,
    client: httpx.AsyncClient | None = None,
) -> AsyncIterator[RealtimePcmChunk]:
    """Stream mono PCM16LE from the unified managed VoxCPM2 HTTP server."""
    manager = get_voxcpm2_service_manager(settings)
    await _ensure_manager_started_fast(manager, "VoxCPM2")

    request_id = f"vox-{uuid4().hex[:12]}"
    steps = max(4, min(15, int(inference_steps)))
    data: dict[str, str] = {
        "text": text,
        "cfg_value": str(float(cfg_value)),
        "inference_timesteps": str(steps),
        "normalize": "true",
        "denoise": "false",
        "request_id": request_id,
    }
    cleaned_ref_audio = (reference_audio or "").strip() or None
    cleaned_ref_text = (reference_text or "").strip() or None
    files: dict[str, tuple[str, bytes, str]] | None = None
    if cleaned_ref_audio:
        ref_path = Path(cleaned_ref_audio)
        if not ref_path.is_file():
            raise ValueError("所选角色的参考音频文件不存在。")
        files = {"prompt_audio": (ref_path.name, await asyncio.to_thread(ref_path.read_bytes), "application/octet-stream")}
        if cleaned_ref_text:
            data["prompt_text"] = cleaned_ref_text

    manager.begin_request()
    owns_client = client is None
    active_client = client or _build_loopback_async_client()
    try:
        async for chunk in _iter_pcm16_response(
            active_client,
            manager.api_base,
            request_id,
            f"{manager.api_base}/tts/stream",
            data=data,
            files=files,
            cancel_event=cancel_event,
            default_sample_rate=48_000,
            engine_label="VoxCPM2",
        ):
            yield chunk
    finally:
        manager.finish_request()
        if owns_client:
            await active_client.aclose()


def warmup_realtime_voice_sync(
    settings: Settings,
    *,
    engine: str,
    reference_audio: str | None = None,
    reference_text: str | None = None,
    inference_steps: int = REALTIME_VOXCPM2_DEFAULT_STEPS,
) -> dict[str, object]:
    """Synchronously warm up ref/prompt cache & first-call streaming kernels on a running worker."""
    cleaned_ref_audio = (reference_audio or "").strip() or None
    cleaned_ref_text = (reference_text or "").strip() or None
    if engine == "breeze_tts2":
        manager = get_breeze_tts2_service_manager(settings)
        if not manager.is_ready(timeout_seconds=1.5):
            return {"warmed": False, "reason": "worker_not_ready"}
        data: dict[str, str] = {}
        files: dict[str, tuple[str, bytes, str]] | None = None
        if cleaned_ref_audio and cleaned_ref_text:
            ref_path = Path(cleaned_ref_audio)
            if ref_path.is_file():
                data["ref_text"] = cleaned_ref_text
                files = {"ref_audio": (ref_path.name, ref_path.read_bytes(), "application/octet-stream")}
        url = f"{manager.api_base}/tts/warmup"
    elif engine == "voxcpm2":
        manager = get_voxcpm2_service_manager(settings)
        if not manager.is_ready(timeout_seconds=1.5):
            return {"warmed": False, "reason": "worker_not_ready"}
        data = {"inference_timesteps": str(max(4, min(15, int(inference_steps))))}
        files = None
        if cleaned_ref_audio:
            ref_path = Path(cleaned_ref_audio)
            if ref_path.is_file():
                files = {"prompt_audio": (ref_path.name, ref_path.read_bytes(), "application/octet-stream")}
                if cleaned_ref_text:
                    data["prompt_text"] = cleaned_ref_text
        url = f"{manager.api_base}/tts/warmup"
    else:
        return {"warmed": False, "reason": "unsupported_engine"}

    manager.begin_request()
    try:
        with httpx.Client(trust_env=False, timeout=httpx.Timeout(connect=5.0, read=60.0, write=30.0, pool=10.0)) as client:
            response = client.post(url, data=data, files=files)
            if response.status_code == 404:
                return {"warmed": False, "reason": "endpoint_unsupported"}
            response.raise_for_status()
            payload = response.json()
            return payload if isinstance(payload, dict) else {"warmed": True}
    except Exception as exc:
        return {"warmed": False, "reason": str(exc)}
    finally:
        manager.finish_request()
