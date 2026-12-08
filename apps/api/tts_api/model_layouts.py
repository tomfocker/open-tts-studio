"""Dual-layout discovery for local TTS model directories.

OpenTTS Studio supports both:
1. **Managed layouts** created by OpenTTS's one-click provisioner (isolated
   ``.venv`` + weights directory + OpenTTS built-in server/worker scripts), and
2. **Legacy lazy-pack layouts** (such as ``MWAI/python.exe`` + ``api.py`` for
   VoxCPM2 or ``WPy64-310110/...`` for IndexTTS2) so existing frozen local
   weight stores continue working with zero migration.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal


VoxCpm2LayoutMode = Literal["managed", "legacy_lazy_pack", "incomplete"]
IndexTts2LayoutMode = Literal["managed", "legacy_lazy_pack", "incomplete"]

INDEXTTS2_REQUIRED_CHECKPOINTS: tuple[str, ...] = (
    "config.yaml",
    "bpe.model",
    "gpt.pth",
    "s2mel.pth",
    "wav2vec2bert_stats.pt",
)


@dataclass(frozen=True)
class VoxCpm2Layout:
    mode: VoxCpm2LayoutMode
    root: Path
    python_executable: Path | None
    python_root: Path | None
    weights_dir: Path | None
    legacy_api_script: Path | None
    manifest_path: Path | None


@dataclass(frozen=True)
class IndexTts2Layout:
    mode: IndexTts2LayoutMode
    root: Path
    python_executable: Path | None
    python_root: Path | None
    source_dir: Path | None
    checkpoints_dir: Path | None
    hf_cache_dir: Path | None
    manifest_path: Path | None


def _managed_python_candidates(root: Path) -> tuple[Path, ...]:
    return (
        root / ".venv" / "Scripts" / "python.exe",
        root / ".venv" / "bin" / "python",
        root / "runtime" / "python.exe",
    )


def _voxcpm2_weights_candidates(root: Path) -> tuple[Path, ...]:
    return (
        root / "weights" / "openbmb__VoxCPM2",
        root / "weights" / "OpenBMB" / "VoxCPM2",
        root / "weights",
        root / "models" / "openbmb__VoxCPM2",
        root / "models" / "OpenBMB" / "VoxCPM2",
        root,
    )


def find_voxcpm2_weights_dir(root: Path) -> Path | None:
    for candidate in _voxcpm2_weights_candidates(root):
        if (candidate / "config.json").is_file():
            return candidate
    return None


def _python_root_from_executable(python_exe: Path) -> Path:
    parent = python_exe.parent
    if parent.name.lower() in {"scripts", "bin"}:
        return parent.parent
    return parent


def resolve_voxcpm2_layout(root: Path) -> VoxCpm2Layout:
    legacy_python = root / "MWAI" / "python.exe"
    legacy_api = root / "api.py"
    legacy_models = root / "models"
    manifest = root / "opentts-managed.json"

    managed_python = next((path for path in _managed_python_candidates(root) if path.is_file()), None)
    weights_dir = find_voxcpm2_weights_dir(root)

    # Preserve existing legacy lazy packs untouched whenever MWAI + api.py exist
    # and no managed .venv override has been provisioned in the same folder.
    if legacy_python.is_file() and legacy_api.is_file() and managed_python is None:
        return VoxCpm2Layout(
            mode="legacy_lazy_pack",
            root=root,
            python_executable=legacy_python,
            python_root=legacy_python.parent,
            weights_dir=weights_dir or (legacy_models if legacy_models.is_dir() else None),
            legacy_api_script=legacy_api,
            manifest_path=manifest if manifest.is_file() else None,
        )

    if managed_python is not None and weights_dir is not None:
        return VoxCpm2Layout(
            mode="managed",
            root=root,
            python_executable=managed_python,
            python_root=_python_root_from_executable(managed_python),
            weights_dir=weights_dir,
            legacy_api_script=None,
            manifest_path=manifest if manifest.is_file() else None,
        )

    # Partially populated managed or legacy directory: report whichever side
    # has evidence so health diagnostics give an accurate repair hint.
    fallback_python = managed_python or (legacy_python if legacy_python.is_file() else None)
    return VoxCpm2Layout(
        mode="incomplete",
        root=root,
        python_executable=fallback_python,
        python_root=_python_root_from_executable(fallback_python) if fallback_python else None,
        weights_dir=weights_dir or (legacy_models if legacy_models.is_dir() else None),
        legacy_api_script=legacy_api if legacy_api.is_file() else None,
        manifest_path=manifest if manifest.is_file() else None,
    )


def has_indextts2_checkpoints(checkpoints_dir: Path) -> bool:
    if not checkpoints_dir.is_dir():
        return False
    return all((checkpoints_dir / name).is_file() for name in INDEXTTS2_REQUIRED_CHECKPOINTS)


def resolve_indextts2_layout(root: Path) -> IndexTts2Layout:
    legacy_python = root / "WPy64-310110" / "python-3.10.11.amd64" / "python.exe"
    source_dir = root / "Index-TTS"
    checkpoints_dir = source_dir / "checkpoints"
    hf_cache_dir = checkpoints_dir / "hf_cache"
    manifest = root / "opentts-managed.json"

    managed_python = next((path for path in _managed_python_candidates(root) if path.is_file()), None)
    source_ready = (source_dir / "indextts" / "infer_v2.py").is_file()
    checkpoints_ready = has_indextts2_checkpoints(checkpoints_dir)

    if legacy_python.is_file() and managed_python is None:
        return IndexTts2Layout(
            mode="legacy_lazy_pack",
            root=root,
            python_executable=legacy_python,
            python_root=legacy_python.parent,
            source_dir=source_dir if source_dir.is_dir() else None,
            checkpoints_dir=checkpoints_dir if checkpoints_dir.is_dir() else None,
            hf_cache_dir=hf_cache_dir if hf_cache_dir.is_dir() else None,
            manifest_path=manifest if manifest.is_file() else None,
        )

    if managed_python is not None and source_ready and checkpoints_ready:
        return IndexTts2Layout(
            mode="managed",
            root=root,
            python_executable=managed_python,
            python_root=_python_root_from_executable(managed_python),
            source_dir=source_dir,
            checkpoints_dir=checkpoints_dir,
            hf_cache_dir=hf_cache_dir if hf_cache_dir.is_dir() else None,
            manifest_path=manifest if manifest.is_file() else None,
        )

    fallback_python = managed_python or (legacy_python if legacy_python.is_file() else None)
    return IndexTts2Layout(
        mode="incomplete",
        root=root,
        python_executable=fallback_python,
        python_root=_python_root_from_executable(fallback_python) if fallback_python else None,
        source_dir=source_dir if source_dir.is_dir() else None,
        checkpoints_dir=checkpoints_dir if checkpoints_dir.is_dir() else None,
        hf_cache_dir=hf_cache_dir if hf_cache_dir.is_dir() else None,
        manifest_path=manifest if manifest.is_file() else None,
    )


def resolve_indextts2_python(root: Path) -> Path:
    """Return an existing managed or legacy Python executable, or the legacy default."""
    candidates = (
        *_managed_python_candidates(root),
        root / "WPy64-310110" / "python-3.10.11.amd64" / "python.exe",
    )
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return root / "WPy64-310110" / "python-3.10.11.amd64" / "python.exe"
