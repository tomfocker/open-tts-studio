"""Silero VAD turn state machine reused from Whispera.

Source: maomao-2001/Whispera, commit 6a14c7092b0d6ba9aead2c2365d981e01b8f99d3
License: Apache-2.0 (see THIRD_PARTY_NOTICES.md).

Only the import of onnxruntime is deferred so the rest of OpenTTS can still
start and report a clear install error before the optional realtime runtime is
installed.  The VAD model invocation and turn-state logic are otherwise kept
intentionally aligned with Whispera's implementation.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass
from time import perf_counter

import numpy as np


class SileroVAD:
    """Small ONNXRuntime wrapper around the Silero VAD model."""

    def __init__(self, path: str):
        try:
            import onnxruntime as ort
        except ImportError as exc:  # pragma: no cover - exercised in packaged setup
            raise RuntimeError("实时语音交互需要 onnxruntime；请更新 OpenTTS 运行时依赖。") from exc
        opts = ort.SessionOptions()
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 1
        opts.log_severity_level = 4
        self.session = ort.InferenceSession(
            path,
            providers=["CPUExecutionProvider"],
            sess_options=opts,
        )
        self.h = np.zeros((2, 1, 64), dtype=np.float32)
        self.c = np.zeros((2, 1, 64), dtype=np.float32)

    def reset(self) -> None:
        self.h[:] = 0
        self.c[:] = 0

    def __call__(self, chunk: np.ndarray, sample_rate: int = 16000) -> float:
        out, self.h, self.c = self.session.run(
            None,
            {
                "input": chunk.reshape(1, -1).astype(np.float32),
                "h": self.h,
                "c": self.c,
                "sr": np.array(sample_rate, dtype="int64"),
            },
        )
        return float(out[0][0])


@dataclass
class VADConfig:
    sample_rate: int = 16000
    threshold: float = 0.5
    min_speech_ms: int = 128
    # Two-stage full-duplex barge-in while the assistant is generating/playing:
    # 1) After barge_in_duck_ms above elevated threshold, emit "duck" so the client
    #    drops speaker gain by ~17 dB (causal echo test: speaker echo vanishes while
    #    real human voice continues).
    # 2) If voice disappears for barge_in_unduck_silence_ms, emit "unduck" to smoothly
    #    restore volume with zero cut words; if voice persists to barge_in_min_speech_ms,
    #    emit "interrupt" for confirmed barge-in.
    barge_in_threshold_delta: float = 0.18
    barge_in_duck_ms: int = 128
    barge_in_unduck_silence_ms: int = 192
    barge_in_min_speech_ms: int = 320
    min_silence_ms: int = 800
    chunk_window: int = 1024
    preroll_ms: int = 1000
    # When a semantic Smart Turn v3 detector is attached, probe after a short
    # pause instead of waiting the full fixed silence window, and allow longer
    # thinking pauses up to max_silence_ms when speech sounds incomplete.
    smart_turn_min_silence_ms: int = 320
    smart_turn_recheck_ms: int = 256
    smart_turn_max_silence_ms: int = 1600


@dataclass
class VADTurnTiming:
    speech_started_at: float | None = None
    last_speech_at: float | None = None
    speech_end_at: float | None = None
    speech_finished_at_est: float | None = None
    vad_tail_ms: float | None = None
    speech_duration_ms: float | None = None
    buffered_audio_ms: float | None = None
    turn_detect_ms: float | None = None
    turn_probability: float | None = None
    turn_detector_used: bool = False


class RealtimeSession:
    """Voice turn state machine derived from Whispera's VAD session + optional Smart Turn v3."""

    def __init__(self, vad_path: str, config: VADConfig | None = None, *, turn_detector=None):
        self.config = config or VADConfig()
        self.vad = SileroVAD(vad_path)
        self.turn_detector = turn_detector
        self.min_speech = int(self.config.sample_rate * self.config.min_speech_ms / 1000)
        self.barge_in_min_speech = max(
            self.min_speech,
            int(self.config.sample_rate * self.config.barge_in_min_speech_ms / 1000),
        )
        raw_duck = int(self.config.sample_rate * max(0, self.config.barge_in_duck_ms) / 1000)
        self.barge_in_duck = raw_duck if 0 < raw_duck < self.barge_in_min_speech else 0
        self.barge_in_unduck_silence = max(
            self.config.chunk_window,
            int(self.config.sample_rate * max(64, self.config.barge_in_unduck_silence_ms) / 1000),
        )
        self.min_silence = int(self.config.sample_rate * self.config.min_silence_ms / 1000)
        self.smart_turn_min_silence = int(self.config.sample_rate * self.config.smart_turn_min_silence_ms / 1000)
        self.smart_turn_recheck = max(
            self.config.chunk_window,
            int(self.config.sample_rate * self.config.smart_turn_recheck_ms / 1000),
        )
        self.smart_turn_max_silence = max(
            self.min_silence,
            int(self.config.sample_rate * self.config.smart_turn_max_silence_ms / 1000),
        )
        self.preroll_frames = max(
            1,
            math.ceil((self.config.sample_rate * self.config.preroll_ms / 1000) / self.config.chunk_window),
        )
        self.reset()

    def reset(self) -> None:
        self.vad.reset()
        self.buffer: list[np.ndarray] = []
        self.ring: deque[np.ndarray] = deque(maxlen=self.preroll_frames)
        # Browser AudioWorklets normally deliver tiny render quanta (often
        # 128 source-rate samples).  Silero requires complete 1024-sample
        # windows at 16 kHz, so retain partial transport packets instead of
        # padding every packet into a fake 64 ms VAD frame.
        self._input_buffer = np.array([], dtype=np.float32)
        self.speaking = False
        self.generating = False
        self.ducked = False
        self.interrupt = False
        self.speech_samples = 0
        self.silence_samples = 0
        self.tail_silence = 0
        self._next_turn_check_silence = self.smart_turn_min_silence
        self._last_turn_detect_ms: float | None = None
        self._last_turn_probability: float | None = None
        self._speech_started_at: float | None = None
        self._last_speech_at: float | None = None
        self._completed_turn_timing: VADTurnTiming | None = None

    def _finalize_speech_end(
        self,
        frame_processed_at: float,
        *,
        turn_detect_ms: float | None = None,
        turn_probability: float | None = None,
        turn_detector_used: bool = False,
    ) -> str:
        if self.tail_silence > 1:
            del self.buffer[-(self.tail_silence - 1) :]
        buffered_samples = sum(len(item) for item in self.buffer)
        vad_tail_ms = (self.silence_samples / self.config.sample_rate) * 1000.0
        speech_duration_ms = None
        if self._speech_started_at is not None and self._last_speech_at is not None:
            speech_duration_ms = (self._last_speech_at - self._speech_started_at) * 1000.0
        self._completed_turn_timing = VADTurnTiming(
            speech_started_at=self._speech_started_at,
            last_speech_at=self._last_speech_at,
            speech_end_at=frame_processed_at,
            speech_finished_at_est=frame_processed_at - (vad_tail_ms / 1000.0),
            vad_tail_ms=vad_tail_ms,
            speech_duration_ms=speech_duration_ms,
            buffered_audio_ms=(buffered_samples / self.config.sample_rate) * 1000.0,
            turn_detect_ms=turn_detect_ms,
            turn_probability=turn_probability,
            turn_detector_used=turn_detector_used,
        )
        self.speaking = False
        self.ducked = False
        self.speech_samples = 0
        self.silence_samples = 0
        self.tail_silence = 0
        self._next_turn_check_silence = self.smart_turn_min_silence
        self._speech_started_at = None
        self._last_speech_at = None
        self.ring.clear()
        self.vad.reset()
        return "speech_end"

    def force_end_speech(self) -> bool:
        """Immediately finish the current buffered utterance (used by Push-to-Talk)."""
        if self._input_buffer.size:
            self.buffer.append(self._input_buffer)
            self._input_buffer = np.array([], dtype=np.float32)
        if not self.buffer and self.ring:
            # Short PTT utterances (e.g. "好", "继续") may stay below min_speech_ms
            # and land only in the preroll ring; fall back to ring frames so PTT
            # never silently drops brief commands.
            self.buffer = list(self.ring)
            self.ring.clear()
        if not self.buffer:
            return False
        now = perf_counter()
        self._finalize_speech_end(now, turn_detector_used=False)
        return True

    def push_chunk(self, chunk: np.ndarray) -> str:
        window = self.config.chunk_window
        incoming = np.asarray(chunk, dtype=np.float32).reshape(-1)
        if incoming.size:
            self._input_buffer = np.concatenate((self._input_buffer, incoming))

        while self._input_buffer.size >= window:
            frame = self._input_buffer[:window]
            self._input_buffer = self._input_buffer[window:]
            probability = self.vad(frame, self.config.sample_rate)
            frame_processed_at = perf_counter()
            if self.generating and not self.speaking:
                if self.ducked:
                    # Once speaker volume is already ducked by ~17 dB, residual echo drops sharply
                    # while real human speech stays clear above a slightly relaxed threshold.
                    active_threshold = min(0.82, max(0.55, self.config.threshold + 0.05))
                else:
                    active_threshold = min(0.88, max(0.70, self.config.threshold + self.config.barge_in_threshold_delta))
            else:
                active_threshold = self.config.threshold
            active_min_speech = self.barge_in_min_speech if (self.generating and not self.speaking) else self.min_speech
            if probability > active_threshold:
                self.silence_samples = 0
                self.tail_silence = 0
                self._next_turn_check_silence = self.smart_turn_min_silence
                if self.speech_samples == 0:
                    self._speech_started_at = frame_processed_at
                self._last_speech_at = frame_processed_at
                self.speech_samples += len(frame)
                self.buffer.append(frame)
                if self.speech_samples >= active_min_speech and not self.speaking:
                    self.speaking = True
                    self.ducked = False
                    self.buffer = list(self.ring) + self.buffer
                    self.ring.clear()
                if self.generating and self.speaking:
                    self.interrupt = True
                    return "interrupt"
                if (
                    self.generating
                    and not self.speaking
                    and not self.ducked
                    and self.barge_in_duck > 0
                    and self.speech_samples >= self.barge_in_duck
                ):
                    self.ducked = True
                    return "duck"
            elif self.speaking:
                self.silence_samples += len(frame)
                self.tail_silence += 1
                self.buffer.append(frame)
                if self.turn_detector is not None:
                    if self.silence_samples >= self.smart_turn_max_silence:
                        return self._finalize_speech_end(
                            frame_processed_at,
                            turn_detect_ms=self._last_turn_detect_ms,
                            turn_probability=self._last_turn_probability,
                            turn_detector_used=True,
                        )
                    if self.silence_samples >= self._next_turn_check_silence:
                        candidate_audio = np.concatenate(self.buffer) if self.buffer else np.array([], dtype=np.float32)
                        prediction = self.turn_detector.predict(candidate_audio, sample_rate=self.config.sample_rate)
                        self._last_turn_detect_ms = prediction.elapsed_ms
                        self._last_turn_probability = prediction.probability
                        if prediction.complete:
                            return self._finalize_speech_end(
                                frame_processed_at,
                                turn_detect_ms=prediction.elapsed_ms,
                                turn_probability=prediction.probability,
                                turn_detector_used=True,
                            )
                        self._next_turn_check_silence = self.silence_samples + self.smart_turn_recheck
                elif self.silence_samples >= self.min_silence:
                    return self._finalize_speech_end(frame_processed_at, turn_detector_used=False)
            elif self.ducked:
                if not self.generating:
                    self.ducked = False
                    self.buffer.clear()
                    self.speech_samples = 0
                    self.silence_samples = 0
                    self._speech_started_at = None
                    self._last_speech_at = None
                    self.ring.append(frame)
                    return "unduck"
                self.silence_samples += len(frame)
                self.buffer.append(frame)
                if self.silence_samples >= self.barge_in_unduck_silence:
                    self.ducked = False
                    self.buffer.clear()
                    self.speech_samples = 0
                    self.silence_samples = 0
                    self._speech_started_at = None
                    self._last_speech_at = None
                    self.ring.append(frame)
                    return "unduck"
            else:
                if self.speech_samples > 0:
                    self.buffer.clear()
                self.speech_samples = 0
                self.silence_samples = 0
                self._speech_started_at = None
                self._last_speech_at = None
                self.ring.append(frame)
        return "listening"

    def get_audio(self) -> np.ndarray:
        audio = np.concatenate(self.buffer) if self.buffer else np.array([], dtype=np.float32)
        self.buffer.clear()
        return audio

    def consume_completed_timing(self) -> VADTurnTiming | None:
        timing = self._completed_turn_timing
        self._completed_turn_timing = None
        return timing
