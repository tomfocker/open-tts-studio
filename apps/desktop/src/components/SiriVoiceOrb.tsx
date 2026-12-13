import { useEffect, useRef } from "react";

export type SiriOrbMode =
  | "idle"
  | "prewarming"
  | "listening"
  | "user_speaking"
  | "thinking"
  | "assistant_speaking"
  | "error";

export type OrbAudioSample = {
  level: number;
  bands: [number, number, number, number];
};

type SiriVoiceOrbProps = {
  mode: SiriOrbMode;
  progress?: number;
  readAudio: () => OrbAudioSample;
  onClick?: () => void;
  onMouseDown?: () => void;
  onMouseUp?: () => void;
  onMouseLeave?: () => void;
  onTouchStart?: () => void;
  onTouchEnd?: () => void;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
};

type Rgb = [number, number, number];

type ModePalette = {
  aura: Rgb;
  ribbons: [Rgb, Rgb, Rgb, Rgb, Rgb];
  core: Rgb;
  speed: number;
  baseScale: number;
  waveBoost: number;
};

const PALETTES: Record<SiriOrbMode, ModePalette> = {
  idle: {
    aura: [96, 128, 255],
    ribbons: [
      [88, 130, 255],
      [148, 102, 255],
      [68, 198, 245],
      [216, 118, 232],
      [158, 210, 255]
    ],
    core: [224, 238, 255],
    speed: 0.45,
    baseScale: 0.9,
    waveBoost: 0.16
  },
  prewarming: {
    aura: [110, 140, 255],
    ribbons: [
      [72, 186, 255],
      [134, 104, 255],
      [232, 116, 214],
      [84, 224, 212],
      [186, 214, 255]
    ],
    core: [236, 244, 255],
    speed: 1.35,
    baseScale: 0.94,
    waveBoost: 0.34
  },
  listening: {
    aura: [58, 184, 255],
    ribbons: [
      [56, 182, 255],
      [96, 124, 255],
      [76, 228, 214],
      [172, 112, 255],
      [186, 242, 255]
    ],
    core: [232, 248, 255],
    speed: 0.72,
    baseScale: 0.96,
    waveBoost: 0.28
  },
  user_speaking: {
    aura: [46, 218, 196],
    ribbons: [
      [40, 226, 196],
      [56, 178, 255],
      [114, 136, 255],
      [78, 244, 222],
      [212, 255, 248]
    ],
    core: [242, 255, 252],
    speed: 1.55,
    baseScale: 1.04,
    waveBoost: 0.85
  },
  thinking: {
    aura: [168, 106, 255],
    ribbons: [
      [168, 96, 255],
      [246, 112, 196],
      [96, 148, 255],
      [255, 166, 128],
      [246, 220, 255]
    ],
    core: [252, 240, 255],
    speed: 2.05,
    baseScale: 0.93,
    waveBoost: 0.48
  },
  assistant_speaking: {
    aura: [192, 102, 255],
    ribbons: [
      [248, 94, 182],
      [148, 92, 255],
      [52, 196, 255],
      [255, 148, 108],
      [240, 232, 255]
    ],
    core: [255, 246, 255],
    speed: 1.65,
    baseScale: 1.05,
    waveBoost: 0.96
  },
  error: {
    aura: [242, 92, 92],
    ribbons: [
      [244, 96, 96],
      [255, 148, 92],
      [212, 74, 122],
      [255, 178, 120],
      [255, 226, 220]
    ],
    core: [255, 238, 236],
    speed: 0.65,
    baseScale: 0.9,
    waveBoost: 0.22
  }
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(cur: Rgb, target: Rgb, t: number): Rgb {
  return [
    lerp(cur[0], target[0], t),
    lerp(cur[1], target[1], t),
    lerp(cur[2], target[2], t)
  ];
}

function rgba(rgb: Rgb, alpha: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${alpha.toFixed(3)})`;
}

export function SiriVoiceOrb({
  mode,
  progress = 0,
  readAudio,
  onClick,
  onMouseDown,
  onMouseUp,
  onMouseLeave,
  onTouchStart,
  onTouchEnd,
  ariaLabel,
  title,
  disabled = false
}: SiriVoiceOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modeRef = useRef<SiriOrbMode>(mode);
  const progressRef = useRef<number>(progress);
  const readAudioRef = useRef(readAudio);

  modeRef.current = mode;
  progressRef.current = progress;
  readAudioRef.current = readAudio;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const initial = PALETTES[modeRef.current];
    let curAura: Rgb = [...initial.aura];
    let curCore: Rgb = [...initial.core];
    let curRibbons: [Rgb, Rgb, Rgb, Rgb, Rgb] = [
      [...initial.ribbons[0]],
      [...initial.ribbons[1]],
      [...initial.ribbons[2]],
      [...initial.ribbons[3]],
      [...initial.ribbons[4]]
    ];
    let curSpeed = initial.speed;
    let curScale = initial.baseScale;
    let curWave = initial.waveBoost;
    let smoothLevel = 0;
    let smoothBands: [number, number, number, number] = [0, 0, 0, 0];
    let smoothProgress = progressRef.current;
    let phase = 0;
    let lastTs = performance.now();
    let rafId = 0;

    const sizeCss = 280;
    const syncCanvasResolution = () => {
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      const target = Math.round(sizeCss * dpr);
      if (canvas.width !== target || canvas.height !== target) {
        canvas.width = target;
        canvas.height = target;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawOrganicRibbon = (
      cx: number,
      cy: number,
      radius: number,
      ribbonIndex: number,
      t: number,
      energy: number,
      bandEnergy: number,
      color: Rgb,
      isDark: boolean
    ) => {
      const points = 68;
      const angleOffset = ribbonIndex * 1.28 + t * (0.45 + ribbonIndex * 0.14) * (ribbonIndex % 2 === 0 ? 1 : -1);
      const orbitDist = radius * (0.14 + 0.08 * Math.sin(t * 0.9 + ribbonIndex * 1.7) + bandEnergy * 0.16);
      const ox = cx + Math.cos(angleOffset) * orbitDist;
      const oy = cy + Math.sin(angleOffset * 1.15) * orbitDist;
      const baseR = radius * (0.56 + (ribbonIndex % 3) * 0.08 + energy * 0.12 + bandEnergy * 0.14);

      ctx.beginPath();
      for (let i = 0; i <= points; i += 1) {
        const theta = (i / points) * Math.PI * 2;
        const h1 = Math.sin(theta * 2 + t * (1.2 + ribbonIndex * 0.25) + ribbonIndex * 1.3);
        const h2 = Math.cos(theta * 3 - t * (1.6 + ribbonIndex * 0.18) + ribbonIndex * 2.1);
        const h3 = Math.sin(theta * 5 + t * 2.3 + ribbonIndex);
        const deform = 1 + (0.09 + energy * 0.16 + bandEnergy * 0.14) * h1
          + (0.06 + energy * 0.11) * h2
          + (0.025 + bandEnergy * 0.08) * h3;
        const r = baseR * deform;
        const px = ox + Math.cos(theta) * r;
        const py = oy + Math.sin(theta) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();

      const grad = ctx.createRadialGradient(
        ox - baseR * 0.2,
        oy - baseR * 0.2,
        baseR * 0.06,
        ox,
        oy,
        baseR * 1.25
      );
      const peakAlpha = isDark ? (0.64 + energy * 0.24) : (0.58 + energy * 0.24);
      grad.addColorStop(0, rgba(color, Math.min(0.92, peakAlpha)));
      grad.addColorStop(0.54, rgba(color, Math.min(0.58, peakAlpha * 0.6)));
      grad.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = grad;
      ctx.fill();
    };

    const render = (now: number) => {
      syncCanvasResolution();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      const targetMode = modeRef.current;
      const target = PALETTES[targetMode];
      const colorStep = Math.min(1, dt * 4.5);

      curAura = lerpRgb(curAura, target.aura, colorStep);
      curCore = lerpRgb(curCore, target.core, colorStep);
      for (let i = 0; i < 5; i += 1) {
        curRibbons[i] = lerpRgb(curRibbons[i], target.ribbons[i], colorStep);
      }
      curSpeed = lerp(curSpeed, target.speed, colorStep);
      curScale = lerp(curScale, target.baseScale, colorStep);
      curWave = lerp(curWave, target.waveBoost, colorStep);

      const sample = readAudioRef.current();
      const levelLerp = sample.level > smoothLevel ? 0.34 : 0.14;
      smoothLevel = lerp(smoothLevel, Math.max(0, Math.min(1, sample.level)), levelLerp);
      for (let i = 0; i < 4; i += 1) {
        const b = Math.max(0, Math.min(1, sample.bands[i] ?? 0));
        smoothBands[i] = lerp(smoothBands[i], b, b > smoothBands[i] ? 0.36 : 0.16);
      }
      smoothProgress = lerp(smoothProgress, Math.max(0, Math.min(100, progressRef.current)), Math.min(1, dt * 6));

      const motionScale = reducedMotion ? 0.22 : 1;
      phase += dt * (curSpeed + smoothLevel * 1.45) * motionScale;

      ctx.clearRect(0, 0, sizeCss, sizeCss);
      const cx = sizeCss / 2;
      const cy = sizeCss / 2;
      const breath = Math.sin(phase * 1.15) * 0.028 * motionScale;
      const liveEnergy = Math.min(1, smoothLevel * curWave + (targetMode === "thinking" ? 0.26 : targetMode === "prewarming" ? 0.2 : 0.04));
      const orbRadius = 74 * (curScale + breath + smoothLevel * 0.14);

      // 1) Outer ambient atmospheric halo
      const haloRadius = orbRadius * (1.82 + liveEnergy * 0.36);
      const halo = ctx.createRadialGradient(cx, cy, orbRadius * 0.45, cx, cy, haloRadius);
      halo.addColorStop(0, rgba(curAura, isDark ? 0.36 + liveEnergy * 0.22 : 0.28 + liveEnergy * 0.18));
      halo.addColorStop(0.55, rgba(curRibbons[1], isDark ? 0.14 + liveEnergy * 0.1 : 0.11 + liveEnergy * 0.08));
      halo.addColorStop(1, rgba(curAura, 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, haloRadius, 0, Math.PI * 2);
      ctx.fill();

      // 2) Clipped translucent glass sphere body + flowing multi-color Siri fluid ribbons
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, orbRadius, 0, Math.PI * 2);
      ctx.clip();

      // Deep luminous glass backdrop inside the orb
      const bgGrad = ctx.createRadialGradient(
        cx - orbRadius * 0.26,
        cy - orbRadius * 0.28,
        orbRadius * 0.08,
        cx,
        cy,
        orbRadius * 1.05
      );
      if (isDark) {
        bgGrad.addColorStop(0, "rgba(38, 42, 76, 0.94)");
        bgGrad.addColorStop(0.65, "rgba(17, 20, 42, 0.96)");
        bgGrad.addColorStop(1, "rgba(9, 11, 24, 0.98)");
      } else {
        bgGrad.addColorStop(0, "rgba(42, 52, 102, 0.88)");
        bgGrad.addColorStop(0.62, "rgba(24, 30, 68, 0.92)");
        bgGrad.addColorStop(1, "rgba(16, 20, 48, 0.96)");
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(cx - orbRadius - 2, cy - orbRadius - 2, orbRadius * 2 + 4, orbRadius * 2 + 4);

      // Additive / screen glowing fluid layers reacting to voice bands
      ctx.globalCompositeOperation = "screen";
      for (let i = 0; i < 5; i += 1) {
        const band = smoothBands[i % 4];
        drawOrganicRibbon(cx, cy, orbRadius, i, phase, liveEnergy, band, curRibbons[i], isDark);
      }

      // Inner incandescent luminous core (Siri pearl heart)
      const coreR = orbRadius * (0.31 + liveEnergy * 0.2 + Math.sin(phase * 1.8) * 0.035);
      const coreGrad = ctx.createRadialGradient(
        cx + Math.cos(phase * 0.8) * orbRadius * 0.09,
        cy + Math.sin(phase * 0.9) * orbRadius * 0.09,
        0,
        cx,
        cy,
        coreR
      );
      coreGrad.addColorStop(0, rgba(curCore, 0.52 + liveEnergy * 0.22));
      coreGrad.addColorStop(0.48, rgba(curRibbons[2], 0.3 + liveEnergy * 0.16));
      coreGrad.addColorStop(1, rgba(curCore, 0));
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.fill();

      // Top-left liquid glass specular sheen
      ctx.globalCompositeOperation = "source-over";
      const sheen = ctx.createRadialGradient(
        cx - orbRadius * 0.34,
        cy - orbRadius * 0.38,
        orbRadius * 0.02,
        cx - orbRadius * 0.28,
        cy - orbRadius * 0.32,
        orbRadius * 0.65
      );
      sheen.addColorStop(0, "rgba(255, 255, 255, 0.34)");
      sheen.addColorStop(0.42, "rgba(255, 255, 255, 0.08)");
      sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = sheen;
      ctx.beginPath();
      ctx.arc(cx, cy, orbRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 3) Crisp Fresnel glass edge ring
      const rim = ctx.createLinearGradient(cx - orbRadius, cy - orbRadius, cx + orbRadius, cy + orbRadius);
      rim.addColorStop(0, "rgba(255, 255, 255, 0.48)");
      rim.addColorStop(0.45, rgba(curRibbons[0], 0.28 + liveEnergy * 0.25));
      rim.addColorStop(1, rgba(curRibbons[2], 0.36 + liveEnergy * 0.25));
      ctx.strokeStyle = rim;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, orbRadius - 0.75, 0, Math.PI * 2);
      ctx.stroke();

      // 4) Prewarming progress ring around the orb
      if (targetMode === "prewarming") {
        const ringR = orbRadius + 14;
        ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(38, 48, 86, 0.12)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        const startAngle = -Math.PI / 2;
        const clampedPct = Math.max(4, Math.min(100, smoothProgress));
        const endAngle = startAngle + (clampedPct / 100) * Math.PI * 2;
        const arcGrad = ctx.createLinearGradient(cx - ringR, cy - ringR, cx + ringR, cy + ringR);
        arcGrad.addColorStop(0, rgba(curRibbons[0], 0.95));
        arcGrad.addColorStop(0.5, rgba(curRibbons[1], 0.95));
        arcGrad.addColorStop(1, rgba(curRibbons[2], 0.95));
        ctx.strokeStyle = arcGrad;
        ctx.lineWidth = 3.2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, startAngle, endAngle);
        ctx.stroke();

        // Luminous head dot on the progress arc
        const headX = cx + Math.cos(endAngle) * ringR;
        const headY = cy + Math.sin(endAngle) * ringR;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(headX, headY, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <button
      type="button"
      className={`siriOrbButton mode-${mode}`}
      onClick={onClick}
      onMouseDown={onMouseDown}
      onMouseUp={onMouseUp}
      onMouseLeave={onMouseLeave}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      disabled={disabled}
      aria-label={ariaLabel}
      title={title}
    >
      <canvas ref={canvasRef} className="siriOrbCanvas" width={280} height={280} aria-hidden="true" />
    </button>
  );
}
