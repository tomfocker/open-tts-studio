"""CPU zero-VRAM realtime ASR abstraction (SenseVoice CPU + optional sherpa-onnx).

Keeping ASR off the GPU reserves 100% of a 12 GB card's VRAM and compute for
Breeze TTS 2.0 (or VoxCPM2), and lets speech recognition run concurrently with
TTS synthesis without acquiring ``local_gpu_generation_lock``.
"""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
from typing import Protocol

import numpy as np

from tts_api.adapters.sensevoice import SenseVoiceTranscriber
from tts_api.config import MODEL_STORE_ROOT, Settings


@dataclass(frozen=True)
class RealtimeAsrCapabilities:
    backend: str  # "sherpa_onnx" | "sensevoice_cpu" | "sensevoice_gpu"
    streaming_partial: bool
    device: str
    model_path: str | None = None


class RealtimeAsrStream(Protocol):
    def accept_chunk(self, samples_float32: np.ndarray) -> str | None:
        """Feed 16 kHz mono float32 audio; optionally return updated partial transcript."""
        ...

    def finalize(self, full_pcm16: bytes, *, language: str = "auto") -> str:
        """Produce the final transcript when a user turn finishes."""
        ...

    def reset(self) -> None:
        ...


def resolve_sherpa_onnx_model_dir(settings: Settings | None = None) -> Path | None:
    """Find an optional local streaming sherpa-onnx Paraformer/Zipformer model directory."""
    configured = os.environ.get("OPEN_TTS_REALTIME_SHERPA_MODEL_DIR", "").strip()
    candidates: list[Path] = []
    if configured:
        candidates.append(Path(configured).expanduser())

    roots: list[Path] = [MODEL_STORE_ROOT / "realtime"]
    if settings is not None:
        roots.append(settings.workspace_root / "models" / "realtime")

    for root in roots:
        if not root.is_dir():
            continue
        for entry in sorted(root.iterdir()):
            if entry.is_dir() and "sherpa" in entry.name.lower():
                candidates.append(entry)

    for directory in candidates:
        if not directory.is_dir():
            continue
        tokens = directory / "tokens.txt"
        if not tokens.is_file():
            continue
        has_paraformer = any(directory.glob("encoder*.onnx")) and any(directory.glob("decoder*.onnx"))
        has_transducer = has_paraformer and any(directory.glob("joiner*.onnx"))
        if has_transducer or has_paraformer:
            return directory
    return None


def _pick_onnx(directory: Path, prefix: str) -> str | None:
    int8 = sorted(directory.glob(f"{prefix}*.int8.onnx"))
    if int8:
        return str(int8[0])
    plain = sorted(directory.glob(f"{prefix}*.onnx"))
    return str(plain[0]) if plain else None


class SherpaOnnxRecognizerHolder:
    """Process-wide lazy holder for a CPU streaming sherpa-onnx OnlineRecognizer."""

    def __init__(self, model_dir: Path, *, num_threads: int = 2):
        import sherpa_onnx  # type: ignore[import-not-found]

        self.model_dir = model_dir
        tokens = str(model_dir / "tokens.txt")
        encoder = _pick_onnx(model_dir, "encoder")
        decoder = _pick_onnx(model_dir, "decoder")
        joiner = _pick_onnx(model_dir, "joiner")
        if not encoder or not decoder:
            raise FileNotFoundError(f"sherpa-onnx 模型目录缺少 encoder/decoder ONNX：{model_dir}")

        if joiner:
            self.recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
                tokens=tokens,
                encoder=encoder,
                decoder=decoder,
                joiner=joiner,
                num_threads=num_threads,
                sample_rate=16_000,
                feature_dim=80,
                decoding_method="greedy_search",
                provider="cpu",
            )
        else:
            self.recognizer = sherpa_onnx.OnlineRecognizer.from_paraformer(
                tokens=tokens,
                encoder=encoder,
                decoder=decoder,
                num_threads=num_threads,
                sample_rate=16_000,
                feature_dim=80,
                provider="cpu",
            )


_sherpa_holders: dict[str, SherpaOnnxRecognizerHolder] = {}


def get_sherpa_holder(settings: Settings) -> SherpaOnnxRecognizerHolder | None:
    model_dir = resolve_sherpa_onnx_model_dir(settings)
    if model_dir is None:
        return None
    key = str(model_dir.resolve())
    holder = _sherpa_holders.get(key)
    if holder is not None:
        return holder
    try:
        holder = SherpaOnnxRecognizerHolder(model_dir)
    except Exception:
        return None
    _sherpa_holders[key] = holder
    return holder


class SherpaStreamingAsrStream:
    """True CPU streaming ASR emitting partial text during speech and ~0ms finalization."""

    def __init__(self, holder: SherpaOnnxRecognizerHolder):
        self._holder = holder
        self._stream = holder.recognizer.create_stream()
        self._last_partial = ""

    def accept_chunk(self, samples_float32: np.ndarray) -> str | None:
        if samples_float32.size == 0:
            return None
        self._stream.accept_waveform(16_000, samples_float32.tolist())
        while self._holder.recognizer.is_ready(self._stream):
            self._holder.recognizer.decode_stream(self._stream)
        text = str(self._holder.recognizer.get_result(self._stream) or "").strip()
        if text and text != self._last_partial:
            self._last_partial = text
            return text
        return None

    def finalize(self, full_pcm16: bytes, *, language: str = "auto") -> str:
        del full_pcm16, language
        # Flush trailing frames with short silence padding so the final syllable decodes cleanly.
        self._stream.accept_waveform(16_000, [0.0] * 3200)
        self._stream.input_finished()
        while self._holder.recognizer.is_ready(self._stream):
            self._holder.recognizer.decode_stream(self._stream)
        text = str(self._holder.recognizer.get_result(self._stream) or "").strip()
        self.reset()
        return text

    def reset(self) -> None:
        self._stream = self._holder.recognizer.create_stream()
        self._last_partial = ""


class SenseVoiceMemoryAsrStream:
    """Zero-install CPU/memory-direct SenseVoice ASR stream."""

    def __init__(self, settings: Settings):
        self._settings = settings

    def accept_chunk(self, samples_float32: np.ndarray) -> str | None:
        del samples_float32
        return None

    def finalize(self, full_pcm16: bytes, *, language: str = "auto") -> str:
        transcriber = SenseVoiceTranscriber(self._settings)
        return transcriber.transcribe_pcm16(full_pcm16, language=language)

    def reset(self) -> None:
        return None


def create_realtime_asr_stream(
    settings: Settings,
    *,
    preferred_backend: str = "auto",
) -> tuple[RealtimeAsrStream, RealtimeAsrCapabilities]:
    backend = (preferred_backend or "auto").strip().lower()
    if backend in {"auto", "sherpa_onnx", "sherpa"}:
        holder = get_sherpa_holder(settings)
        if holder is not None:
            return (
                SherpaStreamingAsrStream(holder),
                RealtimeAsrCapabilities(
                    backend="sherpa_onnx",
                    streaming_partial=True,
                    device="cpu",
                    model_path=str(holder.model_dir),
                ),
            )
    device = settings.sensevoice_device or "cpu"
    return (
        SenseVoiceMemoryAsrStream(settings),
        RealtimeAsrCapabilities(
            backend="sensevoice_cpu" if device == "cpu" else "sensevoice_gpu",
            streaming_partial=False,
            device=device,
            model_path=str(settings.sensevoice_model_dir),
        ),
    )
