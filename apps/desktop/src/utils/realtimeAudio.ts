/**
 * Realtime desktop audio capture & AEC3-enabled streaming playback utilities.
 *
 * Why local WebRTC loopback?
 * On Windows Electron/Chromium, audio played directly to `AudioContext.destination`
 * bypasses Chromium's WebRTC Acoustic Echo Cancellation (AEC3), causing speaker
 * output to feed back into the microphone and trigger false barge-in interrupts.
 * Routing the Web Audio destination through an in-memory local RTCPeerConnection
 * pair (`iceServers: []`, zero external network traffic) into an `<audio>` element
 * engages Chromium's native AEC3 pipeline with zero extra native dependencies.
 */

const TARGET_CAPTURE_SAMPLE_RATE = 16_000;
const INITIAL_STARTUP_BUFFER_SECONDS = 0.26;
const UNDERRUN_STARTUP_BUFFER_SECONDS = 0.46;
const PLAYBACK_LEAD_SECONDS = 0.045;
const ONSET_FADE_SECONDS = 0.004;

type PendingPlaybackChunk = {
  payload: ArrayBuffer;
  sampleRate: number;
  durationSeconds: number;
};

/**
 * Anti-aliased box-filter / linear resampler from arbitrary capture sample rate to 16 kHz PCM16LE.
 */
export function downsamplePcm16AntiAliased(input: Float32Array, sourceSampleRate: number): ArrayBuffer {
  if (!input.length || sourceSampleRate <= 0) {
    return new ArrayBuffer(0);
  }
  const ratio = sourceSampleRate / TARGET_CAPTURE_SAMPLE_RATE;
  if (Math.abs(ratio - 1) < 1e-4) {
    const direct = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, input[i] ?? 0));
      direct[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    return direct.buffer;
  }

  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Int16Array(outputLength);
  if (ratio > 1) {
    // Box-filter averaging over each decimation span suppresses high-frequency aliasing.
    for (let i = 0; i < outputLength; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j += 1) {
        sum += input[j] ?? 0;
      }
      const sample = Math.max(-1, Math.min(1, sum / (end - start)));
      output[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    return output.buffer;
  }

  // Linear interpolation for rare <16 kHz sources.
  for (let i = 0; i < outputLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.min(input.length - 1, Math.floor(pos));
    const next = Math.min(input.length - 1, idx + 1);
    const frac = pos - idx;
    const interpolated = (input[idx] ?? 0) * (1 - frac) + (input[next] ?? 0) * frac;
    const sample = Math.max(-1, Math.min(1, interpolated));
    output[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return output.buffer;
}

export class RealtimeAecAudioPlayer {
  private context: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private analyserTimeData: Uint8Array<ArrayBuffer> | null = null;
  private analyserFreqData: Uint8Array<ArrayBuffer> | null = null;
  private mediaDest: MediaStreamAudioDestinationNode | null = null;
  private pcOut: RTCPeerConnection | null = null;
  private pcIn: RTCPeerConnection | null = null;
  private loopbackAudio: HTMLAudioElement | null = null;
  private loopbackPromise: Promise<boolean> | null = null;
  private aecLoopbackActive = false;
  private sinkId = "";

  private sources = new Set<AudioBufferSourceNode>();
  private pendingChunks: PendingPlaybackChunk[] = [];
  private pendingDurationSeconds = 0;
  private playbackStarted = false;
  private nextPlaybackAt = 0;
  private turnStartContextTime: number | null = null;
  private currentAudioId: string | null = null;
  private startupBufferSeconds = INITIAL_STARTUP_BUFFER_SECONDS;
  private turnHadUnderrun = false;
  private ducked = false;

  get isAecLoopbackActive(): boolean {
    return this.aecLoopbackActive;
  }

  get isDucked(): boolean {
    return this.ducked;
  }

  get currentStartupBufferMs(): number {
    return Math.round(this.startupBufferSeconds * 1000);
  }

  async activate(): Promise<AudioContext> {
    let ctx = this.context;
    if (!ctx || ctx.state === "closed") {
      ctx = new AudioContext();
      this.context = ctx;
      this.gainNode = ctx.createGain();
      this.gainNode.gain.value = 1.0;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      this.gainNode.connect(analyser);
      this.analyserNode = analyser;
      this.analyserTimeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      this.analyserFreqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.aecLoopbackActive = false;
      this.loopbackPromise = this.setupWebRtcLoopback(ctx, this.gainNode);
    }
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (this.loopbackPromise) {
      await this.loopbackPromise;
    }
    if (this.loopbackAudio && this.loopbackAudio.paused) {
      await this.loopbackAudio.play().catch(() => undefined);
    }
    return ctx;
  }

  private async setupWebRtcLoopback(ctx: AudioContext, gain: GainNode): Promise<boolean> {
    if (typeof RTCPeerConnection === "undefined" || typeof document === "undefined") {
      gain.connect(ctx.destination);
      return false;
    }
    let pcOut: RTCPeerConnection | null = null;
    let pcIn: RTCPeerConnection | null = null;
    let audioEl: HTMLAudioElement | null = null;
    try {
      const dest = ctx.createMediaStreamDestination();
      gain.connect(dest);
      this.mediaDest = dest;

      pcOut = new RTCPeerConnection({ iceServers: [] });
      pcIn = new RTCPeerConnection({ iceServers: [] });
      this.pcOut = pcOut;
      this.pcIn = pcIn;

      pcOut.onicecandidate = (event) => {
        if (event.candidate) {
          void pcIn?.addIceCandidate(event.candidate).catch(() => undefined);
        }
      };
      pcIn.onicecandidate = (event) => {
        if (event.candidate) {
          void pcOut?.addIceCandidate(event.candidate).catch(() => undefined);
        }
      };

      const remoteTrackReady = new Promise<MediaStream>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error("WebRTC loopback timeout")), 2000);
        pcIn!.ontrack = (event) => {
          window.clearTimeout(timer);
          resolve(event.streams[0] ?? new MediaStream([event.track]));
        };
      });

      for (const track of dest.stream.getAudioTracks()) {
        pcOut.addTrack(track, dest.stream);
      }
      const offer = await pcOut.createOffer();
      await pcOut.setLocalDescription(offer);
      await pcIn.setRemoteDescription(offer);
      const answer = await pcIn.createAnswer();
      await pcIn.setLocalDescription(answer);
      await pcOut.setRemoteDescription(answer);

      const remoteStream = await remoteTrackReady;
      audioEl = document.createElement("audio");
      audioEl.autoplay = true;
      audioEl.setAttribute("data-opentts-aec-loopback", "1");
      audioEl.style.display = "none";
      document.body?.appendChild(audioEl);
      audioEl.srcObject = remoteStream;
      this.loopbackAudio = audioEl;
      if (this.sinkId) {
        const sinkCapable = audioEl as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
        await sinkCapable.setSinkId?.(this.sinkId).catch(() => undefined);
      }
      await audioEl.play().catch(() => undefined);
      this.aecLoopbackActive = true;
      return true;
    } catch {
      // Cleanly fall back to direct Web Audio destination if loopback is blocked.
      pcOut?.close();
      pcIn?.close();
      if (audioEl) {
        audioEl.pause();
        audioEl.srcObject = null;
        audioEl.remove();
      }
      this.pcOut = null;
      this.pcIn = null;
      this.mediaDest = null;
      this.loopbackAudio = null;
      this.aecLoopbackActive = false;
      try {
        gain.disconnect();
      } catch {
        // Ignore if not connected.
      }
      if (this.analyserNode) {
        gain.connect(this.analyserNode);
      }
      gain.connect(ctx.destination);
      return false;
    }
  }

  private restoreGainImmediate(): void {
    this.ducked = false;
    const ctx = this.context;
    const gain = this.gainNode;
    if (!ctx || !gain) return;
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(1.0, now);
  }

  /** Smoothly lower speaker gain (~-17 dB at 0.14) while testing whether speech is human barge-in. */
  duck(targetGain = 0.14, tauSeconds = 0.035): void {
    const ctx = this.context;
    const gain = this.gainNode;
    if (!ctx || !gain) return;
    const clamped = Math.max(0.05, Math.min(0.6, targetGain));
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.setTargetAtTime(clamped, now, Math.max(0.01, tauSeconds));
    this.ducked = true;
  }

  /** Smoothly restore full speaker gain after a brief false alarm vanishes. */
  unduck(tauSeconds = 0.07): void {
    const ctx = this.context;
    const gain = this.gainNode;
    this.ducked = false;
    if (!ctx || !gain) return;
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.setTargetAtTime(1.0, now, Math.max(0.015, tauSeconds));
  }

  beginTurn(): void {
    if (this.turnStartContextTime !== null && !this.turnHadUnderrun && this.startupBufferSeconds > INITIAL_STARTUP_BUFFER_SECONDS) {
      // Gently relax startup cushion back toward baseline after clean uninterrupted turns.
      this.startupBufferSeconds = Math.max(INITIAL_STARTUP_BUFFER_SECONDS, this.startupBufferSeconds - 0.03);
    }
    this.restoreGainImmediate();
    this.turnStartContextTime = null;
    this.currentAudioId = null;
    this.pendingChunks = [];
    this.pendingDurationSeconds = 0;
    this.playbackStarted = false;
    this.turnHadUnderrun = false;
  }

  beginSegment(audioId: string): void {
    if (this.currentAudioId === audioId) return;
    this.currentAudioId = audioId;
    // Keep continuous timeline across consecutive sentences of the same turn:
    // only wait for startup buffering on the very first segment when nothing is playing.
    const ctx = this.context;
    const timelineActive = Boolean(ctx && this.nextPlaybackAt > ctx.currentTime + 0.02);
    if (!timelineActive) {
      this.pendingChunks = [];
      this.pendingDurationSeconds = 0;
      this.playbackStarted = false;
    }
  }

  async pushPcm16(payload: ArrayBuffer, sampleRate: number): Promise<void> {
    const durationSeconds = payload.byteLength / (2 * sampleRate);
    if (!durationSeconds) return;

    const ctx = this.context;
    if (this.playbackStarted && ctx && this.nextPlaybackAt > 0 && this.nextPlaybackAt < ctx.currentTime - 0.015) {
      // True mid-turn underrun: pause and accumulate a clean jitter cushion instead of
      // playing individual 80ms chunks with audible machine-gun gaps between them.
      this.turnHadUnderrun = true;
      this.startupBufferSeconds = Math.min(UNDERRUN_STARTUP_BUFFER_SECONDS, this.startupBufferSeconds + 0.08);
      this.playbackStarted = false;
      this.pendingChunks = [];
      this.pendingDurationSeconds = 0;
    }

    if (this.playbackStarted) {
      await this.scheduleChunk(payload, sampleRate);
      return;
    }
    this.pendingChunks.push({ payload, sampleRate, durationSeconds });
    this.pendingDurationSeconds += durationSeconds;
    if (this.pendingDurationSeconds >= this.startupBufferSeconds) {
      await this.flushPending();
    }
  }

  async flushPending(): Promise<void> {
    if (this.playbackStarted || !this.pendingChunks.length) return;
    this.playbackStarted = true;
    const chunks = this.pendingChunks;
    this.pendingChunks = [];
    this.pendingDurationSeconds = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      await this.scheduleChunk(chunk.payload, chunk.sampleRate, i === 0);
    }
  }

  private async scheduleChunk(payload: ArrayBuffer, sampleRate: number, fadeOnset = false): Promise<void> {
    const ctx = await this.activate();
    const target = this.gainNode ?? ctx.destination;
    const samples = new Int16Array(payload);
    if (!samples.length) return;

    const now = ctx.currentTime;
    const isFreshStart = this.nextPlaybackAt <= now + 0.004;
    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) {
      const v = samples[i] ?? 0;
      channel[i] = v / (v < 0 ? 0x8000 : 0x7fff);
    }
    if (fadeOnset || isFreshStart) {
      const rampSamples = Math.min(samples.length, Math.max(1, Math.round(sampleRate * ONSET_FADE_SECONDS)));
      for (let i = 0; i < rampSamples; i += 1) {
        channel[i] *= i / rampSamples;
      }
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(target);

    if (this.turnStartContextTime !== null && this.nextPlaybackAt > 0 && this.nextPlaybackAt < now - 0.04) {
      this.turnHadUnderrun = true;
      this.startupBufferSeconds = Math.min(UNDERRUN_STARTUP_BUFFER_SECONDS, this.startupBufferSeconds + 0.06);
    }
    const startAt = this.nextPlaybackAt > now ? this.nextPlaybackAt : now + PLAYBACK_LEAD_SECONDS;
    if (this.turnStartContextTime === null) {
      this.turnStartContextTime = startAt;
    }
    this.nextPlaybackAt = startAt + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
    };
    source.start(startAt);
  }

  /** Switch audio playback output device (speaker / headphones) via Chromium setSinkId. */
  async setSinkId(deviceId: string): Promise<boolean> {
    this.sinkId = deviceId || "";
    let applied = false;
    const targetId = this.sinkId || "default";
    if (this.loopbackAudio) {
      const sinkCapable = this.loopbackAudio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (typeof sinkCapable.setSinkId === "function") {
        await sinkCapable.setSinkId(targetId).catch(() => undefined);
        applied = true;
      }
    }
    if (this.context) {
      const ctxSink = this.context as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (typeof ctxSink.setSinkId === "function") {
        await ctxSink.setSinkId(targetId).catch(() => undefined);
        applied = true;
      }
    }
    return applied;
  }

  /** Whether any assistant audio buffer is actively playing right now. */
  isActivelyPlaying(): boolean {
    const ctx = this.context;
    return Boolean(ctx && this.sources.size > 0 && this.nextPlaybackAt > ctx.currentTime + 0.01);
  }

  /** Normalized live output amplitude (0..1) for driving the fluid voice orb. */
  getOutputLevel(): number {
    const analyser = this.analyserNode;
    const data = this.analyserTimeData;
    if (!analyser || !data || !this.isActivelyPlaying()) return 0;
    analyser.getByteTimeDomainData(data);
    let sumSq = 0;
    for (let i = 0; i < data.length; i += 1) {
      const centered = ((data[i] ?? 128) - 128) / 128;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / data.length);
    return Math.max(0, Math.min(1, rms * 3.4));
  }

  /** Four frequency-band energies (0..1) so multi-layer fluid ribbons react to vocal pitch & formants. */
  getOutputBands(): [number, number, number, number] {
    const analyser = this.analyserNode;
    const data = this.analyserFreqData;
    if (!analyser || !data || !this.isActivelyPlaying()) return [0, 0, 0, 0];
    analyser.getByteFrequencyData(data);
    const len = data.length;
    const avg = (start: number, end: number) => {
      let sum = 0;
      const hi = Math.min(len, Math.max(start + 1, end));
      for (let i = start; i < hi; i += 1) sum += data[i] ?? 0;
      return Math.min(1, (sum / (hi - start)) / 185);
    };
    return [avg(1, 6), avg(6, 18), avg(18, 42), avg(42, 84)];
  }

  /** Milliseconds of assistant audio actually heard by the user in the active turn. */
  getPlayedMs(): number {
    const ctx = this.context;
    if (!ctx || this.turnStartContextTime === null) return 0;
    const playedSeconds = Math.max(0, ctx.currentTime - this.turnStartContextTime);
    return Math.round(playedSeconds * 1000);
  }

  stop(): number {
    const playedMs = this.getPlayedMs();
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // Ignore already-ended nodes.
      }
    }
    this.sources.clear();
    this.pendingChunks = [];
    this.pendingDurationSeconds = 0;
    this.playbackStarted = false;
    this.currentAudioId = null;
    this.turnStartContextTime = null;
    this.nextPlaybackAt = this.context ? this.context.currentTime : 0;
    this.restoreGainImmediate();
    return playedMs;
  }

  async dispose(): Promise<void> {
    this.stop();
    this.pcOut?.close();
    this.pcIn?.close();
    this.pcOut = null;
    this.pcIn = null;
    this.mediaDest = null;
    if (this.loopbackAudio) {
      this.loopbackAudio.pause();
      this.loopbackAudio.srcObject = null;
      this.loopbackAudio.remove();
      this.loopbackAudio = null;
    }
    this.aecLoopbackActive = false;
    const ctx = this.context;
    this.context = null;
    this.gainNode = null;
    this.analyserNode = null;
    this.analyserTimeData = null;
    this.analyserFreqData = null;
    this.loopbackPromise = null;
    if (ctx && ctx.state !== "closed") {
      await ctx.close().catch(() => undefined);
    }
  }
}
