from __future__ import annotations

from datetime import datetime, timezone
import ipaddress
import json
import mimetypes
from pathlib import Path
import re
import threading
from typing import Literal
from urllib.parse import quote, urlparse
import uuid
import wave

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
import httpx
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from tts_api.audio import probe_audio_metadata
from tts_api.bgm_backup import (
    compute_bytes_sha256,
    create_bgm_backup_package,
    import_bgm_backup_package,
    infer_bgm_audio_format,
    infer_bgm_source_type,
    normalize_bgm_tags,
)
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
    source_type: str = "local"
    audio_format: str = "wav"
    favorite: bool = False
    tags: list[str] = Field(default_factory=list)
    note: str = ""
    file_path: str
    audio_url: str
    duration_seconds: float = 0.0
    file_size_bytes: int = 0
    source_trim_start_seconds: float | None = None
    source_trim_end_seconds: float | None = None
    sha256: str = ""
    created_at: str
    updated_at: str = ""


class BgmClipListResponse(BaseModel):
    clips: list[BgmClipRecord]


class BgmClipUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    favorite: bool | None = None
    tags: list[str] | None = None
    note: str | None = Field(default=None, max_length=400)


class BgmLibraryInfoResponse(BaseModel):
    clip_count: int
    favorite_count: int
    total_bytes: int
    bgm_dir: str
    library_file: str
    all_tags: list[str] = Field(default_factory=list)
    source_counts: dict[str, int] = Field(default_factory=dict)


class BgmBatchDeleteRequest(BaseModel):
    clip_ids: list[str] = Field(min_length=1, max_length=500)


class BgmBatchDeleteResponse(BaseModel):
    deleted_ids: list[str]
    deleted_count: int


class BgmBackupExportRequest(BaseModel):
    clip_ids: list[str] | None = Field(default=None, max_length=500)
    archive_name: str = Field(default="", max_length=120)


class BgmBackupExportResponse(BaseModel):
    file_name: str
    export_path: str
    download_url: str
    clip_count: int
    total_bytes: int


class BgmBackupImportRequest(BaseModel):
    package_path: str = Field(min_length=1, max_length=2000)
    duplicate_strategy: Literal["skip", "overwrite", "keep_both"] = "skip"


class BgmBackupImportResponse(BaseModel):
    imported: list[BgmClipRecord]
    imported_count: int
    skipped_count: int
    updated_count: int
    warnings: list[str] = Field(default_factory=list)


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


class BgmImportUrlRequest(BaseModel):
    url: str = Field(min_length=8, max_length=4000)
    backup_urls: list[str] = Field(default_factory=list)
    title: str = Field(default="", max_length=160)
    artist: str = Field(default="", max_length=120)
    source_key: str = Field(default="", max_length=160)
    source_label: str = Field(default="", max_length=120)
    referer: str = Field(default="https://www.douyin.com/", max_length=300)
    output_format: AudioTargetFormat = "mp3"
    save_to_library: bool = True
    dedupe_by_source: bool = True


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
    file_path = str(raw["file_path"])
    created_at = str(raw.get("created_at") or "")
    return BgmClipRecord(
        id=clip_id,
        name=str(raw.get("name") or "未命名配乐"),
        source_name=str(raw.get("source_name") or ""),
        source_type=infer_bgm_source_type(raw),
        audio_format=infer_bgm_audio_format(file_path),
        favorite=bool(raw.get("favorite", False)),
        tags=normalize_bgm_tags(raw.get("tags")),
        note=str(raw.get("note") or ""),
        file_path=file_path,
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
        sha256=str(raw.get("sha256") or ""),
        created_at=created_at,
        updated_at=str(raw.get("updated_at") or created_at),
    )


def _persist_library_clip(
    settings: Settings,
    *,
    audio_bytes: bytes,
    ext: str,
    name: str,
    source_name: str = "",
    source_type: str = "",
    favorite: bool = False,
    tags: list[str] | None = None,
    note: str = "",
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
    now_iso = _now_iso()
    record = {
        "id": clip_id,
        "name": name.strip()[:120] or "未命名配乐",
        "source_name": source_name.strip()[:160],
        "source_type": infer_bgm_source_type(
            {
                "source_type": source_type,
                "source_name": source_name,
                "source_trim_start_seconds": source_trim_start_seconds,
                "source_trim_end_seconds": source_trim_end_seconds,
            }
        ),
        "favorite": bool(favorite),
        "tags": normalize_bgm_tags(tags or []),
        "note": note.strip()[:400],
        "file_path": str(target_path),
        "duration_seconds": round(final_duration, 3),
        "file_size_bytes": len(audio_bytes),
        "source_trim_start_seconds": round(float(source_trim_start_seconds), 3) if source_trim_start_seconds is not None else None,
        "source_trim_end_seconds": round(float(source_trim_end_seconds), 3) if source_trim_end_seconds is not None else None,
        "sha256": compute_bytes_sha256(audio_bytes),
        "created_at": now_iso,
        "updated_at": now_iso,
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

    client = httpx.Client(
        timeout=30.0,
        follow_redirects=True,
        event_hooks={"response": [lambda resp: _check_redirect_target(resp, require_douyin_host=True)]},
    )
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


_DOUYIN_MEDIA_HOST_SUFFIXES = (
    "douyinstatic.com",
    "douyinvod.com",
    "douyin.com",
    "iesdouyin.com",
    "ibytedtos.com",
    "bytecdn.cn",
    "bytedance.com",
    "amemv.com",
    "snssdk.com",
    "zjcdn.com",
    "toutiaovod.com",
    "bytegecko.com",
    "volccdn.com",
)


def _validate_public_media_url(raw_url: str, *, require_douyin_host: bool = False) -> str:
    candidate = (raw_url or "").strip()
    parsed = urlparse(candidate)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise HTTPException(status_code=400, detail="音频链接格式无效。")
    host = parsed.hostname.lower().strip(".")
    if host in {"localhost"} or host.endswith(".local"):
        raise HTTPException(status_code=400, detail="不允许访问本地回环地址。")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise HTTPException(status_code=400, detail="不允许访问内网或保留 IP 地址。")
    except ValueError:
        pass
    if require_douyin_host:
        if not any(host == suffix or host.endswith(f".{suffix}") for suffix in _DOUYIN_MEDIA_HOST_SUFFIXES):
            raise HTTPException(status_code=400, detail="仅支持代理抖音官方媒体 CDN 音频流。")
    return candidate


def _guess_media_ext(raw_bytes: bytes, content_type: str, url: str) -> str:
    if len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WAVE":
        return "wav"
    if len(raw_bytes) >= 4 and raw_bytes[:4] == b"fLaC":
        return "flac"
    if len(raw_bytes) >= 4 and raw_bytes[:4] == b"OggS":
        return "ogg"
    if len(raw_bytes) >= 8 and raw_bytes[4:8] == b"ftyp":
        return "m4a"
    if len(raw_bytes) >= 3 and raw_bytes[:3] == b"ID3":
        return "mp3"
    if len(raw_bytes) >= 2 and raw_bytes[0] == 0xFF and (raw_bytes[1] & 0xE0) == 0xE0:
        return "mp3"
    ct = (content_type or "").lower()
    if "mpeg" in ct or "mp3" in ct:
        return "mp3"
    if "mp4" in ct or "m4a" in ct:
        return "m4a"
    if "aac" in ct:
        return "aac"
    if "wav" in ct:
        return "wav"
    if "ogg" in ct:
        return "ogg"
    if "flac" in ct:
        return "flac"
    url_ext = Path(urlparse(url).path).suffix.lower().lstrip(".")
    if url_ext in {"mp3", "m4a", "mp4", "aac", "wav", "flac", "ogg", "opus"}:
        return url_ext
    return "mp3"


BGM_BACKUP_MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB safety cap for ZIP backup uploads


async def _read_upload_limited(upload: UploadFile, max_bytes: int, *, too_large_detail: str) -> bytes:
    """Read an UploadFile in bounded chunks to avoid unbounded memory allocation."""
    buf = bytearray()
    while True:
        chunk = await upload.read(256 * 1024)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > max_bytes:
            raise HTTPException(status_code=413, detail=too_large_detail)
    return bytes(buf)


def _check_redirect_target(response: httpx.Response, *, require_douyin_host: bool = False) -> None:
    """Re-validate redirect targets on every hop to block SSRF redirects."""
    if response.is_redirect:
        location = response.headers.get("location")
        if location:
            next_url = str(response.url.join(location))
            _validate_public_media_url(next_url, require_douyin_host=require_douyin_host)


def _download_media_from_urls(urls: list[str], *, referer: str) -> tuple[bytes, str]:
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Referer": referer or "https://www.douyin.com/",
    }
    last_error = "音频下载失败。"
    with httpx.Client(
        timeout=120.0,
        follow_redirects=True,
        headers=headers,
        event_hooks={"response": [lambda resp: _check_redirect_target(resp, require_douyin_host=False)]},
    ) as client:
        for candidate in urls:
            try:
                safe_url = _validate_public_media_url(candidate)
            except HTTPException as exc:
                last_error = str(exc.detail)
                continue
            try:
                with client.stream("GET", safe_url) as resp:
                    if resp.status_code >= 400:
                        last_error = f"音频链接返回 HTTP {resp.status_code}（可能链接已过期，请重新同步）。"
                        continue
                    ct = (resp.headers.get("content-type") or "").lower()
                    if "text/html" in ct:
                        last_error = "目标链接返回网页而非音频流（可能链接已失效，请重新同步）。"
                        continue
                    content_length = resp.headers.get("content-length")
                    if content_length and content_length.isdigit() and int(content_length) > BGM_MAX_UPLOAD_BYTES:
                        raise HTTPException(status_code=413, detail="音频文件超过 80 MB 上限。")
                    buf = bytearray()
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        buf.extend(chunk)
                        if len(buf) > BGM_MAX_UPLOAD_BYTES:
                            raise HTTPException(status_code=413, detail="音频文件超过 80 MB 上限。")
                    if not buf:
                        last_error = "下载到的音频数据为空。"
                        continue
                    raw = bytes(buf)
                    return raw, _guess_media_ext(raw, ct, safe_url)
            except HTTPException:
                raise
            except httpx.HTTPError as exc:
                last_error = f"连接音频地址失败：{exc}"
                continue
    raise HTTPException(status_code=502, detail=last_error)


@router.get("/douyin/preview")
def preview_douyin_bgm(
    request: Request,
    url: str = Query(min_length=8, max_length=4000),
) -> StreamingResponse:
    """Proxy-stream a Douyin CDN audio URL with Range support for inline auditioning."""
    safe_url = _validate_public_media_url(url, require_douyin_host=True)
    upstream_headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Referer": "https://www.douyin.com/",
    }
    range_header = request.headers.get("range")
    if range_header:
        upstream_headers["Range"] = range_header

    client = httpx.Client(
        timeout=30.0,
        follow_redirects=True,
        event_hooks={"response": [lambda resp: _check_redirect_target(resp, require_douyin_host=True)]},
    )
    try:
        req = client.build_request("GET", safe_url, headers=upstream_headers)
        upstream = client.send(req, stream=True)
    except httpx.HTTPError as exc:
        client.close()
        raise HTTPException(status_code=502, detail=f"抖音音频试听连接失败：{exc}") from exc

    ct = (upstream.headers.get("content-type") or "").lower()
    if upstream.status_code >= 400 or "text/html" in ct:
        status_code = upstream.status_code
        upstream.close()
        client.close()
        raise HTTPException(status_code=502, detail=f"抖音音频链接可能已过期（HTTP {status_code}），请点击重新同步。")

    response_headers: dict[str, str] = {"Accept-Ranges": "bytes"}
    for key in ("content-length", "content-range"):
        val = upstream.headers.get(key)
        if val:
            response_headers[key.title()] = val

    media_type = ct.split(";")[0].strip() if ct.startswith(("audio/", "video/")) else "audio/mpeg"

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


@router.post("/import-url", response_model=BgmImportResult)
def import_bgm_from_url(payload: BgmImportUrlRequest) -> BgmImportResult:
    """Download a direct/Douyin media URL, transcode to MP3/WAV, and optionally save with deduplication."""
    settings = get_settings()
    source_key = payload.source_key.strip()[:160]

    # Deduplicate against already-saved clips in the persistent BGM library
    if payload.save_to_library and payload.dedupe_by_source and source_key:
        with _LOCK:
            existing = next(
                (
                    item
                    for item in _load_records(settings)
                    if item.get("source_name") == source_key and Path(str(item["file_path"])).is_file()
                ),
                None,
            )
        if existing is not None:
            saved = _to_public_record(existing)
            existing_ext = Path(saved.file_path).suffix.lower().lstrip(".")
            out_fmt: AudioTargetFormat = "wav" if existing_ext == "wav" else "mp3"
            return BgmImportResult(
                name=saved.name,
                title=payload.title.strip() or saved.name,
                artist=payload.artist.strip(),
                source_format=existing_ext or out_fmt,
                output_format=out_fmt,
                duration_seconds=saved.duration_seconds,
                file_size_bytes=saved.file_size_bytes,
                file_path=saved.file_path,
                audio_url=saved.audio_url,
                saved_clip=saved,
            )

    candidate_urls = [payload.url] + [u for u in payload.backup_urls if u and u != payload.url]
    raw_bytes, source_ext = _download_media_from_urls(candidate_urls, referer=payload.referer)

    title = payload.title.strip() or "抖音收藏配乐"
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
            source_name=source_key or payload.source_label or "douyin:bgm",
            source_type="douyin",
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
    cache_id = f"dy-{uuid.uuid4().hex[:12]}{ext}"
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
            source_type=payload.source,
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
    raw_bytes = await _read_upload_limited(
        file,
        NCM_MAX_UPLOAD_BYTES,
        too_large_detail="NCM 文件超过 150 MB 上限。",
    )
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的 NCM 文件为空。")

    try:
        decoded = await run_in_threadpool(decrypt_ncm_bytes, raw_bytes, fallback_name=file.filename or "")
    except NcmDecodeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    settings = get_settings()
    try:
        converted_bytes = await run_in_threadpool(
            transcode_audio_bytes,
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
        saved = await run_in_threadpool(
            _persist_library_clip,
            settings,
            audio_bytes=converted_bytes,
            ext=ext,
            name=display_name,
            source_name=file.filename or f"{decoded.title}.ncm",
            source_type="ncm",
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
# Library Management, Batch Operations & Portable ZIP Backup/Restore
# (Declared BEFORE /{clip_id} so static paths always match first.)
# ---------------------------------------------------------------------------

@router.get("/library/info", response_model=BgmLibraryInfoResponse)
def get_bgm_library_info() -> BgmLibraryInfoResponse:
    settings = get_settings()
    with _LOCK:
        records = _load_records(settings)
        live_records = [item for item in records if Path(str(item["file_path"])).is_file()]
        if len(live_records) != len(records):
            _save_records(settings, live_records)
    clips = [_to_public_record(item) for item in live_records]
    source_counts: dict[str, int] = {}
    tag_set: dict[str, str] = {}
    total_bytes = 0
    favorite_count = 0
    for clip in clips:
        total_bytes += max(0, clip.file_size_bytes)
        if clip.favorite:
            favorite_count += 1
        source_counts[clip.source_type] = source_counts.get(clip.source_type, 0) + 1
        for tag in clip.tags:
            tag_set.setdefault(tag.casefold(), tag)
    return BgmLibraryInfoResponse(
        clip_count=len(clips),
        favorite_count=favorite_count,
        total_bytes=total_bytes,
        bgm_dir=str(settings.bgm_dir),
        library_file=str(settings.bgm_library_file),
        all_tags=sorted(tag_set.values()),
        source_counts=source_counts,
    )


@router.post("/batch-delete", response_model=BgmBatchDeleteResponse)
def batch_delete_bgm_clips(payload: BgmBatchDeleteRequest) -> BgmBatchDeleteResponse:
    target_ids = {clip_id.strip() for clip_id in payload.clip_ids if clip_id and clip_id.strip()}
    if not target_ids:
        raise HTTPException(status_code=400, detail="请至少选择一条要删除的配乐。")
    settings = get_settings()
    removed_records: list[dict] = []
    with _LOCK:
        records = _load_records(settings)
        remaining: list[dict] = []
        for item in records:
            if item.get("id") in target_ids:
                removed_records.append(item)
            else:
                remaining.append(item)
        if removed_records:
            _save_records(settings, remaining)

    for item in removed_records:
        file_path = Path(str(item.get("file_path") or ""))
        if file_path.is_file() and _safe_within(file_path, settings.bgm_dir):
            try:
                file_path.unlink()
            except OSError:
                pass
    deleted_ids = [str(item["id"]) for item in removed_records]
    return BgmBatchDeleteResponse(deleted_ids=deleted_ids, deleted_count=len(deleted_ids))


@router.post("/backup/export", response_model=BgmBackupExportResponse)
def export_bgm_backup(payload: BgmBackupExportRequest) -> BgmBackupExportResponse:
    settings = get_settings()
    with _LOCK:
        records = _load_records(settings)
        live_records = [item for item in records if Path(str(item["file_path"])).is_file()]
        if payload.clip_ids:
            wanted = {cid.strip() for cid in payload.clip_ids if cid and cid.strip()}
            selected = [item for item in live_records if item.get("id") in wanted]
            if not selected:
                raise HTTPException(status_code=404, detail="未找到可备份的选中配乐。")
        else:
            selected = live_records

        zip_path, clip_count, total_bytes, computed_hashes = create_bgm_backup_package(
            records=selected,
            settings=settings,
            archive_name=payload.archive_name,
        )
        if computed_hashes:
            changed = False
            for item in live_records:
                cid = str(item.get("id") or "")
                if cid in computed_hashes and not item.get("sha256"):
                    item["sha256"] = computed_hashes[cid]
                    changed = True
            if changed:
                _save_records(settings, live_records)

    return BgmBackupExportResponse(
        file_name=zip_path.name,
        export_path=str(zip_path),
        download_url=f"/v1/bgm/backup/download/{quote(zip_path.name, safe='')}",
        clip_count=clip_count,
        total_bytes=total_bytes,
    )


@router.get("/backup/download/{file_name}")
def download_bgm_backup_file(file_name: str) -> FileResponse:
    if not file_name or "/" in file_name or "\\" in file_name or ".." in file_name:
        raise HTTPException(status_code=400, detail="无效的备份文件名。")
    settings = get_settings()
    export_dir = settings.bgm_dir / "_exports"
    target = export_dir / file_name
    if not _safe_within(target, export_dir) or not target.is_file():
        raise HTTPException(status_code=404, detail="配乐备份文件不存在或已过期。")
    return FileResponse(path=target, media_type="application/zip", filename=target.name)


@router.post("/backup/import", response_model=BgmBackupImportResponse)
def import_bgm_backup(payload: BgmBackupImportRequest) -> BgmBackupImportResponse:
    settings = get_settings()
    with _LOCK:
        records = _load_records(settings)
        outcome = import_bgm_backup_package(
            package_path=Path(payload.package_path),
            existing_records=records,
            settings=settings,
            duplicate_strategy=payload.duplicate_strategy,
            probe_duration_fn=_probe_duration,
        )
        next_records = outcome["records"]
        assert isinstance(next_records, list)
        _save_records(settings, next_records)
        imported_raw = outcome["imported"]
        assert isinstance(imported_raw, list)
        return BgmBackupImportResponse(
            imported=[_to_public_record(item) for item in imported_raw],
            imported_count=int(outcome["imported_count"]),
            skipped_count=int(outcome["skipped_count"]),
            updated_count=int(outcome["updated_count"]),
            warnings=list(outcome["warnings"]),
        )


@router.post("/backup/import-upload", response_model=BgmBackupImportResponse)
async def import_bgm_backup_upload(
    file: UploadFile = File(...),
    duplicate_strategy: Literal["skip", "overwrite", "keep_both"] = Form(default="skip"),
) -> BgmBackupImportResponse:
    settings = get_settings()
    cache_dir = settings.bgm_dir / "_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    tmp_zip = cache_dir / f"import-{uuid.uuid4().hex[:12]}.zip"
    try:
        total_written = 0
        with tmp_zip.open("wb") as handle:
            while True:
                chunk = await file.read(512 * 1024)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > BGM_BACKUP_MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="备份文件超过 2 GB 上限。")
                handle.write(chunk)
        if total_written <= 0:
            raise HTTPException(status_code=400, detail="上传的备份文件为空。")

        def _apply_import() -> BgmBackupImportResponse:
            with _LOCK:
                records = _load_records(settings)
                outcome = import_bgm_backup_package(
                    package_path=tmp_zip,
                    existing_records=records,
                    settings=settings,
                    duplicate_strategy=duplicate_strategy,
                    probe_duration_fn=_probe_duration,
                )
                next_records = outcome["records"]
                assert isinstance(next_records, list)
                _save_records(settings, next_records)
                imported_raw = outcome["imported"]
                assert isinstance(imported_raw, list)
                return BgmBackupImportResponse(
                    imported=[_to_public_record(item) for item in imported_raw],
                    imported_count=int(outcome["imported_count"]),
                    skipped_count=int(outcome["skipped_count"]),
                    updated_count=int(outcome["updated_count"]),
                    warnings=list(outcome["warnings"]),
                )

        return await run_in_threadpool(_apply_import)
    finally:
        tmp_zip.unlink(missing_ok=True)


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
    source_type: str = Form(default=""),
    favorite: bool = Form(default=False),
    tags: str = Form(default=""),
    note: str = Form(default=""),
    duration_seconds: float = Form(default=0.0),
    source_trim_start_seconds: float | None = Form(default=None),
    source_trim_end_seconds: float | None = Form(default=None),
) -> BgmClipRecord:
    clean_name = name.strip()[:120]
    if not clean_name:
        raise HTTPException(status_code=400, detail="配乐名称不能为空。")

    raw_bytes = await _read_upload_limited(
        file,
        BGM_MAX_UPLOAD_BYTES,
        too_large_detail="配乐片段超过 80 MB 上限。",
    )
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的配乐音频内容为空。")

    original_ext = Path(file.filename or "clip.wav").suffix.lower()
    ext = original_ext if original_ext in ALLOWED_BGM_EXTENSIONS else ".wav"
    if ext == ".wav" and not (len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WAVE"):
        raise HTTPException(status_code=400, detail="无效的 WAV 音频数据。")

    settings = get_settings()
    return await run_in_threadpool(
        _persist_library_clip,
        settings,
        audio_bytes=raw_bytes,
        ext=ext,
        name=clean_name,
        source_name=source_name,
        source_type=source_type,
        favorite=favorite,
        tags=normalize_bgm_tags(tags),
        note=note,
        fallback_duration=float(duration_seconds or 0.0),
        source_trim_start_seconds=source_trim_start_seconds,
        source_trim_end_seconds=source_trim_end_seconds,
    )


@router.patch("/{clip_id}", response_model=BgmClipRecord)
def update_bgm_clip(clip_id: str, payload: BgmClipUpdateRequest) -> BgmClipRecord:
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="未提供需要修改的字段。")
    if "name" in changes:
        clean_name = (changes["name"] or "").strip()
        if not clean_name:
            raise HTTPException(status_code=400, detail="配乐名称不能为空。")
        changes["name"] = clean_name[:120]
    if "tags" in changes:
        changes["tags"] = normalize_bgm_tags(changes["tags"])
    if "note" in changes:
        changes["note"] = (changes["note"] or "").strip()[:400]
    if "favorite" in changes:
        changes["favorite"] = bool(changes["favorite"])

    settings = get_settings()
    with _LOCK:
        records = _load_records(settings)
        target = next((item for item in records if item.get("id") == clip_id), None)
        if target is None:
            raise HTTPException(status_code=404, detail="配乐片段不存在。")
        target.update(changes)
        target["updated_at"] = _now_iso()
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


class BgmMixRequest(BaseModel):
    voice_audio_url: str | None = Field(default=None, max_length=1000)
    voice_file_path: str | None = Field(default=None, max_length=1000)
    bgm_clip_id: str = Field(min_length=1, max_length=120)
    output_format: Literal["wav", "mp3"] = "wav"
    title_hint: str = Field(default="配乐混音", max_length=120)
    bgm_volume_db: float = Field(default=-12.0, ge=-36.0, le=6.0)
    voice_gain_db: float = Field(default=0.0, ge=-12.0, le=12.0)
    ducking_enabled: bool = True
    ducking_db: float = Field(default=10.0, ge=0.0, le=24.0)
    fade_in_ms: int = Field(default=600, ge=0, le=10000)
    fade_out_ms: int = Field(default=1000, ge=0, le=10000)
    bgm_trim_start_seconds: float | None = Field(default=None, ge=0.0)
    bgm_trim_end_seconds: float | None = Field(default=None, ge=0.0)
    loop_bgm: bool = True


class BgmMixResponse(BaseModel):
    file_path: str
    audio_url: str
    duration_seconds: float
    sample_rate: int
    output_format: Literal["wav", "mp3"]
    ducking_applied: bool
    bgm_volume_db: float
    ducking_db: float
    engine: str


@router.post("/mix", response_model=BgmMixResponse)
async def mix_voice_and_bgm(payload: BgmMixRequest) -> BgmMixResponse:
    """Mix a generated voice track with a saved BGM clip (optional auto-ducking) and archive into outputs."""
    from tts_api.bgm_mixer import mix_voice_with_bgm, resolve_bgm_clip_record, resolve_voice_audio_source

    settings = get_settings()

    def _run_mix() -> dict[str, object]:
        voice_path = resolve_voice_audio_source(
            settings,
            voice_audio_url=payload.voice_audio_url,
            voice_file_path=payload.voice_file_path,
        )
        clip_record = resolve_bgm_clip_record(payload.bgm_clip_id, settings)
        bgm_path = Path(str(clip_record["file_path"]))
        trim_start = (
            payload.bgm_trim_start_seconds
            if payload.bgm_trim_start_seconds is not None
            else clip_record.get("source_trim_start_seconds")
        )
        trim_end = (
            payload.bgm_trim_end_seconds
            if payload.bgm_trim_end_seconds is not None
            else clip_record.get("source_trim_end_seconds")
        )
        return mix_voice_with_bgm(
            voice_path=voice_path,
            bgm_path=bgm_path,
            settings=settings,
            output_format=payload.output_format,
            title_hint=payload.title_hint.strip() or f"{clip_record.get('name', '配乐')}-混音",
            bgm_volume_db=payload.bgm_volume_db,
            voice_gain_db=payload.voice_gain_db,
            ducking_enabled=payload.ducking_enabled,
            ducking_db=payload.ducking_db,
            fade_in_ms=payload.fade_in_ms,
            fade_out_ms=payload.fade_out_ms,
            bgm_trim_start_seconds=trim_start,
            bgm_trim_end_seconds=trim_end,
            loop_bgm=payload.loop_bgm,
        )

    try:
        result = await run_in_threadpool(_run_mix)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"配乐混音失败：{exc}") from exc
    return BgmMixResponse(**result)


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
