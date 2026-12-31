from pathlib import Path

from fastapi import APIRouter, Query

from tts_api.config import get_settings
from tts_api.enhancement import get_audio_enhancement_store
from tts_api.model_instances import list_model_instances
from tts_api.runtime_memory import resolve_runtime_settings, runtime_workers
from tts_api.schemas import AudioEnhancementJobStatus, TranscriptionJobStatus
from tts_api.separation import AudioSeparationStatus, _paths as _separation_paths, get_audio_separation_store
from tts_api.system_monitor import collect_system_status
from tts_api.transcription import get_transcription_store

router = APIRouter()


def _collect_temp_cache_entries(settings, *, orphans_only: bool = False) -> list[tuple[str, Path, int]]:
    """Collect removable staged temp files while never touching active jobs."""
    active_transcription_ids: set[str] = set()
    kept_transcription_ids: set[str] = set()
    for job in get_transcription_store(settings).list():
        kept_transcription_ids.add(job.request.input_id)
        if job.status in {TranscriptionJobStatus.queued, TranscriptionJobStatus.running}:
            active_transcription_ids.add(job.request.input_id)

    active_enhancement_ids: set[str] = set()
    kept_enhancement_ids: set[str] = set()
    for job in get_audio_enhancement_store(settings).list():
        kept_enhancement_ids.add(job.request.input_id)
        if job.status in {AudioEnhancementJobStatus.queued, AudioEnhancementJobStatus.running}:
            active_enhancement_ids.add(job.request.input_id)

    active_separation_ids: set[str] = set()
    kept_separation_ids: set[str] = set()
    for job in get_audio_separation_store(settings).list():
        kept_separation_ids.add(job.request.input_id)
        if job.status in {AudioSeparationStatus.queued, AudioSeparationStatus.running}:
            active_separation_ids.add(job.request.input_id)

    buckets: list[tuple[str, Path, set[str]]] = [
        (
            "transcription_inputs",
            settings.transcription_input_dir,
            kept_transcription_ids if orphans_only else active_transcription_ids,
        ),
        (
            "enhancement_inputs",
            settings.audio_enhancement_input_dir,
            kept_enhancement_ids if orphans_only else active_enhancement_ids,
        ),
        (
            "separation_inputs",
            _separation_paths(settings).inputs,
            kept_separation_ids if orphans_only else active_separation_ids,
        ),
        (
            "reader_tmp",
            settings.doubao_data_dir / "reader-tmp",
            set(),
        ),
    ]

    removable: list[tuple[str, Path, int]] = []
    for bucket_name, directory, protected_ids in buckets:
        if not directory.is_dir():
            continue
        for entry in directory.iterdir():
            if not entry.is_file():
                continue
            if entry.stem in protected_ids:
                continue
            try:
                size = entry.stat().st_size
            except OSError:
                continue
            removable.append((bucket_name, entry, size))
    return removable


@router.get("/v1/system/temp-cache")
def inspect_temp_cache(orphans_only: bool = Query(default=False)) -> dict:
    settings = get_settings()
    entries = _collect_temp_cache_entries(settings, orphans_only=orphans_only)
    by_bucket: dict[str, dict[str, int]] = {}
    total_bytes = 0
    for bucket, _path, size in entries:
        info = by_bucket.setdefault(bucket, {"file_count": 0, "bytes": 0})
        info["file_count"] += 1
        info["bytes"] += size
        total_bytes += size
    return {
        "orphans_only": orphans_only,
        "file_count": len(entries),
        "total_bytes": total_bytes,
        "buckets": by_bucket,
    }


@router.post("/v1/system/temp-cache/cleanup")
def cleanup_temp_cache(orphans_only: bool = Query(default=False)) -> dict:
    settings = get_settings()
    entries = _collect_temp_cache_entries(settings, orphans_only=orphans_only)
    deleted_files = 0
    freed_bytes = 0
    failed_files = 0
    for _bucket, path, size in entries:
        try:
            path.unlink(missing_ok=True)
            deleted_files += 1
            freed_bytes += size
        except OSError:
            failed_files += 1
    return {
        "orphans_only": orphans_only,
        "deleted_files": deleted_files,
        "freed_bytes": freed_bytes,
        "failed_files": failed_files,
    }


@router.get("/v1/system/status")
def system_status() -> dict:
    settings = get_settings()
    runtime_settings = resolve_runtime_settings(settings)
    instances = list_model_instances(settings)
    status = collect_system_status()
    status["workers"] = runtime_workers(runtime_settings)
    status["model_instances"] = {
        instance.model_id: {
            "enabled": instance.enabled,
            "status": instance.status,
            "root_path": str(instance.root_path) if instance.root_path else None,
            "last_health_check_at": instance.last_health_check_at.isoformat() if instance.last_health_check_at else None,
            "last_success_at": instance.last_success_at.isoformat() if instance.last_success_at else None,
            "last_error": instance.last_error,
        }
        for instance in instances
    }
    return status
