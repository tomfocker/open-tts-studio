from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
from typing import Literal
import wave

import numpy as np

from tts_api.audio import create_output_path
from tts_api.config import Settings
from tts_api.schemas import (
    BatchConsistencySummary,
    BatchProject,
    BatchSegmentConsistency,
    BatchSegmentStatus,
)

ANALYSIS_SR = 16000
_INVALID_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_SPOKEN_CHAR_RE = re.compile(r"[\u4e00-\u9fff]|[A-Za-z0-9]+")
_SUBTITLE_SPLIT_RE = re.compile(r"(?<=[。！？!?；;，,、…])")

_MEL_CACHE: dict[tuple[int, int, int], np.ndarray] = {}
_DCT_CACHE: dict[tuple[int, int], np.ndarray] = {}


@dataclass
class SegmentAcousticFeatures:
    duration_seconds: float
    voiced_seconds: float
    voiced_ratio: float
    leading_silence_ms: int
    trailing_silence_ms: int
    rms_dbfs: float
    peak_dbfs: float
    clipping_ratio: float
    pitch_hz: float | None
    pitch_semitones: float | None
    spectral_centroid_hz: float
    timbre_vector: np.ndarray | None
    spoken_chars: int
    speaking_rate: float | None


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sanitize_file_stem(name: str, fallback: str = "batch-project") -> str:
    cleaned = _INVALID_FILENAME_CHARS.sub("_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    return cleaned[:52] or fallback


def _count_spoken_units(text: str) -> int:
    return len(_SPOKEN_CHAR_RE.findall(text or ""))


def _resample_linear(samples: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    if orig_sr == target_sr or samples.size == 0:
        return samples.astype(np.float32, copy=False)
    target_len = max(1, int(round(samples.size * float(target_sr) / float(orig_sr))))
    old_x = np.linspace(0.0, 1.0, num=samples.size, dtype=np.float64)
    new_x = np.linspace(0.0, 1.0, num=target_len, dtype=np.float64)
    return np.interp(new_x, old_x, samples).astype(np.float32)


def _read_wav_mono_float(path: Path) -> tuple[np.ndarray, int]:
    with wave.open(str(path), "rb") as wf:
        sr = wf.getframerate()
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        nframes = wf.getnframes()
        raw = wf.readframes(nframes)
    if sr <= 0 or channels <= 0 or not raw:
        return np.zeros(0, dtype=np.float32), max(sr, ANALYSIS_SR)

    if sampwidth == 1:
        arr = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sampwidth == 2:
        arr = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif sampwidth == 3:
        raw_u8 = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
        signed = (
            raw_u8[:, 0].astype(np.int32)
            | (raw_u8[:, 1].astype(np.int32) << 8)
            | (raw_u8[:, 2].astype(np.int32) << 16)
        )
        signed = np.where(signed & 0x800000, signed - 0x1000000, signed)
        arr = signed.astype(np.float32) / 8388608.0
    elif sampwidth == 4:
        arr = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth}")

    if channels > 1:
        usable = (arr.size // channels) * channels
        arr = arr[:usable].reshape(-1, channels).mean(axis=1)
    return np.clip(arr, -1.0, 1.0).astype(np.float32), sr


def _decode_with_ffmpeg(path: Path, target_sr: int, ffmpeg_path: str) -> tuple[np.ndarray, int]:
    command = [
        ffmpeg_path,
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-i",
        str(path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(target_sr),
        "-f",
        "s16le",
        "pipe:1",
    ]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    proc = subprocess.run(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
        timeout=60,
        creationflags=creationflags,
    )
    if not proc.stdout:
        return np.zeros(0, dtype=np.float32), target_sr
    arr = np.frombuffer(proc.stdout, dtype="<i2").astype(np.float32) / 32768.0
    return np.clip(arr, -1.0, 1.0), target_sr


def load_mono_audio(path: Path, *, target_sr: int | None = None, ffmpeg_path: str = "ffmpeg") -> tuple[np.ndarray, int]:
    if path.suffix.lower() == ".wav":
        try:
            samples, sr = _read_wav_mono_float(path)
            if target_sr and sr != target_sr:
                return _resample_linear(samples, sr, target_sr), target_sr
            return samples, sr
        except (wave.Error, ValueError, OSError):
            pass
    decode_sr = target_sr or ANALYSIS_SR
    return _decode_with_ffmpeg(path, decode_sr, ffmpeg_path=ffmpeg_path)


def _hz_to_mel(hz: float) -> float:
    return 2595.0 * math.log10(1.0 + hz / 700.0)


def _mel_to_hz(mel: float) -> float:
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


def _get_mel_filterbank(sr: int, n_fft: int, n_mels: int = 26) -> np.ndarray:
    key = (sr, n_fft, n_mels)
    cached = _MEL_CACHE.get(key)
    if cached is not None:
        return cached
    fmin = 80.0
    fmax = min(7600.0, sr / 2.0 - 50.0)
    mel_points = np.linspace(_hz_to_mel(fmin), _hz_to_mel(fmax), n_mels + 2)
    hz_points = np.array([_mel_to_hz(m) for m in mel_points], dtype=np.float64)
    bins = np.floor((n_fft + 1) * hz_points / sr).astype(int)
    bins = np.clip(bins, 0, n_fft // 2)

    fb = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    for m in range(1, n_mels + 1):
        left, center, right = bins[m - 1], bins[m], bins[m + 1]
        if center <= left:
            center = min(left + 1, n_fft // 2)
        if right <= center:
            right = min(center + 1, n_fft // 2)
        for k in range(left, center):
            fb[m - 1, k] = (k - left) / float(max(1, center - left))
        for k in range(center, right):
            fb[m - 1, k] = (right - k) / float(max(1, right - center))
    _MEL_CACHE[key] = fb
    return fb


def _get_dct_matrix(n_mfcc: int, n_mels: int) -> np.ndarray:
    key = (n_mfcc, n_mels)
    cached = _DCT_CACHE.get(key)
    if cached is not None:
        return cached
    n = np.arange(n_mels, dtype=np.float64)[None, :]
    k = np.arange(n_mfcc, dtype=np.float64)[:, None]
    mat = np.cos(math.pi * k * (2.0 * n + 1.0) / (2.0 * n_mels)) * math.sqrt(2.0 / n_mels)
    mat[0, :] *= 1.0 / math.sqrt(2.0)
    out = mat.astype(np.float32)
    _DCT_CACHE[key] = out
    return out


def _frame_signal(samples: np.ndarray, frame_len: int, hop_len: int) -> np.ndarray:
    if samples.size < frame_len:
        padded = np.zeros(frame_len, dtype=np.float32)
        padded[: samples.size] = samples
        return padded[None, :]
    num_frames = 1 + (samples.size - frame_len) // hop_len
    stride = samples.strides[0]
    return np.lib.stride_tricks.as_strided(
        samples,
        shape=(num_frames, frame_len),
        strides=(hop_len * stride, stride),
    ).copy()


def _estimate_pitch_hz(voiced_frames: np.ndarray, sr: int) -> float | None:
    if voiced_frames.shape[0] == 0:
        return None
    max_samples = 300
    if voiced_frames.shape[0] > max_samples:
        idx = np.linspace(0, voiced_frames.shape[0] - 1, max_samples, dtype=int)
        frames = voiced_frames[idx]
    else:
        frames = voiced_frames

    # Remove DC per frame and run FFT autocorrelation
    centered = frames - frames.mean(axis=1, keepdims=True)
    n_fft = 1024
    spec = np.fft.rfft(centered, n=n_fft, axis=1)
    acf = np.fft.irfft(spec * np.conj(spec), n=n_fft, axis=1)
    r0 = acf[:, 0]
    lag_min = max(1, int(sr // 450))
    lag_max = min(frames.shape[1] - 1, int(sr // 70))
    if lag_max <= lag_min:
        return None

    search = acf[:, lag_min : lag_max + 1]
    peak_offsets = np.argmax(search, axis=1)
    peak_vals = search[np.arange(frames.shape[0]), peak_offsets]
    valid = (r0 > 1e-6) & ((peak_vals / np.maximum(r0, 1e-8)) >= 0.35)
    if not np.any(valid):
        return None
    lags = (peak_offsets[valid] + lag_min).astype(np.float64)
    f0s = sr / lags
    return float(np.median(f0s))


def extract_segment_features(
    path: Path,
    *,
    text: str = "",
    ffmpeg_path: str = "ffmpeg",
    max_analysis_seconds: float = 45.0,
) -> SegmentAcousticFeatures | None:
    if not path.is_file():
        return None
    try:
        samples, sr = load_mono_audio(path, target_sr=ANALYSIS_SR, ffmpeg_path=ffmpeg_path)
    except Exception:
        return None
    if samples.size == 0:
        return SegmentAcousticFeatures(
            duration_seconds=0.0,
            voiced_seconds=0.0,
            voiced_ratio=0.0,
            leading_silence_ms=0,
            trailing_silence_ms=0,
            rms_dbfs=-90.0,
            peak_dbfs=-90.0,
            clipping_ratio=0.0,
            pitch_hz=None,
            pitch_semitones=None,
            spectral_centroid_hz=0.0,
            timbre_vector=None,
            spoken_chars=_count_spoken_units(text),
            speaking_rate=None,
        )

    duration_seconds = float(samples.size) / float(sr)
    max_samples = int(max_analysis_seconds * sr)
    analyzed = samples[:max_samples] if samples.size > max_samples else samples

    frame_len = 400  # 25ms @ 16kHz
    hop_len = 160    # 10ms @ 16kHz
    frames = _frame_signal(analyzed, frame_len, hop_len)
    frame_rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    p90 = float(np.percentile(frame_rms, 90))
    vad_threshold = max(0.010, p90 * 0.12)
    voiced_mask = frame_rms >= vad_threshold
    voiced_count = int(np.sum(voiced_mask))
    voiced_ratio = float(voiced_count) / float(max(1, frames.shape[0]))
    voiced_seconds = duration_seconds * voiced_ratio

    if voiced_count > 0:
        voiced_indices = np.flatnonzero(voiced_mask)
        leading_silence_ms = int(voiced_indices[0] * 10)
        trailing_silence_ms = int((frames.shape[0] - 1 - voiced_indices[-1]) * 10)
        voiced_frames = frames[voiced_mask]
        voiced_rms = float(np.sqrt(np.mean(voiced_frames * voiced_frames) + 1e-12))
    else:
        leading_silence_ms = int(duration_seconds * 1000)
        trailing_silence_ms = 0
        voiced_frames = np.zeros((0, frame_len), dtype=np.float32)
        voiced_rms = float(np.sqrt(np.mean(analyzed * analyzed) + 1e-12))

    peak = float(np.max(np.abs(analyzed)))
    rms_dbfs = 20.0 * math.log10(max(voiced_rms, 1e-6))
    peak_dbfs = 20.0 * math.log10(max(peak, 1e-6))
    clipping_ratio = float(np.mean(np.abs(analyzed) >= 0.985))

    pitch_hz = _estimate_pitch_hz(voiced_frames, sr)
    pitch_semitones = 12.0 * math.log2(pitch_hz / 100.0) if pitch_hz and pitch_hz > 0 else None

    timbre_vector: np.ndarray | None = None
    spectral_centroid_hz = 0.0
    if voiced_frames.shape[0] >= 3:
        # Pre-emphasis + Hamming window + Mel-frequency cepstral timbre fingerprint
        pre = np.empty_like(voiced_frames)
        pre[:, 0] = voiced_frames[:, 0]
        pre[:, 1:] = voiced_frames[:, 1:] - 0.97 * voiced_frames[:, :-1]
        window = np.hamming(frame_len).astype(np.float32)
        windowed = pre * window[None, :]
        n_fft = 512
        mag = np.abs(np.fft.rfft(windowed, n=n_fft, axis=1))
        power = (mag * mag) / float(n_fft)

        freqs = np.linspace(0.0, sr / 2.0, n_fft // 2 + 1, dtype=np.float32)
        mag_sum = np.sum(mag, axis=1) + 1e-9
        spectral_centroid_hz = float(np.median(np.sum(mag * freqs[None, :], axis=1) / mag_sum))

        mel_fb = _get_mel_filterbank(sr, n_fft, n_mels=26)
        mel_energies = np.maximum(power @ mel_fb.T, 1e-10)
        log_mel = np.log(mel_energies)
        dct = _get_dct_matrix(20, 26)
        mfccs = log_mel @ dct.T
        # Exclude c0 (loudness) so timbre similarity is loudness-invariant
        c = mfccs[:, 1:20]
        mean_c = np.mean(c, axis=0)
        std_c = np.std(c, axis=0)
        raw_vec = np.concatenate([mean_c, 0.45 * std_c]).astype(np.float32)
        norm = float(np.linalg.norm(raw_vec))
        if norm > 1e-6:
            timbre_vector = raw_vec / norm

    spoken_chars = _count_spoken_units(text)
    speaking_rate = (
        round(spoken_chars / max(voiced_seconds, 0.25), 2)
        if spoken_chars > 0 and voiced_seconds >= 0.2
        else None
    )

    return SegmentAcousticFeatures(
        duration_seconds=round(duration_seconds, 3),
        voiced_seconds=round(voiced_seconds, 3),
        voiced_ratio=round(voiced_ratio, 3),
        leading_silence_ms=leading_silence_ms,
        trailing_silence_ms=trailing_silence_ms,
        rms_dbfs=round(rms_dbfs, 2),
        peak_dbfs=round(peak_dbfs, 2),
        clipping_ratio=round(clipping_ratio, 4),
        pitch_hz=round(pitch_hz, 1) if pitch_hz else None,
        pitch_semitones=round(pitch_semitones, 2) if pitch_semitones is not None else None,
        spectral_centroid_hz=round(spectral_centroid_hz, 1),
        timbre_vector=timbre_vector,
        spoken_chars=spoken_chars,
        speaking_rate=speaking_rate,
    )


def cosine_to_timbre_score(cos_sim: float) -> float:
    """Map MFCC speaker cosine similarity onto an intuitive 0-100 perceptual score."""
    c = max(-1.0, min(1.0, float(cos_sim)))
    if c >= 0.96:
        return round(min(100.0, 94.0 + (c - 0.96) * 150.0), 1)
    if c >= 0.88:
        return round(80.0 + ((c - 0.88) / 0.08) * 14.0, 1)
    if c >= 0.76:
        return round(60.0 + ((c - 0.76) / 0.12) * 20.0, 1)
    if c >= 0.50:
        return round(20.0 + ((c - 0.50) / 0.26) * 40.0, 1)
    return round(max(0.0, (c + 1.0) * 13.0), 1)


def _cosine(a: np.ndarray | None, b: np.ndarray | None) -> float | None:
    if a is None or b is None:
        return None
    return float(np.dot(a, b))


def evaluate_project_timbre_consistency(
    project: BatchProject,
    *,
    ffmpeg_path: str = "ffmpeg",
) -> tuple[dict[str, BatchSegmentConsistency], BatchConsistencySummary]:
    """Compare every succeeded segment's voice timbre against reference, role/project median, and previous line."""
    default_ref_features: SegmentAcousticFeatures | None = None
    if project.reference_audio:
        ref_path = Path(project.reference_audio).expanduser()
        if ref_path.is_file():
            default_ref_features = extract_segment_features(ref_path, ffmpeg_path=ffmpeg_path)

    role_ref_features: dict[str, SegmentAcousticFeatures | None] = {}
    for role in project.roles:
        r_name = role.role_name.strip()
        if r_name and role.reference_audio:
            rp = Path(role.reference_audio).expanduser()
            if rp.is_file():
                role_ref_features[r_name] = extract_segment_features(rp, ffmpeg_path=ffmpeg_path)

    any_ref_checked = (
        (default_ref_features is not None and default_ref_features.timbre_vector is not None)
        or any(f is not None and f.timbre_vector is not None for f in role_ref_features.values())
    )

    succeeded_ordered: list[tuple[str, str, str, SegmentAcousticFeatures]] = []
    for segment in project.segments:
        if segment.status != BatchSegmentStatus.succeeded or not segment.result or not segment.result.file_path:
            continue
        seg_path = Path(segment.result.file_path)
        if not seg_path.is_file():
            continue
        feats = extract_segment_features(seg_path, text=segment.text, ffmpeg_path=ffmpeg_path)
        if feats is not None:
            succeeded_ordered.append((segment.id, (segment.speaker_name or "").strip(), segment.text, feats))

    if not succeeded_ordered:
        return {}, BatchConsistencySummary(
            checked_count=0,
            consistent_count=0,
            warning_count=0,
            drift_count=0,
            average_score=None,
            flagged_segment_ids=[],
            reference_checked=any_ref_checked,
            checked_at=_utc_now_iso(),
        )

    distinct_speakers = {sp for _, sp, _, _ in succeeded_ordered if sp}
    is_multi_role = project.project_mode == "drama" or len(distinct_speakers) >= 2 or len(project.roles) >= 2

    # Build per-speaker timbre/pitch/rate baselines when multi-role, or single global baseline for narration
    grouped_feats: dict[str, list[SegmentAcousticFeatures]] = {}
    for _seg_id, sp, _text, feats in succeeded_ordered:
        group_key = sp if is_multi_role else "__default__"
        grouped_feats.setdefault(group_key, []).append(feats)

    centroid_by_group: dict[str, np.ndarray | None] = {}
    pitch_by_group: dict[str, float | None] = {}
    rate_by_group: dict[str, float | None] = {}
    count_by_group: dict[str, int] = {}

    for g_key, g_list in grouped_feats.items():
        count_by_group[g_key] = len(g_list)
        g_ref = role_ref_features.get(g_key, default_ref_features) if is_multi_role else default_ref_features
        vecs = [f.timbre_vector for f in g_list if f.timbre_vector is not None]
        if vecs:
            med = np.median(np.stack(vecs, axis=0), axis=0).astype(np.float32)
            norm = float(np.linalg.norm(med))
            centroid_by_group[g_key] = (med / norm) if norm > 1e-6 else None
        else:
            centroid_by_group[g_key] = None
        pitches = [f.pitch_semitones for f in g_list if f.pitch_semitones is not None]
        pitch_by_group[g_key] = float(np.median(pitches)) if pitches else (g_ref.pitch_semitones if g_ref else None)
        rates = [f.speaking_rate for f in g_list if f.speaking_rate is not None and f.spoken_chars >= 10]
        rate_by_group[g_key] = float(np.median(rates)) if len(rates) >= 3 else None

    # Loudness is always checked globally so actors in a drama stay balanced in volume
    rms_values = [f.rms_dbfs for _, _, _, f in succeeded_ordered if f.voiced_seconds >= 0.2]
    median_rms_db = float(np.median(rms_values)) if rms_values else -20.0

    results: dict[str, BatchSegmentConsistency] = {}
    consistent_count = 0
    warning_count = 0
    drift_count = 0
    flagged_ids: list[str] = []
    score_sum = 0.0

    prev_feats_by_group: dict[str, SegmentAcousticFeatures | None] = {}
    for seg_id, sp, _text, feats in succeeded_ordered:
        g_key = sp if is_multi_role else "__default__"
        group_count = count_by_group.get(g_key, 1)
        project_centroid = centroid_by_group.get(g_key)
        median_pitch_st = pitch_by_group.get(g_key)
        median_rate = rate_by_group.get(g_key)
        ref_features = role_ref_features.get(sp, default_ref_features) if is_multi_role else default_ref_features
        prev_feats = prev_feats_by_group.get(g_key)

        issues: list[str] = []
        severe_flag = False
        mild_flag = False

        # 1. Timbre similarities (isolated per role in drama mode)
        cos_proj = _cosine(feats.timbre_vector, project_centroid) if group_count >= 2 else None
        sim_proj = cosine_to_timbre_score(cos_proj) if cos_proj is not None else None

        cos_prev = _cosine(feats.timbre_vector, prev_feats.timbre_vector) if prev_feats is not None else None
        sim_prev = cosine_to_timbre_score(cos_prev) if cos_prev is not None else None

        cos_ref = _cosine(feats.timbre_vector, ref_features.timbre_vector) if ref_features is not None else None
        sim_ref = cosine_to_timbre_score(cos_ref) if cos_ref is not None else None

        # Base timbre score
        weighted_parts: list[tuple[float, float]] = []
        if sim_proj is not None:
            weighted_parts.append((sim_proj, 0.50))
        if sim_prev is not None:
            weighted_parts.append((sim_prev, 0.25))
        if sim_ref is not None:
            weighted_parts.append((sim_ref, 0.25 if sim_proj is not None else 1.0))

        if weighted_parts:
            total_w = sum(w for _, w in weighted_parts)
            score = sum(val * w for val, w in weighted_parts) / total_w
        else:
            score = 92.0

        # 2. Pitch shift detection
        pitch_delta_st: float | None = None
        if feats.pitch_semitones is not None and median_pitch_st is not None:
            pitch_delta_st = round(feats.pitch_semitones - median_pitch_st, 2)
            if abs(pitch_delta_st) >= 3.2:
                severe_flag = True
                score -= min(22.0, (abs(pitch_delta_st) - 2.0) * 5.0)
                issues.append(f"音高与整体偏差较大（{pitch_delta_st:+.1f} 半音）")
            elif abs(pitch_delta_st) >= 2.2:
                mild_flag = True
                score -= 6.0
                issues.append(f"音高略偏（{pitch_delta_st:+.1f} 半音）")

        prev_pitch_delta_st: float | None = None
        if prev_feats is not None and feats.pitch_semitones is not None and prev_feats.pitch_semitones is not None:
            prev_pitch_delta_st = round(feats.pitch_semitones - prev_feats.pitch_semitones, 2)
            if abs(prev_pitch_delta_st) >= 3.5 and not any("音高" in s for s in issues):
                mild_flag = True
                score -= 8.0
                issues.append(f"与上段衔接音高跳变（{prev_pitch_delta_st:+.1f} 半音）")

        # 3. Spectral timbre drift flags
        if sim_proj is not None and sim_proj < 70.0:
            severe_flag = True
            issues.append(f"音色与整批基准偏差明显（{sim_proj:.0f}分）")
        elif sim_proj is not None and sim_proj < 80.0:
            mild_flag = True
            issues.append(f"音色与整批基准略有偏移（{sim_proj:.0f}分）")

        if sim_prev is not None and sim_prev < 70.0:
            severe_flag = True
            issues.append(f"与上段衔接音色跳变（{sim_prev:.0f}分）")
        elif sim_prev is not None and sim_prev < 78.0 and not any("上段" in s for s in issues):
            mild_flag = True
            issues.append(f"与上段音色衔接偏生硬（{sim_prev:.0f}分）")

        if sim_ref is not None and sim_ref < 66.0:
            mild_flag = True
            issues.append(f"与参考样音相似度偏低（{sim_ref:.0f}分）")

        # 4. Loudness consistency
        loudness_delta_db = round(feats.rms_dbfs - median_rms_db, 1) if len(succeeded_ordered) >= 2 else 0.0
        prev_loudness_delta_db = (
            round(feats.rms_dbfs - prev_feats.rms_dbfs, 1) if prev_feats is not None else 0.0
        )
        if len(succeeded_ordered) >= 2 and abs(loudness_delta_db) >= 5.0:
            mild_flag = True
            score -= min(12.0, abs(loudness_delta_db) * 1.4)
            issues.append(f"音量明显突变（{loudness_delta_db:+.1f} dB，合并时可自动均衡）")
        elif prev_feats is not None and abs(prev_loudness_delta_db) >= 5.5:
            mild_flag = True
            score -= 6.0
            issues.append(f"与上段音量落差较大（{prev_loudness_delta_db:+.1f} dB）")

        # 5. Speaking rate anomaly (swallowed text / hallucinated loop)
        if median_rate is not None and feats.speaking_rate is not None and feats.spoken_chars >= 12:
            rate_ratio = feats.speaking_rate / max(median_rate, 0.5)
            if rate_ratio >= 1.65:
                severe_flag = True
                score -= 16.0
                issues.append(f"语速异常偏快（{feats.speaking_rate:.1f} 字/秒），疑似吞字漏读")
            elif rate_ratio <= 0.52:
                severe_flag = True
                score -= 16.0
                issues.append(f"语速异常偏慢（{feats.speaking_rate:.1f} 字/秒），疑似拖音或重复幻觉")

        # 6. Fundamental audio health
        if feats.voiced_seconds < 0.18 or feats.rms_dbfs < -46.0:
            severe_flag = True
            score = min(score, 35.0)
            issues.append("音频过短或近乎静音，请重抽")
        if feats.clipping_ratio >= 0.01:
            mild_flag = True
            score -= 10.0
            issues.append("检测到明显削波爆音")
        if feats.trailing_silence_ms >= 2200:
            issues.append(f"尾部留白偏长（{feats.trailing_silence_ms / 1000:.1f}s，合并时将自动修剪）")

        final_score = round(max(0.0, min(100.0, score)), 1)
        if severe_flag or final_score < 66.0:
            status: Literal["consistent", "warning", "drift"] = "drift"
            drift_count += 1
            flagged_ids.append(seg_id)
        elif mild_flag or final_score < 80.0:
            status = "warning"
            warning_count += 1
            flagged_ids.append(seg_id)
        else:
            status = "consistent"
            consistent_count += 1

        score_sum += final_score
        results[seg_id] = BatchSegmentConsistency(
            status=status,
            score=final_score,
            vs_project_similarity=sim_proj,
            vs_prev_similarity=sim_prev,
            vs_reference_similarity=sim_ref,
            pitch_hz=feats.pitch_hz,
            pitch_delta_st=pitch_delta_st,
            rms_dbfs=feats.rms_dbfs,
            loudness_delta_db=loudness_delta_db,
            speaking_rate=feats.speaking_rate,
            issues=issues,
        )
        prev_feats_by_group[g_key] = feats

    summary = BatchConsistencySummary(
        checked_count=len(succeeded_ordered),
        consistent_count=consistent_count,
        warning_count=warning_count,
        drift_count=drift_count,
        average_score=round(score_sum / len(succeeded_ordered), 1),
        flagged_segment_ids=flagged_ids,
        reference_checked=any_ref_checked,
        checked_at=_utc_now_iso(),
    )
    return results, summary


def evaluate_single_segment_online(
    path: Path,
    *,
    text: str,
    ref_features: SegmentAcousticFeatures | None,
    prior_features: list[SegmentAcousticFeatures],
    ffmpeg_path: str = "ffmpeg",
) -> tuple[BatchSegmentConsistency | None, SegmentAcousticFeatures | None]:
    """Fast (~20ms) online per-segment timbre gate used right after each paragraph finishes."""
    feats = extract_segment_features(path, text=text, ffmpeg_path=ffmpeg_path)
    if feats is None:
        return None, None

    vectors = [f.timbre_vector for f in prior_features if f.timbre_vector is not None]
    centroid: np.ndarray | None = None
    if vectors:
        med = np.median(np.stack(vectors, axis=0), axis=0).astype(np.float32)
        norm = float(np.linalg.norm(med))
        if norm > 1e-6:
            centroid = med / norm

    prev_feats = prior_features[-1] if prior_features else None
    pitches = [f.pitch_semitones for f in prior_features if f.pitch_semitones is not None]
    median_pitch_st = float(np.median(pitches)) if pitches else (ref_features.pitch_semitones if ref_features else None)
    rms_vals = [f.rms_dbfs for f in prior_features if f.voiced_seconds >= 0.2]
    median_rms_db = float(np.median(rms_vals)) if rms_vals else (ref_features.rms_dbfs if ref_features else -20.0)
    rates = [f.speaking_rate for f in prior_features if f.speaking_rate is not None and f.spoken_chars >= 10]
    median_rate = float(np.median(rates)) if len(rates) >= 2 else None

    issues: list[str] = []
    severe_flag = False
    mild_flag = False

    cos_proj = _cosine(feats.timbre_vector, centroid) if centroid is not None else None
    sim_proj = cosine_to_timbre_score(cos_proj) if cos_proj is not None else None
    cos_prev = _cosine(feats.timbre_vector, prev_feats.timbre_vector) if prev_feats is not None else None
    sim_prev = cosine_to_timbre_score(cos_prev) if cos_prev is not None else None
    cos_ref = _cosine(feats.timbre_vector, ref_features.timbre_vector) if ref_features is not None else None
    sim_ref = cosine_to_timbre_score(cos_ref) if cos_ref is not None else None

    weighted: list[tuple[float, float]] = []
    if sim_proj is not None:
        weighted.append((sim_proj, 0.50))
    if sim_prev is not None:
        weighted.append((sim_prev, 0.25))
    if sim_ref is not None:
        weighted.append((sim_ref, 0.25 if sim_proj is not None else 1.0))
    score = (sum(v * w for v, w in weighted) / sum(w for _, w in weighted)) if weighted else 92.0

    pitch_delta_st: float | None = None
    if feats.pitch_semitones is not None and median_pitch_st is not None:
        pitch_delta_st = round(feats.pitch_semitones - median_pitch_st, 2)
        if abs(pitch_delta_st) >= 3.2:
            severe_flag = True
            score -= min(22.0, (abs(pitch_delta_st) - 2.0) * 5.0)
            issues.append(f"音高与基准偏差较大（{pitch_delta_st:+.1f} 半音）")
        elif abs(pitch_delta_st) >= 2.2:
            mild_flag = True
            score -= 6.0
            issues.append(f"音高略偏（{pitch_delta_st:+.1f} 半音）")

    if sim_proj is not None and sim_proj < 70.0:
        severe_flag = True
        issues.append(f"音色与前序基准偏差明显（{sim_proj:.0f}分）")
    if sim_prev is not None and sim_prev < 70.0:
        severe_flag = True
        issues.append(f"与上段衔接音色跳变（{sim_prev:.0f}分）")
    if sim_ref is not None and sim_ref < 64.0 and sim_proj is None:
        severe_flag = True
        issues.append(f"与参考音色差异较大（{sim_ref:.0f}分）")

    loudness_delta_db = round(feats.rms_dbfs - median_rms_db, 1) if (prior_features or ref_features) else 0.0
    if prior_features and abs(loudness_delta_db) >= 5.0:
        mild_flag = True
        score -= min(12.0, abs(loudness_delta_db) * 1.4)
        issues.append(f"音量明显突变（{loudness_delta_db:+.1f} dB）")

    if median_rate is not None and feats.speaking_rate is not None and feats.spoken_chars >= 12:
        ratio = feats.speaking_rate / max(median_rate, 0.5)
        if ratio >= 1.65:
            severe_flag = True
            score -= 16.0
            issues.append(f"语速异常偏快（{feats.speaking_rate:.1f} 字/秒），疑似吞字")
        elif ratio <= 0.52:
            severe_flag = True
            score -= 16.0
            issues.append(f"语速异常偏慢（{feats.speaking_rate:.1f} 字/秒），疑似拖音幻觉")

    if feats.voiced_seconds < 0.18 or feats.rms_dbfs < -46.0:
        severe_flag = True
        score = min(score, 35.0)
        issues.append("音频过短或近乎静音")

    final_score = round(max(0.0, min(100.0, score)), 1)
    if severe_flag or final_score < 66.0:
        status: Literal["consistent", "warning", "drift"] = "drift"
    elif mild_flag or final_score < 80.0:
        status = "warning"
    else:
        status = "consistent"

    return (
        BatchSegmentConsistency(
            status=status,
            score=final_score,
            vs_project_similarity=sim_proj,
            vs_prev_similarity=sim_prev,
            vs_reference_similarity=sim_ref,
            pitch_hz=feats.pitch_hz,
            pitch_delta_st=pitch_delta_st,
            rms_dbfs=feats.rms_dbfs,
            loudness_delta_db=loudness_delta_db,
            speaking_rate=feats.speaking_rate,
            issues=issues,
        ),
        feats,
    )


def _trim_segment_edges(samples: np.ndarray, sr: int, margin_ms: int = 35) -> np.ndarray:
    if samples.size == 0:
        return samples
    frame_len = max(1, int(sr * 0.01))
    num_frames = samples.size // frame_len
    if num_frames < 4:
        return samples
    trimmed_view = samples[: num_frames * frame_len].reshape(num_frames, frame_len)
    rms = np.sqrt(np.mean(trimmed_view * trimmed_view, axis=1) + 1e-12)
    threshold = max(0.006, float(np.percentile(rms, 90)) * 0.04)
    active = np.flatnonzero(rms >= threshold)
    if active.size == 0:
        return samples
    margin_samples = int(sr * (margin_ms / 1000.0))
    start = max(0, int(active[0] * frame_len) - margin_samples)
    end = min(samples.size, int((active[-1] + 1) * frame_len) + margin_samples)
    return samples[start:end]


def _normalize_segment_loudness(samples: np.ndarray, target_dbfs: float = -18.0) -> np.ndarray:
    if samples.size == 0:
        return samples
    abs_s = np.abs(samples)
    active = samples[abs_s >= max(0.008, float(np.percentile(abs_s, 85)) * 0.12)]
    rms = float(np.sqrt(np.mean(active * active) + 1e-12)) if active.size > 64 else float(
        np.sqrt(np.mean(samples * samples) + 1e-12)
    )
    if rms <= 1e-5:
        return samples
    curr_dbfs = 20.0 * math.log10(rms)
    gain_db = max(-12.0, min(12.0, target_dbfs - curr_dbfs))
    gain = 10.0 ** (gain_db / 20.0)
    boosted = samples * gain
    # Smooth soft limiter above 0.88 so no hard digital clipping can occur
    peak = float(np.max(np.abs(boosted)))
    if peak > 0.94:
        boosted = np.tanh(boosted / 0.95) * 0.95
    return np.clip(boosted, -0.98, 0.98).astype(np.float32)


def _apply_micro_fade(samples: np.ndarray, sr: int, fade_ms: int = 12) -> np.ndarray:
    fade_samples = min(int(sr * (fade_ms / 1000.0)), samples.size // 4)
    if fade_samples <= 1:
        return samples
    out = samples.copy()
    ramp = np.linspace(0.0, 1.0, fade_samples, dtype=np.float32)
    out[:fade_samples] *= ramp
    out[-fade_samples:] *= ramp[::-1]
    return out


def _format_srt_timestamp(ms: int) -> str:
    safe_ms = max(0, int(ms))
    hours, rem = divmod(safe_ms, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    seconds, millis = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def _split_paragraph_for_srt(text: str, max_cue_chars: int = 28) -> list[str]:
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if not clean:
        return []
    if len(clean) <= max_cue_chars:
        return [clean]
    raw_clauses = [part.strip() for part in _SUBTITLE_SPLIT_RE.split(clean) if part.strip()]
    cues: list[str] = []
    current = ""
    for clause in raw_clauses:
        if current and len(current) + len(clause) > max_cue_chars:
            cues.append(current.strip())
            current = clause
        else:
            current = f"{current}{clause}" if current else clause
        while len(current) > max_cue_chars + 8:
            cues.append(current[:max_cue_chars].strip())
            current = current[max_cue_chars:].strip()
    if current.strip():
        if cues and len(current.strip()) <= 5 and len(cues[-1]) + len(current.strip()) <= max_cue_chars + 6:
            cues[-1] = f"{cues[-1]}{current.strip()}"
        else:
            cues.append(current.strip())
    return cues or [clean]


def build_merged_srt(timings: list[tuple[str, int, int]]) -> str:
    lines: list[str] = []
    cue_index = 1
    for text, start_ms, end_ms in timings:
        cues = _split_paragraph_for_srt(text)
        if not cues:
            continue
        span = max(200, end_ms - start_ms)
        weights = [max(1, len(c)) for c in cues]
        total_w = sum(weights)
        cursor = start_ms
        for idx, (cue_text, weight) in enumerate(zip(cues, weights)):
            cue_end = end_ms if idx == len(cues) - 1 else min(end_ms, cursor + int(round(span * (weight / total_w))))
            if cue_end <= cursor:
                cue_end = cursor + 120
            lines.append(str(cue_index))
            lines.append(f"{_format_srt_timestamp(cursor)} --> {_format_srt_timestamp(cue_end)}")
            lines.append(cue_text)
            lines.append("")
            cue_index += 1
            cursor = cue_end
    return "\n".join(lines).strip() + ("\n" if lines else "")


def _write_pcm16_wav(path: Path, samples: np.ndarray, sr: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(np.round(samples * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def _float_to_pcm16_bytes(samples: np.ndarray) -> bytes:
    if samples.size == 0:
        return b""
    return np.clip(np.round(samples * 32767.0), -32768, 32767).astype("<i2").tobytes()


def _detect_merge_sample_rate(entries: list[tuple[str, Path, int, int]]) -> int:
    best_sr = 24000
    for _, path, hint_sr, _ in entries:
        if hint_sr and hint_sr > best_sr:
            best_sr = hint_sr
            continue
        if path.suffix.lower() == ".wav":
            try:
                with wave.open(str(path), "rb") as wf:
                    sr = wf.getframerate()
                    if sr > best_sr:
                        best_sr = sr
            except (wave.Error, OSError):
                pass
    return max(16000, min(48000, best_sr))


def merge_project_audio(
    project: BatchProject,
    settings: Settings,
    *,
    pause_ms: int = 350,
    normalize_loudness: bool = True,
    trim_silence: bool = True,
    output_format: Literal["wav", "mp3"] = "wav",
    generate_srt: bool = True,
    include_speaker_in_srt: bool = False,
    output_dir: Path | None = None,
    chapter_index: int | None = None,
    custom_stem: str | None = None,
    exact_filename: str | None = None,
    bgm_clip_id: str | None = None,
    bgm_volume_db: float = -12.0,
    bgm_ducking_enabled: bool = True,
    bgm_ducking_db: float = 10.0,
    bgm_fade_in_ms: int = 600,
    bgm_fade_out_ms: int = 1000,
) -> dict[str, object]:
    """Stream-concatenate succeeded segments with constant ~10MB RAM (safe for 10h+ novels)."""
    clamped_default_pause_ms = max(0, min(2500, int(pause_ms)))
    entries: list[tuple[str, Path, int, int]] = []
    est_total_sec = 0.0
    for segment in project.segments:
        if chapter_index is not None and segment.chapter_index != chapter_index:
            continue
        if segment.status != BatchSegmentStatus.succeeded or not segment.result or not segment.result.file_path:
            continue
        seg_path = Path(segment.result.file_path)
        if not seg_path.is_file():
            continue
        srt_text = (
            f"[{segment.speaker_name.strip()}] {segment.text}"
            if (include_speaker_in_srt and segment.speaker_name and segment.speaker_name.strip())
            else segment.text
        )
        line_pause_ms = (
            max(0, min(3000, int(segment.pause_after_ms)))
            if segment.pause_after_ms is not None
            else clamped_default_pause_ms
        )
        entries.append((srt_text, seg_path, int(segment.result.sample_rate or 0), line_pause_ms))
        est_total_sec += max(0.0, float(segment.result.duration_seconds or 0.0)) + (line_pause_ms / 1000.0)

    if not entries:
        raise ValueError("当前范围还没有可用的已生成音频段落，无法合并导出。")

    target_sr = _detect_merge_sample_rate(entries)
    est_wav_bytes = int(est_total_sec * target_sr * 2)
    if output_format == "wav" and est_wav_bytes > 3_700_000_000:
        raise ValueError("预计 WAV 体积接近 4 GB 格式上限，请改选 MP3 格式合并或使用「按章节导出有声书」。")

    def _pause_pcm_for(ms: int) -> bytes:
        return b"\x00\x00" * int(round(target_sr * (max(0, ms) / 1000.0)))

    dest_root = output_dir or settings.output_dir
    dest_root.mkdir(parents=True, exist_ok=True)
    stem = custom_stem or f"{_sanitize_file_stem(project.title)}-整轨合并"
    ext = f".{output_format}"
    if exact_filename:
        final_path = dest_root / exact_filename
    else:
        final_path = create_output_path(dest_root, ext, stem)

    timings: list[tuple[str, int, int]] = []
    cursor_samples = 0
    written_segments = 0

    if output_format == "mp3":
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        try:
            proc = subprocess.Popen(
                [
                    settings.ffmpeg_path,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-y",
                    "-f",
                    "s16le",
                    "-ar",
                    str(target_sr),
                    "-ac",
                    "1",
                    "-i",
                    "pipe:0",
                    "-codec:a",
                    "libmp3lame",
                    "-b:a",
                    "192k",
                    str(final_path),
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=creationflags,
            )
        except FileNotFoundError as exc:
            raise ValueError("未检测到 FFmpeg，暂时无法编码 MP3，请改用 WAV 或先配置 FFmpeg。") from exc
        assert proc.stdin is not None
        stderr_chunks: list[bytes] = []

        def _drain_stderr() -> None:
            if proc.stderr is not None:
                try:
                    stderr_chunks.append(proc.stderr.read())
                except Exception:
                    pass

        import threading as _threading

        stderr_thread = _threading.Thread(target=_drain_stderr, daemon=True)
        stderr_thread.start()
        try:
            for idx, (text, seg_path, _hint_sr, line_pause_ms) in enumerate(entries):
                raw_samples, sr = load_mono_audio(seg_path, target_sr=target_sr, ffmpeg_path=settings.ffmpeg_path)
                if raw_samples.size == 0:
                    continue
                seg = _resample_linear(raw_samples, sr, target_sr) if sr != target_sr else raw_samples
                if trim_silence:
                    seg = _trim_segment_edges(seg, target_sr)
                if normalize_loudness:
                    seg = _normalize_segment_loudness(seg)
                seg = _apply_micro_fade(seg, target_sr)
                if seg.size == 0:
                    continue

                start_ms = int(round((cursor_samples / float(target_sr)) * 1000.0))
                proc.stdin.write(_float_to_pcm16_bytes(seg))
                cursor_samples += seg.size
                written_segments += 1
                end_ms = int(round((cursor_samples / float(target_sr)) * 1000.0))
                timings.append((text, start_ms, end_ms))

                if idx < len(entries) - 1 and line_pause_ms > 0:
                    gap = _pause_pcm_for(line_pause_ms)
                    proc.stdin.write(gap)
                    cursor_samples += len(gap) // 2
            proc.stdin.close()
            ret = proc.wait(timeout=300)
            stderr_thread.join(timeout=5.0)
            stderr_bytes = b"".join(stderr_chunks)
            if ret != 0:
                detail = stderr_bytes.decode("utf-8", errors="replace").strip()
                raise RuntimeError(f"FFmpeg 流式压制 MP3 失败：{detail or ret}")
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
            final_path.unlink(missing_ok=True)
            raise
    else:
        tmp_path = final_path.with_suffix(".merge-tmp.wav")
        try:
            with wave.open(str(tmp_path), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(target_sr)
                for idx, (text, seg_path, _hint_sr, line_pause_ms) in enumerate(entries):
                    raw_samples, sr = load_mono_audio(seg_path, target_sr=target_sr, ffmpeg_path=settings.ffmpeg_path)
                    if raw_samples.size == 0:
                        continue
                    seg = _resample_linear(raw_samples, sr, target_sr) if sr != target_sr else raw_samples
                    if trim_silence:
                        seg = _trim_segment_edges(seg, target_sr)
                    if normalize_loudness:
                        seg = _normalize_segment_loudness(seg)
                    seg = _apply_micro_fade(seg, target_sr)
                    if seg.size == 0:
                        continue

                    start_ms = int(round((cursor_samples / float(target_sr)) * 1000.0))
                    wf.writeframes(_float_to_pcm16_bytes(seg))
                    cursor_samples += seg.size
                    written_segments += 1
                    end_ms = int(round((cursor_samples / float(target_sr)) * 1000.0))
                    timings.append((text, start_ms, end_ms))

                    if idx < len(entries) - 1 and line_pause_ms > 0:
                        gap = _pause_pcm_for(line_pause_ms)
                        wf.writeframes(gap)
                        cursor_samples += len(gap) // 2
            tmp_path.replace(final_path)
        finally:
            tmp_path.unlink(missing_ok=True)

    if written_segments == 0:
        final_path.unlink(missing_ok=True)
        raise ValueError("未能读取到有效的音频波形数据。")

    duration_seconds = round(float(cursor_samples) / float(target_sr), 3)
    bgm_mixed = False
    if bgm_clip_id and bgm_clip_id.strip():
        from tts_api.bgm_mixer import mix_voice_with_bgm, resolve_bgm_clip_record

        clip_record = resolve_bgm_clip_record(bgm_clip_id, settings)
        bgm_file = Path(str(clip_record["file_path"]))
        mix_res = mix_voice_with_bgm(
            voice_path=final_path,
            bgm_path=bgm_file,
            settings=settings,
            output_path=final_path,
            output_format=output_format,
            bgm_volume_db=bgm_volume_db,
            ducking_enabled=bgm_ducking_enabled,
            ducking_db=bgm_ducking_db,
            fade_in_ms=bgm_fade_in_ms,
            fade_out_ms=bgm_fade_out_ms,
            bgm_trim_start_seconds=clip_record.get("source_trim_start_seconds"),
            bgm_trim_end_seconds=clip_record.get("source_trim_end_seconds"),
            loop_bgm=True,
        )
        duration_seconds = float(mix_res["duration_seconds"])
        target_sr = int(mix_res["sample_rate"])
        bgm_mixed = True

    srt_path: Path | None = None
    if generate_srt and timings:
        srt_path = final_path.with_suffix(".srt")
        srt_path.write_text(build_merged_srt(timings), encoding="utf-8")

    audio_url = ""
    try:
        rel = final_path.resolve().relative_to(settings.output_dir.resolve()).as_posix()
        audio_url = f"/outputs/{rel}"
    except ValueError:
        audio_url = f"/outputs/{final_path.name}"

    return {
        "file_path": str(final_path),
        "audio_url": audio_url,
        "srt_path": str(srt_path) if srt_path else None,
        "duration_seconds": duration_seconds,
        "sample_rate": target_sr,
        "segment_count": written_segments,
        "output_format": output_format,
        "bgm_mixed": bgm_mixed,
    }


def export_project_chapters(
    project: BatchProject,
    settings: Settings,
    *,
    pause_ms: int = 350,
    normalize_loudness: bool = True,
    trim_silence: bool = True,
    output_format: Literal["wav", "mp3"] = "mp3",
    generate_srt: bool = True,
    include_speaker_in_srt: bool = False,
    bgm_clip_id: str | None = None,
    bgm_volume_db: float = -12.0,
    bgm_ducking_enabled: bool = True,
    bgm_ducking_db: float = 10.0,
    bgm_fade_in_ms: int = 600,
    bgm_fade_out_ms: int = 1000,
) -> dict[str, object]:
    """Stream-merge each chapter into its own audiobook audio file + optional SRT."""
    chapter_map: dict[int, str] = {}
    for seg in project.segments:
        if seg.status != BatchSegmentStatus.succeeded or not seg.result or not seg.result.file_path:
            continue
        if not Path(seg.result.file_path).is_file():
            continue
        ch_idx = int(seg.chapter_index or 0)
        if ch_idx not in chapter_map:
            chapter_map[ch_idx] = (seg.chapter_title or f"第 {ch_idx + 1} 章").strip()

    if not chapter_map:
        raise ValueError("当前项目还没有可按章节导出的已生成音频段落。")

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    folder_name = f"{_sanitize_file_stem(project.title)}-有声书-{stamp}"
    export_dir = settings.output_dir / folder_name
    export_dir.mkdir(parents=True, exist_ok=True)

    exported_chapters: list[dict[str, object]] = []
    for order_idx, ch_idx in enumerate(sorted(chapter_map.keys()), start=1):
        ch_title = chapter_map[ch_idx]
        safe_title = _sanitize_file_stem(ch_title, fallback=f"chapter-{order_idx:03d}")
        exact_name = f"{order_idx:03d}_{safe_title}.{output_format}"
        res = merge_project_audio(
            project,
            settings,
            pause_ms=pause_ms,
            normalize_loudness=normalize_loudness,
            trim_silence=trim_silence,
            output_format=output_format,
            generate_srt=generate_srt,
            include_speaker_in_srt=include_speaker_in_srt,
            output_dir=export_dir,
            chapter_index=ch_idx,
            exact_filename=exact_name,
            bgm_clip_id=bgm_clip_id,
            bgm_volume_db=bgm_volume_db,
            bgm_ducking_enabled=bgm_ducking_enabled,
            bgm_ducking_db=bgm_ducking_db,
            bgm_fade_in_ms=bgm_fade_in_ms,
            bgm_fade_out_ms=bgm_fade_out_ms,
        )
        exported_chapters.append(
            {
                "chapter_index": ch_idx,
                "chapter_title": ch_title,
                "file_path": res["file_path"],
                "srt_path": res["srt_path"],
                "duration_seconds": res["duration_seconds"],
                "segment_count": res["segment_count"],
            }
        )

    return {
        "export_dir": str(export_dir),
        "chapter_count": len(exported_chapters),
        "chapters": exported_chapters,
    }


def export_project_folder(
    project: BatchProject,
    settings: Settings,
    *,
    include_merged: bool = True,
    pause_ms: int = 350,
    normalize_loudness: bool = True,
    trim_silence: bool = True,
    output_format: Literal["wav", "mp3"] = "wav",
    generate_srt: bool = True,
    include_speaker_in_srt: bool = False,
) -> dict[str, object]:
    """Export sequentially numbered per-paragraph audio clips (+ optional merged master & SRT) into one folder."""
    succeeded = [
        seg
        for seg in project.segments
        if seg.status == BatchSegmentStatus.succeeded and seg.result and seg.result.file_path and Path(seg.result.file_path).is_file()
    ]
    if not succeeded:
        raise ValueError("当前项目还没有可导出的已生成音频段落。")

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    folder_name = f"{_sanitize_file_stem(project.title)}-{stamp}"
    export_dir = settings.output_dir / folder_name
    export_dir.mkdir(parents=True, exist_ok=True)

    exported_files: list[str] = []
    for seg in succeeded:
        assert seg.result is not None
        src = Path(seg.result.file_path)
        ext = src.suffix.lower() or ".wav"
        speaker_prefix = f"{_sanitize_file_stem(seg.speaker_name, fallback='')}_" if (seg.speaker_name and seg.speaker_name.strip()) else ""
        snippet = _sanitize_file_stem(seg.text[:16], fallback=f"segment-{seg.position:03d}")
        dst = export_dir / f"{seg.position:03d}_{speaker_prefix}{snippet}{ext}"
        shutil.copy2(src, dst)
        exported_files.append(str(dst))

    merged_info: dict[str, object] | None = None
    if include_merged:
        merged_info = merge_project_audio(
            project,
            settings,
            pause_ms=pause_ms,
            normalize_loudness=normalize_loudness,
            trim_silence=trim_silence,
            output_format=output_format,
            generate_srt=generate_srt,
            include_speaker_in_srt=include_speaker_in_srt,
            output_dir=export_dir,
        )

    return {
        "export_dir": str(export_dir),
        "segment_count": len(exported_files),
        "files": exported_files,
        "merged_file_path": merged_info["file_path"] if merged_info else None,
        "merged_audio_url": merged_info["audio_url"] if merged_info else None,
        "srt_path": merged_info["srt_path"] if merged_info else None,
    }
