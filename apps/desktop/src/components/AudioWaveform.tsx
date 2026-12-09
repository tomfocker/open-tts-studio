import { Focus, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AppTheme, WaveformStatus } from "../app-types";
import "./audio-waveform.css";

export const WAVEFORM_SAMPLE_COUNT = 2400;
export const WAVEFORM_MAX_ANALYSIS_BYTES = 64 * 1024 * 1024;
export const VIDEO_WAVEFORM_MAX_ANALYSIS_BYTES = 128 * 1024 * 1024;
export const SAMPLER_MIN_CLIP_SECONDS = 0.1;
export const WAVEFORM_MIN_ZOOM = 1;
export const WAVEFORM_MAX_ZOOM = 32;

export type AudioWaveformProps = {
  peaks: number[];
  status: WaveformStatus;
  theme: AppTheme;
  durationSeconds?: number;
  minSelectionSeconds?: number;
  progressRatio?: number;
  selectionStartRatio?: number;
  selectionEndRatio?: number;
  editableSelection?: boolean;
  zoomable?: boolean;
  compact?: boolean;
  onSeekRatio?: (ratio: number) => void;
  onSelectionChange?: (boundary: "start" | "end", ratio: number) => void;
  onSelectionMove?: (startRatio: number, endRatio: number) => void;
  onSelectionRangeChange?: (startRatio: number, endRatio: number) => void;
  ariaLabel: string;
  className?: string;
};

type DragMode = "start" | "end" | "move" | "brush" | "pan" | null;
type HoverMode = "start" | "end" | "move" | "brush" | null;

export function clampWaveformRatio(value: number | undefined, fallback: number) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

export function formatWaveformClock(seconds: number, showTenths = false): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  if (showTenths) {
    return `${mins}:${secs.toFixed(1).padStart(4, "0")}`;
  }
  return `${mins}:${String(Math.floor(secs)).padStart(2, "0")}`;
}

export function computeZoomViewport(
  currentStart: number,
  currentEnd: number,
  targetZoom: number,
  anchorRatio: number
): { start: number; end: number } {
  const clampedZoom = Math.max(WAVEFORM_MIN_ZOOM, Math.min(WAVEFORM_MAX_ZOOM, targetZoom));
  if (clampedZoom <= 1.001) {
    return { start: 0, end: 1 };
  }
  const currentSpan = Math.max(1 / WAVEFORM_MAX_ZOOM, currentEnd - currentStart);
  const nextSpan = 1 / clampedZoom;
  const anchor = clampWaveformRatio(anchorRatio, (currentStart + currentEnd) / 2);
  const relative = Math.max(0, Math.min(1, (anchor - currentStart) / currentSpan));
  let nextStart = anchor - relative * nextSpan;
  nextStart = Math.max(0, Math.min(1 - nextSpan, nextStart));
  return { start: nextStart, end: Math.min(1, nextStart + nextSpan) };
}

export function computeFitSelectionViewport(
  selectionStart: number,
  selectionEnd: number
): { start: number; end: number } {
  const start = clampWaveformRatio(selectionStart, 0);
  const end = Math.max(start, clampWaveformRatio(selectionEnd, 1));
  const span = end - start;
  if (span <= 0.0005 || span >= 0.94) {
    return { start: 0, end: 1 };
  }
  const targetSpan = Math.max(1 / WAVEFORM_MAX_ZOOM, Math.min(1, span * 1.32));
  const center = (start + end) / 2;
  const nextStart = Math.max(0, Math.min(1 - targetSpan, center - targetSpan / 2));
  return { start: nextStart, end: Math.min(1, nextStart + targetSpan) };
}

export function computeRulerStepSeconds(visibleDuration: number, widthPx: number): number {
  if (!Number.isFinite(visibleDuration) || visibleDuration <= 0 || widthPx <= 0) {
    return 10;
  }
  const targetTickCount = Math.max(3, Math.floor(widthPx / 78));
  const rawStep = visibleDuration / targetTickCount;
  const candidates = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const step of candidates) {
    if (step >= rawStep) {
      return step;
    }
  }
  return 600;
}

export function buildWaveformPeaks(audioBuffer: AudioBuffer, peakCount = WAVEFORM_SAMPLE_COUNT) {
  const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, index) => audioBuffer.getChannelData(index));
  if (channels.length === 0 || audioBuffer.length === 0) {
    return [];
  }
  const effectiveCount = Math.min(peakCount, Math.max(1, audioBuffer.length));
  const bucketSize = Math.max(1, Math.ceil(audioBuffer.length / effectiveCount));
  const stepSize = Math.max(1, Math.floor(bucketSize / 256));
  const peaks = Array.from({ length: effectiveCount }, (_, bucketIndex) => {
    const start = bucketIndex * bucketSize;
    const end = Math.min(audioBuffer.length, start + bucketSize);
    let peak = 0;
    for (let sampleIndex = start; sampleIndex < end; sampleIndex += stepSize) {
      for (const channel of channels) {
        const value = Math.abs(channel[sampleIndex] ?? 0);
        if (value > peak) peak = value;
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

function zoomToSliderValue(zoom: number): number {
  const clamped = Math.max(WAVEFORM_MIN_ZOOM, Math.min(WAVEFORM_MAX_ZOOM, zoom));
  return Math.round((Math.log2(clamped) / Math.log2(WAVEFORM_MAX_ZOOM)) * 100);
}

function sliderValueToZoom(sliderValue: number): number {
  const normalized = Math.max(0, Math.min(1, sliderValue / 100));
  return Math.pow(WAVEFORM_MAX_ZOOM, normalized);
}

export function AudioWaveform({
  peaks,
  status,
  theme,
  durationSeconds = 0,
  minSelectionSeconds = SAMPLER_MIN_CLIP_SECONDS,
  progressRatio = 0,
  selectionStartRatio = 0,
  selectionEndRatio = 1,
  editableSelection = false,
  zoomable,
  compact = false,
  onSeekRatio,
  onSelectionChange,
  onSelectionMove,
  onSelectionRangeChange,
  ariaLabel,
  className
}: AudioWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveButtonRef = useRef<HTMLButtonElement | null>(null);
  const minimapRef = useRef<HTMLDivElement | null>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [viewport, setViewport] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const [hoverMode, setHoverMode] = useState<HoverMode>(null);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [activeDragMode, setActiveDragMode] = useState<DragMode>(null);

  const dragModeRef = useRef<DragMode>(null);
  const dragDownClientXRef = useRef(0);
  const dragLastClientXRef = useRef(0);
  const dragAnchorRatioRef = useRef(0);
  const dragFixedEdgeRatioRef = useRef(0);
  const dragOriginalSelectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 1 });
  const dragOriginalViewportRef = useRef<{ start: number; end: number }>({ start: 0, end: 1 });
  const dragMovedRef = useRef(false);
  const minimapDragRef = useRef<{ startX: number; origStart: number; span: number } | null>(null);

  const startRatio = clampWaveformRatio(selectionStartRatio, 0);
  const endRatio = Math.max(startRatio, clampWaveformRatio(selectionEndRatio, 1));
  const currentRatio = clampWaveformRatio(progressRatio, 0);
  const showEditorChrome = Boolean(zoomable ?? editableSelection);
  const interactive = Boolean(onSeekRatio || onSelectionChange || onSelectionMove || onSelectionRangeChange);
  const viewSpan = Math.max(1 / WAVEFORM_MAX_ZOOM, viewport.end - viewport.start);
  const zoom = 1 / viewSpan;
  const isZoomed = zoom > 1.02;

  const minSelectionRatio = useMemo(() => {
    if (durationSeconds > 0 && minSelectionSeconds > 0) {
      return Math.min(0.5, minSelectionSeconds / durationSeconds);
    }
    return 0.002;
  }, [durationSeconds, minSelectionSeconds]);

  // Reset zoom when switching to a brand-new audio file
  const prevDurationRef = useRef(durationSeconds);
  const prevPeaksRef = useRef(peaks);
  useEffect(() => {
    const durationChanged = Math.abs(prevDurationRef.current - durationSeconds) > 0.25;
    const peaksCleared = peaks.length === 0 && prevPeaksRef.current.length > 0;
    if (durationChanged || peaksCleared) {
      setViewport({ start: 0, end: 1 });
    }
    prevDurationRef.current = durationSeconds;
    prevPeaksRef.current = peaks;
  }, [durationSeconds, peaks]);

  const emitSelectionRange = useCallback((rawStart: number, rawEnd: number) => {
    let nextStart = clampWaveformRatio(Math.min(rawStart, rawEnd), 0);
    let nextEnd = clampWaveformRatio(Math.max(rawStart, rawEnd), 1);
    if (nextEnd - nextStart < minSelectionRatio) {
      if (nextStart + minSelectionRatio <= 1) {
        nextEnd = nextStart + minSelectionRatio;
      } else {
        nextStart = Math.max(0, 1 - minSelectionRatio);
        nextEnd = 1;
      }
    }
    if (onSelectionRangeChange) {
      onSelectionRangeChange(nextStart, nextEnd);
    } else if (onSelectionMove) {
      onSelectionMove(nextStart, nextEnd);
    } else if (onSelectionChange) {
      onSelectionChange("start", nextStart);
      onSelectionChange("end", nextEnd);
    }
  }, [minSelectionRatio, onSelectionChange, onSelectionMove, onSelectionRangeChange]);

  const clientXToRatio = useCallback((clientX: number, bounds: DOMRect) => {
    const padX = 8;
    const usableW = Math.max(1, bounds.width - padX * 2);
    const localFraction = (clientX - bounds.left - padX) / usableW;
    const { start, end } = viewportRef.current;
    return clampWaveformRatio(start + localFraction * (end - start), 0);
  }, []);

  const ratioToCanvasX = useCallback((ratio: number, width: number) => {
    const padX = 8;
    const usableW = Math.max(1, width - padX * 2);
    const { start, end } = viewportRef.current;
    return padX + ((ratio - start) / Math.max(1 / WAVEFORM_MAX_ZOOM, end - start)) * usableW;
  }, []);

  const hitTestMode = useCallback((clientX: number, clientY: number, bounds: DOMRect, shiftKey: boolean): HoverMode => {
    if (!editableSelection) {
      return null;
    }
    const pxX = clientX - bounds.left;
    const pxY = clientY - bounds.top;
    const rulerH = durationSeconds > 0 ? 20 : 0;
    const selStartX = ratioToCanvasX(startRatio, bounds.width);
    const selEndX = ratioToCanvasX(endRatio, bounds.width);
    const handleTolerance = 9;
    const distStart = Math.abs(pxX - selStartX);
    const distEnd = Math.abs(pxX - selEndX);

    if (distStart <= handleTolerance && distStart <= distEnd) {
      return "start";
    }
    if (distEnd <= handleTolerance) {
      return "end";
    }
    const selWidthPx = selEndX - selStartX;
    const insideSelection = pxX > selStartX + handleTolerance && pxX < selEndX - handleTolerance;
    if (insideSelection && (shiftKey || (selWidthPx >= 46 && pxY >= rulerH && pxY <= rulerH + 20))) {
      return "move";
    }
    return "brush";
  }, [durationSeconds, editableSelection, endRatio, ratioToCanvasX, startRatio]);

  // Wheel zoom (centered on cursor) and Shift+Wheel / horizontal trackpad pan
  useEffect(() => {
    const button = waveButtonRef.current;
    if (!button || !showEditorChrome) {
      return;
    }
    const handleWheel = (event: WheelEvent) => {
      const bounds = button.getBoundingClientRect();
      if (bounds.width <= 0) return;

      const isHorizontalPan = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const { start, end } = viewportRef.current;
      const span = end - start;

      if (isHorizontalPan) {
        if (span >= 0.999) return;
        event.preventDefault();
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        const shift = (delta / 420) * span;
        const nextStart = Math.max(0, Math.min(1 - span, start + shift));
        setViewport({ start: nextStart, end: Math.min(1, nextStart + span) });
        return;
      }

      // Let parent scroll naturally if already at 1x and user scrolls down without Ctrl
      const currentZoom = 1 / Math.max(1 / WAVEFORM_MAX_ZOOM, span);
      if (currentZoom <= 1.001 && event.deltaY > 0 && !event.ctrlKey) {
        return;
      }

      event.preventDefault();
      const anchor = clientXToRatio(event.clientX, bounds);
      const factor = event.deltaY < 0 ? 1.26 : 1 / 1.26;
      setViewport(computeZoomViewport(start, end, currentZoom * factor, anchor));
    };

    button.addEventListener("wheel", handleWheel, { passive: false });
    return () => button.removeEventListener("wheel", handleWheel);
  }, [clientXToRatio, showEditorChrome]);

  // Main waveform canvas render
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

      const cs = getComputedStyle(document.documentElement);
      const ac = cs.getPropertyValue("--accent").trim() || "#4f7cff";
      const ac2 = cs.getPropertyValue("--accent-2").trim() || "#22d3ee";
      const ac3 = cs.getPropertyValue("--accent-3").trim() || "#8b5cf6";
      const wellBg = cs.getPropertyValue("--surface-well").trim() || (theme === "dark" ? "#101522" : "#e9eff8");

      const grad = context.createLinearGradient(0, 0, width, 0);
      grad.addColorStop(0, ac2);
      grad.addColorStop(0.5, ac);
      grad.addColorStop(1, ac3);

      const isDark = theme === "dark" || document.documentElement.dataset.theme === "dark";
      const palette = isDark
        ? {
            background: wellBg,
            rulerBg: "rgba(15, 23, 38, 0.78)",
            rulerLine: "rgba(148, 163, 184, 0.22)",
            rulerText: "rgba(203, 213, 225, 0.78)",
            waveform: "rgba(148, 163, 194, 0.28)",
            selectionFill: "rgba(79, 124, 255, 0.14)",
            selectionMask: "rgba(6, 10, 18, 0.48)",
            selectionHandle: ac,
            movePillBg: "rgba(79, 124, 255, 0.28)",
            movePillText: "#e2e8f0",
            hoverLine: "rgba(226, 232, 240, 0.45)",
            hudBg: "rgba(15, 23, 42, 0.88)",
            hudText: "#f8fafc",
            progress: ac
          }
        : {
            background: wellBg,
            rulerBg: "rgba(241, 246, 252, 0.88)",
            rulerLine: "rgba(100, 118, 152, 0.2)",
            rulerText: "rgba(71, 85, 105, 0.86)",
            waveform: "rgba(100, 118, 152, 0.28)",
            selectionFill: "rgba(79, 124, 255, 0.08)",
            selectionMask: "rgba(20, 32, 56, 0.13)",
            selectionHandle: ac,
            movePillBg: "rgba(79, 124, 255, 0.16)",
            movePillText: "#1e3a8a",
            hoverLine: "rgba(51, 65, 85, 0.35)",
            hudBg: "rgba(15, 23, 42, 0.84)",
            hudText: "#ffffff",
            progress: ac
          };

      context.fillStyle = palette.background;
      context.fillRect(0, 0, width, height);

      const padX = 8;
      const usableW = Math.max(1, width - padX * 2);
      const rulerH = showEditorChrome && durationSeconds > 0 ? 20 : 0;
      const waveTop = rulerH;
      const waveH = Math.max(12, height - waveTop);

      const vStart = viewport.start;
      const vEnd = viewport.end;
      const vSpan = Math.max(1 / WAVEFORM_MAX_ZOOM, vEnd - vStart);
      const toX = (r: number) => padX + ((r - vStart) / vSpan) * usableW;

      const selectedStartX = toX(startRatio);
      const selectedEndX = toX(endRatio);

      // Draw time ruler
      if (rulerH > 0) {
        context.fillStyle = palette.rulerBg;
        context.fillRect(0, 0, width, rulerH);
        context.fillStyle = palette.rulerLine;
        context.fillRect(0, rulerH - 1, width, 1);

        const visibleDuration = durationSeconds * vSpan;
        const stepSec = computeRulerStepSeconds(visibleDuration, usableW);
        const startSec = durationSeconds * vStart;
        const endSec = durationSeconds * vEnd;
        const firstTick = Math.ceil(startSec / stepSec) * stepSec;
        const showTenths = stepSec < 1;

        context.font = "600 10px ui-monospace, SFMono-Regular, Consolas, monospace";
        context.textBaseline = "middle";
        context.textAlign = "left";

        for (let tick = firstTick; tick <= endSec + 0.0001; tick += stepSec) {
          const tickRatio = tick / durationSeconds;
          const x = toX(tickRatio);
          if (x < padX - 2 || x > width - padX + 2) continue;
          context.fillStyle = palette.rulerLine;
          context.fillRect(x, rulerH - 6, 1, 6);
          const label = formatWaveformClock(tick, showTenths);
          const labelW = context.measureText(label).width;
          if (x + labelW + 4 < width - 2) {
            context.fillStyle = palette.rulerText;
            context.fillText(label, x + 3, rulerH / 2 - 1);
          }
        }
      }

      // Draw subtle selection highlight fill behind bars
      if (editableSelection) {
        const clampedS = Math.max(0, Math.min(width, selectedStartX));
        const clampedE = Math.max(clampedS, Math.min(width, selectedEndX));
        if (clampedE > clampedS) {
          context.fillStyle = palette.selectionFill;
          context.fillRect(clampedS, waveTop, clampedE - clampedS, waveH);
        }
      }

      // Draw waveform bars for current visible viewport slice
      if (peaks.length > 0) {
        const desiredStep = editableSelection ? 3.5 : 5;
        const barCount = Math.max(48, Math.min(480, Math.floor(usableW / desiredStep)));
        const step = usableW / barCount;
        const barWidth = Math.max(1.8, step * 0.6);
        const midY = editableSelection ? waveTop + waveH * 0.54 : waveTop + waveH * 0.6;
        const maxBarH = Math.max(6, waveH - (editableSelection ? 24 : 10));

        for (let barIdx = 0; barIdx < barCount; barIdx += 1) {
          const frac0 = barIdx / barCount;
          const frac1 = (barIdx + 1) / barCount;
          const ratio0 = vStart + frac0 * vSpan;
          const ratio1 = vStart + frac1 * vSpan;
          const ratioMid = (ratio0 + ratio1) / 2;

          const idx0 = Math.max(0, Math.min(peaks.length - 1, Math.floor(ratio0 * peaks.length)));
          const idx1 = Math.max(idx0 + 1, Math.min(peaks.length, Math.ceil(ratio1 * peaks.length)));
          let peak = 0;
          for (let idx = idx0; idx < idx1; idx += 1) {
            const val = peaks[idx] ?? 0;
            if (val > peak) peak = val;
          }

          const x = padX + barIdx * step;
          const amplitude = Math.max(0.08, Math.min(1, peak));
          const insideSelection = ratioMid >= startRatio && ratioMid <= endRatio;
          const isPlayed = editableSelection ? insideSelection : (currentRatio > 0 ? ratioMid <= currentRatio : true);

          if (editableSelection) {
            const barHeight = Math.max(3, amplitude * maxBarH);
            context.fillStyle = insideSelection ? grad : palette.waveform;
            context.beginPath();
            if (typeof context.roundRect === "function") {
              context.roundRect(x, midY - barHeight / 2, barWidth, barHeight, 99);
            } else {
              context.rect(x, midY - barHeight / 2, barWidth, barHeight);
            }
            context.fill();
          } else {
            const topH = Math.max(3, amplitude * Math.max(6, waveH * 0.48));
            const refH = topH * 0.42;
            context.fillStyle = isPlayed ? grad : palette.waveform;
            context.beginPath();
            if (typeof context.roundRect === "function") {
              context.roundRect(x, midY - topH, barWidth, topH, 99);
            } else {
              context.rect(x, midY - topH, barWidth, topH);
            }
            context.fill();

            context.globalAlpha = isPlayed ? 0.3 : 0.12;
            context.beginPath();
            if (typeof context.roundRect === "function") {
              context.roundRect(x, midY + 2, barWidth, refH, 99);
            } else {
              context.rect(x, midY + 2, barWidth, refH);
            }
            context.fill();
            context.globalAlpha = 1;
          }
        }
      } else {
        context.fillStyle = palette.waveform;
        context.fillRect(padX, Math.floor(waveTop + waveH / 2), usableW, 1.5);
      }

      // Draw selection masks, move handle bar, and glowing resize edge handles
      if (editableSelection) {
        const leftMaskW = Math.max(0, Math.min(width, selectedStartX));
        const rightMaskX = Math.max(0, Math.min(width, selectedEndX));

        context.fillStyle = palette.selectionMask;
        if (leftMaskW > 0) {
          context.fillRect(0, waveTop, leftMaskW, waveH);
        }
        if (rightMaskX < width) {
          context.fillRect(rightMaskX, waveTop, width - rightMaskX, waveH);
        }

        // Top move strip inside selection (drag here to shift whole selection)
        const visibleSelStart = Math.max(0, selectedStartX);
        const visibleSelEnd = Math.min(width, selectedEndX);
        const visibleSelW = visibleSelEnd - visibleSelStart;
        if (visibleSelW >= 46) {
          const isMoveHot = hoverMode === "move" || activeDragMode === "move";
          context.fillStyle = isMoveHot ? ac : palette.movePillBg;
          context.fillRect(visibleSelStart, waveTop, visibleSelW, 17);
          const spanText = durationSeconds > 0
            ? `${((endRatio - startRatio) * durationSeconds).toFixed(1)}s`
            : `${Math.round((endRatio - startRatio) * 100)}%`;
          context.font = "700 10px ui-sans-serif, system-ui, sans-serif";
          context.fillStyle = isMoveHot ? "#ffffff" : palette.movePillText;
          context.textAlign = "center";
          context.textBaseline = "middle";
          context.fillText(
            visibleSelW >= 120 ? `拖动平移 · ${spanText}` : spanText,
            visibleSelStart + visibleSelW / 2,
            waveTop + 8.5
          );
        }

        // Left & right handles
        const drawHandle = (x: number, active: boolean) => {
          if (x < -8 || x > width + 8) return;
          const lineW = active ? 3.5 : 2.5;
          context.fillStyle = palette.selectionHandle;
          context.fillRect(x - lineW / 2, waveTop, lineW, waveH);

          // Tactile grip pill in middle of handle
          const pillW = active ? 10 : 8;
          const pillH = 26;
          const pillY = waveTop + waveH / 2 - pillH / 2;
          context.beginPath();
          if (typeof context.roundRect === "function") {
            context.roundRect(x - pillW / 2, pillY, pillW, pillH, 4);
          } else {
            context.rect(x - pillW / 2, pillY, pillW, pillH);
          }
          context.fill();
          context.fillStyle = "#ffffff";
          context.fillRect(x - 1, pillY + 7, 2, 12);
        };

        drawHandle(selectedStartX, hoverMode === "start" || activeDragMode === "start");
        drawHandle(selectedEndX, hoverMode === "end" || activeDragMode === "end");
      }

      // Draw hover vertical crosshair & timestamp badge
      if (editableSelection && hoverRatio !== null && activeDragMode === null) {
        const hx = toX(hoverRatio);
        if (hx >= padX && hx <= width - padX) {
          context.fillStyle = palette.hoverLine;
          context.fillRect(hx, waveTop, 1, waveH);
          if (durationSeconds > 0) {
            const label = formatWaveformClock(hoverRatio * durationSeconds, true);
            context.font = "600 10px ui-monospace, SFMono-Regular, Consolas, monospace";
            const textW = context.measureText(label).width;
            const boxW = textW + 10;
            const boxH = 16;
            const boxX = Math.max(4, Math.min(width - boxW - 4, hx - boxW / 2));
            const boxY = height - boxH - 4;
            context.fillStyle = palette.hudBg;
            context.beginPath();
            if (typeof context.roundRect === "function") {
              context.roundRect(boxX, boxY, boxW, boxH, 4);
            } else {
              context.rect(boxX, boxY, boxW, boxH);
            }
            context.fill();
            context.fillStyle = palette.hudText;
            context.textAlign = "center";
            context.textBaseline = "middle";
            context.fillText(label, boxX + boxW / 2, boxY + boxH / 2 + 0.5);
          }
        }
      }

      // Draw active drag HUD badge
      if (editableSelection && activeDragMode && activeDragMode !== "pan" && durationSeconds > 0) {
        const sSec = startRatio * durationSeconds;
        const eSec = endRatio * durationSeconds;
        const label = `${formatWaveformClock(sSec, true)} – ${formatWaveformClock(eSec, true)} (${(eSec - sSec).toFixed(1)}s)`;
        context.font = "700 10.5px ui-monospace, SFMono-Regular, Consolas, monospace";
        const textW = context.measureText(label).width;
        const boxW = textW + 14;
        const boxH = 20;
        const centerX = (selectedStartX + selectedEndX) / 2;
        const boxX = Math.max(6, Math.min(width - boxW - 6, centerX - boxW / 2));
        const boxY = height - boxH - 6;
        context.fillStyle = palette.hudBg;
        context.beginPath();
        if (typeof context.roundRect === "function") {
          context.roundRect(boxX, boxY, boxW, boxH, 5);
        } else {
          context.rect(boxX, boxY, boxW, boxH);
        }
        context.fill();
        context.fillStyle = palette.hudText;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(label, boxX + boxW / 2, boxY + boxH / 2 + 0.5);
      }

      // Draw playhead needle
      if (currentRatio > 0) {
        const currentX = toX(currentRatio);
        if (currentX >= 0 && currentX <= width) {
          context.fillStyle = palette.progress;
          context.shadowColor = ac;
          context.shadowBlur = 8;
          context.fillRect(currentX - 1, waveTop + 2, 2.5, Math.max(2, waveH - 4));
          context.shadowBlur = 0;
        }
      }
    };

    const queueDraw = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(draw);
    };
    const resizeObserver = new ResizeObserver(queueDraw);
    resizeObserver.observe(canvas);
    const attrObserver = new MutationObserver(queueDraw);
    attrObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-accent", "data-theme"]
    });
    queueDraw();
    return () => {
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      attrObserver.disconnect();
    };
  }, [
    activeDragMode,
    currentRatio,
    durationSeconds,
    editableSelection,
    endRatio,
    hoverMode,
    hoverRatio,
    peaks,
    showEditorChrome,
    startRatio,
    theme,
    viewport.end,
    viewport.start
  ]);

  // Minimap silhouette canvas render when zoomed
  useEffect(() => {
    const canvas = minimapCanvasRef.current;
    if (!canvas || !isZoomed) return;
    const drawMini = () => {
      const bounds = canvas.getBoundingClientRect();
      const ctx = canvas.getContext("2d");
      if (!ctx || bounds.width <= 0 || bounds.height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(bounds.width * dpr));
      canvas.height = Math.max(1, Math.floor(bounds.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, bounds.width, bounds.height);
      if (!peaks.length) return;
      const barCount = Math.min(peaks.length, Math.max(60, Math.floor(bounds.width / 2.5)));
      const step = bounds.width / barCount;
      ctx.fillStyle = theme === "dark" ? "rgba(148, 163, 184, 0.32)" : "rgba(100, 118, 152, 0.32)";
      const midY = bounds.height / 2;
      for (let i = 0; i < barCount; i += 1) {
        const idx = Math.min(peaks.length - 1, Math.floor((i / barCount) * peaks.length));
        const h = Math.max(2, (peaks[idx] ?? 0) * (bounds.height - 6));
        ctx.fillRect(i * step, midY - h / 2, Math.max(1, step * 0.65), h);
      }
    };
    drawMini();
    const obs = new ResizeObserver(drawMini);
    obs.observe(canvas);
    return () => obs.disconnect();
  }, [isZoomed, peaks, theme]);

  // Auto-pan viewport when dragging near left/right edge while zoomed
  useEffect(() => {
    if (!activeDragMode || activeDragMode === "pan" || !isZoomed) return;
    let rafId = 0;
    const tick = () => {
      const button = waveButtonRef.current;
      if (button && dragModeRef.current && dragModeRef.current !== "pan") {
        const bounds = button.getBoundingClientRect();
        const edgeZone = 26;
        const relX = dragLastClientXRef.current - bounds.left;
        let panDelta = 0;
        const { start, end } = viewportRef.current;
        const span = end - start;
        if (relX < edgeZone && start > 0) {
          panDelta = -((edgeZone - Math.max(0, relX)) / edgeZone) * span * 0.025;
        } else if (relX > bounds.width - edgeZone && end < 1) {
          panDelta = ((Math.min(bounds.width, relX) - (bounds.width - edgeZone)) / edgeZone) * span * 0.025;
        }
        if (panDelta !== 0) {
          const nextStart = Math.max(0, Math.min(1 - span, start + panDelta));
          const nextViewport = { start: nextStart, end: Math.min(1, nextStart + span) };
          viewportRef.current = nextViewport;
          setViewport(nextViewport);
          const ratio = clientXToRatio(dragLastClientXRef.current, bounds);
          if (dragModeRef.current === "brush") {
            dragMovedRef.current = true;
            emitSelectionRange(dragAnchorRatioRef.current, ratio);
          } else if (dragModeRef.current === "start" || dragModeRef.current === "end") {
            emitSelectionRange(dragFixedEdgeRatioRef.current, ratio);
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [activeDragMode, clientXToRatio, emitSelectionRange, isZoomed]);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!interactive) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = clientXToRatio(event.clientX, bounds);

    // Middle-click drag pans viewport when zoomed
    if (event.button === 1 && isZoomed) {
      event.preventDefault();
      dragModeRef.current = "pan";
      setActiveDragMode("pan");
      dragDownClientXRef.current = event.clientX;
      dragOriginalViewportRef.current = { ...viewportRef.current };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }

    if (event.button !== 0) return;

    dragDownClientXRef.current = event.clientX;
    dragLastClientXRef.current = event.clientX;
    dragMovedRef.current = false;

    if (editableSelection && (onSelectionRangeChange || onSelectionChange || onSelectionMove)) {
      const mode = hitTestMode(event.clientX, event.clientY, bounds, event.shiftKey);
      dragModeRef.current = mode;
      setActiveDragMode(mode);
      dragAnchorRatioRef.current = ratio;
      dragOriginalSelectionRef.current = { start: startRatio, end: endRatio };
      if (mode === "start") {
        dragFixedEdgeRatioRef.current = endRatio;
        emitSelectionRange(ratio, endRatio);
      } else if (mode === "end") {
        dragFixedEdgeRatioRef.current = startRatio;
        emitSelectionRange(startRatio, ratio);
      }
    } else {
      onSeekRatio?.(ratio);
    }

    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    dragLastClientXRef.current = event.clientX;
    const ratio = clientXToRatio(event.clientX, bounds);
    const mode = dragModeRef.current;

    if (!mode) {
      if (editableSelection) {
        setHoverMode(hitTestMode(event.clientX, event.clientY, bounds, event.shiftKey));
        setHoverRatio(ratio);
      }
      return;
    }

    if (mode === "pan") {
      const orig = dragOriginalViewportRef.current;
      const span = orig.end - orig.start;
      const padX = 8;
      const usableW = Math.max(1, bounds.width - padX * 2);
      const deltaRatio = ((dragDownClientXRef.current - event.clientX) / usableW) * span;
      const nextStart = Math.max(0, Math.min(1 - span, orig.start + deltaRatio));
      setViewport({ start: nextStart, end: Math.min(1, nextStart + span) });
      return;
    }

    if (mode === "move") {
      const orig = dragOriginalSelectionRef.current;
      const delta = ratio - dragAnchorRatioRef.current;
      if (Math.abs(event.clientX - dragDownClientXRef.current) >= 3) {
        dragMovedRef.current = true;
      }
      const width = orig.end - orig.start;
      const nextStart = Math.max(0, Math.min(1 - width, orig.start + delta));
      emitSelectionRange(nextStart, nextStart + width);
      return;
    }

    if (mode === "start" || mode === "end") {
      dragMovedRef.current = true;
      emitSelectionRange(dragFixedEdgeRatioRef.current, ratio);
      return;
    }

    if (mode === "brush") {
      if (!dragMovedRef.current && Math.abs(event.clientX - dragDownClientXRef.current) < 4) {
        return;
      }
      dragMovedRef.current = true;
      emitSelectionRange(dragAnchorRatioRef.current, ratio);
    }
  };

  const endPointerDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const mode = dragModeRef.current;
    if ((mode === "brush" || mode === "move") && !dragMovedRef.current) {
      const bounds = event.currentTarget.getBoundingClientRect();
      onSeekRatio?.(clientXToRatio(event.clientX, bounds));
    }
    dragModeRef.current = null;
    setActiveDragMode(null);
    dragMovedRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onPointerLeave = () => {
    if (!dragModeRef.current) {
      setHoverMode(null);
      setHoverRatio(null);
    }
  };

  // Minimap pointer handlers for dragging/jumping zoomed viewport
  const onMinimapPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const track = minimapRef.current;
    if (!track || !isZoomed) return;
    const bounds = track.getBoundingClientRect();
    const clickRatio = clampWaveformRatio((event.clientX - bounds.left) / Math.max(1, bounds.width), 0);
    const { start, end } = viewportRef.current;
    const span = end - start;
    let origStart = start;
    if (clickRatio < start || clickRatio > end) {
      origStart = Math.max(0, Math.min(1 - span, clickRatio - span / 2));
      setViewport({ start: origStart, end: Math.min(1, origStart + span) });
    }
    minimapDragRef.current = { startX: event.clientX, origStart, span };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onMinimapPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = minimapDragRef.current;
    const track = minimapRef.current;
    if (!drag || !track) return;
    const bounds = track.getBoundingClientRect();
    const deltaRatio = (event.clientX - drag.startX) / Math.max(1, bounds.width);
    const nextStart = Math.max(0, Math.min(1 - drag.span, drag.origStart + deltaRatio));
    setViewport({ start: nextStart, end: Math.min(1, nextStart + drag.span) });
  };

  const onMinimapPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    minimapDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const zoomAnchor = useMemo(() => {
    if (editableSelection && endRatio > startRatio) {
      return (startRatio + endRatio) / 2;
    }
    return (viewport.start + viewport.end) / 2;
  }, [editableSelection, endRatio, startRatio, viewport.end, viewport.start]);

  const applyZoom = (nextZoom: number) => {
    setViewport(computeZoomViewport(viewport.start, viewport.end, nextZoom, zoomAnchor));
  };

  const cursorClass = editableSelection
    ? activeDragMode === "move" || activeDragMode === "pan"
      ? "cursor-grabbing"
      : activeDragMode === "start" || activeDragMode === "end"
        ? "cursor-ew-resize"
        : activeDragMode === "brush"
          ? "cursor-crosshair"
          : hoverMode === "start" || hoverMode === "end"
            ? "cursor-ew-resize"
            : hoverMode === "move"
              ? "cursor-grab"
              : "cursor-crosshair"
    : "";

  const statusLabel = status === "loading" ? "正在分析真实波形…" : status === "unavailable" ? "此音频无法分析波形" : "";

  const waveformButton = (
    <button
      ref={waveButtonRef}
      className={["audioWaveform", cursorClass, showEditorChrome ? "" : className].filter(Boolean).join(" ")}
      type="button"
      disabled={!interactive}
      aria-label={ariaLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointerDrag}
      onPointerCancel={endPointerDrag}
      onPointerLeave={onPointerLeave}
      onKeyDown={(event) => {
        if (!onSeekRatio || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) {
          return;
        }
        event.preventDefault();
        const step = (event.key === "ArrowRight" ? 1 : -1) * Math.max(0.004, 0.03 * viewSpan);
        onSeekRatio(clampWaveformRatio(currentRatio + step, 0));
      }}
    >
      <canvas ref={canvasRef} aria-hidden="true" />
      {statusLabel && <span className="audioWaveformStatus">{statusLabel}</span>}
    </button>
  );

  if (!showEditorChrome) {
    return waveformButton;
  }

  return (
    <div className={["audioWaveformEditor", compact ? "compact" : "", className].filter(Boolean).join(" ")}>
      <div className="audioWaveformToolbar" aria-label="波形缩放控制">
        <div className="audioWaveformZoomGroup">
          <button
            type="button"
            className="audioWaveformToolBtn iconOnly"
            title="缩小波形"
            aria-label="缩小波形"
            disabled={zoom <= 1.01}
            onClick={() => applyZoom(zoom / 1.6)}
          >
            <ZoomOut size={13} />
          </button>
          <input
            type="range"
            className="audioWaveformZoomSlider"
            aria-label="波形放大倍率"
            min={0}
            max={100}
            step={1}
            value={zoomToSliderValue(zoom)}
            onChange={(event) => applyZoom(sliderValueToZoom(Number(event.target.value)))}
          />
          <button
            type="button"
            className="audioWaveformToolBtn iconOnly"
            title="放大波形"
            aria-label="放大波形"
            disabled={zoom >= WAVEFORM_MAX_ZOOM - 0.1}
            onClick={() => applyZoom(zoom * 1.6)}
          >
            <ZoomIn size={13} />
          </button>
          <span className="audioWaveformZoomBadge">{zoom < 10 ? `${zoom.toFixed(1)}×` : `${Math.round(zoom)}×`}</span>
        </div>
        <div className="audioWaveformToolbarRight">
          <span className="audioWaveformHint">拖拽框选 · 滚轮缩放</span>
          {editableSelection && (
            <button
              type="button"
              className="audioWaveformToolBtn"
              title="放大并居中到当前选区"
              disabled={endRatio - startRatio >= 0.94 || endRatio - startRatio <= 0.0005}
              onClick={() => setViewport(computeFitSelectionViewport(startRatio, endRatio))}
            >
              <Focus size={12} />
              <span>聚焦选区</span>
            </button>
          )}
          <button
            type="button"
            className="audioWaveformToolBtn"
            title="还原完整波形视图"
            disabled={!isZoomed}
            onClick={() => setViewport({ start: 0, end: 1 })}
          >
            <RotateCcw size={12} />
            <span>1×</span>
          </button>
        </div>
      </div>

      {waveformButton}

      {isZoomed && (
        <div
          ref={minimapRef}
          className="audioWaveformMinimap"
          role="slider"
          aria-label="波形缩略视口位置"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(viewport.start * 100)}
          tabIndex={0}
          onPointerDown={onMinimapPointerDown}
          onPointerMove={onMinimapPointerMove}
          onPointerUp={onMinimapPointerUp}
          onPointerCancel={onMinimapPointerUp}
        >
          <canvas ref={minimapCanvasRef} aria-hidden="true" />
          {editableSelection && (
            <div
              className="audioWaveformMinimapSelection"
              style={{
                left: `${startRatio * 100}%`,
                width: `${Math.max(0.6, (endRatio - startRatio) * 100)}%`
              }}
            />
          )}
          <div
            className="audioWaveformMinimapViewport"
            style={{
              left: `${viewport.start * 100}%`,
              width: `${Math.max(3, viewSpan * 100)}%`
            }}
          />
        </div>
      )}
    </div>
  );
}
