import { useEffect, useRef } from "react";

import type { AccentTheme, AppTheme } from "../app-types";

export type LiveOscilloscopeProps = {
  theme: AppTheme;
  accentTheme: AccentTheme;
  active: boolean;
  online: boolean;
  vramUsedMb?: number | null;
  vramTotalMb?: number | null;
};

/**
 * Compact 34px real-time oscilloscope ribbon embedded in the right rail
 * so the monitor column stays one-screen crisp without vertical overflow.
 */
export function LiveOscilloscope({
  theme,
  accentTheme,
  active,
  online,
  vramUsedMb,
  vramTotalMb
}: LiveOscilloscopeProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let frameId = 0;

    const draw = (ts: number) => {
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
          const ac2 = cs.getPropertyValue("--accent-2").trim() || ac;

          const grad = ctx.createLinearGradient(0, 0, rect.width, 0);
          grad.addColorStop(0, ac2);
          grad.addColorStop(1, ac);

          const t = reducedMotion ? 0.5 : ts * 0.001;
          const amp = active ? 9.5 : online ? 3.2 : 1.0;
          const speed = active ? 8.2 : 2.1;

          ctx.strokeStyle = grad;
          ctx.globalAlpha = online ? (active ? 0.95 : 0.72) : 0.35;
          ctx.lineWidth = 1.8;
          ctx.lineCap = "round";
          ctx.beginPath();
          for (let x = 0; x <= rect.width; x += 2.5) {
            const nx = x / rect.width;
            const env = Math.sin(nx * Math.PI);
            const y = rect.height / 2
              + Math.sin(nx * 14 + t * speed) * amp * env
              + Math.cos(nx * 24 - t * (speed * 0.6)) * (amp * 0.32) * env;
            if (x === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
      if (!reducedMotion) {
        frameId = requestAnimationFrame(draw);
      }
    };

    frameId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frameId);
  }, [accentTheme, active, online, theme]);

  const hasVram = typeof vramTotalMb === "number" && vramTotalMb > 0 && typeof vramUsedMb === "number";
  const vramLabel = hasVram
    ? `${(vramUsedMb / 1024).toFixed(1)}/${(vramTotalMb / 1024).toFixed(0)}G`
    : online ? "LIVE" : "IDLE";

  return (
    <div className="vinylScopeRibbon" aria-label="引擎实时声波指示">
      <span className={active ? "vinylScopeDot active" : online ? "vinylScopeDot online" : "vinylScopeDot"} aria-hidden="true" />
      <div className="vinylScopeRibbonCanvas">
        <canvas ref={canvasRef} aria-hidden="true" />
      </div>
      <span className="vinylScopeRibbonMeta">{vramLabel}</span>
    </div>
  );
}
