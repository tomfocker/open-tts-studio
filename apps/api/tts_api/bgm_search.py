from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import html
import re
import threading
import time
from typing import Literal
from urllib.parse import parse_qs, urlparse

import httpx


BgmSource = Literal["bilibili", "netease"]
BgmSearchScope = Literal["all", "bilibili", "netease"]

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
BILIBILI_REFERER = "https://www.bilibili.com/"
NETEASE_REFERER = "https://music.163.com/"

BGM_DOWNLOAD_MAX_BYTES = 80 * 1024 * 1024
BGM_SEARCH_TIMEOUT_SECONDS = 12.0
BGM_DOWNLOAD_TIMEOUT_SECONDS = 120.0

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_BVID_RE = re.compile(r"\b(BV[0-9A-Za-z]{10})\b")
_BILI_SHORT_RE = re.compile(r"https?://(?:b23\.tv|bili2233\.cn)/[0-9A-Za-z]+", re.IGNORECASE)
_NETEASE_SONG_RE = re.compile(r"music\.163\.com/(?:#/)?song\?[^ \t\r\n]*\bid=(\d+)", re.IGNORECASE)

_BILI_COOKIE_LOCK = threading.Lock()
_BILI_CACHED_COOKIES: dict[str, str] = {}
_BILI_COOKIES_EXPIRES_AT = 0.0


class BgmSearchError(RuntimeError):
    """Raised when an online BGM search or download operation fails."""


@dataclass(frozen=True)
class BgmSearchTrack:
    id: str
    source: BgmSource
    title: str
    artist: str
    album: str
    duration_seconds: float
    cover_url: str
    downloadable: bool
    vip_only: bool
    source_url: str
    badge: str


@dataclass(frozen=True)
class BgmStreamDescriptor:
    url: str
    headers: dict[str, str]
    source_ext: str
    media_type: str


def _clean_html_text(value: object) -> str:
    text = _HTML_TAG_RE.sub("", str(value or ""))
    return html.unescape(text).strip()


def _normalize_cover_url(raw: object) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    if text.startswith("//"):
        return f"https:{text}"
    if text.startswith("http://"):
        return "https://" + text[len("http://") :]
    return text


def _parse_bilibili_duration(value: object) -> float:
    if isinstance(value, (int, float)):
        return max(0.0, float(value))
    text = str(value or "").strip()
    if not text:
        return 0.0
    parts = text.split(":")
    try:
        nums = [int(p) for p in parts]
    except ValueError:
        return 0.0
    if len(nums) == 2:
        return float(nums[0] * 60 + nums[1])
    if len(nums) == 3:
        return float(nums[0] * 3600 + nums[1] * 60 + nums[2])
    return 0.0


def _ensure_bilibili_cookies(client: httpx.Client) -> dict[str, str]:
    global _BILI_CACHED_COOKIES, _BILI_COOKIES_EXPIRES_AT
    now = time.monotonic()
    with _BILI_COOKIE_LOCK:
        if _BILI_CACHED_COOKIES and now < _BILI_COOKIES_EXPIRES_AT:
            return dict(_BILI_CACHED_COOKIES)

    try:
        resp = client.get(
            BILIBILI_REFERER,
            headers={"User-Agent": BROWSER_USER_AGENT},
            follow_redirects=True,
        )
        cookies = dict(resp.cookies)
        if cookies:
            with _BILI_COOKIE_LOCK:
                _BILI_CACHED_COOKIES = cookies
                _BILI_COOKIES_EXPIRES_AT = time.monotonic() + 1800.0
            return cookies
    except httpx.HTTPError:
        pass
    return {}


# ---------------------------------------------------------------------------
# NetEase Cloud Music public search & free-track stream resolver
# ---------------------------------------------------------------------------

def _classify_netease_fee(
    fee: int,
    *,
    netease_logged_in: bool = False,
    netease_is_vip: bool = False,
) -> tuple[bool, bool, str]:
    """Return (downloadable, vip_only, badge) based on track fee & current user entitlement."""
    if fee in {0, 8}:
        return True, False, "网易云·可下载"
    if fee == 1:
        if netease_is_vip:
            return True, False, "网易云·VIP 授权"
        if netease_logged_in:
            return False, True, "网易云·需黑胶 VIP"
        return False, True, "网易云·VIP 需登录"
    if fee == 4:
        if netease_logged_in:
            return True, False, "网易云·已购可下"
        return False, True, "网易云·付费专辑"
    return True, False, "网易云·可下载"


def search_netease(
    query: str,
    limit: int = 12,
    offset: int = 0,
    *,
    netease_logged_in: bool = False,
    netease_is_vip: bool = False,
) -> list[BgmSearchTrack]:
    clean_query = query.strip()
    if not clean_query:
        return []
    safe_limit = max(1, min(30, int(limit)))
    headers = {
        "User-Agent": BROWSER_USER_AGENT,
        "Referer": NETEASE_REFERER,
    }
    with httpx.Client(timeout=BGM_SEARCH_TIMEOUT_SECONDS, follow_redirects=True, headers=headers) as client:
        resp = client.post(
            "https://music.163.com/api/search/get/web",
            data={"s": clean_query, "type": 1, "limit": safe_limit, "offset": max(0, int(offset))},
        )
        resp.raise_for_status()
        payload = resp.json()

    songs = (payload.get("result") or {}).get("songs") or []
    results: list[BgmSearchTrack] = []
    for song in songs:
        if not isinstance(song, dict) or not song.get("id"):
            continue
        song_id = str(song["id"])
        fee = int(song.get("fee") or 0)
        downloadable, vip_only, badge = _classify_netease_fee(
            fee,
            netease_logged_in=netease_logged_in,
            netease_is_vip=netease_is_vip,
        )
        artists = " / ".join(
            str(a.get("name") or "").strip()
            for a in (song.get("artists") or [])
            if isinstance(a, dict) and str(a.get("name") or "").strip()
        )
        album_obj = song.get("album") if isinstance(song.get("album"), dict) else {}
        album = str(album_obj.get("name") or "").strip()
        cover = _normalize_cover_url(album_obj.get("picUrl") or album_obj.get("blurPicUrl"))
        duration_sec = round(max(0, int(song.get("duration") or 0)) / 1000.0, 2)
        results.append(
            BgmSearchTrack(
                id=song_id,
                source="netease",
                title=str(song.get("name") or "未命名曲目").strip(),
                artist=artists or "未知歌手",
                album=album,
                duration_seconds=duration_sec,
                cover_url=cover,
                downloadable=downloadable,
                vip_only=vip_only,
                source_url=f"https://music.163.com/#/song?id={song_id}",
                badge=badge,
            )
        )
    return results


def lookup_netease_song(
    song_id: str,
    *,
    netease_logged_in: bool = False,
    netease_is_vip: bool = False,
) -> list[BgmSearchTrack]:
    clean_id = re.sub(r"\D+", "", song_id)
    if not clean_id:
        return []
    headers = {"User-Agent": BROWSER_USER_AGENT, "Referer": NETEASE_REFERER}
    with httpx.Client(timeout=BGM_SEARCH_TIMEOUT_SECONDS, follow_redirects=True, headers=headers) as client:
        resp = client.get(
            "https://music.163.com/api/song/detail/",
            params={"id": clean_id, "ids": f"[{clean_id}]"},
        )
        resp.raise_for_status()
        payload = resp.json()

    songs = payload.get("songs") or []
    if not songs or not isinstance(songs[0], dict):
        return []
    song = songs[0]
    fee = int(song.get("fee") or 0)
    downloadable, vip_only, badge = _classify_netease_fee(
        fee,
        netease_logged_in=netease_logged_in,
        netease_is_vip=netease_is_vip,
    )
    artists = " / ".join(
        str(a.get("name") or "").strip()
        for a in (song.get("artists") or [])
        if isinstance(a, dict) and str(a.get("name") or "").strip()
    )
    album_obj = song.get("album") if isinstance(song.get("album"), dict) else {}
    return [
        BgmSearchTrack(
            id=clean_id,
            source="netease",
            title=str(song.get("name") or f"网易云曲目 {clean_id}").strip(),
            artist=artists or "未知歌手",
            album=str(album_obj.get("name") or "").strip(),
            duration_seconds=round(max(0, int(song.get("duration") or 0)) / 1000.0, 2),
            cover_url=_normalize_cover_url(album_obj.get("picUrl")),
            downloadable=downloadable,
            vip_only=vip_only,
            source_url=f"https://music.163.com/#/song?id={clean_id}",
            badge=badge,
        )
    ]


def _mime_for_audio_ext(ext: str) -> str:
    lowered = ext.lower().lstrip(".")
    if lowered == "flac":
        return "audio/flac"
    if lowered in {"m4a", "mp4", "aac"}:
        return "audio/mp4"
    if lowered == "wav":
        return "audio/wav"
    return "audio/mpeg"


def resolve_netease_stream(
    song_id: str,
    *,
    netease_cookies: dict[str, str] | None = None,
    prefer_lossless: bool = False,
) -> BgmStreamDescriptor:
    clean_id = re.sub(r"\D+", "", song_id)
    if not clean_id:
        raise BgmSearchError("网易云歌曲 ID 无效。")

    headers = {"User-Agent": BROWSER_USER_AGENT, "Referer": NETEASE_REFERER}
    has_auth = bool(netease_cookies and netease_cookies.get("MUSIC_U"))

    if has_auth:
        req_cookies = {**(netease_cookies or {}), "os": "pc", "appver": "8.9.75"}
        cookie_header = "; ".join(f"{k}={v}" for k, v in req_cookies.items())
        auth_headers = {**headers, "Cookie": cookie_header}
        tiers = (
            [("lossless", "flac"), ("exhigh", "mp3"), ("standard", "mp3")]
            if prefer_lossless
            else [("exhigh", "mp3"), ("standard", "mp3")]
        )
        saw_trial = False
        with httpx.Client(timeout=BGM_SEARCH_TIMEOUT_SECONDS, follow_redirects=True, headers=auth_headers) as client:
            for level, encode_type in tiers:
                resp = client.post(
                    "https://music.163.com/api/song/enhance/player/url/v1",
                    data={"ids": f"[{clean_id}]", "level": level, "encodeType": encode_type},
                    headers=auth_headers,
                )
                resp.raise_for_status()
                payload = resp.json()
                entries = payload.get("data") or []
                entry = entries[0] if entries and isinstance(entries[0], dict) else {}
                stream_url = str(entry.get("url") or "").strip()
                trial_info = entry.get("freeTrialInfo")
                if stream_url and not trial_info:
                    ext = str(entry.get("type") or encode_type or "mp3").lower().lstrip(".")
                    return BgmStreamDescriptor(
                        url=stream_url,
                        headers=headers,
                        source_ext=ext,
                        media_type=_mime_for_audio_ext(ext),
                    )
                if trial_info:
                    saw_trial = True

        if saw_trial:
            raise BgmSearchError(
                "当前登录的网易云账号仅支持该曲目 30 秒试听（可能非黑胶 VIP 或该曲目需单独购买数字专辑），"
                "无法下载完整版；可改用「B站配乐」搜索同名纯音乐。"
            )
        raise BgmSearchError(
            "当前登录的网易云账号无该曲目完整版播放权限（可能未开通黑胶 VIP、版权下架或登录已过期，请刷新账号状态后重试）。"
        )

    # Anonymous path: public free tracks only
    url = f"https://music.163.com/song/media/outer/url?id={clean_id}.mp3"
    with httpx.Client(timeout=BGM_SEARCH_TIMEOUT_SECONDS, follow_redirects=True, headers=headers) as client:
        head = client.head(url)
        final_url = str(head.url)
        ct = (head.headers.get("content-type") or "").lower()
        if head.status_code >= 400 or "/404" in final_url or "text/html" in ct:
            raise BgmSearchError(
                "该网易云曲目为 VIP 或付费曲目，请先点击上方「网易云扫码登录」登录你的本人 VIP 账号；"
                "或将已下载的 .ncm 文件拖入自动转 WAV/MP3，亦可改用「B站配乐」搜索同名纯音乐。"
            )
        return BgmStreamDescriptor(
            url=final_url,
            headers=headers,
            source_ext="mp3",
            media_type="audio/mpeg",
        )


# ---------------------------------------------------------------------------
# Bilibili BGM search & DASH audio stream resolver
# ---------------------------------------------------------------------------

def _merge_cookie_headers(headers: dict[str, str], cookies: dict[str, str]) -> dict[str, str]:
    if not cookies:
        return headers
    cookie_str = "; ".join(f"{k}={v}" for k, v in cookies.items() if k and v)
    return {**headers, "Cookie": cookie_str} if cookie_str else headers


def search_bilibili(query: str, limit: int = 12, page: int = 1, short_only: bool = True) -> list[BgmSearchTrack]:
    clean_query = query.strip()
    if not clean_query:
        return []
    safe_limit = max(1, min(30, int(limit)))
    headers = {
        "User-Agent": BROWSER_USER_AGENT,
        "Referer": "https://search.bilibili.com/",
    }
    params: dict[str, object] = {
        "search_type": "video",
        "keyword": clean_query,
        "page": max(1, int(page)),
        "page_size": safe_limit,
    }
    if short_only:
        params["duration"] = 1  # < 10 minutes, ideal for single BGM tracks

    with httpx.Client(timeout=BGM_SEARCH_TIMEOUT_SECONDS, follow_redirects=True, headers=headers) as client:
        cookies = _ensure_bilibili_cookies(client)
        resp = client.get(
            "https://api.bilibili.com/x/web-interface/search/type",
            params=params,
            headers=_merge_cookie_headers(headers, cookies),
        )
        resp.raise_for_status()
        payload = resp.json()

    if payload.get("code") != 0:
        raise BgmSearchError(f"B站搜索接口返回异常（code={payload.get('code')}）：{payload.get('message') or '请稍后重试'}")

    items = (payload.get("data") or {}).get("result") or []
    results: list[BgmSearchTrack] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        bvid = str(item.get("bvid") or "").strip()
        if not bvid:
            continue
        duration_sec = _parse_bilibili_duration(item.get("duration"))
        title = _clean_html_text(item.get("title")) or bvid
        artist = _clean_html_text(item.get("author")) or "B站 UP 主"
        cover = _normalize_cover_url(item.get("pic"))
        results.append(
            BgmSearchTrack(
                id=bvid,
                source="bilibili",
                title=title,
                artist=artist,
                album="",
                duration_seconds=duration_sec,
                cover_url=cover,
                downloadable=True,
                vip_only=False,
                source_url=f"https://www.bilibili.com/video/{bvid}",
                badge="B站配乐",
            )
        )
    return results


def lookup_bilibili_video(bvid: str) -> list[BgmSearchTrack]:
    clean_bvid = bvid.strip()
    if not clean_bvid:
        return []
    headers = {"User-Agent": BROWSER_USER_AGENT, "Referer": BILIBILI_REFERER}
    with httpx.Client(timeout=BGM_SEARCH_TIMEOUT_SECONDS, follow_redirects=True, headers=headers) as client:
        cookies = _ensure_bilibili_cookies(client)
        resp = client.get(
            "https://api.bilibili.com/x/web-interface/view",
            params={"bvid": clean_bvid},
            headers=_merge_cookie_headers(headers, cookies),
        )
        resp.raise_for_status()
        payload = resp.json()
    if payload.get("code") != 0:
        return []
    data = payload.get("data") or {}
    owner = data.get("owner") if isinstance(data.get("owner"), dict) else {}
    return [
        BgmSearchTrack(
            id=str(data.get("bvid") or clean_bvid),
            source="bilibili",
            title=_clean_html_text(data.get("title")) or clean_bvid,
            artist=_clean_html_text(owner.get("name")) or "B站 UP 主",
            album="",
            duration_seconds=max(0.0, float(data.get("duration") or 0.0)),
            cover_url=_normalize_cover_url(data.get("pic")),
            downloadable=True,
            vip_only=False,
            source_url=f"https://www.bilibili.com/video/{data.get('bvid') or clean_bvid}",
            badge="B站配乐",
        )
    ]


def resolve_bilibili_stream(bvid: str) -> BgmStreamDescriptor:
    clean_bvid = bvid.strip()
    if not clean_bvid:
        raise BgmSearchError("B站 BV 号无效。")
    headers = {"User-Agent": BROWSER_USER_AGENT, "Referer": BILIBILI_REFERER}
    with httpx.Client(timeout=BGM_SEARCH_TIMEOUT_SECONDS, follow_redirects=True, headers=headers) as client:
        cookies = _ensure_bilibili_cookies(client)
        req_headers = _merge_cookie_headers(headers, cookies)
        view_resp = client.get(
            "https://api.bilibili.com/x/web-interface/view",
            params={"bvid": clean_bvid},
            headers=req_headers,
        )
        view_resp.raise_for_status()
        view_json = view_resp.json()
        if view_json.get("code") != 0:
            raise BgmSearchError(f"无法获取 B站视频信息：{view_json.get('message') or clean_bvid}")
        view_data = view_json.get("data") or {}
        cid = view_data.get("cid")
        if not cid:
            pages = view_data.get("pages") or []
            if pages and isinstance(pages[0], dict):
                cid = pages[0].get("cid")
        if not cid:
            raise BgmSearchError("未找到该 B站视频的分 P 音频流信息。")

        play_resp = client.get(
            "https://api.bilibili.com/x/player/playurl",
            params={"bvid": clean_bvid, "cid": cid, "fnval": 4048, "qn": 64},
            headers=req_headers,
        )
        play_resp.raise_for_status()
        play_json = play_resp.json()
        if play_json.get("code") != 0:
            raise BgmSearchError(f"无法获取 B站音频流：{play_json.get('message') or '请稍后重试'}")
        play_data = play_json.get("data") or {}
        dash_audio = (play_data.get("dash") or {}).get("audio") or []
        if dash_audio:
            ranked = sorted(
                [a for a in dash_audio if isinstance(a, dict)],
                key=lambda item: int(item.get("bandwidth") or 0),
                reverse=True,
            )
            for candidate in ranked:
                stream_url = str(candidate.get("baseUrl") or candidate.get("base_url") or "").strip()
                if stream_url:
                    return BgmStreamDescriptor(
                        url=stream_url,
                        headers=headers,
                        source_ext="m4a",
                        media_type="audio/mp4",
                    )

        durl = play_data.get("durl") or []
        if durl and isinstance(durl[0], dict) and durl[0].get("url"):
            return BgmStreamDescriptor(
                url=str(durl[0]["url"]),
                headers=headers,
                source_ext="mp4",
                media_type="video/mp4",
            )

    raise BgmSearchError("该 B站视频未提供可提取的公开音频流。")


# ---------------------------------------------------------------------------
# Unified Search & Download Facade
# ---------------------------------------------------------------------------

def _resolve_short_bilibili_url(short_url: str) -> str | None:
    try:
        with httpx.Client(timeout=8.0, follow_redirects=True, headers={"User-Agent": BROWSER_USER_AGENT}) as client:
            resp = client.get(short_url)
            match = _BVID_RE.search(str(resp.url))
            return match.group(1) if match else None
    except httpx.HTTPError:
        return None


def search_online_bgm(
    query: str,
    *,
    source: BgmSearchScope = "all",
    limit: int = 12,
    short_only: bool = True,
    netease_logged_in: bool = False,
    netease_is_vip: bool = False,
) -> tuple[list[BgmSearchTrack], list[str]]:
    clean_query = query.strip()
    if not clean_query:
        return [], []

    # Smart link / BV / NetEase song URL resolution
    short_match = _BILI_SHORT_RE.search(clean_query)
    if short_match:
        resolved_bvid = _resolve_short_bilibili_url(short_match.group(0))
        if resolved_bvid:
            return lookup_bilibili_video(resolved_bvid), []

    bvid_match = _BVID_RE.search(clean_query)
    if bvid_match and (
        "bilibili.com" in clean_query.lower() or clean_query.strip().upper().startswith("BV")
    ):
        return lookup_bilibili_video(bvid_match.group(1)), []

    ne_match = _NETEASE_SONG_RE.search(clean_query)
    if ne_match:
        return (
            lookup_netease_song(
                ne_match.group(1),
                netease_logged_in=netease_logged_in,
                netease_is_vip=netease_is_vip,
            ),
            [],
        )

    # Parse music.163.com URL with query params cleanly as fallback
    if "music.163.com" in clean_query.lower():
        parsed = urlparse(clean_query.replace("/#/", "/"))
        song_ids = parse_qs(parsed.query).get("id")
        if song_ids:
            return (
                lookup_netease_song(
                    song_ids[0],
                    netease_logged_in=netease_logged_in,
                    netease_is_vip=netease_is_vip,
                ),
                [],
            )

    warnings: list[str] = []
    if source == "bilibili":
        try:
            return search_bilibili(clean_query, limit=limit, short_only=short_only), []
        except Exception as exc:
            raise BgmSearchError(f"B站配乐搜索失败：{exc}") from exc

    if source == "netease":
        try:
            return (
                search_netease(
                    clean_query,
                    limit=limit,
                    netease_logged_in=netease_logged_in,
                    netease_is_vip=netease_is_vip,
                ),
                [],
            )
        except Exception as exc:
            raise BgmSearchError(f"网易云搜索失败：{exc}") from exc

    # Parallel search across both providers when source == "all"
    per_source = max(6, min(15, (limit + 1) // 2 + 2))
    results_bili: list[BgmSearchTrack] = []
    results_ne: list[BgmSearchTrack] = []

    def _run_bili() -> list[BgmSearchTrack]:
        return search_bilibili(clean_query, limit=per_source, short_only=short_only)

    def _run_ne() -> list[BgmSearchTrack]:
        return search_netease(
            clean_query,
            limit=per_source,
            netease_logged_in=netease_logged_in,
            netease_is_vip=netease_is_vip,
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        fut_bili = pool.submit(_run_bili)
        fut_ne = pool.submit(_run_ne)
        try:
            results_bili = fut_bili.result()
        except Exception as exc:
            warnings.append(f"B站配乐暂时不可用：{exc}")
        try:
            results_ne = fut_ne.result()
        except Exception as exc:
            warnings.append(f"网易云音乐暂时不可用：{exc}")

    # Interleave downloadable results first so users immediately see playable items
    ne_playable = [item for item in results_ne if item.downloadable]
    ne_vip = [item for item in results_ne if not item.downloadable]

    merged: list[BgmSearchTrack] = []
    max_len = max(len(results_bili), len(ne_playable))
    for idx in range(max_len):
        if idx < len(results_bili):
            merged.append(results_bili[idx])
        if idx < len(ne_playable):
            merged.append(ne_playable[idx])
    merged.extend(ne_vip)
    return merged[: max(limit, 16)], warnings


def resolve_online_stream(
    source: BgmSource,
    track_id: str,
    *,
    netease_cookies: dict[str, str] | None = None,
    prefer_lossless: bool = False,
) -> BgmStreamDescriptor:
    if source == "bilibili":
        return resolve_bilibili_stream(track_id)
    if source == "netease":
        return resolve_netease_stream(
            track_id,
            netease_cookies=netease_cookies,
            prefer_lossless=prefer_lossless,
        )
    raise BgmSearchError(f"不支持的配乐来源：{source}")


def download_online_audio_bytes(
    source: BgmSource,
    track_id: str,
    *,
    netease_cookies: dict[str, str] | None = None,
    prefer_lossless: bool = False,
) -> tuple[bytes, str]:
    """Download raw audio stream bytes and return (bytes, source_ext)."""
    desc = resolve_online_stream(
        source,
        track_id,
        netease_cookies=netease_cookies,
        prefer_lossless=prefer_lossless,
    )
    with httpx.Client(timeout=BGM_DOWNLOAD_TIMEOUT_SECONDS, follow_redirects=True, headers=desc.headers) as client:
        with client.stream("GET", desc.url) as resp:
            if resp.status_code >= 400:
                raise BgmSearchError(f"下载音频失败（HTTP {resp.status_code}）。")
            ct = (resp.headers.get("content-type") or "").lower()
            if "text/html" in ct:
                raise BgmSearchError("目标链接返回网页而非音频流（可能受版权或登录限制）。")
            content_length = resp.headers.get("content-length")
            if content_length and content_length.isdigit() and int(content_length) > BGM_DOWNLOAD_MAX_BYTES:
                raise BgmSearchError("该音频体积超过 80 MB 上限，请选择 10 分钟以内的单曲配乐。")

            chunks = bytearray()
            for chunk in resp.iter_bytes(chunk_size=65536):
                chunks.extend(chunk)
                if len(chunks) > BGM_DOWNLOAD_MAX_BYTES:
                    raise BgmSearchError("该音频体积超过 80 MB 上限，已中止下载。")

    if not chunks:
        raise BgmSearchError("下载到的音频内容为空。")
    return bytes(chunks), desc.source_ext
