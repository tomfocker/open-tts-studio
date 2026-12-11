from __future__ import annotations

import base64
from dataclasses import dataclass
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
from typing import Literal

import numpy as np


NCM_MAGIC = b"CTENFDAM"
NCM_CORE_KEY = bytes.fromhex("687a4852416d736f356b496e62617857")
NCM_META_KEY = bytes.fromhex("2331346c6a6b5f215c5d2630553c2728")
NCM_KEY_PREFIX = b"neteasecloudmusic"
NCM_META_XOR_PREFIX = b"163 key(Don't modify):"
NCM_META_JSON_PREFIX = b"music:"

AudioTargetFormat = Literal["mp3", "wav"]


# ---------------------------------------------------------------------------
# Pure-Python FIPS-197 AES-128-ECB (only decrypts tiny ~1 KB NCM header blocks
# so zero external crypto dependencies are needed in packaged Windows builds).
# ---------------------------------------------------------------------------

_SBOX: tuple[int, ...] = (
    0x63, 0x7C, 0x77, 0x7B, 0xF2, 0x6B, 0x6F, 0xC5, 0x30, 0x01, 0x67, 0x2B, 0xFE, 0xD7, 0xAB, 0x76,
    0xCA, 0x82, 0xC9, 0x7D, 0xFA, 0x59, 0x47, 0xF0, 0xAD, 0xD4, 0xA2, 0xAF, 0x9C, 0xA4, 0x72, 0xC0,
    0xB7, 0xFD, 0x93, 0x26, 0x36, 0x3F, 0xF7, 0xCC, 0x34, 0xA5, 0xE5, 0xF1, 0x71, 0xD8, 0x31, 0x15,
    0x04, 0xC7, 0x23, 0xC3, 0x18, 0x96, 0x05, 0x9A, 0x07, 0x12, 0x80, 0xE2, 0xEB, 0x27, 0xB2, 0x75,
    0x09, 0x83, 0x2C, 0x1A, 0x1B, 0x6E, 0x5A, 0xA0, 0x52, 0x3B, 0xD6, 0xB3, 0x29, 0xE3, 0x2F, 0x84,
    0x53, 0xD1, 0x00, 0xED, 0x20, 0xFC, 0xB1, 0x5B, 0x6A, 0xCB, 0xBE, 0x39, 0x4A, 0x4C, 0x58, 0xCF,
    0xD0, 0xEF, 0xAA, 0xFB, 0x43, 0x4D, 0x33, 0x85, 0x45, 0xF9, 0x02, 0x7F, 0x50, 0x3C, 0x9F, 0xA8,
    0x51, 0xA3, 0x40, 0x8F, 0x92, 0x9D, 0x38, 0xF5, 0xBC, 0xB6, 0xDA, 0x21, 0x10, 0xFF, 0xF3, 0xD2,
    0xCD, 0x0C, 0x13, 0xEC, 0x5F, 0x97, 0x44, 0x17, 0xC4, 0xA7, 0x7E, 0x3D, 0x64, 0x5D, 0x19, 0x73,
    0x60, 0x81, 0x4F, 0xDC, 0x22, 0x2A, 0x90, 0x88, 0x46, 0xEE, 0xB8, 0x14, 0xDE, 0x5E, 0x0B, 0xDB,
    0xE0, 0x32, 0x3A, 0x0A, 0x49, 0x06, 0x24, 0x5C, 0xC2, 0xD3, 0xAC, 0x62, 0x91, 0x95, 0xE4, 0x79,
    0xE7, 0xC8, 0x37, 0x6D, 0x8D, 0xD5, 0x4E, 0xA9, 0x6C, 0x56, 0xF4, 0xEA, 0x65, 0x7A, 0xAE, 0x08,
    0xBA, 0x78, 0x25, 0x2E, 0x1C, 0xA6, 0xB4, 0xC6, 0xE8, 0xDD, 0x74, 0x1F, 0x4B, 0xBD, 0x8B, 0x8A,
    0x70, 0x3E, 0xB5, 0x66, 0x48, 0x03, 0xF6, 0x0E, 0x61, 0x35, 0x57, 0xB9, 0x86, 0xC1, 0x1D, 0x9E,
    0xE1, 0xF8, 0x98, 0x11, 0x69, 0xD9, 0x8E, 0x94, 0x9B, 0x1E, 0x87, 0xE9, 0xCE, 0x55, 0x28, 0xDF,
    0x8C, 0xA1, 0x89, 0x0D, 0xBF, 0xE6, 0x42, 0x68, 0x41, 0x99, 0x2D, 0x0F, 0xB0, 0x54, 0xBB, 0x16,
)

_INV_SBOX: tuple[int, ...] = tuple(
    idx for _, idx in sorted((val, i) for i, val in enumerate(_SBOX))
)

_RCON: tuple[int, ...] = (0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36)


def _xtime(a: int) -> int:
    return ((a << 1) ^ 0x1B) & 0xFF if (a & 0x80) else (a << 1)


def _gmul(a: int, b: int) -> int:
    p = 0
    for _ in range(8):
        if b & 1:
            p ^= a
        a = _xtime(a)
        b >>= 1
    return p


def _expand_key_128(key: bytes) -> list[list[int]]:
    if len(key) != 16:
        raise ValueError("AES-128 key must be exactly 16 bytes")
    words: list[list[int]] = [list(key[i : i + 4]) for i in range(0, 16, 4)]
    for i in range(4, 44):
        temp = words[i - 1][:]
        if i % 4 == 0:
            temp = [_SBOX[b] for b in temp[1:] + temp[:1]]
            temp[0] ^= _RCON[i // 4]
        prev = words[i - 4]
        words.append([prev[j] ^ temp[j] for j in range(4)])
    round_keys: list[list[int]] = []
    for r in range(11):
        rk: list[int] = []
        for c in range(4):
            rk.extend(words[r * 4 + c])
        round_keys.append(rk)
    return round_keys


def _aes128_encrypt_block(block: bytes, round_keys: list[list[int]]) -> bytes:
    s = [block[i] ^ round_keys[0][i] for i in range(16)]
    for r in range(1, 11):
        # SubBytes
        s = [_SBOX[b] for b in s]
        # ShiftRows (column-major state)
        s = [
            s[0], s[5], s[10], s[15],
            s[4], s[9], s[14], s[3],
            s[8], s[13], s[2], s[7],
            s[12], s[1], s[6], s[11],
        ]
        # MixColumns (all rounds except final)
        if r < 10:
            ns = [0] * 16
            for c in range(4):
                o = c * 4
                a0, a1, a2, a3 = s[o], s[o + 1], s[o + 2], s[o + 3]
                ns[o] = _gmul(a0, 2) ^ _gmul(a1, 3) ^ a2 ^ a3
                ns[o + 1] = a0 ^ _gmul(a1, 2) ^ _gmul(a2, 3) ^ a3
                ns[o + 2] = a0 ^ a1 ^ _gmul(a2, 2) ^ _gmul(a3, 3)
                ns[o + 3] = _gmul(a0, 3) ^ a1 ^ a2 ^ _gmul(a3, 2)
            s = ns
        rk = round_keys[r]
        s = [s[i] ^ rk[i] for i in range(16)]
    return bytes(s)


def _aes128_decrypt_block(block: bytes, round_keys: list[list[int]]) -> bytes:
    s = [block[i] ^ round_keys[10][i] for i in range(16)]
    for r in range(9, -1, -1):
        # InvShiftRows (column-major state)
        s = [
            s[0], s[13], s[10], s[7],
            s[4], s[1], s[14], s[11],
            s[8], s[5], s[2], s[15],
            s[12], s[9], s[6], s[3],
        ]
        # InvSubBytes
        s = [_INV_SBOX[b] for b in s]
        # AddRoundKey
        rk = round_keys[r]
        s = [s[i] ^ rk[i] for i in range(16)]
        # InvMixColumns (all rounds except final r == 0)
        if r > 0:
            ns = [0] * 16
            for c in range(4):
                o = c * 4
                a0, a1, a2, a3 = s[o], s[o + 1], s[o + 2], s[o + 3]
                ns[o] = _gmul(a0, 0x0E) ^ _gmul(a1, 0x0B) ^ _gmul(a2, 0x0D) ^ _gmul(a3, 0x09)
                ns[o + 1] = _gmul(a0, 0x09) ^ _gmul(a1, 0x0E) ^ _gmul(a2, 0x0B) ^ _gmul(a3, 0x0D)
                ns[o + 2] = _gmul(a0, 0x0D) ^ _gmul(a1, 0x09) ^ _gmul(a2, 0x0E) ^ _gmul(a3, 0x0B)
                ns[o + 3] = _gmul(a0, 0x0B) ^ _gmul(a1, 0x0D) ^ _gmul(a2, 0x09) ^ _gmul(a3, 0x0E)
            s = ns
    return bytes(s)


def aes128_ecb_encrypt_pkcs7(plaintext: bytes, key: bytes) -> bytes:
    """Encrypt bytes with AES-128-ECB and PKCS#7 padding (useful for tests)."""
    round_keys = _expand_key_128(key)
    pad_len = 16 - (len(plaintext) % 16)
    padded = plaintext + bytes([pad_len] * pad_len)
    out = bytearray()
    for i in range(0, len(padded), 16):
        out.extend(_aes128_encrypt_block(padded[i : i + 16], round_keys))
    return bytes(out)


def aes128_ecb_decrypt_pkcs7(ciphertext: bytes, key: bytes) -> bytes:
    """Decrypt AES-128-ECB ciphertext and strip PKCS#7 padding."""
    if not ciphertext or len(ciphertext) % 16 != 0:
        raise ValueError("AES-128-ECB 密文长度无效")
    round_keys = _expand_key_128(key)
    out = bytearray()
    for i in range(0, len(ciphertext), 16):
        out.extend(_aes128_decrypt_block(ciphertext[i : i + 16], round_keys))
    pad_len = out[-1]
    if pad_len < 1 or pad_len > 16 or any(b != pad_len for b in out[-pad_len:]):
        raise ValueError("NCM 数据解密失败（PKCS#7 校验不通过）")
    return bytes(out[:-pad_len])


# ---------------------------------------------------------------------------
# NCM Decryption
# ---------------------------------------------------------------------------

class NcmDecodeError(ValueError):
    """Raised when an input payload is not a valid or supported .ncm file."""


@dataclass(frozen=True)
class NcmDecodedAudio:
    audio_bytes: bytes
    source_format: str  # "mp3" | "flac"
    title: str
    artist: str
    album: str
    duration_ms: int
    metadata: dict


def _build_ncm_keystream(rc4_key: bytes) -> bytes:
    if not rc4_key:
        raise NcmDecodeError("NCM 文件密钥区为空。")
    box = list(range(256))
    j = 0
    key_len = len(rc4_key)
    for i in range(256):
        j = (j + box[i] + rc4_key[i % key_len]) & 0xFF
        box[i], box[j] = box[j], box[i]
    stream = bytearray(256)
    for k in range(256):
        idx = (k + 1) & 0xFF
        a = box[idx]
        b = box[(a + idx) & 0xFF]
        stream[k] = box[(a + b) & 0xFF]
    return bytes(stream)


def _xor_audio_with_keystream(encrypted: bytes, keystream: bytes) -> bytes:
    if not encrypted:
        return b""
    ks = np.frombuffer(keystream, dtype=np.uint8)
    data = np.frombuffer(encrypted, dtype=np.uint8)
    full_blocks = (len(data) // 256) * 256
    out = np.empty_like(data)
    if full_blocks:
        out[:full_blocks] = np.bitwise_xor(data[:full_blocks].reshape(-1, 256), ks).ravel()
    rem = len(data) - full_blocks
    if rem:
        out[full_blocks:] = np.bitwise_xor(data[full_blocks:], ks[:rem])
    return out.tobytes()


def _detect_audio_format(audio_bytes: bytes, meta_format: str | None) -> str:
    if len(audio_bytes) >= 4 and audio_bytes[:4] == b"fLaC":
        return "flac"
    if len(audio_bytes) >= 3 and audio_bytes[:3] == b"ID3":
        return "mp3"
    if len(audio_bytes) >= 2 and audio_bytes[0] == 0xFF and (audio_bytes[1] & 0xE0) == 0xE0:
        return "mp3"
    if len(audio_bytes) >= 12 and audio_bytes[:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE":
        return "wav"
    normalized = (meta_format or "").strip().lower()
    if normalized in {"mp3", "flac", "wav"}:
        return normalized
    return "mp3"


def _extract_artists(meta: dict) -> str:
    raw_artists = meta.get("artist")
    if not isinstance(raw_artists, list):
        return ""
    names: list[str] = []
    for entry in raw_artists:
        if isinstance(entry, list) and entry and isinstance(entry[0], str):
            name = entry[0].strip()
            if name:
                names.append(name)
        elif isinstance(entry, str) and entry.strip():
            names.append(entry.strip())
    return " / ".join(names)


def decrypt_ncm_bytes(raw: bytes, fallback_name: str = "") -> NcmDecodedAudio:
    """Decrypt NetEase Cloud Music .ncm binary payload to raw audio bytes + metadata."""
    total = len(raw)
    if total < 32 or raw[:8] != NCM_MAGIC:
        raise NcmDecodeError("不是有效的网易云 .ncm 文件（文件头不匹配）。")

    pos = 10  # 8-byte magic + 2-byte gap

    # 1. Encrypted RC4 key block
    if pos + 4 > total:
        raise NcmDecodeError("NCM 文件结构损坏（缺少密钥长度）。")
    (key_len,) = struct.unpack_from("<I", raw, pos)
    pos += 4
    if key_len == 0 or pos + key_len > total:
        raise NcmDecodeError("NCM 文件结构损坏（密钥块越界）。")

    key_enc = bytes(b ^ 0x64 for b in raw[pos : pos + key_len])
    pos += key_len
    try:
        key_plain = aes128_ecb_decrypt_pkcs7(key_enc, NCM_CORE_KEY)
    except ValueError as exc:
        raise NcmDecodeError(f"NCM 密钥解密失败：{exc}") from exc

    if not key_plain.startswith(NCM_KEY_PREFIX):
        raise NcmDecodeError("NCM 密钥前缀校验失败。")
    rc4_key = key_plain[len(NCM_KEY_PREFIX) :]

    # 2. Encrypted metadata JSON block
    if pos + 4 > total:
        raise NcmDecodeError("NCM 文件结构损坏（缺少元数据长度）。")
    (meta_len,) = struct.unpack_from("<I", raw, pos)
    pos += 4
    if pos + meta_len > total:
        raise NcmDecodeError("NCM 文件结构损坏（元数据块越界）。")

    meta: dict = {}
    if meta_len > 0:
        meta_xored = bytes(b ^ 0x63 for b in raw[pos : pos + meta_len])
        pos += meta_len
        if meta_xored.startswith(NCM_META_XOR_PREFIX):
            b64_payload = meta_xored[len(NCM_META_XOR_PREFIX) :]
            try:
                meta_enc = base64.b64decode(b64_payload)
                meta_plain = aes128_ecb_decrypt_pkcs7(meta_enc, NCM_META_KEY)
                if meta_plain.startswith(NCM_META_JSON_PREFIX):
                    meta = json.loads(meta_plain[len(NCM_META_JSON_PREFIX) :].decode("utf-8", errors="replace"))
            except (ValueError, json.JSONDecodeError):
                # Metadata is optional for playback; tolerate corrupt metadata if audio decrypts cleanly.
                meta = {}

    # 3. CRC32 (4B) + flag (1B) + image_space (4B) + image_size (4B) + cover data
    if pos + 13 > total:
        raise NcmDecodeError("NCM 文件结构损坏（缺少封面帧信息）。")
    pos += 4  # crc32
    pos += 1  # gap/version flag
    (image_space,) = struct.unpack_from("<I", raw, pos)
    pos += 4
    (image_size,) = struct.unpack_from("<I", raw, pos)
    pos += 4

    remaining = total - pos
    if image_space >= image_size and image_space <= remaining:
        skip_bytes = image_space
    elif image_size <= remaining:
        skip_bytes = image_size
    else:
        raise NcmDecodeError("NCM 文件结构损坏（封面数据越界）。")
    pos += skip_bytes

    encrypted_audio = raw[pos:]
    if not encrypted_audio:
        raise NcmDecodeError("NCM 文件中未包含有效的音频数据。")

    keystream = _build_ncm_keystream(rc4_key)
    audio_bytes = _xor_audio_with_keystream(encrypted_audio, keystream)
    source_format = _detect_audio_format(audio_bytes, meta.get("format") if isinstance(meta, dict) else None)

    title = str(meta.get("musicName") or "").strip() if isinstance(meta, dict) else ""
    if not title:
        title = Path(fallback_name).stem.strip() or "未命名音乐"
    artist = _extract_artists(meta) if isinstance(meta, dict) else ""
    album = str(meta.get("album") or "").strip() if isinstance(meta, dict) else ""
    try:
        duration_ms = max(0, int(meta.get("duration") or 0)) if isinstance(meta, dict) else 0
    except (TypeError, ValueError):
        duration_ms = 0

    return NcmDecodedAudio(
        audio_bytes=audio_bytes,
        source_format=source_format,
        title=title,
        artist=artist,
        album=album,
        duration_ms=duration_ms,
        metadata=meta if isinstance(meta, dict) else {},
    )


def transcode_audio_bytes(
    source_bytes: bytes,
    source_ext: str,
    target_format: AudioTargetFormat,
    ffmpeg_path: str = "ffmpeg",
    *,
    title: str = "",
    artist: str = "",
    album: str = "",
) -> bytes:
    """Convert raw audio bytes to MP3 (320kbps) or PCM16 WAV via FFmpeg.

    If the source is already MP3 and target_format is ``mp3``, returns the
    original bytes directly without lossy re-encoding.
    """
    src_ext = source_ext.lower().lstrip(".")
    tgt_fmt = target_format.lower().lstrip(".")
    if tgt_fmt not in {"mp3", "wav"}:
        raise ValueError(f"不支持的目标输出格式：{target_format}")

    if src_ext == "mp3" and tgt_fmt == "mp3":
        return source_bytes
    if (
        src_ext == "wav"
        and tgt_fmt == "wav"
        and len(source_bytes) >= 12
        and source_bytes[:4] == b"RIFF"
        and source_bytes[8:12] == b"WAVE"
    ):
        return source_bytes

    with tempfile.TemporaryDirectory(prefix="opentts-bgm-conv-") as tmp_dir:
        src_path = Path(tmp_dir) / f"input.{src_ext or 'bin'}"
        dst_path = Path(tmp_dir) / f"output.{tgt_fmt}"
        src_path.write_bytes(source_bytes)

        cmd: list[str] = [ffmpeg_path, "-y", "-nostdin", "-v", "error", "-i", str(src_path), "-vn", "-map", "0:a:0"]
        if tgt_fmt == "wav":
            cmd.extend(["-map_metadata", "-1", "-c:a", "pcm_s16le"])
        else:
            cmd.extend(["-c:a", "libmp3lame", "-b:a", "320k"])
            if title:
                cmd.extend(["-metadata", f"title={title}"])
            if artist:
                cmd.extend(["-metadata", f"artist={artist}"])
            if album:
                cmd.extend(["-metadata", f"album={album}"])
        cmd.append(str(dst_path))

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        try:
            completed = subprocess.run(
                cmd,
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=180,
                creationflags=creationflags,
            )
        except FileNotFoundError as exc:
            raise RuntimeError(f"未找到 FFmpeg 可执行文件：{ffmpeg_path}") from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("音频格式转换超时，请检查文件是否过大或损坏。") from exc

        if completed.returncode != 0 or not dst_path.is_file() or dst_path.stat().st_size == 0:
            err = (completed.stderr or "").strip().splitlines()
            detail = err[-1] if err else f"FFmpeg 退出码 {completed.returncode}"
            raise RuntimeError(f"音频转换为 {tgt_fmt.upper()} 失败：{detail}")

        return dst_path.read_bytes()
