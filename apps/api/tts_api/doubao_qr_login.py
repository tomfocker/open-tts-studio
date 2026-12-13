from __future__ import annotations

import base64
import http.cookiejar
import io
import json
import re
import secrets
import string
import threading
import time
from dataclasses import dataclass, field
from datetime import timezone
from email.utils import parsedate_to_datetime
from typing import Callable, Iterable
from urllib.parse import urljoin, urlparse
from uuid import uuid4

import httpx

from tts_api.doubao_protocol import DEFAULT_USER_AGENT


DOUBAO_HOME_URL = "https://www.doubao.com/"
DOUBAO_CSRF_TOKEN_URL = "https://www.doubao.com/passport/safe/csrf_token/"
DOUBAO_QR_START_URL = "https://www.doubao.com/passport/web/get_qrcode/"
DOUBAO_QR_STATUS_URL = "https://www.doubao.com/passport/web/check_qrconnect/"
DOUBAO_LOGIN_REFERER = "https://www.doubao.com/chat/?from_logout=1"
DOUBAO_AID = "497858"
DOUBAO_SDK_VERSION = "2.2.11-doubao.0"

MAX_REDIRECT_HOPS = 10
MIN_EXPIRY_SECONDS = 15
MAX_EXPIRY_SECONDS = 600
DEFAULT_CONFIRMED_GRACE_SECONDS = 300.0

ALLOWED_REDIRECT_DOMAINS = (
    "doubao.com",
    "bytedance.com",
    "douyin.com",
    "snssdk.com",
    "iesdouyin.com",
)
AUTH_COOKIE_KEYS = frozenset(
    {
        "sessionid",
        "sessionid_ss",
        "sid_guard",
        "sid_tt",
        "uid_tt",
        "uid_tt_ss",
    }
)
CAPTCHA_ERROR_CODES = frozenset({1105, 1106, 1109, 10040})
EXPIRED_ERROR_CODES = frozenset({1011, 1012, 1039, 1040, 2003, 2004, 2040})

_BBCODE_TAG_RE = re.compile(r"\[(?:/[a-zA-Z]*|[a-zA-Z]+(?:=[^\]]*)?)\]")
_RISK_KEYWORDS = ("验证", "滑块", "风控", "人机", "安全校验", "captcha", "verify", "risk")
_EXPIRED_KEYWORDS = ("过期", "失效", "expire", "invalid token", "二维码不存在")


class _NoOpCookiePolicy(http.cookiejar.CookiePolicy):
    """Disable implicit httpx CookieJar storage so every QR session owns its cookies."""

    netscape = True
    rfc2965 = False
    hide_cookie2 = False

    def set_ok(self, cookie, request) -> bool:
        return False

    def return_ok(self, cookie, request) -> bool:
        return False

    def domain_return_ok(self, domain, request) -> bool:
        return False

    def path_return_ok(self, path, request) -> bool:
        return False


class _StatelessCookies(httpx.Cookies):
    """No-op Cookies container preventing httpx.Client from storing or leaking cookies."""

    def __init__(self) -> None:
        super().__init__(http.cookiejar.CookieJar(policy=_NoOpCookiePolicy()))

    def extract_cookies(self, response: httpx.Response) -> None:
        return None

    def set_cookie_header(self, request: httpx.Request) -> None:
        return None


def _create_stateless_http_client(*, transport=None, trust_env: bool = True) -> httpx.Client:
    client = httpx.Client(follow_redirects=False, transport=transport, trust_env=trust_env)
    client._cookies = _StatelessCookies()
    return client


def _random_text(length: int, alphabet: str = string.ascii_letters + string.digits) -> str:
    return "".join(secrets.choice(alphabet) for _ in range(length))


def _default_qr_encoder(content: str) -> str:
    import qrcode

    image = qrcode.make(content)
    output = io.BytesIO()
    image.save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii")


def _extract_set_cookie_headers(headers) -> list[str]:
    if headers is None:
        return []
    get_list = getattr(headers, "get_list", None)
    if callable(get_list):
        return [str(item) for item in get_list("set-cookie") if item is not None]
    if isinstance(headers, dict):
        for key, value in headers.items():
            if str(key).lower() == "set-cookie":
                if isinstance(value, list):
                    return [str(item) for item in value if item is not None]
                return [str(value)] if value else []
    return []


def _get_header(headers, name: str) -> str:
    if headers is None:
        return ""
    getter = getattr(headers, "get", None)
    if callable(getter):
        value = getter(name) or getter(name.lower()) or getter(name.title())
        if value:
            return str(value)
    if isinstance(headers, dict):
        lowered = name.lower()
        for key, value in headers.items():
            if str(key).lower() == lowered and value:
                return str(value)
    return ""


def _is_expired_attribute(expires_value: str, now_ts: float | None) -> bool:
    if not expires_value:
        return False
    try:
        dt = parsedate_to_datetime(expires_value)
    except (TypeError, ValueError, IndexError):
        return False
    if dt is None:
        return False
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    expires_ts = dt.timestamp()
    if now_ts is None:
        # Without an explicit wall-clock reference, treat Unix epoch sentinel dates as deletion.
        return expires_ts <= 86400
    return expires_ts <= now_ts


def _merge_set_cookie_headers(
    cookies: dict[str, str],
    headers: Iterable[str],
    *,
    now_ts: float | None = None,
) -> dict[str, str]:
    """Merge Set-Cookie headers into a cookie map, honoring deletion directives."""
    for raw_header in headers:
        if not raw_header or not isinstance(raw_header, str):
            continue
        parts = [part.strip() for part in raw_header.split(";") if part.strip()]
        if not parts:
            continue
        name, separator, value = parts[0].partition("=")
        name = name.strip()
        value = value.strip()
        if not separator or not name:
            continue

        deleted = value == "" or value == '""'
        if not deleted:
            for attr in parts[1:]:
                attr_name, attr_sep, attr_val = attr.partition("=")
                if not attr_sep:
                    continue
                key = attr_name.strip().lower()
                val = attr_val.strip()
                if key == "max-age":
                    try:
                        if int(val) <= 0:
                            deleted = True
                            break
                    except ValueError:
                        continue
                elif key == "expires":
                    if _is_expired_attribute(val, now_ts):
                        deleted = True
                        break

        if deleted:
            cookies.pop(name, None)
        else:
            cookies[name] = value
    return cookies


def _format_cookie_header(cookies: dict[str, str]) -> str:
    pairs: list[str] = []
    for name, value in cookies.items():
        clean_name = str(name).strip()
        clean_value = str(value).strip()
        if clean_name and clean_value and clean_value != '""':
            pairs.append(f"{clean_name}={clean_value}")
    return "; ".join(pairs)


def _cookie_header_from_set_cookie(headers: list[str]) -> str:
    merged: dict[str, str] = {}
    _merge_set_cookie_headers(merged, headers)
    return _format_cookie_header(merged)


def _has_valid_auth_cookie(cookies: dict[str, str]) -> bool:
    return any(
        bool(str(cookies.get(key) or "").strip())
        for key in AUTH_COOKIE_KEYS
    )


def _parse_error_code(raw) -> int:
    if raw is None or raw == "":
        return 0
    try:
        return int(raw)
    except (TypeError, ValueError):
        return -1


def _looks_like_risk_control(desc: str, captcha: str, error_code: int) -> bool:
    if captcha:
        return True
    if error_code in CAPTCHA_ERROR_CODES:
        return True
    lowered = desc.lower()
    return any(keyword in lowered for keyword in _RISK_KEYWORDS)


def _looks_like_expired(desc: str, error_code: int) -> bool:
    if error_code in EXPIRED_ERROR_CODES:
        return True
    lowered = desc.lower()
    return any(keyword in lowered for keyword in _EXPIRED_KEYWORDS)


def _is_allowed_redirect_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme.lower() != "https":
        return False
    host = (parsed.hostname or "").lower()
    if not host:
        return False
    return any(host == domain or host.endswith(f".{domain}") for domain in ALLOWED_REDIRECT_DOMAINS)


def _strip_bbcode(text: str) -> str:
    return _BBCODE_TAG_RE.sub("", text).strip()


def _normalize_copywriting(raw) -> str | None:
    if not raw:
        return None
    if isinstance(raw, dict):
        chosen = raw.get("desc") or raw.get("title") or raw.get("page_title") or ""
        cleaned = _strip_bbcode(str(chosen))
        return cleaned or None
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            return None
        if stripped.startswith("{"):
            try:
                parsed = json.loads(stripped)
            except json.JSONDecodeError:
                parsed = None
            if isinstance(parsed, dict):
                chosen = parsed.get("desc") or parsed.get("title") or parsed.get("page_title") or ""
                cleaned = _strip_bbcode(str(chosen))
                if cleaned:
                    return cleaned
        cleaned = _strip_bbcode(stripped)
        return cleaned or None
    return None


def _resolve_expiry_seconds(raw_expire_time, default_expiry: int, *, wall_now: float) -> int:
    if raw_expire_time is None or raw_expire_time == "":
        return default_expiry
    try:
        expire_ts = float(raw_expire_time)
    except (TypeError, ValueError):
        return default_expiry
    remaining = int(round(expire_ts - wall_now))
    if MIN_EXPIRY_SECONDS <= remaining <= MAX_EXPIRY_SECONDS:
        return remaining
    return default_expiry


@dataclass
class QrLoginSession:
    id: str
    token: str
    qr_code_url: str
    qr_code_image: str
    verify_fp: str
    csrf_token: str
    created_at: float
    status: str = "pending"
    cookie: str | None = None
    cookies: dict[str, str] = field(default_factory=dict)
    confirmed_at: float | None = None
    expiry_seconds: int = 60
    copywriting: str | None = None


class DoubaoQrLoginManager:
    def __init__(
        self,
        *,
        http_client=None,
        qr_encoder: Callable[[str], str] | None = None,
        now: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
        expiry_seconds: int = 60,
        confirmed_grace_seconds: float = DEFAULT_CONFIRMED_GRACE_SECONDS,
    ):
        self.http_client = http_client or _create_stateless_http_client()
        self.qr_encoder = qr_encoder or _default_qr_encoder
        self.now = now
        self.wall_clock = wall_clock
        self.expiry_seconds = expiry_seconds
        self.confirmed_grace_seconds = confirmed_grace_seconds
        self.sessions: dict[str, QrLoginSession] = {}
        self._lock = threading.RLock()

    def start(self) -> dict:
        verify_fp = "verify_" + _random_text(32)
        session_cookies: dict[str, str] = {}

        # Step 1: Warm up doubao.com home to gather initial cookies such as ttwid (best-effort).
        self._warm_up_cookies(session_cookies)

        # Step 2: Obtain official passport_csrf_token and keep header/cookie strictly aligned.
        csrf_token = self._fetch_csrf_token(session_cookies)
        session_cookies["passport_csrf_token"] = csrf_token

        # Step 3: Request QR code using per-session cookies and matching CSRF header.
        parameters = {
            "next": "https://www.doubao.com",
            "aid": DOUBAO_AID,
            "account_sdk_source": "web",
            "sdk_version": DOUBAO_SDK_VERSION,
            "verifyFp": verify_fp,
            "fp": verify_fp,
        }
        response = self.http_client.get(
            DOUBAO_QR_START_URL,
            params=parameters,
            headers=self._headers(csrf_token, session_cookies),
            timeout=30,
        )
        response.raise_for_status()
        self._apply_response_cookies(session_cookies, response)
        refreshed_csrf = session_cookies.get("passport_csrf_token")
        if refreshed_csrf:
            csrf_token = refreshed_csrf

        payload = response.json()
        if not isinstance(payload, dict):
            raise RuntimeError("获取豆包二维码失败：响应格式不正确")
        data = payload.get("data")
        if not isinstance(data, dict):
            description = str(payload.get("description") or "").strip()
            raise RuntimeError(description or "获取豆包二维码失败：响应格式不正确")

        message = str(payload.get("message") or "").strip().lower()
        error_code = _parse_error_code(data.get("error_code"))
        if message != "success" or error_code != 0:
            desc = str(data.get("description") or payload.get("description") or "").strip()
            captcha = str(data.get("captcha") or "").strip()
            if _looks_like_risk_control(desc, captcha, error_code):
                raise RuntimeError(
                    f"豆包触发安全验证（{desc or '需要人机校验'}），建议改用「网页窗口登录」或稍后重试"
                )
            if desc:
                raise RuntimeError(desc)
            if error_code != 0:
                raise RuntimeError(f"获取豆包二维码失败：豆包接口返回错误 ({error_code})")
            raise RuntimeError(f"获取豆包二维码失败：接口状态异常 ({message or 'unknown'})")

        qr_code_url = str(data.get("qrcode_index_url") or data.get("scan_url") or "").strip()
        raw_image = str(data.get("qrcode") or "").strip()
        if raw_image.startswith("data:image/"):
            qr_code_image = raw_image
        elif raw_image.startswith("iVBORw0KGgo"):
            qr_code_image = "data:image/png;base64," + raw_image
        elif qr_code_url:
            qr_code_image = self.qr_encoder(qr_code_url)
        else:
            raise RuntimeError("获取豆包二维码失败：未返回二维码数据")

        token = str(data.get("token") or "").strip()
        if not token:
            raise RuntimeError("获取豆包二维码失败：未返回登录令牌")

        effective_expiry = _resolve_expiry_seconds(
            data.get("expire_time"),
            self.expiry_seconds,
            wall_now=self.wall_clock(),
        )
        copywriting = _normalize_copywriting(data.get("copywriting"))

        session = QrLoginSession(
            id=uuid4().hex,
            token=token,
            qr_code_url=qr_code_url,
            qr_code_image=qr_code_image,
            verify_fp=verify_fp,
            csrf_token=csrf_token,
            created_at=self.now(),
            cookies=dict(session_cookies),
            expiry_seconds=effective_expiry,
            copywriting=copywriting,
        )
        with self._lock:
            self._clean_expired_locked()
            self.sessions[session.id] = session

        result = {
            "sessionId": session.id,
            "qrCodeUrl": session.qr_code_url,
            "qrCodeImg": session.qr_code_image,
            "expiresIn": session.expiry_seconds,
        }
        if session.copywriting:
            result["copywriting"] = session.copywriting
        return result

    def check(self, session_id: str) -> dict:
        with self._lock:
            session = self.sessions.get(session_id)
            if session is None or self._expired(session):
                self.sessions.pop(session_id, None)
                return {"status": "expired", "message": "二维码已过期，请刷新二维码"}
            if session.status == "confirmed" and session.cookie:
                return {"status": "confirmed", "message": "登录已确认"}
            request_cookies = dict(session.cookies)
            csrf_token = session.csrf_token
            request_cookies["passport_csrf_token"] = csrf_token
            token = session.token
            verify_fp = session.verify_fp

        response = self.http_client.get(
            DOUBAO_QR_STATUS_URL,
            params={
                "next": "https://www.doubao.com",
                "token": token,
                "aid": DOUBAO_AID,
                "account_sdk_source": "web",
                "sdk_version": DOUBAO_SDK_VERSION,
                "verifyFp": verify_fp,
                "fp": verify_fp,
            },
            headers=self._headers(csrf_token, request_cookies),
            timeout=30,
        )
        response.raise_for_status()

        merged_cookies = dict(request_cookies)
        self._apply_response_cookies(merged_cookies, response)
        updated_csrf = merged_cookies.get("passport_csrf_token") or csrf_token
        with self._lock:
            session.cookies = dict(merged_cookies)
            session.csrf_token = updated_csrf

        payload = response.json()
        if not isinstance(payload, dict):
            return {"status": "error", "message": "豆包扫码状态响应格式不正确"}
        data = payload.get("data")
        if not isinstance(data, dict):
            data = {}

        message = str(payload.get("message") or "").strip().lower()
        error_code = _parse_error_code(data.get("error_code"))
        desc = str(data.get("description") or payload.get("description") or "").strip()
        captcha = str(data.get("captcha") or data.get("verify_decision") or data.get("decision") or "").strip()

        if message != "success" or error_code != 0:
            if _looks_like_risk_control(desc, captcha, error_code):
                return {
                    "status": "error",
                    "message": f"豆包触发安全验证（{desc or '需要人机校验'}），建议改用「网页窗口登录」或稍后重试",
                }
            if _looks_like_expired(desc, error_code):
                with self._lock:
                    self.sessions.pop(session_id, None)
                return {"status": "expired", "message": desc or "二维码已过期，请刷新二维码"}
            if desc:
                return {"status": "error", "message": desc}
            if error_code != 0:
                return {"status": "error", "message": f"豆包接口返回错误 ({error_code})"}
            return {"status": "error", "message": f"豆包扫码接口返回异常 ({message or 'unknown'})"}

        raw_status = str(data.get("status") or "").strip().lower()
        redirect_url = str(data.get("redirect_url") or "").strip()

        if raw_status == "confirmed" or redirect_url:
            if redirect_url and _is_allowed_redirect_url(redirect_url):
                try:
                    self._follow_redirect_chain(redirect_url, merged_cookies)
                except Exception as exc:
                    if not _has_valid_auth_cookie(merged_cookies):
                        return {
                            "status": "error",
                            "message": f"登录已确认但跟进跳转获取 Cookie 失败：{exc}",
                        }

            cookie_header = _format_cookie_header(merged_cookies)
            if not cookie_header or not _has_valid_auth_cookie(merged_cookies):
                return {
                    "status": "error",
                    "message": "登录已确认，但未获取到有效豆包会话 Cookie，建议改用「网页窗口登录」",
                }

            with self._lock:
                session.cookies = dict(merged_cookies)
                session.status = "confirmed"
                session.cookie = cookie_header
                session.confirmed_at = self.now()
            return {"status": "confirmed", "message": "登录已确认"}

        if raw_status == "scanned":
            with self._lock:
                session.status = "scanned"
            return {"status": "scanned", "message": "二维码已扫描，请在手机上确认登录"}

        if raw_status in ("new", "waiting", "pending", ""):
            return {"status": "pending", "message": "等待扫描二维码"}

        if raw_status == "expired":
            with self._lock:
                self.sessions.pop(session_id, None)
            return {"status": "expired", "message": desc or "二维码已过期，请刷新二维码"}

        if raw_status in ("refused", "cancelled", "canceled", "rejected"):
            with self._lock:
                self.sessions.pop(session_id, None)
            return {"status": "error", "message": desc or "已在手机端取消或拒绝登录，请刷新二维码重试"}

        return {"status": "error", "message": desc or f"豆包返回未知扫码状态 ({raw_status})"}

    def consume_cookie(self, session_id: str) -> str:
        with self._lock:
            session = self.sessions.get(session_id)
            if session is None or self._expired(session):
                self.sessions.pop(session_id, None)
                raise KeyError(session_id)
            if session.status != "confirmed" or not session.cookie:
                raise RuntimeError("请先在手机上确认登录")
            cookie = session.cookie
            del self.sessions[session_id]
            return cookie

    def count(self) -> int:
        with self._lock:
            self._clean_expired_locked()
            return len(self.sessions)

    def _warm_up_cookies(self, cookies: dict[str, str]) -> None:
        current_url = DOUBAO_HOME_URL
        for _ in range(4):
            try:
                headers = {
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                    "User-Agent": DEFAULT_USER_AGENT,
                }
                cookie_header = _format_cookie_header(cookies)
                if cookie_header:
                    headers["Cookie"] = cookie_header
                response = self.http_client.get(
                    current_url,
                    headers=headers,
                    timeout=15,
                )
                self._apply_response_cookies(cookies, response)
                status_code = getattr(response, "status_code", 200)
                location = _get_header(getattr(response, "headers", None), "location")
                if status_code in (301, 302, 303, 307, 308) and location:
                    next_url = urljoin(current_url, location)
                    if next_url != current_url and _is_allowed_redirect_url(next_url):
                        current_url = next_url
                        continue
                return
            except Exception:
                return

    def _fetch_csrf_token(self, cookies: dict[str, str]) -> str:
        headers = {
            "Accept": "application/json, text/javascript",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Referer": DOUBAO_LOGIN_REFERER,
            "User-Agent": DEFAULT_USER_AGENT,
        }
        cookie_header = _format_cookie_header(cookies)
        if cookie_header:
            headers["Cookie"] = cookie_header

        token = ""
        try:
            response = self.http_client.get(
                DOUBAO_CSRF_TOKEN_URL,
                params={"aid": DOUBAO_AID},
                headers=headers,
                timeout=15,
            )
            self._apply_response_cookies(cookies, response)
            try:
                payload = response.json()
            except Exception:
                payload = None
            if isinstance(payload, dict):
                data = payload.get("data")
                if isinstance(data, dict):
                    token = str(data.get("passport_csrf_token") or "").strip()
        except Exception:
            token = ""

        if not token:
            token = str(cookies.get("passport_csrf_token") or "").strip()
        if not token:
            token = _random_text(32, "abcdef0123456789")
        cookies["passport_csrf_token"] = token
        return token

    def _follow_redirect_chain(self, start_url: str, cookies: dict[str, str]) -> None:
        current_url = start_url
        for _ in range(MAX_REDIRECT_HOPS):
            if not _is_allowed_redirect_url(current_url):
                break
            headers = {
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                "Referer": DOUBAO_LOGIN_REFERER,
                "User-Agent": DEFAULT_USER_AGENT,
            }
            cookie_header = _format_cookie_header(cookies)
            if cookie_header:
                headers["Cookie"] = cookie_header

            response = self.http_client.get(current_url, headers=headers, timeout=20)
            self._apply_response_cookies(cookies, response)

            status_code = getattr(response, "status_code", 200)
            location = _get_header(getattr(response, "headers", None), "location")
            if status_code in (301, 302, 303, 307, 308) and location:
                next_url = urljoin(current_url, location)
                if next_url == current_url or not _is_allowed_redirect_url(next_url):
                    break
                current_url = next_url
                continue
            break

    def _apply_response_cookies(self, cookies: dict[str, str], response) -> None:
        raw_headers = _extract_set_cookie_headers(getattr(response, "headers", None))
        if raw_headers:
            _merge_set_cookie_headers(cookies, raw_headers, now_ts=self.wall_clock())

    def _headers(self, csrf_token: str, cookies: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "Accept": "application/json, text/javascript",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Referer": DOUBAO_LOGIN_REFERER,
            "User-Agent": DEFAULT_USER_AGENT,
            "x-tt-passport-csrf-token": csrf_token,
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
        }
        if cookies:
            cookie_header = _format_cookie_header(cookies)
            if cookie_header:
                headers["Cookie"] = cookie_header
        return headers

    def _expired(self, session: QrLoginSession) -> bool:
        if session.status == "confirmed" and session.cookie:
            anchor = session.confirmed_at if session.confirmed_at is not None else session.created_at
            return self.now() - anchor > self.confirmed_grace_seconds
        return self.now() - session.created_at > session.expiry_seconds

    def _clean_expired_locked(self) -> None:
        for session_id, session in list(self.sessions.items()):
            if self._expired(session):
                del self.sessions[session_id]


_qr_login_manager: DoubaoQrLoginManager | None = None


def get_qr_login_manager() -> DoubaoQrLoginManager:
    global _qr_login_manager
    if _qr_login_manager is None:
        _qr_login_manager = DoubaoQrLoginManager()
    return _qr_login_manager
