from __future__ import annotations

import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import io
import json
from pathlib import Path
import threading
import time
from typing import Literal
from uuid import uuid4

import httpx
import qrcode

from tts_api.config import Settings
from tts_api.doubao_cookies import CookieSecretCodec, default_secret_codec


NETEASE_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
NETEASE_REFERER = "https://music.163.com/"
NETEASE_QR_UNIKEY_URL = "https://interface.music.163.com/api/login/qrcode/unikey"
NETEASE_QR_POLL_URL = "https://interface.music.163.com/api/login/qrcode/client/login"
NETEASE_QR_TYPE = 3
NETEASE_CLIENT_COOKIES = {"os": "pc", "appver": "3.0.18.203152"}
NETEASE_ACCOUNT_GET_URL = "https://music.163.com/api/nuser/account/get"
NETEASE_QR_CONTENT_PREFIX = "https://music.163.com/login?codekey="
NETEASE_QR_TTL_SECONDS = 300.0

QrLoginState = Literal["pending", "scanned", "confirmed", "expired", "error"]


class NeteaseAuthError(RuntimeError):
    """Raised when NetEase QR login or session validation fails."""


@dataclass(frozen=True)
class NeteaseAccountInfo:
    logged_in: bool
    user_id: int | None = None
    nickname: str = ""
    avatar_url: str = ""
    vip_type: int = 0
    is_vip: bool = False
    updated_at: str = ""


@dataclass(frozen=True)
class NeteaseQrStartResult:
    session_id: str
    qr_url: str
    qr_image_data_url: str
    expires_in: int


@dataclass(frozen=True)
class NeteaseQrPollResult:
    status: QrLoginState
    message: str
    nickname: str = ""
    avatar_url: str = ""
    account: NeteaseAccountInfo | None = None


@dataclass
class _PendingQrSession:
    session_id: str
    unikey: str
    created_at: float
    expires_at: float


_SESSION_LOCK = threading.RLock()
_FILE_LOCK = threading.RLock()
_PENDING_QR_SESSIONS: dict[str, _PendingQrSession] = {}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_https(url: object) -> str:
    text = str(url or "").strip()
    if text.startswith("//"):
        return f"https:{text}"
    if text.startswith("http://"):
        return "https://" + text[len("http://") :]
    return text


def _render_qr_data_url(content: str) -> str:
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=2,
    )
    qr.add_data(content)
    qr.make(fit=True)
    image = qr.make_image(fill_color="#111827", back_color="#ffffff")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def _extract_set_cookies(response: httpx.Response) -> dict[str, str]:
    """Safely extract Set-Cookie key/value pairs without triggering httpx.CookieConflict.

    NetEase returns duplicate cookie names across paths/domains (e.g. two
    ``MUSIC_A_T`` headers on QR code=803), which makes ``response.cookies.items()``
    raise ``httpx.CookieConflict``. Reading raw headers + ``jar`` avoids this completely.
    """
    extracted: dict[str, str] = {}
    for raw in response.headers.get_list("set-cookie"):
        first = raw.split(";", 1)[0].strip()
        if "=" not in first:
            continue
        key, value = first.split("=", 1)
        key = key.strip()
        value = value.strip()
        if not key:
            continue
        lower_raw = raw.lower()
        if "max-age=0" in lower_raw or not value:
            continue
        extracted[key] = value
    try:
        jar = getattr(response.cookies, "jar", None)
        if jar is not None:
            for cookie in jar:
                name = getattr(cookie, "name", "")
                val = getattr(cookie, "value", "")
                if name and val and name not in extracted:
                    extracted[str(name)] = str(val)
    except Exception:
        pass
    return extracted


def _parse_cookie_string(raw: str) -> dict[str, str]:
    cookies: dict[str, str] = {}
    for segment in raw.split(";"):
        part = segment.strip()
        if "=" not in part:
            continue
        k, v = part.split("=", 1)
        k = k.strip()
        v = v.strip()
        if k and v:
            cookies[k] = v
    return cookies


def _purge_expired_qr_sessions() -> None:
    now = time.monotonic()
    stale = [sid for sid, sess in _PENDING_QR_SESSIONS.items() if now > sess.expires_at]
    for sid in stale:
        _PENDING_QR_SESSIONS.pop(sid, None)


def fetch_netease_account_profile(
    cookies: dict[str, str],
    *,
    client: httpx.Client | None = None,
) -> NeteaseAccountInfo:
    if not cookies.get("MUSIC_U"):
        return NeteaseAccountInfo(logged_in=False)

    req_cookies = {**NETEASE_CLIENT_COOKIES, **cookies}
    headers = {"User-Agent": NETEASE_USER_AGENT, "Referer": NETEASE_REFERER}
    owned_client = client is None
    http_client = client or httpx.Client(timeout=10.0, follow_redirects=True, headers=headers, cookies=req_cookies)
    try:
        if owned_client:
            resp = http_client.post(NETEASE_ACCOUNT_GET_URL, headers=headers)
        else:
            cookie_hdr = "; ".join(f"{k}={v}" for k, v in req_cookies.items())
            resp = http_client.post(NETEASE_ACCOUNT_GET_URL, headers={**headers, "Cookie": cookie_hdr})
        resp.raise_for_status()
        payload = resp.json()
    except Exception as exc:
        raise NeteaseAuthError(f"查询网易云账号信息失败：{exc}") from exc
    finally:
        if owned_client:
            http_client.close()

    account_obj = payload.get("account") if isinstance(payload, dict) else None
    profile_obj = payload.get("profile") if isinstance(payload, dict) else None
    if not isinstance(profile_obj, dict) and not isinstance(account_obj, dict):
        return NeteaseAccountInfo(logged_in=False)

    user_id_raw = (profile_obj or {}).get("userId") or (account_obj or {}).get("id")
    if not user_id_raw:
        return NeteaseAccountInfo(logged_in=False)

    try:
        user_id = int(user_id_raw)
    except (TypeError, ValueError):
        user_id = None

    vip_type = 0
    for candidate in ((profile_obj or {}).get("vipType"), (account_obj or {}).get("vipType")):
        try:
            val = int(candidate or 0)
            if val > vip_type:
                vip_type = val
        except (TypeError, ValueError):
            pass

    nickname = str((profile_obj or {}).get("nickname") or (account_obj or {}).get("userName") or "网易云用户").strip()
    avatar_url = _normalize_https((profile_obj or {}).get("avatarUrl"))
    return NeteaseAccountInfo(
        logged_in=True,
        user_id=user_id,
        nickname=nickname,
        avatar_url=avatar_url,
        vip_type=vip_type,
        is_vip=vip_type > 0,
        updated_at=_now_iso(),
    )


def _save_session_record(
    session_file: Path,
    cookies: dict[str, str],
    account: NeteaseAccountInfo,
    *,
    codec: CookieSecretCodec | None = None,
) -> None:
    secret_codec = codec or default_secret_codec()
    protected_cookies = secret_codec.protect(json.dumps(cookies, ensure_ascii=False))
    payload = {
        "version": 1,
        "cookies_enc": protected_cookies,
        "account": {
            "user_id": account.user_id,
            "nickname": account.nickname,
            "avatar_url": account.avatar_url,
            "vip_type": account.vip_type,
            "is_vip": account.is_vip,
            "updated_at": account.updated_at or _now_iso(),
        },
    }
    with _FILE_LOCK:
        session_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = session_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(session_file)


def _load_session_raw(
    session_file: Path,
    *,
    codec: CookieSecretCodec | None = None,
) -> tuple[dict[str, str], NeteaseAccountInfo] | None:
    with _FILE_LOCK:
        if not session_file.is_file():
            return None
        try:
            raw = json.loads(session_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    if not isinstance(raw, dict) or not raw.get("cookies_enc"):
        return None
    secret_codec = codec or default_secret_codec()
    try:
        decoded_str = secret_codec.unprotect(str(raw["cookies_enc"]))
        cookies = json.loads(decoded_str)
    except Exception:
        return None
    if not isinstance(cookies, dict) or not cookies.get("MUSIC_U"):
        return None

    acc = raw.get("account") if isinstance(raw.get("account"), dict) else {}
    vip_type = int(acc.get("vip_type") or 0)
    account = NeteaseAccountInfo(
        logged_in=True,
        user_id=int(acc["user_id"]) if acc.get("user_id") is not None else None,
        nickname=str(acc.get("nickname") or "网易云用户"),
        avatar_url=str(acc.get("avatar_url") or ""),
        vip_type=vip_type,
        is_vip=bool(acc.get("is_vip") or vip_type > 0),
        updated_at=str(acc.get("updated_at") or ""),
    )
    return {str(k): str(v) for k, v in cookies.items() if k and v}, account


def load_netease_auth_cookies(
    settings: Settings,
    *,
    codec: CookieSecretCodec | None = None,
) -> tuple[dict[str, str], NeteaseAccountInfo] | None:
    return _load_session_raw(settings.netease_session_file, codec=codec)


def get_netease_account_status(
    settings: Settings,
    *,
    refresh_remote: bool = False,
    codec: CookieSecretCodec | None = None,
) -> NeteaseAccountInfo:
    loaded = _load_session_raw(settings.netease_session_file, codec=codec)
    if not loaded:
        return NeteaseAccountInfo(logged_in=False)
    cookies, cached = loaded
    if not refresh_remote:
        return cached
    try:
        fresh = fetch_netease_account_profile(cookies)
    except NeteaseAuthError:
        return cached
    if not fresh.logged_in:
        logout_netease(settings)
        return NeteaseAccountInfo(logged_in=False)
    _save_session_record(settings.netease_session_file, cookies, fresh, codec=codec)
    return fresh


def logout_netease(settings: Settings) -> None:
    with _FILE_LOCK:
        if settings.netease_session_file.is_file():
            try:
                settings.netease_session_file.unlink()
            except OSError:
                pass


def save_netease_cookie_session(
    raw_cookie: str,
    settings: Settings,
    *,
    client: httpx.Client | None = None,
    codec: CookieSecretCodec | None = None,
) -> NeteaseAccountInfo:
    cookies = _parse_cookie_string(raw_cookie)
    if not cookies.get("MUSIC_U"):
        raise NeteaseAuthError("未检测到有效的网易云登录凭据（缺少 MUSIC_U Cookie）。")
    account = fetch_netease_account_profile(cookies, client=client)
    if not account.logged_in:
        raise NeteaseAuthError("网易云登录凭据无效或已过期，请重新登录。")
    _save_session_record(settings.netease_session_file, cookies, account, codec=codec)
    return account


def start_netease_qr_login(*, client: httpx.Client | None = None) -> NeteaseQrStartResult:
    headers = {"User-Agent": NETEASE_USER_AGENT, "Referer": NETEASE_REFERER}
    owned_client = client is None
    http_client = client or httpx.Client(
        timeout=12.0,
        follow_redirects=True,
        headers=headers,
        cookies=NETEASE_CLIENT_COOKIES,
    )
    try:
        resp = http_client.post(NETEASE_QR_UNIKEY_URL, data={"type": NETEASE_QR_TYPE}, headers=headers)
        resp.raise_for_status()
        payload = resp.json()
    except Exception as exc:
        raise NeteaseAuthError(f"获取网易云登录二维码失败：{exc}") from exc
    finally:
        if owned_client:
            http_client.close()

    unikey = str((payload or {}).get("unikey") or "").strip()
    if not unikey or int((payload or {}).get("code") or 0) != 200:
        raise NeteaseAuthError(f"网易云二维码接口返回异常：{payload}")

    qr_url = f"{NETEASE_QR_CONTENT_PREFIX}{unikey}"
    qr_image_data_url = _render_qr_data_url(qr_url)
    session_id = uuid4().hex
    now = time.monotonic()
    with _SESSION_LOCK:
        _purge_expired_qr_sessions()
        _PENDING_QR_SESSIONS[session_id] = _PendingQrSession(
            session_id=session_id,
            unikey=unikey,
            created_at=now,
            expires_at=now + NETEASE_QR_TTL_SECONDS,
        )

    return NeteaseQrStartResult(
        session_id=session_id,
        qr_url=qr_url,
        qr_image_data_url=qr_image_data_url,
        expires_in=int(NETEASE_QR_TTL_SECONDS),
    )


def poll_netease_qr_login(
    session_id: str,
    settings: Settings,
    *,
    client: httpx.Client | None = None,
    codec: CookieSecretCodec | None = None,
) -> NeteaseQrPollResult:
    with _SESSION_LOCK:
        _purge_expired_qr_sessions()
        pending = _PENDING_QR_SESSIONS.get(session_id)

    if pending is None:
        return NeteaseQrPollResult(status="expired", message="二维码会话已过期，请点击刷新重新扫码。")

    headers = {"User-Agent": NETEASE_USER_AGENT, "Referer": NETEASE_REFERER}
    owned_client = client is None
    http_client = client or httpx.Client(
        timeout=12.0,
        follow_redirects=True,
        headers=headers,
        cookies=NETEASE_CLIENT_COOKIES,
    )
    try:
        resp = http_client.post(
            NETEASE_QR_POLL_URL,
            data={"key": pending.unikey, "type": NETEASE_QR_TYPE},
            headers=headers,
        )
        resp.raise_for_status()
        payload = resp.json()
        code = int((payload or {}).get("code") or 0)

        if code == 801:
            return NeteaseQrPollResult(status="pending", message="请使用手机网易云音乐 App 扫码登录")

        if code == 802:
            return NeteaseQrPollResult(
                status="scanned",
                message="已扫码，请在手机网易云 App 上点击确认授权",
                nickname=str(payload.get("nickname") or "").strip(),
                avatar_url=_normalize_https(payload.get("avatarUrl")),
            )

        if code == 800:
            with _SESSION_LOCK:
                _PENDING_QR_SESSIONS.pop(session_id, None)
            return NeteaseQrPollResult(status="expired", message="二维码已过期，请点击刷新重试")

        if code == 803:
            cookies = _extract_set_cookies(resp)
            if not cookies.get("MUSIC_U") and isinstance(payload.get("cookie"), str):
                cookies.update(_parse_cookie_string(payload["cookie"]))
            if not cookies.get("MUSIC_U"):
                raise NeteaseAuthError("扫码已确认，但未收到有效的网易云登录凭据（MUSIC_U）。")

            account = fetch_netease_account_profile(cookies, client=http_client)
            if not account.logged_in:
                # Keep authenticated session even if profile endpoint momentarily lags
                account = NeteaseAccountInfo(
                    logged_in=True,
                    nickname=str(payload.get("nickname") or "网易云用户").strip(),
                    avatar_url=_normalize_https(payload.get("avatarUrl")),
                    updated_at=_now_iso(),
                )
            _save_session_record(settings.netease_session_file, cookies, account, codec=codec)
            with _SESSION_LOCK:
                _PENDING_QR_SESSIONS.pop(session_id, None)
            vip_note = "（已识别 VIP 权限）" if account.is_vip else "（当前为普通账号）"
            return NeteaseQrPollResult(
                status="confirmed",
                message=f"登录成功：{account.nickname}{vip_note}",
                nickname=account.nickname,
                avatar_url=account.avatar_url,
                account=account,
            )

        if code in {8821, -462}:
            with _SESSION_LOCK:
                _PENDING_QR_SESSIONS.pop(session_id, None)
            return NeteaseQrPollResult(
                status="error",
                message="网易云扫码触发安全风控，请改用「网页窗口登录」（在官方网页扫码或手机号登录即可完成授权）。",
            )

        return NeteaseQrPollResult(
            status="error",
            message=str(payload.get("message") or f"网易云登录状态异常（code={code}）"),
        )
    except NeteaseAuthError as exc:
        return NeteaseQrPollResult(status="error", message=str(exc))
    except Exception as exc:
        return NeteaseQrPollResult(status="error", message=f"轮询网易云登录状态失败：{exc}")
    finally:
        if owned_client:
            http_client.close()
