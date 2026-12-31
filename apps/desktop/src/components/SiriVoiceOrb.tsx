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
  paused?: boolean;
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
  rimA: Rgb;
  rimB: Rgb;
  petals: [Rgb, Rgb, Rgb];
  filaments: [Rgb, Rgb, Rgb, Rgb];
  speed: number;
  baseScale: number;
  waveBoost: number;
  targetFps: number;
};

const PALETTES: Record<SiriOrbMode, ModePalette> = {
  idle: {
    rimA: [56, 208, 255],
    rimB: [168, 92, 255],
    petals: [
      [34, 178, 255],
      [126, 86, 255],
      [236, 78, 198]
    ],
    filaments: [
      [88, 236, 255],
      [158, 128, 255],
      [255, 118, 224],
      [190, 245, 255]
    ],
    speed: 0.42,
    baseScale: 0.96,
    waveBoost: 0.14,
    targetFps: 20
  },
  prewarming: {
    rimA: [48, 212, 255],
    rimB: [176, 98, 255],
    petals: [
      [36, 198, 255],
      [112, 92, 255],
      [240, 86, 196]
    ],
    filaments: [
      [78, 238, 255],
      [164, 126, 255],
      [255, 122, 218],
      [140, 255, 242]
    ],
    speed: 1.05,
    baseScale: 0.94,
    waveBoost: 0.28,
    targetFps: 24
  },
  listening: {
    rimA: [36, 224, 248],
    rimB: [98, 128, 255],
    petals: [
      [26, 212, 244],
      [68, 132, 255],
      [148, 92, 255]
    ],
    filaments: [
      [96, 248, 255],
      [94, 176, 255],
      [174, 128, 255],
      [168, 255, 244]
    ],
    speed: 0.65,
    baseScale: 0.98,
    waveBoost: 0.26,
    targetFps: 24
  },
  user_speaking: {
    rimA: [32, 244, 206],
    rimB: [56, 172, 255],
    petals: [
      [18, 232, 194],
      [38, 178, 255],
      [108, 118, 255]
    ],
    filaments: [
      [104, 255, 230],
      [84, 218, 255],
      [148, 162, 255],
      [226, 255, 250]
    ],
    speed: 1.35,
    baseScale: 1.03,
    waveBoost: 0.92,
    targetFps: 26
  },
  thinking: {
    rimA: [168, 94, 255],
    rimB: [255, 96, 186],
    petals: [
      [152, 76, 255],
      [246, 78, 176],
      [72, 146, 255]
    ],
    filaments: [
      [204, 134, 255],
      [255, 132, 208],
      [112, 198, 255],
      [255, 204, 172]
    ],
    speed: 1.65,
    baseScale: 0.96,
    waveBoost: 0.44,
    targetFps: 24
  },
  assistant_speaking: {
    rimA: [255, 76, 176],
    rimB: [48, 214, 255],
    petals: [
      [252, 66, 166],
      [134, 78, 255],
      [24, 206, 255]
    ],
    filaments: [
      [255, 116, 198],
      [82, 236, 255],
      [174, 124, 255],
      [255, 176, 128]
    ],
    speed: 1.42,
    baseScale: 1.04,
    waveBoost: 1.0,
    targetFps: 24
  },
  error: {
    rimA: [255, 92, 92],
    rimB: [255, 156, 86],
    petals: [
      [242, 72, 86],
      [255, 132, 74],
      [198, 56, 118]
    ],
    filaments: [
      [255, 138, 138],
      [255, 182, 124],
      [248, 108, 156],
      [255, 224, 214]
    ],
    speed: 0.55,
    baseScale: 0.94,
    waveBoost: 0.2,
    targetFps: 20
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
  paused = false,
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
  const pausedRef = useRef<boolean>(paused);
  const readAudioRef = useRef(readAudio);
  const resumeLoopRef = useRef<(() => void) | null>(null);

  modeRef.current = mode;
  progressRef.current = progress;
  pausedRef.current = paused;
  readAudioRef.current = readAudio;

  useEffect(() => {
    if (!paused) {
      resumeLoopRef.current?.();
    }
  }, [paused]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const sizeCss = 256;
    // Cap DPR at 1.5 to keep Chromium GPU backing texture small and avoid contending with local CUDA TTS.
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    canvas.width = Math.round(sizeCss * dpr);
    canvas.height = Math.round(sizeCss * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const initial = PALETTES[modeRef.current];
    let curRimA: Rgb = [...initial.rimA];
    let curRimB: Rgb = [...initial.rimB];
    let curPetals: [Rgb, Rgb, Rgb] = [
      [...initial.petals[0]],
      [...initial.petals[1]],
      [...initial.petals[2]]
    ];
    let curFilaments: [Rgb, Rgb, Rgb, Rgb] = [
      [...initial.filaments[0]],
      [...initial.filaments[1]],
      [...initial.filaments[2]],
      [...initial.filaments[3]]
    ];
    let curSpeed = initial.speed;
    let curScale = initial.baseScale;
    let curWave = initial.waveBoost;
    let smoothLevel = 0;
    let smoothBands: [number, number, number, number] = [0, 0, 0, 0];
    let smoothProgress = progressRef.current;
    let phase = 0.6;
    let lastDrawTs = 0;
    let lastStepTs = performance.now();
    let rafId = 0;
    let isHidden = document.hidden;

    const drawSilkPetal = (
      cx: number,
      cy: number,
      orbR: number,
      idx: number,
      t: number,
      energy: number,
      band: number,
      color: Rgb
    ) => {
      const dir = idx % 2 === 0 ? 1 : -1;
      const orbitAngle = t * (0.42 + idx * 0.14) * dir + idx * 2.09;
      const orbitR = orbR * (0.26 + 0.08 * Math.sin(t * 0.8 + idx) + band * 0.12);
      const px = cx + Math.cos(orbitAngle) * orbitR;
      const py = cy + Math.sin(orbitAngle * 1.1) * orbitR;

      const rx = orbR * (0.64 + energy * 0.12 + band * 0.15);
      const ry = orbR * (0.42 + energy * 0.1 + band * 0.14);
      const rot = orbitAngle * 0.85 + Math.sin(t * 0.6 + idx * 1.4) * 0.45;

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(rot);
      ctx.scale(1, ry / rx);
      const grad = ctx.createRadialGradient(0, 0, rx * 0.04, 0, 0, rx);
      const peak = 0.42 + energy * 0.18 + band * 0.14;
      grad.addColorStop(0, rgba(color, Math.min(0.74, peak)));
      grad.addColorStop(0.52, rgba(color, Math.min(0.38, peak * 0.48)));
      grad.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    const drawCausticFilament = (
      cx: number,
      cy: number,
      orbR: number,
      idx: number,
      t: number,
      energy: number,
      band: number,
      color: Rgb
    ) => {
      const steps = 44;
      const tilt = -0.34 + idx * 0.28 + Math.sin(t * 0.45 + idx) * 0.14;
      const cosT = Math.cos(tilt);
      const sinT = Math.sin(tilt);
      const span = orbR * 0.96;
      const freq = 1.65 + idx * 0.38;
      const amp = orbR * (0.14 + energy * 0.22 + band * 0.24) * (idx === 3 ? 0.72 : 1);
      const wavePhase = t * (1.55 + idx * 0.28) * (idx % 2 === 0 ? 1 : -1) + idx * 1.7;

      ctx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const u = (i / steps) * 2 - 1; // -1..1
        const envelope = Math.pow(Math.max(0, 1 - u * u), 0.72);
        const lx = u * span;
        const ly = (
          Math.sin(u * Math.PI * freq + wavePhase) * 0.68
          + Math.cos(u * Math.PI * (freq + 0.9) - wavePhase * 0.75) * 0.32
        ) * amp * envelope;
        const x = cx + lx * cosT - ly * sinT;
        const y = cy + lx * sinT + ly * cosT;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      // Soft translucent glow ribbon
      ctx.lineCap = "round";
      ctx.lineWidth = 7.5 + band * 5.5;
      ctx.strokeStyle = rgba(color, 0.14 + energy * 0.12 + band * 0.1);
      ctx.stroke();

      // Crisp luminous silk crest (signature Apple Siri filament)
      ctx.lineWidth = 1.45 + band * 0.9;
      ctx.strokeStyle = rgba(color, Math.min(0.92, 0.46 + energy * 0.24 + band * 0.2));
      ctx.stroke();
    };

    const drawFrame = (now: number, forceDraw = false) => {
      const targetMode = modeRef.current;
      const target = PALETTES[targetMode];
      const targetFps = reducedMotion ? 10 : target.targetFps;
      const minIntervalMs = 1000 / targetFps;
      if (!forceDraw && now - lastDrawTs < minIntervalMs) {
        return;
      }
      lastDrawTs = now;

      const dt = Math.min(0.08, Math.max(0.004, (now - lastStepTs) / 1000));
      lastStepTs = now;

      const colorStep = Math.min(1, dt * 4.8);
      curRimA = lerpRgb(curRimA, target.rimA, colorStep);
      curRimB = lerpRgb(curRimB, target.rimB, colorStep);
      for (let i = 0; i < 3; i += 1) {
        curPetals[i] = lerpRgb(curPetals[i], target.petals[i], colorStep);
      }
      for (let i = 0; i < 4; i += 1) {
        curFilaments[i] = lerpRgb(curFilaments[i], target.filaments[i], colorStep);
      }
      curSpeed = lerp(curSpeed, target.speed, colorStep);
      curScale = lerp(curScale, target.baseScale, colorStep);
      curWave = lerp(curWave, target.waveBoost, colorStep);

      const sample = readAudioRef.current();
      const levelLerp = sample.level > smoothLevel ? 0.42 : 0.2;
      smoothLevel = lerp(smoothLevel, Math.max(0, Math.min(1, sample.level)), levelLerp);
      for (let i = 0; i < 4; i += 1) {
        const b = Math.max(0, Math.min(1, sample.bands[i] ?? 0));
        smoothBands[i] = lerp(smoothBands[i], b, b > smoothBands[i] ? 0.44 : 0.22);
      }
      smoothProgress = lerp(smoothProgress, Math.max(0, Math.min(100, progressRef.current)), Math.min(1, dt * 6));

      const motionScale = reducedMotion ? 0.22 : 1;
      phase += dt * (curSpeed + smoothLevel * 1.4) * motionScale;

      ctx.clearRect(0, 0, sizeCss, sizeCss);
      const cx = sizeCss / 2;
      const cy = sizeCss / 2;
      const breath = Math.sin(phase * 1.05) * 0.018 * motionScale;
      const liveEnergy = Math.min(
        1,
        smoothLevel * curWave + (targetMode === "thinking" ? 0.24 : targetMode === "prewarming" ? 0.18 : 0.05)
      );
      const orbR = 82 * (curScale + breath + smoothLevel * 0.09);

      // 1) Subtle optical outer halo right around the crystal rim (replaces heavy CSS blur filter)
      const haloR = orbR * (1.42 + liveEnergy * 0.16);
      const haloGrad = ctx.createRadialGradient(cx, cy, orbR * 0.78, cx, cy, haloR);
      haloGrad.addColorStop(0, rgba(curRimA, 0.26 + liveEnergy * 0.18));
      haloGrad.addColorStop(0.5, rgba(curRimB, 0.11 + liveEnergy * 0.09));
      haloGrad.addColorStop(1, rgba(curRimB, 0));
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
      ctx.fill();

      // 2) Clipped sapphire-obsidian liquid crystal sphere body
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, orbR, 0, Math.PI * 2);
      ctx.clip();

      // Deep refractive obsidian-indigo glass interior for vivid jewel contrast in both themes
      const bodyGrad = ctx.createRadialGradient(
        cx - orbR * 0.22,
        cy - orbR * 0.26,
        orbR * 0.08,
        cx,
        cy,
        orbR * 1.04
      );
      bodyGrad.addColorStop(0, "rgb(24, 30, 62)");
      bodyGrad.addColorStop(0.58, "rgb(11, 15, 34)");
      bodyGrad.addColorStop(1, "rgb(5, 7, 18)");
      ctx.fillStyle = bodyGrad;
      ctx.fillRect(cx - orbR - 2, cy - orbR - 2, orbR * 2 + 4, orbR * 2 + 4);

      // 3) Translucent iridescent silk petals (controlled alpha -> rich prism colors, never flat white)
      ctx.globalCompositeOperation = "screen";
      for (let i = 0; i < 3; i += 1) {
        drawSilkPetal(cx, cy, orbR, i, phase, liveEnergy, smoothBands[i], curPetals[i]);
      }

      // 4) Signature Apple Siri luminous caustic wave filaments reacting to 4 audio bands
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < 4; i += 1) {
        drawCausticFilament(cx, cy, orbR, i, phase, liveEnergy, smoothBands[i], curFilaments[i]);
      }

      // 5) Restrained sparkling pearl heart (subtle focal point without blowing out colors)
      const heartR = orbR * (0.24 + liveEnergy * 0.14);
      const heartGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, heartR);
      heartGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.34 + liveEnergy * 0.22).toFixed(3)})`);
      heartGrad.addColorStop(0.55, rgba(curFilaments[0], 0.18 + liveEnergy * 0.14));
      heartGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = heartGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, heartR, 0, Math.PI * 2);
      ctx.fill();

      // 6) Optical chromatic inner-wall refraction arcs (Fresnel glass dispersion)
      ctx.globalCompositeOperation = "screen";
      const topArc = ctx.createLinearGradient(cx - orbR, cy - orbR, cx + orbR * 0.4, cy);
      topArc.addColorStop(0, rgba(curRimA, 0.58));
      topArc.addColorStop(0.55, "rgba(255, 255, 255, 0.24)");
      topArc.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.strokeStyle = topArc;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(cx, cy, orbR - 2.6, Math.PI * 0.92, Math.PI * 1.72);
      ctx.stroke();

      const botArc = ctx.createLinearGradient(cx - orbR * 0.2, cy, cx + orbR, cy + orbR);
      botArc.addColorStop(0, "rgba(255, 255, 255, 0)");
      botArc.addColorStop(0.5, rgba(curRimB, 0.44 + liveEnergy * 0.2));
      botArc.addColorStop(1, rgba(curRimA, 0.28));
      ctx.strokeStyle = botArc;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, orbR - 2.6, -Math.PI * 0.08, Math.PI * 0.72);
      ctx.stroke();

      // Curved liquid-glass specular crescent on upper-left hemisphere
      ctx.globalCompositeOperation = "source-over";
      ctx.save();
      ctx.translate(cx - orbR * 0.24, cy - orbR * 0.36);
      ctx.rotate(-0.48);
      ctx.scale(1, 0.52);
      const specGrad = ctx.createRadialGradient(0, 0, orbR * 0.02, 0, 0, orbR * 0.52);
      specGrad.addColorStop(0, "rgba(255, 255, 255, 0.42)");
      specGrad.addColorStop(0.48, "rgba(255, 255, 255, 0.11)");
      specGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = specGrad;
      ctx.beginPath();
      ctx.arc(0, 0, orbR * 0.52, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.restore();

      // 7) Razor-crisp Fresnel crystal edge rim
      const rimGrad = ctx.createLinearGradient(cx - orbR, cy - orbR, cx + orbR, cy + orbR);
      rimGrad.addColorStop(0, "rgba(255, 255, 255, 0.62)");
      rimGrad.addColorStop(0.45, rgba(curRimA, 0.48 + liveEnergy * 0.22));
      rimGrad.addColorStop(1, rgba(curRimB, 0.52 + liveEnergy * 0.22));
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cy, orbR - 0.7, 0, Math.PI * 2);
      ctx.stroke();

      // 8) Prewarming luminous progress ring outside the crystal shell
      if (targetMode === "prewarming") {
        const ringR = orbR + 14;
        const isDark = document.documentElement.getAttribute("data-theme") === "dark";
        ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.11)" : "rgba(32, 42, 82, 0.13)";
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        const startAngle = -Math.PI / 2;
        const clampedPct = Math.max(4, Math.min(100, smoothProgress));
        const endAngle = startAngle + (clampedPct / 100) * Math.PI * 2;
        const arcGrad = ctx.createLinearGradient(cx - ringR, cy - ringR, cx + ringR, cy + ringR);
        arcGrad.addColorStop(0, rgba(curRimA, 0.96));
        arcGrad.addColorStop(0.55, rgba(curPetals[1], 0.96));
        arcGrad.addColorStop(1, rgba(curRimB, 0.96));
        ctx.strokeStyle = arcGrad;
        ctx.lineWidth = 3.2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, startAngle, endAngle);
        ctx.stroke();

        const headX = cx + Math.cos(endAngle) * ringR;
        const headY = cy + Math.sin(endAngle) * ringR;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(headX, headY, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const tick = (now: number) => {
      if (isHidden || pausedRef.current) {
        rafId = 0;
        return;
      }
      drawFrame(now);
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafId !== 0 || isHidden || pausedRef.current) return;
      lastStepTs = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      isHidden = document.hidden;
      if (isHidden && rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!isHidden && !pausedRef.current) {
        startLoop();
      }
    };

    // Draw initial frame immediately so paused/drawer states never render blank.
    resumeLoopRef.current = startLoop;
    drawFrame(performance.now(), true);
    if (!pausedRef.current && !isHidden) {
      startLoop();
    }

    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      resumeLoopRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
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
      <canvas ref={canvasRef} className="siriOrbCanvas" width={256} height={256} aria-hidden="true" />
    </button>
  );
}
