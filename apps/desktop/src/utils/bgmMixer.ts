import { buildWaveformPeaks } from "../components/AudioWaveform";

export const BGM_MAX_FILE_BYTES = 120 * 1024 * 1024;
export const BGM_MIN_SELECTION_SECONDS = 0.2;

export type BgmTrack = {
  id: string;
  name: string;
  fileSizeBytes: number;
  durationSeconds: number;
  peaks: number[];
  trimStartSeconds: number;
  trimEndSeconds: number;
  audioBuffer: AudioBuffer;
  savedClipId?: string;
  filePath?: string;
};

export type BgmMixSettings = {
  enabled: boolean;
  voiceVolume: number;
  bgmVolume: number;
  introDelaySeconds: number;
  loopSelection: boolean;
  fadeEnabled: boolean;
};

export const DEFAULT_BGM_MIX_SETTINGS: BgmMixSettings = {
  enabled: true,
  voiceVolume: 1,
  bgmVolume: 0.28,
  introDelaySeconds: 0,
  loopSelection: true,
  fadeEnabled: true
};

export function normalizeBgmSelection(
  startSeconds: number,
  endSeconds: number,
  durationSeconds: number
): { start: number; end: number; span: number } {
  const safeDur = Math.max(0, Number.isFinite(durationSeconds) ? durationSeconds : 0);
  if (safeDur <= 0) {
    return { start: 0, end: 0, span: 0 };
  }
  const minSpan = Math.min(BGM_MIN_SELECTION_SECONDS, safeDur);
  const s = Math.max(0, Math.min(safeDur - minSpan, Number.isFinite(startSeconds) ? startSeconds : 0));
  const e = Math.max(s + minSpan, Math.min(safeDur, Number.isFinite(endSeconds) ? endSeconds : safeDur));
  return { start: s, end: e, span: e - s };
}

export async function decodeAudioBufferFromBytes(bytes: ArrayBuffer): Promise<AudioBuffer> {
  if (!window.AudioContext) {
    throw new Error("当前运行环境不支持 Web Audio 解码。");
  }
  const context = new window.AudioContext();
  try {
    return await context.decodeAudioData(bytes.slice(0));
  } finally {
    await context.close().catch(() => undefined);
  }
}

export async function decodeBgmArrayBuffer(
  bytes: ArrayBuffer,
  meta: {
    id?: string;
    name: string;
    fileSizeBytes?: number;
    savedClipId?: string;
    filePath?: string;
  }
): Promise<BgmTrack> {
  const audioBuffer = await decodeAudioBufferFromBytes(bytes);
  if (!audioBuffer.duration || audioBuffer.duration <= 0) {
    throw new Error("无法解析该音频的有效时长，请检查文件格式。");
  }
  const peaks = buildWaveformPeaks(audioBuffer);
  return {
    id: meta.id ?? (globalThis.crypto?.randomUUID?.() ?? `bgm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
    name: meta.name,
    fileSizeBytes: meta.fileSizeBytes ?? bytes.byteLength,
    durationSeconds: audioBuffer.duration,
    peaks,
    trimStartSeconds: 0,
    trimEndSeconds: audioBuffer.duration,
    audioBuffer,
    savedClipId: meta.savedClipId,
    filePath: meta.filePath
  };
}

export async function decodeBgmFile(file: File): Promise<BgmTrack> {
  if (file.size <= 0) {
    throw new Error("所选音频文件为空。");
  }
  if (file.size > BGM_MAX_FILE_BYTES) {
    throw new Error("背景音乐文件过大（上限 120 MB），请换一首更轻量的音频。");
  }
  const bytes = await file.arrayBuffer();
  return decodeBgmArrayBuffer(bytes, {
    name: file.name.replace(/\.[^/.]+$/, "") || file.name,
    fileSizeBytes: file.size
  });
}

/**
 * Lightweight companion BGM bed player synchronized with <audio> playback
 * (generated speech player, stage voice sample preview, voice library preview)
 * and solo BGM selection auditioning.
 */
export class BgmBedController {
  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private rafId = 0;
  private active = false;

  private ensureContext(): AudioContext {
    if (!this.context || this.context.state === "closed") {
      this.context = new window.AudioContext();
    }
    if (this.context.state === "suspended") {
      void this.context.resume().catch(() => undefined);
    }
    return this.context;
  }

  public isPlaying(): boolean {
    return this.active;
  }

  public startCompanion(track: BgmTrack, settings: BgmMixSettings, voiceElapsedSeconds = 0): void {
    this.stop(0);
    if (!settings.enabled || track.durationSeconds <= 0) return;
    const { start, end, span } = normalizeBgmSelection(
      track.trimStartSeconds,
      track.trimEndSeconds,
      track.durationSeconds
    );
    if (span <= 0) return;

    const ctx = this.ensureContext();
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = track.audioBuffer;
    source.loop = settings.loopSelection;
    source.loopStart = start;
    source.loopEnd = end;

    const targetGain = Math.max(0, Math.min(1, settings.bgmVolume));
    const now = ctx.currentTime;
    if (settings.fadeEnabled && targetGain > 0.001) {
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(targetGain, now + Math.min(0.4, span * 0.25));
    } else {
      gain.gain.setValueAtTime(targetGain, now);
    }

    source.connect(gain);
    gain.connect(ctx.destination);

    let offsetInSelection = Math.max(0, voiceElapsedSeconds);
    if (settings.loopSelection) {
      offsetInSelection = offsetInSelection % span;
    } else if (offsetInSelection >= span) {
      return;
    }

    const startOffset = start + offsetInSelection;
    if (settings.loopSelection) {
      source.start(now, startOffset);
    } else {
      source.start(now, startOffset, Math.max(0.02, end - startOffset));
    }

    this.source = source;
    this.gainNode = gain;
    this.active = true;
    source.onended = () => {
      if (this.source === source) {
        this.active = false;
        this.source = null;
        this.gainNode = null;
      }
    };
  }

  public startSolo(
    track: BgmTrack,
    settings: BgmMixSettings,
    options?: {
      startAtSeconds?: number;
      onProgress?: (currentSeconds: number) => void;
      onEnded?: () => void;
    }
  ): void {
    this.stop(0);
    const { start, end, span } = normalizeBgmSelection(
      track.trimStartSeconds,
      track.trimEndSeconds,
      track.durationSeconds
    );
    if (span <= 0) return;

    const ctx = this.ensureContext();
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = track.audioBuffer;
    source.loop = settings.loopSelection;
    source.loopStart = start;
    source.loopEnd = end;

    const targetGain = Math.max(0.05, Math.min(1, settings.bgmVolume > 0.02 ? settings.bgmVolume : 0.65));
    const now = ctx.currentTime;
    if (settings.fadeEnabled) {
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(targetGain, now + Math.min(0.25, span * 0.2));
    } else {
      gain.gain.setValueAtTime(targetGain, now);
    }

    source.connect(gain);
    gain.connect(ctx.destination);

    const requestedStart = options?.startAtSeconds;
    const initialPos = requestedStart !== undefined && requestedStart >= start && requestedStart < end - 0.05
      ? requestedStart
      : start;

    if (settings.loopSelection) {
      source.start(now, initialPos);
    } else {
      source.start(now, initialPos, Math.max(0.02, end - initialPos));
    }

    this.source = source;
    this.gainNode = gain;
    this.active = true;

    const startedAtCtx = now;
    const tick = () => {
      if (!this.active || this.source !== source || !this.context) return;
      const elapsed = Math.max(0, this.context.currentTime - startedAtCtx);
      const pos = settings.loopSelection
        ? start + ((initialPos - start + elapsed) % span)
        : Math.min(end, initialPos + elapsed);
      options?.onProgress?.(pos);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);

    source.onended = () => {
      if (this.source === source) {
        cancelAnimationFrame(this.rafId);
        this.active = false;
        this.source = null;
        this.gainNode = null;
        options?.onEnded?.();
      }
    };
  }

  public setVolume(volume: number): void {
    if (!this.gainNode || !this.context || !this.active) return;
    const clamped = Math.max(0, Math.min(1, volume));
    this.gainNode.gain.setTargetAtTime(clamped, this.context.currentTime, 0.025);
  }

  public stop(fadeOutSeconds = 0.12): void {
    cancelAnimationFrame(this.rafId);
    const source = this.source;
    const gain = this.gainNode;
    const ctx = this.context;
    this.source = null;
    this.gainNode = null;
    this.active = false;
    if (!source) return;
    try {
      if (fadeOutSeconds > 0 && gain && ctx && ctx.state === "running") {
        const now = ctx.currentTime;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
        gain.gain.linearRampToValueAtTime(0.0001, now + fadeOutSeconds);
        source.stop(now + fadeOutSeconds + 0.02);
      } else {
        source.stop();
      }
    } catch {
      // Source may have already ended.
    }
  }

  public dispose(): void {
    this.stop(0);
    if (this.context && this.context.state !== "closed") {
      void this.context.close().catch(() => undefined);
    }
    this.context = null;
  }
}

/**
 * Sample-accurate dual-track ensemble audition player for Voice + BGM selection
 * with intro pre-roll, live gain A/B muting, and smooth fade-in / outro fade-out.
 */
export class BgmEnsembleController {
  private context: AudioContext | null = null;
  private voiceSource: AudioBufferSourceNode | null = null;
  private bgmSource: AudioBufferSourceNode | null = null;
  private voiceGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private rafId = 0;
  private active = false;
  private endTimer = 0;

  private ensureContext(): AudioContext {
    if (!this.context || this.context.state === "closed") {
      this.context = new window.AudioContext();
    }
    if (this.context.state === "suspended") {
      void this.context.resume().catch(() => undefined);
    }
    return this.context;
  }

  public start(
    voiceBuffer: AudioBuffer,
    bgmTrack: BgmTrack | null,
    settings: BgmMixSettings,
    options?: {
      bgmMuted?: boolean;
      onProgress?: (elapsedSeconds: number, totalSeconds: number, bgmPosSeconds: number | null) => void;
      onEnded?: () => void;
    }
  ): { totalSeconds: number } {
    this.stop();
    const ctx = this.ensureContext();
    const now = ctx.currentTime + 0.03;

    const intro = bgmTrack ? Math.max(0, Math.min(5, settings.introDelaySeconds)) : 0;
    const outroTail = bgmTrack && settings.fadeEnabled ? 1.1 : 0.15;
    const voiceDuration = voiceBuffer.duration;
    const totalDuration = intro + voiceDuration + outroTail;

    const voiceSource = ctx.createBufferSource();
    const voiceGain = ctx.createGain();
    voiceSource.buffer = voiceBuffer;
    voiceGain.gain.setValueAtTime(Math.max(0, Math.min(1.5, settings.voiceVolume)), now);
    voiceSource.connect(voiceGain);
    voiceGain.connect(ctx.destination);
    voiceSource.start(now + intro);

    let bgmSource: AudioBufferSourceNode | null = null;
    let bgmGain: GainNode | null = null;
    let bgmSel = { start: 0, end: 0, span: 0 };

    if (bgmTrack && bgmTrack.durationSeconds > 0) {
      bgmSel = normalizeBgmSelection(bgmTrack.trimStartSeconds, bgmTrack.trimEndSeconds, bgmTrack.durationSeconds);
      if (bgmSel.span > 0) {
        bgmSource = ctx.createBufferSource();
        bgmGain = ctx.createGain();
        bgmSource.buffer = bgmTrack.audioBuffer;
        bgmSource.loop = settings.loopSelection;
        bgmSource.loopStart = bgmSel.start;
        bgmSource.loopEnd = bgmSel.end;

        const liveBgmGain = options?.bgmMuted ? 0 : Math.max(0, Math.min(1, settings.bgmVolume));
        const fadeInDur = settings.fadeEnabled ? Math.min(0.65, totalDuration * 0.25) : 0;
        const fadeOutDur = settings.fadeEnabled ? Math.min(1.0, Math.max(0.3, outroTail)) : 0;

        if (fadeInDur > 0.02 && liveBgmGain > 0.001) {
          bgmGain.gain.setValueAtTime(0.0001, now);
          bgmGain.gain.linearRampToValueAtTime(liveBgmGain, now + fadeInDur);
        } else {
          bgmGain.gain.setValueAtTime(liveBgmGain, now);
        }

        if (fadeOutDur > 0.02 && totalDuration > fadeInDur + fadeOutDur) {
          bgmGain.gain.setValueAtTime(liveBgmGain, now + totalDuration - fadeOutDur);
          bgmGain.gain.linearRampToValueAtTime(0.0001, now + totalDuration);
        }

        bgmSource.connect(bgmGain);
        bgmGain.connect(ctx.destination);

        if (settings.loopSelection) {
          bgmSource.start(now, bgmSel.start);
          bgmSource.stop(now + totalDuration + 0.04);
        } else {
          const playDur = Math.min(bgmSel.span, totalDuration);
          bgmSource.start(now, bgmSel.start, playDur);
        }
      }
    }

    this.voiceSource = voiceSource;
    this.voiceGain = voiceGain;
    this.bgmSource = bgmSource;
    this.bgmGain = bgmGain;
    this.active = true;

    const tick = () => {
      if (!this.active || !this.context) return;
      const elapsed = Math.max(0, Math.min(totalDuration, this.context.currentTime - now));
      let bgmPos: number | null = null;
      if (bgmTrack && bgmSel.span > 0) {
        bgmPos = settings.loopSelection
          ? bgmSel.start + (elapsed % bgmSel.span)
          : Math.min(bgmSel.end, bgmSel.start + elapsed);
      }
      options?.onProgress?.(elapsed, totalDuration, bgmPos);
      if (elapsed < totalDuration) {
        this.rafId = requestAnimationFrame(tick);
      }
    };
    this.rafId = requestAnimationFrame(tick);

    this.endTimer = window.setTimeout(() => {
      if (this.active && this.voiceSource === voiceSource) {
        this.stop();
        options?.onEnded?.();
      }
    }, Math.ceil((totalDuration + 0.08) * 1000));

    return { totalSeconds: totalDuration };
  }

  public setVoiceVolume(volume: number): void {
    if (!this.voiceGain || !this.context || !this.active) return;
    this.voiceGain.gain.setTargetAtTime(Math.max(0, Math.min(1.5, volume)), this.context.currentTime, 0.025);
  }

  public setBgmVolume(volume: number): void {
    if (!this.bgmGain || !this.context || !this.active) return;
    const now = this.context.currentTime;
    this.bgmGain.gain.cancelScheduledValues(now);
    this.bgmGain.gain.setTargetAtTime(Math.max(0, Math.min(1, volume)), now, 0.025);
  }

  public stop(): void {
    cancelAnimationFrame(this.rafId);
    window.clearTimeout(this.endTimer);
    this.endTimer = 0;
    this.active = false;
    for (const node of [this.voiceSource, this.bgmSource]) {
      if (node) {
        try {
          node.stop();
        } catch {
          // ignore
        }
      }
    }
    this.voiceSource = null;
    this.bgmSource = null;
    this.voiceGain = null;
    this.bgmGain = null;
  }

  public dispose(): void {
    this.stop();
    if (this.context && this.context.state !== "closed") {
      void this.context.close().catch(() => undefined);
    }
    this.context = null;
  }
}

export function encodeAudioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const channels = Array.from({ length: numChannels }, (_, idx) => buffer.getChannelData(idx));

  // Gentle peak limiter only if mix exceeds 0.98
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < numFrames; i += 1) {
      const a = Math.abs(ch[i] ?? 0);
      if (a > peak) peak = a;
    }
  }
  const scale = peak > 0.98 ? 0.98 / peak : 1;

  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataByteLength = numFrames * blockAlign;
  const out = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(out);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i += 1) {
    for (let c = 0; c < numChannels; c += 1) {
      const sample = Math.max(-1, Math.min(1, (channels[c][i] ?? 0) * scale));
      view.setInt16(offset, sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), true);
      offset += 2;
    }
  }

  return new Blob([out], { type: "audio/wav" });
}

export async function renderMixedWavBlob(
  voiceBuffer: AudioBuffer,
  bgmTrack: BgmTrack,
  settings: BgmMixSettings
): Promise<Blob> {
  if (!window.OfflineAudioContext) {
    throw new Error("当前运行环境不支持离线混音渲染。");
  }
  const sampleRate = Math.min(48000, Math.max(voiceBuffer.sampleRate, bgmTrack.audioBuffer.sampleRate));
  const intro = Math.max(0, Math.min(5, settings.introDelaySeconds));
  const outroTail = settings.fadeEnabled ? 1.1 : 0.15;
  const totalDuration = intro + voiceBuffer.duration + outroTail;
  const frameCount = Math.max(1, Math.ceil(totalDuration * sampleRate));

  const offline = new window.OfflineAudioContext(2, frameCount, sampleRate);

  const voiceSrc = offline.createBufferSource();
  const voiceGain = offline.createGain();
  voiceSrc.buffer = voiceBuffer;
  voiceGain.gain.setValueAtTime(Math.max(0, Math.min(1.5, settings.voiceVolume)), 0);
  voiceSrc.connect(voiceGain);
  voiceGain.connect(offline.destination);
  voiceSrc.start(intro);

  const bgmSel = normalizeBgmSelection(bgmTrack.trimStartSeconds, bgmTrack.trimEndSeconds, bgmTrack.durationSeconds);
  if (bgmSel.span > 0 && settings.bgmVolume > 0) {
    const bgmSrc = offline.createBufferSource();
    const bgmGain = offline.createGain();
    bgmSrc.buffer = bgmTrack.audioBuffer;
    bgmSrc.loop = settings.loopSelection;
    bgmSrc.loopStart = bgmSel.start;
    bgmSrc.loopEnd = bgmSel.end;

    const vol = Math.max(0, Math.min(1, settings.bgmVolume));
    const fadeIn = settings.fadeEnabled ? Math.min(0.65, totalDuration * 0.25) : 0;
    const fadeOut = settings.fadeEnabled ? Math.min(1.0, Math.max(0.3, outroTail)) : 0;
    if (fadeIn > 0.02) {
      bgmGain.gain.setValueAtTime(0.0001, 0);
      bgmGain.gain.linearRampToValueAtTime(vol, fadeIn);
    } else {
      bgmGain.gain.setValueAtTime(vol, 0);
    }
    if (fadeOut > 0.02 && totalDuration > fadeIn + fadeOut) {
      bgmGain.gain.setValueAtTime(vol, totalDuration - fadeOut);
      bgmGain.gain.linearRampToValueAtTime(0.0001, totalDuration);
    }

    bgmSrc.connect(bgmGain);
    bgmGain.connect(offline.destination);
    if (settings.loopSelection) {
      bgmSrc.start(0, bgmSel.start);
      bgmSrc.stop(totalDuration);
    } else {
      bgmSrc.start(0, bgmSel.start, Math.min(bgmSel.span, totalDuration));
    }
  }

  const rendered = await offline.startRendering();
  return encodeAudioBufferToWavBlob(rendered);
}

/**
 * Render ONLY the selected BGM trim range [trimStartSeconds, trimEndSeconds]
 * to a clean PCM16 WAV blob (with optional gentle fade-in/fade-out).
 */
export async function renderTrimmedBgmWavBlob(
  bgmTrack: BgmTrack,
  options?: { fadeEnabled?: boolean }
): Promise<{ blob: Blob; startSeconds: number; endSeconds: number; durationSeconds: number }> {
  if (!window.OfflineAudioContext) {
    throw new Error("当前运行环境不支持离线音频裁切。");
  }
  const { start, end, span } = normalizeBgmSelection(
    bgmTrack.trimStartSeconds,
    bgmTrack.trimEndSeconds,
    bgmTrack.durationSeconds
  );
  if (span <= 0) {
    throw new Error("请先在波形上选择有效的 BGM 区间。");
  }
  const channels = Math.min(2, Math.max(1, bgmTrack.audioBuffer.numberOfChannels));
  const sampleRate = Math.min(48000, bgmTrack.audioBuffer.sampleRate);
  const frameCount = Math.max(1, Math.ceil(span * sampleRate));
  const offline = new window.OfflineAudioContext(channels, frameCount, sampleRate);

  const src = offline.createBufferSource();
  const gain = offline.createGain();
  src.buffer = bgmTrack.audioBuffer;

  const fadeEnabled = options?.fadeEnabled ?? false;
  if (fadeEnabled && span >= 0.6) {
    const fadeDur = Math.min(0.35, span * 0.15);
    gain.gain.setValueAtTime(0.0001, 0);
    gain.gain.linearRampToValueAtTime(1, fadeDur);
    gain.gain.setValueAtTime(1, Math.max(fadeDur, span - fadeDur));
    gain.gain.linearRampToValueAtTime(0.0001, span);
  } else {
    gain.gain.setValueAtTime(1, 0);
  }

  src.connect(gain);
  gain.connect(offline.destination);
  src.start(0, start, span);

  const rendered = await offline.startRendering();
  return {
    blob: encodeAudioBufferToWavBlob(rendered),
    startSeconds: start,
    endSeconds: end,
    durationSeconds: span
  };
}
