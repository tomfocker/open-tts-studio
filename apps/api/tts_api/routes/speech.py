from pathlib import Path
from typing import Callable, Iterator
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse

from tts_api.adapters.breeze_tts2 import BreezeTts2Adapter
from tts_api.adapters.doubao_web import DoubaoWebAdapter
from tts_api.adapters.indextts2 import IndexTts2Adapter
from tts_api.adapters.mock import MockTtsAdapter
from tts_api.adapters.voxcpm2 import VoxCpm2Adapter
from tts_api.config import get_settings
from tts_api.errors import unknown_model_error, unsupported_adapter_error
from tts_api.jobs import run_tracked_synthesis
from tts_api.lexicon import apply_lexicon
from tts_api.model_capabilities import validate_speech_request_capabilities
from tts_api.model_health import check_model_instance
from tts_api.model_instances import get_model_instance, mark_model_instance_success
from tts_api.registry import ModelRegistry
from tts_api.runtime_memory import is_realtime_runtime_reserved, local_gpu_generation_lock, release_conflicting_runtimes, resolve_runtime_settings, runtime_workers
from tts_api.schemas import SpeechRequest, SpeechResult

router = APIRouter()

ProgressReporter = Callable[[str, int, str], None]

AUDIO_MEDIA_TYPES = {
    "wav": "audio/wav",
    "mp3": "audio/mpeg",
    "flac": "audio/flac",
    "ogg": "audio/ogg",
    "m4a": "audio/mp4",
}
STREAM_CHUNK_BYTES = 64 * 1024


def _report_progress(reporter: ProgressReporter | None, stage: str, progress: int, message: str) -> None:
    if reporter is None:
        return
    try:
        reporter(stage, progress, message)
    except Exception:
        return


def _prefers_binary_audio(http_request: Request, speech_request: SpeechRequest, raw_audio: bool) -> bool:
    """Return True when the caller asked for raw/streaming OpenAI audio bytes.

    Existing desktop and asset-hub callers POST JSON to ``/v1/audio/speech``
    without an audio ``Accept`` header and expect the structured ``SpeechResult``
    payload. Keep that default unchanged while allowing standard audio clients
    via ``stream=true``, ``?raw_audio=true``, or ``Accept: audio/*``.
    """
    if raw_audio or speech_request.stream:
        return True
    accept = (http_request.headers.get("accept") or "").lower()
    if not accept or "*/*" in accept or "application/json" in accept:
        return False
    return any(token in accept for token in ("audio/", "application/octet-stream"))


def _iter_file_chunks(path: Path, chunk_size: int = STREAM_CHUNK_BYTES) -> Iterator[bytes]:
    with path.open("rb") as handle:
        while chunk := handle.read(chunk_size):
            yield chunk


def _build_audio_stream_response(result: SpeechResult, response_format: str) -> StreamingResponse:
    audio_path = Path(result.file_path)
    if not audio_path.is_file():
        raise HTTPException(status_code=500, detail="合成后的音频文件不存在，无法返回二进制流。")
    ext = audio_path.suffix.lstrip(".").lower() or response_format.lower()
    media_type = AUDIO_MEDIA_TYPES.get(ext, "application/octet-stream")
    encoded_name = quote(audio_path.name)
    headers = {
        "Content-Length": str(audio_path.stat().st_size),
        "Content-Disposition": f"inline; filename*=UTF-8''{encoded_name}",
        "X-OpenTTS-Audio-URL": quote(result.audio_url, safe="/"),
        "X-OpenTTS-Model": result.model,
        "X-OpenTTS-Sample-Rate": str(result.sample_rate),
        "X-OpenTTS-Duration-Seconds": f"{result.duration_seconds:.3f}",
    }
    if result.alignment_status is not None:
        headers["X-OpenTTS-Alignment-Status"] = result.alignment_status.value
    if result.alignment_url:
        headers["X-OpenTTS-Alignment-URL"] = result.alignment_url
    return StreamingResponse(
        _iter_file_chunks(audio_path),
        media_type=media_type,
        headers=headers,
    )


def synthesize_with_registered_adapter(
    request: SpeechRequest,
    progress_reporter: ProgressReporter | None = None,
) -> SpeechResult:
    _report_progress(progress_reporter, "validating", 8, "正在校验请求、模型能力与本地配置。")
    settings = get_settings()
    registry = ModelRegistry(settings.model_registry_path)
    try:
        model = registry.get_model(request.model)
    except KeyError:
        raise unknown_model_error(request.model)

    # A realtime session reserves the GPU for Whispera's VoxCPM2 worker. Do
    # not let an ordinary local synthesis request tear that worker down and
    # replace it with a different engine while the conversation is alive.
    if is_realtime_runtime_reserved() and model.adapter not in {"doubao_web", "mock"}:
        raise HTTPException(status_code=409, detail="实时语音模式正在独占 GPU；请先退出实时工作区再使用普通生成引擎。")

    try:
        validate_speech_request_capabilities(model, request, settings=settings)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    try:
        instance = get_model_instance(request.model, settings=settings)
        if not instance.enabled:
            raise HTTPException(status_code=409, detail=f"Model instance is disabled: {request.model}")
        health = check_model_instance(instance)
        if health.status != "ready":
            raise HTTPException(status_code=409, detail=health.repair_hint or "模型目录尚未通过检查。")
        settings = resolve_runtime_settings(settings)
    except KeyError:
        instance = None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    # Apply pronunciation lexicon rules before invoking the adapter.
    transformed_input, _applied_rules = apply_lexicon(
        request.input,
        engine=request.model,
        project_id=request.project_id,
        settings=settings,
    )
    effective_request = (
        request.model_copy(update={"input": transformed_input})
        if transformed_input and transformed_input != request.input
        else request
    )

    def synthesize_adapter(on_inference_started: Callable[[], None] | None = None) -> SpeechResult:
        if model.adapter == "mock":
            return MockTtsAdapter(settings=settings).synthesize(effective_request)
        if model.adapter == "voxcpm2":
            adapter = VoxCpm2Adapter(settings=settings)
            if on_inference_started is not None:
                adapter.on_inference_started = on_inference_started
            return adapter.synthesize(effective_request)
        if model.adapter == "indextts2":
            adapter = IndexTts2Adapter(settings=settings)
            if on_inference_started is not None:
                adapter.on_inference_started = on_inference_started
            return adapter.synthesize(effective_request)
        if model.adapter == "breeze_tts2":
            adapter = BreezeTts2Adapter(settings=settings)
            if on_inference_started is not None:
                adapter.on_inference_started = on_inference_started
            return adapter.synthesize(effective_request)
        if model.adapter == "doubao_web":
            return DoubaoWebAdapter(settings=settings).synthesize(effective_request)
        raise unsupported_adapter_error(model.adapter)

    if model.adapter == "doubao_web":
        # Cloud synthesis never loads a local model or uses VRAM. Its adapter
        # has a dedicated cookie/request throttler, so holding the shared GPU
        # lock here only made cloud jobs wait behind unrelated local inference.
        _report_progress(progress_reporter, "waiting_cloud_request", 18, "正在等待豆包请求配额，不占用本地 GPU。")
        _report_progress(progress_reporter, "preparing_cloud", 26, "正在检查豆包账号、音色与云端请求参数；本地模型保持不变。")
        _report_progress(progress_reporter, "starting_adapter", 35, "豆包云端正在合成语音。")
        result = synthesize_adapter()
    else:
        _report_progress(progress_reporter, "waiting_generation_slot", 18, "正在等待本地串行生成槽位。")
        with local_gpu_generation_lock:
            _report_progress(progress_reporter, "preparing_memory", 26, "正在检查并整理其他模型的显存占用。")
            try:
                released_models = release_conflicting_runtimes(request.model, settings)
            except RuntimeError as exc:
                raise HTTPException(status_code=409, detail=str(exc))
            if released_models:
                _report_progress(
                    progress_reporter,
                    "preparing_memory",
                    32,
                    f"已释放 {', '.join(released_models)}，正在加载 {model.display_name}。",
                )
            already_warm = bool(
                runtime_workers(settings, detect_external=False)
                .get(request.model, {})
                .get("loaded", False)
            )
            inference_stage_reported = False

            def report_inference_started() -> None:
                nonlocal inference_stage_reported
                if inference_stage_reported:
                    return
                inference_stage_reported = True
                _report_progress(
                    progress_reporter,
                    "synthesizing",
                    56,
                    f"{model.display_name} 已在显存就绪，正在推理生成语音。",
                )

            if already_warm:
                _report_progress(
                    progress_reporter,
                    "starting_adapter",
                    48,
                    f"{model.display_name} 已热驻留显存，跳过冷加载。",
                )
                report_inference_started()
            else:
                _report_progress(
                    progress_reporter,
                    "starting_adapter",
                    35,
                    f"正在加载 {model.display_name} 到显存，完成后自动开始推理。",
                )
            result = synthesize_adapter(on_inference_started=report_inference_started)

    _report_progress(progress_reporter, "finalizing", 90, "模型已返回结果，正在整理音频与任务记录。")
    if instance is not None:
        mark_model_instance_success(request.model, settings=get_settings())
    return result


@router.post("/v1/audio/speech", response_model=SpeechResult, response_model_exclude_none=True)
def openai_compatible_speech(
    request: SpeechRequest,
    http_request: Request,
    raw_audio: bool = Query(default=False, description="Set true to return raw audio bytes instead of JSON metadata."),
):
    result = run_tracked_synthesis(request, synthesize_with_registered_adapter)
    if _prefers_binary_audio(http_request, request, raw_audio):
        return _build_audio_stream_response(result, request.response_format)
    return JSONResponse(content=result.model_dump(mode="json", exclude_none=True))


@router.post("/v1/openai/audio/speech")
def strict_openai_speech(request: SpeechRequest) -> StreamingResponse:
    """Strict OpenAI Audio SDK compatible endpoint returning raw audio bytes."""
    result = run_tracked_synthesis(request, synthesize_with_registered_adapter)
    return _build_audio_stream_response(result, request.response_format)


@router.post("/v1/tts/speech", response_model=SpeechResult, response_model_exclude_none=True)
def tts_speech(request: SpeechRequest) -> SpeechResult:
    return run_tracked_synthesis(request, synthesize_with_registered_adapter)
