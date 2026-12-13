"""Pure-NumPy + ONNXRuntime semantic turn detector for Pipecat Smart Turn v3.

Evaluates trailing <=8s 16 kHz mono audio using Whisper-tiny 80-bin Log-Mel
spectrogram features (shape ``[1, 80, 800]``) and an int8 CPU ONNX model
(``smart-turn-v3*.onnx``, BSD-2-Clause by Daily / Pipecat). Zero extra heavy
dependencies (no ``transformers`` or ``librosa`` required).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
import os
from pathlib import Path
from time import perf_counter

import numpy as np

from tts_api.config import MODEL_STORE_ROOT, Settings


SMART_TURN_SAMPLE_RATE = 16_000
SMART_TURN_WINDOW_SECONDS = 8
SMART_TURN_MAX_SAMPLES = SMART_TURN_SAMPLE_RATE * SMART_TURN_WINDOW_SECONDS  # 128,000
WHISPER_N_FFT = 400
WHISPER_HOP_LENGTH = 160
WHISPER_N_MELS = 80
WHISPER_N_FRAMES = 800  # 8s * 100 frames/s

_MEL_FILTERS_CACHE: np.ndarray | None = None
_HANN_WINDOW_CACHE: np.ndarray | None = None


@dataclass(frozen=True)
class SmartTurnResult:
    complete: bool
    probability: float
    elapsed_ms: float


def _hz_to_mel_slaney(freq: float) -> float:
    f_min = 0.0
    f_sp = 200.0 / 3.0
    min_log_hz = 1000.0
    min_log_mel = (min_log_hz - f_min) / f_sp
    logstep = math.log(6.4) / 27.0
    if freq >= min_log_hz:
        return min_log_mel + math.log(freq / min_log_hz) / logstep
    return (freq - f_min) / f_sp


def _mel_to_hz_slaney(mel: np.ndarray) -> np.ndarray:
    f_min = 0.0
    f_sp = 200.0 / 3.0
    min_log_hz = 1000.0
    min_log_mel = (min_log_hz - f_min) / f_sp
    logstep = math.log(6.4) / 27.0
    freqs = f_min + f_sp * mel
    above = mel >= min_log_mel
    freqs[above] = min_log_hz * np.exp(logstep * (mel[above] - min_log_mel))
    return freqs


def _whisper_mel_filters() -> np.ndarray:
    """Build Whisper's 80-bin Slaney-normalized mel filterbank for 16 kHz / n_fft=400."""
    global _MEL_FILTERS_CACHE
    if _MEL_FILTERS_CACHE is not None:
        return _MEL_FILTERS_CACHE

    n_freqs = WHISPER_N_FFT // 2 + 1  # 201
    fft_freqs = np.linspace(0.0, SMART_TURN_SAMPLE_RATE / 2.0, n_freqs, dtype=np.float64)
    mel_min = _hz_to_mel_slaney(0.0)
    mel_max = _hz_to_mel_slaney(SMART_TURN_SAMPLE_RATE / 2.0)
    mel_pts = np.linspace(mel_min, mel_max, WHISPER_N_MELS + 2, dtype=np.float64)
    hz_pts = _mel_to_hz_slaney(mel_pts)

    weights = np.zeros((WHISPER_N_MELS, n_freqs), dtype=np.float64)
    for idx in range(WHISPER_N_MELS):
        lower, center, upper = hz_pts[idx], hz_pts[idx + 1], hz_pts[idx + 2]
        ramps_up = (fft_freqs - lower) / max(center - lower, 1e-12)
        ramps_down = (upper - fft_freqs) / max(upper - center, 1e-12)
        weights[idx] = np.maximum(0.0, np.minimum(ramps_up, ramps_down))
        # Slaney area normalization matching librosa / HuggingFace WhisperFeatureExtractor.
        enorm = 2.0 / max(upper - lower, 1e-12)
        weights[idx] *= enorm

    _MEL_FILTERS_CACHE = weights.astype(np.float32)
    return _MEL_FILTERS_CACHE


def _hann_window() -> np.ndarray:
    global _HANN_WINDOW_CACHE
    if _HANN_WINDOW_CACHE is None:
        # Periodic Hann window matching torch.hann_window(400, periodic=True).
        n = np.arange(WHISPER_N_FFT, dtype=np.float64)
        _HANN_WINDOW_CACHE = (0.5 - 0.5 * np.cos(2.0 * np.pi * n / WHISPER_N_FFT)).astype(np.float32)
    return _HANN_WINDOW_CACHE


def prepare_smart_turn_audio(audio: np.ndarray, sample_rate: int = SMART_TURN_SAMPLE_RATE) -> np.ndarray:
    """Keep trailing <=8s and left-pad with zeros to match Smart Turn v3 training layout."""
    samples = np.asarray(audio, dtype=np.float32).reshape(-1)
    if sample_rate != SMART_TURN_SAMPLE_RATE and sample_rate > 0 and samples.size > 1:
        target_len = max(1, int(round(samples.size * SMART_TURN_SAMPLE_RATE / sample_rate)))
        x_old = np.linspace(0.0, 1.0, num=samples.size, dtype=np.float32)
        x_new = np.linspace(0.0, 1.0, num=target_len, dtype=np.float32)
        samples = np.interp(x_new, x_old, samples).astype(np.float32)

    if samples.size >= SMART_TURN_MAX_SAMPLES:
        return np.ascontiguousarray(samples[-SMART_TURN_MAX_SAMPLES:], dtype=np.float32)

    padded = np.zeros(SMART_TURN_MAX_SAMPLES, dtype=np.float32)
    if samples.size > 0:
        padded[-samples.size :] = samples
    return padded


def extract_whisper_log_mel(audio: np.ndarray, sample_rate: int = SMART_TURN_SAMPLE_RATE) -> np.ndarray:
    """Compute Whisper-compatible ``[1, 80, 800]`` float32 log-mel spectrogram in pure NumPy."""
    waveform = prepare_smart_turn_audio(audio, sample_rate=sample_rate)
    pad = WHISPER_N_FFT // 2
    padded = np.pad(waveform, (pad, pad), mode="reflect")

    # Frame stride view: 128000 / 160 = 800 frames (dropping final boundary frame like Whisper).
    stride = padded.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        padded,
        shape=(WHISPER_N_FRAMES, WHISPER_N_FFT),
        strides=(WHISPER_HOP_LENGTH * stride, stride),
    )
    windowed = frames * _hann_window()[None, :]
    spectrum = np.fft.rfft(windowed, axis=1)
    magnitudes = (spectrum.real ** 2 + spectrum.imag ** 2).astype(np.float32)  # [800, 201]

    mel_spec = _whisper_mel_filters() @ magnitudes.T  # [80, 800]
    log_spec = np.log10(np.maximum(mel_spec, 1e-10))
    log_spec = np.maximum(log_spec, log_spec.max() - 8.0)
    log_spec = (log_spec + 4.0) / 4.0
    return np.ascontiguousarray(log_spec[None, :, :], dtype=np.float32)


def resolve_smart_turn_model_path(settings: Settings | None = None) -> Path | None:
    """Locate an optional local Smart Turn v3 ONNX model without triggering downloads."""
    configured = os.environ.get("OPEN_TTS_REALTIME_TURN_MODEL", "").strip()
    if configured:
        candidate = Path(configured).expanduser()
        if candidate.is_file():
            return candidate

    search_dirs: list[Path] = [MODEL_STORE_ROOT / "realtime"]
    if settings is not None:
        search_dirs.append(settings.storage_root / "models" / "realtime")
        search_dirs.append(settings.workspace_root / "models" / "realtime")

    preferred_names = (
        "smart-turn-v3.2-cpu.onnx",
        "smart-turn-v3.1-cpu.onnx",
        "smart-turn-v3.0-cpu.onnx",
        "smart-turn-v3.onnx",
    )
    for directory in search_dirs:
        if not directory.is_dir():
            continue
        for name in preferred_names:
            candidate = directory / name
            if candidate.is_file():
                return candidate
        for candidate in sorted(directory.glob("smart-turn*.onnx")):
            if candidate.is_file():
                return candidate
    return None


class SmartTurnDetector:
    """ONNXRuntime CPU wrapper for Pipecat Smart Turn v3 end-of-turn prediction."""

    def __init__(self, model_path: str | Path, *, threshold: float = 0.5, intra_threads: int = 2):
        try:
            import onnxruntime as ort
        except ImportError as exc:  # pragma: no cover
            raise RuntimeError("Smart Turn 语义话轮预测需要 onnxruntime。") from exc

        self.model_path = Path(model_path)
        self.threshold = float(threshold)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(1, int(intra_threads))
        opts.inter_op_num_threads = 1
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        opts.log_severity_level = 4
        self.session = ort.InferenceSession(
            str(self.model_path),
            providers=["CPUExecutionProvider"],
            sess_options=opts,
        )
        self._input_name = self.session.get_inputs()[0].name

    def predict(self, audio: np.ndarray, sample_rate: int = SMART_TURN_SAMPLE_RATE) -> SmartTurnResult:
        started = perf_counter()
        features = extract_whisper_log_mel(audio, sample_rate=sample_rate)
        outputs = self.session.run(None, {self._input_name: features})
        raw = float(np.asarray(outputs[0]).reshape(-1)[0])
        # Support models outputting either sigmoid probability [0, 1] or raw logit.
        if raw < 0.0 or raw > 1.0:
            probability = 1.0 / (1.0 + math.exp(-max(-20.0, min(20.0, raw))))
        else:
            probability = raw
        elapsed_ms = (perf_counter() - started) * 1000.0
        return SmartTurnResult(
            complete=probability >= self.threshold,
            probability=probability,
            elapsed_ms=elapsed_ms,
        )
