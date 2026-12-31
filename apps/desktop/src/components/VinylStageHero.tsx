import {
  AlertCircle,
  AudioLines,
  CheckCircle2,
  Disc3,
  Loader2,
  Mic2,
  Pause,
  Play,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  Wand2,
  X
} from "lucide-react";
import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";

import type {
  AccentTheme,
  AppTheme,
  CloneMode,
  ControlPromptPreset,
  DrawCandidate,
  DrawSession,
  ModelWarmupState,
  VoiceAvatar,
  VoicePreset
} from "../app-types";
import type { LlmPolishResult, SpeechResult } from "../types";
import { voiceAvatarAuraFor, voiceAvatarStyle } from "../utils/app-presets";

type GenerationProgressInfo = {
  percent: number;
  phaseIndex: number;
  phaseTitle: string;
  detail: string;
  estimate: string;
};

export type VinylStageHeroProps = {
  theme: AppTheme;
  accentTheme: AccentTheme;
  loading: boolean;
  isPlaying: boolean;
  isDoubao: boolean;
  modelId: string;
  modelDisplayName: string;
  nativeSampleRate?: number;
  isModelLoaded?: boolean;
  modelWarmupState?: ModelWarmupState | null;
  cloneMode: CloneMode;
  supportedCloneModes?: CloneMode[];
  onSelectCloneMode?: (mode: CloneMode) => void;
  selectedVoice?: VoicePreset;
  quickVoices?: VoicePreset[];
  onSelectVoice?: (voice: VoicePreset) => void;
  voiceAvatars: Record<string, VoiceAvatar>;
  currentVoiceName: string;
  inputLength: number;
  canGenerate: boolean;
  compactStage?: boolean;
  needsReferenceText?: boolean;
  referenceText?: string;
  onRecognizeReference?: () => void;
  recognizingReference?: boolean;
  canRecognizeReference?: boolean;
  canPlayVoiceSample?: boolean;
  voiceSamplePlaying?: boolean;
  voiceSampleLoading?: boolean;
  voiceSampleError?: string | null;
  voiceSampleLabel?: string;
  onToggleVoiceSamplePlayback?: () => void;
  showControlPrompt?: boolean;
  controlPrompt?: string;
  controlPromptPlaceholder?: string;
  controlPromptPresets?: ControlPromptPreset[];
  onChangeControlPrompt?: (value: string) => void;
  onPolishControlPrompt?: () => void;
  promptPolishBusy?: boolean;
  promptPolishResult?: LlmPolishResult | null;
  promptPolishError?: string | null;
  onApplyPolishedPrompt?: (prompt: string) => void;
  onDismissPolishedPrompt?: () => void;
  paramsSummaryLabel?: string;
  hasParameterControls?: boolean;
  paramsPopoverContent?: ReactNode;
  onTogglePlayback?: () => void;
  result: SpeechResult | null;
  resultVoiceName: string;
  resultModelName: string;
  drawSession: DrawSession | null;
  drawCandidates: DrawCandidate[];
  selectedDrawCandidateId: string | null;
  generationProgress: GenerationProgressInfo;
  activeGenerationPhases: string[];
  elapsedSeconds: number;
  formatDuration: (seconds?: number) => string;
  onSelectDrawCandidate: (candidate: DrawCandidate) => void;
  onForceStop: () => void;
};

const HOLO_MINI_BARS = [
  [36, 66, 92, 56, 84, 96, 52, 72, 42],
  [44, 78, 60, 86, 64, 52, 82, 48, 38],
  [58, 48, 94, 68, 86, 44, 64, 76, 36],
  [40, 84, 72, 90, 54, 78, 62, 50, 44]
];

function modelWatermarkText(modelId: string, displayName: string): string {
  if (modelId === "breeze_tts2") return "BREEZE 02";
  if (modelId === "voxcpm2") return "VOXCPM 02";
  if (modelId === "indextts2") return "INDEX 2.5";
  if (modelId === "doubao-web" || modelId === "doubao_web") return "CLOUD TTS";
  return displayName.toUpperCase().slice(0, 12);
}

function modeEyebrow(cloneMode: CloneMode, hasResult: boolean, isDoubao: boolean): string {
  if (hasResult) return "MASTER READY · 成品已载入";
  if (isDoubao) return "CLOUD SYNTHESIS · 云端预设";
  if (cloneMode === "音色设计") return "VOICE DESIGN · 自然语言造声";
  if (cloneMode === "文本生成") return "DIRECT TTS · 纯文本直出";
  if (cloneMode === "极致克隆") return "ZERO-SHOT CLONE · 高保真续写";
  return "VOICE DIRECTION · 可控克隆";
}

function formatKhz(sampleRate?: number): string {
  if (!sampleRate || sampleRate <= 0) return "24 kHz";
  return `${(sampleRate / 1000).toFixed(1).replace(/\.0$/, "")} kHz`;
}

export function VinylStageHero({
  theme,
  accentTheme,
  loading,
  isPlaying,
  isDoubao,
  modelId,
  modelDisplayName,
  nativeSampleRate,
  isModelLoaded = false,
  modelWarmupState = null,
  cloneMode,
  supportedCloneModes = [],
  onSelectCloneMode,
  selectedVoice,
  quickVoices = [],
  onSelectVoice,
  voiceAvatars,
  currentVoiceName,
  inputLength,
  canGenerate,
  compactStage = false,
  needsReferenceText = false,
  referenceText = "",
  onRecognizeReference,
  recognizingReference = false,
  canRecognizeReference = false,
  canPlayVoiceSample = false,
  voiceSamplePlaying = false,
  voiceSampleLoading = false,
  voiceSampleError = null,
  voiceSampleLabel,
  onToggleVoiceSamplePlayback,
  showControlPrompt = false,
  controlPrompt = "",
  controlPromptPlaceholder = "输入情绪、语速或音色风格指令…",
  controlPromptPresets = [],
  onChangeControlPrompt,
  onPolishControlPrompt,
  promptPolishBusy = false,
  promptPolishResult = null,
  promptPolishError = null,
  onApplyPolishedPrompt,
  onDismissPolishedPrompt,
  paramsSummaryLabel,
  hasParameterControls = false,
  paramsPopoverContent,
  onTogglePlayback,
  result,
  resultVoiceName,
  resultModelName,
  drawSession,
  drawCandidates,
  selectedDrawCandidateId,
  generationProgress,
  activeGenerationPhases,
  elapsedSeconds,
  formatDuration,
  onSelectDrawCandidate,
  onForceStop
}: VinylStageHeroProps) {
  const horizonCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const paramsPopoverRef = useRef<HTMLDivElement | null>(null);
  const [paramsOpen, setParamsOpen] = useState(false);

  const aura = voiceAvatarAuraFor(selectedVoice, voiceAvatars);
  const avatarStyle = selectedVoice ? voiceAvatarStyle(selectedVoice, voiceAvatars) : undefined;
  const watermark = modelWatermarkText(modelId, modelDisplayName);
  const isWarmingModel = !isDoubao
    && modelWarmupState?.modelId === modelId
    && (modelWarmupState.status === "warming" || modelWarmupState.status === "waiting");
  const discActive = loading || isPlaying || voiceSamplePlaying;
  const discEngaged = loading || isPlaying || voiceSamplePlaying || Boolean(result) || Boolean(selectedVoice);
  const needsVoiceSelection = !isDoubao && !selectedVoice && cloneMode !== "音色设计" && cloneMode !== "文本生成";
  const effectiveSampleRate = result?.sample_rate ?? nativeSampleRate;
  const showSampleAudition = Boolean(selectedVoice && canPlayVoiceSample && onToggleVoiceSamplePlayback && !isDoubao);
  const missingRequiredReferenceText = Boolean(needsReferenceText && selectedVoice && !referenceText.trim());

  // Close parameter popover on outside click or Escape
  useEffect(() => {
    if (!paramsOpen) return undefined;
    const onPointerDown = (event: globalThis.MouseEvent) => {
      if (paramsPopoverRef.current && !paramsPopoverRef.current.contains(event.target as Node)) {
        setParamsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setParamsOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [paramsOpen]);

  // Subtle ambient acoustic horizon ribbon anchoring the bottom of the stage
  useEffect(() => {
    const canvas = horizonCanvasRef.current;
    if (!canvas) {
      return;
    }
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const active = isPlaying || voiceSamplePlaying || loading;
    // Cache theme accent colors once per theme change instead of calling getComputedStyle every frame.
    const cs = getComputedStyle(document.documentElement);
    const ac = cs.getPropertyValue("--accent").trim() || "#3d82d6";
    const ac2 = cs.getPropertyValue("--accent-2").trim() || "#35b4d9";
    const minFrameMs = active ? 33 : 84; // ~30fps when active, ~12fps gentle idle breathing to spare GPU for CUDA TTS
    let frameId = 0;
    let lastDrawTs = 0;
    let isHidden = document.hidden;

    const renderRibbonFrame = (ts: number) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const dpr = Math.min(1.5, window.devicePixelRatio || 1);
        const cw = Math.round(rect.width * dpr);
        const ch = Math.round(rect.height * dpr);
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw;
          canvas.height = ch;
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, rect.width, rect.height);
          const t = reducedMotion ? 0.4 : ts * 0.001;
          const midY = rect.height * 0.56;

          const drawRibbon = (freq: number, speed: number, amp: number, alpha: number, width: number, phase: number) => {
            const grad = ctx.createLinearGradient(0, 0, rect.width, 0);
            grad.addColorStop(0, "transparent");
            grad.addColorStop(0.16, ac);
            grad.addColorStop(0.52, ac2);
            grad.addColorStop(0.84, ac);
            grad.addColorStop(1, "transparent");

            ctx.strokeStyle = grad;
            ctx.globalAlpha = alpha;
            ctx.lineWidth = width;
            ctx.beginPath();
            for (let x = 0; x <= rect.width; x += 3) {
              const nx = x / rect.width;
              const env = Math.pow(Math.sin(nx * Math.PI), 1.45);
              const y = midY
                + Math.sin(nx * freq + t * speed + phase) * amp * env
                + Math.cos(nx * (freq * 1.7) - t * (speed * 0.7)) * (amp * 0.35) * env;
              if (x === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();
          };

          drawRibbon(12, active ? 5.2 : 1.35, active ? 7.8 : 2.6, active ? 0.52 : 0.22, 1.5, 0);
          drawRibbon(19, active ? 4.1 : 0.95, active ? 5.2 : 1.7, active ? 0.30 : 0.12, 1.0, 1.4);
          ctx.globalAlpha = 1;
        }
      }
    };

    const drawHorizon = (ts: number) => {
      if (isHidden) {
        frameId = 0;
        return;
      }
      if (lastDrawTs === 0 || ts - lastDrawTs >= minFrameMs) {
        lastDrawTs = ts;
        renderRibbonFrame(ts);
      }
      if (!reducedMotion) {
        frameId = requestAnimationFrame(drawHorizon);
      }
    };

    const onVisibilityChange = () => {
      isHidden = document.hidden;
      if (isHidden && frameId !== 0) {
        cancelAnimationFrame(frameId);
        frameId = 0;
      } else if (!isHidden && !reducedMotion && frameId === 0) {
        lastDrawTs = 0;
        frameId = requestAnimationFrame(drawHorizon);
      }
    };

    renderRibbonFrame(performance.now());
    if (!reducedMotion && !isHidden) {
      frameId = requestAnimationFrame(drawHorizon);
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (frameId !== 0) {
        cancelAnimationFrame(frameId);
      }
    };
  }, [accentTheme, isPlaying, loading, theme, voiceSamplePlaying]);

  const handleHoloMove = (event: MouseEvent<HTMLButtonElement>) => {
    const card = event.currentTarget;
    const rect = card.getBoundingClientRect();
    const px = (event.clientX - rect.left) / Math.max(1, rect.width);
    const py = (event.clientY - rect.top) / Math.max(1, rect.height);
    card.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
    card.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
    card.style.transform = `rotateX(${((0.5 - py) * 11).toFixed(1)}deg) rotateY(${((px - 0.5) * 13).toFixed(1)}deg) translateY(-3px)`;
  };

  const handleHoloLeave = (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.style.transform = "";
  };

  const statusTone = loading || isPlaying || voiceSamplePlaying
    ? "live"
    : isWarmingModel
      ? "warming"
      : isModelLoaded && !isDoubao
        ? "warm"
        : "idle";

  const statusText = loading
    ? (drawSession ? `抽卡 ${drawSession.currentIndex}/${drawSession.total}` : `正在合成 ${generationProgress.percent}%`)
    : isWarmingModel
      ? "正在预热显存"
      : voiceSamplePlaying
        ? "正在试听样音"
        : isPlaying
          ? "正在播放成品"
          : isDoubao
            ? "云端就绪"
            : isModelLoaded
              ? "已热驻留"
              : "按需加载";

  // Authentic LP Collector's Sleeve + Sliding Matte Black Vinyl Disc (zero pasted-on-record look, zero fake stick tonearm!)
  const lpArtwork = (size: "default" | "compact" | "mini" = "default") => {
    const canClickSleeveAudition = showSampleAudition && !loading;
    return (
      <div
        className={`vsLpStage ${size !== "default" ? size : ""} ${discActive ? "isActive" : discEngaged ? "isEngaged" : ""}`}
        aria-hidden={!canClickSleeveAudition}
      >
        {/* Sliding Deep-Groove Black Vinyl Record peeking naturally from inside the jacket */}
        <div className="vsLpDiscWrap" aria-hidden="true">
          <div className={`vsLpDisc ${discActive ? "fast" : discEngaged ? "spinning" : ""}`}>
            <div className="vsVinylGrooves" />
            <div className="vsVinylSheen" />
            <div className="vsLpDiscLabel">
              <span className="vsLpDiscLabelRing" />
              <span className="vsLpDiscHole" />
            </div>
          </div>
        </div>

        {/* Front LP Album Jacket Sleeve — cleanly frames either the 3D figurine or typographic studio emblem */}
        <div className={`vsLpSleeve ${avatarStyle ? "hasPortrait" : "isTypographic"}${canClickSleeveAudition ? " isAuditionable" : ""}${voiceSamplePlaying ? " isAuditioning" : ""}`}>
          <span className="vsLpSleeveSpine" aria-hidden="true" />
          {avatarStyle ? (
            <>
              <div className="vsLpPortraitBackdrop" aria-hidden="true" />
              <span className={discActive ? "vsLpPortraitFigure grooving" : "vsLpPortraitFigure"} style={avatarStyle} aria-hidden="true" />
              <span className="vsLpPortraitShadow" aria-hidden="true" />
              {size !== "mini" && (
                <div className="vsLpSleeveFooter" aria-hidden="true">
                  <span className="vsLpSleeveTag">{selectedVoice?.name ?? currentVoiceName}</span>
                  <span className="vsLpSleeveCode">{formatKhz(effectiveSampleRate)}</span>
                </div>
              )}
              {canClickSleeveAudition && (
                <button
                  type="button"
                  className={voiceSamplePlaying ? "vsLpPlayOverlay playing" : "vsLpPlayOverlay"}
                  disabled={voiceSampleLoading}
                  aria-label={voiceSamplePlaying ? `暂停 ${selectedVoice?.name ?? ""} 样音试听` : `试听 ${selectedVoice?.name ?? ""} 样音`}
                  title={voiceSamplePlaying ? "暂停样音试听" : "点击试听当前角色样音"}
                  onClick={onToggleVoiceSamplePlayback}
                >
                  <span className="vsLpPlayBadge">
                    {voiceSampleLoading ? (
                      <Loader2 className="spin" size={size === "mini" ? 14 : 16} strokeWidth={2.2} />
                    ) : voiceSamplePlaying ? (
                      <Pause size={size === "mini" ? 14 : 16} fill="currentColor" strokeWidth={2} />
                    ) : (
                      <Play size={size === "mini" ? 14 : 16} fill="currentColor" strokeWidth={2} />
                    )}
                  </span>
                </button>
              )}
            </>
          ) : (
            <div className="vsLpEmblemCover" aria-hidden="true">
              <div className="vsLpEmblemHeader">
                <span>{watermark}</span>
                <span>{formatKhz(effectiveSampleRate)}</span>
              </div>
              <div className="vsLpEmblemCore">
                <span className="vsLpEmblemBadge">
                  {loading ? (
                    <Loader2 className="spin" size={size === "mini" ? 18 : 24} strokeWidth={2} />
                  ) : result ? (
                    <Volume2 size={size === "mini" ? 18 : 24} strokeWidth={1.9} />
                  ) : cloneMode === "音色设计" ? (
                    <Sparkles size={size === "mini" ? 18 : 24} strokeWidth={1.9} />
                  ) : cloneMode === "文本生成" ? (
                    <AudioLines size={size === "mini" ? 18 : 24} strokeWidth={1.9} />
                  ) : (
                    <Disc3 size={size === "mini" ? 18 : 24} strokeWidth={1.9} />
                  )}
                </span>
              </div>
              {size !== "mini" && (
                <div className="vsLpEmblemFoot">
                  <strong>{cloneMode}</strong>
                  <small>{isDoubao ? "CLOUD STUDIO" : "STUDIO EDITION"}</small>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className={`vinylStageWrap${compactStage ? " isCompactStage" : ""}`} style={{ "--stage-aura": aura } as CSSProperties}>
      <div className="vinylStageBackdrop" aria-hidden="true">
        <div className="vinylStageGlow" />
        <div className="vinylStageWatermark">{watermark}</div>
        <div className="vsAcousticHorizon">
          <canvas ref={horizonCanvasRef} />
        </div>
      </div>

      {/* Top Precision Studio Bar: Interactive Mode Selector + Hardware Telemetry + Inline Params Popover */}
      <div className="vsStageTopBar">
        <div className="vsStageTopLeft">
          {!isDoubao && supportedCloneModes.length > 0 && onSelectCloneMode ? (
            <div className="vsModeRail" role="tablist" aria-label="合成模式切换">
              {supportedCloneModes.map((mode) => {
                const active = mode === cloneMode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    disabled={loading}
                    className={active ? "vsModeChip active" : "vsModeChip"}
                    onClick={() => onSelectCloneMode(mode)}
                  >
                    <span className="vsModeDot" aria-hidden="true" />
                    <span>{mode}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="vsModeStaticTag">
              <Sparkles size={12} strokeWidth={2} />
              <span>{isDoubao ? "云端豆包语音" : cloneMode}</span>
            </span>
          )}
        </div>

        <div className="vsStageTopRight" ref={paramsPopoverRef}>
          <span className={`vsTelemetryPill ${statusTone}`} role={isWarmingModel ? "status" : undefined} aria-live={isWarmingModel ? "polite" : undefined}>
            <span className="vsTelemetryLed" aria-hidden="true" />
            <span>{statusText}</span>
            <em className="vsTelemetrySep" aria-hidden="true">·</em>
            <span className="vsTelemetryHz">{formatKhz(effectiveSampleRate)}</span>
          </span>

          {hasParameterControls && paramsPopoverContent && (
            <div className="vsParamsAnchor">
              <button
                type="button"
                className={paramsOpen ? "vsParamsShortcut active" : "vsParamsShortcut"}
                aria-expanded={paramsOpen}
                aria-haspopup="dialog"
                title="调节当前模型的数值参数与开关"
                onClick={() => setParamsOpen((open) => !open)}
              >
                <SlidersHorizontal size={13} strokeWidth={2} />
                <span>{paramsSummaryLabel ? `调参 · ${paramsSummaryLabel}` : "调参"}</span>
              </button>

              {paramsOpen && (
                <div className="vsParamsPopover" role="dialog" aria-label="声学参数调节">
                  <header className="vsParamsPopoverHead">
                    <div>
                      <strong>声学参数调节</strong>
                      <span>{modelDisplayName} · {cloneMode}</span>
                    </div>
                    <button type="button" className="vsDirectionClear" aria-label="关闭参数面板" onClick={() => setParamsOpen(false)}>
                      <X size={14} strokeWidth={2} />
                    </button>
                  </header>
                  <div className="vsParamsPopoverBody">
                    {paramsPopoverContent}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Center Stage Body — independently scrollable with CSS container queries so it never overflows onto the composer/player */}
      <div className="vsStageBody">
      {loading ? (
        <div className="vsDeckMain generating">
          {lpArtwork("compact")}

          <div className="vsDirectorPanel">
            <div className="vsGenHead">
              <div className="vsGenHeadCopy">
                <span className="vsEyebrow">
                  {drawSession ? `BLIND BOX DRAW · 第 ${drawSession.currentIndex}/${drawSession.total} 条` : "STUDIO SYNTHESIS · 正在合成"}
                </span>
                <h2 className="vsHeroTitle">{generationProgress.phaseTitle}</h2>
                <p className="vsHeroSub">{generationProgress.detail}</p>
              </div>
              <div className="vsGenMetrics">
                <span className="vinylGenPercent">{generationProgress.percent}%</span>
                <small>{formatDuration(elapsedSeconds)}</small>
              </div>
            </div>

            <div className="vinylGenEq" aria-hidden="true">
              {Array.from({ length: 24 }).map((_, index) => (
                <span
                  key={index}
                  style={{
                    "--h": `${24 + ((index * 23) % 74)}%`,
                    "--d": `${(0.35 + (index % 5) * 0.09).toFixed(2)}s`,
                    animationDelay: `${(index * 0.03).toFixed(2)}s`
                  } as CSSProperties}
                />
              ))}
            </div>

            <div
              className="vinylGenTrack"
              role="progressbar"
              aria-label="生成进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={generationProgress.percent}
              aria-valuetext={`${generationProgress.phaseTitle} · ${generationProgress.percent}%`}
            >
              <span style={{ width: `${generationProgress.percent}%` }} />
            </div>

            <div className="vsGenFooter">
              <div className="phaseTimeline" style={{ margin: 0 }}>
                {activeGenerationPhases.map((phase, index) => (
                  <span
                    key={phase}
                    className={
                      index < generationProgress.phaseIndex
                        ? "phaseStep done"
                        : index === generationProgress.phaseIndex
                          ? "phaseStep active"
                          : "phaseStep"
                    }
                  >
                    {phase}
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="secondaryAction forceStopGeneration"
                style={{ minHeight: 30, padding: "0 11px", fontSize: 12 }}
                onClick={onForceStop}
              >
                <X size={14} strokeWidth={2} />
                <span>{isDoubao ? "终止云端请求" : "终止并释放"}</span>
              </button>
            </div>
          </div>
        </div>
      ) : drawCandidates.length > 0 ? (
        <section className="vinylHoloStage" aria-label="抽卡候选结果">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div className="vinylPillRow">
              <span className="vinylPillGrad">盲盒抽卡</span>
              <strong style={{ fontSize: 14, color: "var(--text)" }}>
                {drawSession?.status === "cancelled" ? "已停止，已完成候选可试听" : "选择一条候选"}
              </strong>
            </div>
            <span className="vinylPillSoft">{drawCandidates.length} / {drawSession?.total ?? drawCandidates.length} 条可用</span>
          </div>

          <div className="vinylHoloGrid">
            {drawCandidates.map((candidate, idx) => {
              const selected = candidate.id === selectedDrawCandidateId;
              const bars = HOLO_MINI_BARS[idx % HOLO_MINI_BARS.length];
              return (
                <button
                  key={candidate.id}
                  type="button"
                  className={selected ? "vinylHoloCard active" : "vinylHoloCard"}
                  aria-pressed={selected}
                  onMouseMove={handleHoloMove}
                  onMouseLeave={handleHoloLeave}
                  onClick={() => onSelectDrawCandidate(candidate)}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 800, color: "var(--accent-dark)", fontFamily: "\"JetBrains Mono\", Consolas, monospace" }}>
                      TAKE #0{candidate.index}
                    </span>
                    <span style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "\"JetBrains Mono\", Consolas, monospace" }}>
                      {formatDuration(candidate.result.duration_seconds)}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    {avatarStyle ? (
                      <span
                        style={{
                          width: 40,
                          height: 40,
                          flexShrink: 0,
                          borderRadius: 10,
                          filter: "drop-shadow(0 5px 7px rgba(15,23,42,0.22))",
                          ...avatarStyle
                        }}
                        aria-hidden="true"
                      />
                    ) : (
                      <Volume2 size={20} strokeWidth={1.9} />
                    )}
                    <div className="vinylHoloBars" aria-hidden="true">
                      {bars.map((heightPct, barIdx) => (
                        <span key={barIdx} style={{ height: `${heightPct}%` }} />
                      ))}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5, color: "var(--muted)" }}>
                    <span>{candidate.result.sample_rate} Hz</span>
                    {selected && <CheckCircle2 size={15} strokeWidth={2.2} style={{ color: "var(--accent)" }} />}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <div className={compactStage ? "vsDeckMain mini" : "vsDeckMain"}>
          {lpArtwork(compactStage ? "mini" : "default")}

          <div className="vsDirectorPanel">
            <div className="vsDirectorHead">
              <div className="vsDirectorTitleWrap">
                {!compactStage && (
                  <span className="vsEyebrow">
                    {isWarmingModel ? "PREWARMING GPU · 正在预热显存" : modeEyebrow(cloneMode, Boolean(result), isDoubao)}
                  </span>
                )}
                <h2 className="vsHeroTitle">
                  <span>
                    {result && !selectedVoice
                      ? (resultVoiceName || currentVoiceName)
                      : selectedVoice
                        ? selectedVoice.name
                        : isDoubao
                          ? currentVoiceName
                          : needsVoiceSelection
                            ? "选择音色"
                            : cloneMode === "音色设计"
                              ? "音色设计"
                              : "文本生成"}
                  </span>
                </h2>
                {!compactStage && (() => {
                  const heroSubText = isWarmingModel
                    ? (modelWarmupState?.message ?? `${modelDisplayName} 正在加载权重到显存…`)
                    : selectedVoice
                      ? `${selectedVoice.subtitle || "本地参考音色"}${voiceSampleLabel ? ` · ${voiceSampleLabel}` : ""}${result ? ` · 最新成品 ${formatDuration(result.duration_seconds)}` : ""}`
                      : result
                        ? `${resultModelName || modelDisplayName} · ${formatKhz(result.sample_rate)} · ${formatDuration(result.duration_seconds)}`
                        : needsVoiceSelection
                          ? ""
                          : cloneMode === "音色设计"
                            ? "无需参考音频，用自然语言描述性别、年龄、音色与语气。"
                            : "无需参考音色，直接输入文案合成。";
                  return heroSubText ? <p className="vsHeroSub">{heroSubText}</p> : null;
                })()}
              </div>

              {(showSampleAudition || (result && onTogglePlayback)) && (
                <div className="vsDirectorActions">
                  {showSampleAudition && (
                    <button
                      type="button"
                      className={voiceSamplePlaying ? "vsSamplePlayBtn playing" : "vsSamplePlayBtn"}
                      disabled={voiceSampleLoading}
                      onClick={onToggleVoiceSamplePlayback}
                      title={voiceSamplePlaying ? "暂停角色样音" : "直接试听当前角色参考样音"}
                    >
                      {voiceSampleLoading ? (
                        <Loader2 className="spin" size={14} strokeWidth={2} />
                      ) : voiceSamplePlaying ? (
                        <Pause size={14} fill="currentColor" strokeWidth={2} />
                      ) : (
                        <Volume2 size={14} strokeWidth={2} />
                      )}
                      <span>{voiceSampleLoading ? "加载样音…" : voiceSamplePlaying ? "暂停样音" : "试听样音"}</span>
                    </button>
                  )}

                  {result && onTogglePlayback && (
                    <button
                      type="button"
                      className={isPlaying ? "vsHeroPlayBtn playing" : "vsHeroPlayBtn"}
                      onClick={onTogglePlayback}
                    >
                      {isPlaying ? <Pause size={14} fill="currentColor" strokeWidth={2} /> : <Play size={14} fill="currentColor" strokeWidth={2} />}
                      <span>{isPlaying ? "暂停成品" : showSampleAudition ? "试听成品" : "直接试听"}</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {voiceSampleError && !compactStage && (
              <div className="vsPolishFeedback error" role="alert">
                <AlertCircle size={13} strokeWidth={2} />
                <span>{voiceSampleError}</span>
              </div>
            )}

            {/* Rare edge-case guard: only shown if the selected voice lacks a saved transcript in a mode that strictly needs it */}
            {missingRequiredReferenceText && onRecognizeReference && !compactStage && (
              <div className="vsMissingRefHint" role="status">
                <AlertCircle size={13} strokeWidth={2} />
                <span>当前模式需先识别参考原文</span>
                <button
                  type="button"
                  className="vsRefRecognizeBtn"
                  disabled={!canRecognizeReference || recognizingReference}
                  onClick={onRecognizeReference}
                >
                  {recognizingReference ? <Loader2 className="spin" size={12} /> : <Wand2 size={12} strokeWidth={2} />}
                  <span>{recognizingReference ? "识别中…" : "识别原文"}</span>
                </button>
              </div>
            )}

            {/* Interactive Director Slot: Quick-Cast Voices OR Inline Style Direction OR Spec Strip */}
            {needsVoiceSelection && quickVoices.length > 0 && onSelectVoice ? (
              <div className={compactStage ? "vsQuickCastBox compact" : "vsQuickCastBox"}>
                {!compactStage && (
                  <div className="vsQuickCastHeader">
                    <span>常用音色</span>
                  </div>
                )}
                <div className="vsQuickCastGrid" role="group" aria-label="快捷选择音色角色">
                  {quickVoices.slice(0, 4).map((voice) => (
                    <button
                      key={voice.id}
                      type="button"
                      className="vsQuickVoiceBtn"
                      onClick={() => onSelectVoice(voice)}
                      title={`选用 ${voice.name}`}
                    >
                      <span
                        className="vsQuickVoiceAvatar"
                        style={voiceAvatarStyle(voice, voiceAvatars)}
                        aria-hidden="true"
                      />
                      <span className="vsQuickVoiceName">{voice.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : showControlPrompt && !isDoubao && onChangeControlPrompt ? (
              <div className={compactStage ? "vsDirectionDeck compact" : "vsDirectionDeck"}>
                <div className="vsDirectionInputRow">
                  <Wand2 size={14} strokeWidth={2} className="vsDirectionIcon" aria-hidden="true" />
                  <input
                    value={controlPrompt}
                    onChange={(event) => onChangeControlPrompt(event.target.value)}
                    placeholder={controlPromptPlaceholder}
                    aria-label={cloneMode === "音色设计" ? "音色设计描述" : "风格与情绪引导指令"}
                  />
                  {controlPrompt.trim() && (
                    <button
                      type="button"
                      className="vsDirectionClear"
                      title="清空指令"
                      aria-label="清空指令"
                      onClick={() => onChangeControlPrompt("")}
                    >
                      <X size={13} strokeWidth={2.2} />
                    </button>
                  )}
                  {onPolishControlPrompt && (
                    <button
                      type="button"
                      className="vsDirectionPolishBtn"
                      disabled={promptPolishBusy || !controlPrompt.trim()}
                      title="使用全局 AI 文本助手把关键词润色成更自然的风格描述"
                      onClick={onPolishControlPrompt}
                    >
                      {promptPolishBusy ? <Loader2 className="spin" size={13} /> : <Sparkles size={13} strokeWidth={2} />}
                      <span>AI 润色</span>
                    </button>
                  )}
                </div>

                {!compactStage && promptPolishError && (
                  <div className="vsPolishFeedback error" role="alert">
                    <AlertCircle size={13} strokeWidth={2} />
                    <span>{promptPolishError}</span>
                  </div>
                )}

                {!compactStage && promptPolishResult && onApplyPolishedPrompt && (
                  <div className="vsPolishBanner">
                    <p title={promptPolishResult.prompt}>{promptPolishResult.prompt}</p>
                    <div className="vsPolishBannerActions">
                      <button
                        type="button"
                        className="vsPolishApplyBtn"
                        onClick={() => onApplyPolishedPrompt(promptPolishResult.prompt)}
                      >
                        采用建议
                      </button>
                      {onDismissPolishedPrompt && (
                        <button
                          type="button"
                          className="vsDirectionClear"
                          title="关闭建议"
                          aria-label="关闭 AI 建议"
                          onClick={onDismissPolishedPrompt}
                        >
                          <X size={13} strokeWidth={2.2} />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {!compactStage && controlPromptPresets.length > 0 && (
                  <div className="vsPresetStrip" role="group" aria-label="快捷风格预设">
                    {controlPromptPresets.slice(0, 5).map((preset) => {
                      const active = controlPrompt.trim() === preset.prompt.trim();
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          className={active ? "vsPresetChip active" : "vsPresetChip"}
                          onClick={() => onChangeControlPrompt(active ? "" : preset.prompt)}
                          title={preset.prompt}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : !compactStage ? (
              <div className="vsStudioSpecGrid" aria-label="当前合成概况">
                <div className={selectedVoice || !needsVoiceSelection ? "vsSpecCell ready" : "vsSpecCell"}>
                  <span>配音角色</span>
                  <strong>
                    <Mic2 size={13} strokeWidth={2} />
                    <em>{selectedVoice?.name ?? (isDoubao ? currentVoiceName : "引擎原生声线")}</em>
                  </strong>
                </div>
                <div className={inputLength > 0 ? "vsSpecCell ready" : "vsSpecCell"}>
                  <span>配音文案</span>
                  <strong>
                    <CheckCircle2 size={13} strokeWidth={2} />
                    <em>{inputLength > 0 ? `${inputLength} 字` : "未输入"}</em>
                  </strong>
                </div>
                <div className={canGenerate ? "vsSpecCell ready" : "vsSpecCell"}>
                  <span>运行状态</span>
                  <strong>
                    <AudioLines size={13} strokeWidth={2} />
                    <em>{canGenerate ? "已就绪" : "待完善"}</em>
                  </strong>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
