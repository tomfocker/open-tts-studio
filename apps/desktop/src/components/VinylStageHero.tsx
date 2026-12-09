import { CheckCircle2, Loader2, Sparkles, Volume2, X } from "lucide-react";
import { type CSSProperties, type MouseEvent, useEffect, useRef } from "react";

import type {
  AccentTheme,
  AppTheme,
  DrawCandidate,
  DrawSession,
  ModelWarmupState,
  VoiceAvatar,
  VoicePreset
} from "../app-types";
import type { SpeechResult } from "../types";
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
  isModelLoaded?: boolean;
  modelWarmupState?: ModelWarmupState | null;
  cloneMode: string;
  selectedVoice?: VoicePreset;
  voiceAvatars: Record<string, VoiceAvatar>;
  currentVoiceName: string;
  inputLength: number;
  canGenerate: boolean;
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

export function VinylStageHero({
  theme,
  accentTheme,
  loading,
  isPlaying,
  isDoubao,
  modelId,
  modelDisplayName,
  isModelLoaded = false,
  modelWarmupState = null,
  cloneMode,
  selectedVoice,
  voiceAvatars,
  currentVoiceName,
  inputLength,
  canGenerate,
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
  const ringCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const aura = voiceAvatarAuraFor(selectedVoice, voiceAvatars);
  const avatarStyle = selectedVoice ? voiceAvatarStyle(selectedVoice, voiceAvatars) : undefined;
  const watermark = modelWatermarkText(modelId, modelDisplayName);
  const isWarmingModel = !isDoubao
    && modelWarmupState?.modelId === modelId
    && (modelWarmupState.status === "warming" || modelWarmupState.status === "waiting");
  const showRing = !loading && drawCandidates.length === 0;

  useEffect(() => {
    const canvas = ringCanvasRef.current;
    if (!canvas || !showRing) {
      return;
    }
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let frameId = 0;

    const renderFrame = (ts: number) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const dpr = window.devicePixelRatio || 1;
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
          const cs = getComputedStyle(document.documentElement);
          const ac = cs.getPropertyValue("--accent").trim() || "#4f7cff";
          const ac2 = cs.getPropertyValue("--accent-2").trim() || "#22d3ee";
          const ac3 = cs.getPropertyValue("--accent-3").trim() || "#8b5cf6";

          const cx = rect.width / 2;
          const cy = rect.height / 2;
          const baseR = 60;
          const count = 44;
          const t = reducedMotion ? 0 : ts * 0.001;
          const energy = isPlaying ? 1.0 : 0.26;

          for (let i = 0; i < count; i += 1) {
            const ang = (i / count) * Math.PI * 2 + t * (isPlaying ? 0.85 : 0.22);
            const wave = Math.abs(Math.sin(i * 0.45 + t * (isPlaying ? 6.2 : 2.0)));
            const len = 3 + wave * 13 * energy;
            ctx.strokeStyle = i % 2 === 0 ? ac : ac2;
            ctx.globalAlpha = isPlaying ? 0.78 : 0.34;
            ctx.lineWidth = 2.1;
            ctx.lineCap = "round";
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(ang) * baseR, cy + Math.sin(ang) * baseR);
            ctx.lineTo(cx + Math.cos(ang) * (baseR + len), cy + Math.sin(ang) * (baseR + len));
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }
      }
      if (!reducedMotion) {
        frameId = requestAnimationFrame(renderFrame);
      }
    };

    frameId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(frameId);
  }, [accentTheme, isPlaying, showRing, theme]);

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

  return (
    <div className="vinylStageWrap" style={{ "--stage-aura": aura } as CSSProperties}>
      <div className="vinylStageGlow" aria-hidden="true" />
      <div className="vinylStageWatermark" aria-hidden="true">{watermark}</div>

      {loading ? (
        <div className="vinylGenStage">
          <div className="vinylTurntable" style={{ width: 142, height: 142 }}>
            <div className="vinylDisc fast" style={{ width: 98, height: 98 }} />
            {avatarStyle ? (
              <span
                className="vinylHeroAvatar grooving"
                style={{ width: 92, height: 92, ...avatarStyle }}
                aria-hidden="true"
              />
            ) : (
              <span className="vinylHeroFallback" aria-hidden="true">
                <Loader2 className="spin" size={28} />
              </span>
            )}
          </div>

          <div className="vinylDioramaInfo">
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <div className="vinylPillRow" style={{ marginBottom: 4 }}>
                  <span className="vinylPillGrad" role="status" aria-live="polite">
                    {drawSession ? `抽卡 ${drawSession.currentIndex}/${drawSession.total}` : "SYNTHESIZING"}
                  </span>
                  <span className="vinylPillSoft">{modelDisplayName}</span>
                  <span className="vinylPillSoft">{formatDuration(elapsedSeconds)}</span>
                </div>
                <strong style={{ fontSize: 13.5, color: "var(--text)" }}>
                  {generationProgress.phaseTitle}
                </strong>
                <p className="vinylDioramaSub" style={{ marginTop: 2 }}>{generationProgress.detail}</p>
              </div>
              <span className="vinylGenPercent">{generationProgress.percent}%</span>
            </div>

            <div className="vinylGenEq" aria-hidden="true">
              {Array.from({ length: 22 }).map((_, index) => (
                <span
                  key={index}
                  style={{
                    "--h": `${26 + ((index * 23) % 72)}%`,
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

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 2 }}>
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
                {drawSession?.status === "cancelled" ? "已停止，已完成候选仍可试听" : "选择一条候选作为当前试听结果"}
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
                    <span>{candidate.result.sample_rate} Hz · 点击试听</span>
                    {selected && <CheckCircle2 size={15} strokeWidth={2.2} style={{ color: "var(--accent)" }} />}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <div className="vinylDiorama">
          <div className="vinylTurntable">
            <canvas ref={ringCanvasRef} className="vinylRingCanvas" aria-hidden="true" />
            <div className={isPlaying ? "vinylDisc fast" : "vinylDisc"} aria-hidden="true" />
            {avatarStyle ? (
              <span
                className={isPlaying ? "vinylHeroAvatar grooving" : "vinylHeroAvatar"}
                style={avatarStyle}
                aria-hidden="true"
              />
            ) : (
              <span className="vinylHeroFallback" aria-hidden="true">
                {result ? <Volume2 size={28} strokeWidth={1.9} /> : <Sparkles size={28} strokeWidth={1.9} />}
              </span>
            )}
          </div>

          <div className="vinylDioramaInfo">
            <div className="vinylPillRow">
              <span className="vinylPillGrad" role={isWarmingModel ? "status" : undefined} aria-live={isWarmingModel ? "polite" : undefined}>
                {isWarmingModel ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <Loader2 className="spin" size={12} />
                    <span>PREWARMING · 正在预热显存</span>
                  </span>
                ) : result
                  ? "✓ 合成完成 · 已载入波形"
                  : canGenerate
                    ? (isModelLoaded && !isDoubao ? "ON STAGE · 已热驻留" : "ON STAGE · 准备就绪")
                    : !selectedVoice && !isDoubao && cloneMode !== "音色设计" && cloneMode !== "文本生成"
                      ? "ON STAGE · 请先选角"
                      : "ON STAGE · 角色已登台"}
              </span>
              <span className="vinylPillSoft">{result ? (resultModelName || modelDisplayName) : modelDisplayName}</span>
              <span className="vinylPillSoft">{cloneMode}</span>
            </div>

            <h2 className="vinylDioramaTitle">
              <span>{result ? (resultVoiceName || currentVoiceName) : (selectedVoice?.name ?? (isDoubao ? currentVoiceName : cloneMode))}</span>
              <small>
                {result
                  ? `${result.sample_rate} Hz · ${formatDuration(result.duration_seconds)}`
                  : (selectedVoice?.subtitle ?? (isDoubao ? "云端预设音色" : (cloneMode === "音色设计" || cloneMode === "文本生成") ? "按风格描述或文本直接合成" : "请先从左侧音色库选择一位角色"))}
              </small>
            </h2>

            {isWarmingModel ? (
              <p className="vinylDioramaSub">
                {modelWarmupState?.message ?? `${modelDisplayName} 正在加载权重到显存，预热完成后即可秒进推理。`}
              </p>
            ) : result ? (
              <p className="vinylDioramaSub">
                点击下方播控台随时试听、拖动波形定位，或一键收藏到角色音色库。
              </p>
            ) : (
              <div className="vinylReadyChips" aria-label="生成准备状态">
                <span className={selectedVoice || !isDoubao && (cloneMode === "音色设计" || cloneMode === "文本生成") ? "vinylReadyChip ready" : "vinylReadyChip"}>
                  <CheckCircle2 size={13} strokeWidth={2.1} />
                  <span>
                    {selectedVoice
                      ? `音色：${selectedVoice.name}`
                      : isDoubao
                        ? `音色：${currentVoiceName}`
                        : cloneMode === "音色设计" || cloneMode === "文本生成"
                          ? `模式：${cloneMode}`
                          : "音色：未选择"}
                  </span>
                </span>
                <span className={inputLength > 0 ? "vinylReadyChip ready" : "vinylReadyChip"}>
                  <CheckCircle2 size={13} strokeWidth={2.1} />
                  <span>文本：{inputLength > 0 ? `${inputLength} 字` : "待输入"}</span>
                </span>
                <span className={isModelLoaded || canGenerate ? "vinylReadyChip ready" : "vinylReadyChip"}>
                  <CheckCircle2 size={13} strokeWidth={2.1} />
                  <span>引擎：{modelDisplayName}{isModelLoaded && !isDoubao ? " · 已热驻留" : ""}</span>
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
