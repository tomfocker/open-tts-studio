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
import hashlib
import json
import os
from pathlib import Path
from typing import Literal


VoxCpm2LayoutMode = Literal["managed", "legacy_lazy_pack", "incomplete"]
IndexTts2LayoutMode = Literal["managed", "legacy_lazy_pack", "incomplete"]
BreezeTts2LayoutMode = Literal["managed", "incomplete", "missing"]

BREEZE_TTS2_SOURCE_REVISION = "a43d19e718b322e1cb3b2aa66f6d37d7945f4b21"
BREEZE_TTS2_WEIGHTS_REVISION = "3e28c5151381a722f1d8661b4118c298caa77aa4"
BREEZE_TTS2_CHECKPOINT_FILES: tuple[str, ...] = (
    "config.json",
    "generation_config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "audio_tokenizer/config.json",
    "audio_tokenizer/preprocessor_config.json",
    "audio_tokenizer/model.safetensors",
)
BREEZE_TTS2_VERIFIED_WEIGHT_DIGESTS: tuple[tuple[str, int, str], ...] = (
    (
        "tokenizer.json",
        33_386_945,
        "d3ec9ac3eb2392389b9f5112e85d8b43316494addb587ba7b7a9d61eac23af96",
    ),
    (
        "model-00001-of-00002.safetensors",
        4_961_989_890,
        "abf813781256e10cbe81f2dbb415f897556225d4dfa0282d67aa8ea164e114a9",
    ),
    (
        "model-00002-of-00002.safetensors",
        2_004_567_152,
        "36aa73b1a11361e1774db90d9c63c63303b294c022de112aa51904d940edcef1",
    ),
    (
        "audio_tokenizer/model.safetensors",
        682_293_092,
        "836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258",
    ),
)

INDEXTTS2_V2_CHECKPOINTS: tuple[str, ...] = (
    "config.yaml",
    "bpe.model",
    "gpt.pth",
    "s2mel.pth",
    "wav2vec2bert_stats.pt",
)
INDEXTTS2_V25_CHECKPOINTS: tuple[str, ...] = (
    "config.yaml",
    "codec.pth",
    "gpt.pth",
    "s2mel.pth",
    "wav2vec2bert_stats.pt",
    "multilingual_zh_ja_yue_char_del.tiktoken",
)
# Default alias kept for existing callers/tests.
INDEXTTS2_REQUIRED_CHECKPOINTS: tuple[str, ...] = INDEXTTS2_V2_CHECKPOINTS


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
    model_version: str | None = None


@dataclass(frozen=True)
class BreezeTts2Layout:
    root: Path
    python_executable: Path | None
    weights_dir: Path | None
    manifest_path: Path | None
    source_dir: Path | None = None

    @property
    def mode(self) -> BreezeTts2LayoutMode:
        if self.python_executable is not None and self.weights_dir is not None:
            return "managed"
        return "incomplete" if self.root.exists() else "missing"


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


def detect_indextts2_version(checkpoints_dir: Path) -> str | None:
    if (checkpoints_dir / "codec.pth").is_file() or (checkpoints_dir / "multilingual_zh_ja_yue_char_del.tiktoken").is_file():
        return "2.5"
    if (checkpoints_dir / "bpe.model").is_file():
        return "2.0"
    return None


def required_indextts2_checkpoints(checkpoints_dir: Path) -> tuple[str, ...]:
    if detect_indextts2_version(checkpoints_dir) == "2.5":
        return INDEXTTS2_V25_CHECKPOINTS
    return INDEXTTS2_V2_CHECKPOINTS


def has_indextts2_checkpoints(checkpoints_dir: Path) -> bool:
    if not checkpoints_dir.is_dir():
        return False
    if all((checkpoints_dir / name).is_file() for name in INDEXTTS2_V25_CHECKPOINTS):
        return True
    return all((checkpoints_dir / name).is_file() for name in INDEXTTS2_V2_CHECKPOINTS)


def has_indextts2_v25_hf_cache(hf_cache_dir: Path) -> bool:
    return (
        (hf_cache_dir / "w2v-bert-2.0").is_dir()
        and (hf_cache_dir / "campplus_cn_common.bin").is_file()
        and (hf_cache_dir / "bigvgan" / "config.json").is_file()
        and (hf_cache_dir / "bigvgan" / "bigvgan_generator.pt").is_file()
    )


def resolve_indextts2_layout(root: Path) -> IndexTts2Layout:
    legacy_python = root / "WPy64-310110" / "python-3.10.11.amd64" / "python.exe"
    source_dir = root / "Index-TTS"
    checkpoints_dir = source_dir / "checkpoints"
    hf_cache_dir = checkpoints_dir / "hf_cache"
    manifest = root / "opentts-managed.json"

    managed_python = next((path for path in _managed_python_candidates(root) if path.is_file()), None)
    detected_version = detect_indextts2_version(checkpoints_dir)
    if detected_version == "2.5":
        source_ready = (source_dir / "indextts" / "infer_v2_5.py").is_file()
    else:
        source_ready = (source_dir / "indextts" / "infer_v2.py").is_file() or (source_dir / "indextts" / "infer_v2_5.py").is_file()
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
            model_version=detected_version or "2.0",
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
            model_version=detected_version or "2.5",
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
        model_version=detected_version,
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


def is_complete_breeze_tts2_checkpoint(directory: Path) -> bool:
    try:
        index = json.loads((directory / "model.safetensors.index.json").read_text(encoding="utf-8"))
        weight_map = index.get("weight_map") if isinstance(index, dict) else None
        if not isinstance(weight_map, dict) or not weight_map:
            return False
        if not all(
            isinstance(name, str)
            and name.endswith(".safetensors")
            and not any(character in name for character in "/\\:")
            for name in weight_map.values()
        ):
            return False
        return all(
            (directory / name).is_file() and (directory / name).stat().st_size > 0
            for name in (*BREEZE_TTS2_CHECKPOINT_FILES, *set(weight_map.values()))
        )
    except (OSError, ValueError):
        return False


def has_breeze_tts2_source(source_dir: Path) -> bool:
    return (
        (source_dir / "breeze_infer" / "runtime.py").is_file()
        and (source_dir / "models" / "fast_streaming.py").is_file()
    )


def resolve_breeze_tts2_layout(root: Path) -> BreezeTts2Layout:
    root = Path(root)
    venv = root / ".venv"
    candidates = (venv / "Scripts" / "python.exe", venv / "bin" / "python")
    if os.name != "nt":
        candidates = candidates[::-1]
    python = next((candidate for candidate in candidates if candidate.is_file()), None)
    weights = root / "weights"
    weights_dir = None
    # os.walk visits the flat directory first, then any complete nested snapshot.
    # It does not follow directory symlinks or treat the manifest as a path override.
    for directory, subdirs, files in os.walk(weights):
        if "model.safetensors.index.json" in files and is_complete_breeze_tts2_checkpoint(Path(directory)):
            weights_dir = Path(directory)
            break
        subdirs.sort()
    manifest = root / "opentts-managed.json"
    repo = root / "repo"
    return BreezeTts2Layout(
        root,
        python,
        weights_dir,
        manifest if manifest.is_file() else None,
        repo if has_breeze_tts2_source(repo) else None,
    )


def verify_breeze_tts2_weight_digests(
    weights_dir: Path,
    digests: tuple[tuple[str, int, str], ...] = BREEZE_TTS2_VERIFIED_WEIGHT_DIGESTS,
) -> list[str]:
    """Validate pinned Breeze TTS 2 snapshot byte sizes and SHA-256 digests."""
    failures: list[str] = []
    if not is_complete_breeze_tts2_checkpoint(weights_dir):
        return ["模型快照缺少必需配置文件或 safetensors 分片。"]
    for rel_path, expected_size, expected_sha256 in digests:
        candidate = weights_dir / rel_path
        if not candidate.is_file():
            failures.append(f"缺少权重文件：{rel_path}")
            continue
        actual_size = candidate.stat().st_size
        if actual_size != expected_size:
            failures.append(f"{rel_path} 大小不匹配（实测 {actual_size} B，期望 {expected_size} B）")
            continue
        hasher = hashlib.sha256()
        with candidate.open("rb") as handle:
            for chunk in iter(lambda: handle.read(4 * 1024 * 1024), b""):
                hasher.update(chunk)
        actual_sha = hasher.hexdigest().lower()
        if actual_sha != expected_sha256.lower():
            failures.append(f"{rel_path} SHA-256 校验失败（{actual_sha[:12]} != {expected_sha256[:12]}）")
    return failures
