"""Unified Voice + BGM mixing engine with automatic speech-triggered ducking.

Supports two execution paths:
1. FFmpeg path (preferred when FFmpeg is available): supports WAV and MP3 output,
   looping, trim range, fade-in/out, and sidechain compression ducking.
2. Pure-NumPy WAV fallback: activates automatically when FFmpeg is unavailable
   (e.g. minimal CI environments) so WAV mixing & envelope ducking remain 100%
   functional and verifiable without external binaries.
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
import shutil
import subprocess
from typing import Literal
import wave

import numpy as np

from tts_api.audio import create_output_path, probe_audio_metadata
from tts_api.batch_audio import _float_to_pcm16_bytes, _resample_linear, load_mono_audio
from tts_api.config import Settings


_SUBPROCESS_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
_MIX_FFMPEG_TIMEOUT_SECONDS = 300


def resolve_bgm_clip_record(bgm_clip_id: str, settings: Settings) -> dict:
    """Resolve a saved BGM clip record safely from the managed BGM library."""
    clip_id = (bgm_clip_id or "").strip()
    if not clip_id:
        raise ValueError("未指定配乐 ID。")
    index_path = settings.bgm_library_file
    if not index_path.is_file():
        raise FileNotFoundError(f"配乐库为空，找不到配乐：{clip_id}")
    try:
        payload = json.loads(index_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError("无法读取配乐库索引。") from exc
    if isinstance(payload, dict):
        records = payload.get("clips", [])
    elif isinstance(payload, list):
        records = payload
    else:
        records = []
    for item in records:
        if isinstance(item, dict) and str(item.get("id") or "") == clip_id:
            file_path = Path(str(item.get("file_path") or ""))
            if not file_path.is_file():
                raise FileNotFoundError(f"配乐音频文件已不存在：{item.get('name') or clip_id}")
            return item
    raise FileNotFoundError(f"配乐库中不存在指定配乐：{clip_id}")


def resolve_voice_audio_source(
    settings: Settings,
    *,
    voice_audio_url: str | None = None,
    voice_file_path: str | None = None,
) -> Path:
    """Resolve a voice audio source from /outputs/ URL or an existing local file path."""
    if voice_audio_url and voice_audio_url.strip():
        raw_url = voice_audio_url.strip()
        if raw_url.startswith("/outputs/"):
            rel = raw_url.removeprefix("/outputs/").lstrip("/\\")
            candidate = (settings.output_dir / rel).resolve()
            root = settings.output_dir.resolve()
            if root != candidate and root not in candidate.parents:
                raise ValueError("不允许越界访问输出目录之外的文件。")
            if not candidate.is_file():
                raise FileNotFoundError(f"找不到人声音频文件：{raw_url}")
            return candidate
    if voice_file_path and voice_file_path.strip():
        candidate = Path(voice_file_path.strip()).resolve()
        if not candidate.is_file():
            raise FileNotFoundError(f"找不到人声音频文件：{candidate.name}")
        return candidate
    raise ValueError("请提供有效的人声音频 URL（/outputs/...）或本地文件路径。")


def _db_to_linear(db: float) -> float:
    return float(10.0 ** (db / 20.0))


def _compute_ducking_envelope(
    voice: np.ndarray,
    sample_rate: int,
    *,
    ducking_db: float,
    threshold: float = 0.02,
    attack_ms: float = 35.0,
    release_ms: float = 260.0,
) -> np.ndarray:
    """Compute a smooth per-sample BGM gain multiplier that ducks during speech."""
    n = voice.size
    if n == 0 or ducking_db <= 0.0:
        return np.ones(n, dtype=np.float32)

    duck_gain = _db_to_linear(-abs(ducking_db))
    # Compute 20ms block RMS to avoid sample-level jitter
    block = max(1, int(round(sample_rate * 0.02)))
    num_blocks = (n + block - 1) // block
    padded = np.zeros(num_blocks * block, dtype=np.float32)
    padded[:n] = voice
    rms = np.sqrt(np.mean(padded.reshape(num_blocks, block) ** 2, axis=1))
    speech_active = (rms >= threshold).astype(np.float32)

    # Smooth attack/release at block rate (~50 Hz)
    attack_alpha = 1.0 - math.exp(-20.0 / max(5.0, attack_ms))
    release_alpha = 1.0 - math.exp(-20.0 / max(20.0, release_ms))
    env = np.empty(num_blocks, dtype=np.float32)
    cur = 0.0
    for i in range(num_blocks):
        target = float(speech_active[i])
        alpha = attack_alpha if target > cur else release_alpha
        cur += (target - cur) * alpha
        env[i] = cur

    gains_block = 1.0 - env * (1.0 - duck_gain)
    # Upsample block gains linearly to sample rate
    block_centers = (np.arange(num_blocks, dtype=np.float32) + 0.5) * block
    sample_pos = np.arange(n, dtype=np.float32)
    gains = np.interp(sample_pos, block_centers, gains_block).astype(np.float32)
    return gains


def _mix_numpy_wav(
    voice_path: Path,
    bgm_path: Path,
    output_path: Path,
    settings: Settings,
    *,
    bgm_volume_db: float,
    voice_gain_db: float,
    ducking_enabled: bool,
    ducking_db: float,
    fade_in_ms: int,
    fade_out_ms: int,
    bgm_trim_start_seconds: float | None,
    bgm_trim_end_seconds: float | None,
    loop_bgm: bool,
) -> tuple[int, float]:
    voice_samples, target_sr = load_mono_audio(voice_path, target_sr=None, ffmpeg_path=settings.ffmpeg_path)
    if voice_samples.size == 0:
        raise ValueError("人声音频为空，无法混音。")
    target_sr = max(16000, min(48000, int(target_sr or 24000)))

    bgm_samples, bgm_sr = load_mono_audio(bgm_path, target_sr=target_sr, ffmpeg_path=settings.ffmpeg_path)
    if bgm_samples.size == 0:
        raise ValueError("背景音乐音频为空，无法混音。")
    if bgm_sr != target_sr:
        bgm_samples = _resample_linear(bgm_samples, bgm_sr, target_sr)

    # Optional trim slice on BGM
    start_idx = max(0, int(round((bgm_trim_start_seconds or 0.0) * target_sr)))
    end_idx = (
        min(bgm_samples.size, int(round(bgm_trim_end_seconds * target_sr)))
        if bgm_trim_end_seconds is not None and bgm_trim_end_seconds > (bgm_trim_start_seconds or 0.0)
        else bgm_samples.size
    )
    if start_idx < end_idx:
        bgm_slice = bgm_samples[start_idx:end_idx]
    else:
        bgm_slice = bgm_samples
    if bgm_slice.size == 0:
        bgm_slice = bgm_samples

    total_n = voice_samples.size
    if bgm_slice.size < total_n:
        if loop_bgm:
            reps = (total_n + bgm_slice.size - 1) // bgm_slice.size
            bgm_track = np.tile(bgm_slice, reps)[:total_n].astype(np.float32, copy=True)
        else:
            bgm_track = np.zeros(total_n, dtype=np.float32)
            bgm_track[: bgm_slice.size] = bgm_slice
    else:
        bgm_track = bgm_slice[:total_n].astype(np.float32, copy=True)

    # Apply base BGM volume & fade in/out
    bgm_track *= _db_to_linear(bgm_volume_db)
    fi = min(total_n, max(0, int(round(target_sr * (fade_in_ms / 1000.0)))))
    if fi > 1:
        bgm_track[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
    fo = min(total_n, max(0, int(round(target_sr * (fade_out_ms / 1000.0)))))
    if fo > 1:
        bgm_track[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)

    if ducking_enabled and ducking_db > 0.0:
        duck_curve = _compute_ducking_envelope(voice_samples, target_sr, ducking_db=ducking_db)
        bgm_track *= duck_curve

    voice_scaled = voice_samples * _db_to_linear(voice_gain_db)
    mixed = voice_scaled + bgm_track
    peak = float(np.max(np.abs(mixed))) if mixed.size else 0.0
    if peak > 0.96:
        mixed = np.tanh(mixed / peak * 1.15) * 0.95

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f"{output_path.name}.mix-tmp.wav")
    try:
        with wave.open(str(tmp_path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(target_sr)
            wf.writeframes(_float_to_pcm16_bytes(mixed))
        os.replace(tmp_path, output_path)
    finally:
        tmp_path.unlink(missing_ok=True)

    duration_seconds = round(float(total_n) / float(target_sr), 3)
    return target_sr, duration_seconds


def _has_working_ffmpeg(ffmpeg_path: str) -> bool:
    if not ffmpeg_path:
        return False
    if Path(ffmpeg_path).is_file():
        return True
    return shutil.which(ffmpeg_path) is not None


def _mix_ffmpeg(
    voice_path: Path,
    bgm_path: Path,
    output_path: Path,
    settings: Settings,
    *,
    output_format: Literal["wav", "mp3"],
    bgm_volume_db: float,
    voice_gain_db: float,
    ducking_enabled: bool,
    ducking_db: float,
    fade_in_ms: int,
    fade_out_ms: int,
    bgm_trim_start_seconds: float | None,
    bgm_trim_end_seconds: float | None,
    loop_bgm: bool,
) -> tuple[int, float]:
    sample_rate, voice_duration = probe_audio_metadata(voice_path, settings.ffmpeg_path)
    if voice_duration <= 0:
        raise ValueError("人声音频时长无效，无法混音。")
    target_sr = max(16000, min(48000, int(sample_rate or 24000)))

    cmd: list[str] = [
        settings.ffmpeg_path,
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
        "-i",
        str(voice_path),
    ]
    if loop_bgm:
        cmd.extend(["-stream_loop", "-1"])
    if bgm_trim_start_seconds is not None and bgm_trim_start_seconds > 0:
        cmd.extend(["-ss", f"{bgm_trim_start_seconds:.3f}"])
    if (
        bgm_trim_end_seconds is not None
        and bgm_trim_end_seconds > (bgm_trim_start_seconds or 0.0)
    ):
        clip_len = bgm_trim_end_seconds - (bgm_trim_start_seconds or 0.0)
        cmd.extend(["-t", f"{clip_len:.3f}"])
    cmd.extend(["-i", str(bgm_path)])

    fade_in_s = max(0.0, min(voice_duration * 0.45, fade_in_ms / 1000.0))
    fade_out_s = max(0.0, min(voice_duration * 0.45, fade_out_ms / 1000.0))
    fade_out_start = max(0.0, voice_duration - fade_out_s)

    bgm_chain_parts = [
        f"aresample={target_sr}",
        f"atrim=0:{voice_duration:.3f}",
        "asetpts=PTS-STARTPTS",
        f"volume={bgm_volume_db:.2f}dB",
    ]
    if fade_in_s > 0.01:
        bgm_chain_parts.append(f"afade=t=in:st=0:d={fade_in_s:.3f}")
    if fade_out_s > 0.01:
        bgm_chain_parts.append(f"afade=t=out:st={fade_out_start:.3f}:d={fade_out_s:.3f}")
    bgm_chain = ",".join(bgm_chain_parts)

    voice_chain = f"aresample={target_sr},volume={voice_gain_db:.2f}dB"

    if ducking_enabled and ducking_db > 0.0:
        # Map ducking_db (0..24) to sidechaincompress ratio (2..16) and threshold
        ratio = max(2.0, min(18.0, 1.5 + ducking_db * 0.65))
        filter_complex = (
            f"[0:a]{voice_chain},asplit=2[v_main][v_sc];"
            f"[1:a]{bgm_chain}[bgm_pre];"
            f"[bgm_pre][v_sc]sidechaincompress=threshold=0.02:ratio={ratio:.2f}:attack=35:release=260:makeup=1[bgm_ducked];"
            f"[v_main][bgm_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,"
            f"alimiter=limit=0.95[out]"
        )
    else:
        filter_complex = (
            f"[0:a]{voice_chain}[v_main];"
            f"[1:a]{bgm_chain}[bgm_pre];"
            f"[v_main][bgm_pre]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,"
            f"alimiter=limit=0.95[out]"
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f"{output_path.stem}.mix-tmp.{output_format}")
    cmd.extend(["-filter_complex", filter_complex, "-map", "[out]", "-ar", str(target_sr)])
    if output_format == "mp3":
        cmd.extend(["-codec:a", "libmp3lame", "-b:a", "192k"])
    else:
        cmd.extend(["-codec:a", "pcm_s16le"])
    cmd.append(str(tmp_path))

    try:
        completed = subprocess.run(
            cmd,
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=_MIX_FFMPEG_TIMEOUT_SECONDS,
            creationflags=_SUBPROCESS_FLAGS,
        )
        if completed.returncode != 0 or not tmp_path.is_file():
            detail = (completed.stderr or "").strip()
            raise RuntimeError(f"FFmpeg 混音失败：{detail or completed.returncode}")
        os.replace(tmp_path, output_path)
    finally:
        tmp_path.unlink(missing_ok=True)

    out_sr, out_dur = probe_audio_metadata(output_path, settings.ffmpeg_path)
    return int(out_sr or target_sr), round(float(out_dur or voice_duration), 3)


def mix_voice_with_bgm(
    *,
    voice_path: Path,
    bgm_path: Path,
    settings: Settings,
    output_path: Path | None = None,
    output_format: Literal["wav", "mp3"] = "wav",
    title_hint: str = "配乐混音",
    bgm_volume_db: float = -12.0,
    voice_gain_db: float = 0.0,
    ducking_enabled: bool = True,
    ducking_db: float = 10.0,
    fade_in_ms: int = 600,
    fade_out_ms: int = 1000,
    bgm_trim_start_seconds: float | None = None,
    bgm_trim_end_seconds: float | None = None,
    loop_bgm: bool = True,
) -> dict[str, object]:
    """Mix a voice track with a BGM track, with optional automatic ducking."""
    clamped_bgm_db = max(-36.0, min(6.0, float(bgm_volume_db)))
    clamped_voice_db = max(-12.0, min(12.0, float(voice_gain_db)))
    clamped_duck_db = max(0.0, min(24.0, float(ducking_db))) if ducking_enabled else 0.0
    clamped_fi = max(0, min(10_000, int(fade_in_ms)))
    clamped_fo = max(0, min(10_000, int(fade_out_ms)))

    dest_path = output_path or create_output_path(settings.output_dir, f".{output_format}", title_hint)
    ffmpeg_available = _has_working_ffmpeg(settings.ffmpeg_path)

    if output_format == "mp3" and not ffmpeg_available:
        raise ValueError("未检测到 FFmpeg，暂时无法导出 MP3 混音，请改用 WAV 或先配置 FFmpeg。")

    engine_used = "ffmpeg"
    if ffmpeg_available:
        try:
            sr, dur = _mix_ffmpeg(
                voice_path,
                bgm_path,
                dest_path,
                settings,
                output_format=output_format,
                bgm_volume_db=clamped_bgm_db,
                voice_gain_db=clamped_voice_db,
                ducking_enabled=ducking_enabled,
                ducking_db=clamped_duck_db,
                fade_in_ms=clamped_fi,
                fade_out_ms=clamped_fo,
                bgm_trim_start_seconds=bgm_trim_start_seconds,
                bgm_trim_end_seconds=bgm_trim_end_seconds,
                loop_bgm=loop_bgm,
            )
        except Exception:
            if output_format != "wav":
                raise
            # Graceful WAV fallback if FFmpeg build lacks sidechaincompress/alimiter
            engine_used = "numpy"
            sr, dur = _mix_numpy_wav(
                voice_path,
                bgm_path,
                dest_path,
                settings,
                bgm_volume_db=clamped_bgm_db,
                voice_gain_db=clamped_voice_db,
                ducking_enabled=ducking_enabled,
                ducking_db=clamped_duck_db,
                fade_in_ms=clamped_fi,
                fade_out_ms=clamped_fo,
                bgm_trim_start_seconds=bgm_trim_start_seconds,
                bgm_trim_end_seconds=bgm_trim_end_seconds,
                loop_bgm=loop_bgm,
            )
    else:
        engine_used = "numpy"
        sr, dur = _mix_numpy_wav(
            voice_path,
            bgm_path,
            dest_path,
            settings,
            bgm_volume_db=clamped_bgm_db,
            voice_gain_db=clamped_voice_db,
            ducking_enabled=ducking_enabled,
            ducking_db=clamped_duck_db,
            fade_in_ms=clamped_fi,
            fade_out_ms=clamped_fo,
            bgm_trim_start_seconds=bgm_trim_start_seconds,
            bgm_trim_end_seconds=bgm_trim_end_seconds,
            loop_bgm=loop_bgm,
        )

    audio_url = ""
    try:
        rel = dest_path.resolve().relative_to(settings.output_dir.resolve()).as_posix()
        audio_url = f"/outputs/{rel}"
    except ValueError:
        audio_url = f"/outputs/{dest_path.name}"

    return {
        "file_path": str(dest_path),
        "audio_url": audio_url,
        "duration_seconds": dur,
        "sample_rate": sr,
        "output_format": output_format,
        "ducking_applied": bool(ducking_enabled and clamped_duck_db > 0.0),
        "bgm_volume_db": clamped_bgm_db,
        "ducking_db": clamped_duck_db,
        "engine": engine_used,
    }
