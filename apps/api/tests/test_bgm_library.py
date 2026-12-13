from __future__ import annotations

import base64
import io
import json
from pathlib import Path
import shutil
import struct
import wave

from fastapi.testclient import TestClient
import pytest

from tts_api.bgm_search import BgmSearchTrack, BgmStreamDescriptor
from tts_api.config import Settings
from tts_api.main import create_app
from tts_api.ncm import (
    NCM_CORE_KEY,
    NCM_KEY_PREFIX,
    NCM_MAGIC,
    NCM_META_JSON_PREFIX,
    NCM_META_KEY,
    NCM_META_XOR_PREFIX,
    _aes128_decrypt_block,
    _aes128_encrypt_block,
    _build_ncm_keystream,
    _expand_key_128,
    _xor_audio_with_keystream,
    aes128_ecb_encrypt_pkcs7,
    decrypt_ncm_bytes,
    transcode_audio_bytes,
)


def _make_wav_bytes(duration_seconds: float = 1.5, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b"\x00\x00" * int(duration_seconds * sample_rate))
    return buf.getvalue()


def _build_synthetic_ncm(
    raw_audio: bytes,
    *,
    meta: dict | None = None,
    rc4_key: bytes = b"test-ncm-rc4-key-2026",
    cover_bytes: bytes = b"\xff\xd8\xff\xe0FAKEJPG",
    extra_image_space: int = 0,
) -> bytes:
    out = bytearray()
    out.extend(NCM_MAGIC)
    out.extend(b"\x00\x00")

    # 1. Key block
    key_enc = aes128_ecb_encrypt_pkcs7(NCM_KEY_PREFIX + rc4_key, NCM_CORE_KEY)
    key_xored = bytes(b ^ 0x64 for b in key_enc)
    out.extend(struct.pack("<I", len(key_xored)))
    out.extend(key_xored)

    # 2. Metadata block
    if meta is not None:
        meta_plain = NCM_META_JSON_PREFIX + json.dumps(meta, ensure_ascii=False).encode("utf-8")
        meta_enc = aes128_ecb_encrypt_pkcs7(meta_plain, NCM_META_KEY)
        meta_b64 = NCM_META_XOR_PREFIX + base64.b64encode(meta_enc)
        meta_xored = bytes(b ^ 0x63 for b in meta_b64)
        out.extend(struct.pack("<I", len(meta_xored)))
        out.extend(meta_xored)
    else:
        out.extend(struct.pack("<I", 0))

    # 3. CRC32 (4) + flag (1) + image_space (4) + image_size (4) + cover + padding
    image_size = len(cover_bytes)
    image_space = image_size + extra_image_space if extra_image_space > 0 else 0
    out.extend(struct.pack("<I", 0x12345678))
    out.extend(b"\x00")
    out.extend(struct.pack("<I", image_space))
    out.extend(struct.pack("<I", image_size))
    out.extend(cover_bytes)
    if extra_image_space > 0:
        out.extend(b"\x00" * extra_image_space)

    # 4. Audio stream XORed with NCM RC4 keystream
    ks = _build_ncm_keystream(rc4_key)
    out.extend(_xor_audio_with_keystream(raw_audio, ks))
    return bytes(out)


def test_aes128_nist_fips197_vector():
    key = bytes.fromhex("2b7e151628aed2a6abf7158809cf4f3c")
    plaintext = bytes.fromhex("3243f6a8885a308d313198a2e0370734")
    expected = bytes.fromhex("3925841d02dc09fbdc118597196a0b32")
    rk = _expand_key_128(key)
    ciphertext = _aes128_encrypt_block(plaintext, rk)
    assert ciphertext == expected
    assert _aes128_decrypt_block(ciphertext, rk) == plaintext


def test_ncm_decrypt_classic_and_modern_image_space():
    fake_mp3 = b"ID3\x03\x00\x00\x00\x00\x00\x00" + bytes(range(256)) * 5 + b"TAIL"
    meta = {
        "musicId": 123456,
        "musicName": "夜曲钢琴版",
        "artist": [["林海", 1], ["纯音乐", 2]],
        "album": "轻音乐合集",
        "duration": 185000,
        "format": "mp3",
    }

    classic_ncm = _build_synthetic_ncm(fake_mp3, meta=meta, extra_image_space=0)
    dec_classic = decrypt_ncm_bytes(classic_ncm, fallback_name="fallback.ncm")
    assert dec_classic.audio_bytes == fake_mp3
    assert dec_classic.source_format == "mp3"
    assert dec_classic.title == "夜曲钢琴版"
    assert dec_classic.artist == "林海 / 纯音乐"
    assert dec_classic.album == "轻音乐合集"
    assert dec_classic.duration_ms == 185000

    # Modern NetEase client NCM with image_space > image_size padding
    modern_ncm = _build_synthetic_ncm(fake_mp3, meta=meta, extra_image_space=64)
    dec_modern = decrypt_ncm_bytes(modern_ncm, fallback_name="fallback.ncm")
    assert dec_modern.audio_bytes == fake_mp3
    assert dec_modern.title == "夜曲钢琴版"


def test_bgm_library_save_list_rename_stream_and_delete(tmp_path: Path, monkeypatch):
    bgm_dir = tmp_path / "data" / "bgm"
    bgm_lib = tmp_path / "data" / "config" / "bgm-library.json"
    test_settings = Settings(bgm_dir=bgm_dir, bgm_library_file=bgm_lib)
    monkeypatch.setattr("tts_api.routes.bgm.get_settings", lambda: test_settings)

    client = TestClient(create_app())

    # Empty initially
    res = client.get("/v1/bgm")
    assert res.status_code == 200
    assert res.json() == {"clips": []}

    # Reject invalid WAV payload
    bad = client.post(
        "/v1/bgm",
        files={"file": ("broken.wav", b"not-a-wav", "audio/wav")},
        data={"name": "坏文件"},
    )
    assert bad.status_code == 400

    # Save valid trimmed WAV clip
    wav_bytes = _make_wav_bytes(1.5, 16000)
    created = client.post(
        "/v1/bgm",
        files={"file": ("chorus.wav", wav_bytes, "audio/wav")},
        data={
            "name": "温暖钢琴·副歌",
            "source_name": "warm-piano",
            "source_trim_start_seconds": "10.2",
            "source_trim_end_seconds": "11.7",
        },
    )
    assert created.status_code == 201, created.text
    clip = created.json()
    assert clip["name"] == "温暖钢琴·副歌"
    assert clip["source_name"] == "warm-piano"
    assert clip["duration_seconds"] == 1.5
    assert clip["file_size_bytes"] == len(wav_bytes)
    assert Path(clip["file_path"]).is_file()
    assert Path(clip["file_path"]).parent == bgm_dir

    # List returns saved clip
    listed = client.get("/v1/bgm").json()["clips"]
    assert len(listed) == 1
    assert listed[0]["id"] == clip["id"]

    # Stream returns exact WAV bytes
    streamed = client.get(clip["audio_url"])
    assert streamed.status_code == 200
    assert streamed.content == wav_bytes

    # Rename persists
    renamed = client.patch(f"/v1/bgm/{clip['id']}", json={"name": "暖心片头配乐"})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "暖心片头配乐"

    # Delete removes both metadata and file on disk
    deleted = client.delete(f"/v1/bgm/{clip['id']}")
    assert deleted.status_code == 200
    assert not Path(clip["file_path"]).exists()
    assert client.get("/v1/bgm").json() == {"clips": []}


def test_bgm_convert_ncm_endpoint_to_wav_and_mp3(tmp_path: Path, monkeypatch):
    bgm_dir = tmp_path / "data" / "bgm"
    bgm_lib = tmp_path / "data" / "config" / "bgm-library.json"
    ne_sess = tmp_path / "data" / "config" / "netease-session.json"
    test_settings = Settings(
        bgm_dir=bgm_dir,
        bgm_library_file=bgm_lib,
        netease_session_file=ne_sess,
        ffmpeg_path="nonexistent-ffmpeg-ci",
    )
    monkeypatch.setattr("tts_api.routes.bgm.get_settings", lambda: test_settings)

    wav_bytes = _make_wav_bytes(1.0, 24000)
    fake_mp3 = b"ID3\x03\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x00" * 160

    def fake_transcode(source_bytes: bytes, source_ext: str, target_format: str, **_kwargs) -> bytes:
        if source_ext == "mp3" and target_format == "mp3":
            return source_bytes
        if target_format == "wav":
            return wav_bytes
        return fake_mp3

    monkeypatch.setattr("tts_api.routes.bgm.transcode_audio_bytes", fake_transcode)

    ncm_bytes = _build_synthetic_ncm(
        fake_mp3,
        meta={
            "musicName": "晨光微风",
            "artist": [["钢琴诗人", 10]],
            "album": "治愈辑",
            "duration": 1000,
            "format": "mp3",
        },
        extra_image_space=16,
    )

    client = TestClient(create_app())

    # Reject non-NCM file
    bad = client.post(
        "/v1/bgm/convert-ncm",
        files={"file": ("bad.ncm", b"not-an-ncm", "application/octet-stream")},
        data={"output_format": "mp3"},
    )
    assert bad.status_code == 400

    # Convert to MP3 (saved in converted/ folder, lossless passthrough)
    res_mp3 = client.post(
        "/v1/bgm/convert-ncm",
        files={"file": ("test.ncm", ncm_bytes, "application/octet-stream")},
        data={"output_format": "mp3", "save_to_library": "false"},
    )
    assert res_mp3.status_code == 200, res_mp3.text
    body_mp3 = res_mp3.json()
    assert body_mp3["name"] == "晨光微风 - 钢琴诗人"
    assert body_mp3["source_format"] == "mp3"
    assert body_mp3["output_format"] == "mp3"
    assert body_mp3["saved_clip"] is None
    assert Path(body_mp3["file_path"]).is_file()
    assert Path(body_mp3["file_path"]).suffix == ".mp3"
    streamed_mp3 = client.get(body_mp3["audio_url"])
    assert streamed_mp3.status_code == 200
    assert streamed_mp3.content == fake_mp3

    # Convert to WAV AND save directly to library
    res_wav = client.post(
        "/v1/bgm/convert-ncm",
        files={"file": ("test.ncm", ncm_bytes, "application/octet-stream")},
        data={"output_format": "wav", "save_to_library": "true"},
    )
    assert res_wav.status_code == 200, res_wav.text
    body_wav = res_wav.json()
    assert body_wav["output_format"] == "wav"
    assert body_wav["saved_clip"] is not None
    assert body_wav["duration_seconds"] > 0.8
    streamed_wav = client.get(body_wav["audio_url"])
    assert streamed_wav.status_code == 200
    assert streamed_wav.content[:4] == b"RIFF"
    assert streamed_wav.content[8:12] == b"WAVE"
    assert len(client.get("/v1/bgm").json()["clips"]) == 1


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed on PATH")
def test_transcode_audio_bytes_real_ffmpeg():
    wav_bytes = _make_wav_bytes(0.6, 24000)
    mp3_bytes = transcode_audio_bytes(wav_bytes, "wav", "mp3", ffmpeg_path="ffmpeg")
    assert len(mp3_bytes) > 500
    back_wav = transcode_audio_bytes(mp3_bytes, "mp3", "wav", ffmpeg_path="ffmpeg")
    assert back_wav[:4] == b"RIFF" and back_wav[8:12] == b"WAVE"


def test_bgm_online_search_and_download_endpoints(tmp_path: Path, monkeypatch):
    bgm_dir = tmp_path / "data" / "bgm"
    bgm_lib = tmp_path / "data" / "config" / "bgm-library.json"
    ne_sess = tmp_path / "data" / "config" / "netease-session.json"
    test_settings = Settings(
        bgm_dir=bgm_dir,
        bgm_library_file=bgm_lib,
        netease_session_file=ne_sess,
        ffmpeg_path="nonexistent-ffmpeg-ci",
    )
    monkeypatch.setattr("tts_api.routes.bgm.get_settings", lambda: test_settings)

    sample_track = BgmSearchTrack(
        id="BV1test12345",
        source="bilibili",
        title="温柔治愈钢琴曲",
        artist="轻音乐电台",
        album="",
        duration_seconds=154.0,
        cover_url="https://example.com/cover.jpg",
        downloadable=True,
        vip_only=False,
        source_url="https://www.bilibili.com/video/BV1test12345",
        badge="B站配乐",
    )
    monkeypatch.setattr(
        "tts_api.routes.bgm.search_online_bgm",
        lambda q, source="all", limit=12, short_only=True, **kwargs: ([sample_track], []),
    )

    wav_bytes = _make_wav_bytes(1.2, 24000)
    fake_mp3 = b"ID3\x03\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x00" * 160
    monkeypatch.setattr(
        "tts_api.routes.bgm.download_online_audio_bytes",
        lambda source, track_id, **kwargs: (wav_bytes, "wav"),
    )
    monkeypatch.setattr(
        "tts_api.routes.bgm.transcode_audio_bytes",
        lambda source_bytes, source_ext, target_format, **_kwargs: wav_bytes if target_format == "wav" else fake_mp3,
    )

    client = TestClient(create_app())

    # Search
    res_search = client.get("/v1/bgm/search", params={"q": "治愈钢琴", "source": "all"})
    assert res_search.status_code == 200, res_search.text
    search_json = res_search.json()
    assert len(search_json["results"]) == 1
    assert search_json["results"][0]["id"] == "BV1test12345"

    # Download to cache as MP3
    res_dl = client.post(
        "/v1/bgm/download",
        json={
            "source": "bilibili",
            "track_id": "BV1test12345",
            "title": "温柔治愈钢琴曲",
            "artist": "轻音乐电台",
            "output_format": "mp3",
            "save_to_library": False,
        },
    )
    assert res_dl.status_code == 200, res_dl.text
    dl_json = res_dl.json()
    assert dl_json["output_format"] == "mp3"
    assert dl_json["saved_clip"] is None
    assert dl_json["audio_url"].startswith("/v1/bgm/cache/")
    stream_cache = client.get(dl_json["audio_url"])
    assert stream_cache.status_code == 200
    assert len(stream_cache.content) > 500

    # Download directly into saved library as WAV
    res_dl_save = client.post(
        "/v1/bgm/download",
        json={
            "source": "bilibili",
            "track_id": "BV1test12345",
            "title": "温柔治愈钢琴曲",
            "artist": "轻音乐电台",
            "output_format": "wav",
            "save_to_library": True,
        },
    )
    assert res_dl_save.status_code == 200, res_dl_save.text
    assert res_dl_save.json()["saved_clip"] is not None
    assert len(client.get("/v1/bgm").json()["clips"]) == 1

    # Path traversal protection
    assert client.get("/v1/bgm/cache/..secret").status_code == 400
    assert client.get("/v1/bgm/converted/..secret").status_code == 400


def test_netease_qr_login_lifecycle_and_vip_stream_authorization(tmp_path: Path, monkeypatch):
    import httpx
    from tts_api.bgm_search import BgmSearchError, _classify_netease_fee, resolve_netease_stream
    from tts_api.netease_auth import (
        NeteaseAccountInfo,
        load_netease_auth_cookies,
        poll_netease_qr_login,
        start_netease_qr_login,
    )

    bgm_dir = tmp_path / "data" / "bgm"
    bgm_lib = tmp_path / "data" / "config" / "bgm-library.json"
    ne_sess = tmp_path / "data" / "config" / "netease-session.json"
    test_settings = Settings(bgm_dir=bgm_dir, bgm_library_file=bgm_lib, netease_session_file=ne_sess)
    monkeypatch.setattr("tts_api.routes.bgm.get_settings", lambda: test_settings)

    # 1. Fee classification reflects anonymous vs VIP account
    assert _classify_netease_fee(1, netease_logged_in=False, netease_is_vip=False) == (False, True, "网易云·VIP 需登录")
    assert _classify_netease_fee(1, netease_logged_in=True, netease_is_vip=False) == (False, True, "网易云·需黑胶 VIP")
    assert _classify_netease_fee(1, netease_logged_in=True, netease_is_vip=True) == (True, False, "网易云·VIP 授权")

    # 2. Mocked QR start -> pending -> scanned -> confirmed -> encrypted session -> status -> logout
    poll_stage = {"step": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/api/login/qrcode/unikey"):
            return httpx.Response(200, json={"code": 200, "unikey": "unit-test-key-001"})
        if url.endswith("/api/login/qrcode/client/login"):
            poll_stage["step"] += 1
            if poll_stage["step"] == 1:
                return httpx.Response(200, json={"code": 801, "message": "等待扫码"})
            if poll_stage["step"] == 2:
                return httpx.Response(
                    200,
                    json={"code": 802, "nickname": "黑胶测试员", "avatarUrl": "http://p1.music.126.net/avatar.jpg"},
                )
            return httpx.Response(
                200,
                json={"code": 803, "message": "授权登录成功"},
                headers=[
                    ("Set-Cookie", "MUSIC_A_T=dup_a_1; Path=/api; Domain=.music.163.com"),
                    ("Set-Cookie", "MUSIC_A_T=dup_a_2; Path=/; Domain=.163.com"),
                    ("Set-Cookie", "MUSIC_U=secret_music_u_token_abc; Path=/; Domain=.music.163.com; HttpOnly"),
                    ("Set-Cookie", "__csrf=csrf_token_xyz; Path=/; Domain=.music.163.com"),
                ],
            )
        if url.endswith("/api/nuser/account/get"):
            return httpx.Response(
                200,
                json={
                    "code": 200,
                    "account": {"id": 998877, "vipType": 11},
                    "profile": {"userId": 998877, "nickname": "黑胶测试员", "avatarUrl": "http://p1.music.126.net/avatar.jpg", "vipType": 11},
                },
            )
        return httpx.Response(404)

    mock_client = httpx.Client(transport=httpx.MockTransport(handler))
    started = start_netease_qr_login(client=mock_client)
    assert started.qr_image_data_url.startswith("data:image/png;base64,")
    assert "unit-test-key-001" in started.qr_url

    p1 = poll_netease_qr_login(started.session_id, test_settings, client=mock_client)
    assert p1.status == "pending"
    p2 = poll_netease_qr_login(started.session_id, test_settings, client=mock_client)
    assert p2.status == "scanned"
    assert p2.nickname == "黑胶测试员"
    p3 = poll_netease_qr_login(started.session_id, test_settings, client=mock_client)
    assert p3.status == "confirmed"
    assert p3.account is not None and p3.account.is_vip is True

    # Cookie must be encrypted on disk (raw MUSIC_U never written in plaintext)
    raw_disk = ne_sess.read_text(encoding="utf-8")
    assert "secret_music_u_token_abc" not in raw_disk

    loaded = load_netease_auth_cookies(test_settings)
    assert loaded is not None
    assert loaded[0]["MUSIC_U"] == "secret_music_u_token_abc"
    assert loaded[1].is_vip is True

    # Public API status returns safe metadata and logout wipes file
    client = TestClient(create_app())
    st = client.get("/v1/bgm/netease/auth/status")
    assert st.status_code == 200
    assert st.json()["logged_in"] is True
    assert st.json()["is_vip"] is True
    assert "MUSIC_U" not in st.text

    out = client.post("/v1/bgm/netease/auth/logout")
    assert out.status_code == 200
    assert not ne_sess.exists()
    assert client.get("/v1/bgm/netease/auth/status").json()["logged_in"] is False

    # Direct cookie import (used by Electron isolated web login window)
    monkeypatch.setattr(
        "tts_api.netease_auth.fetch_netease_account_profile",
        lambda cookies, **kwargs: NeteaseAccountInfo(
            logged_in=True,
            user_id=777,
            nickname="网页登录VIP",
            avatar_url="https://p1.music.126.net/a.jpg",
            vip_type=11,
            is_vip=True,
        ),
    )
    imp = client.post("/v1/bgm/netease/auth/cookie", json={"cookie": "MUSIC_U=web_window_token_1234567890; __csrf=abc"})
    assert imp.status_code == 200, imp.text
    assert imp.json()["is_vip"] is True
    assert "web_window_token_1234567890" not in ne_sess.read_text(encoding="utf-8")
    client.post("/v1/bgm/netease/auth/logout")

    # 3. Authenticated player/url/v1: lossless FLAC succeeds, 30s trial is cleanly rejected
    def stream_handler(request: httpx.Request) -> httpx.Response:
        body = request.content.decode("utf-8")
        if "111111" in body:
            return httpx.Response(
                200,
                json={"data": [{"id": 111111, "url": "https://cdn.example.com/song.flac", "type": "flac", "freeTrialInfo": None}]},
            )
        return httpx.Response(
            200,
            json={"data": [{"id": 222222, "url": "https://cdn.example.com/trial.mp3", "type": "mp3", "freeTrialInfo": {"start": 0, "end": 30}}]},
        )

    orig_client_cls = httpx.Client
    monkeypatch.setattr(
        "tts_api.bgm_search.httpx.Client",
        lambda *args, **kwargs: orig_client_cls(transport=httpx.MockTransport(stream_handler)),
    )
    desc = resolve_netease_stream("111111", netease_cookies={"MUSIC_U": "vip_tok"}, prefer_lossless=True)
    assert desc.url == "https://cdn.example.com/song.flac"
    assert desc.source_ext == "flac"

    try:
        resolve_netease_stream("222222", netease_cookies={"MUSIC_U": "free_tok"}, prefer_lossless=False)
        assert False, "Expected trial-only track to raise BgmSearchError"
    except BgmSearchError as exc:
        assert "30 秒试听" in str(exc)


def test_bgm_douyin_import_url_dedupe_and_ssrf_guard(tmp_path: Path, monkeypatch):
    bgm_dir = tmp_path / "data" / "bgm"
    bgm_lib = tmp_path / "data" / "config" / "bgm-library.json"
    ne_sess = tmp_path / "data" / "config" / "netease-session.json"
    test_settings = Settings(
        bgm_dir=bgm_dir,
        bgm_library_file=bgm_lib,
        netease_session_file=ne_sess,
        ffmpeg_path="nonexistent-ffmpeg-ci",
    )
    monkeypatch.setattr("tts_api.routes.bgm.get_settings", lambda: test_settings)

    wav_bytes = _make_wav_bytes(1.1, 24000)
    fake_mp3 = b"ID3\x03\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x00" * 160
    dl_calls: list[list[str]] = []

    def fake_download(urls: list[str], *, referer: str):
        dl_calls.append(urls)
        return fake_mp3, "mp3"

    monkeypatch.setattr("tts_api.routes.bgm._download_media_from_urls", fake_download)
    monkeypatch.setattr(
        "tts_api.routes.bgm.transcode_audio_bytes",
        lambda raw, src_ext, tgt_fmt, **_kw: wav_bytes if tgt_fmt == "wav" else raw,
    )

    client = TestClient(create_app())

    # 1. Douyin preview rejects non-Douyin / loopback URLs (SSRF guard)
    assert client.get("/v1/bgm/douyin/preview", params={"url": "http://127.0.0.1:8765/v1/bgm"}).status_code == 400
    assert client.get("/v1/bgm/douyin/preview", params={"url": "https://evil.example.com/a.mp3"}).status_code == 400

    # 2. First import downloads and persists to library
    payload = {
        "url": "https://sf3-cdn-tos.douyinstatic.com/track-001.mp3",
        "backup_urls": ["https://sf6-cdn-tos.douyinstatic.com/track-001.mp3"],
        "title": "温柔落日钢琴",
        "artist": "抖音原声",
        "source_key": "douyin:music:7311223344",
        "source_label": "抖音·收藏音乐",
        "output_format": "mp3",
        "save_to_library": True,
        "dedupe_by_source": True,
    }
    r1 = client.post("/v1/bgm/import-url", json=payload)
    assert r1.status_code == 200, r1.text
    j1 = r1.json()
    assert j1["saved_clip"] is not None
    assert j1["saved_clip"]["source_name"] == "douyin:music:7311223344"
    assert len(dl_calls) == 1

    # 3. Second import with same source_key deduplicates without re-downloading
    r2 = client.post("/v1/bgm/import-url", json=payload)
    assert r2.status_code == 200, r2.text
    j2 = r2.json()
    assert j2["saved_clip"]["id"] == j1["saved_clip"]["id"]
    assert len(dl_calls) == 1
    assert len(client.get("/v1/bgm").json()["clips"]) == 1

    # 4. SSRF check on real _validate_public_media_url
    from tts_api.routes.bgm import _validate_public_media_url
    for bad_url in ["http://127.0.0.1/x.mp3", "http://192.168.1.1/x.mp3", "http://localhost/x.mp3", "file:///c:/windows/win.ini"]:
        try:
            _validate_public_media_url(bad_url)
            assert False, f"Expected SSRF rejection for {bad_url}"
        except Exception:
            pass


def test_bgm_library_metadata_batch_delete_and_zip_backup_restore(tmp_path: Path, monkeypatch):
    import zipfile

    bgm_dir = tmp_path / "data" / "bgm"
    bgm_lib = tmp_path / "data" / "config" / "bgm-library.json"
    ne_sess = tmp_path / "data" / "config" / "netease-session.json"
    test_settings = Settings(
        bgm_dir=bgm_dir,
        bgm_library_file=bgm_lib,
        netease_session_file=ne_sess,
        ffmpeg_path="nonexistent-ffmpeg-ci",
    )
    monkeypatch.setattr("tts_api.routes.bgm.get_settings", lambda: test_settings)

    client = TestClient(create_app())
    wav_a = _make_wav_bytes(1.2, 24000)
    wav_b = _make_wav_bytes(2.0, 24000)

    # 1. Save two clips with metadata & inferred/explicit source types
    r_a = client.post(
        "/v1/bgm",
        data={
            "name": "清晨钢琴曲",
            "source_name": "douyin:music:1001",
            "duration_seconds": "1.2",
            "favorite": "true",
            "tags": '["治愈", "口播铺底", "治愈"]',
            "note": "开场 10 秒进主旋律",
        },
        files={"file": ("piano.wav", wav_a, "audio/wav")},
    )
    assert r_a.status_code == 201, r_a.text
    clip_a = r_a.json()
    assert clip_a["source_type"] == "douyin"
    assert clip_a["favorite"] is True
    assert clip_a["tags"] == ["治愈", "口播铺底"]
    assert clip_a["note"] == "开场 10 秒进主旋律"
    assert len(clip_a["sha256"]) == 64

    r_b = client.post(
        "/v1/bgm",
        data={
            "name": "夜景氛围",
            "source_name": "night.mp3",
            "source_type": "local",
            "duration_seconds": "2.0",
        },
        files={"file": ("night.wav", wav_b, "audio/wav")},
    )
    assert r_b.status_code == 201, r_b.text
    clip_b = r_b.json()

    # 2. Update metadata (rename + favorite + tags + note) via PATCH
    patch = client.patch(
        f"/v1/bgm/{clip_b['id']}",
        json={"name": "深夜电台氛围", "favorite": True, "tags": ["电影氛围", "治愈"], "note": "适合尾声"},
    )
    assert patch.status_code == 200, patch.text
    patched = patch.json()
    assert patched["name"] == "深夜电台氛围"
    assert patched["favorite"] is True
    assert patched["tags"] == ["电影氛围", "治愈"]
    assert patched["note"] == "适合尾声"

    # 3. Library info summary reflects stats & tags
    info = client.get("/v1/bgm/library/info")
    assert info.status_code == 200
    info_json = info.json()
    assert info_json["clip_count"] == 2
    assert info_json["favorite_count"] == 2
    assert info_json["source_counts"]["douyin"] == 1
    assert set(info_json["all_tags"]) == {"治愈", "口播铺底", "电影氛围"}

    # 4. Export full library ZIP backup and download via HTTP endpoint
    exp = client.post("/v1/bgm/backup/export", json={})
    assert exp.status_code == 200, exp.text
    exp_json = exp.json()
    assert exp_json["clip_count"] == 2
    backup_zip_path = Path(exp_json["export_path"])
    assert backup_zip_path.is_file()

    dl = client.get(exp_json["download_url"])
    assert dl.status_code == 200
    assert dl.content[:2] == b"PK"

    # Path traversal blocked on backup download
    assert client.get("/v1/bgm/backup/download/..%5Csecret.zip").status_code == 400

    # 5. Re-importing with duplicate_strategy="skip" skips both existing clips cleanly
    imp_skip = client.post(
        "/v1/bgm/backup/import",
        json={"package_path": str(backup_zip_path), "duplicate_strategy": "skip"},
    )
    assert imp_skip.status_code == 200, imp_skip.text
    assert imp_skip.json()["imported_count"] == 0
    assert imp_skip.json()["skipped_count"] == 2

    # 6. Modify local clip A, then restore with "overwrite" to verify metadata restoration
    client.patch(f"/v1/bgm/{clip_a['id']}", json={"name": "临时改坏的名字", "favorite": False, "tags": []})
    imp_ow = client.post(
        "/v1/bgm/backup/import",
        json={"package_path": str(backup_zip_path), "duplicate_strategy": "overwrite"},
    )
    assert imp_ow.status_code == 200, imp_ow.text
    assert imp_ow.json()["updated_count"] == 2
    after_ow = {c["id"]: c for c in client.get("/v1/bgm").json()["clips"]}
    assert after_ow[clip_a["id"]]["name"] == "清晨钢琴曲"
    assert after_ow[clip_a["id"]]["favorite"] is True
    assert after_ow[clip_a["id"]]["tags"] == ["治愈", "口播铺底"]

    # 7. Batch delete everything, then restore from backup via multipart upload endpoint
    bd = client.post("/v1/bgm/batch-delete", json={"clip_ids": [clip_a["id"], clip_b["id"]]})
    assert bd.status_code == 200
    assert bd.json()["deleted_count"] == 2
    assert client.get("/v1/bgm").json()["clips"] == []

    imp_up = client.post(
        "/v1/bgm/backup/import-upload",
        data={"duplicate_strategy": "skip"},
        files={"file": (backup_zip_path.name, backup_zip_path.read_bytes(), "application/zip")},
    )
    assert imp_up.status_code == 200, imp_up.text
    assert imp_up.json()["imported_count"] == 2
    restored = client.get("/v1/bgm").json()["clips"]
    assert len(restored) == 2
    assert {c["name"] for c in restored} == {"清晨钢琴曲", "深夜电台氛围"}

    # 8. Tampered SHA-256 backup is rejected with 422
    tampered_zip = tmp_path / "tampered.zip"
    with zipfile.ZipFile(backup_zip_path, "r") as zin, zipfile.ZipFile(tampered_zip, "w") as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename.startswith("audio/"):
                data = data[:-4] + b"\x12\x34\x56\x78"
            zout.writestr(item, data)
    bad_imp = client.post(
        "/v1/bgm/backup/import",
        json={"package_path": str(tampered_zip), "duplicate_strategy": "keep_both"},
    )
    assert bad_imp.status_code == 422
    assert "校验失败" in bad_imp.json()["detail"]



