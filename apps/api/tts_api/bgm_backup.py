from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import re
from typing import Literal
import uuid
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

from fastapi import HTTPException

from tts_api.config import Settings

BGM_BACKUP_SCHEMA = "open-tts-bgm-library-backup"
BGM_BACKUP_VERSION = 1
MAX_BACKUP_MANIFEST_BYTES = 4 * 1024 * 1024
MAX_BACKUP_CLIP_COUNT = 500
MAX_BACKUP_SINGLE_AUDIO_BYTES = 120 * 1024 * 1024
MAX_BACKUP_TOTAL_AUDIO_BYTES = 2 * 1024 * 1024 * 1024
MAX_STALE_EXPORT_ZIPS = 5
ALLOWED_BGM_AUDIO_EXTENSIONS = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac", ".opus"}
COMPRESSED_AUDIO_EXTENSIONS = {".mp3", ".m4a", ".ogg", ".aac", ".opus"}
VALID_BGM_SOURCE_TYPES = {"local", "trim", "douyin", "netease", "bilibili", "ncm", "backup"}
_SAFE_NAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def compute_bytes_sha256(data: bytes) -> str:
    return sha256(data).hexdigest()


def compute_file_sha256(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def normalize_bgm_tags(raw_tags: object) -> list[str]:
    items: list[str] = []
    if isinstance(raw_tags, str):
        stripped = raw_tags.strip()
        if not stripped:
            return []
        if stripped.startswith("["):
            try:
                parsed = json.loads(stripped)
                if isinstance(parsed, list):
                    items = [str(item) for item in parsed]
                else:
                    items = [stripped]
            except json.JSONDecodeError:
                items = re.split(r"[,，;；\n]+", stripped)
        else:
            items = re.split(r"[,，;；\n]+", stripped)
    elif isinstance(raw_tags, (list, tuple, set)):
        items = [str(item) for item in raw_tags]
    else:
        return []

    seen: set[str] = set()
    normalized: list[str] = []
    for raw in items:
        clean = re.sub(r"\s+", " ", raw).strip()[:24]
        if not clean:
            continue
        key = clean.casefold()
        if key in seen:
            continue
        seen.add(key)
        normalized.append(clean)
        if len(normalized) >= 12:
            break
    return normalized


def infer_bgm_source_type(raw: dict) -> str:
    explicit = str(raw.get("source_type") or "").strip().lower()
    if explicit in VALID_BGM_SOURCE_TYPES:
        return explicit
    source_name = str(raw.get("source_name") or "").strip()
    lowered = source_name.lower()
    if lowered.startswith("douyin:"):
        return "douyin"
    if lowered.startswith("netease:"):
        return "netease"
    if lowered.startswith("bilibili:"):
        return "bilibili"
    if lowered.endswith(".ncm"):
        return "ncm"
    if raw.get("source_trim_start_seconds") is not None or raw.get("source_trim_end_seconds") is not None:
        return "trim"
    return "local"


def infer_bgm_audio_format(file_path: str) -> str:
    suffix = Path(file_path).suffix.lower().lstrip(".")
    return suffix or "wav"


def _is_remote_source_key(source_name: str) -> bool:
    lowered = (source_name or "").strip().lower()
    return lowered.startswith(("douyin:", "netease:", "bilibili:"))


def _is_safe_archive_path(value: str) -> bool:
    if not value or "\\" in value:
        return False
    path = PurePosixPath(value)
    return not path.is_absolute() and ".." not in path.parts


def _is_safe_audio_archive_path(value: str) -> bool:
    if not _is_safe_archive_path(value) or not value.startswith("audio/"):
        return False
    return PurePosixPath(value).suffix.lower() in ALLOWED_BGM_AUDIO_EXTENSIONS


def _sanitize_archive_stem(name: str, fallback: str) -> str:
    cleaned = _SAFE_NAME_CHARS.sub("_", (name or "").strip())
    cleaned = re.sub(r"\s+", "-", cleaned).strip(" ._-")
    return cleaned[:64] or fallback


def _prune_old_exports(export_dir: Path, keep: int = MAX_STALE_EXPORT_ZIPS) -> None:
    if not export_dir.is_dir():
        return
    try:
        zips = [p for p in export_dir.iterdir() if p.is_file() and p.suffix.lower() == ".zip"]
        if len(zips) <= keep:
            return
        zips.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in zips[keep:]:
            try:
                stale.unlink()
            except OSError:
                pass
    except OSError:
        pass


def create_bgm_backup_package(
    *,
    records: list[dict],
    settings: Settings,
    archive_name: str = "",
) -> tuple[Path, int, int, dict[str, str]]:
    """Bundle selected or all BGM library clips and metadata into a portable ZIP backup."""
    if not records:
        raise HTTPException(status_code=422, detail="当前没有可备份的配乐文件。")
    if len(records) > MAX_BACKUP_CLIP_COUNT:
        raise HTTPException(status_code=422, detail=f"单次最多备份 {MAX_BACKUP_CLIP_COUNT} 条配乐。")

    manifest_clips: list[dict[str, object]] = []
    packaged_files: list[tuple[Path, str, int]] = []
    computed_hashes: dict[str, str] = {}
    total_audio_bytes = 0

    for idx, raw in enumerate(records, start=1):
        clip_id = str(raw.get("id") or f"clip-{idx}")
        audio_path = Path(str(raw.get("file_path") or ""))
        if not audio_path.is_file():
            continue
        file_size = audio_path.stat().st_size
        if file_size > MAX_BACKUP_SINGLE_AUDIO_BYTES:
            raise HTTPException(
                status_code=422,
                detail=f"配乐「{raw.get('name') or clip_id}」超过 120 MB 上限，无法打包。",
            )
        total_audio_bytes += file_size
        if total_audio_bytes > MAX_BACKUP_TOTAL_AUDIO_BYTES:
            raise HTTPException(status_code=422, detail="所选配乐总大小超过 2 GB 上限，请分批备份。")

        ext = audio_path.suffix.lower()
        if ext not in ALLOWED_BGM_AUDIO_EXTENSIONS:
            ext = ".mp3"
        digest = str(raw.get("sha256") or "").strip()
        if not digest:
            digest = compute_file_sha256(audio_path)
            computed_hashes[clip_id] = digest

        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "-", clip_id).strip("-") or f"clip-{idx:03d}"
        archive_audio_path = f"audio/{idx:03d}-{safe_id}{ext}"
        compression = ZIP_STORED if ext in COMPRESSED_AUDIO_EXTENSIONS else ZIP_DEFLATED

        manifest_clips.append(
            {
                "id": clip_id,
                "name": str(raw.get("name") or "未命名配乐")[:120],
                "source_name": str(raw.get("source_name") or "")[:160],
                "source_type": infer_bgm_source_type(raw),
                "favorite": bool(raw.get("favorite", False)),
                "tags": normalize_bgm_tags(raw.get("tags")),
                "note": str(raw.get("note") or "")[:400],
                "duration_seconds": round(float(raw.get("duration_seconds") or 0.0), 3),
                "file_size_bytes": file_size,
                "source_trim_start_seconds": raw.get("source_trim_start_seconds"),
                "source_trim_end_seconds": raw.get("source_trim_end_seconds"),
                "created_at": str(raw.get("created_at") or utc_now_iso()),
                "updated_at": str(raw.get("updated_at") or raw.get("created_at") or utc_now_iso()),
                "archive_audio_path": archive_audio_path,
                "sha256": digest,
            }
        )
        packaged_files.append((audio_path, archive_audio_path, compression))

    if not manifest_clips:
        raise HTTPException(status_code=422, detail="所选配乐在磁盘上均已缺失，无法生成备份包。")

    manifest = {
        "schema": BGM_BACKUP_SCHEMA,
        "version": BGM_BACKUP_VERSION,
        "exported_at": utc_now_iso(),
        "clip_count": len(manifest_clips),
        "clips": manifest_clips,
    }

    export_dir = settings.bgm_dir / "_exports"
    export_dir.mkdir(parents=True, exist_ok=True)
    date_tag = datetime.now().strftime("%Y%m%d-%H%M%S")
    default_stem = (
        f"OpenTTS-BGM-{_sanitize_archive_stem(str(manifest_clips[0]['name']), 'clip')}-{date_tag}"
        if len(manifest_clips) == 1
        else f"OpenTTS-BGM-Library-{len(manifest_clips)}首-{date_tag}"
    )
    stem = _sanitize_archive_stem(archive_name, default_stem) if archive_name.strip() else default_stem
    if stem.lower().endswith(".zip"):
        stem = stem[:-4] or default_stem
    destination = export_dir / f"{stem}.zip"
    if destination.exists():
        destination = export_dir / f"{stem}-{uuid.uuid4().hex[:6]}.zip"

    try:
        with ZipFile(destination, "w", compression=ZIP_DEFLATED) as archive:
            archive.writestr("bgm-library.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            for audio_path, archive_audio_path, compress_type in packaged_files:
                archive.write(audio_path, archive_audio_path, compress_type=compress_type)
    except OSError as exc:
        destination.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"无法写入配乐备份包：{exc}") from exc

    _prune_old_exports(export_dir)
    return destination, len(manifest_clips), total_audio_bytes, computed_hashes


def import_bgm_backup_package(
    *,
    package_path: Path,
    existing_records: list[dict],
    settings: Settings,
    duplicate_strategy: Literal["skip", "overwrite", "keep_both"] = "skip",
    probe_duration_fn=None,
) -> dict[str, object]:
    """Validate and restore a BGM library ZIP backup into the managed BGM directory."""
    source = package_path.expanduser()
    if not source.is_file():
        raise HTTPException(status_code=404, detail="未找到配乐备份包文件。")

    try:
        with ZipFile(source, "r") as archive:
            manifest = _read_backup_manifest(archive)
            raw_clips = manifest.get("clips")
            if not isinstance(raw_clips, list) or not raw_clips:
                raise ValueError("备份包中不包含任何配乐条目。")
            if len(raw_clips) > MAX_BACKUP_CLIP_COUNT:
                raise ValueError(f"备份包包含超过 {MAX_BACKUP_CLIP_COUNT} 条配乐，超出安全限制。")

            return _apply_manifest_import(
                archive=archive,
                raw_clips=raw_clips,
                existing_records=existing_records,
                settings=settings,
                duplicate_strategy=duplicate_strategy,
                probe_duration_fn=probe_duration_fn,
            )
    except HTTPException:
        raise
    except (BadZipFile, KeyError, OSError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=f"无法恢复配乐备份包：{exc}") from exc


def _read_backup_manifest(archive: ZipFile) -> dict:
    names = archive.namelist()
    if len(names) > MAX_BACKUP_CLIP_COUNT + 4 or any(not _is_safe_archive_path(name) for name in names):
        raise ValueError("备份包包含不安全的文件路径。")
    try:
        manifest_info = archive.getinfo("bgm-library.json")
    except KeyError as exc:
        raise ValueError("不是有效的 OpenTTS 配乐备份包（缺少 bgm-library.json）。") from exc
    if manifest_info.file_size > MAX_BACKUP_MANIFEST_BYTES:
        raise ValueError("备份清单 bgm-library.json 过大。")
    try:
        manifest = json.loads(archive.read(manifest_info).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("备份清单 JSON 解析失败。") from exc
    if not isinstance(manifest, dict) or manifest.get("schema") != BGM_BACKUP_SCHEMA:
        raise ValueError("不是 OpenTTS 配乐库备份包。")
    if manifest.get("version") != BGM_BACKUP_VERSION:
        raise ValueError("暂不支持该版本的配乐库备份包。")
    return manifest


def _apply_manifest_import(
    *,
    archive: ZipFile,
    raw_clips: list[object],
    existing_records: list[dict],
    settings: Settings,
    duplicate_strategy: Literal["skip", "overwrite", "keep_both"],
    probe_duration_fn=None,
) -> dict[str, object]:
    settings.bgm_dir.mkdir(parents=True, exist_ok=True)
    next_records = [dict(item) for item in existing_records]

    # Build fast dedupe lookup over live existing clips
    by_sha256: dict[str, int] = {}
    by_remote_source: dict[str, int] = {}
    for idx, rec in enumerate(next_records):
        rec_path = Path(str(rec.get("file_path") or ""))
        if not rec_path.is_file():
            continue
        rec_sha = str(rec.get("sha256") or "").strip()
        if not rec_sha:
            try:
                rec_sha = compute_file_sha256(rec_path)
                rec["sha256"] = rec_sha
            except OSError:
                rec_sha = ""
        if rec_sha and rec_sha not in by_sha256:
            by_sha256[rec_sha] = idx
        src_name = str(rec.get("source_name") or "").strip()
        if _is_remote_source_key(src_name) and src_name not in by_remote_source:
            by_remote_source[src_name] = idx

    imported_records: list[dict] = []
    skipped_count = 0
    updated_count = 0
    warnings: list[str] = []
    total_extracted = 0

    for idx, entry in enumerate(raw_clips, start=1):
        if not isinstance(entry, dict):
            warnings.append(f"第 {idx} 条清单格式无效，已跳过。")
            continue
        archive_audio_path = entry.get("archive_audio_path")
        if not isinstance(archive_audio_path, str) or not _is_safe_audio_archive_path(archive_audio_path):
            raise ValueError(f"第 {idx} 条配乐的音频路径无效。")
        try:
            audio_info = archive.getinfo(archive_audio_path)
        except KeyError as exc:
            raise ValueError(f"备份包缺少音频文件：{archive_audio_path}") from exc
        if audio_info.is_dir() or audio_info.file_size <= 0 or audio_info.file_size > MAX_BACKUP_SINGLE_AUDIO_BYTES:
            raise ValueError(f"备份包中的音频文件无效或超出大小限制：{archive_audio_path}")
        total_extracted += audio_info.file_size
        if total_extracted > MAX_BACKUP_TOTAL_AUDIO_BYTES:
            raise ValueError("备份包解压总体积超过 2 GB 上限。")

        audio_bytes = archive.read(audio_info)
        actual_sha = compute_bytes_sha256(audio_bytes)
        expected_sha = str(entry.get("sha256") or "").strip()
        if expected_sha and actual_sha != expected_sha:
            raise ValueError(f"配乐「{entry.get('name') or idx}」校验失败，备份文件可能已损坏。")

        name = str(entry.get("name") or f"导入配乐 {idx}").strip()[:120] or f"导入配乐 {idx}"
        source_name = str(entry.get("source_name") or "").strip()[:160]
        source_type = infer_bgm_source_type(entry) if entry.get("source_type") else infer_bgm_source_type(
            {"source_name": source_name, "source_trim_start_seconds": entry.get("source_trim_start_seconds")}
        )
        favorite = bool(entry.get("favorite", False))
        tags = normalize_bgm_tags(entry.get("tags"))
        note = str(entry.get("note") or "").strip()[:400]
        trim_start = entry.get("source_trim_start_seconds")
        trim_end = entry.get("source_trim_end_seconds")
        fallback_duration = float(entry.get("duration_seconds") or 0.0)
        ext = PurePosixPath(archive_audio_path).suffix.lower()
        if ext not in ALLOWED_BGM_AUDIO_EXTENSIONS:
            ext = ".mp3"

        existing_idx = by_sha256.get(actual_sha)
        if existing_idx is None and _is_remote_source_key(source_name):
            existing_idx = by_remote_source.get(source_name)

        if existing_idx is not None and duplicate_strategy == "skip":
            skipped_count += 1
            continue

        if existing_idx is not None and duplicate_strategy == "overwrite":
            existing = next_records[existing_idx]
            existing_path = Path(str(existing.get("file_path") or ""))
            if not existing_path.is_file() or existing.get("sha256") != actual_sha or existing_path.suffix.lower() != ext:
                target_path = settings.bgm_dir / f"{existing['id']}{ext}"
                tmp_path = target_path.with_suffix(f"{ext}.incoming")
                tmp_path.write_bytes(audio_bytes)
                tmp_path.replace(target_path)
                if existing_path.is_file() and existing_path.resolve() != target_path.resolve():
                    try:
                        existing_path.unlink()
                    except OSError:
                        pass
                existing["file_path"] = str(target_path)
                existing["file_size_bytes"] = len(audio_bytes)
                existing["sha256"] = actual_sha
                if probe_duration_fn is not None:
                    existing["duration_seconds"] = round(
                        float(probe_duration_fn(target_path, settings.ffmpeg_path, fallback_duration)), 3
                    )
            existing["name"] = name
            existing["source_name"] = source_name or existing.get("source_name") or ""
            existing["source_type"] = source_type
            existing["favorite"] = favorite
            existing["tags"] = tags
            existing["note"] = note
            existing["source_trim_start_seconds"] = trim_start
            existing["source_trim_end_seconds"] = trim_end
            existing["updated_at"] = utc_now_iso()
            imported_records.append(existing)
            updated_count += 1
            continue

        # Create a brand new managed clip
        new_id = f"bgm-{uuid.uuid4().hex[:12]}"
        target_path = settings.bgm_dir / f"{new_id}{ext}"
        target_path.write_bytes(audio_bytes)
        final_duration = (
            round(float(probe_duration_fn(target_path, settings.ffmpeg_path, fallback_duration)), 3)
            if probe_duration_fn is not None
            else round(max(0.0, fallback_duration), 3)
        )
        now_iso = utc_now_iso()
        new_record = {
            "id": new_id,
            "name": name,
            "source_name": source_name,
            "source_type": source_type,
            "favorite": favorite,
            "tags": tags,
            "note": note,
            "file_path": str(target_path),
            "duration_seconds": final_duration,
            "file_size_bytes": len(audio_bytes),
            "source_trim_start_seconds": round(float(trim_start), 3) if trim_start is not None else None,
            "source_trim_end_seconds": round(float(trim_end), 3) if trim_end is not None else None,
            "sha256": actual_sha,
            "created_at": str(entry.get("created_at") or now_iso),
            "updated_at": now_iso,
        }
        next_records.insert(0, new_record)
        imported_records.append(new_record)
        # Re-index newly inserted record for intra-archive dedupe
        by_sha256 = {k: v + 1 for k, v in by_sha256.items()}
        by_remote_source = {k: v + 1 for k, v in by_remote_source.items()}
        by_sha256[actual_sha] = 0
        if _is_remote_source_key(source_name):
            by_remote_source[source_name] = 0

    return {
        "records": next_records,
        "imported": imported_records,
        "imported_count": len(imported_records) - updated_count,
        "skipped_count": skipped_count,
        "updated_count": updated_count,
        "warnings": warnings,
    }
