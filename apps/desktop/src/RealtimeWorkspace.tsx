import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot,
  Check,
  CircleAlert,
  Cloud,
  Copy,
  Cpu,
  Download,
  Gauge,
  History,
  KeyRound,
  Loader2,
  MessageSquare,
  Mic,
  Pause,
  Radio,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  Volume2,
  Wifi,
  WifiOff,
  X,
  Zap
} from "lucide-react";

import {
  deleteRealtimeSession,
  downloadRealtimeSmartTurn,
  fetchRealtimeCapabilities,
  fetchRealtimeSessions,
  fetchVoices,
  getApiBase,
  saveRealtimeSession,
  testRealtimeLlm,
  toRealtimeSessionExportUrl,
  warmupRealtimeVoice,
  type RealtimeCapabilities,
  type RealtimeEngineId,
  type RealtimePrewarmStatus
} from "./api";
import { SiriVoiceOrb, type OrbAudioSample, type SiriOrbMode } from "./components/SiriVoiceOrb";
import type { GlobalLlmSettings, RealtimeSessionRecord, VoiceInfo } from "./types";
import { downsamplePcm16AntiAliased, RealtimeAecAudioPlayer } from "./utils/realtimeAudio";
import "./realtime-workspace.css";

type ConnectionState = "offline" | "connecting" | "ready" | "error";
type ChatRole = "user" | "assistant" | "system";
type RealtimeRuntimeState = "idle" | "reserving" | "ready" | "error";
type MicMode = "vad" | "ptt";
type EchoGuardMode = "smart_duck" | "half_duplex";
type ActiveDrawer = "none" | "settings" | "transcript";

type RealtimeWorkspaceProps = {
  runtimeState?: RealtimeRuntimeState;
  runtimeMessage?: string;
  prewarmStatus?: RealtimePrewarmStatus | null;
  preferredEngine?: RealtimeEngineId;
  resolvedEngine?: "breeze_tts2" | "voxcpm2";
  onSelectEngine?: (engine: RealtimeEngineId) => void;
  onStartPrewarm?: () => void;
  onReleaseRuntime?: () => void;
  onSwitchToCloud?: () => void;
};

type RealtimeSessionSettings = {
  llmBaseUrl: string;
  llmModel: string;
  llmApiKey: string;
  systemPrompt?: string;
  voiceId: string;
  ttsEnabled: boolean;
  ttsBackend: string;
};

type TurnMetrics = {
  engine?: string;
  asrBackend?: string;
  vadTailMs?: number | null;
  turnDetectMs?: number | null;
  turnProbability?: number | null;
  asrMs?: number | null;
  llmTtftMs?: number | null;
  ttsTtfaMs?: number | null;
  totalFirstAudioMs?: number | null;
  ttsRtf?: number | null;
};

declare global {
  interface Window {
    desktopLlmSettings?: {
      load: () => Promise<GlobalLlmSettings>;
      save: (settings: GlobalLlmSettings) => Promise<unknown>;
    };
    desktopRealtimeSettings?: {
      load: () => Promise<RealtimeSessionSettings>;
      save: (settings: RealtimeSessionSettings) => Promise<unknown>;
    };
  }
}

type ChatMessage = {
  id: string;
  role: ChatRole;
  text: string;
  pending?: boolean;
};

const DEFAULT_LLM_BASE_URL = "";
const DEFAULT_SYSTEM_PROMPT =
  "你是 OpenTTS Studio 的实时中文语音助手。用自然、友好、简洁的口语直接回答。避免 Markdown、标题、列表符号、代码块、表情和括号说明。每次优先一到三句，需要补充时用短句说明；不要复述用户的问题。";

const PERSONA_PRESETS: Array<{ id: string; label: string; prompt: string }> = [
  {
    id: "natural",
    label: "自然闲聊",
    prompt: DEFAULT_SYSTEM_PROMPT
  },
  {
    id: "expressive",
    label: "活人感语气",
    prompt:
      "你是一位性格亲切、有幽默感的实时语音搭档。用日常口语一到三句直接回应，避免 Markdown 和列表。在合适情绪处可自然穿插极少量 [笑] 或 [叹气]，不要每句都加，不要复述用户问题。"
  },
  {
    id: "english",
    label: "英语陪练",
    prompt:
      "You are a friendly real-time spoken English partner. Reply naturally in 1 to 3 concise conversational sentences without markdown or bullet lists, gently modeling natural phrasing."
  },
  {
    id: "concise",
    label: "极简问答",
    prompt:
      "你是高效实时语音助手。直接给出核心答案，控制在 1 到 2 句短口语内，绝对不要 Markdown、编号和多余寒暄。"
  }
];

const DEFAULT_LLM_SETTINGS: GlobalLlmSettings = {
  enabled: true,
  baseUrl: DEFAULT_LLM_BASE_URL,
  model: "",
  apiKey: "",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  temperature: 0.7,
  maxTokens: 512
};

const FALLBACK_PREWARM_STEPS: RealtimePrewarmStatus["steps"] = [
  { id: "reserve", label: "显存整理", status: "running" },
  { id: "tts", label: "GPU 发声", status: "pending" },
  { id: "asr", label: "CPU 识别", status: "pending" },
  { id: "voice", label: "音色缓存", status: "pending" }
];

function toRealtimeUrl(apiBase: string): string {
  const url = new URL(apiBase);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/v1/realtime";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function createCaptureWorkletUrl(): string {
  const source = `
    class OpenTtsCaptureProcessor extends AudioWorkletProcessor {
      process(inputs) {
        const channel = inputs[0] && inputs[0][0];
        if (channel && channel.length) this.port.postMessage(channel.slice(0));
        return true;
      }
    }
    registerProcessor("open-tts-capture", OpenTtsCaptureProcessor);
  `;
  return URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
}

function formatMs(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "--";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

export function RealtimeWorkspace({
  runtimeState = "ready",
  runtimeMessage = "",
  prewarmStatus = null,
  preferredEngine = "auto",
  resolvedEngine = "breeze_tts2",
  onSelectEngine,
  onStartPrewarm,
  onReleaseRuntime,
  onSwitchToCloud
}: RealtimeWorkspaceProps) {
  const [connectionState, setConnectionState] = useState<ConnectionState>("offline");
  const [statusText, setStatusText] = useState("");
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>("none");
  const [llmBaseUrl, setLlmBaseUrl] = useState(DEFAULT_LLM_BASE_URL);
  const [llmModel, setLlmModel] = useState("");
  const [llmApiKey, setLlmApiKey] = useState("");
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(true);
  const [ttsBackend, setTtsBackend] = useState("auto");
  const [voxcpmSteps, setVoxcpmSteps] = useState<number>(() => {
    const raw = Number(window.localStorage.getItem("opentts-realtime-vox-steps"));
    return Number.isFinite(raw) && raw >= 4 && raw <= 10 ? raw : 6;
  });
  const [micMode, setMicMode] = useState<MicMode>(() => (
    window.localStorage.getItem("opentts-realtime-mic-mode") === "ptt" ? "ptt" : "vad"
  ));
  const [echoGuardMode, setEchoGuardMode] = useState<EchoGuardMode>(() => (
    window.localStorage.getItem("opentts-realtime-bargein-mode") === "half_duplex" ? "half_duplex" : "smart_duck"
  ));
  const [prosodyContinuation, setProsodyContinuation] = useState<boolean>(() => (
    window.localStorage.getItem("opentts-realtime-prosody-continuation") !== "false"
  ));
  const [vadThreshold, setVadThreshold] = useState<number>(() => {
    const raw = Number(window.localStorage.getItem("opentts-realtime-vad-threshold"));
    return Number.isFinite(raw) && raw >= 0.25 && raw <= 0.85 ? raw : 0.5;
  });
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedOutputId, setSelectedOutputId] = useState<string>(() => (
    window.localStorage.getItem("opentts-realtime-output-device") || ""
  ));
  const [savedSessions, setSavedSessions] = useState<RealtimeSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [sessionSaving, setSessionSaving] = useState(false);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [selectedMicId, setSelectedMicId] = useState<string>(() => (
    window.localStorage.getItem("opentts-realtime-mic-device") || ""
  ));
  const [micLevel, setMicLevel] = useState<number>(0);
  const [pttHolding, setPttHolding] = useState(false);
  const [voiceWarmupState, setVoiceWarmupState] = useState<"idle" | "warming" | "ready" | "error">("idle");
  const [voiceWarmupNote, setVoiceWarmupNote] = useState("");
  const [smartTurnDownloading, setSmartTurnDownloading] = useState(false);
  const [llmTestState, setLlmTestState] = useState<{ status: "idle" | "testing" | "ok" | "error"; note: string }>({
    status: "idle",
    note: ""
  });
  const [allVoices, setAllVoices] = useState<VoiceInfo[]>([]);
  const [voiceId, setVoiceId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [partialTranscript, setPartialTranscript] = useState("");
  const [draft, setDraft] = useState("");
  const [microphoneActive, setMicrophoneActive] = useState(false);
  const [vadSpeaking, setVadSpeaking] = useState(false);
  const [sending, setSending] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [assistantDucked, setAssistantDucked] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [aecActive, setAecActive] = useState(false);
  const [capabilities, setCapabilities] = useState<RealtimeCapabilities | null>(null);
  const [serverTurnDetector, setServerTurnDetector] = useState<string>("silero-silence");
  const [serverAsrBackend, setServerAsrBackend] = useState<string>("sensevoice_cpu");
  const [activeServerEngine, setActiveServerEngine] = useState<string>(resolvedEngine);
  const [lastMetrics, setLastMetrics] = useState<TurnMetrics | null>(null);
  const [localPrewarmElapsed, setLocalPrewarmElapsed] = useState(0);
  const [settingsReady, setSettingsReady] = useState(() => typeof window === "undefined" || !window.desktopRealtimeSettings);

  const socketRef = useRef<WebSocket | null>(null);
  const connectionPromiseRef = useRef<Promise<boolean> | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const microphoneStreamRef = useRef<MediaStream | null>(null);
  const captureContextRef = useRef<AudioContext | null>(null);
  const captureNodeRef = useRef<AudioWorkletNode | null>(null);
  const captureWorkletUrlRef = useRef<string | null>(null);
  const capturePcmRef = useRef(new Int16Array(0));
  const micLevelTickRef = useRef(0);
  const micLevelSmoothRef = useRef(0);
  const micBandsRef = useRef<[number, number, number, number]>([0, 0, 0, 0]);
  const selectedMicIdRef = useRef(selectedMicId);
  const pttHoldingRef = useRef(false);
  const micModeRef = useRef<MicMode>(micMode);
  const echoGuardModeRef = useRef<EchoGuardMode>(echoGuardMode);
  const echoGuardUntilRef = useRef<number>(0);
  const echoGatedRef = useRef<boolean>(false);
  const microphoneActiveRef = useRef(false);
  const micOpeningRef = useRef(false);
  const sendingRef = useRef(false);
  const assistantSpeakingRef = useRef(false);
  const lastSentPlayingRef = useRef(false);
  const playerRef = useRef<RealtimeAecAudioPlayer | null>(null);
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const settingsSaveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const llmAdvancedSettingsRef = useRef({
    temperature: DEFAULT_LLM_SETTINGS.temperature,
    maxTokens: DEFAULT_LLM_SETTINGS.maxTokens,
    enabled: true
  });

  if (playerRef.current === null) {
    playerRef.current = new RealtimeAecAudioPlayer();
  }

  useEffect(() => {
    microphoneActiveRef.current = microphoneActive;
  }, [microphoneActive]);

  useEffect(() => {
    sendingRef.current = sending;
  }, [sending]);

  useEffect(() => {
    assistantSpeakingRef.current = assistantSpeaking;
  }, [assistantSpeaking]);

  useEffect(() => {
    micModeRef.current = micMode;
    window.localStorage.setItem("opentts-realtime-mic-mode", micMode);
  }, [micMode]);

  useEffect(() => {
    echoGuardModeRef.current = echoGuardMode;
    window.localStorage.setItem("opentts-realtime-bargein-mode", echoGuardMode);
  }, [echoGuardMode]);

  useEffect(() => {
    window.localStorage.setItem("opentts-realtime-prosody-continuation", prosodyContinuation ? "true" : "false");
  }, [prosodyContinuation]);

  useEffect(() => {
    window.localStorage.setItem("opentts-realtime-vox-steps", String(voxcpmSteps));
  }, [voxcpmSteps]);

  useEffect(() => {
    window.localStorage.setItem("opentts-realtime-vad-threshold", vadThreshold.toFixed(2));
  }, [vadThreshold]);

  useEffect(() => {
    selectedMicIdRef.current = selectedMicId;
    window.localStorage.setItem("opentts-realtime-mic-device", selectedMicId);
  }, [selectedMicId]);

  useEffect(() => {
    if (runtimeState !== "reserving") {
      setLocalPrewarmElapsed(0);
      return;
    }
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      setLocalPrewarmElapsed((performance.now() - startedAt) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [runtimeState]);

  const sendPlaybackState = useCallback((playing: boolean) => {
    if (lastSentPlayingRef.current === playing) return;
    lastSentPlayingRef.current = playing;
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "playback.state", playing }));
    }
  }, []);

  useEffect(() => {
    if (!assistantSpeaking) return;
    let quietCount = 0;
    const timer = window.setInterval(() => {
      const playing = playerRef.current?.isActivelyPlaying() ?? false;
      if (playing || sendingRef.current) {
        quietCount = 0;
        return;
      }
      quietCount += 1;
      if (quietCount >= 3) {
        assistantSpeakingRef.current = false;
        setAssistantSpeaking(false);
        setAssistantDucked(false);
        sendPlaybackState(false);
      }
    }, 110);
    return () => window.clearInterval(timer);
  }, [assistantSpeaking, sendPlaybackState]);

  useEffect(() => {
    if (activeDrawer === "none") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        event.stopPropagation();
        setActiveDrawer("none");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeDrawer]);

  const refreshMicDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const inputs = list.filter((device) => device.kind === "audioinput");
      const outputs = list.filter((device) => device.kind === "audiooutput");
      setMicDevices(inputs);
      setOutputDevices(outputs);
      setSelectedMicId((current) => {
        if (!current) return "";
        return inputs.some((device) => device.deviceId === current) ? current : "";
      });
      setSelectedOutputId((current) => {
        if (!current) return "";
        return outputs.some((device) => device.deviceId === current) ? current : "";
      });
    } catch {
      // Permission not yet granted or environment does not expose device list.
    }
  }, []);

  useEffect(() => {
    window.localStorage.setItem("opentts-realtime-output-device", selectedOutputId);
    if (playerRef.current && selectedOutputId) {
      void playerRef.current.setSinkId(selectedOutputId);
    }
  }, [selectedOutputId]);

  const loadSavedLocalSessions = useCallback(async () => {
    try {
      setSavedSessions(await fetchRealtimeSessions("local"));
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    void loadSavedLocalSessions();
  }, [loadSavedLocalSessions]);

  const handleCopyLocalMessage = useCallback(async (message: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopiedMessageId(message.id);
      window.setTimeout(() => setCopiedMessageId((cur) => (cur === message.id ? null : cur)), 1400);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshMicDevices();
    const media = navigator.mediaDevices;
    if (!media?.addEventListener) return;
    const onChange = () => void refreshMicDevices();
    media.addEventListener("devicechange", onChange);
    return () => media.removeEventListener("devicechange", onChange);
  }, [refreshMicDevices]);

  useEffect(() => {
    setActiveServerEngine(resolvedEngine);
  }, [resolvedEngine]);

  useEffect(() => {
    void fetchRealtimeCapabilities()
      .then((info) => {
        setCapabilities(info);
        setServerTurnDetector(info.smart_turn.available ? "smart-turn-v3" : "silero-silence");
        setServerAsrBackend(info.asr.recommended);
      })
      .catch(() => undefined);
  }, []);

  const effectiveEngine = useMemo<"breeze_tts2" | "voxcpm2">(() => {
    if (preferredEngine === "breeze_tts2" || preferredEngine === "voxcpm2") return preferredEngine;
    return resolvedEngine;
  }, [preferredEngine, resolvedEngine]);

  const handleSaveLocalSession = useCallback(async () => {
    const valid = messages.filter((m) => (m.role === "user" || m.role === "assistant") && !m.pending && m.text.trim());
    if (!valid.length) return;
    setSessionSaving(true);
    try {
      const activeVoiceName = allVoices.find((v) => v.id === voiceId)?.name || "";
      const saved = await saveRealtimeSession({
        id: activeSessionId,
        mode: "local",
        engine: effectiveEngine,
        voice_name: activeVoiceName,
        messages: valid.map((m) => ({
          id: m.id,
          role: m.role === "user" ? "user" : "assistant",
          text: m.text,
          engine: effectiveEngine,
          voice_name: m.role === "assistant" ? activeVoiceName : undefined
        }))
      });
      setActiveSessionId(saved.id);
      setSavedSessions((cur) => [saved, ...cur.filter((item) => item.id !== saved.id)]);
      setStatusText(`已保存对话「${saved.title}」`);
    } catch {
      setStatusText("保存会话失败，请稍后重试。");
    } finally {
      setSessionSaving(false);
    }
  }, [activeSessionId, allVoices, effectiveEngine, messages, voiceId]);

  const handleExportLocalSession = useCallback(async (format: "md" | "txt") => {
    const valid = messages.filter((m) => (m.role === "user" || m.role === "assistant") && !m.pending && m.text.trim());
    if (!valid.length) return;
    let sid = activeSessionId;
    if (!sid) {
      const activeVoiceName = allVoices.find((v) => v.id === voiceId)?.name || "";
      const saved = await saveRealtimeSession({
        mode: "local",
        engine: effectiveEngine,
        voice_name: activeVoiceName,
        messages: valid.map((m) => ({
          id: m.id,
          role: m.role === "user" ? "user" : "assistant",
          text: m.text
        }))
      });
      sid = saved.id;
      setActiveSessionId(saved.id);
      setSavedSessions((cur) => [saved, ...cur.filter((item) => item.id !== saved.id)]);
    }
    window.open(toRealtimeSessionExportUrl(sid, format), "_blank", "noopener,noreferrer");
  }, [activeSessionId, allVoices, effectiveEngine, messages, voiceId]);

  const compatibleVoices = useMemo(() => {
    const base = allVoices.filter((voice) => Boolean(voice.reference_audio) && !voice.model_binding);
    if (effectiveEngine === "breeze_tts2") {
      return base.filter((voice) => Boolean(voice.reference_text));
    }
    return base;
  }, [allVoices, effectiveEngine]);

  useEffect(() => {
    setVoiceId((current) => (compatibleVoices.some((voice) => voice.id === current) ? current : ""));
  }, [compatibleVoices]);

  useEffect(() => {
    const list = messageListRef.current;
    if (list && activeDrawer === "transcript") {
      list.scrollTop = list.scrollHeight;
    }
  }, [messages, partialTranscript, activeDrawer]);

  useEffect(() => {
    const legacyBridge = window.desktopRealtimeSettings;
    const llmBridge = window.desktopLlmSettings;
    if (!legacyBridge && !llmBridge) {
      setSettingsReady(true);
      return;
    }
    let cancelled = false;
    void Promise.all([
      llmBridge?.load().catch(() => null),
      legacyBridge?.load().catch(() => null)
    ])
      .then(([globalSettings, legacySettings]) => {
        if (cancelled) return;
        const legacy = legacySettings as RealtimeSessionSettings | null;
        const global = (globalSettings as GlobalLlmSettings | null) ?? {
          ...DEFAULT_LLM_SETTINGS,
          baseUrl: legacy?.llmBaseUrl || DEFAULT_LLM_BASE_URL,
          model: legacy?.llmModel || "",
          apiKey: legacy?.llmApiKey || "",
          systemPrompt: legacy?.systemPrompt || DEFAULT_SYSTEM_PROMPT
        };
        llmAdvancedSettingsRef.current = {
          temperature: global.temperature,
          maxTokens: global.maxTokens,
          enabled: global.enabled
        };
        setLlmBaseUrl(global.baseUrl || DEFAULT_LLM_BASE_URL);
        setLlmModel(global.model);
        setLlmApiKey(global.apiKey);
        setSystemPrompt((legacy?.systemPrompt || global.systemPrompt || DEFAULT_SYSTEM_PROMPT).trim() || DEFAULT_SYSTEM_PROMPT);
        setVoiceId(legacy?.voiceId || "");
        setTtsEnabled(legacy?.ttsEnabled ?? true);
        setTtsBackend(legacy?.ttsBackend || "auto");
        if (!globalSettings && llmBridge && (legacy?.llmModel || legacy?.llmApiKey)) {
          void llmBridge.save(global);
        }
      })
      .finally(() => {
        if (!cancelled) setSettingsReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const listener = () => {
      void window.desktopLlmSettings?.load().then((settings) => {
        llmAdvancedSettingsRef.current = {
          temperature: settings.temperature,
          maxTokens: settings.maxTokens,
          enabled: settings.enabled
        };
        setLlmBaseUrl(settings.baseUrl || DEFAULT_LLM_BASE_URL);
        setLlmModel(settings.model);
        setLlmApiKey(settings.apiKey);
      }).catch(() => undefined);
    };
    window.addEventListener("opentts:llm-settings-changed", listener);
    return () => window.removeEventListener("opentts:llm-settings-changed", listener);
  }, []);

  useEffect(() => {
    if (!settingsReady) return;
    const legacyBridge = window.desktopRealtimeSettings;
    const llmBridge = window.desktopLlmSettings;
    const snapshot: RealtimeSessionSettings = {
      llmBaseUrl: "",
      llmModel: "",
      llmApiKey: "",
      systemPrompt,
      voiceId,
      ttsEnabled,
      ttsBackend
    };
    const llmSnapshot: GlobalLlmSettings = {
      ...llmAdvancedSettingsRef.current,
      baseUrl: llmBaseUrl,
      model: llmModel,
      apiKey: llmApiKey,
      systemPrompt
    };
    const timer = window.setTimeout(() => {
      settingsSaveQueueRef.current = settingsSaveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          if (llmBridge) await llmBridge.save(llmSnapshot);
          if (legacyBridge) await legacyBridge.save(snapshot);
        });
      void settingsSaveQueueRef.current.catch(() => {
        setStatusText("实时会话设置未能保存到本机；请检查系统凭据服务。");
      });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [llmApiKey, llmBaseUrl, llmModel, settingsReady, systemPrompt, ttsBackend, ttsEnabled, voiceId]);

  const appendMessage = useCallback((message: ChatMessage) => {
    setMessages((current) => [...current, message]);
  }, []);

  const activatePlayback = useCallback(async () => {
    const player = playerRef.current;
    if (!player) return;
    await player.activate();
    setAecActive(player.isAecLoopbackActive);
  }, []);

  const stopPlayback = useCallback((): number => {
    assistantSpeakingRef.current = false;
    setAssistantSpeaking(false);
    setAssistantDucked(false);
    sendPlaybackState(false);
    return playerRef.current?.stop() ?? 0;
  }, [sendPlaybackState]);

  const sessionPayload = useCallback(() => ({
    type: "session.configure",
    llm_base_url: llmBaseUrl.trim(),
    llm_model: llmModel.trim(),
    llm_api_key: llmApiKey,
    system_prompt: systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT,
    temperature: llmAdvancedSettingsRef.current.temperature,
    max_tokens: llmAdvancedSettingsRef.current.maxTokens,
    voice_id: voiceId || null,
    tts_enabled: ttsEnabled,
    tts_engine: preferredEngine,
    tts_backend: ttsBackend,
    voxcpm_steps: voxcpmSteps,
    asr_language: "auto",
    smart_turn_enabled: micMode !== "ptt",
    silence_ms: micMode === "ptt" ? 2000 : 550,
    vad_threshold: vadThreshold,
    prosody_continuation: prosodyContinuation
  }), [llmApiKey, llmBaseUrl, llmModel, micMode, preferredEngine, prosodyContinuation, systemPrompt, ttsBackend, ttsEnabled, vadThreshold, voiceId, voxcpmSteps]);

  const configureOpenSession = useCallback(() => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN && llmBaseUrl.trim() && llmModel.trim()) {
      socket.send(JSON.stringify(sessionPayload()));
    }
  }, [llmBaseUrl, llmModel, sessionPayload]);

  const clearHeartbeat = useCallback(() => {
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
  }, []);

  const disconnect = useCallback(() => {
    clearHeartbeat();
    connectionPromiseRef.current = null;
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "session.stop" }));
    }
    if (socket && socket.readyState < WebSocket.CLOSING) {
      socket.close();
    }
    lastSentPlayingRef.current = false;
    setConnectionState("offline");
    setVadSpeaking(false);
    setPartialTranscript("");
    setSending(false);
    setAssistantSpeaking(false);
    setAssistantDucked(false);
  }, [clearHeartbeat]);

  const connect = useCallback(async (): Promise<boolean> => {
    const current = socketRef.current;
    if (current?.readyState === WebSocket.OPEN) {
      configureOpenSession();
      return true;
    }
    if (connectionPromiseRef.current) return connectionPromiseRef.current;
    if (!llmBaseUrl.trim() || !llmModel.trim()) {
      setConnectionState("error");
      setStatusText("请先在设置中填写 OpenAI 兼容 LLM 地址和模型名。");
      setActiveDrawer("settings");
      return false;
    }
    if (ttsEnabled && runtimeState !== "ready") {
      setConnectionState(runtimeState === "error" ? "error" : "offline");
      setStatusText(runtimeMessage || (runtimeState === "reserving"
        ? "正在并行预热实时语音模型与 CPU 零显存 ASR，请稍候。"
        : "实时语音尚未完成模型预热。"));
      return false;
    }
    setConnectionState("connecting");
    setStatusText("正在建立实时会话…");
    const promise = new Promise<boolean>((resolve) => {
      let settled = false;
      const settle = (value: boolean) => {
        if (settled) return;
        settled = true;
        connectionPromiseRef.current = null;
        resolve(value);
      };
      let socket: WebSocket;
      try {
        socket = new WebSocket(toRealtimeUrl(getApiBase()));
      } catch {
        setConnectionState("error");
        setStatusText("实时地址无效，无法建立连接。");
        settle(false);
        return;
      }
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;
      socket.onopen = () => {
        lastSentPlayingRef.current = false;
        socket.send(JSON.stringify(sessionPayload()));
        clearHeartbeat();
        heartbeatTimerRef.current = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping" }));
          }
        }, 25_000);
        setConnectionState("ready");
        setStatusText("");
        settle(true);
      };
      socket.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          const sampleRate = (socket as WebSocket & { __openTtsSampleRate?: number }).__openTtsSampleRate ?? 24_000;
          void playerRef.current?.pushPcm16(event.data, sampleRate).catch(() => {
            setPlaybackError("系统阻止了音频播放；请再点击一次光球或麦克风重试。");
          });
          return;
        }
        if (typeof event.data !== "string") return;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(payload.type || "");
        if (type === "pong") return;
        if (type === "server.ready") {
          const caps = (payload.capabilities as Record<string, unknown> | undefined) ?? {};
          if (typeof caps.turn_detector === "string") setServerTurnDetector(caps.turn_detector);
          if (typeof caps.asr === "string") setServerAsrBackend(caps.asr);
          if (typeof caps.recommended_tts_engine === "string") setActiveServerEngine(caps.recommended_tts_engine);
          if (payload.vad_error) {
            setStatusText(`麦克风检测暂不可用：${String(payload.vad_error)}（仍可在右侧记录栏文字输入）`);
          }
          return;
        }
        if (type === "session.ready") {
          const engine = String(payload.tts_engine || effectiveEngine);
          setActiveServerEngine(engine);
          if (typeof payload.asr_backend === "string") setServerAsrBackend(payload.asr_backend);
          if (typeof payload.turn_detector === "string") setServerTurnDetector(payload.turn_detector);
          setStatusText("");
          return;
        }
        if (type === "vad") {
          const speaking = Boolean(payload.speaking);
          setVadSpeaking(speaking);
          const transition = String(payload.transition || "");
          if (transition === "speech_start") {
            setPartialTranscript("");
            setStatusText("");
          }
          return;
        }
        if (type === "asr.started") {
          sendingRef.current = true;
          setSending(true);
          return;
        }
        if (type === "asr.partial") {
          setPartialTranscript(String(payload.text || ""));
          return;
        }
        if (type === "asr.empty") {
          setPartialTranscript("");
          sendingRef.current = false;
          setSending(false);
          return;
        }
        if (type === "asr.completed") {
          const text = String(payload.text || "");
          setPartialTranscript("");
          if (text) appendMessage({ id: `user-${Date.now()}`, role: "user", text });
          return;
        }
        if (type === "barge_in.duck") {
          const targetGain = typeof payload.target_gain === "number" ? payload.target_gain : 0.14;
          playerRef.current?.duck(targetGain);
          setAssistantDucked(true);
          return;
        }
        if (type === "barge_in.unduck") {
          playerRef.current?.unduck();
          setAssistantDucked(false);
          return;
        }
        if (type === "assistant.started") {
          const turnId = String(payload.turn_id || crypto.randomUUID());
          playerRef.current?.beginTurn();
          setAssistantDucked(false);
          sendingRef.current = true;
          setSending(true);
          appendMessage({ id: turnId, role: "assistant", text: "", pending: true });
          return;
        }
        if (type === "assistant.delta") {
          const turnId = String(payload.turn_id || "");
          const delta = String(payload.text || "");
          setMessages((current) => current.map((message) => (
            message.id === turnId ? { ...message, text: `${message.text}${delta}`, pending: false } : message
          )));
          return;
        }
        if (type === "assistant.audio.start") {
          const sampleRate = Number(payload.sample_rate) || 24_000;
          playerRef.current?.beginSegment(String(payload.audio_id || crypto.randomUUID()));
          (socket as WebSocket & { __openTtsSampleRate?: number }).__openTtsSampleRate = sampleRate;
          setPlaybackError(null);
          setAssistantDucked(false);
          assistantSpeakingRef.current = true;
          setAssistantSpeaking(true);
          sendPlaybackState(true);
          return;
        }
        if (type === "assistant.audio.completed") {
          void playerRef.current?.flushPending().catch(() => {
            setPlaybackError("系统阻止了音频播放；请再点击一次光球重试。");
          });
          return;
        }
        if (type === "assistant.audio.error") {
          setStatusText(`本句语音未能生成：${String(payload.message || "TTS 返回了错误")}`);
          return;
        }
        if (type === "assistant.audio.fallback") {
          setStatusText(String(payload.message || "已自动切换备用实时流式引擎。"));
          return;
        }
        if (type === "turn.metrics") {
          setLastMetrics({
            engine: typeof payload.engine === "string" ? payload.engine : undefined,
            asrBackend: typeof payload.asr_backend === "string" ? payload.asr_backend : undefined,
            vadTailMs: typeof payload.vad_tail_ms === "number" ? payload.vad_tail_ms : null,
            turnDetectMs: typeof payload.turn_detect_ms === "number" ? payload.turn_detect_ms : null,
            turnProbability: typeof payload.turn_probability === "number" ? payload.turn_probability : null,
            asrMs: typeof payload.asr_ms === "number" ? payload.asr_ms : null,
            llmTtftMs: typeof payload.llm_ttft_ms === "number" ? payload.llm_ttft_ms : null,
            ttsTtfaMs: typeof payload.tts_ttfa_ms === "number" ? payload.tts_ttfa_ms : null,
            totalFirstAudioMs: typeof payload.total_first_audio_ms === "number" ? payload.total_first_audio_ms : null,
            ttsRtf: typeof payload.tts_rtf === "number" ? payload.tts_rtf : null
          });
          return;
        }
        if (type === "assistant.completed") {
          sendingRef.current = false;
          setSending(false);
          if (Boolean(payload.interrupted)) {
            assistantSpeakingRef.current = false;
            setAssistantSpeaking(false);
            setAssistantDucked(false);
            sendPlaybackState(false);
          }
          return;
        }
        if (type === "interrupt.ack") {
          stopPlayback();
          return;
        }
        if (type === "turn.dropped") {
          setStatusText(String(payload.message || "排队输入过多，已丢弃最早的一条输入。"));
          return;
        }
        if (type === "asr.error" || type === "assistant.error" || type === "error") {
          setSending(false);
          setAssistantSpeaking(false);
          setPartialTranscript("");
          setConnectionState(type === "error" ? "error" : "ready");
          setStatusText(String(payload.message || "实时会话发生错误。"));
        }
      };
      socket.onerror = () => {
        clearHeartbeat();
        setConnectionState("error");
        setStatusText("无法连接本地实时后端，请确认 OpenTTS 服务在线。");
        settle(false);
      };
      socket.onclose = () => {
        clearHeartbeat();
        if (socketRef.current === socket) socketRef.current = null;
        lastSentPlayingRef.current = false;
        setMicrophoneActive(false);
        setVadSpeaking(false);
        setPartialTranscript("");
        setSending(false);
        setAssistantSpeaking(false);
        setAssistantDucked(false);
        setConnectionState((state) => (state === "error" ? "error" : "offline"));
        settle(false);
      };
    });
    connectionPromiseRef.current = promise;
    return promise;
  }, [
    appendMessage,
    clearHeartbeat,
    configureOpenSession,
    effectiveEngine,
    llmBaseUrl,
    llmModel,
    runtimeMessage,
    runtimeState,
    sendPlaybackState,
    sessionPayload,
    stopPlayback,
    ttsEnabled
  ]);

  const stopMicrophone = useCallback(async () => {
    pttHoldingRef.current = false;
    setPttHolding(false);
    captureNodeRef.current?.disconnect();
    captureNodeRef.current = null;
    microphoneStreamRef.current?.getTracks().forEach((track) => track.stop());
    microphoneStreamRef.current = null;
    if (captureWorkletUrlRef.current) {
      URL.revokeObjectURL(captureWorkletUrlRef.current);
      captureWorkletUrlRef.current = null;
    }
    const context = captureContextRef.current;
    captureContextRef.current = null;
    if (context && context.state !== "closed") await context.close();
    capturePcmRef.current = new Int16Array(0);
    echoGatedRef.current = false;
    echoGuardUntilRef.current = 0;
    micLevelSmoothRef.current = 0;
    micBandsRef.current = [0, 0, 0, 0];
    setMicLevel(0);
    setMicrophoneActive(false);
    setVadSpeaking(false);
    setPartialTranscript("");
  }, []);

  const openMicrophoneStream = useCallback(async (overrideDeviceId?: string) => {
    if (micOpeningRef.current) return;
    micOpeningRef.current = true;
    try {
      await stopMicrophone();
      // Ensure the WebRTC loopback <audio> render sink is active BEFORE getUserMedia
      // so Chromium's AEC3 reference pipeline binds cleanly to the microphone stream.
      await activatePlayback().catch(() => {
        setPlaybackError("无法激活系统音频输出；请检查应用音量和默认播放设备。");
      });
      const connected = await connect();
      if (!connected) return;
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatusText("当前运行环境不支持麦克风采集，可在对话抽屉中使用文字输入。");
        return;
      }
      const wantedId = overrideDeviceId !== undefined ? overrideDeviceId : selectedMicIdRef.current;
      const audioConstraints: MediaTrackConstraints = {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        // Disable AGC so residual speaker echo is not boosted up to human-speech volume.
        autoGainControl: false,
        ...(wantedId ? { deviceId: { ideal: wantedId } } : {})
      };
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false
      });
      void refreshMicDevices();
      const context = new AudioContext();
      const workletUrl = createCaptureWorkletUrl();
      await context.audioWorklet.addModule(workletUrl);
      const source = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, "open-tts-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1
      });
      node.port.onmessage = (event: MessageEvent<Float32Array>) => {
        const samples = event.data;
        if (samples && samples.length) {
          let sumSq = 0;
          let diffSq = 0;
          let prev = samples[0];
          for (let i = 0; i < samples.length; i += 1) {
            const v = samples[i];
            sumSq += v * v;
            const d = v - prev;
            diffSq += d * d;
            prev = v;
          }
          const rms = Math.sqrt(sumSq / samples.length);
          const hfRms = Math.sqrt(diffSq / samples.length);
          const db = 20 * Math.log10(Math.max(rms, 1e-5));
          const normalized = Math.max(0, Math.min(100, ((db + 58) / 48) * 100));
          micLevelSmoothRef.current = micLevelSmoothRef.current * 0.65 + normalized * 0.35;
          const lvl = micLevelSmoothRef.current / 100;
          const brightness = Math.min(1, hfRms / Math.max(rms * 1.4, 1e-4));
          const b = micBandsRef.current;
          micBandsRef.current = [
            b[0] * 0.6 + Math.min(1, lvl * (1.15 - brightness * 0.3)) * 0.4,
            b[1] * 0.6 + Math.min(1, lvl * 1.05) * 0.4,
            b[2] * 0.6 + Math.min(1, lvl * (0.65 + brightness * 0.65)) * 0.4,
            b[3] * 0.6 + Math.min(1, lvl * (0.35 + brightness * 0.85)) * 0.4
          ];
          const now = performance.now();
          if (now - micLevelTickRef.current >= 55) {
            micLevelTickRef.current = now;
            setMicLevel(Math.round(micLevelSmoothRef.current));
          }
        }
        const socket = socketRef.current;
        if (socket?.readyState !== WebSocket.OPEN) return;
        if (micModeRef.current === "ptt" && !pttHoldingRef.current) return;
        if (micModeRef.current === "vad" && echoGuardModeRef.current === "half_duplex") {
          const nowMs = performance.now();
          const aiBusy = sendingRef.current
            || assistantSpeakingRef.current
            || Boolean(playerRef.current?.isActivelyPlaying());
          if (aiBusy) {
            echoGuardUntilRef.current = nowMs + 420;
            capturePcmRef.current = new Int16Array(0);
            if (!echoGatedRef.current) {
              echoGatedRef.current = true;
              socket.send(JSON.stringify({ type: "vad.reset" }));
            }
            return;
          }
          if (nowMs < echoGuardUntilRef.current) {
            capturePcmRef.current = new Int16Array(0);
            return;
          }
          echoGatedRef.current = false;
        }
        const converted = new Int16Array(downsamplePcm16AntiAliased(samples, context.sampleRate));
        if (!converted.length) return;
        const pending = capturePcmRef.current;
        const combined = new Int16Array(pending.length + converted.length);
        combined.set(pending);
        combined.set(converted, pending.length);
        const frameSamples = 1_024;
        let offset = 0;
        while (combined.length - offset >= frameSamples) {
          socket.send(combined.slice(offset, offset + frameSamples).buffer);
          offset += frameSamples;
        }
        capturePcmRef.current = combined.slice(offset);
      };
      source.connect(node);
      microphoneStreamRef.current = stream;
      captureContextRef.current = context;
      captureNodeRef.current = node;
      captureWorkletUrlRef.current = workletUrl;
      setMicrophoneActive(true);
      setStatusText("");
    } catch (error) {
      await stopMicrophone();
      setStatusText(error instanceof Error ? `无法启用麦克风：${error.message}` : "无法启用麦克风，请检查系统权限。");
    } finally {
      micOpeningRef.current = false;
    }
  }, [activatePlayback, connect, refreshMicDevices, stopMicrophone]);

  const startMicrophone = useCallback(async () => {
    if (microphoneActive) {
      await stopMicrophone();
      return;
    }
    await openMicrophoneStream();
  }, [microphoneActive, openMicrophoneStream, stopMicrophone]);

  const handleSelectMicDevice = useCallback(async (nextId: string) => {
    setSelectedMicId(nextId);
    selectedMicIdRef.current = nextId;
    if (microphoneActive) {
      await stopMicrophone();
      await openMicrophoneStream(nextId);
    }
  }, [microphoneActive, openMicrophoneStream, stopMicrophone]);

  const handleDownloadSmartTurn = useCallback(async () => {
    if (smartTurnDownloading) return;
    setSmartTurnDownloading(true);
    setStatusText("正在下载 Smart Turn v3 语义停顿模型（约 8 MB）…");
    try {
      const result = await downloadRealtimeSmartTurn();
      const refreshed = await fetchRealtimeCapabilities().catch(() => null);
      if (refreshed) setCapabilities(refreshed);
      if (result.available) {
        setServerTurnDetector("smart-turn-v3");
        configureOpenSession();
        setStatusText("Smart Turn v3 已启用，思考停顿不再抢话。");
      }
    } catch (error) {
      setStatusText(error instanceof Error ? error.message : "下载 Smart Turn v3 模型失败。");
    } finally {
      setSmartTurnDownloading(false);
    }
  }, [configureOpenSession, smartTurnDownloading]);

  const handleTestLlm = useCallback(async () => {
    if (!llmBaseUrl.trim() || !llmModel.trim()) {
      setLlmTestState({ status: "error", note: "请先填写 LLM 地址和模型名" });
      return;
    }
    setLlmTestState({ status: "testing", note: "正在测速…" });
    try {
      const res = await testRealtimeLlm({ llmBaseUrl, llmModel, llmApiKey });
      setLlmTestState({ status: "ok", note: `连通 · 首字 ${Math.round(res.ttft_ms)}ms` });
    } catch (error) {
      setLlmTestState({
        status: "error",
        note: error instanceof Error ? error.message : "LLM 连接失败"
      });
    }
  }, [llmApiKey, llmBaseUrl, llmModel]);

  useEffect(() => {
    if (!ttsEnabled || runtimeState !== "ready") {
      setVoiceWarmupState("idle");
      setVoiceWarmupNote("");
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setVoiceWarmupState("warming");
      setVoiceWarmupNote("音色预热中…");
      void warmupRealtimeVoice({
        engine: effectiveEngine,
        voiceId: voiceId || null,
        voxcpmSteps
      })
        .then((res) => {
          if (cancelled) return;
          if (res.warmed) {
            setVoiceWarmupState("ready");
            setVoiceWarmupNote(
              res.cached
                ? "热缓存命中"
                : `已预热 ${Math.round(res.elapsed_ms ?? 0)}ms`
            );
          } else {
            setVoiceWarmupState("idle");
            setVoiceWarmupNote("");
          }
        })
        .catch(() => {
          if (cancelled) return;
          setVoiceWarmupState("error");
          setVoiceWarmupNote("首句自动编码");
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [effectiveEngine, runtimeState, ttsEnabled, voiceId, voxcpmSteps]);

  const beginPttTalk = useCallback(() => {
    if (!microphoneActive || micModeRef.current !== "ptt" || pttHoldingRef.current) return;
    const playedMs = stopPlayback();
    const socket = socketRef.current;
    if (sending && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "interrupt", played_ms: playedMs }));
    }
    capturePcmRef.current = new Int16Array(0);
    pttHoldingRef.current = true;
    setPttHolding(true);
    setVadSpeaking(true);
  }, [microphoneActive, sending, stopPlayback]);

  const endPttTalk = useCallback(() => {
    if (!pttHoldingRef.current) return;
    pttHoldingRef.current = false;
    setPttHolding(false);
    setVadSpeaking(false);
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      if (capturePcmRef.current.length > 0) {
        socket.send(capturePcmRef.current.buffer);
        capturePcmRef.current = new Int16Array(0);
      }
      socket.send(JSON.stringify({ type: "audio.commit" }));
    }
  }, []);

  useEffect(() => {
    if (!microphoneActive || micMode !== "ptt") return;
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat || isTypingTarget(event.target)) return;
      event.preventDefault();
      beginPttTalk();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !pttHoldingRef.current) return;
      event.preventDefault();
      endPttTalk();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", endPttTalk);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", endPttTalk);
    };
  }, [beginPttTalk, endPttTalk, micMode, microphoneActive]);

  const sendText = useCallback(async () => {
    const text = draft.trim();
    if (!text) return;
    void activatePlayback().catch(() => {
      setPlaybackError("无法激活系统音频输出；请检查应用音量和默认播放设备。");
    });
    const playedMs = sending ? stopPlayback() : 0;
    const connected = await connect();
    const socket = socketRef.current;
    if (!connected || socket?.readyState !== WebSocket.OPEN) return;
    appendMessage({ id: `user-${Date.now()}`, role: "user", text });
    socket.send(JSON.stringify({ type: "text.input", text, played_ms: playedMs }));
    setDraft("");
    setSending(true);
    setStatusText("");
  }, [activatePlayback, appendMessage, connect, draft, sending, stopPlayback]);

  const requestInterrupt = useCallback(() => {
    const playedMs = stopPlayback();
    echoGuardUntilRef.current = performance.now() + 120;
    echoGatedRef.current = false;
    capturePcmRef.current = new Int16Array(0);
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "interrupt", played_ms: playedMs }));
      socket.send(JSON.stringify({ type: "vad.reset" }));
    }
  }, [stopPlayback]);

  const clearConversation = useCallback(() => {
    stopPlayback();
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "context.clear" }));
    setMessages([]);
    setPartialTranscript("");
    setLastMetrics(null);
    setSending(false);
    setStatusText("");
  }, [stopPlayback]);

  useEffect(() => {
    void fetchVoices()
      .then((items) => setAllVoices(items))
      .catch(() => setAllVoices([]));
  }, []);

  useEffect(() => {
    configureOpenSession();
  }, [configureOpenSession]);

  useEffect(() => {
    if (runtimeState === "idle") {
      void stopMicrophone();
      disconnect();
    }
  }, [disconnect, runtimeState, stopMicrophone]);

  useEffect(() => () => {
    void stopMicrophone();
    disconnect();
    void playerRef.current?.dispose();
  }, [disconnect, stopMicrophone]);

  const readOrbAudio = useCallback((): OrbAudioSample => {
    const player = playerRef.current;
    if (player?.isActivelyPlaying()) {
      return {
        level: player.getOutputLevel(),
        bands: player.getOutputBands()
      };
    }
    if (microphoneActiveRef.current) {
      const level = micLevelSmoothRef.current / 100;
      return {
        level: Math.min(1, level * 1.15),
        bands: micBandsRef.current
      };
    }
    return { level: 0, bands: [0, 0, 0, 0] };
  }, []);

  const llmConfigured = Boolean(llmBaseUrl.trim() && llmModel.trim());
  const activeVoice = compatibleVoices.find((voice) => voice.id === voiceId);
  const statusClass = connectionState === "ready"
    ? "ready"
    : connectionState === "connecting"
      ? "connecting"
      : connectionState === "error"
        ? "error"
        : "offline";

  const orbMode: SiriOrbMode = useMemo(() => {
    if (runtimeState === "idle") return "idle";
    if (runtimeState === "reserving") return "prewarming";
    if (runtimeState === "error" || connectionState === "error") return "error";
    if (pttHolding || vadSpeaking) return "user_speaking";
    if (assistantSpeaking) return "assistant_speaking";
    if (sending) return "thinking";
    if (microphoneActive) return "listening";
    return "idle";
  }, [assistantSpeaking, connectionState, microphoneActive, pttHolding, runtimeState, sending, vadSpeaking]);

  const prewarmPercent = prewarmStatus && prewarmStatus.stage !== "idle"
    ? prewarmStatus.percent
    : Math.min(88, Math.max(8, Math.round(localPrewarmElapsed * 4.5)));
  const prewarmElapsedDisplay = Math.max(
    localPrewarmElapsed,
    prewarmStatus && prewarmStatus.stage !== "idle" ? prewarmStatus.elapsed_seconds : 0
  );
  const prewarmSteps = prewarmStatus?.steps?.length ? prewarmStatus.steps : FALLBACK_PREWARM_STEPS;

  const latestCaption = useMemo(() => {
    if (partialTranscript.trim()) {
      return { role: "user" as const, text: partialTranscript.trim(), live: true };
    }
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const item = messages[i];
      if (item.text.trim()) {
        return { role: item.role, text: item.text.trim(), live: false };
      }
    }
    return null;
  }, [messages, partialTranscript]);

  const stageTitle = useMemo(() => {
    if (runtimeState === "idle") return "点击光球，开启实时语音";
    if (runtimeState === "reserving") {
      return prewarmStatus?.label || "正在并行预热实时语音模型…";
    }
    if (runtimeState === "error") return "实时引擎未能启动";
    if (!llmConfigured) return "请先配置全局 LLM";
    if (connectionState === "connecting") return "正在建立实时连接…";
    if (pttHolding) return "正在聆听 · 松开即发送";
    if (vadSpeaking) return "正在聆听…";
    if (assistantSpeaking) {
      if (assistantDucked) return "正在让出话筒…";
      return echoGuardMode === "smart_duck" ? "正在回复 · 开口压音可打断" : "正在回复 · 点击光球可打断";
    }
    if (sending) return "正在思考…";
    if (microphoneActive) {
      return micMode === "ptt" ? "按住空格或光球说话" : "聆听中 · 直接开口说话";
    }
    return "点击光球开始对话";
  }, [
    assistantDucked,
    assistantSpeaking,
    connectionState,
    echoGuardMode,
    llmConfigured,
    micMode,
    microphoneActive,
    prewarmStatus?.label,
    pttHolding,
    runtimeState,
    sending,
    vadSpeaking
  ]);

  const isPttOrb = runtimeState === "ready" && microphoneActive && micMode === "ptt";

  const handleOrbClick = useCallback(() => {
    if (runtimeState === "reserving") return;
    if (runtimeState === "idle" || runtimeState === "error") {
      onStartPrewarm?.();
      return;
    }
    if (!llmConfigured) {
      setActiveDrawer("settings");
      return;
    }
    if (isPttOrb) return;
    if (assistantSpeaking || sending) {
      requestInterrupt();
      return;
    }
    void startMicrophone();
  }, [
    assistantSpeaking,
    isPttOrb,
    llmConfigured,
    onStartPrewarm,
    requestInterrupt,
    runtimeState,
    sending,
    startMicrophone
  ]);

  const orbAriaLabel = runtimeState === "idle"
    ? "点击启动本地实时语音引擎"
    : runtimeState === "reserving"
      ? `实时引擎预热中 ${prewarmPercent}%`
      : runtimeState === "error"
        ? "重试预热本地实时语音引擎"
        : isPttOrb
          ? "按住说话，松开立刻发送"
          : (assistantSpeaking || sending)
            ? "点击软打断当前回复"
            : microphoneActive
              ? "点击暂停麦克风聆听"
              : "点击开启麦克风开始实时对话";

  const engineShortLabel = !ttsEnabled
    ? "纯文字"
    : activeServerEngine === "breeze_tts2"
      ? "Breeze 纯克隆"
      : `VoxCPM2 · ${voxcpmSteps}步`;
  const voiceShortLabel = activeVoice?.name || (effectiveEngine === "breeze_tts2" ? "Breeze 默认音色" : "VoxCPM2 默认音色");
  const metricsTooltip = lastMetrics
    ? [
        lastMetrics.totalFirstAudioMs != null ? `首音 ${formatMs(lastMetrics.totalFirstAudioMs)}` : "",
        lastMetrics.asrMs != null ? `ASR ${formatMs(lastMetrics.asrMs)}` : "",
        lastMetrics.llmTtftMs != null ? `LLM首字 ${formatMs(lastMetrics.llmTtftMs)}` : "",
        lastMetrics.ttsTtfaMs != null ? `TTS首包 ${formatMs(lastMetrics.ttsTtfaMs)}` : "",
        lastMetrics.ttsRtf != null ? `RTF ${lastMetrics.ttsRtf.toFixed(2)}` : "",
        lastMetrics.vadTailMs != null ? `停顿 ${formatMs(lastMetrics.vadTailMs)}` : ""
      ].filter(Boolean).join(" · ")
    : "";

  return (
    <section className={`realtimeSiriWorkspace mode-${orbMode}`} aria-label="实时语音交互">
      {/* 极简全画幅中心光球主舞台 */}
      <div className="siriStage">
        <div className="siriAmbientGlow" aria-hidden="true" />

        <div className="siriOrbHero">
          <SiriVoiceOrb
            mode={orbMode}
            progress={prewarmPercent}
            paused={activeDrawer !== "none"}
            readAudio={readOrbAudio}
            onClick={handleOrbClick}
            onMouseDown={isPttOrb ? beginPttTalk : undefined}
            onMouseUp={isPttOrb ? endPttTalk : undefined}
            onMouseLeave={isPttOrb ? endPttTalk : undefined}
            onTouchStart={isPttOrb ? beginPttTalk : undefined}
            onTouchEnd={isPttOrb ? endPttTalk : undefined}
            disabled={runtimeState === "reserving"}
            ariaLabel={orbAriaLabel}
            title={orbAriaLabel}
          />
        </div>

        {/* 状态主标题 */}
        <div className="siriHeadline" role={orbMode === "error" ? "alert" : "status"} aria-live="polite">
          <h2>{stageTitle}</h2>
          {runtimeState === "reserving" && (
            <span className="siriPrewarmCounter">
              {prewarmElapsedDisplay.toFixed(1)}s · {prewarmPercent}%
            </span>
          )}
        </div>

        {/* 动态副区：严格固定视觉重心，按状态展示最精简的核心信息 */}
        <div className="siriSubArea">
          {runtimeState === "idle" && (
            <div className="siriIdleControls">
              <div className="siriQuickEnginePill" role="radiogroup" aria-label="选择本地实时语音引擎">
                <button
                  type="button"
                  className={effectiveEngine === "breeze_tts2" ? "active" : ""}
                  onClick={() => onSelectEngine?.("breeze_tts2")}
                >
                  Breeze 纯克隆
                </button>
                <button
                  type="button"
                  className={effectiveEngine === "voxcpm2" ? "active" : ""}
                  onClick={() => onSelectEngine?.("voxcpm2")}
                >
                  VoxCPM2 · {voxcpmSteps}步
                </button>
              </div>
              <p className="siriQuietHint">
                GPU 流式发声与 CPU 零显存识别并行预热，离开页面自动释放独占锁
              </p>
              {onSwitchToCloud && (
                <button type="button" className="siriGhostLink" onClick={onSwitchToCloud}>
                  <Cloud size={13} />
                  <span>或切换云端免显存实时对话</span>
                </button>
              )}
            </div>
          )}

          {runtimeState === "reserving" && (
            <div className="siriPrewarmPanel">
              <p className="siriPrewarmDetail">
                {prewarmStatus?.detail || runtimeMessage || "GPU 发声模型与 CPU 识别进程同步加载中，完成后即可直接对话…"}
              </p>
              <div className="siriPrewarmSteps" aria-label="预热阶段进度">
                {prewarmSteps.map((step) => (
                  <span key={step.id} className={`siriStepChip status-${step.status}`} title={step.detail || step.label}>
                    {step.status === "done" ? (
                      <Check size={12} strokeWidth={2.5} />
                    ) : step.status === "running" ? (
                      <Loader2 size={12} className="spin" />
                    ) : step.status === "error" ? (
                      <CircleAlert size={12} />
                    ) : (
                      <span className="siriStepDot" />
                    )}
                    <span>{step.label}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {runtimeState === "error" && (
            <div className="siriErrorPanel">
              <p className="siriErrorText">{runtimeMessage || prewarmStatus?.error || "请检查本机模型文件或显存状态后重试。"}</p>
              <div className="siriErrorActions">
                {onStartPrewarm && (
                  <button type="button" className="siriPillAction primary" onClick={onStartPrewarm}>
                    <RefreshCw size={13} />
                    <span>重新预热</span>
                  </button>
                )}
                {onSwitchToCloud && (
                  <button type="button" className="siriPillAction" onClick={onSwitchToCloud}>
                    <Cloud size={13} />
                    <span>改用云端对话</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {runtimeState === "ready" && (
            <div className="siriLiveCaptionZone">
              {!llmConfigured ? (
                <button
                  type="button"
                  className="siriPillAction primary"
                  onClick={() => setActiveDrawer("settings")}
                >
                  <SlidersHorizontal size={13} />
                  <span>打开设置填写 LLM 地址与模型</span>
                </button>
              ) : playbackError ? (
                <div className="siriInlineAlert">
                  <CircleAlert size={14} />
                  <span>{playbackError}</span>
                </div>
              ) : statusText ? (
                <div className={`siriInlineAlert ${connectionState === "error" ? "error" : "info"}`}>
                  <CircleAlert size={14} />
                  <span>{statusText}</span>
                </div>
              ) : latestCaption ? (
                <button
                  type="button"
                  className={`siriCaptionButton ${latestCaption.live ? "live" : ""} role-${latestCaption.role}`}
                  onClick={() => setActiveDrawer("transcript")}
                  title="点击查看完整对话记录与文字输入"
                >
                  <span className="siriCaptionRole">
                    {latestCaption.live ? "识别中" : latestCaption.role === "user" ? "你" : "助手"}
                  </span>
                  <span className="siriCaptionText">{latestCaption.text}</span>
                </button>
              ) : (
                <p className="siriQuietHint">
                  {microphoneActive
                    ? (micMode === "ptt"
                      ? "按住空格键或光球说话，松开 0 延迟识别"
                      : echoGuardMode === "smart_duck"
                        ? "智能压音插言已开启 · AI 说话时直接开口会自动压低音量并接管"
                        : "外放强防回声已开启 · 回答完毕自动继续聆听，点击光球可随时打断")
                    : "点击中央光球或下方麦克风即可开始自然语音对话"}
                </p>
              )}
            </div>
          )}
        </div>

        {/* 底部极淡微状态条 + 三键液态玻璃控制坞 */}
        <footer className="siriBottomBar">
          {runtimeState === "ready" && (
            <div className="siriMicroMeta">
              <span>{engineShortLabel}</span>
              <span className="siriMetaDot">·</span>
              <span className={voiceWarmupState === "ready" ? "hot" : ""}>
                {voiceShortLabel}
              </span>
              {serverTurnDetector === "smart-turn-v3" ? (
                <>
                  <span className="siriMetaDot">·</span>
                  <span>Smart Turn v3</span>
                </>
              ) : (
                <>
                  <span className="siriMetaDot">·</span>
                  <button
                    type="button"
                    className="siriMetaAction"
                    onClick={() => void handleDownloadSmartTurn()}
                    disabled={smartTurnDownloading}
                    title="下载 8MB 本地 ONNX 语义停顿模型，思考停顿不抢话"
                  >
                    {smartTurnDownloading ? <Loader2 size={11} className="spin" /> : <Download size={11} />}
                    <span>{smartTurnDownloading ? "下载 Smart Turn…" : "启用 Smart Turn"}</span>
                  </button>
                </>
              )}
              {micMode === "vad" && (
                <>
                  <span className="siriMetaDot">·</span>
                  <span>{echoGuardMode === "smart_duck" ? "智能压音插言" : "外放强防回声"}</span>
                </>
              )}
              {aecActive && (
                <>
                  <span className="siriMetaDot">·</span>
                  <span>AEC3</span>
                </>
              )}
              {lastMetrics?.totalFirstAudioMs != null && (
                <>
                  <span className="siriMetaDot">·</span>
                  <span
                    className={lastMetrics.ttsRtf != null && lastMetrics.ttsRtf < 1 ? "metricGood" : "metric"}
                    title={metricsTooltip}
                  >
                    首音 {formatMs(lastMetrics.totalFirstAudioMs)}
                    {lastMetrics.ttsRtf != null ? ` · RTF ${lastMetrics.ttsRtf.toFixed(2)}` : ""}
                  </span>
                </>
              )}
            </div>
          )}

          <div className="siriGlassDock" role="toolbar" aria-label="实时语音快捷控制">
            <button
              type="button"
              className={`siriDockCircle ${activeDrawer === "transcript" ? "selected" : ""}`}
              onClick={() => setActiveDrawer((cur) => (cur === "transcript" ? "none" : "transcript"))}
              title="对话记录与文字输入"
              aria-label="打开对话记录与文字输入"
              aria-expanded={activeDrawer === "transcript"}
            >
              <MessageSquare size={19} strokeWidth={1.85} />
              {messages.length > 0 && <span className="siriDockBadge">{messages.length > 99 ? "99" : messages.length}</span>}
            </button>

            {runtimeState === "ready" ? (
              isPttOrb ? (
                <button
                  type="button"
                  className={`siriDockPrimary ${pttHolding ? "speaking" : "active"}`}
                  onMouseDown={beginPttTalk}
                  onMouseUp={endPttTalk}
                  onMouseLeave={endPttTalk}
                  onTouchStart={beginPttTalk}
                  onTouchEnd={endPttTalk}
                  title="按住说话，松开立刻发送（或按住空格键）"
                  aria-label="按住说话"
                >
                  <Mic size={22} strokeWidth={2} />
                </button>
              ) : (
                <button
                  type="button"
                  className={`siriDockPrimary ${microphoneActive ? (vadSpeaking ? "speaking" : "active") : ""}`}
                  onClick={() => void startMicrophone()}
                  disabled={!settingsReady}
                  aria-pressed={microphoneActive}
                  title={microphoneActive ? "关闭麦克风" : "开启麦克风"}
                  aria-label={microphoneActive ? "关闭麦克风" : "开启麦克风"}
                >
                  <Mic size={22} strokeWidth={2} />
                </button>
              )
            ) : runtimeState === "reserving" ? (
              <button
                type="button"
                className="siriDockPrimary busy"
                disabled
                title="正在预热实时模型…"
                aria-label="正在预热实时模型"
              >
                <Loader2 size={22} className="spin" />
              </button>
            ) : (
              <button
                type="button"
                className="siriDockPrimary launch"
                onClick={() => onStartPrewarm?.()}
                title={runtimeState === "error" ? "重新预热本地实时引擎" : "启动本地实时引擎"}
                aria-label={runtimeState === "error" ? "重新预热本地实时引擎" : "启动本地实时引擎"}
              >
                <Radio size={22} strokeWidth={2} />
              </button>
            )}

            {(sending || assistantSpeaking) && runtimeState === "ready" && (
              <button
                type="button"
                className="siriDockCircle interrupt"
                onClick={requestInterrupt}
                title="软打断当前回答（保留热驻留模型）"
                aria-label="打断当前回答"
              >
                <Square size={16} fill="currentColor" />
              </button>
            )}

            <button
              type="button"
              className={`siriDockCircle ${activeDrawer === "settings" ? "selected" : ""}`}
              onClick={() => setActiveDrawer((cur) => (cur === "settings" ? "none" : "settings"))}
              title="引擎、音色、麦克风与 LLM 设置"
              aria-label="打开实时语音设置"
              aria-expanded={activeDrawer === "settings"}
            >
              <SlidersHorizontal size={19} strokeWidth={1.85} />
              {!llmConfigured && <span className="siriDockAlertDot" aria-hidden="true" />}
            </button>
          </div>
        </footer>
      </div>

      {/* 抽屉毛玻璃遮罩 */}
      {activeDrawer !== "none" && (
        <div
          className="siriDrawerBackdrop"
          onClick={() => setActiveDrawer("none")}
          aria-hidden="true"
        />
      )}

      {/* 右侧滑出：对话记录与文字输入抽屉 */}
      <aside
        className={`siriDrawer siriTranscriptDrawer ${activeDrawer === "transcript" ? "open" : ""}`}
        aria-label="对话记录与文字输入"
        aria-hidden={activeDrawer !== "transcript"}
      >
        <header className="siriDrawerHeader">
          <div>
            <strong>对话记录</strong>
            <span>支持语音实时转写与文字输入</span>
          </div>
          <div className="siriDrawerHeaderActions">
            <button
              type="button"
              className="realtimeIconButton"
              title="历史会话"
              aria-label="历史会话"
              onClick={() => {
                setSessionsOpen((v) => !v);
                void loadSavedLocalSessions();
              }}
            >
              <History size={15} />
            </button>
            {messages.length > 0 && (
              <>
                <button
                  type="button"
                  className="realtimeIconButton"
                  title="保存本次对话"
                  aria-label="保存本次对话"
                  disabled={sessionSaving}
                  onClick={() => void handleSaveLocalSession()}
                >
                  {sessionSaving ? <Loader2 className="spin" size={15} /> : <Save size={15} />}
                </button>
                <button
                  type="button"
                  className="realtimeIconButton"
                  title="导出 Markdown 对话记录"
                  aria-label="导出 Markdown"
                  onClick={() => void handleExportLocalSession("md")}
                >
                  <Download size={15} />
                </button>
                <button
                  type="button"
                  className="realtimeIconButton"
                  title="清除本次对话上下文"
                  aria-label="清除对话"
                  onClick={() => {
                    setActiveSessionId(null);
                    clearConversation();
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
            <button
              type="button"
              className="realtimeIconButton"
              title="关闭抽屉"
              aria-label="关闭对话记录"
              onClick={() => setActiveDrawer("none")}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {sessionsOpen && (
          <div style={{ padding: "8px 12px", borderBottom: "1px solid var(--line)", maxHeight: "170px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "6px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px" }}>
              <strong>本地历史会话（{savedSessions.length}）</strong>
              <button type="button" className="realtimeMiniLink" onClick={() => setSessionsOpen(false)}>收起</button>
            </div>
            {savedSessions.length === 0 ? (
              <small style={{ opacity: 0.7 }}>暂无归档会话，点击右上角保存按钮即可保存当前对话。</small>
            ) : (
              savedSessions.map((session) => (
                <div key={session.id} style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", padding: "5px 8px", borderRadius: "8px", border: "1px solid var(--line)" }}>
                  <button
                    type="button"
                    style={{ flex: 1, textAlign: "left", background: "transparent", border: 0, color: "inherit", cursor: "pointer" }}
                    onClick={() => {
                      setActiveSessionId(session.id);
                      setMessages(session.messages.map((m, idx) => ({ id: m.id || `s-${idx}`, role: m.role, text: m.text })));
                      setSessionsOpen(false);
                    }}
                  >
                    <strong>{session.title}</strong>
                    <small style={{ marginLeft: "6px", opacity: 0.65 }}>{session.messages.length} 条</small>
                  </button>
                  <a href={toRealtimeSessionExportUrl(session.id, "txt")} target="_blank" rel="noreferrer" style={{ fontSize: "11px", color: "var(--accent)", textDecoration: "none" }}>TXT</a>
                  <button
                    type="button"
                    className="realtimeIconButton"
                    title="删除会话"
                    onClick={() => {
                      void deleteRealtimeSession(session.id).then(() => {
                        setSavedSessions((cur) => cur.filter((item) => item.id !== session.id));
                        if (activeSessionId === session.id) setActiveSessionId(null);
                      });
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {lastMetrics && (
          <div className="realtimeMetricsStrip" aria-label="上轮延迟指标">
            <span><Activity size={12} /> 遥测</span>
            {lastMetrics.totalFirstAudioMs != null && <strong>首音 {formatMs(lastMetrics.totalFirstAudioMs)}</strong>}
            {lastMetrics.ttsTtfaMs != null && <span>TTS {formatMs(lastMetrics.ttsTtfaMs)}</span>}
            {lastMetrics.ttsRtf != null && (
              <span
                className={lastMetrics.ttsRtf < 1 ? "good" : "warn"}
                title={lastMetrics.ttsRtf >= 1 && effectiveEngine === "breeze_tts2"
                  ? "RTF ≥ 1.0 多见于显存偏紧或参考音频较长，可切 VoxCPM2 6步或换 5–8 秒参考音色"
                  : "实时率 < 1.0 表示生成快于播放"}
              >
                RTF {lastMetrics.ttsRtf.toFixed(2)}
              </span>
            )}
            {lastMetrics.llmTtftMs != null && <span>LLM {formatMs(lastMetrics.llmTtftMs)}</span>}
            {lastMetrics.asrMs != null && <span>ASR {formatMs(lastMetrics.asrMs)}</span>}
            {lastMetrics.vadTailMs != null && <span>停顿 {formatMs(lastMetrics.vadTailMs)}</span>}
          </div>
        )}

        <div ref={messageListRef} className="realtimeMessageList" role="log" aria-live="polite" aria-relevant="additions text" aria-atomic="false">
          {!messages.length && !partialTranscript && (
            <div className="siriDrawerEmpty">
              <MessageSquare size={26} strokeWidth={1.6} />
              <p>开始语音对话或直接在下方输入文字，每轮实时转写与回复都会保存在这里。</p>
            </div>
          )}
          {messages.map((message) => (
            <article key={message.id} className={`realtimeMessage ${message.role}`}>
              <span className="realtimeMessageAvatar">
                {message.role === "user" ? <UserRound size={15} /> : message.role === "assistant" ? <Bot size={15} /> : <Radio size={15} />}
              </span>
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <strong>{message.role === "user" ? "你" : message.role === "assistant" ? "助手" : "系统"}</strong>
                  {!message.pending && message.text.trim() && (
                    <button
                      type="button"
                      className="realtimeMiniLink"
                      title="复制消息文本"
                      onClick={() => void handleCopyLocalMessage(message)}
                    >
                      {copiedMessageId === message.id ? <Check size={11} /> : <Copy size={11} />}
                      {copiedMessageId === message.id ? "已复制" : "复制"}
                    </button>
                  )}
                </div>
                <p>{message.text || (message.pending ? "正在思考…" : "")}</p>
              </div>
            </article>
          ))}
          {partialTranscript && (
            <article className="realtimeMessage user partial">
              <span className="realtimeMessageAvatar"><Mic size={15} /></span>
              <div>
                <strong>正在识别…</strong>
                <p>{partialTranscript}</p>
              </div>
            </article>
          )}
        </div>

        <footer className="realtimeComposer">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void sendText();
              }
            }}
            placeholder={runtimeState === "ready"
              ? "输入文字 Enter 发送（Shift+Enter 换行）"
              : "请先预热实时引擎后即可语音或文字回复"}
            disabled={!settingsReady || (ttsEnabled && runtimeState !== "ready")}
          />
          <button
            type="button"
            className="primaryAction realtimeSendButton"
            onClick={() => void sendText()}
            disabled={!settingsReady || !draft.trim() || (ttsEnabled && runtimeState !== "ready")}
            aria-label="发送文字消息"
          >
            {sending ? <Loader2 className="spin" size={16} /> : <Send size={16} />}
          </button>
        </footer>
      </aside>

      {/* 右侧滑出：实时语音设置抽屉 */}
      <aside
        className={`siriDrawer siriSettingsDrawer ${activeDrawer === "settings" ? "open" : ""}`}
        aria-label="实时语音设置"
        aria-hidden={activeDrawer !== "settings"}
      >
        <header className="siriDrawerHeader">
          <div>
            <strong>实时语音设置</strong>
            <span>引擎、音色、拾音与全局 LLM 配置</span>
          </div>
          <button
            type="button"
            className="realtimeIconButton"
            title="关闭设置"
            aria-label="关闭设置"
            onClick={() => setActiveDrawer("none")}
          >
            <X size={16} />
          </button>
        </header>

        <div className="siriSettingsBody">
          <div className="siriSettingsGroup">
            <span className="siriGroupTitle"><Cpu size={13} /> 语音引擎与音色</span>

            <label className="realtimeField">
              <span>实时语音引擎</span>
              <select
                value={preferredEngine}
                onChange={(event) => {
                  const next = event.target.value as RealtimeEngineId;
                  onSelectEngine?.(next);
                }}
                disabled={!ttsEnabled || runtimeState === "reserving"}
              >
                <option value="auto">自动首选（优先 Breeze 纯克隆）</option>
                <option value="breeze_tts2">
                  Breeze TTS 2.0（纯克隆 0.18s 首音）{capabilities && !capabilities.engines.breeze_tts2.ready ? " · 未安装" : ""}
                </option>
                <option value="voxcpm2">
                  VoxCPM2（6 步极速流式 · 48kHz）{capabilities && !capabilities.engines.voxcpm2.ready ? " · 未安装" : ""}
                </option>
              </select>
              <small>
                {effectiveEngine === "breeze_tts2"
                  ? "单分支 cfg=1.0 纯克隆，原生流式免编译且支持 [笑]/[叹气]；ASR 跑在 CPU 零显存争抢。"
                  : "复用托管 VoxCPM2 与 Prompt Cache，显存占用更低，推荐 5–6 步流式。"}
              </small>
            </label>

            {effectiveEngine === "voxcpm2" && ttsEnabled && (
              <label className="realtimeField">
                <span>VoxCPM2 实时推理步数（{voxcpmSteps} 步）</span>
                <input
                  type="range"
                  min={4}
                  max={10}
                  step={1}
                  value={voxcpmSteps}
                  onChange={(event) => setVoxcpmSteps(Number(event.target.value))}
                />
                <small>推荐 5–6 步确保 RTF 明显小于 1.0 且流畅不断流。</small>
              </label>
            )}

            <label className="realtimeField">
              <div className="realtimeFieldRow">
                <span>回答音色</span>
                {ttsEnabled && voiceWarmupState !== "idle" && (
                  <span className={`realtimeWarmupTag ${voiceWarmupState}`}>
                    {voiceWarmupState === "warming" ? <Loader2 className="spin" size={11} /> : <Zap size={11} />}
                    {voiceWarmupNote}
                  </span>
                )}
              </div>
              <select value={voiceId} onChange={(event) => setVoiceId(event.target.value)} disabled={!ttsEnabled}>
                <option value="">{effectiveEngine === "breeze_tts2" ? "Breeze 默认音色" : "VoxCPM2 默认音色"}</option>
                {compatibleVoices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name}</option>)}
              </select>
              {ttsEnabled && !activeVoice && (
                <small>
                  {effectiveEngine === "breeze_tts2"
                    ? "Breeze 纯克隆仅列出含参考原文的角色（可在音色库一键识别）。"
                    : "VoxCPM2 支持可控克隆与极致克隆全部音色。"}
                </small>
              )}
            </label>

            <label className="realtimeSwitch">
              <input type="checkbox" checked={ttsEnabled} onChange={(event) => setTtsEnabled(event.target.checked)} />
              <span><Volume2 size={15} /> 开启实时流式语音回复</span>
            </label>

            {effectiveEngine === "breeze_tts2" && ttsEnabled && (
              <label className="realtimeSwitch" title="利用 Breeze 原生 TATA 声学上下文续接上一句的音色、语速与情绪起伏">
                <input
                  type="checkbox"
                  checked={prosodyContinuation}
                  onChange={(event) => setProsodyContinuation(event.target.checked)}
                />
                <span><Sparkles size={15} /> 跨句声学续接（音色/语气连贯）</span>
              </label>
            )}
          </div>

          <div className="siriSettingsGroup">
            <span className="siriGroupTitle"><Mic size={13} /> 麦克风与语义停顿</span>

            <div className="realtimeField">
              <div className="realtimeFieldRow">
                <span>麦克风设备</span>
                <button
                  type="button"
                  className="realtimeMiniLink"
                  onClick={() => void refreshMicDevices()}
                  title="刷新麦克风列表"
                >
                  <RefreshCw size={11} /> 刷新
                </button>
              </div>
              <select
                value={selectedMicId}
                onChange={(event) => void handleSelectMicDevice(event.target.value)}
                aria-label="选择麦克风设备"
              >
                <option value="">系统默认麦克风</option>
                {micDevices.map((device, index) => (
                  <option key={device.deviceId || `mic-${index}`} value={device.deviceId}>
                    {device.label || `麦克风设备 ${index + 1}`}
                  </option>
                ))}
              </select>
              <div className="realtimeLevelMeterWrap" aria-label={`当前麦克风音量 ${micLevel}%`}>
                <div className="realtimeLevelMeter">
                  <div
                    className={`realtimeLevelFill ${vadSpeaking ? "speaking" : ""} ${microphoneActive ? "active" : ""}`}
                    style={{ width: `${microphoneActive ? Math.max(2, micLevel) : 0}%` }}
                  />
                </div>
                <span className="realtimeLevelValue">{microphoneActive ? `${micLevel}%` : "未开麦"}</span>
              </div>
            </div>

            {outputDevices.length > 0 && (
              <label className="realtimeField">
                <span>音频输出设备（耳机 / 音箱）</span>
                <select
                  value={selectedOutputId}
                  onChange={(event) => setSelectedOutputId(event.target.value)}
                  aria-label="选择音频输出设备"
                >
                  <option value="">系统默认输出</option>
                  {outputDevices.map((device, index) => (
                    <option key={device.deviceId || `out-${index}`} value={device.deviceId}>
                      {device.label || `扬声器设备 ${index + 1}`}
                    </option>
                  ))}
                </select>
                <small>切换为耳机输出可从源头消除外放回声，提升打断灵敏度。</small>
              </label>
            )}

            <div className="realtimeField">
              <span>拾音模式</span>
              <div className="realtimeSegmented" role="radiogroup" aria-label="拾音模式">
                <button
                  type="button"
                  className={micMode === "vad" ? "active" : ""}
                  onClick={() => setMicMode("vad")}
                >
                  自由麦 · 自动停顿
                </button>
                <button
                  type="button"
                  className={micMode === "ptt" ? "active" : ""}
                  onClick={() => setMicMode("ptt")}
                >
                  按键通话 · Space
                </button>
              </div>
            </div>

            {micMode === "vad" && (
              <>
                <div className="realtimeField">
                  <span>防回声与打断策略</span>
                  <div className="realtimeSegmented" role="radiogroup" aria-label="防回声与打断策略">
                    <button
                      type="button"
                      className={echoGuardMode === "smart_duck" ? "active" : ""}
                      onClick={() => setEchoGuardMode("smart_duck")}
                    >
                      智能压音插言（推荐）
                    </button>
                    <button
                      type="button"
                      className={echoGuardMode === "half_duplex" ? "active" : ""}
                      onClick={() => setEchoGuardMode("half_duplex")}
                    >
                      外放强防回声（禁插言）
                    </button>
                  </div>
                  <small>
                    {echoGuardMode === "smart_duck"
                      ? "检测到说话先压低 AI 音量约 17 dB 验证是否回声：若是回声则平滑恢复不断字，确认真人插言则立刻切停并接管（已修复 AEC3 与关闭 AGC）。"
                      : "高延迟外放或远程桌面兜底方案：AI 回答期间暂停送麦并留 0.4s 缓冲，点击光球或红钮可随时打断。"}
                  </small>
                </div>

                <label className="realtimeField">
                  <div className="realtimeFieldRow">
                    <span><Gauge size={13} /> VAD 触发灵敏度</span>
                    <span className="realtimeWarmupTag idle">
                      {vadThreshold.toFixed(2)} · {vadThreshold <= 0.4 ? "高灵敏" : vadThreshold >= 0.65 ? "抗噪防误触" : "均衡"}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={0.85}
                    step={0.05}
                    value={vadThreshold}
                    onChange={(event) => setVadThreshold(Number(event.target.value))}
                  />
                  <small>数值越低越容易触发；环境吵时请往右调高。</small>
                </label>
              </>
            )}

            <div className="siriCapabilitiesRow">
              <span className="siriCapTag"><Cpu size={12} /> {serverAsrBackend === "sherpa_onnx" ? "sherpa-onnx 流式" : "SenseVoice CPU"}</span>
              {aecActive && <span className="siriCapTag active"><ShieldCheck size={12} /> AEC3 回声消除</span>}
              {serverTurnDetector === "smart-turn-v3" ? (
                <span className="siriCapTag active"><Activity size={12} /> Smart Turn v3</span>
              ) : (
                <button
                  type="button"
                  className="realtimeDockAction"
                  onClick={() => void handleDownloadSmartTurn()}
                  disabled={smartTurnDownloading}
                >
                  {smartTurnDownloading ? <Loader2 className="spin" size={12} /> : <Download size={12} />}
                  <span>{smartTurnDownloading ? "正在下载…" : "启用 Smart Turn v3 (8MB)"}</span>
                </button>
              )}
            </div>
          </div>

          <div className="siriSettingsGroup">
            <span className="siriGroupTitle"><Sparkles size={13} /> 对话人设</span>
            <div className="realtimeField">
              <div className="realtimeFieldRow">
                <span>预设风格</span>
                <button
                  type="button"
                  className="realtimeMiniLink"
                  onClick={() => setPromptExpanded((open) => !open)}
                >
                  {promptExpanded ? "收起提示词" : "自定义提示词"}
                </button>
              </div>
              <div className="realtimePresetChips">
                {PERSONA_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={systemPrompt.trim() === preset.prompt.trim() ? "active" : ""}
                    onClick={() => setSystemPrompt(preset.prompt)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {promptExpanded && (
                <textarea
                  className="realtimePromptInput"
                  rows={3}
                  value={systemPrompt}
                  onChange={(event) => setSystemPrompt(event.target.value)}
                  placeholder="输入实时语音助手的系统提示词…"
                />
              )}
            </div>
          </div>

          <div className="siriSettingsGroup">
            <span className="siriGroupTitle"><Zap size={13} /> 全局 LLM 连接</span>
            <div className="realtimeField">
              <div className="realtimeFieldRow">
                <span>接口地址（OpenAI 兼容）</span>
                <button
                  type="button"
                  className="realtimeMiniLink"
                  onClick={() => void handleTestLlm()}
                  disabled={llmTestState.status === "testing"}
                >
                  {llmTestState.status === "testing" ? <Loader2 className="spin" size={11} /> : <Zap size={11} />}
                  {llmTestState.status === "testing" ? "测速中…" : "测试连通"}
                </button>
              </div>
              <input value={llmBaseUrl} onChange={(event) => setLlmBaseUrl(event.target.value)} placeholder="http://127.0.0.1:11434/v1" />
              {llmTestState.note && (
                <small className={`realtimeLlmNote ${llmTestState.status}`}>{llmTestState.note}</small>
              )}
            </div>
            <label className="realtimeField">
              <span>模型名称</span>
              <input value={llmModel} onChange={(event) => setLlmModel(event.target.value)} placeholder="例如 qwen3:4b / deepseek-chat" />
            </label>
            <label className="realtimeField">
              <span><KeyRound size={13} /> API Key（全局加密保存）</span>
              <input type="password" autoComplete="off" value={llmApiKey} onChange={(event) => setLlmApiKey(event.target.value)} placeholder="本地服务可留空" />
            </label>
          </div>

          <div className="siriSettingsGroup">
            <div className={`realtimeConnection ${statusClass}`}>
              {connectionState === "ready" ? <Wifi size={15} /> : connectionState === "connecting" ? <Loader2 className="spin" size={15} /> : <WifiOff size={15} />}
              <span>{connectionState === "ready" ? "实时会话已连接" : connectionState === "connecting" ? "正在连接…" : "会话待命"}</span>
            </div>
            <div className="siriDrawerSessionActions">
              <button
                type="button"
                className="secondaryAction realtimeConnectButton"
                onClick={() => void connect()}
                disabled={!settingsReady || connectionState === "connecting" || (ttsEnabled && runtimeState !== "ready")}
              >
                {connectionState === "ready" ? <Wifi size={15} /> : <Radio size={15} />}
                <span>{connectionState === "ready" ? "重新应用设置" : "连接会话"}</span>
              </button>
              {connectionState !== "offline" && (
                <button type="button" className="realtimeDisconnect" onClick={disconnect}>
                  断开会话
                </button>
              )}
              {runtimeState !== "idle" && onReleaseRuntime && (
                <button
                  type="button"
                  className="realtimeDisconnect"
                  onClick={() => {
                    onReleaseRuntime();
                    setActiveDrawer("none");
                  }}
                >
                  <Pause size={13} />
                  <span>释放本地显存</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </aside>
    </section>
  );
}
