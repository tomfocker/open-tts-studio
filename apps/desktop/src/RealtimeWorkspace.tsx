import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot,
  CircleAlert,
  Cpu,
  Download,
  Gauge,
  KeyRound,
  Loader2,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  Volume2,
  Wifi,
  WifiOff,
  Zap
} from "lucide-react";

import {
  downloadRealtimeSmartTurn,
  fetchRealtimeCapabilities,
  fetchVoices,
  getApiBase,
  testRealtimeLlm,
  warmupRealtimeVoice,
  type RealtimeCapabilities,
  type RealtimeEngineId
} from "./api";
import type { GlobalLlmSettings, VoiceInfo } from "./types";
import { downsamplePcm16AntiAliased, RealtimeAecAudioPlayer } from "./utils/realtimeAudio";
import "./realtime-workspace.css";

type ConnectionState = "offline" | "connecting" | "ready" | "error";
type ChatRole = "user" | "assistant" | "system";
type RealtimeRuntimeState = "idle" | "reserving" | "ready" | "error";
type MicMode = "vad" | "ptt";

type RealtimeWorkspaceProps = {
  runtimeState?: RealtimeRuntimeState;
  runtimeMessage?: string;
  preferredEngine?: RealtimeEngineId;
  resolvedEngine?: "breeze_tts2" | "voxcpm2";
  onSelectEngine?: (engine: RealtimeEngineId) => void;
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

export function RealtimeWorkspace({
  runtimeState = "ready",
  runtimeMessage = "",
  preferredEngine = "auto",
  resolvedEngine = "breeze_tts2",
  onSelectEngine
}: RealtimeWorkspaceProps) {
  const [connectionState, setConnectionState] = useState<ConnectionState>("offline");
  const [statusText, setStatusText] = useState("正在恢复上次的实时会话设置…");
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
  const [vadThreshold, setVadThreshold] = useState<number>(() => {
    const raw = Number(window.localStorage.getItem("opentts-realtime-vad-threshold"));
    return Number.isFinite(raw) && raw >= 0.25 && raw <= 0.85 ? raw : 0.5;
  });
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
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
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [aecActive, setAecActive] = useState(false);
  const [capabilities, setCapabilities] = useState<RealtimeCapabilities | null>(null);
  const [serverTurnDetector, setServerTurnDetector] = useState<string>("silero-silence");
  const [serverAsrBackend, setServerAsrBackend] = useState<string>("sensevoice_cpu");
  const [activeServerEngine, setActiveServerEngine] = useState<string>(resolvedEngine);
  const [lastMetrics, setLastMetrics] = useState<TurnMetrics | null>(null);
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
  const selectedMicIdRef = useRef(selectedMicId);
  const pttHoldingRef = useRef(false);
  const micModeRef = useRef<MicMode>(micMode);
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
    micModeRef.current = micMode;
    window.localStorage.setItem("opentts-realtime-mic-mode", micMode);
  }, [micMode]);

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

  const refreshMicDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const inputs = list.filter((device) => device.kind === "audioinput");
      setMicDevices(inputs);
      setSelectedMicId((current) => {
        if (!current) return "";
        return inputs.some((device) => device.deviceId === current) ? current : "";
      });
    } catch {
      // Permission not yet granted or environment does not expose device list.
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
    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }, [messages, partialTranscript]);

  useEffect(() => {
    const legacyBridge = window.desktopRealtimeSettings;
    const llmBridge = window.desktopLlmSettings;
    if (!legacyBridge && !llmBridge) {
      setStatusText("填写本地或云端 LLM 后连接。");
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
        setStatusText(global.baseUrl && global.model
          ? "已恢复上次的模型配置，点击麦克风即可开聊。"
          : "填写本地或云端 LLM 后连接。"
        );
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
        setStatusText(settings.baseUrl && settings.model ? "全局 LLM 设置已更新。" : "填写本地或云端 LLM 后连接。");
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
    return playerRef.current?.stop() ?? 0;
  }, []);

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
    smart_turn_enabled: true,
    vad_threshold: vadThreshold
  }), [llmApiKey, llmBaseUrl, llmModel, preferredEngine, systemPrompt, ttsBackend, ttsEnabled, vadThreshold, voiceId, voxcpmSteps]);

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
    setConnectionState("offline");
    setVadSpeaking(false);
    setPartialTranscript("");
    setSending(false);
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
      setStatusText("请先填写 OpenAI 兼容 LLM 地址和模型名。");
      return false;
    }
    if (ttsEnabled && runtimeState !== "ready") {
      setConnectionState(runtimeState === "error" ? "error" : "offline");
      setStatusText(runtimeMessage || (runtimeState === "reserving"
        ? "正在预热实时流式语音模型与 CPU 零显存 ASR，请稍候。"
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
        socket.send(JSON.stringify(sessionPayload()));
        clearHeartbeat();
        heartbeatTimerRef.current = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping" }));
          }
        }, 25_000);
        setConnectionState("ready");
        setStatusText("已连接，等待你说话或输入文字。");
        settle(true);
      };
      socket.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          const sampleRate = (socket as WebSocket & { __openTtsSampleRate?: number }).__openTtsSampleRate ?? 24_000;
          void playerRef.current?.pushPcm16(event.data, sampleRate).catch(() => {
            setPlaybackError("系统阻止了音频播放；请再点击一次麦克风或发送按钮后重试。");
            setStatusText("音频播放初始化失败，文字回复仍可使用。");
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
            setStatusText(`文字对话可用；麦克风暂不可用：${String(payload.vad_error)}`);
          }
          return;
        }
        if (type === "session.ready") {
          const engine = String(payload.tts_engine || effectiveEngine);
          setActiveServerEngine(engine);
          if (typeof payload.asr_backend === "string") setServerAsrBackend(payload.asr_backend);
          if (typeof payload.turn_detector === "string") setServerTurnDetector(payload.turn_detector);
          const engineLabel = engine === "breeze_tts2"
            ? "Breeze TTS 2.0 纯克隆流式"
            : engine === "voxcpm2"
              ? `VoxCPM2 ${String(payload.voxcpm_steps ?? voxcpmSteps)}步流式`
              : "流式语音";
          setStatusText(Boolean(payload.tts_enabled)
            ? `会话已就绪（${engineLabel}），首句即刻起播，回答时开口可软打断。`
            : "会话已就绪，当前仅输出文字。");
          return;
        }
        if (type === "vad") {
          const speaking = Boolean(payload.speaking);
          setVadSpeaking(speaking);
          const transition = String(payload.transition || "");
          if (transition === "speech_start") {
            setPartialTranscript("");
            setStatusText("正在聆听…");
          }
          if (transition === "speech_end") {
            setStatusText("停顿已确认，正在用 CPU 实时识别语音…");
          }
          return;
        }
        if (type === "asr.started") {
          setSending(true);
          const backend = String(payload.backend || serverAsrBackend);
          setStatusText(backend === "sherpa_onnx" ? "正在完成流式识别…" : "正在用 CPU 零显存 SenseVoice 识别语音…");
          return;
        }
        if (type === "asr.partial") {
          setPartialTranscript(String(payload.text || ""));
          return;
        }
        if (type === "asr.empty") {
          setPartialTranscript("");
          setSending(false);
          setStatusText("未检测到清晰语音，继续聆听…");
          return;
        }
        if (type === "asr.completed") {
          const text = String(payload.text || "");
          setPartialTranscript("");
          if (text) appendMessage({ id: `user-${Date.now()}`, role: "user", text });
          setStatusText("识别完成，正在流式生成回复与首句语音…");
          return;
        }
        if (type === "assistant.started") {
          const turnId = String(payload.turn_id || crypto.randomUUID());
          playerRef.current?.beginTurn();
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
        if (type === "assistant.audio.generating") {
          setStatusText("正在边生成边合成语音…");
          return;
        }
        if (type === "assistant.audio.preparing") {
          setStatusText(String(payload.message || "正在准备实时流式语音…"));
          return;
        }
        if (type === "assistant.audio.start") {
          const sampleRate = Number(payload.sample_rate) || 24_000;
          playerRef.current?.beginSegment(String(payload.audio_id || crypto.randomUUID()));
          (socket as WebSocket & { __openTtsSampleRate?: number }).__openTtsSampleRate = sampleRate;
          setPlaybackError(null);
          setStatusText("正在流式播放，开口即可随时软打断。");
          return;
        }
        if (type === "assistant.audio.completed") {
          void playerRef.current?.flushPending().catch(() => {
            setPlaybackError("系统阻止了音频播放；请再点击一次麦克风或发送按钮后重试。");
            setStatusText("音频播放初始化失败，文字回复仍可使用。");
          });
          return;
        }
        if (type === "assistant.audio.error") {
          setStatusText(`本句语音未能生成：${String(payload.message || "TTS 返回了错误")}；文字回复仍可继续。`);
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
          setSending(false);
          setStatusText(Boolean(payload.interrupted) ? "已软打断，模型保持热驻留，可立刻继续对话。" : "本轮对话完成。");
          return;
        }
        if (type === "interrupt.ack") {
          stopPlayback();
          setStatusText("已软打断播放，正在切换到你的新输入。");
          return;
        }
        if (type === "turn.dropped") {
          setStatusText(String(payload.message || "排队输入过多，已丢弃最早的一条输入。"));
          return;
        }
        if (type === "asr.error" || type === "assistant.error" || type === "error") {
          setSending(false);
          setPartialTranscript("");
          setConnectionState(type === "error" ? "error" : "ready");
          setStatusText(String(payload.message || "实时会话发生错误。"));
        }
      };
      socket.onerror = () => {
        clearHeartbeat();
        setConnectionState("error");
        setStatusText("无法连接本地实时后端，请确认 OpenTTS 后端在线。");
        settle(false);
      };
      socket.onclose = () => {
        clearHeartbeat();
        if (socketRef.current === socket) socketRef.current = null;
        setMicrophoneActive(false);
        setVadSpeaking(false);
        setPartialTranscript("");
        setSending(false);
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
    serverAsrBackend,
    sessionPayload,
    stopPlayback,
    ttsEnabled,
    voxcpmSteps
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
    micLevelSmoothRef.current = 0;
    setMicLevel(0);
    setMicrophoneActive(false);
    setVadSpeaking(false);
    setPartialTranscript("");
  }, []);

  const openMicrophoneStream = useCallback(async (overrideDeviceId?: string) => {
    void activatePlayback().catch(() => {
      setPlaybackError("无法激活系统音频输出；请检查应用音量和默认播放设备。");
    });
    const connected = await connect();
    if (!connected) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatusText("当前运行环境不支持麦克风采集。仍可使用文字对话。");
      return;
    }
    try {
      const wantedId = overrideDeviceId !== undefined ? overrideDeviceId : selectedMicIdRef.current;
      const audioConstraints: MediaTrackConstraints = {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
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
          for (let i = 0; i < samples.length; i += 1) {
            sumSq += samples[i] * samples[i];
          }
          const rms = Math.sqrt(sumSq / samples.length);
          const db = 20 * Math.log10(Math.max(rms, 1e-5));
          const normalized = Math.max(0, Math.min(100, ((db + 58) / 48) * 100));
          micLevelSmoothRef.current = micLevelSmoothRef.current * 0.65 + normalized * 0.35;
          const now = performance.now();
          if (now - micLevelTickRef.current >= 55) {
            micLevelTickRef.current = now;
            setMicLevel(Math.round(micLevelSmoothRef.current));
          }
        }
        const socket = socketRef.current;
        if (socket?.readyState !== WebSocket.OPEN) return;
        if (micModeRef.current === "ptt" && !pttHoldingRef.current) return;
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
      setStatusText(micModeRef.current === "ptt"
        ? "按键通话已开启：按住空格键或下方话筒按钮说话，松开立刻发送。"
        : "自由麦已开启：已启用 AEC3 回声消除，停顿自动识别，回答时开口可随时软打断。");
    } catch (error) {
      await stopMicrophone();
      setStatusText(error instanceof Error ? `无法启用麦克风：${error.message}` : "无法启用麦克风，请检查系统权限。");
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
    setStatusText("正在下载 Pipecat Smart Turn v3 语义停顿模型（约 8 MB）…");
    try {
      const result = await downloadRealtimeSmartTurn();
      const refreshed = await fetchRealtimeCapabilities().catch(() => null);
      if (refreshed) setCapabilities(refreshed);
      if (result.available) {
        setServerTurnDetector("smart-turn-v3");
        configureOpenSession();
        setStatusText("Smart Turn v3 已就绪（约 250ms 快速确认停顿，思考停顿不抢话）。");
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
      setVoiceWarmupNote("正在预热音色缓存…");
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
                ? "音色热缓存命中（首句即播）"
                : `音色已预热（${Math.round(res.elapsed_ms ?? 0)}ms）`
            );
          } else {
            setVoiceWarmupState("idle");
            setVoiceWarmupNote("");
          }
        })
        .catch(() => {
          if (cancelled) return;
          setVoiceWarmupState("error");
          setVoiceWarmupNote("音色预热跳过（将在首句自动编码）");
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
    setStatusText("按键通话中…松开立刻识别并回答");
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
      setStatusText("已松开，正在 0 尾延迟识别…");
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
    setStatusText("正在流式生成回复与首句语音…");
  }, [activatePlayback, appendMessage, connect, draft, sending, stopPlayback]);

  const requestInterrupt = useCallback(() => {
    const playedMs = stopPlayback();
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "interrupt", played_ms: playedMs }));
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
    setStatusText("已清除本次会话上下文。");
  }, [stopPlayback]);

  useEffect(() => {
    void fetchVoices()
      .then((items) => setAllVoices(items))
      .catch(() => setAllVoices([]));
  }, []);

  useEffect(() => {
    configureOpenSession();
  }, [configureOpenSession]);

  useEffect(() => () => {
    void stopMicrophone();
    disconnect();
    void playerRef.current?.dispose();
  }, [disconnect, stopMicrophone]);

  const activeVoice = compatibleVoices.find((voice) => voice.id === voiceId);
  const statusClass = connectionState === "ready"
    ? "ready"
    : connectionState === "connecting"
      ? "connecting"
      : connectionState === "error"
        ? "error"
        : "offline";
  const engineDisplayName = !ttsEnabled
    ? "纯文字回复"
    : activeServerEngine === "breeze_tts2"
      ? "Breeze TTS 2.0 · 纯克隆"
      : `VoxCPM2 · ${voxcpmSteps}步流式`;
  const runtimeStatusLabel = runtimeState === "ready"
    ? "GPU 语音 + CPU ASR 已就绪"
    : runtimeState === "reserving"
      ? "正在预热实时模型…"
      : runtimeState === "error"
        ? "实时预热失败"
        : "待预热";
  const turnDetectorLabel = serverTurnDetector === "smart-turn-v3" ? "Smart Turn v3" : "Silero VAD";
  const asrLabel = serverAsrBackend === "sherpa_onnx" ? "sherpa-onnx 流式" : "SenseVoice CPU";

  return (
    <section className="realtimeWorkspace" aria-label="实时语音交互">
      <aside className="realtimeSettingsPanel">
        <div className="realtimePanelHeading">
          <div className="realtimeIcon"><Radio size={18} strokeWidth={2} /></div>
          <div><span>实时语音交互</span><strong>Realtime Voice v2</strong></div>
        </div>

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
              : "复用托管 VoxCPM2 与 Prompt Cache，默认 6 步流式兼顾速度与音质。"}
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

        <div className="realtimeField">
          <div className="realtimeFieldRow">
            <span><Mic size={13} /> 麦克风设备</span>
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
            <small>数值越低越容易触发；环境吵或外放易误打断时请往右调高。</small>
          </label>
        )}

        <div className="realtimeField">
          <div className="realtimeFieldRow">
            <span><Sparkles size={13} /> 对话人设</span>
            <button
              type="button"
              className="realtimeMiniLink"
              onClick={() => setPromptExpanded((open) => !open)}
            >
              {promptExpanded ? "收起提示词" : "自定义"}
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

        <div className="realtimeField">
          <div className="realtimeFieldRow">
            <span>全局 LLM 地址</span>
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
          <span>全局 LLM 模型</span>
          <input value={llmModel} onChange={(event) => setLlmModel(event.target.value)} placeholder="例如 qwen3:4b / deepseek-chat" />
        </label>
        <label className="realtimeField">
          <span><KeyRound size={13} /> API Key（全局加密保存）</span>
          <input type="password" autoComplete="off" value={llmApiKey} onChange={(event) => setLlmApiKey(event.target.value)} placeholder="本地服务可留空" />
        </label>

        <label className="realtimeSwitch">
          <input type="checkbox" checked={ttsEnabled} onChange={(event) => setTtsEnabled(event.target.checked)} />
          <span><Volume2 size={15} /> 开启实时流式语音回复</span>
        </label>

        <div className={`realtimeConnection ${statusClass}`}>
          {connectionState === "ready" ? <Wifi size={16} /> : connectionState === "connecting" ? <Loader2 className="spin" size={16} /> : <WifiOff size={16} />}
          <span>{connectionState === "ready" ? "实时后端已连接" : connectionState === "connecting" ? "正在连接" : "尚未连接"}</span>
        </div>
        <button
          type="button"
          className="secondaryAction realtimeConnectButton"
          onClick={() => void connect()}
          disabled={!settingsReady || connectionState === "connecting" || (ttsEnabled && runtimeState === "reserving")}
        >
          {connectionState === "ready" ? <Wifi size={16} /> : <Radio size={16} />}
          <span>{connectionState === "ready" ? "重新应用会话设置" : "连接实时后端"}</span>
        </button>
        {connectionState !== "offline" && <button type="button" className="realtimeDisconnect" onClick={disconnect}>断开会话</button>}
      </aside>

      <main className="realtimeConversationPanel">
        <header className="realtimeConversationHeader">
          <div>
            <span className={`realtimeLiveDot ${microphoneActive ? "active" : ""}`} />
            <strong>
              {microphoneActive
                ? (pttHolding ? "按键通话中…" : vadSpeaking ? "正在聆听" : micMode === "ptt" ? "按键通话待命（按住 Space）" : "自由麦聆听中")
                : "实时对话待命"}
            </strong>
            <small>
              {activeVoice
                ? `使用「${activeVoice.name}」回答`
                : ttsEnabled
                  ? `使用 ${effectiveEngine === "breeze_tts2" ? "Breeze 默认音色" : "VoxCPM2 默认音色"}回答`
                  : "当前只输出文字"}
            </small>
          </div>
          <div className="realtimeHeaderActions">
            {microphoneActive && (
              <button
                type="button"
                className="realtimeIconButton"
                title="关闭麦克风"
                aria-label="关闭麦克风"
                onClick={() => void stopMicrophone()}
              >
                <MicOff size={15} />
              </button>
            )}
            {sending && (
              <button
                type="button"
                className="realtimeIconButton stop"
                title="软打断当前回答（保留热驻留模型）"
                aria-label="停止当前回答"
                onClick={requestInterrupt}
              >
                <Square size={15} fill="currentColor" />
              </button>
            )}
            <button type="button" className="realtimeIconButton" title="清除会话" aria-label="清除会话" onClick={clearConversation}>
              <Trash2 size={16} />
            </button>
          </div>
        </header>

        <div className="realtimeStatus" role={connectionState === "error" ? "alert" : "status"} aria-live={connectionState === "error" ? "assertive" : "polite"}>
          {connectionState === "error" ? <CircleAlert size={16} /> : <Radio size={16} />}
          <span>{statusText}</span>
        </div>

        <div className="realtimeActivityDock" aria-label="实时会话状态">
          <span className="active"><Radio size={13} /> {engineDisplayName}</span>
          <span className={runtimeState === "ready" ? "active" : runtimeState === "reserving" ? "busy" : runtimeState === "error" ? "error" : ""}>
            <Cpu size={13} /> {runtimeStatusLabel}
          </span>
          <span><Mic size={13} /> {asrLabel}</span>
          {serverTurnDetector === "smart-turn-v3" ? (
            <span className="active"><Activity size={13} /> {turnDetectorLabel}</span>
          ) : (
            <button
              type="button"
              className="realtimeDockAction"
              onClick={() => void handleDownloadSmartTurn()}
              disabled={smartTurnDownloading}
              title="下载 8 MB 本地 ONNX 模型，启用语义停顿防抢话"
            >
              {smartTurnDownloading ? <Loader2 className="spin" size={12} /> : <Download size={12} />}
              <span>{smartTurnDownloading ? "正在下载 Smart Turn v3…" : "启用 Smart Turn v3 (8MB)"}</span>
            </button>
          )}
          {aecActive && <span className="active"><ShieldCheck size={13} /> AEC3 回声消除</span>}
          {playbackError && <span className="error"><CircleAlert size={13} /> {playbackError}</span>}
        </div>

        {lastMetrics && (
          <div className="realtimeMetricsStrip" aria-label="上轮延迟指标">
            <span><Activity size={13} /> 上轮遥测</span>
            {lastMetrics.totalFirstAudioMs != null && <strong>首音 {Math.round(lastMetrics.totalFirstAudioMs)}ms</strong>}
            {lastMetrics.ttsTtfaMs != null && <span>TTS 首包 {Math.round(lastMetrics.ttsTtfaMs)}ms</span>}
            {lastMetrics.ttsRtf != null && (
              <span className={lastMetrics.ttsRtf < 1 ? "good" : "warn"}>
                RTF {lastMetrics.ttsRtf.toFixed(2)}
              </span>
            )}
            {lastMetrics.llmTtftMs != null && <span>LLM 首字 {Math.round(lastMetrics.llmTtftMs)}ms</span>}
            {lastMetrics.asrMs != null && <span>ASR {Math.round(lastMetrics.asrMs)}ms</span>}
            {lastMetrics.vadTailMs != null && <span>停顿 {Math.round(lastMetrics.vadTailMs)}ms</span>}
          </div>
        )}

        <div ref={messageListRef} className="realtimeMessageList" role="log" aria-live="polite" aria-relevant="additions text" aria-atomic="false">
          {!messages.length && !partialTranscript && (
            <div className="realtimeEmptyState">
              <button
                type="button"
                className="realtimeEmptyStart"
                onClick={() => void startMicrophone()}
                disabled={!settingsReady || connectionState === "connecting" || (ttsEnabled && runtimeState === "reserving")}
                aria-label="开启麦克风并开始实时对话"
              >
                <Mic size={25} strokeWidth={1.8} />
                <span>{connectionState === "connecting" ? "正在连接…" : "开启麦克风"}</span>
              </button>
              <h2>实时语音已就绪</h2>
              <p>
                GPU 专注流式发声、CPU 零显存实时识别、Electron 内置 WebRTC AEC3 防外放回声；支持首句即播与步间软打断。
              </p>
            </div>
          )}
          {messages.map((message) => (
            <article key={message.id} className={`realtimeMessage ${message.role}`}>
              <span className="realtimeMessageAvatar">
                {message.role === "user" ? <UserRound size={16} /> : message.role === "assistant" ? <Bot size={16} /> : <Radio size={16} />}
              </span>
              <div>
                <strong>{message.role === "user" ? "你" : message.role === "assistant" ? "助手" : "系统"}</strong>
                <p>{message.text || (message.pending ? "正在思考…" : "")}</p>
              </div>
            </article>
          ))}
          {partialTranscript && (
            <article className="realtimeMessage user partial">
              <span className="realtimeMessageAvatar"><Mic size={16} /></span>
              <div>
                <strong>正在识别…</strong>
                <p>{partialTranscript}</p>
              </div>
            </article>
          )}
        </div>

        <footer className="realtimeComposer">
          {microphoneActive && micMode === "ptt" ? (
            <button
              type="button"
              className={pttHolding ? "realtimeMicButton active pttHolding" : "realtimeMicButton active"}
              onMouseDown={beginPttTalk}
              onMouseUp={endPttTalk}
              onMouseLeave={endPttTalk}
              onTouchStart={beginPttTalk}
              onTouchEnd={endPttTalk}
              title="按住说话，松开立刻发送（也可按住空格键）"
              aria-label="按住说话"
            >
              <Mic size={20} />
            </button>
          ) : (
            <button
              type="button"
              className={microphoneActive ? "realtimeMicButton active" : "realtimeMicButton"}
              onClick={() => void startMicrophone()}
              aria-pressed={microphoneActive}
              title={microphoneActive ? "停止麦克风" : "开启麦克风"}
              disabled={!settingsReady || (ttsEnabled && runtimeState === "reserving")}
            >
              {microphoneActive ? <MicOff size={20} /> : <Mic size={20} />}
            </button>
          )}
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void sendText();
              }
            }}
            placeholder={microphoneActive && micMode === "ptt"
              ? "按住空格键说话，或直接输入文字 Enter 发送"
              : "输入一句想说的话，Enter 发送；Shift + Enter 换行"}
            disabled={!settingsReady}
          />
          <button
            type="button"
            className="primaryAction realtimeSendButton"
            onClick={() => void sendText()}
            disabled={!settingsReady || !draft.trim() || (ttsEnabled && runtimeState === "reserving")}
          >
            {sending ? <Loader2 className="spin" size={16} /> : <Send size={16} />}
            <span>发送</span>
          </button>
        </footer>
      </main>
    </section>
  );
}
