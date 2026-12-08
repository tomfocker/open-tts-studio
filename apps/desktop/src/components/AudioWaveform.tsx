import { PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";

import type { AppTheme, WaveformStatus } from "../app-types";

export const WAVEFORM_SAMPLE_COUNT = 360;
export const WAVEFORM_MAX_ANALYSIS_BYTES = 64 * 1024 * 1024;
export const VIDEO_WAVEFORM_MAX_ANALYSIS_BYTES = 128 * 1024 * 1024;
export const SAMPLER_MIN_CLIP_SECONDS = 0.1;

export type AudioWaveformProps = {
  peaks: number[];
  status: WaveformStatus;
  theme: AppTheme;
  progressRatio?: number;
  selectionStartRatio?: number;
  selectionEndRatio?: number;
  editableSelection?: boolean;
  onSeekRatio?: (ratio: number) => void;
  onSelectionChange?: (boundary: "start" | "end", ratio: number) => void;
  onSelectionMove?: (startRatio: number, endRatio: number) => void;
  ariaLabel: string;
  className?: string;
};

export function clampWaveformRatio(value: number | undefined, fallback: number) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

export function buildWaveformPeaks(audioBuffer: AudioBuffer, peakCount = WAVEFORM_SAMPLE_COUNT) {
  const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, index) => audioBuffer.getChannelData(index));
  if (channels.length === 0 || audioBuffer.length === 0) {
    return [];
  }
  const bucketSize = Math.max(1, Math.ceil(audioBuffer.length / peakCount));
  const stepSize = Math.max(1, Math.floor(bucketSize / 1800));
  const peaks = Array.from({ length: peakCount }, (_, bucketIndex) => {
    const start = bucketIndex * bucketSize;
    const end = Math.min(audioBuffer.length, start + bucketSize);
    let peak = 0;
    for (let sampleIndex = start; sampleIndex < end; sampleIndex += stepSize) {
      for (const channel of channels) {
        peak = Math.max(peak, Math.abs(channel[sampleIndex] ?? 0));
      }
    }
    return peak;
  });
  const largestPeak = Math.max(...peaks, 0);
  return largestPeak > 0 ? peaks.map((peak) => peak / largestPeak) : peaks;
}

export async function decodeWaveformPeaks(audioData: ArrayBuffer, maximumBytes = WAVEFORM_MAX_ANALYSIS_BYTES) {
  if (audioData.byteLength > maximumBytes) {
    throw new Error("媒体文件较大，已跳过波形分析");
  }
  if (!window.AudioContext) {
    throw new Error("当前环境不支持音频波形分析");
  }
  const audioContext = new window.AudioContext();
  try {
    const decoded = await audioContext.decodeAudioData(audioData.slice(0));
    return buildWaveformPeaks(decoded);
  } finally {
    await audioContext.close().catch(() => undefined);
  }
}

export function AudioWaveform({
  peaks,
  status,
  theme,
  progressRatio = 0,
  selectionStartRatio = 0,
  selectionEndRatio = 1,
  editableSelection = false,
  onSeekRatio,
  onSelectionChange,
  onSelectionMove,
  ariaLabel,
  className
}: AudioWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragBoundaryRef = useRef<"start" | "end" | "selection" | null>(null);
  const dragStartRatioRef = useRef(0);
  const dragSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const selectionMovedRef = useRef(false);
  const startRatio = clampWaveformRatio(selectionStartRatio, 0);
  const endRatio = Math.max(startRatio, clampWaveformRatio(selectionEndRatio, 1));
  const currentRatio = clampWaveformRatio(progressRatio, 0);
  const interactive = Boolean(onSeekRatio || onSelectionChange || onSelectionMove);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    let frameId = 0;
    const draw = () => {
      const context = canvas.getContext("2d");
      const bounds = canvas.getBoundingClientRect();
      if (!context || bounds.width <= 0 || bounds.height <= 0) {
        return;
      }
      const pixelRatio = window.devicePixelRatio || 1;
      const width = Math.floor(bounds.width);
      const height = Math.floor(bounds.height);
      canvas.width = Math.max(1, Math.floor(width * pixelRatio));
      canvas.height = Math.max(1, Math.floor(height * pixelRatio));
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, width, height);
      const palette = theme === "dark"
        ? {
            background: "#101923",
            waveform: "rgba(132, 157, 174, 0.44)",
            selectedWaveform: "rgba(99, 201, 139, 0.84)",
            selectionMask: "rgba(2, 8, 13, 0.42)",
            selectionHandle: "rgba(116, 222, 157, 0.94)",
            progress: "rgba(148, 193, 221, 0.9)"
          }
        : {
            background: "rgba(222, 231, 239, 0.68)",
            waveform: "rgba(115, 137, 157, 0.44)",
            selectedWaveform: "rgba(69, 157, 101, 0.82)",
            selectionMask: "rgba(54, 68, 82, 0.15)",
            selectionHandle: "rgba(44, 127, 77, 0.9)",
            progress: "rgba(39, 76, 104, 0.92)"
          };
      context.fillStyle = palette.background;
      context.fillRect(0, 0, width, height);

      const selectedStart = startRatio * width;
      const selectedEnd = endRatio * width;
      if (peaks.length > 0) {
        const barWidth = Math.max(1, width / peaks.length - 1);
        for (let index = 0; index < peaks.length; index += 1) {
          const ratio = index / Math.max(1, peaks.length - 1);
          const x = ratio * width;
          const amplitude = Math.max(0, Math.min(1, peaks[index] ?? 0));
          const barHeight = Math.max(1, amplitude * Math.max(4, height - 12));
          const insideSelection = x >= selectedStart && x <= selectedEnd;
          context.fillStyle = insideSelection ? palette.selectedWaveform : palette.waveform;
          context.fillRect(x, (height - barHeight) / 2, barWidth, barHeight);
        }
      } else {
        context.fillStyle = palette.waveform;
        context.fillRect(0, Math.floor(height / 2), width, 1);
      }

      if (editableSelection) {
        context.fillStyle = palette.selectionMask;
        context.fillRect(0, 0, selectedStart, height);
        context.fillRect(selectedEnd, 0, Math.max(0, width - selectedEnd), height);
        context.fillStyle = palette.selectionHandle;
        context.fillRect(selectedStart - 1, 0, 2, height);
        context.fillRect(selectedEnd - 1, 0, 2, height);
      }

      if (currentRatio > 0) {
        const currentX = currentRatio * width;
        context.fillStyle = palette.progress;
        context.fillRect(currentX - 1, 0, 2, height);
      }
    };
    const queueDraw = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(draw);
    };
    const resizeObserver = new ResizeObserver(queueDraw);
    resizeObserver.observe(canvas);
    queueDraw();
    return () => {
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
    };
  }, [currentRatio, editableSelection, endRatio, peaks, startRatio, theme]);

  const getPointerRatio = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return clampWaveformRatio((event.clientX - bounds.left) / Math.max(1, bounds.width), 0);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!interactive) {
      return;
    }
    const ratio = getPointerRatio(event);
    if (editableSelection && onSelectionChange) {
      const handleThreshold = 0.035;
      if (Math.abs(ratio - startRatio) <= handleThreshold || ratio < startRatio) {
        dragBoundaryRef.current = "start";
        onSelectionChange("start", ratio);
      } else if (Math.abs(ratio - endRatio) <= handleThreshold || ratio > endRatio) {
        dragBoundaryRef.current = "end";
        onSelectionChange("end", ratio);
      } else {
        dragBoundaryRef.current = "selection";
        dragStartRatioRef.current = ratio;
        dragSelectionRef.current = { start: startRatio, end: endRatio };
        selectionMovedRef.current = false;
      }
    } else {
      onSeekRatio?.(ratio);
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const boundary = dragBoundaryRef.current;
    if (!boundary) {
      return;
    }
    if (boundary === "selection") {
      const selection = dragSelectionRef.current;
      if (!selection || !onSelectionMove) {
        return;
      }
      const delta = getPointerRatio(event) - dragStartRatioRef.current;
      const width = selection.end - selection.start;
      const nextStart = Math.max(0, Math.min(1 - width, selection.start + delta));
      onSelectionMove(nextStart, nextStart + width);
      if (Math.abs(delta) > 0.002) {
        selectionMovedRef.current = true;
      }
      return;
    }
    if (!onSelectionChange) {
      return;
    }
    onSelectionChange(boundary, getPointerRatio(event));
  };

  const endPointerDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragBoundaryRef.current === "selection" && !selectionMovedRef.current) {
      onSeekRatio?.(getPointerRatio(event));
    }
    dragBoundaryRef.current = null;
    dragSelectionRef.current = null;
    selectionMovedRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const statusLabel = status === "loading" ? "正在分析真实波形…" : status === "unavailable" ? "此音频无法分析波形" : "";
  return (
    <button
      className={["audioWaveform", className].filter(Boolean).join(" ")}
      type="button"
      disabled={!interactive}
      aria-label={ariaLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointerDrag}
      onPointerCancel={endPointerDrag}
      onKeyDown={(event) => {
        if (!onSeekRatio || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) {
          return;
        }
        event.preventDefault();
        onSeekRatio(clampWaveformRatio(currentRatio + (event.key === "ArrowRight" ? 0.03 : -0.03), 0));
      }}
    >
      <canvas ref={canvasRef} aria-hidden="true" />
      {statusLabel && <span className="audioWaveformStatus">{statusLabel}</span>}
    </button>
  );
}
