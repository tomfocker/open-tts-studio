from __future__ import annotations

from datetime import datetime, timezone
import json
import mimetypes
from pathlib import Path
import threading
import uuid
import wave

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from tts_api.config import Settings, get_settings

router = APIRouter(prefix="/v1/bgm", tags=["bgm"])

BGM_MAX_UPLOAD_BYTES = 80 * 1024 * 1024
ALLOWED_BGM_EXTENSIONS = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac", ".opus"}
_LOCK = threading.RLock()


class BgmClipRecord(BaseModel):
    id: str
    name: str
    source_name: str = ""
    file_path: str
    audio_url: str
    duration_seconds: float = 0.0
    file_size_bytes: int = 0
    source_trim_start_seconds: float | None = None
    source_trim_end_seconds: float | None = None
    created_at: str


class BgmClipListResponse(BaseModel):
    clips: list[BgmClipRecord]


class BgmClipUpdateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_within(candidate: Path, root: Path) -> bool:
    try:
        candidate.resolve().relative_to(root.resolve())
        return True
    except (OSError, ValueError):
        return False


def _read_wav_duration(path: Path) -> float:
    try:
        with wave.open(str(path), "rb") as wf:
            rate = wf.getframerate()
            frames = wf.getnframes()
            if rate > 0 and frames > 0:
                return round(frames / float(rate), 3)
    except (wave.Error, OSError, EOFError):
        pass
    return 0.0


def _load_records(settings: Settings) -> list[dict]:
    lib_file = settings.bgm_library_file
    if not lib_file.is_file():
        return []
    try:
        raw = json.loads(lib_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    items = raw.get("clips") if isinstance(raw, dict) else raw
    if not isinstance(items, list):
        return []
    return [item for item in items if isinstance(item, dict) and item.get("id") and item.get("file_path")]


def _save_records(settings: Settings, records: list[dict]) -> None:
    lib_file = settings.bgm_library_file
    lib_file.parent.mkdir(parents=True, exist_ok=True)
    tmp_file = lib_file.with_suffix(".json.tmp")
    tmp_file.write_text(json.dumps({"clips": records}, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_file.replace(lib_file)


def _to_public_record(raw: dict) -> BgmClipRecord:
    clip_id = str(raw["id"])
    return BgmClipRecord(
        id=clip_id,
        name=str(raw.get("name") or "未命名配乐"),
        source_name=str(raw.get("source_name") or ""),
        file_path=str(raw["file_path"]),
        audio_url=f"/v1/bgm/{clip_id}/audio",
        duration_seconds=float(raw.get("duration_seconds") or 0.0),
        file_size_bytes=int(raw.get("file_size_bytes") or 0),
        source_trim_start_seconds=(
            float(raw["source_trim_start_seconds"])
            if raw.get("source_trim_start_seconds") is not None
            else None
        ),
        source_trim_end_seconds=(
            float(raw["source_trim_end_seconds"])
            if raw.get("source_trim_end_seconds") is not None
            else None
        ),
        created_at=str(raw.get("created_at") or ""),
    )


@router.get("", response_model=BgmClipListResponse)
def list_bgm_clips() -> BgmClipListResponse:
    settings = get_settings()
    with _LOCK:
        records = _load_records(settings)
        live_records = [item for item in records if Path(str(item["file_path"])).is_file()]
        if len(live_records) != len(records):
            _save_records(settings, live_records)
        clips = [_to_public_record(item) for item in live_records]
    clips.sort(key=lambda c: c.created_at, reverse=True)
    return BgmClipListResponse(clips=clips)


@router.post("", response_model=BgmClipRecord, status_code=201)
async def save_bgm_clip(
    file: UploadFile = File(...),
    name: str = Form(...),
    source_name: str = Form(default=""),
    duration_seconds: float = Form(default=0.0),
    source_trim_start_seconds: float | None = Form(default=None),
    source_trim_end_seconds: float | None = Form(default=None),
) -> BgmClipRecord:
    clean_name = name.strip()[:120]
    if not clean_name:
        raise HTTPException(status_code=400, detail="配乐名称不能为空。")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的配乐音频内容为空。")
    if len(raw_bytes) > BGM_MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="配乐片段超过 80 MB 上限。")

    original_ext = Path(file.filename or "clip.wav").suffix.lower()
    ext = original_ext if original_ext in ALLOWED_BGM_EXTENSIONS else ".wav"
    if ext == ".wav" and not (len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WAVE"):
        raise HTTPException(status_code=400, detail="无效的 WAV 音频数据。")

    settings = get_settings()
    clip_id = f"bgm-{uuid.uuid4().hex[:12]}"
    settings.bgm_dir.mkdir(parents=True, exist_ok=True)
    target_path = settings.bgm_dir / f"{clip_id}{ext}"
    target_path.write_bytes(raw_bytes)

    parsed_duration = _read_wav_duration(target_path) if ext == ".wav" else 0.0
    final_duration = parsed_duration if parsed_duration > 0 else max(0.0, float(duration_seconds or 0.0))

    record = {
        "id": clip_id,
        "name": clean_name,
        "source_name": source_name.strip()[:160],
        "file_path": str(target_path),
        "duration_seconds": round(final_duration, 3),
        "file_size_bytes": len(raw_bytes),
        "source_trim_start_seconds": round(float(source_trim_start_seconds), 3) if source_trim_start_seconds is not None else None,
        "source_trim_end_seconds": round(float(source_trim_end_seconds), 3) if source_trim_end_seconds is not None else None,
        "created_at": _now_iso(),
    }

    with _LOCK:
        records = _load_records(settings)
        records.insert(0, record)
        _save_records(settings, records)

    return _to_public_record(record)


@router.patch("/{clip_id}", response_model=BgmClipRecord)
def rename_bgm_clip(clip_id: str, payload: BgmClipUpdateRequest) -> BgmClipRecord:
    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="配乐名称不能为空。")
    settings = get_settings()
    with _LOCK:
        records = _load_records(settings)
        target = next((item for item in records if item.get("id") == clip_id), None)
        if target is None:
            raise HTTPException(status_code=404, detail="配乐片段不存在。")
        target["name"] = clean_name[:120]
        _save_records(settings, records)
        return _to_public_record(target)


@router.delete("/{clip_id}")
def delete_bgm_clip(clip_id: str) -> dict:
    settings = get_settings()
    with _LOCK:
        records = _load_records(settings)
        target = next((item for item in records if item.get("id") == clip_id), None)
        if target is None:
            raise HTTPException(status_code=404, detail="配乐片段不存在。")
        remaining = [item for item in records if item.get("id") != clip_id]
        _save_records(settings, remaining)

    file_path = Path(str(target["file_path"]))
    if file_path.is_file() and _safe_within(file_path, settings.bgm_dir):
        try:
            file_path.unlink()
        except OSError:
            pass
    return {"deleted": True, "id": clip_id}


@router.get("/{clip_id}/audio")
def stream_bgm_clip_audio(clip_id: str) -> FileResponse:
    settings = get_settings()
    with _LOCK:
        records = _load_records(settings)
        target = next((item for item in records if item.get("id") == clip_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail="配乐片段不存在。")
    file_path = Path(str(target["file_path"]))
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="配乐音频文件已丢失。")
    media_type, _ = mimetypes.guess_type(str(file_path))
    return FileResponse(path=file_path, media_type=media_type or "audio/wav", filename=file_path.name)
