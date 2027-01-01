"""Cross-environment local model provisioner for OpenTTS Studio.

Allows a fresh Windows workstation to go from zero local weights to verified
local TTS synthesis in one click (or one CLI/MCP command):

1. Probes NVIDIA GPU / driver CUDA version, ``uv`` availability, and free disk
   space under ``model_store_root``.
2. Provisions an isolated per-engine ``.venv`` (preferring ``uv`` with
   standalone Python download, falling back to the current Python runtime).
3. Installs CUDA-matched PyTorch + official engine packages using China-friendly
   mirrors when requested.
4. Downloads official weights via ModelScope (default in China) or HF-Mirror /
   HuggingFace with resume support, validates ``config.json`` + weight files,
   and writes an ``opentts-managed.json`` manifest.
5. Registers and activates the model package, and optionally runs a short
   end-to-end smoke synthesis test to confirm real WAV output.

Existing legacy lazy-pack directories (such as frozen ``MWAI/`` VoxCPM2 packs)
are never overwritten or modified.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import StrEnum
import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from typing import Any, Callable, Literal
from uuid import uuid4

from pydantic import BaseModel, Field

from tts_api.adapters.breeze_tts2 import BreezeTts2Adapter
from tts_api.adapters.indextts2 import IndexTts2Adapter
from tts_api.adapters.voxcpm2 import VoxCpm2Adapter
from tts_api.audio import write_sine_wav
from tts_api.config import (
    Settings,
    get_settings,
    resolve_deepfilternet3_native,
    save_user_settings,
)
from tts_api.model_health import check_model_instance
from tts_api.model_instances import (
    ModelInstanceStatus,
    append_health_history,
    get_model_instance,
    persist_model_instance,
)
from tts_api.model_layouts import (
    BREEZE_TTS2_SOURCE_REVISION,
    BREEZE_TTS2_VERIFIED_WEIGHT_DIGESTS,
    BREEZE_TTS2_WEIGHTS_REVISION,
    INDEXTTS2_V25_CHECKPOINTS,
    has_breeze_tts2_source,
    resolve_breeze_tts2_layout,
    resolve_indextts2_layout,
    resolve_voxcpm2_layout,
    verify_breeze_tts2_weight_digests,
)
from tts_api.model_packages import ModelPackageCreate, get_model_package_store
from tts_api.qwen_runtime import cuda_runtime_ready
from tts_api.runtime_memory import (
    local_gpu_generation_lock,
    release_conflicting_runtimes,
    resolve_runtime_settings,
)
from tts_api.schemas import SpeechRequest, SpeechResult, TaskEvent, utc_now


MAX_STORED_PROVISION_JOBS = 100
_DRIVE_PATH_RE = re.compile(r"[A-Za-z]:[\\/][^\s]+")
_CUDA_VERSION_RE = re.compile(r"CUDA(?:\s+UMD)?\s+Version:\s*(\d+)\.(\d+)", re.IGNORECASE)
_ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
_WEIGHT_SUFFIXES = {".safetensors", ".bin", ".pt", ".pth", ".ckpt", ".onnx"}
_TUNA_PYPI_URL = "https://pypi.tuna.tsinghua.edu.cn/simple"
_HF_MIRROR_URL = "https://hf-mirror.com"
_CHINA_PYTORCH_WHEEL_BASES = (
    "https://mirrors.nju.edu.cn/pytorch/whl",
    "https://mirror.sjtu.edu.cn/pytorch-wheels",
)
_OFFICIAL_PYTORCH_WHEEL_BASE = "https://download.pytorch.org/whl"


def _torch_wheel_candidates(torch_index: str, use_china_mirror: bool) -> list[str]:
    candidates: list[str] = []
    if use_china_mirror:
        for base in _CHINA_PYTORCH_WHEEL_BASES:
            candidates.append(f"{base}/{torch_index}")
    candidates.append(f"{_OFFICIAL_PYTORCH_WHEEL_BASE}/{torch_index}")
    return candidates


class ProvisionMirror(StrEnum):
    auto = "auto"
    modelscope = "modelscope"
    hf_mirror = "hf_mirror"
    huggingface = "huggingface"


class ProvisionDevice(StrEnum):
    auto = "auto"
    cuda = "cuda"
    cpu = "cpu"


class ProvisionJobStatus(StrEnum):
    queued = "queued"
    running = "running"
    completed = "completed"
    failed = "failed"
    cancelled = "cancelled"


class ProvisionEnvironment(BaseModel):
    os_name: str
    python_executable: str
    python_version: str
    uv_available: bool = False
    uv_path: str | None = None
    nvidia_gpu_detected: bool = False
    gpu_name: str | None = None
    gpu_vram_mb: int | None = None
    driver_version: str | None = None
    cuda_version: str | None = None
    recommended_torch_index: str = "cpu"
    model_store_root: str
    free_disk_gb: float | None = None
    warnings: list[str] = Field(default_factory=list)


ProvisionCategory = Literal["tts", "asr", "enhancement", "separation"]

_DEEPFILTERNET3_WIN_EXE_SHA256 = "75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915"
_DEEPFILTERNET3_ONNX_TAR_SHA256 = "c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616"
_DEEPFILTERNET3_WIN_EXE_URL = (
    "https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe"
)
_DEEPFILTERNET3_ONNX_RAW_URL = (
    "https://raw.githubusercontent.com/Rikorose/DeepFilterNet/main/models/DeepFilterNet3_onnx.tar.gz"
)
_DEEPFILTERNET3_ONNX_GITHUB_URL = (
    "https://github.com/Rikorose/DeepFilterNet/raw/main/models/DeepFilterNet3_onnx.tar.gz"
)
_UVR_MDX_VOC_FT_URL = (
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx"
)
_UVR_MDX_KARA_2_URL = (
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR_MDXNET_KARA_2.onnx"
)
_UVR_MDX23C_HQ_URL = (
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/MDX23C-8KFFT-InstVoc_HQ.ckpt"
)
_UVR_MDX_MODEL_DATA_URL = (
    "https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/model_data.json"
)
_UVR_MDX23C_YAML_URL = (
    "https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/mdx_c_configs/model_2_stem_full_band_8k.yaml"
)
_CAPSWRITER_RELEASE_URL = (
    "https://github.com/HaujetZhao/CapsWriter-Offline/releases/download/v2.6/CapsWriter-Offline-20260914.zip"
)
_CAPSWRITER_QWEN3_ASR_URL = (
    "https://github.com/HaujetZhao/CapsWriter-Offline/releases/download/models/Qwen3-ASR-1.7B-q5_k.zip"
)
_CAPSWRITER_QWEN3_ALIGNER_URL = (
    "https://github.com/HaujetZhao/CapsWriter-Offline/releases/download/models/Qwen3-ForcedAligner-0.6B.zip"
)
_QWEN_LLAMA_CUDA_RELEASE = "b7798"
_QWEN_CUDA_LLAMA_URL = (
    "https://github.com/ggml-org/llama.cpp/releases/download/b7798/llama-b7798-bin-win-cuda-12.4-x64.zip"
)
_QWEN_CUDA_LLAMA_SHA256 = "54eabd5496239e89ebe48ed52ae3b6ee5b41ae9d313c3391c56bfa3c279620f0"
_QWEN_CUDA_CUDART_URL = (
    "https://github.com/ggml-org/llama.cpp/releases/download/b7798/cudart-llama-bin-win-cuda-12.4-x64.zip"
)
_QWEN_CUDA_CUDART_SHA256 = "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6"
_QWEN_CUDA_ORT_VERSION = "1.24.4"
_QWEN_CUDA_PYTHON_PACKAGES = (
    "nvidia-cublas-cu12",
    "nvidia-cuda-nvrtc-cu12",
    "nvidia-cuda-runtime-cu12==12.4.127",
    "nvidia-cudnn-cu12==9.11.1.4",
    "nvidia-cufft-cu12",
    "nvidia-curand-cu12",
    "nvidia-cusolver-cu12",
    "nvidia-cusparse-cu12",
    "nvidia-nvjitlink-cu12",
)


def _github_mirror_urls(official_url: str, *extra_official_urls: str) -> tuple[str, ...]:
    urls: list[str] = [
        f"https://ghfast.top/{official_url}",
        f"https://gh-proxy.com/{official_url}",
        official_url,
    ]
    for extra in extra_official_urls:
        if extra not in urls:
            urls.append(extra)
    return tuple(urls)


@dataclass(frozen=True)
class DirectDownloadSpec:
    rel_path: str
    urls: tuple[str, ...]
    sha256: str | None = None
    min_bytes: int = 1
    extract_zip: bool = False
    zip_members: tuple[str, ...] = ()
    extract_subdir: str | None = None
    strip_top_dir: bool = True
    marker_relpaths: tuple[str, ...] = ()
    target_base: Literal["target_dir", "model_store_root"] = "target_dir"


class ProvisionCatalogItem(BaseModel):
    model_id: str
    display_name: str
    description: str
    installable: bool
    phase: str
    strategy: str
    category: ProvisionCategory = "tts"
    bundled: bool = False
    installed: bool = False
    ready: bool = False
    missing_items: list[str] = Field(default_factory=list)
    target_dir: str | None = None
    python_version: str | None = None
    recommended_vram_gb: int = 0
    estimated_disk_gb: float = 0.0
    installed_size_bytes: int | None = None
    cache_size_bytes: int | None = None
    modelscope_repo: str | None = None
    huggingface_repo: str | None = None
    default_target_dir: str | None = None
    current_layout_mode: str = "missing"
    instance_status: str = "missing"
    legacy_pack_protected: bool = False
    requires_cuda: bool = False
    note: str | None = None


class ProvisionJobRequest(BaseModel):
    model_id: str = Field(min_length=1, max_length=80)
    mirror: ProvisionMirror = ProvisionMirror.auto
    device: ProvisionDevice = ProvisionDevice.auto
    target_dir: str | None = Field(default=None, max_length=1000)
    activate: bool = True
    run_smoke_test: bool = True


class ProvisionJobInfo(BaseModel):
    id: str
    model_id: str
    display_name: str
    status: ProvisionJobStatus
    stage: str = "queued"
    progress_percent: int = Field(default=0, ge=0, le=100)
    mirror: ProvisionMirror
    device: ProvisionDevice
    target_dir: str
    activate: bool = True
    run_smoke_test: bool = True
    torch_index: str | None = None
    log_file: str | None = None
    recent_logs: list[str] = Field(default_factory=list)
    events: list[TaskEvent] = Field(default_factory=list)
    smoke_test_audio_url: str | None = None
    smoke_test_duration_seconds: float | None = None
    error: str | None = None
    created_at: datetime = Field(default_factory=utc_now)
    started_at: datetime | None = None
    completed_at: datetime | None = None
    retry_of: str | None = None


@dataclass(frozen=True)
class ProvisionRecipe:
    model_id: str
    display_name: str
    description: str
    installable: bool
    phase: str
    strategy: str
    python_version: str | None
    recommended_vram_gb: int
    estimated_disk_gb: float
    default_folder_name: str
    managed_fallback_folder_name: str
    category: ProvisionCategory = "tts"
    bundled: bool = False
    runtime_subdir: str | None = None
    install_pytorch: bool = True
    direct_downloads: tuple[DirectDownloadSpec, ...] = ()
    cuda_pip_packages: tuple[str, ...] = ()
    cpu_pip_packages: tuple[str, ...] = ()
    smoke_import_modules: tuple[str, ...] = ()
    required_checkpoint_globs: tuple[str, ...] = ()
    supports_qwen_cuda_overlay: bool = False
    modelscope_repo: str | None = None
    huggingface_repo: str | None = None
    source_subdir: str | None = None
    source_marker: str | None = None
    source_archive_urls: tuple[str, ...] = ()
    default_prompt_relpath: str | None = None
    default_prompt_urls: tuple[str, ...] = ()
    weights_subdir: str = "weights"
    required_checkpoint_files: tuple[str, ...] = ()
    aux_hf_cache_subdir: str | None = None
    aux_hf_files: tuple[tuple[str, str | None], ...] = ()
    # Flat-directory offline assets: (rel_path, modelscope_repo, hf_repo, remote_filename_or_None)
    aux_flat_assets: tuple[tuple[str, str | None, str, str | None], ...] = ()
    pip_packages: tuple[str, ...] = ()
    windows_cuda_optional_packages: tuple[str, ...] = ()
    requires_cuda: bool = False
    min_cuda_version: tuple[int, int] | None = None
    required_torch_index: str | None = None
    torch_packages: tuple[str, ...] = ("torch", "torchaudio")
    pin_torch_in_dependencies: bool = False
    source_revision: str | None = None
    weights_revision: str | None = None
    verified_weight_digests: tuple[tuple[str, int, str], ...] = ()
    smoke_test_text: str = "你好，这是 OpenTTS Studio 本地语音合成自检。"
    smoke_test_voice_prompt: str = "年轻女性，声音清晰自然，语速适中。"
    note: str | None = None


PROVISION_RECIPES: dict[str, ProvisionRecipe] = {
    "voxcpm2": ProvisionRecipe(
        model_id="voxcpm2",
        display_name="VoxCPM2",
        description="官方 OpenBMB/VoxCPM2（48kHz 原生，支持音色设计、可控克隆与极致克隆），自动隔离 .venv 并通过内置服务运行，无需第三方懒人包。",
        installable=True,
        phase="Phase A",
        strategy="managed_venv",
        python_version="3.11",
        recommended_vram_gb=8,
        estimated_disk_gb=8.5,
        default_folder_name="VoxCPM2",
        managed_fallback_folder_name="VoxCPM2-managed",
        modelscope_repo="OpenBMB/VoxCPM2",
        huggingface_repo="openbmb/VoxCPM2",
        weights_subdir="weights/openbmb__VoxCPM2",
        pip_packages=(
            "voxcpm>=2.0.0",
            "fastapi>=0.115.0",
            "uvicorn>=0.30.0",
            "python-multipart>=0.0.20",
            "soundfile>=0.12.1",
            "modelscope>=1.20.0",
            "huggingface-hub>=0.25.0",
        ),
        windows_cuda_optional_packages=("triton-windows>=3.2,<3.3",),
        note="国内推荐选“自动（ModelScope 优先）”或“ModelScope”；Windows NVIDIA 显卡会自动尝试安装 triton-windows 以开启 2.6~4.5 倍编译加速；若已有旧版 MWAI 懒人包，会自动装到 VoxCPM2-managed 避免覆盖。",
    ),
    "indextts2": ProvisionRecipe(
        model_id="indextts2",
        display_name="IndexTTS2 (2.5)",
        description="官方 Bilibili IndexTTS-2.5（支持中/英/日/西/阿 5 语种、多音字发音标注、原生语速与情绪文本控制，同时向下兼容旧版 2.0 懒人包），自动建 Python 3.10 隔离 .venv 并配齐 3 组离线辅助权重。",
        installable=True,
        phase="Phase B",
        strategy="managed_venv",
        python_version="3.10",
        recommended_vram_gb=8,
        estimated_disk_gb=11.0,
        default_folder_name="IndexTTS2",
        managed_fallback_folder_name="IndexTTS2-managed",
        modelscope_repo="IndexTeam/IndexTTS-2.5",
        huggingface_repo="IndexTeam/IndexTTS-2.5",
        source_subdir="Index-TTS",
        source_marker="indextts/infer_v2_5.py",
        source_archive_urls=(
            "https://ghfast.top/https://github.com/index-tts/index-tts/archive/refs/heads/main.zip",
            "https://gh-proxy.com/https://github.com/index-tts/index-tts/archive/refs/heads/main.zip",
            "https://github.com/index-tts/index-tts/archive/refs/heads/main.zip",
        ),
        default_prompt_relpath="Index-TTS/examples/voice_01.wav",
        default_prompt_urls=(
            "https://hf-mirror.com/spaces/IndexTeam/IndexTTS-2-Demo/resolve/main/examples/voice_01.wav",
            "https://huggingface.co/spaces/IndexTeam/IndexTTS-2-Demo/resolve/main/examples/voice_01.wav",
        ),
        weights_subdir="Index-TTS/checkpoints",
        required_checkpoint_files=INDEXTTS2_V25_CHECKPOINTS,
        aux_hf_cache_subdir="Index-TTS/checkpoints/hf_cache",
        aux_flat_assets=(
            ("w2v-bert-2.0", "AI-ModelScope/w2v-bert-2.0", "facebook/w2v-bert-2.0", None),
            ("campplus_cn_common.bin", "iic/speech_campplus_sv_zh-cn_16k-common", "funasr/campplus", "campplus_cn_common.bin"),
            ("bigvgan/config.json", None, "nvidia/bigvgan_v2_22khz_80band_256x", "config.json"),
            ("bigvgan/bigvgan_generator.pt", None, "nvidia/bigvgan_v2_22khz_80band_256x", "bigvgan_generator.pt"),
        ),
        pip_packages=(
            "accelerate==1.8.1",
            "cn2an==0.5.22",
            "descript-audiotools==0.7.2",
            "einops>=0.8.1",
            "ffmpeg-python==0.2.0",
            "fugashi[unidic-lite]>=1.2.0",
            "g2p-en==2.1.0",
            "jieba==0.42.1",
            "json5==0.10.0",
            "librosa==0.10.2.post1",
            "matplotlib==3.10.0",
            "modelscope>=1.27.0",
            "huggingface-hub>=0.25.0",
            "munch==4.0.0",
            "ninja>=1.11.1",
            "numba==0.63.0",
            "numpy==2.2.6",
            "omegaconf>=2.3.0",
            "openai-whisper>=20231117",
            "opencv-python>=4.10.0.84",
            "pandas==2.3.2",
            "requests>=2.28",
            "safetensors>=0.5.2",
            "sentencepiece>=0.2.1",
            "soundfile>=0.12.1",
            "textstat>=0.7.10",
            "tiktoken>=0.7.0",
            "tokenizers==0.21.0",
            "tqdm>=4.67.1",
            "transformers==4.52.1",
            "wetext>=0.0.9",
        ),
        note="国内推荐选“自动”（主权重与 w2v-bert/campplus 优先走 ModelScope）；若已有旧版 2.0 WPy64-310110 懒人包，会自动装到 IndexTTS2-managed 避免覆盖。",
    ),
    "breeze_tts2": ProvisionRecipe(
        model_id="breeze_tts2",
        display_name="Breeze TTS 2",
        description="官方 BreezeBlue/Breeze-TTS-2（24kHz 中英双语，支持音色设计、可控克隆/Voice Direction、极致克隆与 [笑]/(laugh) 副语言标签；12GB 显卡默认自动启用 SDPA + 纯 CUDA Graph 加速，异常时自动回退 eager），自动建 Python 3.12 隔离 .venv 并拉取锁定修订源码与权重。",
        installable=True,
        phase="Breeze 2.0",
        strategy="managed_venv",
        python_version="3.12",
        recommended_vram_gb=12,
        estimated_disk_gb=16.0,
        default_folder_name="Breeze-TTS-2",
        managed_fallback_folder_name="Breeze-TTS-2-managed",
        modelscope_repo="BreezeBlue/Breeze-TTS-2",
        huggingface_repo="BreezeBlue/Breeze-TTS-2",
        source_subdir="repo",
        source_marker="breeze_infer/runtime.py",
        source_archive_urls=(
            f"https://ghfast.top/https://github.com/breezeblue-ai/breeze-tts/archive/{BREEZE_TTS2_SOURCE_REVISION}.zip",
            f"https://gh-proxy.com/https://github.com/breezeblue-ai/breeze-tts/archive/{BREEZE_TTS2_SOURCE_REVISION}.zip",
            f"https://github.com/breezeblue-ai/breeze-tts/archive/{BREEZE_TTS2_SOURCE_REVISION}.zip",
        ),
        weights_subdir="weights",
        requires_cuda=True,
        min_cuda_version=(12, 8),
        required_torch_index="cu128",
        torch_packages=("torch==2.9.1+cu128", "torchaudio==2.9.1+cu128"),
        pin_torch_in_dependencies=True,
        source_revision=BREEZE_TTS2_SOURCE_REVISION,
        weights_revision=BREEZE_TTS2_WEIGHTS_REVISION,
        verified_weight_digests=BREEZE_TTS2_VERIFIED_WEIGHT_DIGESTS,
        pip_packages=(
            "qwen-tts==0.1.1",
            "transformers==4.57.3",
            "huggingface-hub>=0.34",
            "numpy>=2.0",
            "soundfile>=0.13",
            "fastapi>=0.115.0",
            "uvicorn>=0.30.0",
            "python-multipart>=0.0.20",
            "modelscope>=1.20.0",
        ),
        smoke_test_text="你好，[笑] 这是 OpenTTS Studio 的 Breeze 语音合成自检。",
        smoke_test_voice_prompt="年轻女性，声音清亮温柔，普通话自然清晰，语速适中。",
        note="需要支持 CUDA 12.8+ 与原生 BF16 的 NVIDIA 显卡（建议 ≥12 GB 显存，不支持 CPU）；权重遵循 BreezeBlue 非商用研究许可。",
    ),
    "deepfilternet3": ProvisionRecipe(
        model_id="deepfilternet3",
        display_name="DeepFilterNet3（原生轻量降噪）",
        description="官方 Rikorose/DeepFilterNet v0.5.6 Windows 原生二进制 + ONNX 权重（约 33.3 MB），免 Python/PyTorch、零显存占用，随软件默认自带，也可单独安装或修复到托管模型目录。",
        installable=True,
        phase="Audio Tools",
        strategy="native_binary",
        category="enhancement",
        bundled=True,
        python_version=None,
        install_pytorch=False,
        recommended_vram_gb=0,
        estimated_disk_gb=0.05,
        default_folder_name="DeepFilterNet3",
        managed_fallback_folder_name="DeepFilterNet3",
        weights_subdir=".",
        required_checkpoint_files=("deep-filter.exe" if os.name == "nt" else "deep-filter", "DeepFilterNet3_onnx.tar.gz"),
        direct_downloads=(
            DirectDownloadSpec(
                rel_path="deep-filter.exe" if os.name == "nt" else "deep-filter",
                urls=_github_mirror_urls(_DEEPFILTERNET3_WIN_EXE_URL),
                sha256=_DEEPFILTERNET3_WIN_EXE_SHA256 if os.name == "nt" else None,
                min_bytes=20_000_000,
            ),
            DirectDownloadSpec(
                rel_path="DeepFilterNet3_onnx.tar.gz",
                urls=_github_mirror_urls(_DEEPFILTERNET3_ONNX_RAW_URL, _DEEPFILTERNET3_ONNX_GITHUB_URL),
                sha256=_DEEPFILTERNET3_ONNX_TAR_SHA256,
                min_bytes=5_000_000,
            ),
        ),
        note="随桌面安装包自带开箱即用；CPU 原生实时降噪，不占显存，不驱逐已加载的本地 TTS 模型。",
    ),
    "mossformer2_se_48k": ProvisionRecipe(
        model_id="mossformer2_se_48k",
        display_name="MossFormer2_SE_48K（高保真降噪）",
        description="阿里达摩院 ClearerVoice-Studio 48kHz 语音增强模型，擅长强降噪与去混响，自动建立共享 audio-enhancement-runtime 并拉取官方权重。",
        installable=True,
        phase="Audio Tools",
        strategy="managed_venv",
        category="enhancement",
        python_version="3.11",
        runtime_subdir="audio-enhancement-runtime",
        install_pytorch=True,
        recommended_vram_gb=4,
        estimated_disk_gb=4.0,
        default_folder_name="MossFormer2-SE-48K",
        managed_fallback_folder_name="MossFormer2-SE-48K",
        modelscope_repo="alibabasglab/MossFormer2_SE_48K",
        huggingface_repo="alibabasglab/MossFormer2_SE_48K",
        weights_subdir=".",
        required_checkpoint_files=("last_best_checkpoint", "last_best_checkpoint.pt"),
        pip_packages=(
            "clearvoice>=0.1.0",
            "soundfile>=0.12.1",
            "librosa>=0.10.0",
            "modelscope>=1.20.0",
            "huggingface-hub>=0.25.0",
        ),
        smoke_import_modules=("clearvoice", "torch", "soundfile"),
        note="与 DeepFilterNet3 互补：强混响或复杂底噪素材推荐使用 MossFormer2_SE_48K，支持 NVIDIA CUDA 与 CPU。",
    ),
    "sensevoice": ProvisionRecipe(
        model_id="sensevoice",
        display_name="SenseVoiceSmall（轻量语音转写）",
        description="官方 FunAudioLLM/SenseVoiceSmall 独立本地转写服务，支持中/英/粤/日/韩极速转写与参考音频文本识别，自动建立 SenseVoiceSmall/runtime 并下载权重。",
        installable=True,
        phase="Audio Tools",
        strategy="managed_venv",
        category="asr",
        python_version="3.12",
        runtime_subdir="SenseVoiceSmall/runtime",
        install_pytorch=True,
        recommended_vram_gb=2,
        estimated_disk_gb=4.5,
        default_folder_name="SenseVoiceSmall",
        managed_fallback_folder_name="SenseVoiceSmall",
        modelscope_repo="iic/SenseVoiceSmall",
        huggingface_repo="FunAudioLLM/SenseVoiceSmall",
        weights_subdir=".",
        required_checkpoint_files=("model.pt", "config.yaml", "tokens.json"),
        pip_packages=(
            "funasr>=1.1.0",
            "fastapi>=0.115.0",
            "uvicorn>=0.30.0",
            "python-multipart>=0.0.20",
            "modelscope>=1.20.0",
            "huggingface-hub>=0.25.0",
            "soundfile>=0.12.1",
            "numpy>=1.26.0",
        ),
        smoke_import_modules=("funasr", "fastapi", "uvicorn", "torch"),
        note="国内推荐选“自动”优先从 ModelScope（iic/SenseVoiceSmall）拉取；适合上传音视频快速转 TXT 与参考音频识别。",
    ),
    "qwen3_asr": ProvisionRecipe(
        model_id="qwen3_asr",
        display_name="Qwen3-ASR-1.7B（高精度转写）",
        description="基于 CapsWriter-Offline 官方发布包的 Qwen3-ASR-1.7B ONNX + GGUF 混合推理转写引擎，准确率高；自动准备 CapsWriter-Offline 引擎、共享 Qwen3-runtime 与可选 NVIDIA CUDA 12.4 加速覆盖层。",
        installable=True,
        phase="Audio Tools",
        strategy="managed_venv",
        category="asr",
        python_version="3.12",
        runtime_subdir="Qwen3-runtime",
        install_pytorch=False,
        recommended_vram_gb=4,
        estimated_disk_gb=2.6,
        default_folder_name="Qwen3-ASR-1.7B",
        managed_fallback_folder_name="Qwen3-ASR-1.7B",
        weights_subdir=".",
        required_checkpoint_globs=(
            "qwen3_asr_encoder_frontend*.onnx",
            "qwen3_asr_encoder_backend*.onnx",
            "qwen3_asr_llm*.gguf",
        ),
        direct_downloads=(
            DirectDownloadSpec(
                rel_path="CapsWriter-Offline-20260914.zip",
                urls=_github_mirror_urls(_CAPSWRITER_RELEASE_URL),
                min_bytes=50_000_000,
                extract_zip=True,
                extract_subdir="CapsWriter-Offline",
                strip_top_dir=True,
                marker_relpaths=(
                    "core/server/engines/qwen_asr_gguf/asr_engine.py",
                    "core/server/engines/force_aligner_gguf/align_engine.py",
                ),
                target_base="model_store_root",
            ),
            DirectDownloadSpec(
                rel_path="Qwen3-ASR-1.7B-q5_k.zip",
                urls=_github_mirror_urls(_CAPSWRITER_QWEN3_ASR_URL),
                min_bytes=500_000_000,
                extract_zip=True,
                strip_top_dir=True,
                marker_relpaths=("qwen3_asr_encoder_frontend.onnx", "qwen3_asr_encoder_backend.onnx"),
                target_base="target_dir",
            ),
        ),
        pip_packages=("numpy>=1.26.0", "gguf>=0.14.0", "soundfile>=0.12.1"),
        cuda_pip_packages=("onnxruntime-directml>=1.20.0",) if os.name == "nt" else ("onnxruntime>=1.20.0",),
        cpu_pip_packages=("onnxruntime-directml>=1.20.0",) if os.name == "nt" else ("onnxruntime>=1.20.0",),
        smoke_import_modules=("numpy", "gguf", "onnxruntime"),
        supports_qwen_cuda_overlay=True,
        note="来自 HaujetZhao/CapsWriter-Offline 官方 releases（v2.6 与 models 标签）；检测到 NVIDIA 显卡时会自动尝试补装独立 CUDA 12.4 运行时（失败时自动回退 DirectML + Vulkan）。",
    ),
    "qwen3_aligner": ProvisionRecipe(
        model_id="qwen3_aligner",
        display_name="Qwen3-ForcedAligner-0.6B（逐字强制对齐）",
        description="基于 CapsWriter-Offline 官方发布包的 Qwen3-ForcedAligner-0.6B 强制对齐模型，为配音成片与转写任务生成真实逐字时间轴与 SRT 字幕，共享 Qwen3-runtime 与 CapsWriter-Offline 引擎。",
        installable=True,
        phase="Audio Tools",
        strategy="managed_venv",
        category="asr",
        python_version="3.12",
        runtime_subdir="Qwen3-runtime",
        install_pytorch=False,
        recommended_vram_gb=2,
        estimated_disk_gb=1.0,
        default_folder_name="Qwen3-ForcedAligner-0.6B",
        managed_fallback_folder_name="Qwen3-ForcedAligner-0.6B",
        weights_subdir=".",
        required_checkpoint_globs=(
            "qwen3_aligner_encoder_frontend*.onnx",
            "qwen3_aligner_encoder_backend*.onnx",
            "qwen3_aligner_llm*.gguf",
        ),
        direct_downloads=(
            DirectDownloadSpec(
                rel_path="CapsWriter-Offline-20260914.zip",
                urls=_github_mirror_urls(_CAPSWRITER_RELEASE_URL),
                min_bytes=50_000_000,
                extract_zip=True,
                extract_subdir="CapsWriter-Offline",
                strip_top_dir=True,
                marker_relpaths=(
                    "core/server/engines/qwen_asr_gguf/asr_engine.py",
                    "core/server/engines/force_aligner_gguf/align_engine.py",
                ),
                target_base="model_store_root",
            ),
            DirectDownloadSpec(
                rel_path="Qwen3-ForcedAligner-0.6B.zip",
                urls=_github_mirror_urls(_CAPSWRITER_QWEN3_ALIGNER_URL),
                min_bytes=200_000_000,
                extract_zip=True,
                strip_top_dir=True,
                marker_relpaths=(
                    "qwen3_aligner_encoder_frontend.int4.onnx",
                    "qwen3_aligner_encoder_backend.int4.onnx",
                ),
                target_base="target_dir",
            ),
        ),
        pip_packages=("numpy>=1.26.0", "gguf>=0.14.0", "soundfile>=0.12.1"),
        cuda_pip_packages=("onnxruntime-directml>=1.20.0",) if os.name == "nt" else ("onnxruntime>=1.20.0",),
        cpu_pip_packages=("onnxruntime-directml>=1.20.0",) if os.name == "nt" else ("onnxruntime>=1.20.0",),
        smoke_import_modules=("numpy", "gguf", "onnxruntime"),
        supports_qwen_cuda_overlay=True,
        note="来自 HaujetZhao/CapsWriter-Offline 官方 releases（models 标签）；与 Qwen3-ASR 共享 Qwen3-runtime 与 CapsWriter-Offline。",
    ),
    "mdx_vocals": ProvisionRecipe(
        model_id="mdx_vocals",
        display_name="UVR-MDX-NET Vocals FT（人声提取 / 去 BGM）",
        description="UVR 官方微调人声分离 ONNX 模型（66.8 MB），适合音色取样去 BGM 与干声提取；自动建立共享 audio-separation-runtime 并拉取权重与 UVR 参数表。",
        installable=True,
        phase="Audio Tools",
        strategy="managed_venv",
        category="separation",
        python_version="3.11",
        runtime_subdir="audio-separation-runtime",
        install_pytorch=False,
        recommended_vram_gb=4,
        estimated_disk_gb=2.5,
        default_folder_name="MDX_Net_Models",
        managed_fallback_folder_name="MDX_Net_Models",
        weights_subdir=".",
        required_checkpoint_files=("UVR-MDX-NET-Voc_FT.onnx", "model_data/model_data.json"),
        direct_downloads=(
            DirectDownloadSpec(
                rel_path="UVR-MDX-NET-Voc_FT.onnx",
                urls=_github_mirror_urls(_UVR_MDX_VOC_FT_URL),
                min_bytes=50_000_000,
            ),
            DirectDownloadSpec(
                rel_path="model_data/model_data.json",
                urls=_github_mirror_urls(_UVR_MDX_MODEL_DATA_URL),
                min_bytes=1_000,
            ),
        ),
        pip_packages=("audio-separator>=0.24.0", "soundfile>=0.12.1"),
        cuda_pip_packages=("onnxruntime-gpu>=1.19.0",),
        cpu_pip_packages=("onnxruntime>=1.19.0",),
        smoke_import_modules=("audio_separator", "onnxruntime", "soundfile"),
        note="来自 TRvlvr/model_repo 官方 UVR 公开仓库；共享 audio-separation-runtime，装好后安装其他 MDX 权重仅需几秒。",
    ),
    "mdx23c_instvoc_hq": ProvisionRecipe(
        model_id="mdx23c_instvoc_hq",
        display_name="MDX23C-InstVoc HQ（高质量两轨分离）",
        description="UVR 官方 MDX23C 8KFFT 高保真两轨分离模型（448 MB），复杂混音下的人声与伴奏分离更干净；复用 audio-separation-runtime 并补齐匹配显卡的 PyTorch。",
        installable=True,
        phase="Audio Tools",
        strategy="managed_venv",
        category="separation",
        python_version="3.11",
        runtime_subdir="audio-separation-runtime",
        install_pytorch=True,
        recommended_vram_gb=6,
        estimated_disk_gb=4.5,
        default_folder_name="MDX_Net_Models",
        managed_fallback_folder_name="MDX_Net_Models",
        weights_subdir=".",
        required_checkpoint_files=(
            "MDX23C-8KFFT-InstVoc_HQ.ckpt",
            "model_data/mdx_c_configs/model_2_stem_full_band_8k.yaml",
        ),
        direct_downloads=(
            DirectDownloadSpec(
                rel_path="MDX23C-8KFFT-InstVoc_HQ.ckpt",
                urls=_github_mirror_urls(_UVR_MDX23C_HQ_URL),
                min_bytes=300_000_000,
            ),
            DirectDownloadSpec(
                rel_path="model_data/mdx_c_configs/model_2_stem_full_band_8k.yaml",
                urls=_github_mirror_urls(_UVR_MDX23C_YAML_URL),
                min_bytes=200,
            ),
        ),
        pip_packages=("audio-separator>=0.24.0", "soundfile>=0.12.1"),
        smoke_import_modules=("audio_separator", "torch", "soundfile"),
        note="复用 audio-separation-runtime 并安装 CUDA/CPU PyTorch；相比基础 ONNX 模型显存占用略高但复杂伴奏残留更少。",
    ),
    "mdx_karaoke": ProvisionRecipe(
        model_id="mdx_karaoke",
        display_name="UVR-MDX-NET Karaoke 2（伴奏提取 / 去人声）",
        description="UVR 官方卡拉 OK 伴奏分离 ONNX 模型（52.8 MB），侧重高质量伴奏输出；复用已安装的 audio-separation-runtime 快速追加权重。",
        installable=True,
        phase="Audio Tools",
        strategy="managed_venv",
        category="separation",
        python_version="3.11",
        runtime_subdir="audio-separation-runtime",
        install_pytorch=False,
        recommended_vram_gb=4,
        estimated_disk_gb=0.6,
        default_folder_name="MDX_Net_Models",
        managed_fallback_folder_name="MDX_Net_Models",
        weights_subdir=".",
        required_checkpoint_files=("UVR_MDXNET_KARA_2.onnx", "model_data/model_data.json"),
        direct_downloads=(
            DirectDownloadSpec(
                rel_path="UVR_MDXNET_KARA_2.onnx",
                urls=_github_mirror_urls(_UVR_MDX_KARA_2_URL),
                min_bytes=40_000_000,
            ),
            DirectDownloadSpec(
                rel_path="model_data/model_data.json",
                urls=_github_mirror_urls(_UVR_MDX_MODEL_DATA_URL),
                min_bytes=1_000,
            ),
        ),
        pip_packages=("audio-separator>=0.24.0", "soundfile>=0.12.1"),
        cuda_pip_packages=("onnxruntime-gpu>=1.19.0",),
        cpu_pip_packages=("onnxruntime>=1.19.0",),
        smoke_import_modules=("audio_separator", "onnxruntime", "soundfile"),
        note="若 audio-separation-runtime 已安装，可直接跳过环境搭建仅追加约 53 MB 模型权重。",
    ),
}


class ProvisionError(RuntimeError):
    """Controlled user-visible model provisioning error."""


def _clean_log_line(raw: str) -> str:
    cleaned = _ANSI_ESCAPE_RE.sub("", raw)
    if "\r" in cleaned:
        parts = [part.strip() for part in cleaned.split("\r") if part.strip()]
        cleaned = parts[-1] if parts else ""
    return cleaned.strip()[:240]


def _creationflags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0


def _resolve_model_store_root(settings: Settings) -> Path:
    explicit = os.environ.get("OPEN_TTS_MODEL_STORE_ROOT", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    return settings.storage_root / "models"


def _provisions_file(settings: Settings) -> Path:
    explicit = os.environ.get("OPEN_TTS_MODEL_PROVISIONS_FILE", "").strip()
    if explicit:
        return Path(explicit)
    return settings.settings_file.parent / "model-provisions.json"


def _provision_log_dir(settings: Settings) -> Path:
    return settings.task_log_dir.parent / "provision"


def _find_uv_executable() -> str | None:
    found = shutil.which("uv")
    if found:
        return found
    home = Path.home()
    for candidate in (
        home / ".local" / "bin" / ("uv.exe" if os.name == "nt" else "uv"),
        home / ".cargo" / "bin" / ("uv.exe" if os.name == "nt" else "uv"),
    ):
        if candidate.is_file():
            return str(candidate)
    return None


def _disk_free_gb(path: Path) -> float | None:
    current = path.expanduser()
    while not current.exists():
        parent = current.parent
        if parent == current:
            return None
        current = parent
    try:
        usage = shutil.disk_usage(current)
        return round(usage.free / (1024 ** 3), 2)
    except OSError:
        return None


def recommend_torch_cuda_index(cuda_version: str | None, gpu_name: str | None = None) -> str:
    if not cuda_version:
        return "cpu"
    parts = cuda_version.split(".")
    try:
        major = int(parts[0])
        minor = int(parts[1]) if len(parts) > 1 else 0
    except ValueError:
        return "cu124"
    # Blackwell (RTX 50xx) requires CUDA 12.8+ PyTorch wheels.
    if gpu_name and re.search(r"\bRTX\s*50\d{2}\b", gpu_name, re.IGNORECASE) and (major, minor) >= (12, 8):
        return "cu128"
    if (major, minor) >= (12, 4):
        return "cu124"
    if (major, minor) >= (12, 1):
        return "cu121"
    if (major, minor) >= (11, 8):
        return "cu118"
    return "cpu"


def detect_provision_environment(settings: Settings | None = None) -> ProvisionEnvironment:
    active_settings = settings or get_settings()
    model_store_root = _resolve_model_store_root(active_settings)
    uv_path = _find_uv_executable()
    free_gb = _disk_free_gb(model_store_root)
    gpu_name: str | None = None
    gpu_vram_mb: int | None = None
    driver_version: str | None = None
    cuda_version: str | None = None
    warnings: list[str] = []

    nvidia_smi = shutil.which("nvidia-smi")
    if nvidia_smi:
        try:
            query = subprocess.run(
                [nvidia_smi, "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=5,
                check=False,
                creationflags=_creationflags(),
            )
            if query.returncode == 0 and query.stdout.strip():
                first_line = query.stdout.strip().splitlines()[0]
                columns = [part.strip() for part in first_line.split(",")]
                if len(columns) >= 3:
                    gpu_name = columns[0] or None
                    try:
                        gpu_vram_mb = int(float(columns[1]))
                    except ValueError:
                        gpu_vram_mb = None
                    driver_version = columns[2] or None
            banner = subprocess.run(
                [nvidia_smi],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=5,
                check=False,
                creationflags=_creationflags(),
            )
            if banner.returncode == 0:
                match = _CUDA_VERSION_RE.search(banner.stdout or "")
                if match:
                    cuda_version = f"{match.group(1)}.{match.group(2)}"
        except (OSError, subprocess.SubprocessError):
            pass

    recommended_index = recommend_torch_cuda_index(cuda_version, gpu_name)
    if gpu_name and recommended_index == "cpu" and cuda_version is None:
        # NVIDIA GPU present even if a future nvidia-smi banner format changes.
        recommended_index = "cu124"
    if not gpu_name:
        warnings.append("未检测到 NVIDIA 显卡；本地大模型推理需要独立 N 卡（建议 ≥8GB 显存），CPU 模式仅适合功能测试。")
    elif gpu_vram_mb is not None and gpu_vram_mb < 7500:
        warnings.append(f"当前显卡显存约 {round(gpu_vram_mb / 1024, 1)} GB，低于 8 GB 建议值，加载大模型时可能较慢或 OOM。")
    if not uv_path:
        warnings.append("未检测到 uv，将回退到本机 Python venv + pip（安装速度会慢于 uv）。")
    if free_gb is not None and free_gb < 12.0:
        warnings.append(f"模型目录所在磁盘剩余空间仅 {free_gb:.1f} GB，建议预留至少 12 GB。")

    return ProvisionEnvironment(
        os_name=os.name,
        python_executable=sys.executable,
        python_version=f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        uv_available=uv_path is not None,
        uv_path=uv_path,
        nvidia_gpu_detected=gpu_name is not None,
        gpu_name=gpu_name,
        gpu_vram_mb=gpu_vram_mb,
        driver_version=driver_version,
        cuda_version=cuda_version,
        recommended_torch_index=recommended_index,
        model_store_root=str(model_store_root),
        free_disk_gb=free_gb,
        warnings=warnings,
    )


def _is_legacy_voxcpm2_pack(path: Path) -> bool:
    return (path / "MWAI").exists() or (path / "api.py").is_file()


def _is_legacy_indextts2_pack(path: Path) -> bool:
    return (path / "WPy64-310110").exists() or (path / "启动WebUI.bat").is_file()


def _is_legacy_pack(model_id: str, path: Path) -> bool:
    if model_id == "voxcpm2":
        return _is_legacy_voxcpm2_pack(path)
    if model_id == "indextts2":
        return _is_legacy_indextts2_pack(path)
    return False


def resolve_default_target_dir(recipe: ProvisionRecipe, settings: Settings) -> tuple[Path, bool]:
    model_store_root = _resolve_model_store_root(settings)
    base = model_store_root / recipe.default_folder_name
    if _is_legacy_pack(recipe.model_id, base):
        return model_store_root / recipe.managed_fallback_folder_name, True
    return base, False


@dataclass(frozen=True)
class ToolRecipeStatus:
    installed: bool
    ready: bool
    bundled: bool
    layout_mode: str
    instance_status: str
    missing_items: tuple[str, ...]
    target_dir: Path


def _resolve_recipe_runtime_dir(recipe: ProvisionRecipe, target_dir: Path, settings: Settings) -> Path | None:
    if recipe.runtime_subdir is None:
        return target_dir / ".venv"
    model_store_root = _resolve_model_store_root(settings)
    prefix = f"{recipe.default_folder_name}/"
    if recipe.runtime_subdir.startswith(prefix):
        return target_dir / recipe.runtime_subdir[len(prefix) :]
    return model_store_root / recipe.runtime_subdir


def _resolve_runtime_python(runtime_dir: Path) -> Path:
    py_exe = "python.exe" if os.name == "nt" else "python"
    scripts_dir = "Scripts" if os.name == "nt" else "bin"
    direct = runtime_dir / py_exe
    venv_py = runtime_dir / scripts_dir / py_exe
    if direct.is_file():
        return direct
    if venv_py.is_file():
        return venv_py
    return venv_py


def _inspect_tool_recipe_status(recipe: ProvisionRecipe, settings: Settings) -> ToolRecipeStatus:
    default_dir, _ = resolve_default_target_dir(recipe, settings)
    missing: list[str] = []

    if recipe.model_id == "deepfilternet3":
        native_exe, native_archive, is_bundled = resolve_deepfilternet3_native(settings)
        if native_exe is not None and native_archive is not None:
            return ToolRecipeStatus(
                installed=True,
                ready=True,
                bundled=is_bundled,
                layout_mode="bundled" if is_bundled else "native",
                instance_status="ready",
                missing_items=(),
                target_dir=native_exe.parent,
            )
        legacy_ok = (
            (settings.deepfilternet3_root / "config.ini").is_file()
            and (settings.deepfilternet3_root / "checkpoints").is_dir()
        )
        runtime_ok = settings.audio_enhancement_python.is_file()
        if legacy_ok and runtime_ok:
            return ToolRecipeStatus(
                installed=True,
                ready=True,
                bundled=False,
                layout_mode="legacy",
                instance_status="ready",
                missing_items=(),
                target_dir=settings.deepfilternet3_root,
            )
        if legacy_ok:
            return ToolRecipeStatus(
                installed=True,
                ready=False,
                bundled=False,
                layout_mode="incomplete",
                instance_status="incomplete",
                missing_items=("audio-enhancement-runtime",),
                target_dir=settings.deepfilternet3_root,
            )
        exe_name = "deep-filter.exe" if os.name == "nt" else "deep-filter"
        return ToolRecipeStatus(
            installed=False,
            ready=False,
            bundled=False,
            layout_mode="missing",
            instance_status="missing",
            missing_items=(exe_name, "DeepFilterNet3_onnx.tar.gz"),
            target_dir=settings.deepfilternet3_root or default_dir,
        )

    if recipe.model_id == "mossformer2_se_48k":
        root = settings.mossformer2_se_root
        if not (root / "last_best_checkpoint").is_file():
            missing.append("last_best_checkpoint")
        if not (root / "last_best_checkpoint.pt").is_file():
            missing.append("last_best_checkpoint.pt")
        model_ok = not missing
        runtime_ok = settings.audio_enhancement_python.is_file()
        if not runtime_ok:
            missing.append("audio-enhancement-runtime")
        ready = model_ok and runtime_ok
        installed = model_ok or runtime_ok
        return ToolRecipeStatus(
            installed=installed,
            ready=ready,
            bundled=False,
            layout_mode="managed" if ready else ("incomplete" if installed else "missing"),
            instance_status="ready" if ready else ("incomplete" if installed else "missing"),
            missing_items=tuple(missing),
            target_dir=root,
        )

    if recipe.model_id == "sensevoice":
        model_ok = settings.sensevoice_model_dir.is_dir()
        runtime_ok = settings.sensevoice_python.is_file()
        if not model_ok:
            missing.append("SenseVoiceSmall")
        if not runtime_ok:
            missing.append("SenseVoiceSmall/runtime")
        ready = model_ok and runtime_ok
        installed = model_ok or runtime_ok
        return ToolRecipeStatus(
            installed=installed,
            ready=ready,
            bundled=False,
            layout_mode="managed" if ready else ("incomplete" if installed else "missing"),
            instance_status="ready" if ready else ("incomplete" if installed else "missing"),
            missing_items=tuple(missing),
            target_dir=settings.sensevoice_model_dir,
        )

    if recipe.model_id == "qwen3_asr":
        model_ok = settings.qwen_asr_model_dir.is_dir()
        capswriter_ok = bool(settings.qwen_asr_capswriter_root and settings.qwen_asr_capswriter_root.is_dir())
        has_cuda = cuda_runtime_ready(settings)
        runtime_ok = settings.qwen_asr_python.is_file() or has_cuda
        if not model_ok:
            missing.append("Qwen3-ASR-1.7B")
        if not capswriter_ok:
            missing.append("CapsWriter-Offline")
        if not runtime_ok:
            missing.append("Qwen3-runtime")
        ready = model_ok and capswriter_ok and runtime_ok
        installed = model_ok or capswriter_ok
        return ToolRecipeStatus(
            installed=installed,
            ready=ready,
            bundled=False,
            layout_mode=("cuda" if has_cuda else "managed") if ready else ("incomplete" if installed else "missing"),
            instance_status="ready" if ready else ("incomplete" if installed else "missing"),
            missing_items=tuple(missing),
            target_dir=settings.qwen_asr_model_dir,
        )

    if recipe.model_id == "qwen3_aligner":
        aligner_dir = settings.alignment_aligner_model_dir
        model_ok = bool(aligner_dir and aligner_dir.is_dir())
        capswriter_ok = bool(settings.alignment_capswriter_root and settings.alignment_capswriter_root.is_dir())
        has_cuda = cuda_runtime_ready(settings)
        runtime_ok = settings.alignment_python.is_file() or has_cuda
        if not model_ok:
            missing.append("Qwen3-ForcedAligner-0.6B")
        if not capswriter_ok:
            missing.append("CapsWriter-Offline")
        if not runtime_ok:
            missing.append("Qwen3-runtime")
        ready = model_ok and capswriter_ok and runtime_ok
        installed = model_ok or capswriter_ok
        return ToolRecipeStatus(
            installed=installed,
            ready=ready,
            bundled=False,
            layout_mode=("cuda" if has_cuda else "managed") if ready else ("incomplete" if installed else "missing"),
            instance_status="ready" if ready else ("incomplete" if installed else "missing"),
            missing_items=tuple(missing),
            target_dir=aligner_dir or default_dir,
        )

    if recipe.model_id in {"mdx_vocals", "mdx_karaoke", "mdx23c_instvoc_hq"}:
        root = settings.audio_separation_root
        for rel in recipe.required_checkpoint_files:
            if not (root / rel).is_file():
                missing.append(rel)
        model_ok = not missing
        runtime_ok = settings.audio_separation_python.is_file()
        if not runtime_ok:
            missing.append("audio-separation-runtime")
        ready = model_ok and runtime_ok
        installed = model_ok or runtime_ok
        return ToolRecipeStatus(
            installed=installed,
            ready=ready,
            bundled=False,
            layout_mode="managed" if ready else ("incomplete" if installed else "missing"),
            instance_status="ready" if ready else ("incomplete" if installed else "missing"),
            missing_items=tuple(missing),
            target_dir=root,
        )

    return ToolRecipeStatus(
        installed=False,
        ready=False,
        bundled=False,
        layout_mode="missing",
        instance_status="missing",
        missing_items=(recipe.default_folder_name,),
        target_dir=default_dir,
    )


_SAFE_CACHE_DIR_NAMES = {".cache", "pip-cache", "__pycache__", "tmp", "temp"}
_SAFE_CACHE_SUFFIXES = {".part", ".tmp", ".download", ".incomplete"}


def _compute_dir_size_bytes(root: Path, *, max_entries: int = 30000) -> int:
    if not root.exists():
        return 0
    if root.is_file():
        try:
            return root.stat().st_size
        except OSError:
            return 0
    total = 0
    seen = 0
    stack: list[Path] = [root]
    while stack and seen < max_entries:
        current = stack.pop()
        try:
            with os.scandir(current) as it:
                for entry in it:
                    seen += 1
                    if seen > max_entries:
                        break
                    try:
                        if entry.is_symlink():
                            continue
                        if entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                        elif entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                    except OSError:
                        continue
        except OSError:
            continue
    return total


def _collect_safe_cache_targets(target_dir: Path) -> tuple[int, list[Path]]:
    if not target_dir.is_dir():
        return 0, []
    total = 0
    targets: list[Path] = []
    try:
        for entry in target_dir.iterdir():
            name_lower = entry.name.casefold()
            if entry.is_dir() and name_lower in _SAFE_CACHE_DIR_NAMES:
                size = _compute_dir_size_bytes(entry, max_entries=10000)
                total += size
                targets.append(entry)
            elif entry.is_file() and entry.suffix.casefold() in _SAFE_CACHE_SUFFIXES:
                try:
                    total += entry.stat().st_size
                except OSError:
                    pass
                targets.append(entry)
    except OSError:
        return 0, []
    return total, targets


def clean_model_provision_cache(model_id: str, settings: Settings | None = None) -> dict[str, object]:
    """Safely remove temporary download/cache folders inside a managed model directory."""
    active_settings = settings or get_settings()
    recipe = PROVISION_RECIPES.get(model_id)
    if recipe is None:
        raise KeyError(model_id)
    default_dir, legacy_protected = resolve_default_target_dir(recipe, active_settings)
    target_dir = default_dir
    layout_mode = "missing"
    if recipe.category == "tts":
        try:
            instance = get_model_instance(recipe.model_id, settings=active_settings)
            if instance.root_path is not None:
                target_dir = instance.root_path
            if recipe.model_id == "voxcpm2" and instance.root_path is not None:
                layout_mode = resolve_voxcpm2_layout(instance.root_path).mode
            elif recipe.model_id == "indextts2" and instance.root_path is not None:
                layout_mode = resolve_indextts2_layout(instance.root_path).mode
            elif recipe.model_id == "breeze_tts2" and instance.root_path is not None:
                layout_mode = resolve_breeze_tts2_layout(instance.root_path).mode
        except KeyError:
            pass
    else:
        tool_status = _inspect_tool_recipe_status(recipe, active_settings)
        target_dir = tool_status.target_dir
        layout_mode = tool_status.layout_mode

    if layout_mode == "legacy_lazy_pack" or legacy_protected:
        raise ProvisionError("旧版懒人包受冻结保护，不能执行自动缓存清理。")
    store_root = _resolve_model_store_root(active_settings).expanduser().resolve()
    resolved_target = target_dir.expanduser().resolve()
    try:
        resolved_target.relative_to(store_root)
    except ValueError as exc:
        raise ProvisionError("该模型目录位于统一托管模型库外部，已跳过清理。") from exc

    freed_bytes, targets = _collect_safe_cache_targets(resolved_target)
    removed_count = 0
    for item in targets:
        try:
            if item.is_dir():
                shutil.rmtree(item, ignore_errors=True)
            else:
                item.unlink(missing_ok=True)
            removed_count += 1
        except OSError:
            pass
    return {
        "model_id": model_id,
        "target_dir": str(resolved_target),
        "removed_count": removed_count,
        "freed_bytes": freed_bytes,
    }


def list_provision_catalog(
    settings: Settings | None = None,
    category: ProvisionCategory | str | None = None,
) -> list[ProvisionCatalogItem]:
    active_settings = settings or get_settings()
    items: list[ProvisionCatalogItem] = []
    for recipe in PROVISION_RECIPES.values():
        if category is not None and recipe.category != category:
            continue
        default_dir, legacy_protected = resolve_default_target_dir(recipe, active_settings)
        layout_mode = "missing"
        instance_status = "missing"
        bundled = False
        installed = False
        ready = False
        missing_items: list[str] = []
        resolved_target_dir = default_dir

        if recipe.category == "tts":
            try:
                instance = get_model_instance(recipe.model_id, settings=active_settings)
                health = check_model_instance(instance)
                instance_status = health.status.value
                if instance.root_path is not None:
                    resolved_target_dir = instance.root_path
                if recipe.model_id == "voxcpm2" and instance.root_path is not None:
                    layout_mode = resolve_voxcpm2_layout(instance.root_path).mode
                elif recipe.model_id == "indextts2" and instance.root_path is not None:
                    layout_mode = resolve_indextts2_layout(instance.root_path).mode
                elif recipe.model_id == "breeze_tts2" and instance.root_path is not None:
                    breeze_layout = resolve_breeze_tts2_layout(instance.root_path)
                    if breeze_layout.mode == "managed" and breeze_layout.source_dir is not None:
                        layout_mode = "managed"
                    elif instance.root_path.exists():
                        layout_mode = "incomplete"
                    else:
                        layout_mode = "missing"
                elif health.status == ModelInstanceStatus.ready:
                    layout_mode = "ready"
                ready = health.status == ModelInstanceStatus.ready
                installed = ready or layout_mode != "missing"
                missing_items = [check.label for check in health.checks if not check.passed]
            except KeyError:
                pass
        else:
            tool_status = _inspect_tool_recipe_status(recipe, active_settings)
            layout_mode = tool_status.layout_mode
            instance_status = tool_status.instance_status
            bundled = tool_status.bundled
            installed = tool_status.installed
            ready = tool_status.ready
            missing_items = list(tool_status.missing_items)
            resolved_target_dir = tool_status.target_dir

        installed_size_bytes: int | None = None
        cache_size_bytes: int | None = None
        if installed and resolved_target_dir is not None and resolved_target_dir.exists():
            installed_size_bytes = _compute_dir_size_bytes(resolved_target_dir)
            if layout_mode != "legacy_lazy_pack" and not legacy_protected:
                cache_size_bytes, _ = _collect_safe_cache_targets(resolved_target_dir)
            else:
                cache_size_bytes = 0

        items.append(
            ProvisionCatalogItem(
                model_id=recipe.model_id,
                display_name=recipe.display_name,
                description=recipe.description,
                installable=recipe.installable,
                phase=recipe.phase,
                strategy=recipe.strategy,
                category=recipe.category,
                bundled=bundled,
                installed=installed,
                ready=ready,
                missing_items=missing_items,
                target_dir=str(resolved_target_dir),
                python_version=recipe.python_version,
                recommended_vram_gb=recipe.recommended_vram_gb,
                estimated_disk_gb=recipe.estimated_disk_gb,
                installed_size_bytes=installed_size_bytes,
                cache_size_bytes=cache_size_bytes,
                modelscope_repo=recipe.modelscope_repo,
                huggingface_repo=recipe.huggingface_repo,
                default_target_dir=str(default_dir),
                current_layout_mode=layout_mode,
                instance_status=instance_status,
                legacy_pack_protected=legacy_protected,
                requires_cuda=recipe.requires_cuda,
                note=recipe.note,
            )
        )
    return items


def _has_direct_downloads(recipe: ProvisionRecipe, target_dir: Path, model_store_root: Path) -> bool:
    for spec in recipe.direct_downloads:
        base = model_store_root if spec.target_base == "model_store_root" else target_dir
        if spec.extract_zip:
            extract_dir = (base / spec.extract_subdir) if spec.extract_subdir else base
            if spec.marker_relpaths:
                if not all((extract_dir / rel).is_file() for rel in spec.marker_relpaths):
                    return False
            elif not extract_dir.is_dir() or not any(extract_dir.iterdir()):
                return False
        else:
            dest = base / spec.rel_path
            if not dest.is_file() or dest.stat().st_size < spec.min_bytes:
                return False
    return True


def _has_weight_files(
    weights_dir: Path,
    recipe: ProvisionRecipe | None = None,
    *,
    target_dir: Path | None = None,
    model_store_root: Path | None = None,
) -> bool:
    if recipe is not None and recipe.model_id == "breeze_tts2":
        root = target_dir if target_dir is not None else weights_dir.parent
        return resolve_breeze_tts2_layout(root).weights_dir is not None
    if recipe is not None and recipe.required_checkpoint_files:
        if not all((weights_dir / name).is_file() for name in recipe.required_checkpoint_files):
            return False
        if recipe.required_checkpoint_globs:
            if not all(any(weights_dir.glob(pattern)) for pattern in recipe.required_checkpoint_globs):
                return False
        return True
    if recipe is not None and recipe.required_checkpoint_globs:
        if not all(any(weights_dir.glob(pattern)) for pattern in recipe.required_checkpoint_globs):
            return False
        if model_store_root is not None and target_dir is not None:
            for spec in recipe.direct_downloads:
                if spec.target_base == "model_store_root" and spec.extract_zip and spec.marker_relpaths:
                    extract_dir = (model_store_root / spec.extract_subdir) if spec.extract_subdir else model_store_root
                    if not all((extract_dir / rel).is_file() for rel in spec.marker_relpaths):
                        return False
        return True
    if not (weights_dir / "config.json").is_file():
        return False
    for candidate in weights_dir.rglob("*"):
        if candidate.is_file() and candidate.suffix.lower() in _WEIGHT_SUFFIXES:
            return True
    return False


def _parse_cuda_version_tuple(cuda_version: str | None) -> tuple[int, int] | None:
    if not cuda_version:
        return None
    parts = cuda_version.strip().split(".")
    try:
        major = int(parts[0])
        minor = int(parts[1]) if len(parts) > 1 else 0
        return (major, minor)
    except ValueError:
        return None


def _hf_repo_cache_dirname(repo_id: str) -> str:
    return "models--" + repo_id.replace("/", "--")


def _has_aux_hf_cache(target_dir: Path, recipe: ProvisionRecipe) -> bool:
    if not recipe.aux_hf_cache_subdir or (not recipe.aux_hf_files and not recipe.aux_flat_assets):
        return True
    cache_dir = target_dir / recipe.aux_hf_cache_subdir
    if not cache_dir.is_dir():
        return False
    for repo_id, _filename in recipe.aux_hf_files:
        repo_dir = cache_dir / _hf_repo_cache_dirname(repo_id)
        if not repo_dir.is_dir():
            return False
    for rel_path, _ms_repo, _hf_repo, remote_filename in recipe.aux_flat_assets:
        target = cache_dir / rel_path
        if remote_filename is None:
            if not target.is_dir() or not any(target.iterdir()):
                return False
        else:
            if not target.is_file():
                return False
    return True


def _build_source_download_script(
    *,
    archive_urls: list[str],
    source_dir: Path,
    source_marker: str,
    default_prompt_path: Path | None = None,
    default_prompt_urls: list[str] | None = None,
) -> str:
    payload = {
        "archive_urls": archive_urls,
        "source_dir": str(source_dir),
        "source_marker": source_marker,
        "default_prompt_path": str(default_prompt_path) if default_prompt_path is not None else None,
        "default_prompt_urls": list(default_prompt_urls or []),
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    return f"""
import json, shutil, tempfile, urllib.request, zipfile
from pathlib import Path

cfg = json.loads({encoded!r})
source_dir = Path(cfg["source_dir"]).resolve()
marker = source_dir / cfg["source_marker"]
if not marker.is_file():
    source_dir.mkdir(parents=True, exist_ok=True)
    errors = []
    with tempfile.TemporaryDirectory() as tmp:
        archive_path = Path(tmp) / "source.zip"
        downloaded = False
        for url in cfg["archive_urls"]:
            try:
                print(f"[source] Downloading archive: {{url}}", flush=True)
                req = urllib.request.Request(url, headers={{"User-Agent": "OpenTTS-Studio/1.0"}})
                with urllib.request.urlopen(req, timeout=120) as resp, archive_path.open("wb") as out:
                    shutil.copyfileobj(resp, out, length=1024 * 1024)
                downloaded = True
                print(f"[source] Downloaded {{archive_path.stat().st_size}} bytes.", flush=True)
                break
            except Exception as exc:
                errors.append(f"{{url}}: {{exc}}")
                print(f"[source] Mirror failed, trying next: {{exc}}", flush=True)
        if not downloaded:
            raise SystemExit("All source archive mirrors failed: " + " | ".join(errors))

        with zipfile.ZipFile(archive_path, "r") as zf:
            names = [info.filename for info in zf.infolist() if info.filename and not info.filename.startswith("__MACOSX")]
            top_dirs = {{Path(name).parts[0] for name in names if Path(name).parts}}
            strip_prefix = next(iter(top_dirs)) if len(top_dirs) == 1 else None
            for info in zf.infolist():
                rel_parts = Path(info.filename).parts
                if not rel_parts or rel_parts[0] == "__MACOSX":
                    continue
                if strip_prefix and rel_parts[0] == strip_prefix:
                    rel_parts = rel_parts[1:]
                if not rel_parts:
                    continue
                dest = (source_dir.joinpath(*rel_parts)).resolve()
                if not dest.is_relative_to(source_dir):
                    raise RuntimeError(f"Unsafe zip member path: {{info.filename}}")
                if info.is_dir():
                    dest.mkdir(parents=True, exist_ok=True)
                else:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with zf.open(info, "r") as src, dest.open("wb") as dst:
                        shutil.copyfileobj(src, dst)

if not marker.is_file():
    raise SystemExit(f"Source archive extracted but marker missing: {{marker}}")

prompt_raw = cfg.get("default_prompt_path")
prompt_urls = cfg.get("default_prompt_urls") or []
if prompt_raw and prompt_urls:
    prompt_path = Path(prompt_raw)
    if not prompt_path.is_file():
        prompt_path.parent.mkdir(parents=True, exist_ok=True)
        for url in prompt_urls:
            try:
                print(f"[source] Downloading default reference voice: {{url}}", flush=True)
                req = urllib.request.Request(url, headers={{"User-Agent": "IndexTTS/2.5"}})
                with urllib.request.urlopen(req, timeout=60) as resp:
                    data = resp.read()
                if len(data) >= 1024 and data[:4] == b"RIFF":
                    prompt_path.write_bytes(data)
                    print(f"[source] Default reference voice ready ({{len(data)}} bytes).", flush=True)
                    break
            except Exception as exc:
                print(f"[source] Default reference mirror failed: {{exc}}", flush=True)

print(f"[source] Ready: {{source_dir}}", flush=True)
""".strip()


def _build_download_script(
    *,
    mirror: ProvisionMirror,
    modelscope_repo: str | None,
    huggingface_repo: str | None,
    weights_dir: Path,
    huggingface_revision: str | None = None,
    download_main_weights: bool = True,
    aux_hf_cache_dir: Path | None = None,
    aux_hf_files: tuple[tuple[str, str | None], ...] = (),
    aux_flat_assets: tuple[tuple[str, str | None, str, str | None], ...] = (),
) -> str:
    payload = {
        "mirror": mirror.value,
        "modelscope_repo": modelscope_repo,
        "huggingface_repo": huggingface_repo,
        "huggingface_revision": huggingface_revision,
        "weights_dir": str(weights_dir),
        "download_main_weights": bool(download_main_weights),
        "aux_hf_cache_dir": str(aux_hf_cache_dir) if aux_hf_cache_dir is not None else None,
        "aux_hf_files": [[repo, filename] for repo, filename in aux_hf_files],
        "aux_flat_assets": [
            [rel_path, ms_repo, hf_repo, remote_filename]
            for rel_path, ms_repo, hf_repo, remote_filename in aux_flat_assets
        ],
        "hf_mirror_url": _HF_MIRROR_URL,
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    return f"""
import json, os, shutil, sys
from pathlib import Path

cfg = json.loads({encoded!r})
target = Path(cfg["weights_dir"])
target.mkdir(parents=True, exist_ok=True)
mirror = cfg["mirror"]
ms_repo = cfg["modelscope_repo"]
hf_repo = cfg["huggingface_repo"]
hf_revision = cfg.get("huggingface_revision")
hf_mirror = cfg["hf_mirror_url"]

def download_modelscope_snapshot(repo_id, local_dir):
    print(f"[download] Trying ModelScope: {{repo_id}} -> {{local_dir}}", flush=True)
    from modelscope.hub.snapshot_download import snapshot_download
    snapshot_download(model_id=repo_id, local_dir=str(local_dir))
    print(f"[download] ModelScope snapshot completed: {{repo_id}}", flush=True)

def download_modelscope_file(repo_id, filename, dest_path):
    dest = Path(dest_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"[download] Trying ModelScope file: {{repo_id}}/{{filename}} -> {{dest}}", flush=True)
    from modelscope.hub.file_download import model_file_download
    downloaded = model_file_download(model_id=repo_id, file_path=filename, local_dir=str(dest.parent))
    src = Path(downloaded) if downloaded and Path(downloaded).is_file() else (dest.parent / filename)
    if src.resolve() != dest.resolve():
        shutil.copy2(src, dest)
    if not dest.is_file():
        raise RuntimeError(f"ModelScope file missing after download: {{dest}}")
    print(f"[download] ModelScope file completed: {{dest.name}}", flush=True)

def download_hf_snapshot(repo_id, local_dir, endpoint, revision=None):
    if endpoint:
        os.environ["HF_ENDPOINT"] = endpoint
    else:
        os.environ.pop("HF_ENDPOINT", None)
    print(f"[download] Trying HuggingFace ({{endpoint or 'official'}}): {{repo_id}} -> {{local_dir}}", flush=True)
    from huggingface_hub import snapshot_download
    kwargs = {{"repo_id": repo_id, "local_dir": str(local_dir), "endpoint": endpoint or "https://huggingface.co"}}
    if revision:
        kwargs["revision"] = revision
    snapshot_download(**kwargs)
    print(f"[download] HuggingFace snapshot completed: {{repo_id}}", flush=True)

def download_hf_file(repo_id, filename, dest_path, endpoint):
    dest = Path(dest_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if endpoint:
        os.environ["HF_ENDPOINT"] = endpoint
    else:
        os.environ.pop("HF_ENDPOINT", None)
    print(f"[download] Trying HuggingFace file ({{endpoint or 'official'}}): {{repo_id}}/{{filename}} -> {{dest}}", flush=True)
    from huggingface_hub import hf_hub_download
    downloaded = hf_hub_download(
        repo_id=repo_id,
        filename=filename,
        local_dir=str(dest.parent),
        endpoint=endpoint or "https://huggingface.co",
    )
    src = Path(downloaded) if downloaded and Path(downloaded).is_file() else (dest.parent / filename)
    if src.resolve() != dest.resolve():
        shutil.copy2(src, dest)
    if not dest.is_file():
        raise RuntimeError(f"HuggingFace file missing after download: {{dest}}")
    print(f"[download] HuggingFace file completed: {{dest.name}}", flush=True)

if cfg["download_main_weights"]:
    if mirror == "modelscope":
        if not ms_repo:
            raise RuntimeError("Recipe has no ModelScope repo configured.")
        download_modelscope_snapshot(ms_repo, target)
    elif mirror == "hf_mirror":
        download_hf_snapshot(hf_repo, target, hf_mirror, revision=hf_revision)
    elif mirror == "huggingface":
        download_hf_snapshot(hf_repo, target, None, revision=hf_revision)
    else:
        errors = []
        done = False
        if ms_repo:
            try:
                download_modelscope_snapshot(ms_repo, target)
                done = True
            except Exception as exc:
                errors.append(f"ModelScope: {{exc}}")
                print(f"[download] ModelScope failed, falling back to HF-Mirror: {{exc}}", flush=True)
        if not done and hf_repo:
            for endpoint in (hf_mirror, None):
                try:
                    download_hf_snapshot(hf_repo, target, endpoint, revision=hf_revision)
                    done = True
                    break
                except Exception as exc:
                    errors.append(f"{{endpoint or 'HuggingFace'}}: {{exc}}")
                    print(f"[download] {{endpoint or 'HuggingFace'}} failed: {{exc}}", flush=True)
        if not done:
            raise SystemExit("All main weight mirrors failed: " + " | ".join(errors))

aux_cache_raw = cfg.get("aux_hf_cache_dir")
aux_flat = cfg.get("aux_flat_assets") or []
if aux_cache_raw and aux_flat:
    aux_cache = Path(aux_cache_raw)
    aux_cache.mkdir(parents=True, exist_ok=True)
    hf_endpoints = [None] if mirror == "huggingface" else [hf_mirror, None]
    for rel_path, aux_ms_repo, aux_hf_repo, remote_filename in aux_flat:
        dest = aux_cache / rel_path
        if remote_filename is None:
            if dest.is_dir() and any(dest.iterdir()):
                print(f"[aux] Already present: {{dest}}", flush=True)
                continue
        else:
            if dest.is_file():
                print(f"[aux] Already present: {{dest}}", flush=True)
                continue

        aux_errors = []
        aux_done = False
        if aux_ms_repo and mirror in ("auto", "modelscope"):
            try:
                if remote_filename:
                    download_modelscope_file(aux_ms_repo, remote_filename, dest)
                else:
                    dest.mkdir(parents=True, exist_ok=True)
                    download_modelscope_snapshot(aux_ms_repo, dest)
                aux_done = True
            except Exception as exc:
                aux_errors.append(f"ModelScope: {{exc}}")
                print(f"[aux] ModelScope failed for {{rel_path}}, trying HF fallback: {{exc}}", flush=True)
        if not aux_done:
            for endpoint in hf_endpoints:
                try:
                    if remote_filename:
                        download_hf_file(aux_hf_repo, remote_filename, dest, endpoint)
                    else:
                        dest.mkdir(parents=True, exist_ok=True)
                        download_hf_snapshot(aux_hf_repo, dest, endpoint)
                    aux_done = True
                    break
                except Exception as exc:
                    aux_errors.append(f"{{endpoint or 'official HF'}}: {{exc}}")
                    print(f"[aux] Failed on {{endpoint or 'official HF'}} for {{rel_path}}: {{exc}}", flush=True)
        if not aux_done:
            raise SystemExit(f"Failed to download auxiliary asset {{rel_path}}: " + " | ".join(aux_errors))

aux_files = cfg.get("aux_hf_files") or []
if aux_cache_raw and aux_files:
    aux_cache = Path(aux_cache_raw)
    aux_cache.mkdir(parents=True, exist_ok=True)
    from huggingface_hub import hf_hub_download, snapshot_download

    endpoints = [None] if mirror == "huggingface" else [hf_mirror, None]
    for repo_id, filename in aux_files:
        label = f"{{repo_id}}/{{filename}}" if filename else repo_id
        try:
            if filename:
                hf_hub_download(repo_id=repo_id, filename=filename, cache_dir=str(aux_cache), local_files_only=True)
            else:
                snapshot_download(repo_id=repo_id, cache_dir=str(aux_cache), local_files_only=True)
            print(f"[aux] Already cached: {{label}}", flush=True)
            continue
        except Exception:
            pass

        aux_errors = []
        aux_done = False
        for endpoint in endpoints:
            if endpoint:
                os.environ["HF_ENDPOINT"] = endpoint
            else:
                os.environ.pop("HF_ENDPOINT", None)
            try:
                print(f"[aux] Downloading {{label}} via {{endpoint or 'official HF'}}", flush=True)
                if filename:
                    hf_hub_download(
                        repo_id=repo_id,
                        filename=filename,
                        cache_dir=str(aux_cache),
                        endpoint=endpoint or "https://huggingface.co",
                    )
                else:
                    snapshot_download(
                        repo_id=repo_id,
                        cache_dir=str(aux_cache),
                        endpoint=endpoint or "https://huggingface.co",
                    )
                print(f"[aux] Completed: {{label}}", flush=True)
                aux_done = True
                break
            except Exception as exc:
                aux_errors.append(f"{{endpoint or 'official HF'}}: {{exc}}")
                print(f"[aux] Failed on {{endpoint or 'official HF'}}: {{exc}}", flush=True)
        if not aux_done:
            raise SystemExit(f"Failed to download auxiliary repo {{label}}: " + " | ".join(aux_errors))
""".strip()


def _build_direct_download_script(
    *,
    specs: tuple[DirectDownloadSpec, ...],
    mirror: ProvisionMirror,
    target_dir: Path,
    model_store_root: Path,
) -> str:
    use_china_mirror = mirror in {ProvisionMirror.auto, ProvisionMirror.modelscope, ProvisionMirror.hf_mirror}
    serialized_specs = []
    for spec in specs:
        urls = list(spec.urls)
        if not use_china_mirror:
            # Prefer direct upstream URLs when the user explicitly chose official HuggingFace/upstream.
            official = [url for url in urls if not url.startswith(("https://ghfast.top/", "https://gh-proxy.com/"))]
            mirrors = [url for url in urls if url not in official]
            urls = [*official, *mirrors]
        serialized_specs.append(
            {
                "rel_path": spec.rel_path,
                "urls": urls,
                "sha256": spec.sha256,
                "min_bytes": spec.min_bytes,
                "extract_zip": spec.extract_zip,
                "zip_members": list(spec.zip_members),
                "extract_subdir": spec.extract_subdir,
                "strip_top_dir": spec.strip_top_dir,
                "marker_relpaths": list(spec.marker_relpaths),
                "target_base": spec.target_base,
            }
        )
    payload = {
        "specs": serialized_specs,
        "target_dir": str(target_dir),
        "model_store_root": str(model_store_root),
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    return f"""
import hashlib, json, shutil, tempfile, urllib.error, urllib.request, zipfile
from pathlib import Path

cfg = json.loads({encoded!r})
target_dir = Path(cfg["target_dir"]).resolve()
model_store_root = Path(cfg["model_store_root"]).resolve()

def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().lower()

def file_valid(path: Path, expected_sha256, min_bytes: int) -> bool:
    if not path.is_file():
        return False
    if path.stat().st_size < max(1, int(min_bytes)):
        return False
    if expected_sha256 and sha256_file(path) != str(expected_sha256).lower():
        return False
    return True

def download_with_resume(urls, dest_path: Path, expected_sha256, min_bytes: int):
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = dest_path.with_name(dest_path.name + ".part")
    errors = []
    for url in urls:
        try:
            existing_size = part_path.stat().st_size if part_path.is_file() else 0
            headers = {{"User-Agent": "OpenTTS-Studio/1.0"}}
            if existing_size > 0:
                headers["Range"] = f"bytes={{existing_size}}-"
            print(f"[direct] Downloading {{dest_path.name}}: {{url}}", flush=True)
            req = urllib.request.Request(url, headers=headers)
            try:
                resp = urllib.request.urlopen(req, timeout=180)
            except urllib.error.HTTPError as http_err:
                if http_err.code == 416 and existing_size > 0:
                    part_path.unlink(missing_ok=True)
                    existing_size = 0
                    req = urllib.request.Request(url, headers={{"User-Agent": "OpenTTS-Studio/1.0"}})
                    resp = urllib.request.urlopen(req, timeout=180)
                else:
                    raise
            with resp:
                status = getattr(resp, "status", 200)
                append = status == 206 and existing_size > 0
                mode = "ab" if append else "wb"
                written = existing_size if append else 0
                content_length = resp.headers.get("Content-Length")
                total_size = (written + int(content_length)) if (content_length and content_length.isdigit()) else None
                last_bucket = -1
                with part_path.open(mode) as out:
                    while True:
                        chunk = resp.read(1024 * 1024)
                        if not chunk:
                            break
                        out.write(chunk)
                        written += len(chunk)
                        if total_size and total_size > 0:
                            pct = int(written * 100 / total_size)
                            bucket = pct // 10
                            if bucket > last_bucket:
                                last_bucket = bucket
                                print(f"[direct] {{dest_path.name}}: {{pct}}% ({{written // (1024 * 1024)}} MB)", flush=True)
            if not file_valid(part_path, expected_sha256, min_bytes):
                actual_size = part_path.stat().st_size if part_path.is_file() else 0
                part_path.unlink(missing_ok=True)
                raise RuntimeError(f"Validation failed for {{dest_path.name}} (size={{actual_size}})")
            part_path.replace(dest_path)
            print(f"[direct] Completed {{dest_path.name}} ({{dest_path.stat().st_size}} bytes)", flush=True)
            return
        except Exception as exc:
            errors.append(f"{{url}}: {{exc}}")
            print(f"[direct] Mirror failed for {{dest_path.name}}: {{exc}}", flush=True)
    raise SystemExit(f"All mirrors failed for {{dest_path.name}}: " + " | ".join(errors))

def extract_archive(archive_path: Path, extract_dir: Path, strip_top_dir: bool, zip_members):
    extract_dir.mkdir(parents=True, exist_ok=True)
    allowed = {{m.replace("\\\\", "/").lstrip("/") for m in (zip_members or [])}}
    with zipfile.ZipFile(archive_path, "r") as zf:
        names = [info.filename for info in zf.infolist() if info.filename and not info.filename.startswith("__MACOSX")]
        top_dirs = {{Path(name).parts[0] for name in names if Path(name).parts}}
        strip_prefix = next(iter(top_dirs)) if (strip_top_dir and len(top_dirs) == 1) else None
        for info in zf.infolist():
            rel_parts = Path(info.filename).parts
            if not rel_parts or rel_parts[0] == "__MACOSX":
                continue
            if strip_prefix and rel_parts[0] == strip_prefix:
                rel_parts = rel_parts[1:]
            if not rel_parts:
                continue
            normalized = "/".join(rel_parts)
            if allowed and normalized not in allowed and Path(normalized).name not in allowed:
                continue
            dest = (extract_dir.joinpath(*rel_parts)).resolve()
            if not dest.is_relative_to(extract_dir.resolve()):
                raise RuntimeError(f"Unsafe zip member path: {{info.filename}}")
            if info.is_dir():
                dest.mkdir(parents=True, exist_ok=True)
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src, dest.open("wb") as dst:
                    shutil.copyfileobj(src, dst)

for spec in cfg["specs"]:
    base = model_store_root if spec["target_base"] == "model_store_root" else target_dir
    if spec["extract_zip"]:
        extract_dir = (base / spec["extract_subdir"]) if spec.get("extract_subdir") else base
        markers = spec.get("marker_relpaths") or []
        if markers and all((extract_dir / rel).is_file() for rel in markers):
            print(f"[direct] Already extracted: {{extract_dir}}", flush=True)
            continue
        cache_dir = extract_dir / ".download-cache"
        archive_path = cache_dir / Path(spec["rel_path"]).name
        try:
            if not file_valid(archive_path, spec.get("sha256"), spec["min_bytes"]):
                download_with_resume(spec["urls"], archive_path, spec.get("sha256"), spec["min_bytes"])
            print(f"[direct] Extracting {{archive_path.name}} -> {{extract_dir}}", flush=True)
            extract_archive(archive_path, extract_dir, bool(spec.get("strip_top_dir", True)), spec.get("zip_members"))
        finally:
            shutil.rmtree(cache_dir, ignore_errors=True)
    else:
        dest = base / spec["rel_path"]
        if file_valid(dest, spec.get("sha256"), spec["min_bytes"]):
            print(f"[direct] Already present: {{dest}}", flush=True)
            continue
        download_with_resume(spec["urls"], dest, spec.get("sha256"), spec["min_bytes"])
""".strip()


def _build_qwen_cuda_overlay_script(
    *,
    source_runtime_dir: Path,
    target_runtime_dir: Path,
    cuda_backend_dir: Path,
    download_cache_dir: Path,
    use_china_mirror: bool,
) -> str:
    llama_urls = list(_github_mirror_urls(_QWEN_CUDA_LLAMA_URL))
    cudart_urls = list(_github_mirror_urls(_QWEN_CUDA_CUDART_URL))
    if not use_china_mirror:
        llama_urls.reverse()
        cudart_urls.reverse()
    payload = {
        "source_runtime_dir": str(source_runtime_dir),
        "target_runtime_dir": str(target_runtime_dir),
        "cuda_backend_dir": str(cuda_backend_dir),
        "download_cache_dir": str(download_cache_dir),
        "use_china_mirror": use_china_mirror,
        "tuna_pypi": _TUNA_PYPI_URL,
        "ort_version": _QWEN_CUDA_ORT_VERSION,
        "cuda_packages": list(_QWEN_CUDA_PYTHON_PACKAGES),
        "assets": {
            "llama": {"urls": llama_urls, "sha256": _QWEN_CUDA_LLAMA_SHA256, "filename": f"llama-{_QWEN_LLAMA_CUDA_RELEASE}-llama.zip"},
            "cudart": {"urls": cudart_urls, "sha256": _QWEN_CUDA_CUDART_SHA256, "filename": f"llama-{_QWEN_LLAMA_CUDA_RELEASE}-cudart.zip"},
        },
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    return f"""
import hashlib, json, os, shutil, subprocess, sys, tempfile, urllib.request, zipfile
from pathlib import Path

cfg = json.loads({encoded!r})
source_rt = Path(cfg["source_runtime_dir"]).resolve()
target_rt = Path(cfg["target_runtime_dir"]).resolve()
backend_dir = Path(cfg["cuda_backend_dir"]).resolve()
cache_dir = Path(cfg["download_cache_dir"]).resolve()
shared_dlls = {{"cublas64_12.dll", "cublaslt64_12.dll", "cudart64_12.dll"}}

def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for b in iter(lambda: f.read(1024 * 1024), b""):
            h.update(b)
    return h.hexdigest().lower()

def download_verified(urls, dest: Path, expected_sha: str):
    if dest.is_file() and sha256_file(dest) == expected_sha.lower():
        print(f"[qwen-cuda] Cached: {{dest.name}}", flush=True)
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    errors = []
    for url in urls:
        try:
            print(f"[qwen-cuda] Downloading {{dest.name}}: {{url}}", flush=True)
            req = urllib.request.Request(url, headers={{"User-Agent": "OpenTTS-Local-CUDA-Installer"}})
            with urllib.request.urlopen(req, timeout=180) as resp, part.open("wb") as out:
                shutil.copyfileobj(resp, out, length=1024 * 1024)
            if sha256_file(part) != expected_sha.lower():
                part.unlink(missing_ok=True)
                raise RuntimeError("SHA-256 mismatch")
            part.replace(dest)
            return
        except Exception as exc:
            errors.append(f"{{url}}: {{exc}}")
            part.unlink(missing_ok=True)
    raise SystemExit("CUDA archive download failed: " + " | ".join(errors))

def extract_flat(archive: Path, out_dir: Path):
    with tempfile.TemporaryDirectory(prefix="open-tts-llama-cuda-") as tmp:
        with zipfile.ZipFile(archive) as zf:
            zf.extractall(tmp)
        for item in Path(tmp).rglob("*"):
            if item.is_file():
                out_dir.mkdir(parents=True, exist_ok=True)
                shutil.copy2(item, out_dir / item.name)

def run_cmd(cmd, env=None):
    res = subprocess.run(cmd, env=env, check=False)
    if res.returncode != 0:
        raise SystemExit(f"CUDA runtime command failed ({{res.returncode}}): {{cmd[0]}}")

staging_rt = target_rt.with_name(f"{{target_rt.name}}.installing")
staging_backend = backend_dir.with_name(f"{{backend_dir.name}}.installing")
shutil.rmtree(staging_rt, ignore_errors=True)
shutil.rmtree(staging_backend, ignore_errors=True)

try:
    payload_dir = staging_backend / ".payload"
    payload_dir.mkdir(parents=True, exist_ok=True)
    for asset in cfg["assets"].values():
        archive = cache_dir / asset["filename"]
        download_verified(asset["urls"], archive, asset["sha256"])
        extract_flat(archive, payload_dir)
    for engine_name in ("asr", "aligner"):
        engine_bin = staging_backend / engine_name / "bin"
        engine_bin.mkdir(parents=True, exist_ok=True)
        for dll in payload_dir.glob("*.dll"):
            if dll.name.lower() not in shared_dlls:
                shutil.copy2(dll, engine_bin / dll.name)
    shutil.rmtree(payload_dir, ignore_errors=True)

    # Build a standalone root-python layout so Qwen3-runtime-cuda/python.exe
    # sits directly beside Lib/site-packages as expected by qwen_runtime.py.
    if (source_rt / "python.exe").is_file():
        shutil.copytree(source_rt, staging_rt)
    else:
        base_py = Path(sys.base_prefix)
        ignore = shutil.ignore_patterns("site-packages", "__pycache__", "include", "libs", "Scripts")
        shutil.copytree(base_py, staging_rt, ignore=ignore)
        src_sp = source_rt / "Lib" / "site-packages"
        dst_sp = staging_rt / "Lib" / "site-packages"
        dst_sp.parent.mkdir(parents=True, exist_ok=True)
        if src_sp.is_dir():
            shutil.copytree(src_sp, dst_sp)
        else:
            dst_sp.mkdir(parents=True, exist_ok=True)
        run_cmd([str(staging_rt / "python.exe"), "-m", "ensurepip", "--upgrade"])

    cuda_python = staging_rt / "python.exe"
    run_cmd([str(cuda_python), "-m", "pip", "uninstall", "-y", "onnxruntime-directml", "onnxruntime"])
    pip_cmd = [
        str(cuda_python),
        "-m",
        "pip",
        "install",
        "--disable-pip-version-check",
        *(["-i", cfg["tuna_pypi"]] if cfg["use_china_mirror"] else []),
        f"onnxruntime-gpu=={{cfg['ort_version']}}",
        *cfg["cuda_packages"],
        "numpy>=1.26.0",
        "gguf>=0.14.0",
        "soundfile>=0.12.1",
    ]
    run_cmd(pip_cmd)

    if target_rt.exists():
        shutil.rmtree(target_rt)
    if backend_dir.exists():
        shutil.rmtree(backend_dir)
    staging_rt.replace(target_rt)
    staging_backend.replace(backend_dir)
    print(f"[qwen-cuda] Ready: {{target_rt}}", flush=True)
except Exception:
    shutil.rmtree(staging_rt, ignore_errors=True)
    shutil.rmtree(staging_backend, ignore_errors=True)
    raise
""".strip()


class ModelProvisionJobStore:
    def __init__(self, jobs_file: Path):
        self.jobs_file = jobs_file
        self._lock = threading.RLock()

    def list(self, limit: int = 50) -> list[ProvisionJobInfo]:
        with self._lock:
            return sorted(self._load().values(), key=lambda item: item.created_at, reverse=True)[:limit]

    def get(self, job_id: str) -> ProvisionJobInfo | None:
        with self._lock:
            return self._load().get(job_id)

    def create(
        self,
        *,
        recipe: ProvisionRecipe,
        request: ProvisionJobRequest,
        target_dir: Path,
        log_file: Path,
        retry_of: str | None = None,
    ) -> ProvisionJobInfo:
        with self._lock:
            job = ProvisionJobInfo(
                id=uuid4().hex,
                model_id=recipe.model_id,
                display_name=recipe.display_name,
                status=ProvisionJobStatus.queued,
                stage="queued",
                progress_percent=0,
                mirror=request.mirror,
                device=request.device,
                target_dir=str(target_dir),
                activate=request.activate,
                run_smoke_test=request.run_smoke_test,
                log_file=str(log_file),
                events=[TaskEvent(stage="queued", message=f"已加入 {recipe.display_name} 自动安装队列。")],
                retry_of=retry_of,
            )
            return self._save_job(job)

    def update(self, job_id: str, **fields: Any) -> ProvisionJobInfo:
        with self._lock:
            job = self._require(job_id)
            return self._save_job(job.model_copy(update=fields))

    def report_stage(self, job_id: str, stage: str, progress: int, message: str, *, level: str = "info") -> ProvisionJobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status == ProvisionJobStatus.cancelled:
                return job
            events = [*job.events, TaskEvent(stage=stage, message=message, level=level)][-40:]
            return self._save_job(
                job.model_copy(
                    update={
                        "status": ProvisionJobStatus.running,
                        "stage": stage,
                        "progress_percent": max(0, min(99, progress)),
                        "started_at": job.started_at or utc_now(),
                        "events": events,
                    }
                )
            )

    def append_logs(self, job_id: str, lines: list[str]) -> None:
        if not lines:
            return
        with self._lock:
            job = self._load().get(job_id)
            if job is None:
                return
            recent = [*job.recent_logs, *lines][-60:]
            self._save_job(job.model_copy(update={"recent_logs": recent}))

    def mark_completed(
        self,
        job_id: str,
        *,
        message: str,
        smoke_test_audio_url: str | None = None,
        smoke_test_duration_seconds: float | None = None,
    ) -> ProvisionJobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status == ProvisionJobStatus.cancelled:
                return job
            events = [*job.events, TaskEvent(stage="completed", message=message)][-40:]
            return self._save_job(
                job.model_copy(
                    update={
                        "status": ProvisionJobStatus.completed,
                        "stage": "completed",
                        "progress_percent": 100,
                        "smoke_test_audio_url": smoke_test_audio_url,
                        "smoke_test_duration_seconds": smoke_test_duration_seconds,
                        "error": None,
                        "events": events,
                        "completed_at": utc_now(),
                    }
                )
            )

    def mark_failed(self, job_id: str, error: str) -> ProvisionJobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status == ProvisionJobStatus.cancelled:
                return job
            cleaned = str(error).strip()[:1500] or "模型自动安装失败。"
            events = [*job.events, TaskEvent(stage="failed", message=cleaned, level="error")][-40:]
            return self._save_job(
                job.model_copy(
                    update={
                        "status": ProvisionJobStatus.failed,
                        "stage": "failed",
                        "error": cleaned,
                        "events": events,
                        "completed_at": utc_now(),
                    }
                )
            )

    def cancel(self, job_id: str) -> ProvisionJobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status == ProvisionJobStatus.cancelled:
                return job
            if job.status not in {ProvisionJobStatus.queued, ProvisionJobStatus.running}:
                raise ProvisionError("仅排队中或安装中的任务可以取消。")
            events = [*job.events, TaskEvent(stage="cancelled", message="用户取消了模型自动安装任务。", level="warning")][-40:]
            return self._save_job(
                job.model_copy(
                    update={
                        "status": ProvisionJobStatus.cancelled,
                        "stage": "cancelled",
                        "error": "用户取消了模型自动安装任务。",
                        "events": events,
                        "completed_at": utc_now(),
                    }
                )
            )

    def recover_after_restart(self) -> None:
        with self._lock:
            jobs = self._load()
            changed = False
            for job_id, job in list(jobs.items()):
                if job.status not in {ProvisionJobStatus.queued, ProvisionJobStatus.running}:
                    continue
                events = [
                    *job.events,
                    TaskEvent(stage="interrupted", message="本地服务重启导致安装中断；可直接点击重试继续（已下载文件会自动复用）。", level="warning"),
                ][-40:]
                jobs[job_id] = job.model_copy(
                    update={
                        "status": ProvisionJobStatus.failed,
                        "stage": "interrupted",
                        "error": "本地服务已重启，安装任务中断；请点击重试继续。",
                        "events": events,
                        "completed_at": utc_now(),
                    }
                )
                changed = True
            if changed:
                self._save(jobs)

    def _require(self, job_id: str) -> ProvisionJobInfo:
        job = self._load().get(job_id)
        if job is None:
            raise KeyError(job_id)
        return job

    def _save_job(self, job: ProvisionJobInfo) -> ProvisionJobInfo:
        jobs = self._load()
        jobs[job.id] = job
        self._save(jobs)
        return job

    def _load(self) -> dict[str, ProvisionJobInfo]:
        if not self.jobs_file.is_file():
            return {}
        try:
            raw = json.loads(self.jobs_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        items = raw.get("provisions", []) if isinstance(raw, dict) else []
        jobs: dict[str, ProvisionJobInfo] = {}
        for item in items:
            try:
                job = ProvisionJobInfo.model_validate(item)
            except Exception:
                continue
            jobs[job.id] = job
        return jobs

    def _save(self, jobs: dict[str, ProvisionJobInfo]) -> None:
        recent = sorted(jobs.values(), key=lambda item: item.created_at, reverse=True)[:MAX_STORED_PROVISION_JOBS]
        self.jobs_file.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.jobs_file.with_suffix(".tmp")
        temporary.write_text(
            json.dumps({"provisions": [job.model_dump(mode="json") for job in recent]}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        temporary.replace(self.jobs_file)


CommandRunner = Callable[[list[str], Path, dict[str, str], Path, str], None]
SmokeTester = Callable[[ProvisionRecipe, Path, Settings], SpeechResult | None]
WeightVerifier = Callable[[ProvisionRecipe, Path], list[str]]
SettingsReloadedCallback = Callable[[Settings], None]

_settings_reloaded_callbacks: list[SettingsReloadedCallback] = []
_callbacks_lock = threading.RLock()


def register_settings_reloaded_callback(callback: SettingsReloadedCallback) -> None:
    """Register a callback notified whenever provisioning activates updated settings."""

    with _callbacks_lock:
        if callback not in _settings_reloaded_callbacks:
            _settings_reloaded_callbacks.append(callback)


def _notify_settings_reloaded(settings: Settings, extra: SettingsReloadedCallback | None = None) -> None:
    with _callbacks_lock:
        callbacks = list(_settings_reloaded_callbacks)
    if extra is not None and extra not in callbacks:
        callbacks.insert(0, extra)
    for callback in callbacks:
        try:
            callback(settings)
        except Exception:
            pass


def _build_tool_settings_patch(
    recipe: ProvisionRecipe,
    target_dir: Path,
    venv_python: Path | None,
    model_store_root: Path,
    *,
    qwen_cuda_installed: bool = False,
) -> dict[str, Path]:
    patch: dict[str, Path] = {}
    if recipe.model_id == "deepfilternet3":
        patch["deepfilternet3_root"] = target_dir
    elif recipe.model_id == "mossformer2_se_48k":
        patch["mossformer2_se_root"] = target_dir
        if venv_python is not None:
            patch["audio_enhancement_python"] = venv_python
    elif recipe.model_id == "sensevoice":
        patch["sensevoice_model_dir"] = target_dir
        if venv_python is not None:
            patch["sensevoice_python"] = venv_python
    elif recipe.model_id in {"mdx_vocals", "mdx_karaoke", "mdx23c_instvoc_hq"}:
        patch["audio_separation_root"] = target_dir
        if venv_python is not None:
            patch["audio_separation_python"] = venv_python
    elif recipe.model_id == "qwen3_asr":
        capswriter_root = model_store_root / "CapsWriter-Offline"
        patch["qwen_asr_model_dir"] = target_dir
        patch["qwen_asr_capswriter_root"] = capswriter_root
        patch["alignment_capswriter_root"] = capswriter_root
        if venv_python is not None:
            patch["qwen_asr_python"] = venv_python
            patch["alignment_python"] = venv_python
        if qwen_cuda_installed:
            patch["qwen_cuda_python"] = model_store_root / "Qwen3-runtime-cuda" / "python.exe"
            patch["qwen_cuda_backend_dir"] = capswriter_root / ".open-tts-backends" / "cuda"
    elif recipe.model_id == "qwen3_aligner":
        capswriter_root = model_store_root / "CapsWriter-Offline"
        patch["alignment_aligner_model_dir"] = target_dir
        patch["alignment_capswriter_root"] = capswriter_root
        patch["qwen_asr_capswriter_root"] = capswriter_root
        if venv_python is not None:
            patch["alignment_python"] = venv_python
            patch["qwen_asr_python"] = venv_python
        if qwen_cuda_installed:
            patch["qwen_cuda_python"] = model_store_root / "Qwen3-runtime-cuda" / "python.exe"
            patch["qwen_cuda_backend_dir"] = capswriter_root / ".open-tts-backends" / "cuda"
    return patch


class ModelProvisionRunner:
    def __init__(
        self,
        store: ModelProvisionJobStore,
        *,
        settings_provider: Callable[[], Settings] = get_settings,
        env_detector: Callable[[Settings], ProvisionEnvironment] = detect_provision_environment,
        command_runner: CommandRunner | None = None,
        smoke_tester: SmokeTester | None = None,
        weight_verifier: WeightVerifier | None = None,
        on_settings_reloaded: SettingsReloadedCallback | None = None,
        start_worker: bool = True,
    ):
        self.store = store
        self.settings_provider = settings_provider
        self.env_detector = env_detector
        self._custom_command_runner = command_runner
        self._custom_smoke_tester = smoke_tester
        self._custom_weight_verifier = weight_verifier
        self._on_settings_reloaded = on_settings_reloaded
        self._start_worker = start_worker
        self._queue: queue.Queue[str] = queue.Queue()
        self._cancel_lock = threading.Lock()
        self._cancelled_ids: set[str] = set()
        self._active_job_id: str | None = None
        self._active_process: subprocess.Popen | None = None
        self._worker: threading.Thread | None = None
        self.store.recover_after_restart()
        if start_worker:
            self._ensure_worker()

    def _ensure_worker(self) -> None:
        if self._worker is not None and self._worker.is_alive():
            return
        self._worker = threading.Thread(target=self._run_loop, name="opentts-model-provisioner", daemon=True)
        self._worker.start()

    def enqueue(self, request: ProvisionJobRequest, *, retry_of: str | None = None) -> ProvisionJobInfo:
        recipe = PROVISION_RECIPES.get(request.model_id)
        if recipe is None:
            raise ProvisionError(f"未知模型：{request.model_id}")
        if not recipe.installable:
            raise ProvisionError(f"{recipe.display_name} 暂未支持一键自动安装（规划：{recipe.phase}）。{recipe.note or ''}")

        settings = self.settings_provider()
        if request.target_dir and request.target_dir.strip():
            target_dir = Path(request.target_dir.strip()).expanduser().resolve(strict=False)
            if _is_legacy_pack(recipe.model_id, target_dir):
                raise ProvisionError("所选目录包含旧版懒人包文件；为保护原有模型，请选择新的空目录或使用默认自管目录。")
        else:
            target_dir, _ = resolve_default_target_dir(recipe, settings)

        # Prevent duplicate concurrent installs of the same model.
        for existing in self.store.list(limit=20):
            if existing.model_id == recipe.model_id and existing.status in {ProvisionJobStatus.queued, ProvisionJobStatus.running}:
                raise ProvisionError(f"{recipe.display_name} 已有正在进行的安装任务（{existing.id[:8]}），请等待完成或先取消。")

        log_dir = _provision_log_dir(settings)
        log_dir.mkdir(parents=True, exist_ok=True)
        # Create job first with provisional log path updated immediately.
        temp_id = uuid4().hex
        log_file = log_dir / f"{recipe.model_id}-{temp_id[:8]}.log"
        job = self.store.create(
            recipe=recipe,
            request=request,
            target_dir=target_dir,
            log_file=log_file,
            retry_of=retry_of,
        )
        if self._start_worker:
            self._ensure_worker()
            self._queue.put(job.id)
        return job

    def cancel(self, job_id: str) -> ProvisionJobInfo:
        job = self.store.cancel(job_id)
        with self._cancel_lock:
            self._cancelled_ids.add(job_id)
            if self._active_job_id == job_id and self._active_process is not None:
                self._terminate_process_tree(self._active_process)
        return job

    def retry(self, job_id: str) -> ProvisionJobInfo:
        previous = self.store.get(job_id)
        if previous is None:
            raise KeyError(job_id)
        if previous.status not in {ProvisionJobStatus.failed, ProvisionJobStatus.cancelled}:
            raise ProvisionError("仅失败或已取消的安装任务可以重试。")
        request = ProvisionJobRequest(
            model_id=previous.model_id,
            mirror=previous.mirror,
            device=previous.device,
            target_dir=previous.target_dir,
            activate=previous.activate,
            run_smoke_test=previous.run_smoke_test,
        )
        return self.enqueue(request, retry_of=previous.id)

    def _is_cancelled(self, job_id: str) -> bool:
        with self._cancel_lock:
            if job_id in self._cancelled_ids:
                return True
        current = self.store.get(job_id)
        return current is not None and current.status == ProvisionJobStatus.cancelled

    def _check_cancelled(self, job_id: str) -> None:
        if self._is_cancelled(job_id):
            raise ProvisionError("用户取消了模型自动安装任务。")

    @staticmethod
    def _terminate_process_tree(process: subprocess.Popen) -> None:
        if process.poll() is not None:
            return
        if os.name == "nt":
            try:
                subprocess.run(
                    ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                    capture_output=True,
                    check=False,
                    timeout=5,
                    creationflags=_creationflags(),
                )
                return
            except Exception:
                pass
        try:
            process.terminate()
            process.wait(timeout=3)
        except Exception:
            try:
                process.kill()
            except Exception:
                pass

    def _run_loop(self) -> None:
        while True:
            job_id = self._queue.get()
            try:
                self.run_job(job_id)
            except Exception:
                pass
            finally:
                self._queue.task_done()

    def _run_command(self, command: list[str], cwd: Path, env: dict[str, str], log_file: Path, job_id: str) -> None:
        self._check_cancelled(job_id)
        if self._custom_command_runner is not None:
            self._custom_command_runner(command, cwd, env, log_file, job_id)
            self._check_cancelled(job_id)
            return

        log_file.parent.mkdir(parents=True, exist_ok=True)
        cwd.mkdir(parents=True, exist_ok=True)
        tail_buffer: deque[str] = deque(maxlen=25)
        pending_flush: list[str] = []

        with log_file.open("a", encoding="utf-8", errors="replace") as log_handle:
            log_handle.write(f"\n$ {' '.join(command)}\n")
            log_handle.flush()
            process = subprocess.Popen(
                command,
                cwd=str(cwd),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=_creationflags(),
            )
            with self._cancel_lock:
                self._active_job_id = job_id
                self._active_process = process
                already_cancelled = job_id in self._cancelled_ids
            if already_cancelled:
                self._terminate_process_tree(process)

            try:
                assert process.stdout is not None
                for raw_line in process.stdout:
                    line = raw_line.rstrip("\r\n")
                    log_handle.write(line + "\n")
                    log_handle.flush()
                    cleaned = _clean_log_line(line)
                    if cleaned:
                        tail_buffer.append(cleaned)
                        if not pending_flush or pending_flush[-1] != cleaned:
                            pending_flush.append(cleaned)
                        if len(pending_flush) >= 6:
                            self.store.append_logs(job_id, pending_flush)
                            pending_flush.clear()
                if pending_flush:
                    self.store.append_logs(job_id, pending_flush)
                    pending_flush.clear()
                returncode = process.wait()
            finally:
                with self._cancel_lock:
                    if self._active_process is process:
                        self._active_process = None
                    if self._active_job_id == job_id:
                        self._active_job_id = None

        self._check_cancelled(job_id)
        if returncode != 0:
            excerpt = " | ".join(list(tail_buffer)[-4:])
            raise ProvisionError(f"命令执行失败（退出码 {returncode}）：{excerpt or command[0]}")

    def _default_smoke_test(self, recipe: ProvisionRecipe, target_dir: Path, settings: Settings) -> SpeechResult:
        with local_gpu_generation_lock:
            resolved = resolve_runtime_settings(settings)
            if recipe.model_id == "voxcpm2":
                resolved = resolved.model_copy(update={"voxcpm2_root": target_dir})
                release_conflicting_runtimes(recipe.model_id, resolved)
                adapter = VoxCpm2Adapter(settings=resolved)
                result = adapter.synthesize(
                    SpeechRequest(
                        model=recipe.model_id,
                        input=recipe.smoke_test_text,
                        voice_prompt=recipe.smoke_test_voice_prompt,
                        response_format="wav",
                    )
                )
            elif recipe.model_id == "indextts2":
                resolved = resolved.model_copy(update={"indextts2_root": target_dir})
                release_conflicting_runtimes(recipe.model_id, resolved)
                adapter = IndexTts2Adapter(settings=resolved)
                prompt_audio = adapter.default_prompt_audio
                if not prompt_audio.is_file():
                    prompt_audio = target_dir / "smoke-reference.wav"
                    write_sine_wav(prompt_audio, duration_seconds=1.5)
                result = adapter.synthesize(
                    SpeechRequest(
                        model=recipe.model_id,
                        input=recipe.smoke_test_text,
                        reference_audio=str(prompt_audio),
                        response_format="wav",
                    )
                )
            elif recipe.model_id == "breeze_tts2":
                resolved = resolved.model_copy(update={"breeze_tts2_root": target_dir})
                release_conflicting_runtimes(recipe.model_id, resolved)
                adapter = BreezeTts2Adapter(settings=resolved)
                result = adapter.synthesize(
                    SpeechRequest(
                        model=recipe.model_id,
                        input=recipe.smoke_test_text,
                        voice_prompt=recipe.smoke_test_voice_prompt,
                        response_format="wav",
                    )
                )
            else:
                raise ProvisionError(f"{recipe.display_name} 暂未实现默认冒烟验证器。")
            if not Path(result.file_path).is_file() or result.duration_seconds <= 0:
                raise ProvisionError("冒烟合成未产出有效 WAV 音频。")
            return result

    def _runtime_has_modules(self, python_executable: Path, modules: tuple[str, ...]) -> bool:
        if not modules or not python_executable.is_file():
            return False
        probe = "; ".join(f"import {mod}" for mod in modules)
        try:
            completed = subprocess.run(
                [str(python_executable), "-c", probe],
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
                creationflags=_creationflags(),
            )
            return completed.returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def _default_tool_smoke_test(
        self,
        recipe: ProvisionRecipe,
        target_dir: Path,
        venv_python: Path | None,
        settings: Settings,
    ) -> tuple[str | None, float | None, str]:
        if recipe.model_id == "deepfilternet3":
            exe_name = "deep-filter.exe" if os.name == "nt" else "deep-filter"
            executable = target_dir / exe_name
            archive = target_dir / "DeepFilterNet3_onnx.tar.gz"
            if not executable.is_file() or not archive.is_file():
                resolved_exe, resolved_archive, _ = resolve_deepfilternet3_native(settings)
                executable = resolved_exe or executable
                archive = resolved_archive or archive
            if not executable.is_file() or not archive.is_file():
                raise ProvisionError("DeepFilterNet3 冒烟自检失败：缺少原生 deep-filter 组件或 ONNX 权重。")
            with tempfile.TemporaryDirectory(prefix="opentts-df3-smoke-") as tmp_root:
                tmp_dir = Path(tmp_root)
                input_wav = tmp_dir / "probe.wav"
                out_dir = tmp_dir / "out"
                out_dir.mkdir(parents=True, exist_ok=True)
                write_sine_wav(input_wav, sample_rate=48000, duration_seconds=0.5)
                completed = subprocess.run(
                    [
                        str(executable),
                        "--model",
                        str(archive),
                        "--compensate-delay",
                        "--output-dir",
                        str(out_dir),
                        str(input_wav),
                    ],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=60,
                    check=False,
                    creationflags=_creationflags(),
                )
                generated = out_dir / input_wav.name
                if completed.returncode != 0 or not generated.is_file() or generated.stat().st_size <= 44:
                    detail = (completed.stderr or completed.stdout or "").strip()[:300]
                    raise ProvisionError(f"DeepFilterNet3 冒烟探针失败：{detail or '未产出有效降噪 WAV'}")
            return None, 0.5, "原生 DeepFilterNet3 0.5 秒降噪探针通过"

        model_store_root = _resolve_model_store_root(settings)
        weights_dir = target_dir if recipe.weights_subdir in {"", "."} else (target_dir / recipe.weights_subdir)
        if not _has_weight_files(weights_dir, recipe, target_dir=target_dir, model_store_root=model_store_root):
            raise ProvisionError(f"{recipe.display_name} 冒烟自检失败：关键模型文件缺失。")

        if recipe.model_id in {"mdx_vocals", "mdx_karaoke"}:
            model_data_file = weights_dir / "model_data" / "model_data.json"
            try:
                parsed = json.loads(model_data_file.read_text(encoding="utf-8"))
                if not isinstance(parsed, dict) or not parsed:
                    raise ValueError("empty model_data.json")
            except Exception as exc:
                raise ProvisionError(f"UVR model_data.json 校验失败：{exc}") from exc

        if recipe.smoke_import_modules:
            if venv_python is None or not venv_python.is_file():
                raise ProvisionError(f"{recipe.display_name} 冒烟自检失败：未找到运行时 Python。")
            if not self._runtime_has_modules(venv_python, recipe.smoke_import_modules):
                raise ProvisionError(
                    f"{recipe.display_name} 运行时导入探针失败：无法导入 {', '.join(recipe.smoke_import_modules)}。"
                )

        return None, None, f"{recipe.display_name} 文件与运行时探针通过"

    def run_job(self, job_id: str) -> ProvisionJobInfo:
        job = self.store.get(job_id)
        if job is None:
            raise KeyError(job_id)
        if job.status == ProvisionJobStatus.cancelled:
            return job

        recipe = PROVISION_RECIPES[job.model_id]
        settings = self.settings_provider()
        model_store_root = _resolve_model_store_root(settings)
        target_dir = Path(job.target_dir)
        log_file = Path(job.log_file) if job.log_file else (_provision_log_dir(settings) / f"{job.id}.log")

        try:
            self.store.report_stage(job_id, "probing_environment", 6, "正在检测显卡 CUDA、磁盘空间与 Python/uv 环境。")
            env_info = self.env_detector(settings)
            self._check_cancelled(job_id)

            min_required_gb = (
                max(0.2, recipe.estimated_disk_gb * 0.6)
                if recipe.estimated_disk_gb < 1.0
                else max(2.0, recipe.estimated_disk_gb * 0.6)
            )
            if env_info.free_disk_gb is not None and env_info.free_disk_gb < min_required_gb:
                raise ProvisionError(
                    f"目标磁盘剩余空间不足（仅剩 {env_info.free_disk_gb:.1f} GB，{recipe.display_name} 预计需要约 {recipe.estimated_disk_gb:.1f} GB）。"
                )

            if recipe.requires_cuda:
                if job.device == ProvisionDevice.cpu:
                    raise ProvisionError(f"{recipe.display_name} 仅支持 NVIDIA CUDA（需原生 BF16），不支持 CPU 模式。")
                if not env_info.nvidia_gpu_detected:
                    raise ProvisionError(f"{recipe.display_name} 需要可用的 NVIDIA CUDA 显卡，当前环境未检测到 NVIDIA GPU。")
                if recipe.min_cuda_version is not None:
                    detected_cuda = _parse_cuda_version_tuple(env_info.cuda_version)
                    if detected_cuda is not None and detected_cuda < recipe.min_cuda_version:
                        min_label = f"{recipe.min_cuda_version[0]}.{recipe.min_cuda_version[1]}"
                        raise ProvisionError(
                            f"{recipe.display_name} 需要支持 CUDA {min_label}+ 的 NVIDIA 驱动（当前检测到 CUDA {env_info.cuda_version}）。"
                        )
                torch_index = recipe.required_torch_index or (
                    env_info.recommended_torch_index if env_info.recommended_torch_index != "cpu" else "cu124"
                )
            elif job.device == ProvisionDevice.cpu:
                torch_index = "cpu"
            elif job.device == ProvisionDevice.cuda:
                if not env_info.nvidia_gpu_detected:
                    raise ProvisionError("已指定 NVIDIA CUDA 模式，但当前环境未检测到可用 NVIDIA 显卡。")
                torch_index = env_info.recommended_torch_index if env_info.recommended_torch_index != "cpu" else "cu124"
            else:
                torch_index = env_info.recommended_torch_index

            effective_device_packages = (
                recipe.cuda_pip_packages if torch_index != "cpu" else recipe.cpu_pip_packages
            )
            effective_pip_packages = (*recipe.pip_packages, *effective_device_packages)
            needs_python_env = bool(recipe.install_pytorch or effective_pip_packages or recipe.modelscope_repo or recipe.huggingface_repo)

            self.store.update(job_id, torch_index=torch_index if needs_python_env else "native")
            target_dir.mkdir(parents=True, exist_ok=True)

            base_env = os.environ.copy()
            base_env["PYTHONIOENCODING"] = "utf-8"
            base_env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
            base_env["UV_LINK_MODE"] = "copy"

            venv_dir = _resolve_recipe_runtime_dir(recipe, target_dir, settings) if needs_python_env else None
            venv_python = _resolve_runtime_python(venv_dir) if venv_dir is not None else None
            runtime_existed_before = bool(venv_python and venv_python.is_file())

            # Stage 2: Create or reuse isolated virtual environment (skip when zero-Python native binary)
            if needs_python_env and venv_dir is not None and venv_python is not None:
                python_ver = recipe.python_version or "3.11"
                if runtime_existed_before:
                    self.store.report_stage(
                        job_id,
                        "creating_venv",
                        16,
                        f"已检测到可复用的共享 Python 运行时（{venv_dir.name}），跳过环境重建。",
                    )
                else:
                    self.store.report_stage(
                        job_id,
                        "creating_venv",
                        16,
                        f"正在创建独立 Python 环境（{'uv + Python ' + python_ver if env_info.uv_available else '本机 Python venv'}）。",
                    )
                    venv_dir.parent.mkdir(parents=True, exist_ok=True)
                    if env_info.uv_available and env_info.uv_path:
                        self._run_command(
                            [env_info.uv_path, "venv", str(venv_dir), "--python", python_ver, "--seed"],
                            target_dir,
                            base_env,
                            log_file,
                            job_id,
                        )
                    else:
                        self._run_command(
                            [env_info.python_executable, "-m", "venv", str(venv_dir)],
                            target_dir,
                            base_env,
                            log_file,
                            job_id,
                        )
                    venv_python = _resolve_runtime_python(venv_dir)

            use_china_pypi = job.mirror in {ProvisionMirror.auto, ProvisionMirror.modelscope, ProvisionMirror.hf_mirror}

            # Stage 2.5: Download upstream inference source checkout when required (e.g. IndexTTS2 / Breeze)
            if recipe.source_subdir and recipe.source_marker and recipe.source_archive_urls:
                source_dir = target_dir / recipe.source_subdir
                default_prompt_path = (target_dir / recipe.default_prompt_relpath) if recipe.default_prompt_relpath else None
                if (
                    recipe.model_id == "breeze_tts2"
                    and source_dir.is_dir()
                    and any(source_dir.iterdir())
                    and not has_breeze_tts2_source(source_dir)
                ):
                    raise ProvisionError(f"目标目录已存在不完整或异源的 {recipe.source_subdir} 目录；为避免误覆盖，请先清理或更换目标目录。")
                need_source = not (
                    has_breeze_tts2_source(source_dir)
                    if recipe.model_id == "breeze_tts2"
                    else (source_dir / recipe.source_marker).is_file()
                )
                need_prompt = bool(default_prompt_path and recipe.default_prompt_urls and not default_prompt_path.is_file())
                self.store.report_stage(
                    job_id,
                    "downloading_source",
                    24,
                    f"正在拉取 {recipe.display_name} 官方推理源码（{recipe.source_subdir}）。",
                )
                if need_source or need_prompt:
                    archive_urls = list(recipe.source_archive_urls)
                    prompt_urls = list(recipe.default_prompt_urls)
                    if not use_china_pypi:
                        archive_urls.reverse()
                        prompt_urls.reverse()
                    source_script = _build_source_download_script(
                        archive_urls=archive_urls,
                        source_dir=source_dir,
                        source_marker=recipe.source_marker,
                        default_prompt_path=default_prompt_path,
                        default_prompt_urls=prompt_urls,
                    )
                    script_python = str(venv_python) if venv_python is not None else sys.executable
                    self._run_command(
                        [script_python, "-c", source_script],
                        target_dir,
                        base_env,
                        log_file,
                        job_id,
                    )
                source_ok = (
                    has_breeze_tts2_source(source_dir)
                    if recipe.model_id == "breeze_tts2"
                    else (source_dir / recipe.source_marker).is_file()
                )
                if not source_ok:
                    raise ProvisionError(f"源码目录校验未通过：未找到 {source_dir / recipe.source_marker}。")

            torch_candidates = _torch_wheel_candidates(torch_index, use_china_pypi)
            active_torch_url = torch_candidates[0]

            # Stage 3: Install PyTorch matching detected CUDA/CPU (only when required by recipe)
            if recipe.install_pytorch and venv_python is not None:
                self.store.report_stage(
                    job_id,
                    "installing_pytorch",
                    34,
                    f"正在安装 PyTorch（目标加速：{torch_index.upper()}，{'优先国内镜像' if use_china_pypi else '官方源'}）。",
                )
                last_torch_error: Exception | None = None
                for idx, candidate_url in enumerate(torch_candidates):
                    if env_info.uv_available and env_info.uv_path:
                        torch_cmd = [
                            env_info.uv_path,
                            "pip",
                            "install",
                            "--python",
                            str(venv_python),
                            "--extra-index-url",
                            candidate_url,
                            "--index-strategy",
                            "unsafe-first-match",
                        ]
                        if use_china_pypi:
                            torch_cmd.extend(["--default-index", _TUNA_PYPI_URL])
                        torch_cmd.extend(recipe.torch_packages)
                    else:
                        torch_cmd = [
                            str(venv_python),
                            "-m",
                            "pip",
                            "install",
                            "--index-url",
                            candidate_url,
                        ]
                        if use_china_pypi:
                            torch_cmd.extend(["--extra-index-url", _TUNA_PYPI_URL])
                        torch_cmd.extend(recipe.torch_packages)
                    try:
                        self._run_command(torch_cmd, target_dir, base_env, log_file, job_id)
                        active_torch_url = candidate_url
                        last_torch_error = None
                        break
                    except Exception as exc:
                        self._check_cancelled(job_id)
                        last_torch_error = exc
                        if idx + 1 < len(torch_candidates):
                            self.store.append_logs(job_id, [f"[pytorch] 镜像 {candidate_url} 失败，切换下一源：{torch_candidates[idx + 1]}"])
                if last_torch_error is not None:
                    raise last_torch_error

            # Stage 4: Install engine & server dependencies
            skip_shared_deps = (
                runtime_existed_before
                and not recipe.install_pytorch
                and recipe.runtime_subdir is not None
                and self._custom_command_runner is None
                and venv_python is not None
                and self._runtime_has_modules(venv_python, recipe.smoke_import_modules)
            )
            if effective_pip_packages and venv_python is not None and not skip_shared_deps:
                self.store.report_stage(
                    job_id,
                    "installing_dependencies",
                    54,
                    f"正在安装 {recipe.display_name} 推理引擎与本地服务依赖。",
                )
                dependency_specs = (
                    (*recipe.torch_packages, *effective_pip_packages)
                    if (recipe.install_pytorch and recipe.pin_torch_in_dependencies)
                    else effective_pip_packages
                )
                if env_info.uv_available and env_info.uv_path:
                    deps_cmd = [
                        env_info.uv_path,
                        "pip",
                        "install",
                        "--python",
                        str(venv_python),
                    ]
                    if recipe.install_pytorch:
                        deps_cmd.extend([
                            "--extra-index-url",
                            active_torch_url,
                            "--index-strategy",
                            "unsafe-first-match",
                        ])
                    if use_china_pypi:
                        deps_cmd.extend(["--default-index", _TUNA_PYPI_URL])
                    deps_cmd.extend(dependency_specs)
                else:
                    deps_cmd = [str(venv_python), "-m", "pip", "install"]
                    if use_china_pypi:
                        deps_cmd.extend(["-i", _TUNA_PYPI_URL])
                    if recipe.install_pytorch:
                        deps_cmd.extend(["--extra-index-url", active_torch_url])
                    deps_cmd.extend(dependency_specs)
                self._run_command(deps_cmd, target_dir, base_env, log_file, job_id)
            elif skip_shared_deps:
                self.store.append_logs(job_id, [f"[deps] 共享运行时 {venv_dir.name if venv_dir else ''} 已满足依赖，跳过重复安装。"])

            if os.name == "nt" and torch_index != "cpu" and recipe.windows_cuda_optional_packages and venv_python is not None:
                opt_cmd = (
                    [
                        env_info.uv_path,
                        "pip",
                        "install",
                        "--python",
                        str(venv_python),
                        *(["--default-index", _TUNA_PYPI_URL] if use_china_pypi else []),
                        *recipe.windows_cuda_optional_packages,
                    ]
                    if (env_info.uv_available and env_info.uv_path)
                    else [
                        str(venv_python),
                        "-m",
                        "pip",
                        "install",
                        *(["-i", _TUNA_PYPI_URL] if use_china_pypi else []),
                        *recipe.windows_cuda_optional_packages,
                    ]
                )
                try:
                    self._run_command(opt_cmd, target_dir, base_env, log_file, job_id)
                except Exception as exc:
                    self._check_cancelled(job_id)
                    self.store.append_logs(
                        job_id,
                        [
                            f"[accel] 可选加速依赖（{', '.join(recipe.windows_cuda_optional_packages)}）安装失败，已自动回退到标准加速模式：{exc}"
                        ],
                    )

            # Stage 5: Download model weights (direct HTTP/ZIP downloads and/or ModelScope/HF repos)
            weights_dir = target_dir if recipe.weights_subdir in {"", "."} else (target_dir / recipe.weights_subdir)
            aux_hf_cache_dir = (target_dir / recipe.aux_hf_cache_subdir) if recipe.aux_hf_cache_subdir else None
            need_direct = bool(recipe.direct_downloads) and not _has_direct_downloads(recipe, target_dir, model_store_root)
            need_repo_weights = bool(recipe.modelscope_repo or recipe.huggingface_repo) and not _has_weight_files(
                weights_dir, recipe, target_dir=target_dir, model_store_root=model_store_root
            )
            need_aux_cache = not _has_aux_hf_cache(target_dir, recipe)
            self.store.report_stage(
                job_id,
                "downloading_weights",
                72,
                f"正在从 {job.mirror.value} 下载 {recipe.display_name} 权重{'与离线辅助缓存' if (recipe.aux_hf_files or recipe.aux_flat_assets) else ''}（支持断点续传）。",
            )
            download_env = dict(base_env)
            download_env.pop("HF_HUB_OFFLINE", None)
            download_env.pop("TRANSFORMERS_OFFLINE", None)

            if need_direct:
                direct_script = _build_direct_download_script(
                    specs=recipe.direct_downloads,
                    mirror=job.mirror,
                    target_dir=target_dir,
                    model_store_root=model_store_root,
                )
                self._run_command(
                    [sys.executable, "-c", direct_script],
                    target_dir,
                    download_env,
                    log_file,
                    job_id,
                )

            if need_repo_weights or need_aux_cache:
                download_script = _build_download_script(
                    mirror=job.mirror,
                    modelscope_repo=recipe.modelscope_repo,
                    huggingface_repo=recipe.huggingface_repo,
                    huggingface_revision=recipe.weights_revision,
                    weights_dir=weights_dir,
                    download_main_weights=need_repo_weights,
                    aux_hf_cache_dir=aux_hf_cache_dir,
                    aux_hf_files=recipe.aux_hf_files,
                    aux_flat_assets=recipe.aux_flat_assets,
                )
                download_python = str(venv_python) if venv_python is not None else sys.executable
                self._run_command(
                    [download_python, "-c", download_script],
                    target_dir,
                    download_env,
                    log_file,
                    job_id,
                )

            if not _has_weight_files(weights_dir, recipe, target_dir=target_dir, model_store_root=model_store_root):
                raise ProvisionError(f"权重目录校验未通过：{weights_dir} 中缺少必需的配置文件或核心权重文件。")
            resolved_weights_dir = (
                resolve_breeze_tts2_layout(target_dir).weights_dir or weights_dir
                if recipe.model_id == "breeze_tts2"
                else weights_dir
            )
            if self._custom_weight_verifier is not None:
                digest_errors = self._custom_weight_verifier(recipe, resolved_weights_dir)
            elif recipe.verified_weight_digests and self._custom_command_runner is None:
                digest_errors = verify_breeze_tts2_weight_digests(resolved_weights_dir, recipe.verified_weight_digests)
            else:
                digest_errors = []
            if digest_errors:
                raise ProvisionError("权重完整性校验未通过：" + "；".join(digest_errors))
            if not _has_aux_hf_cache(target_dir, recipe):
                raise ProvisionError(f"离线辅助权重缓存校验未通过：{aux_hf_cache_dir} 未包含完整的辅助模型。")

            # Stage 5.5: Optional Qwen3 CUDA 12.4 overlay (llama.cpp CUDA + onnxruntime-gpu) on Windows NVIDIA
            qwen_cuda_installed = False
            if (
                recipe.supports_qwen_cuda_overlay
                and os.name == "nt"
                and env_info.nvidia_gpu_detected
                and job.device != ProvisionDevice.cpu
                and venv_dir is not None
            ):
                cuda_runtime_dir = model_store_root / "Qwen3-runtime-cuda"
                cuda_backend_dir = model_store_root / "CapsWriter-Offline" / ".open-tts-backends" / "cuda"
                probe_settings = settings.model_copy(
                    update={
                        "qwen_cuda_python": cuda_runtime_dir / "python.exe",
                        "qwen_cuda_backend_dir": cuda_backend_dir,
                    }
                )
                if cuda_runtime_ready(probe_settings):
                    qwen_cuda_installed = True
                else:
                    self.store.report_stage(
                        job_id,
                        "installing_qwen_cuda_runtime",
                        82,
                        "正在为 Qwen3 引擎部署独立 NVIDIA CUDA 12.4 加速运行时（llama.cpp + ONNX CUDA）。",
                    )
                    cuda_script = _build_qwen_cuda_overlay_script(
                        source_runtime_dir=venv_dir,
                        target_runtime_dir=cuda_runtime_dir,
                        cuda_backend_dir=cuda_backend_dir,
                        download_cache_dir=model_store_root / ".open-tts-downloads",
                        use_china_mirror=use_china_pypi,
                    )
                    try:
                        self._run_command(
                            [sys.executable, "-c", cuda_script],
                            target_dir,
                            download_env,
                            log_file,
                            job_id,
                        )
                        qwen_cuda_installed = True
                    except Exception as exc:
                        self._check_cancelled(job_id)
                        if job.device == ProvisionDevice.cuda:
                            raise ProvisionError(f"Qwen CUDA 12.4 加速运行时安装失败：{exc}") from exc
                        self.store.append_logs(
                            job_id,
                            [f"[qwen-cuda] CUDA 12.4 加速覆盖层安装失败，已自动保留 DirectML + Vulkan 运行时：{exc}"],
                        )

            # Stage 6: Write managed manifest
            self.store.report_stage(job_id, "writing_manifest", 86, "正在写入 OpenTTS 自管模型清单。")
            manifest: dict[str, Any] = {
                "schema": "opentts-managed-model",
                "version": 1,
                "category": recipe.category,
                "model_id": recipe.model_id,
                "display_name": recipe.display_name,
                "installed_at": datetime.now(timezone.utc).isoformat(),
                "mirror": job.mirror.value,
                "device": job.device.value,
                "torch_index": torch_index if needs_python_env else "native",
                "python_executable": str(venv_python) if venv_python is not None else None,
                "weights_dir": str(resolved_weights_dir),
            }
            if recipe.source_subdir:
                manifest["source_dir"] = str(target_dir / recipe.source_subdir)
            if recipe.source_revision:
                manifest["source_revision"] = recipe.source_revision
            if recipe.weights_revision:
                manifest["weights_revision"] = recipe.weights_revision
            if aux_hf_cache_dir is not None:
                manifest["aux_hf_cache_dir"] = str(aux_hf_cache_dir)
            if qwen_cuda_installed:
                manifest["qwen_cuda_runtime"] = str(model_store_root / "Qwen3-runtime-cuda")
            manifest_json = json.dumps(manifest, ensure_ascii=False, indent=2)
            (target_dir / "opentts-managed.json").write_text(manifest_json, encoding="utf-8")
            if recipe.category != "tts":
                (target_dir / f"opentts-managed-{recipe.model_id}.json").write_text(manifest_json, encoding="utf-8")

            # Stage 7: Activate model (TTS via model_packages, audio tools via settings reload)
            active_after_stage7 = settings
            if job.activate:
                if recipe.category == "tts":
                    self.store.report_stage(job_id, "activating_model", 91, "正在执行目录健康检查并激活自管模型。")
                    package_store = get_model_package_store(settings)
                    registered = package_store.register(
                        ModelPackageCreate(
                            model_id=recipe.model_id,
                            path=target_dir,
                            package_label=f"OpenTTS 自管 ({torch_index})",
                            user_note=f"由一键安装器通过 {job.mirror.value} 自动部署",
                        ),
                        settings,
                    )
                    _, updated = package_store.activate(registered.id, settings)
                    health = check_model_instance(updated)
                    persisted = append_health_history(updated, health).model_copy(
                        update={
                            "status": health.status,
                            "last_health_check_at": health.checked_at,
                            "last_error": health.repair_hint,
                        }
                    )
                    persist_model_instance(persisted, settings=settings)
                    if health.status != ModelInstanceStatus.ready:
                        raise ProvisionError(health.repair_hint or "安装后健康检查未通过。")
                else:
                    self.store.report_stage(job_id, "activating_model", 91, f"正在刷新 {recipe.display_name} 配置并校验就绪状态。")
                    typed_patch = _build_tool_settings_patch(
                        recipe,
                        target_dir,
                        venv_python,
                        model_store_root,
                        qwen_cuda_installed=qwen_cuda_installed,
                    )
                    if typed_patch:
                        save_user_settings(
                            settings.settings_file,
                            {key: str(value) for key, value in typed_patch.items()},
                        )
                    get_settings.cache_clear()
                    reloaded = get_settings()
                    if reloaded.settings_file.resolve() == settings.settings_file.resolve():
                        active_after_stage7 = reloaded
                    else:
                        active_after_stage7 = settings.model_copy(update=typed_patch)
                    _notify_settings_reloaded(active_after_stage7, self._on_settings_reloaded)
                    status_after = _inspect_tool_recipe_status(recipe, active_after_stage7)
                    if not status_after.ready:
                        missing_label = "、".join(status_after.missing_items) or "必需组件"
                        raise ProvisionError(f"安装后状态检查未就绪，缺少：{missing_label}。")

            # Stage 8: Optional smoke test
            smoke_url: str | None = None
            smoke_duration: float | None = None
            smoke_note: str | None = None
            if job.run_smoke_test:
                if recipe.category == "tts":
                    self.store.report_stage(job_id, "smoke_testing", 95, "正在执行首次本地合成冒烟验证（首次加载模型可能需要 1~3 分钟）。")
                    tester = self._custom_smoke_tester or self._default_smoke_test
                    smoke_result = tester(recipe, target_dir, self.settings_provider())
                    if smoke_result is not None:
                        smoke_url = smoke_result.audio_url
                        smoke_duration = smoke_result.duration_seconds
                else:
                    self.store.report_stage(job_id, "smoke_testing", 95, f"正在执行 {recipe.display_name} 轻量探针自检。")
                    if self._custom_smoke_tester is not None:
                        smoke_result = self._custom_smoke_tester(recipe, target_dir, active_after_stage7)
                        if smoke_result is not None:
                            smoke_url = smoke_result.audio_url
                            smoke_duration = smoke_result.duration_seconds
                    else:
                        smoke_url, smoke_duration, smoke_note = self._default_tool_smoke_test(
                            recipe,
                            target_dir,
                            venv_python,
                            active_after_stage7,
                        )

            if recipe.category == "tts":
                summary = f"{recipe.display_name} 自动适配完成，已可立即用于本地语音合成。"
                if smoke_duration is not None:
                    summary += f"（冒烟验证产出 {smoke_duration:.2f} 秒音频）"
            else:
                summary = f"{recipe.display_name} 自动部署完成，已立即就绪。"
                if smoke_note:
                    summary += f"（{smoke_note}）"
                elif smoke_duration is not None:
                    summary += f"（探针音频 {smoke_duration:.2f} 秒）"
            return self.store.mark_completed(
                job_id,
                message=summary,
                smoke_test_audio_url=smoke_url,
                smoke_test_duration_seconds=smoke_duration,
            )
        except Exception as exc:
            if self._is_cancelled(job_id):
                return self.store.get(job_id) or job
            return self.store.mark_failed(job_id, str(exc))


_stores: dict[str, ModelProvisionJobStore] = {}
_runners: dict[str, ModelProvisionRunner] = {}
_registry_lock = threading.RLock()


def get_provision_store(settings: Settings | None = None) -> ModelProvisionJobStore:
    active_settings = settings or get_settings()
    path = _provisions_file(active_settings)
    key = str(path.resolve())
    with _registry_lock:
        store = _stores.get(key)
        if store is None:
            store = ModelProvisionJobStore(path)
            _stores[key] = store
        return store


def get_provision_runner(settings: Settings | None = None) -> ModelProvisionRunner:
    active_settings = settings or get_settings()
    path = _provisions_file(active_settings)
    key = str(path.resolve())
    store = get_provision_store(active_settings)
    with _registry_lock:
        runner = _runners.get(key)
        if runner is None:
            runner = ModelProvisionRunner(store)
            _runners[key] = runner
        return runner
