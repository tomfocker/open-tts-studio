from pathlib import Path

from tts_api.adapters.doubao_web import resolve_doubao_voice_id
from tts_api.config import Settings
from tts_api.schemas import ModelInfo, SpeechRequest


def validate_speech_request_capabilities(
    model: ModelInfo,
    request: SpeechRequest,
    *,
    settings: Settings | None = None,
) -> None:
    """Validate only the request surface exposed by this stable adapter."""
    capabilities = set(model.request_capabilities)

    supported_formats = {"wav", "mp3"} if model.adapter == "doubao_web" else {"wav"}
    if request.response_format.lower() not in supported_formats:
        raise ValueError(f"{model.display_name} 只支持 {', '.join(sorted(supported_formats)).upper()} 输出。")
    _require_capability(model, request.voice, "voice", capabilities)
    if model.adapter == "doubao_web" and request.voice is not None and request.voice.strip():
        resolve_doubao_voice_id(request.voice, settings=settings, strict=True)
    if model.requires_reference_audio and not request.reference_audio:
        raise ValueError(f"{model.display_name} 必须提供 reference_audio。")

    _require_capability(model, request.reference_audio, "reference_audio", capabilities)
    _require_capability(model, request.reference_text, "reference_text", capabilities)
    _require_capability(model, request.emotion, "control_prompt", capabilities, parameter="emotion")
    _require_capability(model, request.voice_prompt, "voice_prompt", capabilities)
    if request.speed != 1.0:
        _require_capability(model, request.speed, "speed", capabilities)
    if request.pitch != 0:
        _require_capability(model, request.pitch, "pitch", capabilities)
    _require_capability(model, request.cfg, "cfg", capabilities)
    if model.adapter == "voxcpm2" and request.cfg is not None and request.cfg > 3.0:
        raise ValueError("VoxCPM2 的 cfg 必须小于或等于 3.0。")
    if model.adapter == "breeze_tts2":
        has_reference_audio = bool((request.reference_audio or "").strip())
        has_reference_text = bool((request.reference_text or "").strip())
        if has_reference_audio != has_reference_text:
            raise ValueError("Breeze TTS 2 使用参考音色时，reference_audio 和 reference_text 必须同时提供。")
        has_instruction = bool((request.voice_prompt or "").strip() or (request.emotion or "").strip())
        if request.cfg is not None and not has_instruction and request.cfg != 1.0:
            raise ValueError("Breeze TTS 2 纯克隆和纯文本模式只支持 cfg=1.0。")
    _require_capability(model, request.inference_steps, "inference_steps", capabilities)
    _require_capability(model, request.temperature, "temperature", capabilities)
    _require_capability(model, request.top_p, "top_p", capabilities)
    _require_capability(model, request.top_k, "top_k", capabilities)
    _require_capability(model, request.num_beams, "num_beams", capabilities)
    _require_capability(model, request.repetition_penalty, "repetition_penalty", capabilities)
    _require_capability(model, request.max_mel_tokens, "max_mel_tokens", capabilities)
    _require_capability(model, request.normalize, "normalize", capabilities)
    _require_capability(model, request.denoise, "denoise", capabilities)

    if request.reference_audio:
        reference_path = Path(request.reference_audio)
        if not reference_path.is_file():
            raise ValueError("reference_audio 必须是可访问的本地音频文件。")


def _require_capability(
    model: ModelInfo,
    value: object | None,
    capability: str,
    capabilities: set[str],
    parameter: str | None = None,
) -> None:
    if value is None or value == "":
        return
    if capability not in capabilities:
        name = parameter or capability
        raise ValueError(f"{model.display_name} 当前稳定适配器不支持参数：{name}。")
