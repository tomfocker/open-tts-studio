import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  CircleAlert,
  Cloud,
  Copy,
  Download,
  History,
  Loader2,
  Mic,
  MicOff,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  Volume2,
  Wifi,
  WifiOff,
  X
} from "lucide-react";

import {
  deleteRealtimeSession,
  fetchDoubaoVoices,
  fetchRealtimeSessions,
  generateDoubaoRealtimeTurn,
  getApiBase,
  saveRealtimeSession,
  toAudioUrl,
  toRealtimeSessionExportUrl
} from "./api";
import { SiriVoiceOrb, type OrbAudioSample, type SiriOrbMode } from "./components/SiriVoiceOrb";
import type { DoubaoVoice, GlobalLlmSettings, RealtimeSessionRecord } from "./types";
import { downsamplePcm16AntiAliased, RealtimeAecAudioPlayer } from "./utils/realtimeAudio";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  audioUrl?: string;
  pending?: boolean;
  failed?: boolean;
  retryPrompt?: string;
};

type StoredRealtimeOptions = {
  voiceId?: string;
  speechRate?: number;
  pitch?: number;
  personaId?: string;
  customPrompt?: string;
  outputDeviceId?: string;
};

type DoubaoRealtimeWorkspaceProps = {
  onOpenLlmSettings?: () => void;
};

declare global {
  interface Window {
    desktopLlmSettings?: {
      load: () => Promise<GlobalLlmSettings>;
      save: (settings: GlobalLlmSettings) => Promise<unknown>;
    };
  }
}

const DEFAULT_SYSTEM_PROMPT =
  "你是 OpenTTS Studio 的实时中文语音助手。用自然、友好、简洁的口语直接回答。避免 Markdown、标题、列表符号、代码块、表情和括号说明。每次优先一到三句，需要补充时用短句说明；不要复述用户的问题。";

const CLOUD_PERSONA_PRESETS: Array<{ id: string; label: string; prompt: string }> = [
  { id: "natural", label: "自然闲聊", prompt: DEFAULT_SYSTEM_PROMPT },
  {
    id: "expressive",
    label: "活力搭档",
    prompt:
      "你是一位性格亲切、有幽默感的实时语音搭档。用日常口语一到三句直接回应，避免 Markdown 和列表，不要复述用户问题。"
  },
  {
    id: "english",
    label: "英语陪练",
    prompt:
      "You are a friendly real-time spoken English partner. Reply naturally in 1 to 3 concise conversational sentences without markdown or bullet lists."
  },
  {
    id: "concise",
    label: "极简问答",
    prompt:
      "你是高效实时语音助手。直接给出核心答案，控制在 1 到 2 句短口语内，不要 Markdown、编号或多余寒暄。"
  }
];

const DEFAULT_LLM_SETTINGS: GlobalLlmSettings = {
  enabled: true,
  baseUrl: "",
  model: "",
  apiKey: "",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  temperature: 0.7,
  maxTokens: 512
};

function loadStoredOptions(): StoredRealtimeOptions {
  try {
    return JSON.parse(window.localStorage.getItem("opentts-doubao-realtime-options") || "{}") as StoredRealtimeOptions;
  } catch {
    return {};
  }
}

function toRealtimeWsUrl(apiBase: string): string {
  const url = new URL(apiBase);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/v1/realtime";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function createCaptureWorkletUrl(): string {
  const source = `
    class OpenTtsCloudCaptureProcessor extends AudioWorkletProcessor {
      process(inputs) {
        const channel = inputs[0] && inputs[0][0];
        if (channel && channel.length) this.port.postMessage(channel.slice(0));
        return true;
      }
    }
    registerProcessor("open-tts-cloud-capture", OpenTtsCloudCaptureProcessor);
  `;
  return URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
}

export function DoubaoRealtimeWorkspace({ onOpenLlmSettings }: DoubaoRealtimeWorkspaceProps) {
  const storedOptions = useMemo(loadStoredOptions, []);
  const [llmSettings, setLlmSettings] = useState<GlobalLlmSettings>(DEFAULT_LLM_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(() => !window.desktopLlmSettings);
  const [voices, setVoices] = useState<DoubaoVoice[]>([]);
  const [voicesReady, setVoicesReady] = useState(false);
  const [voiceSearch, setVoiceSearch] = useState("");
  const [voiceId, setVoiceId] = useState(storedOptions.voiceId || "");
  const [speechRate, setSpeechRate] = useState(Number.isFinite(storedOptions.speechRate) ? Number(storedOptions.speechRate) : 0);
  const [pitch, setPitch] = useState(Number.isFinite(storedOptions.pitch) ? Number(storedOptions.pitch) : 0);
  const [personaId, setPersonaId] = useState(storedOptions.personaId || "natural");
  const [customPrompt, setCustomPrompt] = useState(storedOptions.customPrompt || "");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState("正在读取全局 LLM 与豆包音色…");
  const [error, setError] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Zero-VRAM WebSocket voice call state (CPU SenseVoice + Silero VAD + Doubao Cloud TTS)
  const [voiceCallState, setVoiceCallState] = useState<"idle" | "connecting" | "listening" | "speaking" | "thinking">("idle");
  const [partialAsr, setPartialAsr] = useState("");
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDeviceId, setOutputDeviceId] = useState(storedOptions.outputDeviceId || "");

  // Session archive state
  const [savedSessions, setSavedSessions] = useState<RealtimeSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [sessionSaving, setSessionSaving] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const workletUrlRef = useRef<string | null>(null);
  const aecPlayerRef = useRef<RealtimeAecAudioPlayer | null>(null);
  const micLevelRef = useRef(0);
  const activeWsAssistantIdRef = useRef<string | null>(null);

  const filteredVoices = useMemo(() => {
    const q = voiceSearch.trim().toLowerCase();
    if (!q) return voices;
    return voices.filter((v) =>
      [v.name, v.gender, v.age, v.language, ...(v.tags || [])]
        .filter(Boolean)
        .some((item) => item.toLowerCase().includes(q))
    );
  }, [voiceSearch, voices]);

  const selectedVoice = useMemo(
    () => voices.find((voice) => voice.style_id === voiceId) ?? voices[0] ?? null,
    [voiceId, voices]
  );

  const activePersona = useMemo(
    () => CLOUD_PERSONA_PRESETS.find((p) => p.id === personaId) ?? CLOUD_PERSONA_PRESETS[0],
    [personaId]
  );

  const effectiveSystemPrompt = customPrompt.trim() || activePersona.prompt || llmSettings.systemPrompt || DEFAULT_SYSTEM_PROMPT;
  const llmReady = Boolean(llmSettings.enabled && llmSettings.baseUrl.trim() && llmSettings.model.trim());
  const llmStateLabel = !settingsReady
    ? "读取中…"
    : !llmSettings.enabled
      ? "已停用"
      : llmReady
        ? llmSettings.model
        : "尚未配置";
  const llmStateDetail = llmReady
    ? llmSettings.baseUrl
    : !llmSettings.enabled
      ? "全局 LLM 已关闭，请在设置中启用"
      : "请先配置接口地址和模型名";

  const orbMode: SiriOrbMode = useMemo(() => {
    if (error && voiceCallState === "idle" && !sending) return "error";
    if (voiceCallState === "speaking" || Boolean(playingId)) return "assistant_speaking";
    if (voiceCallState === "thinking" || sending) return "thinking";
    if (voiceCallState === "listening") return "listening";
    if (voiceCallState === "connecting") return "prewarming";
    return "idle";
  }, [error, playingId, sending, voiceCallState]);

  const sampleOrbAudio = useCallback((): OrbAudioSample => {
    const player = aecPlayerRef.current;
    if (player && player.isActivelyPlaying()) {
      return { level: player.getOutputLevel(), bands: player.getOutputBands() };
    }
    if (playingId) {
      const t = performance.now() / 180;
      const lvl = 0.32 + 0.16 * Math.sin(t) + 0.1 * Math.cos(t * 1.7);
      return { level: lvl, bands: [lvl * 0.9, lvl, lvl * 0.85, lvl * 0.6] };
    }
    const mic = micLevelRef.current;
    return { level: mic, bands: [mic, mic * 0.8, mic * 0.5, mic * 0.3] };
  }, [playingId]);

  const loadLlmSettings = useCallback(async () => {
    try {
      const loaded = await window.desktopLlmSettings?.load();
      if (loaded) {
        setLlmSettings({ ...DEFAULT_LLM_SETTINGS, ...loaded });
        setError(null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? `无法读取全局 LLM 设置：${cause.message}` : "无法读取全局 LLM 设置。");
      setStatus("未能读取全局 LLM 设置，请在设置中心检查接口配置。");
    } finally {
      setSettingsReady(true);
    }
  }, []);

  const refreshOutputDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setOutputDevices(devices.filter((d) => d.kind === "audiooutput"));
    } catch {
      // Ignore permission errors before first capture.
    }
  }, []);

  const loadSavedSessions = useCallback(async () => {
    try {
      setSavedSessions(await fetchRealtimeSessions("cloud"));
    } catch {
      // Ignore when offline.
    }
  }, []);

  useEffect(() => {
    void loadLlmSettings();
    void refreshOutputDevices();
    void loadSavedSessions();
    const listener = () => void loadLlmSettings();
    window.addEventListener("opentts:llm-settings-changed", listener);
    return () => window.removeEventListener("opentts:llm-settings-changed", listener);
  }, [loadLlmSettings, loadSavedSessions, refreshOutputDevices]);

  useEffect(() => {
    void fetchDoubaoVoices()
      .then((items) => {
        setVoices(items);
        setVoiceId((current) => {
          const preferred = current || storedOptions.voiceId || "";
          return items.some((voice) => voice.style_id === preferred)
            ? preferred
            : items[0]?.style_id || "";
        });
      })
      .catch((cause) => {
        setError(cause instanceof Error ? cause.message : "无法加载豆包音色。");
      })
      .finally(() => setVoicesReady(true));
  }, [storedOptions.voiceId]);

  useEffect(() => {
    if (!settingsReady || !voicesReady || error) return;
    if (!voices.length) {
      setStatus("暂时没有可用的豆包音色，请先刷新账号与音色资源。");
      return;
    }
    setStatus(llmReady
      ? "云端零显存实时通道已就绪，可语音通话或直接输入对话。"
      : `豆包音色已就绪；请先${llmSettings.enabled ? "配置" : "启用"}全局 LLM。`
    );
  }, [error, llmReady, llmSettings.enabled, settingsReady, voices.length, voicesReady]);

  useEffect(() => {
    window.localStorage.setItem(
      "opentts-doubao-realtime-options",
      JSON.stringify({ voiceId, speechRate, pitch, personaId, customPrompt, outputDeviceId })
    );
  }, [customPrompt, outputDeviceId, personaId, pitch, speechRate, voiceId]);

  useEffect(() => {
    const audio = audioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (audio && typeof audio.setSinkId === "function" && outputDeviceId) {
      void audio.setSinkId(outputDeviceId).catch(() => undefined);
    }
    if (aecPlayerRef.current && outputDeviceId) {
      void aecPlayerRef.current.setSinkId(outputDeviceId);
    }
  }, [outputDeviceId]);

  const stopPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    aecPlayerRef.current?.stop();
    setPlayingId(null);
  }, []);

  const stopVoiceCall = useCallback(() => {
    micLevelRef.current = 0;
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (captureCtxRef.current) {
      void captureCtxRef.current.close().catch(() => undefined);
      captureCtxRef.current = null;
    }
    if (workletUrlRef.current) {
      URL.revokeObjectURL(workletUrlRef.current);
      workletUrlRef.current = null;
    }
    if (aecPlayerRef.current) {
      void aecPlayerRef.current.dispose();
      aecPlayerRef.current = null;
    }
    activeWsAssistantIdRef.current = null;
    setPartialAsr("");
    setVoiceCallState("idle");
  }, []);

  useEffect(() => () => {
    abortRef.current?.abort();
    stopVoiceCall();
  }, [stopVoiceCall]);

  const startVoiceCall = useCallback(async () => {
    if (voiceCallState !== "idle") {
      stopVoiceCall();
      setStatus("已结束零显存语音通话。");
      return;
    }
    if (!llmReady || !selectedVoice) {
      setError("请先配置全局 LLM 并选择豆包回答音色。");
      return;
    }
    stopPlayback();
    setError(null);
    setVoiceCallState("connecting");
    setStatus("正在连接零显存云端语音通道（CPU ASR + 豆包语音）…");

    try {
      const player = new RealtimeAecAudioPlayer();
      await player.activate();
      if (outputDeviceId) {
        await player.setSinkId(outputDeviceId);
      }
      aecPlayerRef.current = player;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false
        }
      });
      micStreamRef.current = stream;
      void refreshOutputDevices();

      const ws = new WebSocket(toRealtimeWsUrl(getApiBase()));
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      let currentSampleRate = 24000;
      let currentAudioId = "";

      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: "session.configure",
          llm_base_url: llmSettings.baseUrl,
          llm_model: llmSettings.model,
          llm_api_key: llmSettings.apiKey,
          system_prompt: effectiveSystemPrompt,
          temperature: llmSettings.temperature,
          max_tokens: llmSettings.maxTokens,
          tts_enabled: true,
          tts_engine: "doubao-web",
          voice_id: selectedVoice.style_id
        }));
      };

      ws.onmessage = async (event) => {
        if (event.data instanceof ArrayBuffer) {
          if (aecPlayerRef.current) {
            setVoiceCallState("speaking");
            void aecPlayerRef.current.pushPcm16(event.data, currentSampleRate).catch(() => undefined);
          }
          return;
        }
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          const type = String(msg.type || "");
          if (type === "session.ready") {
            setVoiceCallState("listening");
            setStatus("零显存云端语音通话已接通，直接说话即可（可随时打断）。");
            const captureCtx = new AudioContext();
            captureCtxRef.current = captureCtx;
            const workletUrl = createCaptureWorkletUrl();
            workletUrlRef.current = workletUrl;
            await captureCtx.audioWorklet.addModule(workletUrl);
            const src = captureCtx.createMediaStreamSource(stream);
            const node = new AudioWorkletNode(captureCtx, "open-tts-cloud-capture");
            node.port.onmessage = (portEvent) => {
              const samples = portEvent.data as Float32Array;
              if (!samples?.length) return;
              let sum = 0;
              for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
              micLevelRef.current = Math.min(1, Math.sqrt(sum / samples.length) * 4.2);
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(downsamplePcm16AntiAliased(samples, captureCtx.sampleRate));
              }
            };
            src.connect(node);
          } else if (type === "asr.partial") {
            setPartialAsr(String(msg.text || ""));
          } else if (type === "user.transcript") {
            const text = String(msg.text || "").trim();
            setPartialAsr("");
            if (text) {
              setMessages((cur) => [...cur, { id: `u-${crypto.randomUUID()}`, role: "user", text }]);
              setVoiceCallState("thinking");
            }
          } else if (type === "assistant.started") {
            const aid = `a-${crypto.randomUUID()}`;
            activeWsAssistantIdRef.current = aid;
            aecPlayerRef.current?.beginTurn();
            setMessages((cur) => [...cur, { id: aid, role: "assistant", text: "", pending: true }]);
            setVoiceCallState("thinking");
          } else if (type === "assistant.text.delta") {
            const delta = String(msg.delta || "");
            const aid = activeWsAssistantIdRef.current;
            if (aid && delta) {
              setMessages((cur) => cur.map((m) => (m.id === aid ? { ...m, text: m.text + delta } : m)));
            }
          } else if (type === "assistant.audio.start") {
            currentSampleRate = Number(msg.sample_rate) || 24000;
            currentAudioId = String(msg.audio_id || "cloud");
            aecPlayerRef.current?.beginSegment(currentAudioId);
            setVoiceCallState("speaking");
          } else if (type === "assistant.audio.completed") {
            void aecPlayerRef.current?.flushPending().catch(() => undefined);
          } else if (type === "assistant.completed") {
            const aid = activeWsAssistantIdRef.current;
            const fullText = String(msg.text || "");
            if (aid) {
              setMessages((cur) => cur.map((m) => (m.id === aid ? { ...m, text: fullText || m.text, pending: false } : m)));
            }
            activeWsAssistantIdRef.current = null;
            setVoiceCallState("listening");
          } else if (type === "barge_in.duck") {
            aecPlayerRef.current?.duck(Number(msg.target_gain) || 0.14);
          } else if (type === "barge_in.unduck") {
            aecPlayerRef.current?.unduck();
          } else if (type === "assistant.interrupted") {
            aecPlayerRef.current?.stop();
            setVoiceCallState("listening");
          } else if (type === "error") {
            setError(String(msg.message || "云端实时语音通道发生错误。"));
          }
        } catch {
          // ignore malformed event
        }
      };

      ws.onerror = () => {
        setError("云端实时语音 WebSocket 连接失败，请确认本地后端运行正常。");
        stopVoiceCall();
      };
      ws.onclose = () => {
        if (wsRef.current === ws) {
          stopVoiceCall();
        }
      };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法开启麦克风或连接云端实时语音通道。");
      stopVoiceCall();
    }
  }, [effectiveSystemPrompt, llmReady, llmSettings, outputDeviceId, refreshOutputDevices, selectedVoice, stopPlayback, stopVoiceCall, voiceCallState]);

  const playMessage = useCallback(async (message: ChatMessage) => {
    if (!message.audioUrl) return;
    const audio = audioRef.current;
    if (!audio) return;
    if (playingId === message.id && !audio.paused) {
      audio.pause();
      setPlayingId(null);
      return;
    }
    audio.src = message.audioUrl;
    try {
      await audio.play();
      setPlayingId(message.id);
      setStatus("正在播放回复语音");
    } catch (cause) {
      setPlayingId(null);
      setStatus("语音已生成，点击回复旁的播放按钮即可试听。" + (cause instanceof Error ? `（${cause.message}）` : ""));
    }
  }, [playingId]);

  const sendTurn = useCallback(async (overrideText?: string, replaceFailedId?: string) => {
    const text = (overrideText ?? draft).trim();
    if (!text || sending || !selectedVoice) return;
    if (!llmReady) {
      setError("请先在设置中心完成全局 LLM 配置后再开始云端实时对话。");
      return;
    }
    stopPlayback();

    const cleanHistorySource = messages.filter((m) => !m.failed && !m.pending);
    const userMessage: ChatMessage = { id: `user-${crypto.randomUUID()}`, role: "user", text };
    const assistantId = replaceFailedId || `assistant-${crypto.randomUUID()}`;

    const history = (replaceFailedId ? cleanHistorySource : [...cleanHistorySource, userMessage])
      .slice(-16)
      .map((message) => ({ role: message.role, text: message.text }));

    if (replaceFailedId) {
      setMessages((current) => current.map((m) => (
        m.id === replaceFailedId ? { ...m, text: "正在重新生成回复与语音…", pending: true, failed: false } : m
      )));
    } else {
      setMessages((current) => [
        ...current,
        userMessage,
        { id: assistantId, role: "assistant", text: "正在生成回复与语音…", pending: true, retryPrompt: text }
      ]);
      setDraft("");
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setSending(true);
    setError(null);
    setStatus("正在生成回复与语音（零显存占用）…");
    try {
      const effectiveLlm: GlobalLlmSettings = { ...llmSettings, systemPrompt: effectiveSystemPrompt };
      const result = await generateDoubaoRealtimeTurn(
        effectiveLlm,
        {
          messages: history,
          voiceId: selectedVoice.style_id,
          speechRate,
          pitch,
          responseFormat: "mp3"
        },
        controller.signal
      );
      const audioUrl = toAudioUrl(result.audio.audio_url);
      const responseMessage: ChatMessage = { id: assistantId, role: "assistant", text: result.assistantText, audioUrl };
      setMessages((current) => current.map((message) => (message.id === assistantId ? responseMessage : message)));
      setStatus(`回复已生成（${result.model}），正在播放。`);
      window.setTimeout(() => void playMessage(responseMessage), 0);
    } catch (cause) {
      const aborted = cause instanceof DOMException && cause.name === "AbortError";
      setMessages((current) => current.map((message) => (
        message.id === assistantId
          ? {
            ...message,
            text: aborted ? "已取消本轮生成。" : "本轮生成失败（不会污染对话上下文），可点击重试。",
            pending: false,
            failed: true,
            retryPrompt: text
          }
          : message
      )));
      if (!aborted) {
        setError(cause instanceof Error ? cause.message : "云端实时对话失败。");
      }
      setStatus(aborted ? "已中止本轮云端生成。" : "本轮未生成音频，可直接点击「重试」或继续提问。");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setSending(false);
    }
  }, [draft, effectiveSystemPrompt, llmReady, llmSettings, messages, pitch, playMessage, selectedVoice, sending, speechRate, stopPlayback]);

  const cancelActiveTurn = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const copyMessage = useCallback(async (message: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === message.id ? null : cur)), 1400);
    } catch {
      // ignore clipboard errors
    }
  }, []);

  const handleSaveSession = useCallback(async () => {
    const valid = messages.filter((m) => !m.failed && !m.pending && m.text.trim());
    if (!valid.length) return;
    setSessionSaving(true);
    try {
      const saved = await saveRealtimeSession({
        id: activeSessionId,
        mode: "cloud",
        engine: "doubao-web",
        voice_name: selectedVoice?.name || "",
        persona_name: activePersona.label,
        messages: valid.map((m) => ({
          id: m.id,
          role: m.role,
          text: m.text,
          engine: "doubao-web",
          voice_name: m.role === "assistant" ? selectedVoice?.name : undefined
        }))
      });
      setActiveSessionId(saved.id);
      setSavedSessions((cur) => [saved, ...cur.filter((item) => item.id !== saved.id)]);
      setStatus(`已归档对话「${saved.title}」，可随时回看或导出。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存会话失败。");
    } finally {
      setSessionSaving(false);
    }
  }, [activePersona.label, activeSessionId, messages, selectedVoice?.name]);

  const handleLoadSession = useCallback((record: RealtimeSessionRecord) => {
    stopPlayback();
    setActiveSessionId(record.id);
    setMessages(record.messages.map((m, i) => ({
      id: m.id || `loaded-${i}`,
      role: m.role,
      text: m.text
    })));
    setSessionsOpen(false);
    setStatus(`已载入历史会话：${record.title}`);
  }, [stopPlayback]);

  const handleDeleteSession = useCallback(async (id: string) => {
    try {
      await deleteRealtimeSession(id);
      setSavedSessions((cur) => cur.filter((s) => s.id !== id));
      if (activeSessionId === id) setActiveSessionId(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除会话失败。");
    }
  }, [activeSessionId]);

  const handleExportCurrent = useCallback(async (format: "md" | "txt") => {
    const valid = messages.filter((m) => !m.failed && !m.pending && m.text.trim());
    if (!valid.length) return;
    let sid = activeSessionId;
    if (!sid) {
      const saved = await saveRealtimeSession({
        mode: "cloud",
        engine: "doubao-web",
        voice_name: selectedVoice?.name || "",
        persona_name: activePersona.label,
        messages: valid.map((m) => ({ id: m.id, role: m.role, text: m.text }))
      });
      sid = saved.id;
      setActiveSessionId(saved.id);
      setSavedSessions((cur) => [saved, ...cur.filter((item) => item.id !== saved.id)]);
    }
    window.open(toRealtimeSessionExportUrl(sid, format), "_blank", "noopener,noreferrer");
  }, [activePersona.label, activeSessionId, messages, selectedVoice?.name]);

  return (
    <div className="doubaoRealtimeLayout">
      <aside className="doubaoPanel doubaoRealtimeSettings">
        <div className="doubaoSectionHeading">
          <div><Cloud size={18} /><span><strong>云端实时对话</strong><small>零显存 Siri 光球 · CPU ASR + 豆包语音</small></span></div>
        </div>

        {/* Siri 液态晶体光球微舞台 */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "8px",
            padding: "10px 8px",
            borderRadius: "14px",
            background: "radial-gradient(circle at 50% 45%, rgba(64,132,255,0.14), rgba(15,23,42,0.04) 72%)",
            border: "1px solid var(--line)"
          }}
        >
          <div className="cloudRealtimeOrbStage">
            <SiriVoiceOrb
              mode={orbMode}
              readAudio={sampleOrbAudio}
              paused={false}
              ariaLabel={voiceCallState === "idle" ? "点击开启云端零显存语音通话" : "点击结束云端实时语音通话"}
              title={voiceCallState === "idle" ? "开启云端零显存语音通话" : "结束云端语音通话"}
              onClick={() => void startVoiceCall()}
            />
          </div>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", justifyContent: "center" }}>
            <button
              type="button"
              className={voiceCallState !== "idle" ? "doubaoPrimaryButton" : "doubaoSecondaryButton"}
              style={{ height: "32px", padding: "0 12px", fontSize: "12px" }}
              onClick={() => void startVoiceCall()}
              disabled={!llmReady || !selectedVoice}
              title="通过本地 CPU SenseVoice 拾音 + 豆包云端发声，零显卡占用"
            >
              {voiceCallState !== "idle" ? <MicOff size={14} /> : <Mic size={14} />}
              <span>{voiceCallState === "idle" ? "开启语音通话" : voiceCallState === "connecting" ? "连接中…" : "结束通话"}</span>
            </button>
            {(playingId || voiceCallState === "speaking") && (
              <button
                type="button"
                className="doubaoSecondaryButton"
                style={{ height: "32px", padding: "0 10px", fontSize: "12px" }}
                onClick={stopPlayback}
              >
                <Square size={12} fill="currentColor" /><span>停播</span>
              </button>
            )}
          </div>
          {partialAsr && (
            <small style={{ fontSize: "11px", color: "var(--accent)", textAlign: "center" }}>识别中：{partialAsr}</small>
          )}
        </div>

        <div className="doubaoRealtimeLlmState">
          <span>全局 LLM</span>
          <strong>{llmStateLabel}</strong>
          <small>{llmStateDetail}</small>
          {settingsReady && !llmReady && onOpenLlmSettings && (
            <button type="button" className="doubaoSecondaryButton doubaoRealtimeLlmAction" onClick={onOpenLlmSettings}>
              <Settings2 size={15} /><span>打开全局 LLM 设置</span>
            </button>
          )}
        </div>

        {/* 人设预设 */}
        <div className="doubaoField">
          <span><Sparkles size={13} /> 对话人设</span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
            {CLOUD_PERSONA_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={personaId === preset.id ? "doubaoPrimaryButton" : "doubaoSecondaryButton"}
                style={{ height: "26px", padding: "0 8px", fontSize: "11.5px" }}
                onClick={() => setPersonaId(preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* 音色搜索与选择 */}
        <div className="doubaoField">
          <span>回答音色（{filteredVoices.length}/{voices.length}）</span>
          <div style={{ position: "relative", display: "flex", alignItems: "center", marginBottom: "4px" }}>
            <Search size={13} style={{ position: "absolute", left: "8px", opacity: 0.6 }} />
            <input
              type="text"
              value={voiceSearch}
              onChange={(event) => setVoiceSearch(event.target.value)}
              placeholder="搜索豆包音色名/标签…"
              style={{ paddingLeft: "26px", height: "28px", fontSize: "12px", width: "100%" }}
            />
          </div>
          <select value={selectedVoice?.style_id || ""} onChange={(event) => setVoiceId(event.target.value)} disabled={!filteredVoices.length || sending}>
            {filteredVoices.map((voice) => (
              <option key={voice.style_id} value={voice.style_id}>{voice.name} · {voice.gender || "通用"}</option>
            ))}
          </select>
        </div>

        {outputDevices.length > 0 && (
          <label className="doubaoField">
            <span>音频输出设备（耳机/音箱）</span>
            <select value={outputDeviceId} onChange={(event) => setOutputDeviceId(event.target.value)}>
              <option value="">系统默认输出</option>
              {outputDevices.map((d, i) => (
                <option key={d.deviceId || `out-${i}`} value={d.deviceId}>{d.label || `扬声器 ${i + 1}`}</option>
              ))}
            </select>
          </label>
        )}

        <label className="doubaoField">
          <span>语速 {speechRate > 0 ? `+${speechRate}` : speechRate}</span>
          <input type="range" min={-25} max={50} step={5} value={speechRate} onChange={(event) => setSpeechRate(Number(event.target.value))} disabled={sending} />
        </label>
        <label className="doubaoField">
          <span>音调 {pitch > 0 ? `+${pitch}` : pitch}</span>
          <input type="range" min={-12} max={12} step={1} value={pitch} onChange={(event) => setPitch(Number(event.target.value))} disabled={sending} />
        </label>
      </aside>

      <section className="doubaoPanel doubaoRealtimeConversation">
        <header className="doubaoRealtimeHeader">
          <div>
            <span className={sending || voiceCallState !== "idle" ? "doubaoRealtimeDot active" : "doubaoRealtimeDot"} />
            <strong>云端实时会话</strong>
            <small style={{ marginLeft: "8px", opacity: 0.7, fontSize: "11.5px" }}>
              {voiceCallState !== "idle" ? <><Wifi size={12} /> 语音直连中</> : <><WifiOff size={12} /> 文字 / 语音双模式</>}
            </small>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <button
              type="button"
              className="doubaoIconButton"
              title="历史会话"
              onClick={() => {
                setSessionsOpen((v) => !v);
                void loadSavedSessions();
              }}
            >
              <History size={15} />
            </button>
            <button
              type="button"
              className="doubaoIconButton"
              title="保存当前会话"
              disabled={!messages.length || sessionSaving}
              onClick={() => void handleSaveSession()}
            >
              {sessionSaving ? <Loader2 className="spin" size={15} /> : <Save size={15} />}
            </button>
            <button
              type="button"
              className="doubaoIconButton"
              title="导出 Markdown"
              disabled={!messages.length}
              onClick={() => void handleExportCurrent("md")}
            >
              <Download size={15} />
            </button>
            <button
              type="button"
              className="doubaoIconButton"
              title="清空会话"
              aria-label="清空会话"
              onClick={() => {
                stopPlayback();
                setMessages([]);
                setActiveSessionId(null);
                setStatus("已开启新会话。");
              }}
              disabled={!messages.length || sending}
            >
              <Trash2 size={15} />
            </button>
          </div>
        </header>

        {sessionsOpen && (
          <div
            style={{
              padding: "10px 12px",
              borderBottom: "1px solid var(--line)",
              background: "var(--surface-well)",
              maxHeight: "170px",
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "6px"
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px" }}>
              <strong>云端历史会话（{savedSessions.length}）</strong>
              <div style={{ display: "flex", gap: "6px" }}>
                <button type="button" className="doubaoIconButton" onClick={() => void loadSavedSessions()} title="刷新"><RefreshCw size={13} /></button>
                <button type="button" className="doubaoIconButton" onClick={() => setSessionsOpen(false)} title="收起"><X size={13} /></button>
              </div>
            </div>
            {savedSessions.length === 0 ? (
              <small style={{ opacity: 0.7 }}>暂无已保存的云端对话，点击右上角保存图标即可归档。</small>
            ) : (
              savedSessions.map((session) => (
                <div
                  key={session.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    padding: "6px 8px",
                    borderRadius: "8px",
                    border: "1px solid var(--line)",
                    background: session.id === activeSessionId ? "var(--accent-soft)" : "var(--surface-card)"
                  }}
                >
                  <button
                    type="button"
                    style={{ flex: 1, textAlign: "left", background: "transparent", border: 0, color: "inherit", cursor: "pointer", fontSize: "12px" }}
                    onClick={() => handleLoadSession(session)}
                  >
                    <strong>{session.title}</strong>
                    <small style={{ marginLeft: "6px", opacity: 0.7 }}>{session.messages.length} 条</small>
                  </button>
                  <a
                    href={toRealtimeSessionExportUrl(session.id, "txt")}
                    target="_blank"
                    rel="noreferrer"
                    style={{ fontSize: "11px", color: "var(--accent)", textDecoration: "none" }}
                  >
                    TXT
                  </a>
                  <button type="button" className="doubaoIconButton" title="删除会话" onClick={() => void handleDeleteSession(session.id)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        <div className="doubaoRealtimeFeedback">
          <div className="doubaoRealtimeStatus" role="status" aria-live="polite"><Cloud size={15} /><span>{status}</span></div>
          {error && <div className="doubaoRealtimeError" role="alert" aria-live="assertive"><CircleAlert size={15} /><span>{error}</span></div>}
        </div>

        <div className="doubaoRealtimeMessages" role="log" aria-live="polite" aria-relevant="additions text" aria-atomic="false">
          {!messages.length && (
            <div className="doubaoRealtimeEmpty">
              <Volume2 size={30} />
              <strong>零显存云端实时对话</strong>
              <span>点击左侧「开启语音通话」直接开口对话，或在下方输入文字自动朗读</span>
            </div>
          )}
          {messages.map((message) => (
            <article key={message.id} className={`doubaoRealtimeMessage ${message.role}${message.pending ? " pending" : ""}${message.failed ? " failed" : ""}`}>
              <span className="doubaoRealtimeAvatar">{message.role === "user" ? <UserRound size={16} /> : <Bot size={16} />}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p>{message.text}</p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "6px" }}>
                  {message.audioUrl && (
                    <button type="button" className="doubaoRealtimePlay" onClick={() => void playMessage(message)}>
                      {playingId === message.id ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
                      <span>{playingId === message.id ? "暂停朗读" : "播放朗读"}</span>
                    </button>
                  )}
                  {!message.pending && !message.failed && message.text.trim() && (
                    <button type="button" className="doubaoRealtimePlay" onClick={() => void copyMessage(message)}>
                      {copiedId === message.id ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedId === message.id ? "已复制" : "复制"}</span>
                    </button>
                  )}
                  {message.failed && message.retryPrompt && (
                    <button
                      type="button"
                      className="doubaoRealtimePlay"
                      disabled={sending}
                      onClick={() => void sendTurn(message.retryPrompt, message.id)}
                    >
                      <RotateCw size={13} /><span>重试本轮</span>
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>

        <footer className="doubaoRealtimeComposer">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void sendTurn();
              }
            }}
            placeholder="输入一句话，Enter 发送；Shift + Enter 换行"
            disabled={sending || !settingsReady}
          />
          {sending ? (
            <button type="button" className="doubaoSecondaryButton" onClick={cancelActiveTurn}>
              <Square size={14} fill="currentColor" /><span>取消生成</span>
            </button>
          ) : (
            <button
              type="button"
              className="doubaoPrimaryButton"
              disabled={!draft.trim() || !selectedVoice || !llmReady || !settingsReady}
              onClick={() => void sendTurn()}
            >
              <Send size={17} /><span>发送并朗读</span>
            </button>
          )}
        </footer>
        <audio ref={audioRef} onEnded={() => setPlayingId(null)} onPause={() => setPlayingId(null)} />
      </section>
    </div>
  );
}
