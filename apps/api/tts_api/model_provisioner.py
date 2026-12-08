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
import threading
from typing import Any, Callable
from uuid import uuid4

from pydantic import BaseModel, Field

from tts_api.adapters.voxcpm2 import VoxCpm2Adapter
from tts_api.config import Settings, get_settings
from tts_api.model_health import check_model_instance
from tts_api.model_instances import (
    ModelInstanceStatus,
    append_health_history,
    get_model_instance,
    persist_model_instance,
)
from tts_api.model_layouts import resolve_voxcpm2_layout
from tts_api.model_packages import ModelPackageCreate, get_model_package_store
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


class ProvisionCatalogItem(BaseModel):
    model_id: str
    display_name: str
    description: str
    installable: bool
    phase: str
    strategy: str
    python_version: str | None = None
    recommended_vram_gb: int = 0
    estimated_disk_gb: float = 0.0
    modelscope_repo: str | None = None
    huggingface_repo: str | None = None
    default_target_dir: str | None = None
    current_layout_mode: str = "missing"
    instance_status: str = "missing"
    legacy_pack_protected: bool = False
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
    python_version: str
    recommended_vram_gb: int
    estimated_disk_gb: float
    default_folder_name: str
    managed_fallback_folder_name: str
    modelscope_repo: str | None = None
    huggingface_repo: str | None = None
    weights_subdir: str = "weights"
    pip_packages: tuple[str, ...] = ()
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
        note="国内推荐选“自动（ModelScope 优先）”或“ModelScope”；若已有旧版 MWAI 懒人包，会自动装到 VoxCPM2-managed 避免覆盖。",
    ),
    "indextts2": ProvisionRecipe(
        model_id="indextts2",
        display_name="IndexTTS2",
        description="Bilibili IndexTTS2（情绪文本控制与零样本克隆）。已兼容标准 .venv 布局，一键自动拉取与权重适配将在 Phase B 接入。",
        installable=False,
        phase="Phase B",
        strategy="planned_managed_venv",
        python_version="3.10",
        recommended_vram_gb=8,
        estimated_disk_gb=10.0,
        default_folder_name="IndexTTS2",
        managed_fallback_folder_name="IndexTTS2-managed",
        modelscope_repo="IndexTeam/IndexTTS-2",
        huggingface_repo="IndexTeam/IndexTTS-2",
        note="Phase B 即将支持一键安装；当前可直接在下方模型中心选择已有目录或先一键安装 VoxCPM2。",
    ),
    "gptsovits": ProvisionRecipe(
        model_id="gptsovits",
        display_name="GPT-SoVITS",
        description="支持角色专属微调权重对热切换。因 Windows 原生依赖复杂，规划在 Phase C 支持官方整合包一键下载解包与校验。",
        installable=False,
        phase="Phase C",
        strategy="planned_archive_bundle",
        python_version="3.10",
        recommended_vram_gb=6,
        estimated_disk_gb=14.0,
        default_folder_name="GPT-SoVITS",
        managed_fallback_folder_name="GPT-SoVITS-managed",
        note="Phase C 规划为整合包自动下载解包；当前可直接在下方模型中心登记已有目录包。",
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


def resolve_default_target_dir(recipe: ProvisionRecipe, settings: Settings) -> tuple[Path, bool]:
    model_store_root = _resolve_model_store_root(settings)
    base = model_store_root / recipe.default_folder_name
    if recipe.model_id == "voxcpm2" and _is_legacy_voxcpm2_pack(base):
        return model_store_root / recipe.managed_fallback_folder_name, True
    return base, False


def list_provision_catalog(settings: Settings | None = None) -> list[ProvisionCatalogItem]:
    active_settings = settings or get_settings()
    items: list[ProvisionCatalogItem] = []
    for recipe in PROVISION_RECIPES.values():
        default_dir, legacy_protected = resolve_default_target_dir(recipe, active_settings)
        layout_mode = "missing"
        instance_status = "missing"
        try:
            instance = get_model_instance(recipe.model_id, settings=active_settings)
            health = check_model_instance(instance)
            instance_status = health.status.value
            if recipe.model_id == "voxcpm2" and instance.root_path is not None:
                layout_mode = resolve_voxcpm2_layout(instance.root_path).mode
            elif health.status == ModelInstanceStatus.ready:
                layout_mode = "ready"
        except KeyError:
            pass
        items.append(
            ProvisionCatalogItem(
                model_id=recipe.model_id,
                display_name=recipe.display_name,
                description=recipe.description,
                installable=recipe.installable,
                phase=recipe.phase,
                strategy=recipe.strategy,
                python_version=recipe.python_version,
                recommended_vram_gb=recipe.recommended_vram_gb,
                estimated_disk_gb=recipe.estimated_disk_gb,
                modelscope_repo=recipe.modelscope_repo,
                huggingface_repo=recipe.huggingface_repo,
                default_target_dir=str(default_dir),
                current_layout_mode=layout_mode,
                instance_status=instance_status,
                legacy_pack_protected=legacy_protected,
                note=recipe.note,
            )
        )
    return items


def _has_weight_files(weights_dir: Path) -> bool:
    if not (weights_dir / "config.json").is_file():
        return False
    for candidate in weights_dir.rglob("*"):
        if candidate.is_file() and candidate.suffix.lower() in _WEIGHT_SUFFIXES:
            return True
    return False


def _build_download_script(
    *,
    mirror: ProvisionMirror,
    modelscope_repo: str | None,
    huggingface_repo: str | None,
    weights_dir: Path,
) -> str:
    payload = {
        "mirror": mirror.value,
        "modelscope_repo": modelscope_repo,
        "huggingface_repo": huggingface_repo,
        "weights_dir": str(weights_dir),
        "hf_mirror_url": _HF_MIRROR_URL,
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    return f"""
import json, os, sys
from pathlib import Path

cfg = json.loads({encoded!r})
target = Path(cfg["weights_dir"])
target.mkdir(parents=True, exist_ok=True)
mirror = cfg["mirror"]
ms_repo = cfg["modelscope_repo"]
hf_repo = cfg["huggingface_repo"]

def download_modelscope():
    if not ms_repo:
        raise RuntimeError("Recipe has no ModelScope repo configured.")
    print(f"[download] Trying ModelScope: {{ms_repo}} -> {{target}}", flush=True)
    from modelscope.hub.snapshot_download import snapshot_download
    snapshot_download(model_id=ms_repo, local_dir=str(target))
    print("[download] ModelScope snapshot completed.", flush=True)

def download_hf(endpoint):
    if not hf_repo:
        raise RuntimeError("Recipe has no HuggingFace repo configured.")
    if endpoint:
        os.environ["HF_ENDPOINT"] = endpoint
    else:
        os.environ.pop("HF_ENDPOINT", None)
    print(f"[download] Trying HuggingFace ({{endpoint or 'official'}}): {{hf_repo}} -> {{target}}", flush=True)
    from huggingface_hub import snapshot_download
    snapshot_download(repo_id=hf_repo, local_dir=str(target))
    print("[download] HuggingFace snapshot completed.", flush=True)

if mirror == "modelscope":
    download_modelscope()
elif mirror == "hf_mirror":
    download_hf(cfg["hf_mirror_url"])
elif mirror == "huggingface":
    download_hf(None)
else:
    errors = []
    if ms_repo:
        try:
            download_modelscope()
            sys.exit(0)
        except Exception as exc:
            errors.append(f"ModelScope: {{exc}}")
            print(f"[download] ModelScope failed, falling back to HF-Mirror: {{exc}}", flush=True)
    try:
        download_hf(cfg["hf_mirror_url"])
    except Exception as exc:
        errors.append(f"HF-Mirror: {{exc}}")
        raise SystemExit("All mirrors failed: " + " | ".join(errors))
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
SmokeTester = Callable[[ProvisionRecipe, Path, Settings], SpeechResult]


class ModelProvisionRunner:
    def __init__(
        self,
        store: ModelProvisionJobStore,
        *,
        settings_provider: Callable[[], Settings] = get_settings,
        env_detector: Callable[[Settings], ProvisionEnvironment] = detect_provision_environment,
        command_runner: CommandRunner | None = None,
        smoke_tester: SmokeTester | None = None,
        start_worker: bool = True,
    ):
        self.store = store
        self.settings_provider = settings_provider
        self.env_detector = env_detector
        self._custom_command_runner = command_runner
        self._custom_smoke_tester = smoke_tester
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
            if recipe.model_id == "voxcpm2" and _is_legacy_voxcpm2_pack(target_dir):
                raise ProvisionError("所选目录包含旧版 MWAI/api.py 懒人包；为保护原有模型，请选择新的空目录或使用默认自管目录。")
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
            if not Path(result.file_path).is_file() or result.duration_seconds <= 0:
                raise ProvisionError("冒烟合成未产出有效 WAV 音频。")
            return result

    def run_job(self, job_id: str) -> ProvisionJobInfo:
        job = self.store.get(job_id)
        if job is None:
            raise KeyError(job_id)
        if job.status == ProvisionJobStatus.cancelled:
            return job

        recipe = PROVISION_RECIPES[job.model_id]
        settings = self.settings_provider()
        target_dir = Path(job.target_dir)
        log_file = Path(job.log_file) if job.log_file else (_provision_log_dir(settings) / f"{job.id}.log")

        try:
            self.store.report_stage(job_id, "probing_environment", 6, "正在检测显卡 CUDA、磁盘空间与 Python/uv 环境。")
            env_info = self.env_detector(settings)
            self._check_cancelled(job_id)

            if env_info.free_disk_gb is not None and env_info.free_disk_gb < max(2.0, recipe.estimated_disk_gb * 0.6):
                raise ProvisionError(
                    f"目标磁盘剩余空间不足（仅剩 {env_info.free_disk_gb:.1f} GB，{recipe.display_name} 预计需要约 {recipe.estimated_disk_gb:.1f} GB）。"
                )

            if job.device == ProvisionDevice.cpu:
                torch_index = "cpu"
            elif job.device == ProvisionDevice.cuda:
                if not env_info.nvidia_gpu_detected:
                    raise ProvisionError("已指定 NVIDIA CUDA 模式，但当前环境未检测到可用 NVIDIA 显卡。")
                torch_index = env_info.recommended_torch_index if env_info.recommended_torch_index != "cpu" else "cu124"
            else:
                torch_index = env_info.recommended_torch_index

            self.store.update(job_id, torch_index=torch_index)
            target_dir.mkdir(parents=True, exist_ok=True)

            venv_dir = target_dir / ".venv"
            venv_python = venv_dir / ("Scripts" if os.name == "nt" else "bin") / ("python.exe" if os.name == "nt" else "python")
            base_env = os.environ.copy()
            base_env["PYTHONIOENCODING"] = "utf-8"
            base_env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
            base_env["UV_LINK_MODE"] = "copy"

            # Stage 2: Create isolated virtual environment
            self.store.report_stage(
                job_id,
                "creating_venv",
                16,
                f"正在创建独立 Python 环境（{'uv + Python ' + recipe.python_version if env_info.uv_available else '本机 Python venv'}）。",
            )
            if not venv_python.is_file():
                if env_info.uv_available and env_info.uv_path:
                    self._run_command(
                        [env_info.uv_path, "venv", str(venv_dir), "--python", recipe.python_version, "--seed"],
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

            use_china_pypi = job.mirror in {ProvisionMirror.auto, ProvisionMirror.modelscope, ProvisionMirror.hf_mirror}
            torch_candidates = _torch_wheel_candidates(torch_index, use_china_pypi)
            active_torch_url = torch_candidates[0]

            # Stage 3: Install PyTorch matching detected CUDA/CPU (China mirrors first with automatic fallback)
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
                    torch_cmd.extend(["torch", "torchaudio"])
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
                    torch_cmd.extend(["torch", "torchaudio"])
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
            self.store.report_stage(
                job_id,
                "installing_dependencies",
                54,
                f"正在安装 {recipe.display_name} 推理引擎与本地服务依赖。",
            )
            if env_info.uv_available and env_info.uv_path:
                deps_cmd = [
                    env_info.uv_path,
                    "pip",
                    "install",
                    "--python",
                    str(venv_python),
                    "--extra-index-url",
                    active_torch_url,
                    "--index-strategy",
                    "unsafe-first-match",
                ]
                if use_china_pypi:
                    deps_cmd.extend(["--default-index", _TUNA_PYPI_URL])
                deps_cmd.extend(recipe.pip_packages)
            else:
                deps_cmd = [str(venv_python), "-m", "pip", "install"]
                if use_china_pypi:
                    deps_cmd.extend(["-i", _TUNA_PYPI_URL])
                deps_cmd.extend(["--extra-index-url", active_torch_url])
                deps_cmd.extend(recipe.pip_packages)
            self._run_command(deps_cmd, target_dir, base_env, log_file, job_id)

            # Stage 5: Download model weights with resume support
            weights_dir = target_dir / recipe.weights_subdir
            self.store.report_stage(
                job_id,
                "downloading_weights",
                72,
                f"正在从 {job.mirror.value} 下载 {recipe.display_name} 权重（支持断点续传）。",
            )
            if not _has_weight_files(weights_dir):
                download_script = _build_download_script(
                    mirror=job.mirror,
                    modelscope_repo=recipe.modelscope_repo,
                    huggingface_repo=recipe.huggingface_repo,
                    weights_dir=weights_dir,
                )
                download_env = dict(base_env)
                download_env.pop("HF_HUB_OFFLINE", None)
                download_env.pop("TRANSFORMERS_OFFLINE", None)
                self._run_command(
                    [str(venv_python), "-c", download_script],
                    target_dir,
                    download_env,
                    log_file,
                    job_id,
                )
            if not _has_weight_files(weights_dir):
                raise ProvisionError(f"权重目录校验未通过：未在 {weights_dir} 中找到 config.json 与有效模型权重文件。")

            # Stage 6: Write managed manifest
            self.store.report_stage(job_id, "writing_manifest", 86, "正在写入 OpenTTS 自管模型清单。")
            manifest = {
                "schema": "opentts-managed-model",
                "version": 1,
                "model_id": recipe.model_id,
                "display_name": recipe.display_name,
                "installed_at": datetime.now(timezone.utc).isoformat(),
                "mirror": job.mirror.value,
                "device": job.device.value,
                "torch_index": torch_index,
                "python_executable": str(venv_python),
                "weights_dir": str(weights_dir),
            }
            (target_dir / "opentts-managed.json").write_text(
                json.dumps(manifest, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )

            # Stage 7: Register package and activate model instance
            if job.activate:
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

            # Stage 8: Optional smoke test synthesis
            smoke_url: str | None = None
            smoke_duration: float | None = None
            if job.run_smoke_test:
                self.store.report_stage(job_id, "smoke_testing", 95, "正在执行首次本地合成冒烟验证（首次加载模型可能需要 1~3 分钟）。")
                tester = self._custom_smoke_tester or self._default_smoke_test
                smoke_result = tester(recipe, target_dir, self.settings_provider())
                smoke_url = smoke_result.audio_url
                smoke_duration = smoke_result.duration_seconds

            summary = f"{recipe.display_name} 自动适配完成，已可立即用于本地语音合成。"
            if smoke_duration is not None:
                summary += f"（冒烟验证产出 {smoke_duration:.2f} 秒音频）"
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
