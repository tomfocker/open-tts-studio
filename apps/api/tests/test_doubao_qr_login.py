from __future__ import annotations

import pytest

from tts_api.doubao_qr_login import (
    DOUBAO_CSRF_TOKEN_URL,
    DOUBAO_HOME_URL,
    DOUBAO_QR_START_URL,
    DOUBAO_QR_STATUS_URL,
    DoubaoQrLoginManager,
    _cookie_header_from_set_cookie,
    _merge_set_cookie_headers,
)


class FakeHeaders:
    def __init__(self, set_cookies=None, extra=None):
        self.values = list(set_cookies or [])
        self.extra = {str(k).lower(): str(v) for k, v in (extra or {}).items()}

    def get_list(self, name):
        assert name == "set-cookie"
        return list(self.values)

    def get(self, name, default=None):
        return self.extra.get(str(name).lower(), default)


class FakeResponse:
    def __init__(self, payload=None, *, headers=None, extra_headers=None, status_code=200):
        self.payload = payload
        self.headers = FakeHeaders(headers, extra_headers)
        self.status_code = status_code

    def raise_for_status(self):
        return None

    def json(self):
        if isinstance(self.payload, Exception):
            raise self.payload
        return self.payload


class RoutingFakeHttpClient:
    def __init__(self, routes: dict[str, list[FakeResponse | Exception]]):
        self.routes = {url: list(items) for url, items in routes.items()}
        self.calls: list[tuple[str, dict]] = []

    def get(self, url, **kwargs):
        self.calls.append((url, kwargs))
        queue = self.routes.get(url)
        if not queue:
            raise AssertionError(f"Unexpected GET {url}")
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def _parse_cookie_header(header: str) -> dict[str, str]:
    parsed: dict[str, str] = {}
    for chunk in header.split(";"):
        name, sep, value = chunk.strip().partition("=")
        if sep and name:
            parsed[name.strip()] = value.strip()
    return parsed


def test_start_three_step_syncs_csrf_cookie_and_passthrough_data_uri():
    qr_encoder_called = []
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [
                FakeResponse(
                    None,
                    status_code=302,
                    headers=["ttwid=home-ttwid; Path=/; HttpOnly"],
                )
            ],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse(
                    {"message": "success", "data": {"passport_csrf_token": "official-csrf-2"}},
                    headers=[
                        "passport_csrf_token=stale-csrf-1; Path=/; Domain=doubao.com",
                        "passport_csrf_token=official-csrf-2; Path=/; Domain=doubao.com",
                        "passport_csrf_token_default=official-csrf-2; Path=/; Domain=doubao.com",
                        "reg-store-region=; Path=/; Max-Age=0; HttpOnly",
                    ],
                )
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse(
                    {
                        "message": "success",
                        "data": {
                            "error_code": 0,
                            "token": "qr-token-1",
                            "qrcode": "data:image/png;base64,OFFICIAL_PNG",
                            "qrcode_index_url": "https://www.doubao.com/flow-account/scan-login?token=qr-token-1",
                            "expire_time": 1000 + 180,
                            "copywriting": '{"desc":"请使用[color=red]「抖音 APP」[/]扫码验证","title":"身份验证"}',
                        },
                    },
                    headers=["reg-store-region=; Path=/; Max-Age=0"],
                )
            ],
        }
    )

    manager = DoubaoQrLoginManager(
        http_client=http,
        qr_encoder=lambda value: qr_encoder_called.append(value) or "data:image/png;base64,fallback",
        now=lambda: 100.0,
        wall_clock=lambda: 1000.0,
    )

    started = manager.start()

    assert started["qrCodeImg"] == "data:image/png;base64,OFFICIAL_PNG"
    assert started["expiresIn"] == 180
    assert started["copywriting"] == "请使用「抖音 APP」扫码验证"
    assert qr_encoder_called == []

    # Verify CSRF header and Cookie header strictly match and drop deleted keys.
    start_call_headers = http.calls[2][1]["headers"]
    sent_cookies = _parse_cookie_header(start_call_headers["Cookie"])
    assert start_call_headers["x-tt-passport-csrf-token"] == "official-csrf-2"
    assert sent_cookies["passport_csrf_token"] == "official-csrf-2"
    assert sent_cookies["ttwid"] == "home-ttwid"
    assert "reg-store-region" not in sent_cookies


def test_start_fallbacks_when_home_and_csrf_endpoints_fail_and_handles_raw_png_base64():
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [RuntimeError("home timeout")],
            DOUBAO_CSRF_TOKEN_URL: [RuntimeError("csrf unavailable")],
            DOUBAO_QR_START_URL: [
                FakeResponse(
                    {
                        "message": "success",
                        "data": {
                            "error_code": 0,
                            "token": "qr-token-raw",
                            "qrcode": "iVBORw0KGgoAAAANSUhEUg==",
                            "scan_url": "doubao://scan",
                        },
                    }
                )
            ],
        }
    )

    manager = DoubaoQrLoginManager(
        http_client=http,
        qr_encoder=lambda _val: (_ for _ in ()).throw(AssertionError("should not encode")),
        now=lambda: 100.0,
    )

    started = manager.start()

    assert started["qrCodeImg"] == "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="
    start_headers = http.calls[2][1]["headers"]
    csrf = start_headers["x-tt-passport-csrf-token"]
    assert len(csrf) == 32
    assert _parse_cookie_header(start_headers["Cookie"])["passport_csrf_token"] == csrf


def test_sessions_isolate_cookies_and_csrf_tokens():
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [
                FakeResponse(None, headers=["ttwid=ttwid-A; Path=/"]),
                FakeResponse(None, headers=["ttwid=ttwid-B; Path=/"]),
            ],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "csrf-A"}}),
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "csrf-B"}}),
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse(
                    {"message": "success", "data": {"error_code": 0, "token": "tok-A", "scan_url": "u-A"}},
                    headers=["passport_csrf_token=csrf-A-refreshed; Path=/"],
                ),
                FakeResponse(
                    {"message": "success", "data": {"error_code": 0, "token": "tok-B", "scan_url": "u-B"}},
                ),
            ],
            DOUBAO_QR_STATUS_URL: [
                FakeResponse({"message": "success", "data": {"error_code": 0, "status": "new"}}),
                FakeResponse({"message": "success", "data": {"error_code": 0, "status": "scanned"}}),
            ],
        }
    )

    manager = DoubaoQrLoginManager(
        http_client=http,
        qr_encoder=lambda v: f"data:image/png;base64,{v}",
        now=lambda: 100.0,
    )

    s_a = manager.start()
    s_b = manager.start()

    assert manager.check(s_a["sessionId"]) == {"status": "pending", "message": "等待扫描二维码"}
    assert manager.check(s_b["sessionId"]) == {"status": "scanned", "message": "二维码已扫描，请在手机上确认登录"}

    check_a_headers = http.calls[6][1]["headers"]
    check_b_headers = http.calls[7][1]["headers"]
    assert check_a_headers["x-tt-passport-csrf-token"] == "csrf-A-refreshed"
    assert _parse_cookie_header(check_a_headers["Cookie"])["ttwid"] == "ttwid-A"
    assert _parse_cookie_header(check_a_headers["Cookie"])["passport_csrf_token"] == "csrf-A-refreshed"

    assert check_b_headers["x-tt-passport-csrf-token"] == "csrf-B"
    assert _parse_cookie_header(check_b_headers["Cookie"])["ttwid"] == "ttwid-B"
    assert _parse_cookie_header(check_b_headers["Cookie"])["passport_csrf_token"] == "csrf-B"


def test_confirmed_follows_redirect_chain_merges_cookies_and_cleans_deletions():
    redirect_hop_1 = "https://sso.bytedance.com/passport/auth?ticket=1"
    redirect_hop_2 = "https://www.doubao.com/chat/?login=1"
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [FakeResponse(None, headers=["ttwid=init-ttwid; Path=/"])],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "csrf-1"}})
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse(
                    {"message": "success", "data": {"error_code": 0, "token": "qr-tok", "scan_url": "doubao://scan"}}
                )
            ],
            DOUBAO_QR_STATUS_URL: [
                FakeResponse(
                    {
                        "message": "success",
                        "data": {
                            "error_code": 0,
                            "status": "confirmed",
                            "redirect_url": redirect_hop_1,
                        },
                    },
                    headers=[
                        "reg-store-region=; Path=/; Max-Age=0",
                        "sid_guard=guard-value; Path=/; HttpOnly",
                    ],
                )
            ],
            redirect_hop_1: [
                FakeResponse(
                    None,
                    status_code=302,
                    headers=[
                        "sessionid=secret-session; Path=/; HttpOnly",
                        "uid_tt=user-123; Path=/",
                        "temp_flag=1; Path=/",
                    ],
                    extra_headers={"Location": redirect_hop_2},
                )
            ],
            redirect_hop_2: [
                FakeResponse(
                    None,
                    status_code=200,
                    headers=[
                        "s_v_web_id=verify_cookie; Path=/; Secure",
                        "temp_flag=; Path=/; Max-Age=0",
                    ],
                )
            ],
        }
    )

    manager = DoubaoQrLoginManager(
        http_client=http,
        qr_encoder=lambda v: f"data:image/png;base64,{v}",
        now=lambda: 100.0,
    )

    started = manager.start()
    checked = manager.check(started["sessionId"])

    assert checked == {"status": "confirmed", "message": "登录已确认"}
    assert "cookie" not in checked

    # Verify redirect hop 2 carried cookies set by hop 1
    hop2_cookies = _parse_cookie_header(http.calls[-1][1]["headers"]["Cookie"])
    assert hop2_cookies["sessionid"] == "secret-session"
    assert hop2_cookies["sid_guard"] == "guard-value"

    final_cookie = manager.consume_cookie(started["sessionId"])
    parsed = _parse_cookie_header(final_cookie)
    assert parsed["sessionid"] == "secret-session"
    assert parsed["sid_guard"] == "guard-value"
    assert parsed["uid_tt"] == "user-123"
    assert parsed["s_v_web_id"] == "verify_cookie"
    assert parsed["ttwid"] == "init-ttwid"
    assert "reg-store-region" not in parsed
    assert "temp_flag" not in parsed
    assert manager.count() == 0


def test_confirmed_without_auth_cookies_returns_clear_error_instead_of_empty_shell():
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [FakeResponse(None)],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "csrf-only"}})
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse(
                    {"message": "success", "data": {"error_code": 0, "token": "qr-tok", "scan_url": "doubao://scan"}}
                )
            ],
            DOUBAO_QR_STATUS_URL: [
                FakeResponse(
                    {"message": "success", "data": {"error_code": 0, "status": "confirmed"}},
                    headers=["reg-store-region=; Path=/; Max-Age=0"],
                )
            ],
        }
    )
    manager = DoubaoQrLoginManager(http_client=http, qr_encoder=lambda v: v, now=lambda: 100.0)
    started = manager.start()

    checked = manager.check(started["sessionId"])

    assert checked["status"] == "error"
    assert "网页窗口登录" in checked["message"]
    with pytest.raises(RuntimeError):
        manager.consume_cookie(started["sessionId"])


def test_check_never_swallows_error_code_2035_or_captcha_or_refused():
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [FakeResponse(None)],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "csrf-1"}})
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse(
                    {"message": "success", "data": {"error_code": 0, "token": "qr-tok", "scan_url": "doubao://scan"}}
                )
            ],
            DOUBAO_QR_STATUS_URL: [
                FakeResponse(
                    {"message": "error", "data": {"error_code": 2035, "description": "csrf校验失败"}}
                ),
                FakeResponse(
                    {
                        "message": "error",
                        "data": {"error_code": 1105, "captcha": "slider", "description": "需要滑动验证"},
                    }
                ),
                FakeResponse({"message": "success", "data": {"error_code": 0, "status": "refused"}}),
            ],
        }
    )
    manager = DoubaoQrLoginManager(http_client=http, qr_encoder=lambda v: v, now=lambda: 100.0)
    sid = manager.start()["sessionId"]

    res_2035 = manager.check(sid)
    assert res_2035["status"] == "error"
    assert "csrf" in res_2035["message"].lower()

    res_captcha = manager.check(sid)
    assert res_captcha["status"] == "error"
    assert "安全验证" in res_captcha["message"]
    assert "网页窗口登录" in res_captcha["message"]

    res_refused = manager.check(sid)
    assert res_refused["status"] == "error"
    assert "取消" in res_refused["message"] or "拒绝" in res_refused["message"]
    assert manager.count() == 0


def test_start_rejects_business_error_and_captcha():
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [FakeResponse(None), FakeResponse(None)],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "c1"}}),
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "c2"}}),
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse(
                    {
                        "message": "error",
                        "data": {"error_code": 1105, "captcha": "verify", "description": "行为验证"},
                    }
                ),
                FakeResponse(
                    {
                        "message": "error",
                        "data": {"error_code": 2035, "description": ""},
                    }
                ),
            ],
        }
    )
    manager = DoubaoQrLoginManager(http_client=http, qr_encoder=lambda v: v)

    with pytest.raises(RuntimeError, match="网页窗口登录"):
        manager.start()

    with pytest.raises(RuntimeError, match="2035"):
        manager.start()


def test_confirmed_session_has_dedicated_grace_period_while_pending_expires_at_60s():
    clock = {"now": 100.0}
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [FakeResponse(None), FakeResponse(None)],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "c1"}}),
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "c2"}}),
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse({"message": "success", "data": {"error_code": 0, "token": "t1", "scan_url": "u1"}}),
                FakeResponse({"message": "success", "data": {"error_code": 0, "token": "t2", "scan_url": "u2"}}),
            ],
            DOUBAO_QR_STATUS_URL: [
                FakeResponse(
                    {"message": "success", "data": {"error_code": 0, "status": "confirmed"}},
                    headers=["sessionid=ok-sess; Path=/; HttpOnly"],
                )
            ],
        }
    )
    manager = DoubaoQrLoginManager(
        http_client=http,
        qr_encoder=lambda _v: "data:image/png;base64,qr",
        now=lambda: clock["now"],
        expiry_seconds=60,
        confirmed_grace_seconds=300.0,
    )

    pending_sid = manager.start()["sessionId"]
    confirmed_sid = manager.start()["sessionId"]

    clock["now"] = 150.0
    assert manager.check(confirmed_sid) == {"status": "confirmed", "message": "登录已确认"}

    # Advance past original 60s expiry (created_at=100 -> 161+): pending expires, confirmed survives.
    clock["now"] = 250.0
    assert manager.check(pending_sid)["status"] == "expired"
    assert manager.check(confirmed_sid) == {"status": "confirmed", "message": "登录已确认"}
    assert "sessionid=ok-sess" in manager.consume_cookie(confirmed_sid)
    assert manager.count() == 0


def test_confirmed_session_expires_after_grace_period():
    clock = {"now": 100.0}
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [FakeResponse(None)],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "c1"}})
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse({"message": "success", "data": {"error_code": 0, "token": "t1", "scan_url": "u1"}})
            ],
            DOUBAO_QR_STATUS_URL: [
                FakeResponse(
                    {"message": "success", "data": {"error_code": 0, "status": "confirmed"}},
                    headers=["sessionid=ok-sess; Path=/; HttpOnly"],
                )
            ],
        }
    )
    manager = DoubaoQrLoginManager(
        http_client=http,
        qr_encoder=lambda v: v,
        now=lambda: clock["now"],
        expiry_seconds=60,
        confirmed_grace_seconds=300.0,
    )

    sid = manager.start()["sessionId"]
    clock["now"] = 140.0
    assert manager.check(sid)["status"] == "confirmed"

    clock["now"] = 441.0
    with pytest.raises(KeyError):
        manager.consume_cookie(sid)
    assert manager.count() == 0


def test_set_cookie_headers_are_normalized_and_deletions_removed():
    assert _cookie_header_from_set_cookie(
        ["a=1; Path=/; HttpOnly", "b=two; Expires=Wed, 21 Oct 2026 07:28:00 GMT"]
    ) == "a=1; b=two"

    cookies = {"keep": "1", "drop_max_age": "old", "drop_empty": "old", "drop_epoch": "old"}
    _merge_set_cookie_headers(
        cookies,
        [
            "drop_max_age=gone; Path=/; Max-Age=0",
            "drop_empty=; Path=/; HttpOnly",
            "drop_epoch=gone; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
            "reg-store-region=; Path=/; Domain=doubao.com; Max-Age=0; HttpOnly; Secure",
            "fresh=val=with=equals; Path=/; Secure",
        ],
        now_ts=1796817600.0,
    )
    assert cookies == {"keep": "1", "fresh": "val=with=equals"}


def test_default_http_client_never_persists_cookies_in_jar():
    import httpx
    from tts_api.doubao_qr_login import _create_stateless_http_client

    seen_cookie_headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_cookie_headers.append(request.headers.get("cookie", ""))
        return httpx.Response(
            200,
            headers={"set-cookie": "passport_csrf_token=leaked-from-first; Path=/"},
            json={"message": "success", "data": {}},
        )

    client = _create_stateless_http_client(transport=httpx.MockTransport(handler), trust_env=False)
    try:
        client.get("https://www.doubao.com/first")
        client.get("https://www.doubao.com/second")
        assert len(client.cookies) == 0
        assert seen_cookie_headers == ["", ""]
    finally:
        client.close()


def test_check_cleans_up_on_expired_error_code_and_blocks_untrusted_redirect():
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [FakeResponse(None), FakeResponse(None)],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "c1"}}),
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "c2"}}),
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse({"message": "success", "data": {"error_code": 0, "token": "t1", "scan_url": "u1"}}),
                FakeResponse({"message": "success", "data": {"error_code": 0, "token": "t2", "scan_url": "u2"}}),
            ],
            DOUBAO_QR_STATUS_URL: [
                FakeResponse({"message": "error", "data": {"error_code": 1011, "description": "二维码已失效"}}),
                FakeResponse(
                    {
                        "message": "success",
                        "data": {
                            "error_code": 0,
                            "status": "confirmed",
                            "redirect_url": "https://evil.example.com/capture",
                        },
                    },
                    headers=["sessionid=valid-from-check; Path=/; HttpOnly"],
                ),
            ],
        }
    )
    manager = DoubaoQrLoginManager(http_client=http, qr_encoder=lambda v: v, now=lambda: 100.0)

    sid1 = manager.start()["sessionId"]
    res1 = manager.check(sid1)
    assert res1 == {"status": "expired", "message": "二维码已失效"}

    sid2 = manager.start()["sessionId"]
    res2 = manager.check(sid2)
    assert res2 == {"status": "confirmed", "message": "登录已确认"}
    assert all("evil.example.com" not in call_url for call_url, _ in http.calls)
    assert "sessionid=valid-from-check" in manager.consume_cookie(sid2)
    assert manager.count() == 0


def test_warmup_follows_doubao_chat_redirect_and_check_follows_douyin_sso_redirect():
    chat_url = "https://www.doubao.com/chat/"
    douyin_sso_url = "https://sso.douyin.com/passport/sso/login/?ticket=abc"
    doubao_cb_url = "https://www.doubao.com/passport/sso/callback/?code=xyz"
    http = RoutingFakeHttpClient(
        {
            DOUBAO_HOME_URL: [
                FakeResponse(
                    None,
                    status_code=302,
                    extra_headers={"Location": chat_url},
                    headers=["__ac_nonce=n1; Path=/"],
                )
            ],
            chat_url: [
                FakeResponse(
                    None,
                    status_code=200,
                    headers=["ttwid=chat-ttwid-1; Path=/; HttpOnly"],
                )
            ],
            DOUBAO_CSRF_TOKEN_URL: [
                FakeResponse({"message": "success", "data": {"passport_csrf_token": "csrf-sso"}})
            ],
            DOUBAO_QR_START_URL: [
                FakeResponse({"message": "success", "data": {"error_code": 0, "token": "tok-sso", "scan_url": "u"}})
            ],
            DOUBAO_QR_STATUS_URL: [
                FakeResponse(
                    {
                        "message": "success",
                        "data": {
                            "error_code": 0,
                            "status": "confirmed",
                            "redirect_url": douyin_sso_url,
                        },
                    }
                )
            ],
            douyin_sso_url: [
                FakeResponse(
                    None,
                    status_code=302,
                    extra_headers={"Location": doubao_cb_url},
                    headers=["sso_ticket=t1; Path=/"],
                )
            ],
            doubao_cb_url: [
                FakeResponse(
                    None,
                    status_code=200,
                    headers=["sessionid=sso-session-ok; Path=/; HttpOnly", "sid_guard=guard-ok; Path=/"],
                )
            ],
        }
    )
    manager = DoubaoQrLoginManager(http_client=http, qr_encoder=lambda v: v, now=lambda: 100.0)
    started = manager.start()
    # GET /get_qrcode must not send Content-Type and must carry warmed ttwid cookie.
    qr_call_headers = next(kwargs["headers"] for url, kwargs in http.calls if url == DOUBAO_QR_START_URL)
    assert "Content-Type" not in qr_call_headers
    assert "ttwid=chat-ttwid-1" in qr_call_headers["Cookie"]

    checked = manager.check(started["sessionId"])
    assert checked == {"status": "confirmed", "message": "登录已确认"}
    cookie = manager.consume_cookie(started["sessionId"])
    assert "sessionid=sso-session-ok" in cookie
    assert "sid_guard=guard-ok" in cookie
