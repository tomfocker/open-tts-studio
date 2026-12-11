from __future__ import annotations

from datetime import datetime, timezone
import json
import mimetypes
from pathlib import Path
import re
import threading
from typing import Literal
from urllib.parse import quote
import uuid
import wave

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
import httpx
from pydantic import BaseModel, Field

from tts_api.audio import probe_audio_metadata
from tts_api.bgm_search import (
    BgmSearchError,
    BgmSearchScope,
    BgmSource,
    download_online_audio_bytes,
    resolve_online_stream,
    search_online_bgm,
)
from tts_api.config import Settings, get_settings
from tts_api.ncm import AudioTargetFormat, NcmDecodeError, decrypt_ncm_bytes, transcode_audio_bytes
from tts_api.netease_auth import (
    NeteaseAccountInfo,
    NeteaseAuthError,
    QrLoginState,
    get_netease_account_status,
    load_netease_auth_cookies,
    logout_netease,
    poll_netease_qr_login,
    save_netease_cookie_session,
    start_netease_qr_login,
)

router = APIRouter(prefix="/v1/bgm", tags=["bgm"])

BGM_MAX_UPLOAD_BYTES = 80 * 1024 * 1024
NCM_MAX_UPLOAD_BYTES = 150 * 1024 * 1024
BGM_CACHE_MAX_FILES = 24
ALLOWED_BGM_EXTENSIONS = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac", ".opus"}
_INVALID_FILE_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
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


class BgmSearchItem(BaseModel):
    id: str
    source: BgmSource
    title: str
    artist: str = ""
    album: str = ""
    duration_seconds: float = 0.0
    cover_url: str = ""
    downloadable: bool = True
    vip_only: bool = False
    source_url: str = ""
    badge: str = ""


class BgmSearchResponse(BaseModel):
    query: str
    source: BgmSearchScope
    results: list[BgmSearchItem]
    warnings: list[str] = Field(default_factory=list)


class BgmDownloadRequest(BaseModel):
    source: BgmSource
    track_id: str = Field(min_length=1, max_length=120)
    title: str = Field(default="", max_length=160)
    artist: str = Field(default="", max_length=120)
    output_format: AudioTargetFormat = "mp3"
    save_to_library: bool = False


class BgmImportResult(BaseModel):
    name: str
    title: str
    artist: str = ""
    album: str = ""
    source_format: str
    output_format: AudioTargetFormat
    duration_seconds: float = 0.0
    file_size_bytes: int = 0
    file_path: str
    audio_url: str
    saved_clip: BgmClipRecord | None = None


class NeteaseAccountResponse(BaseModel):
    logged_in: bool
    user_id: int | None = None
    nickname: str = ""
    avatar_url: str = ""
    vip_type: int = 0
    is_vip: bool = False
    updated_at: str = ""


class NeteaseQrStartResponse(BaseModel):
    session_id: str
    qr_url: str
    qr_image_data_url: str
    expires_in: int


class NeteaseQrPollResponse(BaseModel):
    status: QrLoginState
    message: str
    nickname: str = ""
    avatar_url: str = ""
    account: NeteaseAccountResponse | None = None


class NeteaseCookieImportRequest(BaseModel):
    cookie: str = Field(min_length=5, max_length=16000)


def _to_account_response(info: NeteaseAccountInfo) -> NeteaseAccountResponse:
    return NeteaseAccountResponse(
        logged_in=info.logged_in,
        user_id=info.user_id,
        nickname=info.nickname,
        avatar_url=info.avatar_url,
        vip_type=info.vip_type,
        is_vip=info.is_vip,
        updated_at=info.updated_at,
    )


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_within(candidate: Path, root: Path) -> bool:
    try:
        candidate.resolve().relative_to(root.resolve())
        return True
    except (OSError, ValueError):
        return False


def _sanitize_filename(name: str, fallback: str = "bgm") -> str:
    cleaned = _INVALID_FILE_CHARS.sub("_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    return cleaned[:64] or fallback


def _unique_file_path(directory: Path, stem: str, ext: str) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    suffix = ext if ext.startswith(".") else f".{ext}"
    candidate = directory / f"{stem}{suffix}"
    if not candidate.exists():
        return candidate
    for idx in range(2, 1000):
        candidate = directory / f"{stem}-{idx:02d}{suffix}"
        if not candidate.exists():
            return candidate
    return directory / f"{stem}-{uuid.uuid4().hex[:6]}{suffix}"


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


def _probe_duration(path: Path, ffmpeg_path: str, fallback: float = 0.0) -> float:
    if path.suffix.lower() == ".wav":
        wav_dur = _read_wav_duration(path)
        if wav_dur > 0:
            return wav_dur
    try:
        _, dur = probe_audio_metadata(path, ffmpeg_path=ffmpeg_path)
        if dur > 0:
            return round(dur, 3)
    except Exception:
        pass
    return round(max(0.0, float(fallback or 0.0)), 3)


def _prune_cache_dir(cache_dir: Path, keep: int = BGM_CACHE_MAX_FILES) -> None:
    if not cache_dir.is_dir():
        return
    try:
        files = [p for p in cache_dir.iterdir() if p.is_file()]
        if len(files) <= keep:
            return
        files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in files[keep:]:
            try:
                stale.unlink()
            except OSError:
                pass
    except OSError:
        pass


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


def _persist_library_clip(
    settings: Settings,
    *,
    audio_bytes: bytes,
    ext: str,
    name: str,
    source_name: str = "",
    fallback_duration: float = 0.0,
    source_trim_start_seconds: float | None = None,
    source_trim_end_seconds: float | None = None,
) -> BgmClipRecord:
    clip_id = f"bgm-{uuid.uuid4().hex[:12]}"
    settings.bgm_dir.mkdir(parents=True, exist_ok=True)
    suffix = ext if ext.startswith(".") else f".{ext}"
    target_path = settings.bgm_dir / f"{clip_id}{suffix}"
    target_path.write_bytes(audio_bytes)

    final_duration = _probe_duration(target_path, settings.ffmpeg_path, fallback=fallback_duration)
    record = {
        "id": clip_id,
        "name": name.strip()[:120] or "未命名配乐",
        "source_name": source_name.strip()[:160],
        "file_path": str(target_path),
        "duration_seconds": round(final_duration, 3),
        "file_size_bytes": len(audio_bytes),
        "source_trim_start_seconds": round(float(source_trim_start_seconds), 3) if source_trim_start_seconds is not None else None,
        "source_trim_end_seconds": round(float(source_trim_end_seconds), 3) if source_trim_end_seconds is not None else None,
        "created_at": _now_iso(),
    }
    with _LOCK:
        records = _load_records(settings)
        records.insert(0, record)
        _save_records(settings, records)
    return _to_public_record(record)


# ---------------------------------------------------------------------------
# NetEase Account QR Login (Official Auth — No DRM Bypass)
# ---------------------------------------------------------------------------

@router.get("/netease/auth/status", response_model=NeteaseAccountResponse)
def get_netease_auth_status(refresh: bool = Query(default=False)) -> NeteaseAccountResponse:
    settings = get_settings()
    info = get_netease_account_status(settings, refresh_remote=refresh)
    return _to_account_response(info)


@router.post("/netease/auth/qr/start", response_model=NeteaseQrStartResponse)
def start_netease_auth_qr() -> NeteaseQrStartResponse:
    try:
        started = start_netease_qr_login()
    except NeteaseAuthError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return NeteaseQrStartResponse(
        session_id=started.session_id,
        qr_url=started.qr_url,
        qr_image_data_url=started.qr_image_data_url,
        expires_in=started.expires_in,
    )


@router.get("/netease/auth/qr/poll", response_model=NeteaseQrPollResponse)
def poll_netease_auth_qr(session_id: str = Query(min_length=1, max_length=120)) -> NeteaseQrPollResponse:
    settings = get_settings()
    result = poll_netease_qr_login(session_id, settings)
    return NeteaseQrPollResponse(
        status=result.status,
        message=result.message,
        nickname=result.nickname,
        avatar_url=result.avatar_url,
        account=_to_account_response(result.account) if result.account else None,
    )


@router.post("/netease/auth/cookie", response_model=NeteaseAccountResponse)
def import_netease_auth_cookie(payload: NeteaseCookieImportRequest) -> NeteaseAccountResponse:
    settings = get_settings()
    try:
        account = save_netease_cookie_session(payload.cookie, settings)
    except NeteaseAuthError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _to_account_response(account)


@router.post("/netease/auth/logout")
def logout_netease_auth() -> dict:
    settings = get_settings()
    logout_netease(settings)
    return {"logged_out": True}


# ---------------------------------------------------------------------------
# Online Search, Preview, Download & NCM Auto-Conversion Endpoints
# (Declared BEFORE /{clip_id} so static paths always match first.)
# ---------------------------------------------------------------------------

@router.get("/search", response_model=BgmSearchResponse)
def search_bgm(
    q: str = Query(min_length=1, max_length=200),
    source: BgmSearchScope = Query(default="all"),
    limit: int = Query(default=12, ge=1, le=30),
    short_only: bool = Query(default=True),
) -> BgmSearchResponse:
    clean_q = q.strip()
    if not clean_q:
        raise HTTPException(status_code=400, detail="请输入配乐关键词或歌曲/视频链接。")
    settings = get_settings()
    auth = load_netease_auth_cookies(settings)
    netease_logged_in = bool(auth and auth[1].logged_in)
    netease_is_vip = bool(auth and auth[1].is_vip)
    try:
        tracks, warnings = search_online_bgm(
            clean_q,
            source=source,
            limit=limit,
            short_only=short_only,
            netease_logged_in=netease_logged_in,
            netease_is_vip=netease_is_vip,
        )
    except BgmSearchError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return BgmSearchResponse(
        query=clean_q,
        source=source,
        results=[
            BgmSearchItem(
                id=t.id,
                source=t.source,
                title=t.title,
                artist=t.artist,
                album=t.album,
                duration_seconds=t.duration_seconds,
                cover_url=t.cover_url,
                downloadable=t.downloadable,
                vip_only=t.vip_only,
                source_url=t.source_url,
                badge=t.badge,
            )
            for t in tracks
        ],
        warnings=warnings,
    )


@router.get("/preview")
def preview_online_bgm(
    request: Request,
    source: BgmSource = Query(...),
    track_id: str = Query(min_length=1, max_length=120),
) -> StreamingResponse:
    """Proxy-stream an online BGM track with Range support for instant auditioning."""
    settings = get_settings()
    auth = load_netease_auth_cookies(settings) if source == "netease" else None
    try:
        desc = resolve_online_stream(
            source,
            track_id,
            netease_cookies=auth[0] if auth else None,
            prefer_lossless=False,
        )
    except BgmSearchError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    upstream_headers = dict(desc.headers)
    range_header = request.headers.get("range")
    if range_header:
        upstream_headers["Range"] = range_header

    client = httpx.Client(timeout=30.0, follow_redirects=True)
    try:
        req = client.build_request("GET", desc.url, headers=upstream_headers)
        upstream = client.send(req, stream=True)
    except httpx.HTTPError as exc:
        client.close()
        raise HTTPException(status_code=502, detail=f"试听音频连接失败：{exc}") from exc

    ct = (upstream.headers.get("content-type") or "").lower()
    if upstream.status_code >= 400 or "text/html" in ct:
        status_code = upstream.status_code
        upstream.close()
        client.close()
        raise HTTPException(status_code=502, detail=f"无法在线试听该曲目（HTTP {status_code}）。")

    response_headers: dict[str, str] = {"Accept-Ranges": "bytes"}
    for key in ("content-length", "content-range"):
        val = upstream.headers.get(key)
        if val:
            response_headers[key.title()] = val

    media_type = desc.media_type
    if ct and ct.startswith("audio/"):
        media_type = ct.split(";")[0].strip()

    def _iter_stream():
        try:
            for chunk in upstream.iter_bytes(chunk_size=32768):
                yield chunk
        finally:
            upstream.close()
            client.close()

    return StreamingResponse(
        _iter_stream(),
        status_code=upstream.status_code,
        media_type=media_type,
        headers=response_headers,
    )


@router.post("/download", response_model=BgmImportResult)
def download_online_bgm(payload: BgmDownloadRequest) -> BgmImportResult:
    settings = get_settings()
    auth = load_netease_auth_cookies(settings) if payload.source == "netease" else None
    try:
        raw_bytes, source_ext = download_online_audio_bytes(
            payload.source,
            payload.track_id,
            netease_cookies=auth[0] if auth else None,
            prefer_lossless=(payload.output_format == "wav"),
        )
    except BgmSearchError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    title = payload.title.strip() or payload.track_id
    artist = payload.artist.strip()
    display_name = f"{title} - {artist}" if artist and artist not in title else title
    display_name = display_name[:120]

    try:
        converted_bytes = transcode_audio_bytes(
            raw_bytes,
            source_ext,
            payload.output_format,
            ffmpeg_path=settings.ffmpeg_path,
            title=title,
            artist=artist,
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    ext = f".{payload.output_format}"
    if payload.save_to_library:
        saved = _persist_library_clip(
            settings,
            audio_bytes=converted_bytes,
            ext=ext,
            name=display_name,
            source_name=f"{payload.source}:{payload.track_id}",
        )
        return BgmImportResult(
            name=saved.name,
            title=title,
            artist=artist,
            source_format=source_ext,
            output_format=payload.output_format,
            duration_seconds=saved.duration_seconds,
            file_size_bytes=saved.file_size_bytes,
            file_path=saved.file_path,
            audio_url=saved.audio_url,
            saved_clip=saved,
        )

    cache_dir = settings.bgm_dir / "_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_id = f"dl-{uuid.uuid4().hex[:12]}{ext}"
    target_path = cache_dir / cache_id
    target_path.write_bytes(converted_bytes)
    _prune_cache_dir(cache_dir)
    duration = _probe_duration(target_path, settings.ffmpeg_path)

    return BgmImportResult(
        name=display_name,
        title=title,
        artist=artist,
        source_format=source_ext,
        output_format=payload.output_format,
        duration_seconds=duration,
        file_size_bytes=len(converted_bytes),
        file_path=str(target_path),
        audio_url=f"/v1/bgm/cache/{cache_id}",
        saved_clip=None,
    )


@router.get("/cache/{cache_id}")
def stream_bgm_cache_file(cache_id: str) -> FileResponse:
    if not cache_id or "/" in cache_id or "\\" in cache_id or ".." in cache_id:
        raise HTTPException(status_code=400, detail="无效的缓存文件标识。")
    settings = get_settings()
    cache_dir = settings.bgm_dir / "_cache"
    target = cache_dir / cache_id
    if not _safe_within(target, cache_dir) or not target.is_file():
        raise HTTPException(status_code=404, detail="临时配乐文件不存在或已过期。")
    media_type, _ = mimetypes.guess_type(str(target))
    return FileResponse(path=target, media_type=media_type or "audio/mpeg", filename=target.name)


@router.post("/convert-ncm", response_model=BgmImportResult)
async def convert_ncm_upload(
    file: UploadFile = File(...),
    output_format: AudioTargetFormat = Form(default="mp3"),
    save_to_library: bool = Form(default=False),
    name: str = Form(default=""),
) -> BgmImportResult:
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的 NCM 文件为空。")
    if len(raw_bytes) > NCM_MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="NCM 文件超过 150 MB 上限。")

    try:
        decoded = decrypt_ncm_bytes(raw_bytes, fallback_name=file.filename or "")
    except NcmDecodeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    settings = get_settings()
    try:
        converted_bytes = transcode_audio_bytes(
            decoded.audio_bytes,
            decoded.source_format,
            output_format,
            ffmpeg_path=settings.ffmpeg_path,
            title=decoded.title,
            artist=decoded.artist,
            album=decoded.album,
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    default_name = f"{decoded.title} - {decoded.artist}" if decoded.artist else decoded.title
    display_name = (name.strip() or default_name)[:120]
    fallback_dur = decoded.duration_ms / 1000.0 if decoded.duration_ms > 0 else 0.0
    ext = f".{output_format}"

    if save_to_library:
        saved = _persist_library_clip(
            settings,
            audio_bytes=converted_bytes,
            ext=ext,
            name=display_name,
            source_name=file.filename or f"{decoded.title}.ncm",
            fallback_duration=fallback_dur,
        )
        return BgmImportResult(
            name=saved.name,
            title=decoded.title,
            artist=decoded.artist,
            album=decoded.album,
            source_format=decoded.source_format,
            output_format=output_format,
            duration_seconds=saved.duration_seconds,
            file_size_bytes=saved.file_size_bytes,
            file_path=saved.file_path,
            audio_url=saved.audio_url,
            saved_clip=saved,
        )

    converted_dir = settings.bgm_dir / "converted"
    safe_stem = _sanitize_filename(display_name, fallback="ncm-converted")
    target_path = _unique_file_path(converted_dir, safe_stem, ext)
    target_path.write_bytes(converted_bytes)
    duration = _probe_duration(target_path, settings.ffmpeg_path, fallback=fallback_dur)

    return BgmImportResult(
        name=display_name,
        title=decoded.title,
        artist=decoded.artist,
        album=decoded.album,
        source_format=decoded.source_format,
        output_format=output_format,
        duration_seconds=duration,
        file_size_bytes=len(converted_bytes),
        file_path=str(target_path),
        audio_url=f"/v1/bgm/converted/{quote(target_path.name, safe='')}",
        saved_clip=None,
    )


@router.get("/converted/{file_name}")
def stream_converted_bgm_file(file_name: str) -> FileResponse:
    if not file_name or "/" in file_name or "\\" in file_name or ".." in file_name:
        raise HTTPException(status_code=400, detail="无效的文件名称。")
    settings = get_settings()
    converted_dir = settings.bgm_dir / "converted"
    target = converted_dir / file_name
    if not _safe_within(target, converted_dir) or not target.is_file():
        raise HTTPException(status_code=404, detail="转换后的音频文件不存在。")
    media_type, _ = mimetypes.guess_type(str(target))
    return FileResponse(path=target, media_type=media_type or "audio/mpeg", filename=target.name)


# ---------------------------------------------------------------------------
# Saved BGM Clip Library CRUD
# ---------------------------------------------------------------------------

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
    return _persist_library_clip(
        settings,
        audio_bytes=raw_bytes,
        ext=ext,
        name=clean_name,
        source_name=source_name,
        fallback_duration=float(duration_seconds or 0.0),
        source_trim_start_seconds=source_trim_start_seconds,
        source_trim_end_seconds=source_trim_end_seconds,
    )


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
