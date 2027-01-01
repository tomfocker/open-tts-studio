"""Native Streamable HTTP Model Context Protocol (MCP) server for OpenTTS Studio.

Mounted directly onto the local FastAPI backend at ``/mcp`` and ``/mcp/`` with
zero extra third-party runtime dependencies. Exposes local TTS synthesis (with
async job mode and server-side authorized voice routing), Qwen3 forced
alignment, local ASR transcription, DeepFilterNet3/MossFormer2 speech
enhancement, UVR MDX-Net stem separation, and runtime/VRAM inspection.
"""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from tts_api.adapters.doubao_web import DoubaoWebAdapter, load_doubao_voice_catalog
from tts_api.alignment import get_alignment_store
from tts_api.config import get_app_version, get_settings, serialize_settings
from tts_api.enhancement import AudioEnhancementError, get_audio_enhancement_runner, get_audio_enhancement_store
from tts_api.jobs import get_job_runner, get_job_store, run_tracked_synthesis
from tts_api.model_instances import list_model_instances
from tts_api.model_provisioner import (
    ProvisionDevice,
    ProvisionError,
    ProvisionJobRequest,
    ProvisionMirror,
    detect_provision_environment,
    get_provision_runner,
    get_provision_store,
    list_provision_catalog,
)
from tts_api.registry import ModelRegistry
from tts_api.routes.speech import synthesize_with_registered_adapter
from tts_api.routes.tasks import list_tasks
from tts_api.routes.voices import BUILTIN_VOICES, load_custom_voices
from tts_api.runtime_memory import resolve_runtime_settings, runtime_workers
from tts_api.schemas import (
    AlignmentGranularity,
    AlignmentRequest,
    AudioEnhancementBackend,
    AudioEnhancementJobRequest,
    AudioEnhancementPreset,
    SpeechRequest,
    TranscriptionBackend,
    TranscriptionJobRequest,
    TranscriptionOutputFormat,
)
from tts_api.separation import (
    AudioSeparationError,
    AudioSeparationJobRequest,
    AudioSeparationModel,
    _paths as separation_paths,
    get_audio_separation_runner,
    get_audio_separation_store,
)
from tts_api.system_monitor import collect_system_status
from tts_api.transcription import TranscriptionError, generate_srt, get_transcription_runner, get_transcription_store
from tts_api.voice_library import find_stored_voice

router = APIRouter(tags=["mcp"])

SUPPORTED_PROTOCOL_VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")
DEFAULT_PROTOCOL_VERSION = "2025-03-26"

SERVER_INSTRUCTIONS = (
    "OpenTTS Studio local MCP server. "
    "Use check_health and list_models/list_voices first to inspect ready engines and authorized voices. "
    "For quick cloud narration use model='doubao-web' (accepts style_id, catalog numeric id, or voice name). "
    "For local GPU models (voxcpm2, indextts2, breeze_tts2), pass async_job=true when cold-starting to avoid client timeouts, "
    "then poll with get_job_status. Pass alignment_enabled=true for exact Qwen3 character/token timestamps."
)


TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "check_health",
        "description": "检查 OpenTTS Studio 本地服务状态、显存/GPU 占用、已加载模型进程、豆包可用 Cookie 数及转写/对齐/增强/分轨就绪度。",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "list_models",
        "description": "列出所有已注册 TTS 模型、支持参数（request_capabilities）、输出格式与本地模型实例健康状态。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "include_internal": {
                    "type": "boolean",
                    "description": "是否包含内部测试模型（如 mock-tts），默认 false。",
                    "default": False,
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "list_voices",
        "description": "查询本地音色库角色（仅返回安全元数据与授权状态，不泄露参考音频私有路径）以及豆包 29 个内置音色目录。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "provider": {
                    "type": "string",
                    "enum": ["all", "local", "doubao"],
                    "default": "all",
                    "description": "筛选来源：all（全部）、local（本地音色库）、doubao（豆包预设目录）。",
                },
                "query": {
                    "type": "string",
                    "description": "按名称、style_id、标签或 ID 模糊过滤。",
                },
                "only_authorized": {
                    "type": "boolean",
                    "default": True,
                    "description": "对本地音色库仅返回 authorized 或 built_in 状态角色，默认 true。",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "generate_speech",
        "description": (
            "调用本地模型（voxcpm2 / indextts2 / breeze_tts2）或豆包云端（doubao-web）合成语音。"
            "支持按模型自动路由已授权本地音色角色；支持 async_job=true 后台排队防冷启动超时；支持可选 Qwen3 逐字强制对齐。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "model": {
                    "type": "string",
                    "description": "目标模型 ID，例如 doubao-web、voxcpm2、indextts2、breeze_tts2。",
                },
                "input": {
                    "type": "string",
                    "description": "待合成的文本内容。",
                },
                "voice": {
                    "type": "string",
                    "description": "音色标识：豆包支持 style_id、目录数字 id 或中文名；本地模型支持音色库已授权角色 ID。",
                },
                "voice_prompt": {
                    "type": "string",
                    "description": "音色设计/风格控制描述（VoxCPM2 / Breeze TTS 2 支持）。",
                },
                "emotion": {
                    "type": "string",
                    "description": "情绪/风格控制文本（IndexTTS2 / VoxCPM2 / Breeze TTS 2 支持）。",
                },
                "language": {
                    "type": "string",
                    "description": "语言代码（如 zh、en、ja）。",
                },
                "response_format": {
                    "type": "string",
                    "enum": ["wav", "mp3"],
                    "default": "wav",
                    "description": "输出音频格式；本地模型仅支持 wav，doubao-web 支持 wav 与 mp3。",
                },
                "speed": {
                    "type": "number",
                    "minimum": 0.25,
                    "maximum": 4.0,
                    "default": 1.0,
                },
                "pitch": {
                    "type": "integer",
                    "minimum": -12,
                    "maximum": 12,
                    "default": 0,
                },
                "cfg": {
                    "type": "number",
                    "minimum": 1.0,
                    "maximum": 6.0,
                    "description": "分类器自由引导系数（VoxCPM2 支持 1.0–3.0；Breeze TTS 2 带指令模式支持 1.0–6.0，默认 4.0，纯文本/纯克隆固定 1.0）。",
                },
                "inference_steps": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 50,
                },
                "normalize": {"type": "boolean"},
                "denoise": {"type": "boolean"},
                "async_job": {
                    "type": "boolean",
                    "default": False,
                    "description": "为 true 时立即入队并返回 job_id，适合本地模型冷启动场景。",
                },
                "alignment_enabled": {
                    "type": "boolean",
                    "default": False,
                    "description": "是否在音频落盘后运行本地 Qwen3-ForcedAligner 逐字/分句强制对齐。",
                },
                "alignment_granularity": {
                    "type": "string",
                    "enum": ["segment", "token", "word"],
                    "default": "token",
                },
                "alignment_wait": {
                    "type": "boolean",
                    "default": False,
                    "description": "同步模式下是否等待强制对齐结果一并返回。",
                },
            },
            "required": ["model", "input"],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_job_status",
        "description": "查询单句语音、强制对齐、音视频转写、语音增强或音频分轨任务的状态与结果；不传 job_id 时返回最近任务汇总。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kind": {
                    "type": "string",
                    "enum": ["recent", "speech", "alignment", "transcription", "enhancement", "separation", "provision", "batch_project"],
                    "default": "speech",
                },
                "job_id": {
                    "type": "string",
                    "description": "任务 ID（kind 为 recent 时可省略）。",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 100,
                    "default": 20,
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "get_alignment",
        "description": "按 alignment_id 获取本地 Qwen3 强制对齐任务状态与逐字/分句时间轴。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "alignment_id": {
                    "type": "string",
                    "description": "强制对齐任务 ID。",
                },
            },
            "required": ["alignment_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "transcribe_media",
        "description": "提交本地音视频文件到 OpenTTS 转写队列（sensevoice 轻量 TXT，或 qwen3 精准 TXT + 真·逐字 SRT）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "file_path": {
                    "type": "string",
                    "description": "本机音视频文件路径（会安全复制到受控输入目录，不落盘原路径）。",
                },
                "input_id": {
                    "type": "string",
                    "description": "已通过 /v1/transcriptions/uploads 上传的受控 input_id（与 file_path 二选一）。",
                },
                "source_file_name": {
                    "type": "string",
                    "description": "配合 input_id 使用的源文件名。",
                },
                "backend": {
                    "type": "string",
                    "enum": ["qwen3", "sensevoice"],
                    "default": "qwen3",
                },
                "output_format": {
                    "type": "string",
                    "enum": ["srt", "txt"],
                    "default": "srt",
                },
                "language": {
                    "type": "string",
                    "default": "zh",
                },
                "wait_seconds": {
                    "type": "number",
                    "minimum": 0,
                    "maximum": 300,
                    "default": 0,
                    "description": "可选等待秒数；0 表示立即返回 job_id。",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "enhance_audio",
        "description": "提交本地音视频文件进行本地语音增强降噪对比（DeepFilterNet3 / MossFormer2_SE_48K）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "file_path": {
                    "type": "string",
                    "description": "本机音视频文件路径（会安全复制到受控输入目录）。",
                },
                "input_id": {"type": "string"},
                "source_file_name": {"type": "string"},
                "backends": {
                    "type": "array",
                    "items": {
                        "type": "string",
                        "enum": ["deepfilternet3", "mossformer2-se-48k"],
                    },
                    "minItems": 1,
                    "maxItems": 2,
                    "default": ["deepfilternet3"],
                },
                "preset": {
                    "type": "string",
                    "enum": ["light", "standard", "strong"],
                    "default": "standard",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "separate_audio",
        "description": "提交本地音视频文件进行本地 UVR MDX-Net 两轨人声/伴奏分离。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "file_path": {
                    "type": "string",
                    "description": "本机音视频文件路径（会安全复制到受控输入目录）。",
                },
                "input_id": {"type": "string"},
                "source_file_name": {"type": "string"},
                "model": {
                    "type": "string",
                    "enum": ["mdx-vocals", "mdx-karaoke", "mdx23c-instvoc-hq"],
                    "default": "mdx-vocals",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "list_installable_models",
        "description": "检测本机显卡 CUDA、uv 与磁盘剩余空间，并列出支持一键下载适配的本地模型目录及最近安装任务。",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "install_local_model",
        "description": "一键在隔离 .venv 中下载适配本地语音模型（当前支持 voxcpm2、indextts2、breeze_tts2），自动写入清单、激活并可选执行冒烟合成验证。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "model_id": {
                    "type": "string",
                    "default": "voxcpm2",
                    "description": "待安装的模型 ID（支持 voxcpm2、indextts2、breeze_tts2）。",
                },
                "mirror": {
                    "type": "string",
                    "enum": ["auto", "modelscope", "hf_mirror", "huggingface"],
                    "default": "auto",
                    "description": "下载镜像源：auto 默认优先 ModelScope，失败自动回退 HF-Mirror。",
                },
                "device": {
                    "type": "string",
                    "enum": ["auto", "cuda", "cpu"],
                    "default": "auto",
                },
                "target_dir": {
                    "type": "string",
                    "description": "可选自定义安装目录；留空时自动落入托管模型库且不覆盖旧版懒人包。",
                },
                "activate": {
                    "type": "boolean",
                    "default": True,
                },
                "run_smoke_test": {
                    "type": "boolean",
                    "default": True,
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "release_model_runtime",
        "description": "释放指定或全部由 OpenTTS 托管的本地模型显存（配音结束后快速释放 GPU 显存给 ComfyUI/Blender 等其他任务）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "model_id": {
                    "type": "string",
                    "enum": ["all", "indextts2", "voxcpm2", "breeze_tts2", "sensevoice", "realtime"],
                    "default": "all",
                    "description": "指定释放的模型，或传 all 一键释放全部托管本地运行时与实时预约。",
                },
                "force": {
                    "type": "boolean",
                    "default": False,
                    "description": "是否强制停止（即使存在卡住请求）。",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "cancel_job",
        "description": "取消排队中或执行中的语音合成、强制对齐、转写、增强、分轨或批量配音任务。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kind": {
                    "type": "string",
                    "enum": ["speech", "alignment", "transcription", "enhancement", "separation", "batch_project"],
                },
                "job_id": {
                    "type": "string",
                    "description": "目标任务或批量项目 ID。",
                },
            },
            "required": ["kind", "job_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "retry_job",
        "description": "重试已失败或已取消的语音合成、强制对齐、转写、增强、分轨或批量配音任务。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kind": {
                    "type": "string",
                    "enum": ["speech", "alignment", "transcription", "enhancement", "separation", "batch_project"],
                },
                "job_id": {
                    "type": "string",
                    "description": "目标任务或批量项目 ID。",
                },
            },
            "required": ["kind", "job_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "create_batch_project",
        "description": "创建单人或多人多角色批量配音项目，并可选立即加入后台配音队列。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "项目标题。"},
                "model": {
                    "type": "string",
                    "default": "doubao-web",
                    "description": "目标模型（doubao-web / voxcpm2 / breeze_tts2 / indextts2）。",
                },
                "project_mode": {
                    "type": "string",
                    "enum": ["narration", "drama"],
                    "default": "narration",
                },
                "voice_id": {
                    "type": "string",
                    "description": "可选：已授权本地音色库 ID 或豆包预设音色 ID。",
                },
                "segments": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "text": {"type": "string"},
                            "speaker_name": {"type": "string"},
                            "emotion": {"type": "string"},
                            "pause_after_ms": {"type": "integer", "minimum": 0, "maximum": 3000},
                        },
                        "required": ["text"],
                    },
                    "minItems": 1,
                    "description": "按顺序排列的配音段落列表。",
                },
                "response_format": {
                    "type": "string",
                    "enum": ["wav", "mp3"],
                    "default": "wav",
                },
                "speed": {"type": "number", "minimum": 0.25, "maximum": 4.0, "default": 1.0},
                "auto_start": {
                    "type": "boolean",
                    "default": True,
                    "description": "创建后是否立即开始后台批量配音。",
                },
            },
            "required": ["title", "segments"],
            "additionalProperties": False,
        },
    },
    {
        "name": "merge_batch_project",
        "description": "将批量配音项目已生成的段落合并为整轨音频与精准时间戳 SRT 字幕，可选叠加配乐库 BGM 自动闪避混音。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "output_format": {"type": "string", "enum": ["wav", "mp3"], "default": "wav"},
                "pause_ms": {"type": "integer", "minimum": 0, "maximum": 2500, "default": 350},
                "normalize_loudness": {"type": "boolean", "default": True},
                "trim_silence": {"type": "boolean", "default": True},
                "generate_srt": {"type": "boolean", "default": True},
                "include_speaker_in_srt": {"type": "boolean", "default": False},
                "chapter_index": {"type": "integer", "minimum": 0},
                "bgm_clip_id": {"type": "string", "description": "可选：已保存配乐库 BGM ID。"},
                "bgm_volume_db": {"type": "number", "minimum": -36, "maximum": 6, "default": -12},
                "bgm_ducking_enabled": {"type": "boolean", "default": True},
                "bgm_ducking_db": {"type": "number", "minimum": 0, "maximum": 24, "default": 10},
            },
            "required": ["project_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "clean_voice_sample",
        "description": "对指定本地音频样本进行去伴奏/人声净化预览与质量体检（返回时长、采样率、静音率与警告）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "file_path": {"type": "string", "description": "本地参考音频路径。"},
                "run_clean": {
                    "type": "boolean",
                    "default": False,
                    "description": "为 true 时执行 MDX 人声去伴奏净化；为 false 时仅执行快速音质体检。",
                },
                "separation_model": {
                    "type": "string",
                    "enum": ["mdx-vocals", "mdx-karaoke", "mdx23c-instvoc-hq"],
                    "default": "mdx-vocals",
                },
            },
            "required": ["file_path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "list_bgm_clips",
        "description": "列出本地配乐库中已保存的背景音乐片段（可配合 mix_audio_with_bgm 或 merge_batch_project 使用）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "可选关键词过滤（匹配曲名、标签或来源）。"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 30},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "mix_audio_with_bgm",
        "description": "给任意生成的人声音频叠加本地配乐库 BGM（支持人声自动闪避、音量 dB、淡入淡出及 WAV/MP3 导出归档）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "voice_audio_url": {"type": "string", "description": "人声输出 URL（如 /outputs/xxx.wav），与 voice_file_path 二选一。"},
                "voice_file_path": {"type": "string", "description": "人声本地文件路径，与 voice_audio_url 二选一。"},
                "bgm_clip_id": {"type": "string", "description": "配乐库 BGM ID（可由 list_bgm_clips 获取）。"},
                "output_format": {"type": "string", "enum": ["wav", "mp3"], "default": "wav"},
                "title_hint": {"type": "string", "default": "配乐混音"},
                "bgm_volume_db": {"type": "number", "minimum": -36, "maximum": 6, "default": -12},
                "ducking_enabled": {"type": "boolean", "default": True},
                "ducking_db": {"type": "number", "minimum": 0, "maximum": 24, "default": 10},
                "fade_in_ms": {"type": "integer", "minimum": 0, "maximum": 10000, "default": 600},
                "fade_out_ms": {"type": "integer", "minimum": 0, "maximum": 10000, "default": 1000},
            },
            "required": ["bgm_clip_id"],
            "additionalProperties": False,
        },
    },
]

RESOURCE_DEFINITIONS: list[dict[str, Any]] = [
    {
        "uri": "opentts://status",
        "name": "OpenTTS Runtime Status",
        "description": "Current local GPU/CPU status, loaded model workers, Doubao readiness, and optional runtime status.",
        "mimeType": "application/json",
    },
    {
        "uri": "opentts://models",
        "name": "OpenTTS Model Registry",
        "description": "Registered TTS engines, accepted parameters, and local instance health.",
        "mimeType": "application/json",
    },
    {
        "uri": "opentts://voices",
        "name": "OpenTTS Authorized Voices & Doubao Catalog",
        "description": "Authorized managed local voice metadata plus Doubao preset catalog.",
        "mimeType": "application/json",
    },
]


def _stage_local_file(file_path: str, target_dir: Path, max_bytes: int) -> tuple[str, str]:
    source = Path(file_path).expanduser()
    if not source.is_file():
        raise ValueError("找不到指定的本地音视频文件。")
    file_name = source.name
    suffix = source.suffix.lower()[:16]
    if not file_name or not suffix:
        raise ValueError("媒体文件必须包含有效扩展名。")
    size = source.stat().st_size
    if size <= 0 or size > max_bytes:
        raise ValueError("媒体文件为空或超过本地处理允许的大小上限。")
    input_id = uuid4().hex
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / f"{input_id}{suffix}"
    temporary = target.with_suffix(f"{target.suffix}.part")
    try:
        shutil.copy2(source, temporary)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    return input_id, file_name


def _safe_local_voice_payload(voice) -> dict[str, Any]:
    return {
        "id": voice.id,
        "name": voice.name,
        "authorization_status": voice.authorization_status,
        "source_type": voice.source_type,
        "has_reference_audio": bool(voice.reference_audio),
        "has_reference_text": bool((voice.reference_text or "").strip()),
        "reference_count": len(voice.references),
        "model_binding_model_id": voice.model_binding.model_id if voice.model_binding else None,
    }


def _handle_check_health(_args: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    runtime_settings = resolve_runtime_settings(settings)
    serialized = serialize_settings(settings)
    system = collect_system_status()
    doubao = DoubaoWebAdapter(settings=settings).health()
    return {
        "status": "ok",
        "version": get_app_version(),
        "system": system,
        "workers": runtime_workers(runtime_settings),
        "doubao": doubao,
        "readiness": {
            "alignment_ready": serialized.get("alignment_ready"),
            "sensevoice_ready": serialized.get("sensevoice_ready"),
            "qwen_asr_model_installed": serialized.get("qwen_asr_model_installed"),
            "audio_enhancement_runtime_installed": serialized.get("audio_enhancement_runtime_installed"),
            "audio_separation_runtime_installed": serialized.get("audio_separation_runtime_installed"),
        },
        "model_instances": {
            instance.model_id: {
                "enabled": instance.enabled,
                "status": instance.status.value,
                "last_error": instance.last_error,
            }
            for instance in list_model_instances(settings)
        },
    }


def _handle_list_models(args: dict[str, Any]) -> dict[str, Any]:
    include_internal = bool(args.get("include_internal", False))
    settings = get_settings()
    registry = ModelRegistry(settings.model_registry_path)
    instances = {instance.model_id: instance for instance in list_model_instances(settings)}
    models = registry.list_models(include_internal=include_internal)
    return {
        "models": [
            {
                "id": model.id,
                "display_name": model.display_name,
                "adapter": model.adapter,
                "recommended_vram_gb": model.recommended_vram_gb,
                "native_sample_rate": model.native_sample_rate,
                "requires_reference_audio": model.requires_reference_audio,
                "response_formats": ["wav", "mp3"] if model.adapter == "doubao_web" else ["wav"],
                "request_capabilities": list(model.request_capabilities),
                "features": list(model.features),
                "instance": (
                    {
                        "enabled": instances[model.id].enabled,
                        "status": instances[model.id].status.value,
                    }
                    if model.id in instances
                    else None
                ),
            }
            for model in models
        ]
    }


def _handle_list_voices(args: dict[str, Any]) -> dict[str, Any]:
    provider = str(args.get("provider") or "all").lower()
    query = str(args.get("query") or "").strip().casefold()
    only_authorized = bool(args.get("only_authorized", True))
    settings = get_settings()

    result: dict[str, Any] = {}
    if provider in {"all", "local"}:
        all_local = [*BUILTIN_VOICES.values(), *load_custom_voices().values()]
        local_items = []
        for voice in all_local:
            if only_authorized and voice.authorization_status not in {"authorized", "built_in"}:
                continue
            item = _safe_local_voice_payload(voice)
            if query and query not in item["name"].casefold() and query not in item["id"].casefold():
                continue
            local_items.append(item)
        result["local_voices"] = local_items

    if provider in {"all", "doubao"}:
        doubao_items = []
        for voice in load_doubao_voice_catalog(settings):
            if query:
                haystack = " ".join(
                    [
                        str(voice.get("id") or ""),
                        str(voice.get("name") or ""),
                        str(voice.get("style_id") or ""),
                        " ".join(str(tag) for tag in (voice.get("tags") or [])),
                    ]
                ).casefold()
                if query not in haystack:
                    continue
            doubao_items.append(
                {
                    "id": voice.get("id"),
                    "style_id": voice.get("style_id"),
                    "name": voice.get("name"),
                    "gender": voice.get("gender"),
                    "age": voice.get("age"),
                    "tags": voice.get("tags", []),
                }
            )
        result["doubao_voices"] = doubao_items
    return result


def _build_routed_speech_request(args: dict[str, Any]) -> tuple[SpeechRequest, str]:
    settings = get_settings()
    registry = ModelRegistry(settings.model_registry_path)
    model_id = str(args.get("model") or "").strip()
    if not model_id:
        raise ValueError("缺少必需参数：model。")
    try:
        model = registry.get_model(model_id)
    except KeyError as exc:
        raise ValueError(f"Unknown model: {model_id}") from exc

    text = str(args.get("input") or "")
    if not text.strip():
        raise ValueError("缺少必需参数：input。")

    capabilities = set(model.request_capabilities)
    raw_voice = str(args["voice"]).strip() if args.get("voice") is not None else None
    voice_for_request: str | None = raw_voice or None
    reference_audio: str | None = None
    reference_text: str | None = None
    routing = "direct"

    if model.adapter not in {"doubao_web", "mock"} and voice_for_request:
        if voice_for_request == "default":
            voice_for_request = None
            routing = "built_in_default"
        else:
            stored = find_stored_voice(voice_for_request, settings)
            if stored is None:
                raise ValueError(f"未在本地音色库中找到角色「{voice_for_request}」；请先调用 list_voices 查询。")
            if stored.authorization_status not in {"authorized", "built_in"}:
                raise ValueError(f"音色角色「{stored.name}」尚未获得授权（当前状态：{stored.authorization_status}），拒绝自动合成。")
            if "reference_audio" in capabilities and stored.reference_audio:
                reference_audio = stored.reference_audio
                if "reference_text" in capabilities and stored.reference_text:
                    reference_text = stored.reference_text
                routing = "managed_reference_in_memory"
            if "voice" not in capabilities:
                voice_for_request = None
            else:
                routing = "managed_voice_and_reference" if reference_audio else "managed_voice_id"

    alignment_request: AlignmentRequest | None = None
    if bool(args.get("alignment_enabled", False)):
        alignment_request = AlignmentRequest(
            enabled=True,
            granularity=AlignmentGranularity(str(args.get("alignment_granularity") or "token")),
            language=str(args.get("language") or "zh"),
            wait_for_result=bool(args.get("alignment_wait", False)),
        )

    payload: dict[str, Any] = {
        "model": model.id,
        "input": text,
        "voice": voice_for_request,
        "voice_prompt": args.get("voice_prompt"),
        "reference_audio": reference_audio,
        "reference_text": reference_text,
        "emotion": args.get("emotion"),
        "language": args.get("language"),
        "response_format": str(args.get("response_format") or "wav"),
        "speed": float(args.get("speed", 1.0)),
        "pitch": int(args.get("pitch", 0)),
        "cfg": args.get("cfg"),
        "inference_steps": args.get("inference_steps"),
        "normalize": args.get("normalize"),
        "denoise": args.get("denoise"),
        "alignment": alignment_request,
    }
    return SpeechRequest.model_validate(payload), routing


def _handle_generate_speech(args: dict[str, Any]) -> dict[str, Any]:
    speech_request, routing = _build_routed_speech_request(args)
    if bool(args.get("async_job", False)):
        job = get_job_runner().enqueue(speech_request)
        return {
            "mode": "async_job",
            "job_id": job.id,
            "status": job.status.value,
            "stage": job.stage,
            "voice_routing": routing,
            "poll_url": f"/v1/tts/jobs/{job.id}",
        }
    result = run_tracked_synthesis(speech_request, synthesize_with_registered_adapter)
    payload = result.model_dump(mode="json", exclude_none=True)
    payload["mode"] = "sync"
    payload["voice_routing"] = routing
    return payload


def _handle_get_job_status(args: dict[str, Any]) -> dict[str, Any]:
    kind = str(args.get("kind") or ("recent" if not args.get("job_id") else "speech")).lower()
    job_id = str(args.get("job_id") or "").strip()
    limit = max(1, min(100, int(args.get("limit", 20))))

    if kind == "recent" or not job_id:
        summary = list_tasks()
        tasks = summary.get("tasks", [])[:limit]
        return {
            "kind": "recent",
            "total": len(summary.get("tasks", [])),
            "tasks": [
                task.model_dump(mode="json") if hasattr(task, "model_dump") else task
                for task in tasks
            ],
        }
    if kind == "speech":
        job = get_job_store().get(job_id)
        if job is None:
            raise ValueError(f"Unknown speech job: {job_id}")
        data = job.model_dump(mode="json", exclude_none=True)
        # Never expose managed reference paths stored on the original request.
        req = data.get("request")
        if isinstance(req, dict):
            req.pop("reference_audio", None)
            req.pop("reference_text", None)
        return data
    if kind == "alignment":
        job = get_alignment_store().get(job_id)
        if job is None:
            raise ValueError(f"Unknown alignment job: {job_id}")
        return job.model_dump(mode="json", exclude_none=True)
    if kind == "transcription":
        job = get_transcription_store().get(job_id)
        if job is None:
            raise ValueError(f"Unknown transcription job: {job_id}")
        return job.model_dump(mode="json", exclude_none=True)
    if kind == "enhancement":
        job = get_audio_enhancement_store().get(job_id)
        if job is None:
            raise ValueError(f"Unknown audio enhancement job: {job_id}")
        return job.model_dump(mode="json", exclude_none=True)
    if kind == "separation":
        job = get_audio_separation_store().get(job_id)
        if job is None:
            raise ValueError(f"Unknown audio separation job: {job_id}")
        return job.model_dump(mode="json", exclude_none=True)
    if kind == "provision":
        job = get_provision_store().get(job_id)
        if job is None:
            raise ValueError(f"Unknown provision job: {job_id}")
        return job.model_dump(mode="json", exclude_none=True)
    if kind == "batch_project":
        from tts_api.projects import get_project_store

        clean_id = job_id.removeprefix("project:")
        project = get_project_store().get(clean_id)
        if project is None:
            raise ValueError(f"Unknown batch project: {clean_id}")
        return {
            "id": project.id,
            "title": project.title,
            "model": project.model,
            "project_mode": project.project_mode,
            "status": project.status.value,
            "total_segments": len(project.segments),
            "succeeded_segments": sum(1 for s in project.segments if s.status.value == "succeeded"),
            "failed_segments": sum(1 for s in project.segments if s.status.value == "failed"),
            "pause_reason": project.pause_reason,
            "error": next((s.error for s in project.segments if s.error), None),
        }
    raise ValueError(f"Unsupported task kind: {kind}")


def _handle_get_alignment(args: dict[str, Any]) -> dict[str, Any]:
    alignment_id = str(args.get("alignment_id") or "").strip()
    if not alignment_id:
        raise ValueError("缺少必需参数：alignment_id。")
    job = get_alignment_store().get(alignment_id)
    if job is None:
        raise ValueError(f"Unknown alignment: {alignment_id}")
    return job.model_dump(mode="json", exclude_none=True)


def _handle_transcribe_media(args: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    file_path = str(args.get("file_path") or "").strip()
    input_id = str(args.get("input_id") or "").strip()
    source_file_name = str(args.get("source_file_name") or "").strip()

    if file_path:
        input_id, source_file_name = _stage_local_file(
            file_path,
            settings.transcription_input_dir,
            settings.transcription_max_input_bytes,
        )
    elif not input_id or not source_file_name:
        raise ValueError("请提供 file_path，或同时提供 input_id 与 source_file_name。")

    request = TranscriptionJobRequest(
        input_id=input_id,
        source_file_name=source_file_name,
        backend=TranscriptionBackend(str(args.get("backend") or "qwen3")),
        output_format=TranscriptionOutputFormat(str(args.get("output_format") or "srt")),
        language=str(args.get("language") or "zh"),
    )
    try:
        job = get_transcription_runner().enqueue(request)
    except TranscriptionError as exc:
        raise ValueError(str(exc)) from exc

    wait_seconds = max(0.0, min(300.0, float(args.get("wait_seconds", 0.0))))
    if wait_seconds > 0:
        deadline = time.monotonic() + wait_seconds
        while time.monotonic() < deadline:
            latest = get_transcription_store().get(job.id)
            if latest is not None:
                job = latest
                if job.status.value in {"completed", "failed", "cancelled"}:
                    break
            time.sleep(0.25)

    payload = job.model_dump(mode="json", exclude_none=True)
    if job.status.value == "completed" and job.output_format == TranscriptionOutputFormat.srt:
        try:
            payload["srt"] = generate_srt(job)
        except TranscriptionError:
            pass
    return payload


def _handle_enhance_audio(args: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    file_path = str(args.get("file_path") or "").strip()
    input_id = str(args.get("input_id") or "").strip()
    source_file_name = str(args.get("source_file_name") or "").strip()

    if file_path:
        input_id, source_file_name = _stage_local_file(
            file_path,
            settings.audio_enhancement_input_dir,
            settings.transcription_max_input_bytes,
        )
    elif not input_id or not source_file_name:
        raise ValueError("请提供 file_path，或同时提供 input_id 与 source_file_name。")

    raw_backends = args.get("backends") or ["deepfilternet3"]
    request = AudioEnhancementJobRequest(
        input_id=input_id,
        source_file_name=source_file_name,
        backends=[AudioEnhancementBackend(str(item)) for item in raw_backends],
        preset=AudioEnhancementPreset(str(args.get("preset") or "standard")),
    )
    try:
        job = get_audio_enhancement_runner().enqueue(request)
    except AudioEnhancementError as exc:
        raise ValueError(str(exc)) from exc
    return job.model_dump(mode="json", exclude_none=True)


def _handle_separate_audio(args: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    file_path = str(args.get("file_path") or "").strip()
    input_id = str(args.get("input_id") or "").strip()
    source_file_name = str(args.get("source_file_name") or "").strip()

    if file_path:
        input_id, source_file_name = _stage_local_file(
            file_path,
            separation_paths(settings).inputs,
            settings.transcription_max_input_bytes,
        )
    elif not input_id or not source_file_name:
        raise ValueError("请提供 file_path，或同时提供 input_id 与 source_file_name。")

    request = AudioSeparationJobRequest(
        input_id=input_id,
        source_file_name=source_file_name,
        model=AudioSeparationModel(str(args.get("model") or "mdx-vocals")),
    )
    try:
        job = get_audio_separation_runner().enqueue(request)
    except AudioSeparationError as exc:
        raise ValueError(str(exc)) from exc
    return job.model_dump(mode="json", exclude_none=True)


def _handle_list_installable_models(_args: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    return {
        "environment": detect_provision_environment(settings).model_dump(mode="json"),
        "catalog": [item.model_dump(mode="json") for item in list_provision_catalog(settings)],
        "recent_jobs": [job.model_dump(mode="json", exclude_none=True) for job in get_provision_store(settings).list(limit=10)],
    }


def _handle_install_local_model(args: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    request = ProvisionJobRequest(
        model_id=str(args.get("model_id") or "voxcpm2"),
        mirror=ProvisionMirror(str(args.get("mirror") or "auto")),
        device=ProvisionDevice(str(args.get("device") or "auto")),
        target_dir=args.get("target_dir"),
        activate=bool(args.get("activate", True)),
        run_smoke_test=bool(args.get("run_smoke_test", True)),
    )
    try:
        job = get_provision_runner(settings).enqueue(request)
    except ProvisionError as exc:
        raise ValueError(str(exc)) from exc
    return job.model_dump(mode="json", exclude_none=True)


def _handle_release_model_runtime(args: dict[str, Any]) -> dict[str, Any]:
    from tts_api.adapters.breeze_tts2 import release_breeze_tts2_service
    from tts_api.adapters.indextts2_worker import release_indextts2_worker
    from tts_api.adapters.sensevoice import release_sensevoice_service
    from tts_api.adapters.voxcpm2 import release_voxcpm2_service
    from tts_api.adapters.whispera_streaming import release_whispera_streaming_service
    from tts_api.runtime_memory import release_realtime_asr, release_realtime_runtime_reservation

    model_id = str(args.get("model_id") or "all").strip().lower()
    force = bool(args.get("force", False))
    settings = resolve_runtime_settings(get_settings())
    released: list[str] = []

    if model_id in {"all", "realtime"}:
        if release_whispera_streaming_service(settings):
            released.append("voxcpm2_streaming")
        if release_realtime_asr():
            released.append("realtime_asr")
        release_realtime_runtime_reservation()
    if model_id in {"all", "breeze_tts2"} and release_breeze_tts2_service(settings, force=force):
        released.append("breeze_tts2")
    if model_id in {"all", "voxcpm2"} and release_voxcpm2_service(settings, force=force):
        released.append("voxcpm2")
    if model_id in {"all", "indextts2"} and release_indextts2_worker(settings, force=force):
        released.append("indextts2")
    if model_id in {"all", "sensevoice"} and release_sensevoice_service(settings, force=force):
        released.append("sensevoice")
    return {"model_id": model_id, "released": released, "workers": runtime_workers(settings)}


def _handle_cancel_job(args: dict[str, Any]) -> dict[str, Any]:
    from tts_api.alignment import get_alignment_runner
    from tts_api.projects import get_project_runner

    kind = str(args.get("kind") or "").strip().lower()
    job_id = str(args.get("job_id") or "").strip()
    if not job_id:
        raise ValueError("缺少必需参数：job_id。")
    if kind == "speech":
        return get_job_store().cancel(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "alignment":
        return get_alignment_runner().cancel(job_id, force_running=True).model_dump(mode="json", exclude_none=True)
    if kind == "transcription":
        return get_transcription_runner().cancel(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "enhancement":
        return get_audio_enhancement_runner().cancel(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "separation":
        return get_audio_separation_runner().cancel(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "batch_project":
        clean_id = job_id.removeprefix("project:")
        project = get_project_runner().cancel(clean_id)
        return {"id": project.id, "status": project.status.value}
    raise ValueError(f"Unsupported cancel kind: {kind}")


def _handle_retry_job(args: dict[str, Any]) -> dict[str, Any]:
    from tts_api.alignment import get_alignment_runner
    from tts_api.projects import get_project_runner

    kind = str(args.get("kind") or "").strip().lower()
    job_id = str(args.get("job_id") or "").strip()
    if not job_id:
        raise ValueError("缺少必需参数：job_id。")
    if kind == "speech":
        return get_job_runner().retry(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "alignment":
        return get_alignment_runner().retry(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "transcription":
        return get_transcription_runner().retry(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "enhancement":
        return get_audio_enhancement_runner().retry(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "separation":
        return get_audio_separation_runner().retry(job_id).model_dump(mode="json", exclude_none=True)
    if kind == "batch_project":
        clean_id = job_id.removeprefix("project:")
        project = get_project_runner().enqueue(clean_id)
        return {"id": project.id, "status": project.status.value}
    raise ValueError(f"Unsupported retry kind: {kind}")


def _handle_create_batch_project(args: dict[str, Any]) -> dict[str, Any]:
    from tts_api.projects import get_project_runner, get_project_store
    from tts_api.schemas import BatchProjectCreate, BatchSegmentDraft

    title = str(args.get("title") or "").strip()
    raw_segments = args.get("segments")
    if not title or not isinstance(raw_segments, list) or not raw_segments:
        raise ValueError("必须提供项目标题 title 和至少一条 segments 段落。")

    model = str(args.get("model") or "doubao-web").strip()
    voice_id = str(args.get("voice_id") or "").strip() or None
    reference_audio: str | None = None
    reference_text: str | None = None
    voice: str | None = None
    if voice_id:
        if model == "doubao-web":
            voice = voice_id
        else:
            stored_voice = find_stored_voice(voice_id, get_settings())
            if stored_voice is None:
                raise ValueError(f"找不到已保存的音色：{voice_id}")
            if stored_voice.authorization_status != "authorized":
                raise ValueError("MCP 仅允许使用已授权的本地音色。")
            reference_audio = stored_voice.reference_audio
            reference_text = stored_voice.reference_text

    segments = [
        BatchSegmentDraft(
            text=str(item["text"]).strip(),
            speaker_name=str(item["speaker_name"]).strip() if item.get("speaker_name") else None,
            emotion=str(item["emotion"]).strip() if item.get("emotion") else None,
            pause_after_ms=int(item["pause_after_ms"]) if item.get("pause_after_ms") is not None else None,
        )
        for item in raw_segments
        if isinstance(item, dict) and str(item.get("text") or "").strip()
    ]
    if not segments:
        raise ValueError("有效配音段落不能为空。")

    payload = BatchProjectCreate(
        title=title,
        model=model,
        project_mode=str(args.get("project_mode") or "narration"),
        voice=voice,
        reference_audio=reference_audio,
        reference_text=reference_text,
        response_format=str(args.get("response_format") or ("mp3" if model == "doubao-web" else "wav")),
        speed=float(args.get("speed", 1.0)),
        segments=segments,
    )
    project = get_project_store().create(payload)
    if bool(args.get("auto_start", True)):
        project = get_project_runner().enqueue(project.id)
    return {
        "project_id": project.id,
        "title": project.title,
        "model": project.model,
        "status": project.status.value,
        "segment_count": len(project.segments),
    }


def _handle_merge_batch_project(args: dict[str, Any]) -> dict[str, Any]:
    from tts_api.batch_audio import merge_project_audio
    from tts_api.projects import get_project_store

    project_id = str(args.get("project_id") or "").strip().removeprefix("project:")
    if not project_id:
        raise ValueError("缺少必需参数：project_id。")
    project = get_project_store().get(project_id)
    if project is None:
        raise ValueError(f"找不到批量项目：{project_id}")
    return merge_project_audio(
        project,
        get_settings(),
        pause_ms=int(args.get("pause_ms", 350)),
        normalize_loudness=bool(args.get("normalize_loudness", True)),
        trim_silence=bool(args.get("trim_silence", True)),
        output_format=str(args.get("output_format") or "wav"),
        generate_srt=bool(args.get("generate_srt", True)),
        include_speaker_in_srt=bool(args.get("include_speaker_in_srt", False)),
        chapter_index=int(args["chapter_index"]) if args.get("chapter_index") is not None else None,
        bgm_clip_id=str(args["bgm_clip_id"]).strip() if args.get("bgm_clip_id") else None,
        bgm_volume_db=float(args.get("bgm_volume_db", -12.0)),
        bgm_ducking_enabled=bool(args.get("bgm_ducking_enabled", True)),
        bgm_ducking_db=float(args.get("bgm_ducking_db", 10.0)),
    )


def _handle_clean_voice_sample(args: dict[str, Any]) -> dict[str, Any]:
    from tts_api.schemas import VoiceInfo
    from tts_api.vocal_cleaner import clean_vocal_sample
    from tts_api.voice_quality import inspect_voice_quality

    raw_path = str(args.get("file_path") or "").strip()
    if not raw_path:
        raise ValueError("缺少必需参数：file_path。")
    path = Path(raw_path).expanduser().resolve()
    if not path.is_file():
        raise ValueError("指定的音频文件不存在。")
    settings = get_settings()
    probe_voice = VoiceInfo(
        id="mcp-sample-probe",
        name=path.stem,
        reference_audio=str(path),
        authorization_status="authorized",
    )
    quality = inspect_voice_quality(probe_voice).model_dump(mode="json")
    result: dict[str, Any] = {"file_path": str(path), "quality": quality}
    if bool(args.get("run_clean", False)):
        cleaned = clean_vocal_sample(
            path,
            settings=settings,
            separation_model=AudioSeparationModel(str(args.get("separation_model") or "mdx-vocals")),
        )
        result["cleaned"] = cleaned.model_dump(mode="json")
    return result


def _handle_list_bgm_clips(args: dict[str, Any]) -> dict[str, Any]:
    from tts_api.routes.bgm import list_bgm_clips

    query = str(args.get("query") or "").strip().lower()
    limit = max(1, min(100, int(args.get("limit", 30))))
    clips = list_bgm_clips().clips
    if query:
        clips = [
            c
            for c in clips
            if query in c.name.lower()
            or query in (c.source_name or "").lower()
            or any(query in t.lower() for t in c.tags)
        ]
    return {
        "total": len(clips),
        "clips": [c.model_dump(mode="json", exclude_none=True) for c in clips[:limit]],
    }


def _handle_mix_audio_with_bgm(args: dict[str, Any]) -> dict[str, Any]:
    from tts_api.bgm_mixer import mix_voice_with_bgm, resolve_bgm_clip_record, resolve_voice_audio_source

    settings = get_settings()
    bgm_clip_id = str(args.get("bgm_clip_id") or "").strip()
    voice_path = resolve_voice_audio_source(
        settings,
        voice_audio_url=str(args.get("voice_audio_url") or "") or None,
        voice_file_path=str(args.get("voice_file_path") or "") or None,
    )
    clip = resolve_bgm_clip_record(bgm_clip_id, settings)
    return mix_voice_with_bgm(
        voice_path=voice_path,
        bgm_path=Path(str(clip["file_path"])),
        settings=settings,
        output_format=str(args.get("output_format") or "wav"),
        title_hint=str(args.get("title_hint") or f"{clip.get('name', '配乐')}-混音"),
        bgm_volume_db=float(args.get("bgm_volume_db", -12.0)),
        ducking_enabled=bool(args.get("ducking_enabled", True)),
        ducking_db=float(args.get("ducking_db", 10.0)),
        fade_in_ms=int(args.get("fade_in_ms", 600)),
        fade_out_ms=int(args.get("fade_out_ms", 1000)),
        bgm_trim_start_seconds=clip.get("source_trim_start_seconds"),
        bgm_trim_end_seconds=clip.get("source_trim_end_seconds"),
        loop_bgm=True,
    )


TOOL_HANDLERS = {
    "check_health": _handle_check_health,
    "list_models": _handle_list_models,
    "list_voices": _handle_list_voices,
    "generate_speech": _handle_generate_speech,
    "get_job_status": _handle_get_job_status,
    "get_alignment": _handle_get_alignment,
    "transcribe_media": _handle_transcribe_media,
    "enhance_audio": _handle_enhance_audio,
    "separate_audio": _handle_separate_audio,
    "list_installable_models": _handle_list_installable_models,
    "install_local_model": _handle_install_local_model,
    "release_model_runtime": _handle_release_model_runtime,
    "cancel_job": _handle_cancel_job,
    "retry_job": _handle_retry_job,
    "create_batch_project": _handle_create_batch_project,
    "merge_batch_project": _handle_merge_batch_project,
    "clean_voice_sample": _handle_clean_voice_sample,
    "list_bgm_clips": _handle_list_bgm_clips,
    "mix_audio_with_bgm": _handle_mix_audio_with_bgm,
}


def _read_resource(uri: str) -> dict[str, Any]:
    if uri == "opentts://status":
        data = _handle_check_health({})
    elif uri == "opentts://models":
        data = _handle_list_models({})
    elif uri == "opentts://voices":
        data = _handle_list_voices({"provider": "all", "only_authorized": True})
    else:
        raise KeyError(f"Unknown resource URI: {uri}")
    return {
        "contents": [
            {
                "uri": uri,
                "mimeType": "application/json",
                "text": json.dumps(data, ensure_ascii=False, indent=2),
            }
        ]
    }


def _jsonrpc_result(request_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _jsonrpc_error(request_id: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    return {"jsonrpc": "2.0", "id": request_id, "error": error}


def _dispatch_jsonrpc(message: Any) -> tuple[dict[str, Any] | None, str | None]:
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
        return _jsonrpc_error(None, -32600, "Invalid JSON-RPC 2.0 request."), None

    method = message["method"]
    params = message.get("params") if isinstance(message.get("params"), dict) else {}
    has_id = "id" in message
    request_id = message.get("id")

    if method.startswith("notifications/"):
        return None, None
    if not has_id:
        return None, None

    if method == "initialize":
        requested_version = str(params.get("protocolVersion") or "")
        protocol_version = requested_version if requested_version in SUPPORTED_PROTOCOL_VERSIONS else DEFAULT_PROTOCOL_VERSION
        session_id = uuid4().hex
        return (
            _jsonrpc_result(
                request_id,
                {
                    "protocolVersion": protocol_version,
                    "capabilities": {
                        "tools": {"listChanged": False},
                        "resources": {"listChanged": False},
                    },
                    "serverInfo": {
                        "name": "open-tts-studio",
                        "version": get_app_version(),
                    },
                    "instructions": SERVER_INSTRUCTIONS,
                },
            ),
            session_id,
        )

    if method == "ping":
        return _jsonrpc_result(request_id, {}), None

    if method == "tools/list":
        return _jsonrpc_result(request_id, {"tools": TOOL_DEFINITIONS}), None

    if method == "tools/call":
        tool_name = str(params.get("name") or "").strip()
        arguments = params.get("arguments")
        if arguments is None:
            arguments = {}
        if not isinstance(arguments, dict):
            return _jsonrpc_error(request_id, -32602, "Tool arguments must be a JSON object."), None
        handler = TOOL_HANDLERS.get(tool_name)
        if handler is None:
            return _jsonrpc_error(request_id, -32602, f"Unknown MCP tool: {tool_name}"), None
        try:
            payload = handler(arguments)
            return (
                _jsonrpc_result(
                    request_id,
                    {
                        "content": [
                            {
                                "type": "text",
                                "text": json.dumps(payload, ensure_ascii=False, indent=2),
                            }
                        ],
                        "structuredContent": payload,
                        "isError": False,
                    },
                ),
                None,
            )
        except HTTPException as exc:
            detail = exc.detail if isinstance(exc.detail, str) else json.dumps(exc.detail, ensure_ascii=False)
            return (
                _jsonrpc_result(
                    request_id,
                    {
                        "content": [{"type": "text", "text": detail}],
                        "isError": True,
                    },
                ),
                None,
            )
        except Exception as exc:
            return (
                _jsonrpc_result(
                    request_id,
                    {
                        "content": [{"type": "text", "text": str(exc) or "MCP 工具执行失败。"}],
                        "isError": True,
                    },
                ),
                None,
            )

    if method == "resources/list":
        return _jsonrpc_result(request_id, {"resources": RESOURCE_DEFINITIONS}), None

    if method == "resources/read":
        uri = str(params.get("uri") or "").strip()
        if not uri:
            return _jsonrpc_error(request_id, -32602, "Missing required parameter: uri"), None
        try:
            return _jsonrpc_result(request_id, _read_resource(uri)), None
        except KeyError as exc:
            return _jsonrpc_error(request_id, -32002, str(exc)), None

    return _jsonrpc_error(request_id, -32601, f"Method not found: {method}"), None


@router.get("/mcp")
@router.get("/mcp/")
def mcp_discovery() -> dict[str, Any]:
    return {
        "server": "open-tts-studio",
        "version": get_app_version(),
        "transport": "streamable-http",
        "endpoint": "/mcp/",
        "protocolVersions": list(SUPPORTED_PROTOCOL_VERSIONS),
        "tools": [tool["name"] for tool in TOOL_DEFINITIONS],
        "resources": [resource["uri"] for resource in RESOURCE_DEFINITIONS],
    }


@router.post("/mcp")
@router.post("/mcp/")
async def mcp_rpc(request: Request) -> Response:
    try:
        payload = await request.json()
    except Exception:
        return JSONResponse(
            status_code=400,
            content=_jsonrpc_error(None, -32700, "Parse error: invalid JSON payload."),
        )

    headers: dict[str, str] = {}
    if isinstance(payload, list):
        if not payload:
            return JSONResponse(
                status_code=400,
                content=_jsonrpc_error(None, -32600, "Invalid empty JSON-RPC batch."),
            )
        responses = []
        for item in payload:
            result, session_id = await run_in_threadpool(_dispatch_jsonrpc, item)
            if session_id:
                headers["Mcp-Session-Id"] = session_id
            if result is not None:
                responses.append(result)
        if not responses:
            return Response(status_code=202, headers=headers)
        return JSONResponse(content=responses, headers=headers)

    result, session_id = await run_in_threadpool(_dispatch_jsonrpc, payload)
    if session_id:
        headers["Mcp-Session-Id"] = session_id
    if result is None:
        return Response(status_code=202, headers=headers)
    return JSONResponse(content=result, headers=headers)


@router.delete("/mcp")
@router.delete("/mcp/")
def mcp_close_session() -> Response:
    return Response(status_code=204)
