import {
  Activity,
  AudioLines,
  CheckCircle2,
  ChevronLeft,
  Clipboard,
  Cloud,
  Cookie as CookieIcon,
  Cpu,
  FileText,
  FolderOpen,
  Globe,
  HardDrive,
  KeyRound,
  Layers,
  Library,
  Loader2,
  Lock,
  LogIn,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  Wand2,
  Wifi,
  X
} from "lucide-react";
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import {
  cleanDoubaoLogCache,
  clearDoubaoCookies,
  configureDoubaoCookieRotation,
  confirmDoubaoQrLogin,
  createDoubaoCookie,
  deleteDoubaoAudio,
  deleteDoubaoCookie,
  fetchDoubaoCookie,
  fetchDoubaoCookies,
  fetchDoubaoDeviceId,
  fetchDoubaoDocument,
  fetchDoubaoDocuments,
  fetchDoubaoLegacySettings,
  fetchDoubaoStatus,
  fetchDoubaoVoices,
  generateDoubaoSpeech,
  pollDoubaoQrLogin,
  regenerateDoubaoDeviceId,
  resetDoubaoLegacySettings,
  rotateDoubaoCookie,
  saveDoubaoLegacySettings,
  setDoubaoCookieUsageLimit,
  setDoubaoDeviceIdAutoGenerate,
  startDoubaoQrLogin,
  testAllDoubaoCookies,
  testDoubaoCookie,
  toAudioUrl,
  toggleDoubaoCookie,
  updateDoubaoCookie
} from "./api";
import type {
  DoubaoCookieRecord,
  DoubaoCookieStats,
  DoubaoDeviceId,
  DoubaoDocument,
  DoubaoLegacySettings,
  DoubaoQrSession,
  DoubaoQrStatus,
  DoubaoStatus,
  DoubaoVoice,
  SpeechResult
} from "./types";
import type { GlobalBgmMixTarget } from "./app-types";
import type { ConfirmationRequest } from "./ConfirmationDialog";
import {
  CLOUD_TTS_PROVIDERS,
  PLANNED_CLOUD_PROVIDERS,
  READY_CLOUD_PROVIDERS,
  type CloudProviderId
} from "./utils/cloudProviders";

import "./doubao-workspace.css";

type DoubaoWorkspaceProps = {
  onClose: () => void;
  onOpenLlmSettings?: () => void;
  initialTab?: WorkspaceTab;
  initialTextHandoff?: { nonce: number; text: string } | null;
  onSendToBatch?: (text: string) => void;
  onOpenBgmMix?: (target: GlobalBgmMixTarget) => void;
  onSaveToVoiceLibrary?: (filePath: string, suggestedName: string) => void;
  requestConfirmation: (request: ConfirmationRequest) => Promise<boolean>;
};

type WorkspaceTab = "synthesis" | "accounts" | "maintenance";

type CookieDraft = {
  id: string | null;
  name: string;
  value: string;
  description: string;
};

type CookieSort = "name" | "usageCount" | "createdAt";
type CookieViewMode = "grid" | "list";

type DoubaoSpeechHistoryItem = {
  id: string;
  createdAt: string;
  text: string;
  voiceId: string;
  voiceName: string;
  speed: number;
  pitch: number;
  format: "mp3" | "wav";
  result: SpeechResult;
};

const emptyCookieDraft: CookieDraft = { id: null, name: "", value: "", description: "" };

const CLOUD_VOICE_AVATAR_GRADIENTS = [
  "linear-gradient(135deg, #4f8ff5 0%, #3d6ed6 100%)",
  "linear-gradient(135deg, #43b5d9 0%, #2f85c4 100%)",
  "linear-gradient(135deg, #6f76e6 0%, #5259c9 100%)",
  "linear-gradient(135deg, #e87a98 0%, #cf5b84 100%)",
  "linear-gradient(135deg, #3fb48c 0%, #2b8e73 100%)",
  "linear-gradient(135deg, #e99a4d 0%, #d47934 100%)"
];

function voiceAvatarGradient(voice: DoubaoVoice): string {
  let hash = 0;
  for (let index = 0; index < voice.style_id.length; index += 1) {
    hash = (hash * 31 + voice.style_id.charCodeAt(index)) % 1024;
  }
  if (voice.gender === "女") {
    const femalePool = [CLOUD_VOICE_AVATAR_GRADIENTS[3], CLOUD_VOICE_AVATAR_GRADIENTS[2], CLOUD_VOICE_AVATAR_GRADIENTS[5]];
    return femalePool[hash % femalePool.length];
  }
  const malePool = [CLOUD_VOICE_AVATAR_GRADIENTS[0], CLOUD_VOICE_AVATAR_GRADIENTS[1], CLOUD_VOICE_AVATAR_GRADIENTS[4]];
  return malePool[hash % malePool.length];
}

function initialSpeechHistory(): DoubaoSpeechHistoryItem[] {
  if (typeof window === "undefined") return [];
  try {
    const payload = JSON.parse(window.localStorage.getItem("opentts-doubao-speech-history") || "[]") as unknown;
    if (!Array.isArray(payload)) return [];
    return payload
      .filter((item): item is DoubaoSpeechHistoryItem => {
        if (!item || typeof item !== "object") return false;
        const record = item as Partial<DoubaoSpeechHistoryItem>;
        return Boolean(record.id && record.createdAt && record.text && record.voiceId && record.result?.audio_url && record.result?.file_path);
      })
      .slice(0, 50);
  } catch {
    return [];
  }
}

function initialCookieViewMode(): CookieViewMode {
  if (typeof window === "undefined") return "grid";
  return window.localStorage.getItem("opentts-doubao-cookie-view") === "list" ? "list" : "grid";
}

function outputFilename(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || "";
}

const defaultLegacySettings: DoubaoLegacySettings = {
  prefetch: { cacheConcurrent: 20 },
  tts: { requestDelay: 15, requestIntervalDelay: 3, maxRetries: 3 },
  system: { logLevel: "info" },
  version: "1.0.0",
  updatedAt: ""
};

function formatDate(value?: string | null): string {
  if (!value) return "尚无记录";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}

function formatCompactTime(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hours}:${minutes}`;
}

function formatPlaybackTime(value?: number | null): string {
  const safeValue = Number.isFinite(value) ? Math.max(0, Number(value)) : 0;
  const minutes = Math.floor(safeValue / 60);
  const seconds = Math.floor(safeValue % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatBytes(value?: number | null): string {
  if (!value || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** exponent).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

export function DoubaoWorkspace({
  initialTab = "synthesis",
  initialTextHandoff,
  onSendToBatch,
  onOpenBgmMix,
  onSaveToVoiceLibrary,
  requestConfirmation
}: DoubaoWorkspaceProps) {
  const [selectedProviderId, setSelectedProviderId] = useState<CloudProviderId>("doubao");
  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [status, setStatus] = useState<DoubaoStatus | null>(null);
  const [voices, setVoices] = useState<DoubaoVoice[]>([]);
  const [voiceQuery, setVoiceQuery] = useState("");
  const [voiceGender, setVoiceGender] = useState("");
  const [selectedVoiceId, setSelectedVoiceId] = useState("");
  const [ttsText, setTtsText] = useState(() => {
    try {
      const saved = window.localStorage.getItem("opentts-doubao-tts-draft");
      if (saved && saved.trim()) return saved;
    } catch {
      // ignore storage failures
    }
    return "你好，这里是 OpenTTS Studio 云端语音工作台。选择左侧音色，调节语速与音调，即可直接合成清晰自然的语音。";
  });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem("opentts-doubao-tts-draft", ttsText);
      } catch {
        // ignore quota errors
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [ttsText]);
  const [speechRate, setSpeechRate] = useState(0);
  const [pitch, setPitch] = useState(0);
  const [audioFormat, setAudioFormat] = useState<"mp3" | "wav">("mp3");
  const [speechResult, setSpeechResult] = useState<SpeechResult | null>(null);
  const [speechHistory, setSpeechHistory] = useState<DoubaoSpeechHistoryItem[]>(initialSpeechHistory);
  const speechAudioRef = useRef<HTMLAudioElement | null>(null);
  const [speechPlaying, setSpeechPlaying] = useState(false);
  const [speechPlaybackTime, setSpeechPlaybackTime] = useState(0);
  const [speechPlaybackDuration, setSpeechPlaybackDuration] = useState(0);

  const [cookies, setCookies] = useState<DoubaoCookieRecord[]>([]);
  const [cookieStats, setCookieStats] = useState<DoubaoCookieStats | null>(null);
  const [cookieDraft, setCookieDraft] = useState<CookieDraft>(emptyCookieDraft);
  const [usageLimits, setUsageLimits] = useState<Record<string, number>>({});
  const [cookieQuery, setCookieQuery] = useState("");
  const [cookieSort, setCookieSort] = useState<CookieSort>("name");
  const [cookieSortAscending, setCookieSortAscending] = useState(true);
  const [cookieViewMode, setCookieViewMode] = useState<CookieViewMode>(initialCookieViewMode);
  const [selectedCookieIds, setSelectedCookieIds] = useState<Set<string>>(new Set());
  const [expandedCookieId, setExpandedCookieId] = useState("");
  const [rotationEnabled, setRotationEnabled] = useState(true);
  const [rotationCount, setRotationCount] = useState(10);
  const [qrSession, setQrSession] = useState<DoubaoQrSession | null>(null);
  const [qrStatus, setQrStatus] = useState<DoubaoQrStatus | null>(null);
  const [qrCookieName, setQrCookieName] = useState("豆包扫码账号");
  const [qrRemainingSeconds, setQrRemainingSeconds] = useState(0);
  const qrPollInFlightRef = useRef(false);
  const canUseWebLogin = typeof window !== "undefined" && Boolean(window.desktopDoubao?.openWebLogin);

  const [legacySettings, setLegacySettings] = useState<DoubaoLegacySettings>(defaultLegacySettings);
  const [deviceId, setDeviceId] = useState<DoubaoDeviceId | null>(null);
  const [documents, setDocuments] = useState<DoubaoDocument[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [documentQuery, setDocumentQuery] = useState("");
  const [selectedDocument, setSelectedDocument] = useState<DoubaoDocument | null>(null);

  const activeProvider = useMemo(
    () => CLOUD_TTS_PROVIDERS.find((provider) => provider.id === selectedProviderId) ?? CLOUD_TTS_PROVIDERS[0],
    [selectedProviderId]
  );

  const filteredVoices = useMemo(() => {
    const query = voiceQuery.trim().toLocaleLowerCase("zh-CN");
    return voices.filter((voice) => {
      const matchesGender = !voiceGender || voice.gender === voiceGender;
      const haystack = `${voice.name} ${voice.style_id} ${voice.tags.join(" ")}`.toLocaleLowerCase("zh-CN");
      return matchesGender && (!query || haystack.includes(query));
    });
  }, [voiceGender, voiceQuery, voices]);

  const visibleCookies = useMemo(() => {
    const query = cookieQuery.trim().toLocaleLowerCase("zh-CN");
    const filtered = cookies.filter((cookie) => {
      const haystack = `${cookie.name} ${cookie.description || ""}`.toLocaleLowerCase("zh-CN");
      return !query || haystack.includes(query);
    });
    const direction = cookieSortAscending ? 1 : -1;
    return filtered.sort((left, right) => {
      if (cookieSort === "usageCount") return (left.usage.usageCount - right.usage.usageCount) * direction;
      if (cookieSort === "createdAt") {
        return (new Date(left.metadata.createdAt).getTime() - new Date(right.metadata.createdAt).getTime()) * direction;
      }
      return left.name.localeCompare(right.name, "zh-CN") * direction;
    });
  }, [cookieQuery, cookieSort, cookieSortAscending, cookies]);

  const allVisibleCookiesSelected = visibleCookies.length > 0 && visibleCookies.every((cookie) => selectedCookieIds.has(cookie.id));

  const selectedVoice = useMemo(
    () => voices.find((voice) => voice.style_id === selectedVoiceId) ?? null,
    [selectedVoiceId, voices]
  );

  async function runAction<T>(key: string, action: () => Promise<T>, successMessage?: string): Promise<T | null> {
    setPendingAction(key);
    setError(null);
    setMessage(null);
    try {
      const result = await action();
      if (successMessage) setMessage(successMessage);
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
      return null;
    } finally {
      setPendingAction((current) => (current === key ? null : current));
    }
  }

  async function loadCookieState() {
    const result = await fetchDoubaoCookies();
    setCookies(result.cookies);
    setCookieStats(result.stats);
    setRotationEnabled(result.stats.rotation.usageLimitEnabled);
    setRotationCount(result.stats.rotation.usageCountPerCookie);
    setUsageLimits(Object.fromEntries(result.cookies.map((cookie) => [cookie.id, cookie.limits.customUsageLimit])));
  }

  async function loadOperationalState() {
    setDocumentsLoading(true);
    const results = await Promise.allSettled([
      fetchDoubaoStatus(),
      fetchDoubaoVoices(),
      fetchDoubaoCookies(),
      fetchDoubaoLegacySettings(),
      fetchDoubaoDeviceId(),
      fetchDoubaoDocuments()
    ]);
    if (results[0].status === "fulfilled") setStatus(results[0].value);
    if (results[1].status === "fulfilled") {
      const loadedVoices = results[1].value;
      setVoices(loadedVoices);
      setSelectedVoiceId((current) => current || loadedVoices[0]?.style_id || "");
    }
    if (results[2].status === "fulfilled") {
      setCookies(results[2].value.cookies);
      setCookieStats(results[2].value.stats);
      setRotationEnabled(results[2].value.stats.rotation.usageLimitEnabled);
      setRotationCount(results[2].value.stats.rotation.usageCountPerCookie);
      setUsageLimits(Object.fromEntries(results[2].value.cookies.map((cookie) => [cookie.id, cookie.limits.customUsageLimit])));
    }
    if (results[3].status === "fulfilled") setLegacySettings(results[3].value);
    if (results[4].status === "fulfilled") setDeviceId(results[4].value);
    if (results[5].status === "fulfilled") setDocuments(results[5].value);
    setDocumentsLoading(false);

    const rejected = results.find((result) => result.status === "rejected");
    if (rejected?.status === "rejected") {
      setError(rejected.reason instanceof Error ? rejected.reason.message : "部分云端服务数据加载失败");
    }
  }

  const lastTextHandoffNonceRef = useRef<number>(0);

  useEffect(() => {
    if (
      initialTextHandoff
      && initialTextHandoff.nonce !== lastTextHandoffNonceRef.current
      && initialTextHandoff.text.trim()
    ) {
      lastTextHandoffNonceRef.current = initialTextHandoff.nonce;
      setTtsText(initialTextHandoff.text.slice(0, 5000));
      setTab("synthesis");
      setMessage("已从转写工作台载入文案。");
    }
  }, [initialTextHandoff]);

  useEffect(() => {
    document.body.classList.add("doubao-workspace-open");
    return () => document.body.classList.remove("doubao-workspace-open");
  }, []);

  useEffect(() => {
    void loadOperationalState();
    const pollStatus = () => {
      if (document.hidden) return;
      void fetchDoubaoStatus()
        .then((nextStatus) => setStatus(nextStatus))
        .catch(() => undefined);
    };
    const timer = window.setInterval(pollStatus, 6_000);
    const onVisibility = () => {
      if (!document.hidden) {
        pollStatus();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    window.localStorage.setItem("opentts-doubao-speech-history", JSON.stringify(speechHistory.slice(0, 50)));
  }, [speechHistory]);

  useEffect(() => {
    const audio = speechAudioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    setSpeechPlaying(false);
    setSpeechPlaybackTime(0);
    setSpeechPlaybackDuration(speechResult?.duration_seconds ?? 0);
  }, [speechResult?.audio_url, speechResult?.duration_seconds]);

  useEffect(() => {
    window.localStorage.setItem("opentts-doubao-cookie-view", cookieViewMode);
  }, [cookieViewMode]);

  useEffect(() => {
    const availableIds = new Set(cookies.map((cookie) => cookie.id));
    setSelectedCookieIds((current) => new Set([...current].filter((id) => availableIds.has(id))));
    if (expandedCookieId && !availableIds.has(expandedCookieId)) setExpandedCookieId("");
  }, [cookies, expandedCookieId]);

  useEffect(() => {
    const visibleIds = new Set(visibleCookies.map((cookie) => cookie.id));
    setSelectedCookieIds((current) => {
      const next = new Set([...current].filter((id) => visibleIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [visibleCookies]);

  useEffect(() => {
    setSelectedVoiceId((current) =>
      current && voices.some((voice) => voice.style_id === current) ? current : voices[0]?.style_id || ""
    );
  }, [voices]);

  useEffect(() => {
    if (!qrSession || ["confirmed", "expired", "error"].includes(qrStatus?.status || "")) return;
    let cancelled = false;
    qrPollInFlightRef.current = false;
    const poll = async () => {
      if (cancelled || qrPollInFlightRef.current) return;
      qrPollInFlightRef.current = true;
      try {
        const nextStatus = await pollDoubaoQrLogin(qrSession.sessionId);
        if (!cancelled) setQrStatus(nextStatus);
      } catch (cause) {
        if (!cancelled) {
          const errMessage = cause instanceof Error ? cause.message : "扫码状态检查失败";
          setQrStatus({ status: "error", message: errMessage });
          setError(errMessage);
        }
      } finally {
        qrPollInFlightRef.current = false;
      }
    };
    const timer = window.setInterval(() => void poll(), 1_500);
    return () => {
      cancelled = true;
      qrPollInFlightRef.current = false;
      window.clearInterval(timer);
    };
  }, [qrSession, qrStatus?.status]);

  useEffect(() => {
    if (!qrSession || ["confirmed", "expired", "error"].includes(qrStatus?.status || "")) return;
    const timer = window.setInterval(() => {
      setQrRemainingSeconds((current) => {
        if (current <= 1) {
          setQrStatus((prev) =>
            prev && ["confirmed", "expired", "error"].includes(prev.status)
              ? prev
              : { status: "expired", message: "二维码已过期，请刷新二维码" }
          );
          return 0;
        }
        return current - 1;
      });
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [qrSession, qrStatus?.status]);

  async function copyText(value: string, label: string) {
    return runAction(
      `copy-${label}`,
      async () => {
        if (window.desktopClipboard) {
          await window.desktopClipboard.writeText(value);
        } else {
          await navigator.clipboard.writeText(value);
        }
      },
      `${label}已复制`
    );
  }

  async function onGenerateSpeech() {
    if (!ttsText.trim() || !selectedVoiceId) return;
    const result = await runAction(
      "generate",
      () =>
        generateDoubaoSpeech({
          input: ttsText.trim(),
          voice: selectedVoiceId,
          speed: Math.max(0.25, Math.min(4, 1 + speechRate / 50)),
          pitch,
          responseFormat: audioFormat
        }),
      "云端语音合成完成"
    );
    if (result) {
      setSpeechResult(result);
      setSpeechHistory((current) =>
        [
          {
            id: globalThis.crypto?.randomUUID?.() || `speech-${Date.now()}`,
            createdAt: new Date().toISOString(),
            text: ttsText.trim(),
            voiceId: selectedVoiceId,
            voiceName: selectedVoice?.name || selectedVoiceId,
            speed: speechRate,
            pitch,
            format: audioFormat,
            result
          },
          ...current
        ].slice(0, 50)
      );
      const nextStatus = await fetchDoubaoStatus().catch(() => null);
      if (nextStatus) setStatus(nextStatus);
      await loadCookieState().catch(() => undefined);
    }
  }

  async function onToggleSpeechPlayback() {
    const audio = speechAudioRef.current;
    if (!audio || !speechResult) return;
    try {
      if (audio.paused) {
        await audio.play();
        setSpeechPlaying(true);
      } else {
        audio.pause();
        setSpeechPlaying(false);
      }
    } catch (playbackError) {
      setSpeechPlaying(false);
      setError(
        playbackError instanceof Error
          ? `音频预览失败：${playbackError.message}`
          : "音频预览失败，请确认输出文件仍然存在"
      );
    }
  }

  function onSeekSpeech(value: number) {
    const audio = speechAudioRef.current;
    if (!audio || !speechResult) return;
    audio.currentTime = value;
    setSpeechPlaybackTime(value);
  }

  async function onDeleteSpeechHistory(item: DoubaoSpeechHistoryItem) {
    const filename = outputFilename(item.result.file_path);
    const deleted = await runAction(
      `speech-history-delete-${item.id}`,
      async () => {
        if (filename) await deleteDoubaoAudio(filename).catch(() => ({ deleted: false }));
      },
      "历史音频已删除"
    );
    if (deleted !== null) {
      setSpeechHistory((current) => current.filter((entry) => entry.id !== item.id));
      if (speechResult?.file_path === item.result.file_path) setSpeechResult(null);
    }
  }

  async function onClearSpeechHistory() {
    const cleared = await runAction(
      "speech-history-clear",
      async () => {
        for (const item of speechHistory) {
          const filename = outputFilename(item.result.file_path);
          if (filename) await deleteDoubaoAudio(filename).catch(() => ({ deleted: false }));
        }
      },
      "豆包合成历史已清空"
    );
    if (cleared !== null) {
      setSpeechHistory([]);
      setSpeechResult(null);
    }
  }

  async function onStartQrLogin() {
    const result = await runAction("qr-start", startDoubaoQrLogin, "二维码已生成，请使用豆包或抖音 App 扫描");
    if (result) {
      setQrSession(result);
      setQrRemainingSeconds(Math.max(1, Number(result.expiresIn || 180)));
      setQrStatus({ status: "pending", message: "等待扫描二维码" });
    }
  }

  async function onConfirmQrLogin() {
    if (!qrSession || !qrCookieName.trim()) return;
    const result = await runAction(
      "qr-confirm",
      () => confirmDoubaoQrLogin(qrSession.sessionId, qrCookieName.trim()),
      "扫码账号已加密保存"
    );
    if (result) {
      setQrSession(null);
      setQrStatus(null);
      setQrRemainingSeconds(0);
      await loadCookieState();
      setStatus(await fetchDoubaoStatus());
    }
  }

  async function onOpenDoubaoWebLogin() {
    const bridge = window.desktopDoubao?.openWebLogin;
    if (!bridge) return;
    const targetName = qrCookieName.trim() || "豆包网页账号";
    const result = await runAction("doubao-web-login", async () => {
      const response = await bridge({ cookieName: targetName });
      if (response.status === "error") {
        throw new Error(response.message || "网页窗口登录失败");
      }
      return response;
    });
    if (!result) return;
    if (result.status === "cancelled") {
      setMessage("已取消网页窗口登录");
      return;
    }
    if (result.status === "timeout") {
      setError("网页窗口登录超时，请重试");
      return;
    }
    setQrSession(null);
    setQrStatus(null);
    setQrRemainingSeconds(0);
    await loadCookieState();
    setStatus(await fetchDoubaoStatus());
    setMessage(`网页登录成功，账号「${result.name || targetName}」已加密保存`);
  }

  async function onSaveCookie() {
    if (!cookieDraft.name.trim() || !cookieDraft.value.trim()) {
      setError("Cookie 名称和值不能为空");
      return;
    }
    const editing = Boolean(cookieDraft.id);
    const result = await runAction(
      editing ? `cookie-save-${cookieDraft.id}` : "cookie-create",
      () =>
        cookieDraft.id
          ? updateDoubaoCookie(cookieDraft.id, {
              name: cookieDraft.name.trim(),
              value: cookieDraft.value.trim(),
              description: cookieDraft.description.trim()
            })
          : createDoubaoCookie({
              name: cookieDraft.name.trim(),
              value: cookieDraft.value.trim(),
              description: cookieDraft.description.trim()
            }),
      editing ? "Cookie 已更新" : "Cookie 已加密保存"
    );
    if (result) {
      setCookieDraft(emptyCookieDraft);
      await loadCookieState();
      setStatus(await fetchDoubaoStatus());
    }
  }

  async function onEditCookie(cookieId: string) {
    const record = await runAction(`cookie-edit-${cookieId}`, () => fetchDoubaoCookie(cookieId, true));
    if (record) {
      setCookieDraft({ id: record.id, name: record.name, value: record.value || "", description: record.description || "" });
    }
  }

  async function onCookieAction(key: string, action: () => Promise<unknown>, successMessage: string) {
    const result = await runAction(key, action, successMessage);
    if (result !== null) {
      await loadCookieState();
      const nextStatus = await fetchDoubaoStatus().catch(() => null);
      if (nextStatus) setStatus(nextStatus);
    }
  }

  async function onBatchTestCookies(ids: Set<string>) {
    const indexes = cookies
      .map((cookie, index) => (ids.has(cookie.id) ? index : -1))
      .filter((index) => index >= 0);
    if (!indexes.length) return;
    await onCookieAction(
      "cookies-batch-test",
      () => testAllDoubaoCookies(indexes),
      `已完成 ${indexes.length} 个账号的验证`
    );
  }

  async function onBatchDeleteCookies() {
    const ids = [...selectedCookieIds];
    if (!ids.length) return;
    await onCookieAction(
      "cookies-batch-delete",
      async () => {
        for (const id of ids) await deleteDoubaoCookie(id);
      },
      `已删除 ${ids.length} 个账号`
    );
    setSelectedCookieIds(new Set());
  }

  async function onSaveLegacySettings() {
    const result = await runAction(
      "legacy-settings-save",
      () => saveDoubaoLegacySettings(legacySettings),
      "豆包运行参数已保存"
    );
    if (result) {
      setLegacySettings(result);
    }
  }

  async function onSearchDocuments(nextQuery = documentQuery) {
    setDocumentsLoading(true);
    const result = await runAction("docs-search", () => fetchDoubaoDocuments(nextQuery));
    if (result) {
      setDocuments(result);
      setSelectedDocument(null);
    }
    setDocumentsLoading(false);
  }

  async function onOpenDocument(documentId: string) {
    const result = await runAction(`doc-${documentId}`, () => fetchDoubaoDocument(documentId));
    if (result) setSelectedDocument(result);
  }

  const online = status?.service.status === "running";
  const usableCookieCount = cookieStats?.valid ?? status?.cookies.valid ?? 0;
  const actionBusy = pendingAction !== null;
  const generating = pendingAction === "generate";
  const speechAudioUrl = speechResult ? toAudioUrl(speechResult.audio_url) : "";
  const speechDuration = speechPlaybackDuration || speechResult?.duration_seconds || 0;
  const speechProgress = speechDuration > 0 ? Math.min((speechPlaybackTime / speechDuration) * 100, 100) : 0;

  function selectProvider(providerId: CloudProviderId) {
    setSelectedProviderId(providerId);
    if (providerId === "doubao") {
      setTab("synthesis");
    }
  }

  function openDoubaoSubView(nextTab: WorkspaceTab) {
    setSelectedProviderId("doubao");
    setTab(nextTab);
  }

  function onWorkspaceKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape") return;
    if (selectedProviderId === "doubao" && tab !== "synthesis") {
      event.preventDefault();
      event.stopPropagation();
      setTab("synthesis");
    }
  }

  function confirmDestructive(title: string, detail: string, confirmLabel = "删除") {
    return requestConfirmation({ title, message: detail, confirmLabel, tone: "danger" });
  }

  const speedMultiplierText = `${Math.max(0.25, Math.min(4, 1 + speechRate / 50)).toFixed(2)}×`;

  return (
    <section className="cloudStudioWorkspace" role="region" aria-label="云端 TTS 工作台" onKeyDown={onWorkspaceKeyDown}>
      <header className="cloudEngineBar">
        <div className="cloudEngineIdentity">
          <span className="cloudEngineIcon">
            <Cloud size={18} strokeWidth={1.9} />
          </span>
          <div>
            <strong>云端引擎</strong>
            <small>{READY_CLOUD_PROVIDERS.length} 已接入 · {PLANNED_CLOUD_PROVIDERS.length} 待扩展</small>
          </div>
        </div>

        <div className="cloudProviderScroller" role="tablist" aria-label="云端语音厂商">
          {CLOUD_TTS_PROVIDERS.map((provider) => {
            const isSelected = selectedProviderId === provider.id;
            const isDoubaoReady = provider.id === "doubao";
            return (
              <button
                type="button"
                key={provider.id}
                role="tab"
                aria-selected={isSelected}
                className={`cloudProviderPill${isSelected ? " active" : ""}${provider.status === "planned" ? " planned" : " ready"}`}
                onClick={() => selectProvider(provider.id)}
                title={`${provider.name} · ${provider.tagline}`}
              >
                <span className="cloudProviderPillTop">
                  <span
                    className={`cloudProviderDot ${isDoubaoReady ? (usableCookieCount > 0 ? "online" : "warn") : "planned"}`}
                    aria-hidden="true"
                  />
                  <span className="cloudProviderPillName">{provider.name}</span>
                  <em className={`cloudProviderTag ${provider.status}`}>
                    {provider.status === "ready" ? "已接入" : "待接入"}
                  </em>
                </span>
                <small className="cloudProviderPillSub">
                  {isDoubaoReady
                    ? usableCookieCount > 0
                      ? `${usableCookieCount} 账号在线 · 免密钥`
                      : "网页通道 · 待登录"
                    : provider.pillSub}
                </small>
              </button>
            );
          })}
        </div>

        <div className="cloudEngineActions">
          {selectedProviderId === "doubao" ? (
            <>
              {tab !== "synthesis" && (
                <button
                  type="button"
                  className="cloudUtilityBtn back"
                  onClick={() => setTab("synthesis")}
                  title="返回豆包语音合成"
                >
                  <ChevronLeft size={15} />
                  <span>返回合成</span>
                </button>
              )}
              <button
                type="button"
                className={tab === "accounts" ? "cloudUtilityBtn active" : "cloudUtilityBtn"}
                onClick={() => openDoubaoSubView(tab === "accounts" ? "synthesis" : "accounts")}
                title="管理豆包扫码与 Cookie 账号池"
              >
                <KeyRound size={14} />
                <span>账号</span>
                <em className={usableCookieCount > 0 ? "ready" : "warn"}>{usableCookieCount}</em>
              </button>
              <button
                type="button"
                className={tab === "maintenance" ? "cloudUtilityBtn active" : "cloudUtilityBtn"}
                onClick={() => openDoubaoSubView(tab === "maintenance" ? "synthesis" : "maintenance")}
                title="运行参数、设备标识与维护文档"
              >
                <Settings2 size={14} />
                <span>维护</span>
              </button>
              <button
                type="button"
                className="cloudIconBtn"
                title="刷新云端服务状态"
                aria-label="刷新云端服务状态"
                onClick={() => void runAction("refresh", loadOperationalState, "云端状态已刷新")}
              >
                {pendingAction === "refresh" ? <Loader2 className="spin" size={16} /> : <RefreshCw size={16} />}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="cloudUtilityBtn primary"
              onClick={() => selectProvider("doubao")}
            >
              <Sparkles size={14} />
              <span>使用豆包 TTS</span>
            </button>
          )}
        </div>
      </header>

      {(error || message) && (
        <div className={`doubaoFeedback ${error ? "error" : "success"}`} role={error ? "alert" : "status"} aria-live={error ? "assertive" : "polite"}>
          {error ? <Activity size={16} /> : <CheckCircle2 size={16} />}
          <span>{error || message}</span>
          <button type="button" onClick={() => { setError(null); setMessage(null); }} aria-label="关闭提示"><X size={15} /></button>
        </div>
      )}

      {selectedProviderId === "doubao" ? (
        tab === "synthesis" ? (
          <div className="cloudStudioGrid">
            {/* 左栏：豆包音色库（对标本地 TTS 左侧音色库） */}
            <aside className="cloudRackPanel cloudVoiceRail" aria-label="豆包预设音色库">
              <div className="cloudPanelHeader">
                <span className="cloudPanelTitle">
                  <Library size={15} strokeWidth={1.9} />
                  <strong>豆包音色库</strong>
                  <small className="cloudCountPill">{filteredVoices.length}</small>
                </span>
                <button
                  type="button"
                  className="cloudMiniAction"
                  onClick={() => openDoubaoSubView("accounts")}
                  title="管理豆包账号"
                >
                  <LogIn size={13} />
                  <span>{usableCookieCount > 0 ? `${usableCookieCount} 账号` : "登录"}</span>
                </button>
              </div>

              <div className="cloudVoiceSearchRow">
                <label className="cloudSearchInput">
                  <Search size={14} />
                  <input
                    value={voiceQuery}
                    aria-label="搜索豆包音色"
                    placeholder="搜索音色名或风格标签"
                    onChange={(event) => setVoiceQuery(event.target.value)}
                  />
                  {voiceQuery && (
                    <button type="button" className="cloudSearchClear" aria-label="清空音色搜索" onClick={() => setVoiceQuery("")}>
                      <X size={12} />
                    </button>
                  )}
                </label>
                <div className="cloudGenderPills" role="group" aria-label="性别筛选">
                  {[
                    { value: "", label: "全部" },
                    { value: "女", label: "女声" },
                    { value: "男", label: "男声" }
                  ].map((option) => (
                    <button
                      key={option.label}
                      type="button"
                      className={voiceGender === option.value ? "active" : ""}
                      aria-pressed={voiceGender === option.value}
                      onClick={() => setVoiceGender(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="cloudVoiceShelf">
                {filteredVoices.length > 0 ? (
                  filteredVoices.map((voice) => {
                    const active = selectedVoiceId === voice.style_id;
                    return (
                      <button
                        type="button"
                        key={voice.style_id}
                        aria-pressed={active}
                        className={`cloudVoiceCard${active ? " active" : ""}${active && (generating || speechPlaying) ? " speaking" : ""}`}
                        onClick={() => setSelectedVoiceId(voice.style_id)}
                        title={`${voice.name} · ${[voice.gender, voice.age, ...voice.tags].filter(Boolean).join(" / ")}`}
                      >
                        <span
                          className="cloudVoiceDisc"
                          style={{ "--cloud-avatar-bg": voiceAvatarGradient(voice) } as CSSProperties}
                          aria-hidden="true"
                        >
                          {voice.name.slice(0, 1)}
                        </span>
                        <span className="cloudVoiceCardCopy">
                          <strong>{voice.name}</strong>
                          <small>{[voice.gender, voice.age, voice.tags[0]].filter(Boolean).join(" · ") || voice.language}</small>
                        </span>
                        {active && <CheckCircle2 className="cloudVoiceCheck" size={16} strokeWidth={2} />}
                      </button>
                    );
                  })
                ) : (
                  <div className="doubaoEmptyState small">
                    <Search size={20} />
                    <span>{voices.length ? "没有匹配的音色" : "正在加载豆包音色…"}</span>
                  </div>
                )}
              </div>

              <div className="cloudRailFooter">
                <span>当前音色</span>
                <strong title={selectedVoice?.name || "未选择"}>{selectedVoice?.name || "未选择"}</strong>
              </div>
            </aside>

            {/* 中栏：声学舞台 + 文案创作 + 底部播控（对标本地 TTS 主舞台） */}
            <section className="cloudRackPanel cloudCenterStage" aria-label="云端合成主舞台">
              <div className={`cloudStageHero${generating ? " isGenerating" : ""}${speechPlaying ? " isPlaying" : ""}`}>
                <div className="cloudStageWatermark" aria-hidden="true">DOUBAO CLOUD</div>
                <div className="cloudStageDiscWrap" aria-hidden="true">
                  <div className="cloudStageVinylRing">
                    <span
                      className="cloudStageDiscCore"
                      style={{
                        "--cloud-avatar-bg": selectedVoice ? voiceAvatarGradient(selectedVoice) : CLOUD_VOICE_AVATAR_GRADIENTS[0]
                      } as CSSProperties}
                    >
                      {selectedVoice ? selectedVoice.name.slice(0, 1) : <Cloud size={24} />}
                    </span>
                  </div>
                </div>

                <div className="cloudStageMeta">
                  <div className="cloudStageEyebrowRow">
                    <span className="cloudStageEyebrow">
                      {generating
                        ? "SYNTHESIZING · 云端正在合成"
                        : speechResult
                          ? "MASTER READY · 音频已载入"
                          : "CLOUD SYNTHESIS · DOUBAO WEB"}
                    </span>
                    <button
                      type="button"
                      className={`cloudStageAccountChip ${usableCookieCount > 0 ? "ready" : "warn"}`}
                      onClick={() => openDoubaoSubView("accounts")}
                      title={usableCookieCount > 0 ? "点击管理豆包账号池" : "点击扫码或网页登录豆包账号"}
                    >
                      <span className="cloudStageChipDot" aria-hidden="true" />
                      {usableCookieCount > 0 ? `${usableCookieCount} 个账号在线` : "点击登录豆包账号"}
                    </button>
                  </div>

                  <div className="cloudStageVoiceRow">
                    <h2>{selectedVoice?.name || "请选择左侧豆包音色"}</h2>
                    <span className="cloudStageSpecPill">24 kHz · {audioFormat.toUpperCase()}</span>
                  </div>

                  <div className="cloudStageTags">
                    {selectedVoice ? (
                      <>
                        {selectedVoice.gender && <span>{selectedVoice.gender}声</span>}
                        {selectedVoice.age && <span>{selectedVoice.age}</span>}
                        {selectedVoice.tags.slice(0, 4).map((tag) => (
                          <span key={tag}>{tag}</span>
                        ))}
                      </>
                    ) : (
                      <span>网页直连 · 免火山引擎密钥 · 零显存占用</span>
                    )}
                  </div>
                </div>

                <div className="cloudStageReadout">
                  <div>
                    <span>语速倍率</span>
                    <strong>{speedMultiplierText}</strong>
                  </div>
                  <div>
                    <span>音调偏移</span>
                    <strong>{pitch > 0 ? `+${pitch}` : pitch}</strong>
                  </div>
                </div>
              </div>

              <div className="cloudComposerSection">
                <div className="cloudComposerHeader">
                  <span className="cloudComposerLabel">
                    <Wand2 size={14} strokeWidth={1.9} />
                    <strong>配音文案</strong>
                    <small>{ttsText.length} / 5000 字</small>
                  </span>
                  <div className="cloudComposerHeaderRight">
                    <span className="cloudShortcutPill">Ctrl + Enter 合成</span>
                    {ttsText.length > 0 && (
                      <button
                        type="button"
                        className="cloudTextClearBtn"
                        onClick={() => setTtsText("")}
                      >
                        清空
                      </button>
                    )}
                    {onSendToBatch && ttsText.trim() && (
                      <button
                        type="button"
                        className="cloudTextClearBtn"
                        title="将当前文案发送至批量配音工作台分段生成"
                        onClick={() => onSendToBatch(ttsText)}
                      >
                        <Layers size={12} style={{ marginRight: 4, verticalAlign: "-2px" }} />
                        转入批量
                      </button>
                    )}
                  </div>
                </div>

                <textarea
                  className="cloudTextArea"
                  value={ttsText}
                  maxLength={5000}
                  placeholder="输入要通过豆包云端合成的文本内容（Ctrl+Enter 立即生成）"
                  onChange={(event) => setTtsText(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                      event.preventDefault();
                      if (ttsText.trim() && selectedVoiceId && !generating && usableCookieCount > 0) {
                        void onGenerateSpeech();
                      }
                    }
                  }}
                  aria-label="待合成文本"
                  aria-keyshortcuts="Control+Enter"
                />

                {usableCookieCount === 0 && (
                  <button
                    type="button"
                    className="cloudAccountAlert"
                    onClick={() => openDoubaoSubView("accounts")}
                  >
                    <KeyRound size={15} />
                    <span>当前尚无可用豆包账号，点击前往「账号管理」扫码或网页窗口登录（DPAPI 本地加密保存）</span>
                  </button>
                )}

                <div className="cloudControlDock">
                  <div className="cloudSlidersRow">
                    <label className="cloudFader">
                      <span>
                        <em>语速</em>
                        <output>{speechRate > 0 ? `+${speechRate}` : speechRate}</output>
                      </span>
                      <input
                        type="range"
                        min={-50}
                        max={100}
                        value={speechRate}
                        aria-label="云端语音合成语速"
                        aria-valuetext={speechRate === 0 ? "自然语速" : speechRate > 0 ? `加快 ${speechRate}` : `放慢 ${Math.abs(speechRate)}`}
                        onChange={(event) => setSpeechRate(Number(event.target.value))}
                      />
                    </label>
                    <label className="cloudFader">
                      <span>
                        <em>音调</em>
                        <output>{pitch > 0 ? `+${pitch}` : pitch}</output>
                      </span>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        value={pitch}
                        aria-label="云端语音合成音调"
                        aria-valuetext={pitch === 0 ? "原声音调" : pitch > 0 ? `提高 ${pitch}` : `降低 ${Math.abs(pitch)}`}
                        onChange={(event) => setPitch(Number(event.target.value))}
                      />
                    </label>
                  </div>

                  <div className="cloudActionCluster">
                    <div className="cloudFormatSegment" role="group" aria-label="输出格式">
                      {(["mp3", "wav"] as const).map((format) => (
                        <button
                          type="button"
                          key={format}
                          className={audioFormat === format ? "active" : ""}
                          aria-pressed={audioFormat === format}
                          onClick={() => setAudioFormat(format)}
                        >
                          {format.toUpperCase()}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      className="cloudGenerateBtn"
                      disabled={!ttsText.trim() || !selectedVoiceId || generating || usableCookieCount === 0}
                      onClick={() => void onGenerateSpeech()}
                    >
                      {generating ? <Loader2 className="spin" size={17} /> : <Sparkles size={17} />}
                      <span>{generating ? "云端合成中…" : "生成语音"}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* 底部工作室播控条（对标本地 TTS playerPanel） */}
              <div className={`cloudPlayerDeck${speechResult ? " hasAudio" : ""}${speechPlaying ? " isPlaying" : ""}`}>
                <button
                  type="button"
                  className="cloudPlayCircle"
                  disabled={!speechResult}
                  aria-label={speechPlaying ? "暂停预览" : "播放预览"}
                  title={speechResult ? (speechPlaying ? "暂停预览" : "立即试听") : "生成完成后可试听"}
                  onClick={() => void onToggleSpeechPlayback()}
                >
                  {speechPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                </button>

                <div className="cloudPlayerTime">
                  <span>{formatPlaybackTime(speechPlaybackTime)}</span>
                  <span>/</span>
                  <span>{formatPlaybackTime(speechDuration)}</span>
                </div>

                <div className="cloudPlayerTrack">
                  <div className="cloudPlayerTrackTop">
                    <strong>{speechResult ? selectedVoice?.name || "豆包成品音频" : "暂无云端音频"}</strong>
                    <small>
                      {speechResult
                        ? `${audioFormat.toUpperCase()} · ${speechResult.sample_rate} Hz`
                        : "合成完成后在此直接试听"}
                    </small>
                  </div>
                  <label className="cloudTimelineSlider" style={{ "--audio-progress": `${speechProgress}%` } as CSSProperties}>
                    <span className="srOnly">播放进度</span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(speechDuration, 0.01)}
                      step={0.01}
                      value={Math.min(speechPlaybackTime, Math.max(speechDuration, 0.01))}
                      disabled={!speechResult || speechDuration <= 0}
                      onChange={(event) => onSeekSpeech(Number(event.target.value))}
                    />
                  </label>
                </div>

                <div className="cloudPlayerBtns">
                  {onOpenBgmMix && (
                    <button
                      type="button"
                      className="cloudPlayerIconBtn"
                      disabled={!speechResult}
                      title="进入配乐混音台为当前云端配音叠加 BGM"
                      onClick={() => speechResult && onOpenBgmMix({
                        title: `云端 · ${selectedVoice?.name || "豆包成品"}`,
                        audioUrl: speechResult.audio_url,
                        filePath: speechResult.file_path
                      })}
                    >
                      <Music size={14} />
                      <span>配乐</span>
                    </button>
                  )}
                  {onSaveToVoiceLibrary && (
                    <button
                      type="button"
                      className="cloudPlayerIconBtn"
                      disabled={!speechResult}
                      title="将当前云端合成成品存入本地音色库用于离线克隆"
                      onClick={() => speechResult && onSaveToVoiceLibrary(
                        speechResult.file_path,
                        `豆包-${selectedVoice?.name || "音色"}`
                      )}
                    >
                      <Library size={14} />
                      <span>入音色库</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="cloudPlayerIconBtn"
                    disabled={!speechResult}
                    title={speechResult ? `打开文件：${speechResult.file_path}` : "打开输出文件"}
                    onClick={() => speechResult && void window.desktopFiles?.openPath(speechResult.file_path)}
                  >
                    <HardDrive size={14} />
                    <span>打开</span>
                  </button>
                  <button
                    type="button"
                    className="cloudPlayerIconBtn"
                    disabled={!speechResult}
                    title="在文件夹中定位"
                    aria-label="在文件夹中定位"
                    onClick={() => speechResult && void window.desktopFiles?.revealInFolder(speechResult.file_path)}
                  >
                    <FolderOpen size={14} />
                  </button>
                </div>

                <audio
                  ref={speechAudioRef}
                  preload="metadata"
                  src={speechAudioUrl}
                  onLoadedMetadata={(event) => setSpeechPlaybackDuration(event.currentTarget.duration || speechResult?.duration_seconds || 0)}
                  onTimeUpdate={(event) => setSpeechPlaybackTime(event.currentTarget.currentTime)}
                  onPlay={() => setSpeechPlaying(true)}
                  onPause={() => setSpeechPlaying(false)}
                  onEnded={() => setSpeechPlaying(false)}
                  onError={() => speechResult && setError("音频预览加载失败，输出文件可能已被移动或删除")}
                />
              </div>
            </section>

            {/* 右栏：云端通道遥测 + 合成历史（对标本地 TTS 右侧监控栏） */}
            <aside className="cloudRackPanel cloudInspectorRail" aria-label="云端通道状态与合成历史">
              <section className="cloudStatusSection">
                <div className="cloudPanelHeader">
                  <span className="cloudPanelTitle">
                    <AudioLines size={15} strokeWidth={1.9} />
                    <strong>通道状态</strong>
                  </span>
                  <span className={`cloudStatusBadge ${online && usableCookieCount > 0 ? "ready" : "warn"}`}>
                    {online && usableCookieCount > 0 ? "云端就绪" : online ? "待登录" : "离线"}
                  </span>
                </div>

                <div className="cloudTelemetryGrid">
                  <div>
                    <span>当前厂商</span>
                    <strong>豆包网页端</strong>
                  </div>
                  <div>
                    <span>本地显存</span>
                    <strong>0 GB 占用</strong>
                  </div>
                  <div>
                    <span>可用账号</span>
                    <strong>{usableCookieCount} / {cookies.length}</strong>
                  </div>
                  <div>
                    <span>累计请求</span>
                    <strong>{cookieStats?.totalRequests ?? 0} 次</strong>
                  </div>
                </div>

                <div className="cloudInspectorActions">
                  <button type="button" onClick={() => openDoubaoSubView("accounts")}>
                    <KeyRound size={13} />
                    <span>账号与 Cookie</span>
                  </button>
                  <button type="button" onClick={() => openDoubaoSubView("maintenance")}>
                    <SlidersHorizontal size={13} />
                    <span>运行参数</span>
                  </button>
                </div>
              </section>

              <section className="cloudHistorySection">
                <div className="cloudPanelHeader">
                  <span className="cloudPanelTitle">
                    <Volume2 size={15} strokeWidth={1.9} />
                    <strong>合成历史</strong>
                    <small className="cloudCountPill">{speechHistory.length}</small>
                  </span>
                  {speechHistory.length > 0 && (
                    <button
                      type="button"
                      className="cloudHistoryClearBtn"
                      onClick={() => {
                        void confirmDestructive(
                          "清空合成历史？",
                          "将清空豆包合成历史和对应音频文件。此操作无法撤销。",
                          "清空"
                        ).then((confirmed) => {
                          if (confirmed) void onClearSpeechHistory();
                        });
                      }}
                    >
                      <Trash2 size={12} />
                      <span>清空</span>
                    </button>
                  )}
                </div>

                <div className="cloudHistoryList">
                  {speechHistory.length > 0 ? (
                    speechHistory.map((item) => {
                      const active = speechResult?.file_path === item.result.file_path;
                      return (
                        <article key={item.id} className={active ? "cloudHistoryItem active" : "cloudHistoryItem"}>
                          <button
                            type="button"
                            className="cloudHistoryMain"
                            title="载入底部播放器试听"
                            onClick={() => {
                              setSpeechResult(item.result);
                              setSelectedVoiceId(item.voiceId);
                              setSpeechRate(item.speed);
                              setPitch(item.pitch);
                              setAudioFormat(item.format);
                            }}
                          >
                            <span className="cloudHistoryPlay">
                              <Play size={11} fill="currentColor" />
                            </span>
                            <span className="cloudHistoryCopy">
                              <strong>{item.voiceName}</strong>
                              <small>{item.text}</small>
                              <em>{item.format.toUpperCase()} · {formatCompactTime(item.createdAt)}</em>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="cloudHistoryDelete"
                            title="删除历史与音频"
                            aria-label="删除历史与音频"
                            onClick={() => {
                              void confirmDestructive(
                                "删除合成历史？",
                                "将删除这条合成历史和对应音频文件。此操作无法撤销。"
                              ).then((confirmed) => {
                                if (confirmed) void onDeleteSpeechHistory(item);
                              });
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </article>
                      );
                    })
                  ) : (
                    <div className="doubaoEmptyState small">
                      <Volume2 size={20} />
                      <span>暂无云端合成记录</span>
                    </div>
                  )}
                </div>
              </section>
            </aside>
          </div>
        ) : (
          /* 豆包账号池 / 运行维护子视图（100% 保留原有功能） */
          <div className="cloudSubViewShell">
            <div className="cloudSubViewHeader">
              <div>
                <strong>{tab === "accounts" ? "豆包账号与 Cookie 池" : "豆包运行维护"}</strong>
                <span>
                  {tab === "accounts"
                    ? "扫码登录、隔离网页窗口登录、多账号自动轮换与批量验证（DPAPI 加密存储）"
                    : "请求间隔与重试参数、设备标识管理及本地只读维护文档"}
                </span>
              </div>
              <button type="button" className="cloudUtilityBtn back" onClick={() => setTab("synthesis")}>
                <ChevronLeft size={15} />
                <span>返回云端合成</span>
              </button>
            </div>

            <div className="cloudSubViewScroll">
              {tab === "accounts" && (
                <div className="doubaoAccountsLayout">
                  <section className="doubaoPanel doubaoQrPanel">
                    <div className="doubaoSectionHeading">
                      <div>
                        <LogIn size={18} />
                        <span>
                          <strong>扫码登录豆包</strong>
                          <small>Cookie 只保存到本机，并由 Windows DPAPI 加密</small>
                        </span>
                      </div>
                    </div>
                    <div className="doubaoQrBody">
                      {qrSession ? (
                        <>
                          <div className="doubaoQrImage"><img src={qrSession.qrCodeImg} alt="豆包登录二维码" /></div>
                          <div className="doubaoQrSteps">
                            <div className="doubaoQrStateRow">
                              <span className={`doubaoQrState ${qrStatus?.status || "pending"}`}>
                                <Wifi size={16} />{qrStatus?.message || "等待扫描"}
                              </span>
                              {!["confirmed", "expired", "error"].includes(qrStatus?.status || "") && qrRemainingSeconds > 0 && (
                                <span className="doubaoQrCountdown">剩余 {formatPlaybackTime(qrRemainingSeconds)}</span>
                              )}
                            </div>
                            <ol>
                              <li>{qrSession.copywriting || "打开豆包或抖音 App 扫描二维码"}</li>
                              <li>在手机端确认登录</li>
                              <li>确认后将账号加密保存</li>
                            </ol>
                            {qrStatus?.status === "confirmed" && (
                              <label className="doubaoField">
                                <span>账号名称</span>
                                <input value={qrCookieName} maxLength={100} onChange={(event) => setQrCookieName(event.target.value)} />
                              </label>
                            )}
                            <div className="doubaoButtonRow">
                              {qrStatus?.status === "confirmed" ? (
                                <button
                                  type="button"
                                  className="doubaoPrimaryButton"
                                  disabled={!qrCookieName.trim() || actionBusy}
                                  onClick={() => void onConfirmQrLogin()}
                                >
                                  {pendingAction === "qr-confirm" ? <Loader2 className="spin" size={16} /> : <ShieldCheck size={16} />}
                                  <span>保存账号</span>
                                </button>
                              ) : (
                                <>
                                  {canUseWebLogin && (
                                    <button
                                      type="button"
                                      className={qrStatus?.status === "error" ? "doubaoPrimaryButton" : "doubaoSecondaryButton"}
                                      disabled={actionBusy}
                                      onClick={() => void onOpenDoubaoWebLogin()}
                                    >
                                      {pendingAction === "doubao-web-login" ? <Loader2 className="spin" size={15} /> : <Globe size={15} />}
                                      <span>{qrStatus?.status === "error" ? "改用网页窗口登录（推荐）" : "网页窗口登录"}</span>
                                    </button>
                                  )}
                                  <button type="button" className="doubaoSecondaryButton" disabled={actionBusy} onClick={() => void onStartQrLogin()}>
                                    {pendingAction === "qr-start" ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
                                    <span>刷新二维码</span>
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                className="doubaoGhostButton"
                                disabled={actionBusy}
                                onClick={() => { setQrSession(null); setQrStatus(null); setQrRemainingSeconds(0); }}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="doubaoQrEmpty">
                          <span><KeyRound size={29} /></span>
                          <strong>免手工复制 Cookie</strong>
                          <p>
                            {canUseWebLogin
                              ? "推荐「网页窗口登录」（支持豆包/抖音扫码与短信且免疫风控）；登录成功后由本机 DPAPI 加密保存。"
                              : "扫码后凭据由后端加密保存，不显示明文。"}
                          </p>
                          <div className="doubaoButtonRow center">
                            {canUseWebLogin && (
                              <button type="button" className="doubaoPrimaryButton" disabled={actionBusy} onClick={() => void onOpenDoubaoWebLogin()}>
                                {pendingAction === "doubao-web-login" ? <Loader2 className="spin" size={16} /> : <Globe size={16} />}
                                <span>网页窗口登录（推荐）</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className={canUseWebLogin ? "doubaoSecondaryButton" : "doubaoPrimaryButton"}
                              disabled={actionBusy}
                              onClick={() => void onStartQrLogin()}
                            >
                              {pendingAction === "qr-start" ? <Loader2 className="spin" size={17} /> : <LogIn size={17} />}
                              <span>直连扫码登录</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </section>

                  <section className="doubaoPanel doubaoCookieEditor">
                    <div className="doubaoSectionHeading compact">
                      <div>
                        <Plus size={18} />
                        <span>
                          <strong>{cookieDraft.id ? "编辑 Cookie" : "手工添加 Cookie"}</strong>
                          <small>适合扫码被上游拦截时使用</small>
                        </span>
                      </div>
                    </div>
                    <div className="doubaoFormGrid">
                      <label className="doubaoField">
                        <span>名称</span>
                        <input value={cookieDraft.name} maxLength={100} placeholder="例如：主账号" onChange={(event) => setCookieDraft((draft) => ({ ...draft, name: event.target.value }))} />
                      </label>
                      <label className="doubaoField">
                        <span>备注</span>
                        <input value={cookieDraft.description} maxLength={500} placeholder="可选" onChange={(event) => setCookieDraft((draft) => ({ ...draft, description: event.target.value }))} />
                      </label>
                      <label className="doubaoField wide">
                        <span>Cookie 请求头</span>
                        <textarea value={cookieDraft.value} maxLength={10000} placeholder="sessionid=...; s_v_web_id=..." onChange={(event) => setCookieDraft((draft) => ({ ...draft, value: event.target.value }))} />
                      </label>
                    </div>
                    <div className="doubaoButtonRow end">
                      {cookieDraft.id && (
                        <button type="button" className="doubaoGhostButton" onClick={() => setCookieDraft(emptyCookieDraft)}>取消编辑</button>
                      )}
                      <button
                        type="button"
                        className="doubaoPrimaryButton"
                        disabled={!cookieDraft.name.trim() || !cookieDraft.value.trim() || actionBusy}
                        onClick={() => void onSaveCookie()}
                      >
                        {pendingAction?.startsWith("cookie-save") || pendingAction === "cookie-create" ? (
                          <Loader2 className="spin" size={16} />
                        ) : (
                          <ShieldCheck size={16} />
                        )}
                        <span>{cookieDraft.id ? "保存修改" : "加密保存"}</span>
                      </button>
                    </div>
                  </section>

                  <section className="doubaoPanel doubaoCookiePool">
                    <div className="doubaoSectionHeading">
                      <div>
                        <CookieIcon size={18} />
                        <span>
                          <strong>Cookie 池</strong>
                          <small>{cookieStats?.valid || 0} 可用 · {cookieStats?.totalRequests || 0} 次请求</small>
                        </span>
                      </div>
                      <div className="doubaoButtonRow">
                        <button
                          type="button"
                          className="doubaoSecondaryButton"
                          disabled={!cookies.length || actionBusy}
                          onClick={() => void onCookieAction("cookies-test-all", () => testAllDoubaoCookies(cookies.map((_cookie, index) => index)), "全部账号验证完成")}
                        >
                          {pendingAction === "cookies-test-all" ? <Loader2 className="spin" size={15} /> : <Activity size={15} />}
                          <span>全部验证</span>
                        </button>
                        <button
                          type="button"
                          className="doubaoSecondaryButton"
                          disabled={!cookies.length || actionBusy}
                          onClick={() => void onCookieAction("cookie-rotate", () => rotateDoubaoCookie(), "已切换到下一个账号")}
                        >
                          <RotateCw size={15} /><span>轮换</span>
                        </button>
                      </div>
                    </div>
                    <div className="doubaoRotationBar">
                      <label className="doubaoCheck">
                        <input type="checkbox" checked={rotationEnabled} disabled={actionBusy} onChange={(event) => setRotationEnabled(event.target.checked)} />
                        <span>按使用次数自动轮换</span>
                      </label>
                      <label>
                        <span>每个账号</span>
                        <input type="number" min={1} max={1000} value={rotationCount} disabled={actionBusy} onChange={(event) => setRotationCount(Number(event.target.value))} />
                        <span>次</span>
                      </label>
                      <button
                        type="button"
                        className="doubaoSecondaryButton"
                        disabled={actionBusy}
                        onClick={() => void onCookieAction("rotation-save", () => configureDoubaoCookieRotation({ usageLimitEnabled: rotationEnabled, usageCountPerCookie: rotationCount }), "轮换策略已保存")}
                      >
                        <SlidersHorizontal size={15} /><span>保存策略</span>
                      </button>
                    </div>
                    <div className="doubaoCookieToolbar">
                      <label className="doubaoCheck">
                        <input
                          type="checkbox"
                          checked={allVisibleCookiesSelected}
                          onChange={(event) =>
                            setSelectedCookieIds((current) => {
                              const next = new Set(current);
                              for (const cookie of visibleCookies) event.target.checked ? next.add(cookie.id) : next.delete(cookie.id);
                              return next;
                            })
                          }
                        />
                        <span>多选 {selectedCookieIds.size ? `(${selectedCookieIds.size})` : ""}</span>
                      </label>
                      <label className="doubaoCookieSearch">
                        <Search size={14} />
                        <input value={cookieQuery} placeholder="搜索名称或备注" onChange={(event) => setCookieQuery(event.target.value)} />
                      </label>
                      <select value={cookieSort} onChange={(event) => setCookieSort(event.target.value as CookieSort)}>
                        <option value="name">按名称</option>
                        <option value="usageCount">按使用次数</option>
                        <option value="createdAt">按创建时间</option>
                      </select>
                      <button type="button" title="切换排序方向" aria-label="切换账号排序方向" onClick={() => setCookieSortAscending((current) => !current)}>
                        <SlidersHorizontal size={14} />{cookieSortAscending ? "升序" : "降序"}
                      </button>
                      <button type="button" title="切换卡片/列表视图" aria-label="切换账号视图" onClick={() => setCookieViewMode((current) => (current === "grid" ? "list" : "grid"))}>
                        <Library size={14} />{cookieViewMode === "grid" ? "列表" : "卡片"}
                      </button>
                    </div>
                    {selectedCookieIds.size > 0 && (
                      <div className="doubaoCookieBatchBar">
                        <span>已选择 {selectedCookieIds.size} 个账号</span>
                        <button type="button" disabled={actionBusy} onClick={() => void onBatchTestCookies(selectedCookieIds)}>
                          <Activity size={14} />批量验证
                        </button>
                        <button
                          type="button"
                          className="danger"
                          disabled={actionBusy}
                          onClick={() => {
                            void confirmDestructive(
                              "批量删除账号？",
                              `将删除选中的 ${selectedCookieIds.size} 个账号及其本机 Cookie 数据。此操作无法撤销。`,
                              "批量删除"
                            ).then((confirmed) => {
                              if (confirmed) void onBatchDeleteCookies();
                            });
                          }}
                        >
                          <Trash2 size={14} />批量删除
                        </button>
                      </div>
                    )}
                    <div className={`doubaoCookieList ${cookieViewMode}`}>
                      {visibleCookies.length ? (
                        visibleCookies.map((cookie) => (
                          <article key={cookie.id} className={`doubaoCookieCard ${cookie.status.isActive ? "active" : ""} ${cookie.status.isDisabled ? "disabled" : ""}`}>
                            <div className="doubaoCookieHeader">
                              <label className="doubaoCookieSelect" title="选择账号">
                                <input
                                  type="checkbox"
                                  checked={selectedCookieIds.has(cookie.id)}
                                  onChange={(event) =>
                                    setSelectedCookieIds((current) => {
                                      const next = new Set(current);
                                      event.target.checked ? next.add(cookie.id) : next.delete(cookie.id);
                                      return next;
                                    })
                                  }
                                />
                              </label>
                              <span className="doubaoCookieIcon"><CookieIcon size={18} /></span>
                              <div>
                                <strong>{cookie.name}</strong>
                                <small>{cookie.valuePreview || "已加密"} · {cookie.description || "无备注"}</small>
                              </div>
                              <span className={`doubaoStatusPill ${cookie.status.isDisabled ? "disabled" : cookie.status.isValid ? "ready" : "failed"}`}>
                                {cookie.status.isDisabled ? "已停用" : cookie.status.isActive ? "当前使用" : cookie.status.isValid ? "可用" : "无效"}
                              </span>
                            </div>
                            <div className="doubaoCookieMetrics">
                              <span><em>调用</em><strong>{cookie.usage.usageCount}</strong></span>
                              <span><em>成功</em><strong>{cookie.usage.successCount}</strong></span>
                              <span><em>失败</em><strong>{cookie.usage.failureCount}</strong></span>
                              <span><em>验证</em><strong>{formatDate(cookie.status.lastValidated)}</strong></span>
                            </div>
                            {cookie.status.lastError && <div className="doubaoCardError">{cookie.status.lastError}</div>}
                            {expandedCookieId === cookie.id && (
                              <div className="doubaoCookieDetail">
                                <span><em>创建</em><strong>{formatDate(cookie.metadata.createdAt)}</strong></span>
                                <span><em>更新</em><strong>{formatDate(cookie.metadata.updatedAt)}</strong></span>
                                <span><em>最近使用</em><strong>{formatDate(cookie.usage.lastUsed)}</strong></span>
                                <span><em>分钟上限</em><strong>{cookie.limits.maxRequestsPerMinute}</strong></span>
                                <span><em>优先级 / 权重</em><strong>{cookie.metadata.priority} / {cookie.metadata.weight}</strong></span>
                                <span><em>总上限</em><strong>{cookie.limits.customUsageLimit || "不限"}</strong></span>
                              </div>
                            )}
                            <div className="doubaoCookieActions">
                              <button
                                type="button"
                                onClick={() => void onCookieAction(`activate-${cookie.id}`, () => rotateDoubaoCookie(cookie.id), "已切换当前账号")}
                                disabled={actionBusy || cookie.status.isDisabled || cookie.status.isActive}
                              >
                                设为当前
                              </button>
                              <button type="button" disabled={actionBusy} onClick={() => void onCookieAction(`test-${cookie.id}`, () => testDoubaoCookie(cookie.id), "账号验证完成")}>验证</button>
                              <button type="button" disabled={actionBusy} onClick={() => void onEditCookie(cookie.id)}>编辑</button>
                              <button type="button" aria-expanded={expandedCookieId === cookie.id} onClick={() => setExpandedCookieId((current) => (current === cookie.id ? "" : cookie.id))}>
                                {expandedCookieId === cookie.id ? "收起详情" : "详情"}
                              </button>
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void onCookieAction(`toggle-${cookie.id}`, () => toggleDoubaoCookie(cookie.id), cookie.status.isDisabled ? "账号已启用" : "账号已停用")}
                              >
                                {cookie.status.isDisabled ? "启用" : "停用"}
                              </button>
                              <label className="doubaoLimitInput">
                                <span>总限制</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={10000}
                                  disabled={actionBusy}
                                  value={usageLimits[cookie.id] ?? 0}
                                  onChange={(event) => setUsageLimits((values) => ({ ...values, [cookie.id]: Number(event.target.value) }))}
                                />
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void onCookieAction(`limit-${cookie.id}`, () => setDoubaoCookieUsageLimit(cookie.id, usageLimits[cookie.id] ?? 0), "账号总限制已保存")}
                                >
                                  保存
                                </button>
                              </label>
                              <button
                                type="button"
                                className="danger"
                                disabled={actionBusy}
                                onClick={() => {
                                  void confirmDestructive("删除账号？", `将删除“${cookie.name}”及其本机 Cookie 数据。此操作无法撤销。`).then((confirmed) => {
                                    if (confirmed) void onCookieAction(`delete-${cookie.id}`, () => deleteDoubaoCookie(cookie.id), "账号已删除");
                                  });
                                }}
                              >
                                <Trash2 size={14} />删除
                              </button>
                            </div>
                          </article>
                        ))
                      ) : (
                        <div className="doubaoEmptyState">
                          <CookieIcon size={26} />
                          <strong>{cookies.length ? "没有匹配账号" : "还没有账号"}</strong>
                          <span>{cookies.length ? "换一个搜索词试试" : "扫码登录或在上方手工添加 Cookie"}</span>
                        </div>
                      )}
                    </div>
                    {cookies.length > 0 && (
                      <button
                        type="button"
                        className="doubaoDangerLink"
                        disabled={actionBusy}
                        onClick={() => {
                          void confirmDestructive("清空全部 Cookie？", "将清空全部豆包账号和本机 Cookie 数据。此操作无法撤销。", "全部清空").then((confirmed) => {
                            if (confirmed) void onCookieAction("cookies-clear", clearDoubaoCookies, "全部 Cookie 已清空");
                          });
                        }}
                      >
                        <Trash2 size={14} />清空全部 Cookie
                      </button>
                    )}
                  </section>
                </div>
              )}

              {tab === "maintenance" && (
                <div className="doubaoMaintenanceLayout">
                  <section className="doubaoPanel doubaoRuntimeSettings">
                    <div className="doubaoSectionHeading">
                      <div>
                        <SlidersHorizontal size={18} />
                        <span>
                          <strong>豆包运行参数</strong>
                          <small>保存后新任务立即使用</small>
                        </span>
                      </div>
                    </div>
                    <div className="doubaoSettingsGrid">
                      <label className="doubaoField">
                        <span>请求间隔延迟</span>
                        <input type="number" min={0} max={60} step={0.5} value={legacySettings.tts.requestIntervalDelay} onChange={(event) => setLegacySettings((settings) => ({ ...settings, tts: { ...settings.tts, requestIntervalDelay: Number(event.target.value) } }))} />
                        <small>降低连续云端请求触发风控的概率，单位秒</small>
                      </label>
                      <label className="doubaoField">
                        <span>失败重试次数</span>
                        <input type="number" min={0} max={5} value={legacySettings.tts.maxRetries} onChange={(event) => setLegacySettings((settings) => ({ ...settings, tts: { ...settings.tts, maxRetries: Number(event.target.value) } }))} />
                        <small>单次合成最多额外重试 5 次</small>
                      </label>
                    </div>
                    <details className="doubaoLegacyFold" style={{ marginTop: 12 }}>
                      <summary style={{ cursor: "pointer", fontSize: 12, opacity: 0.72 }}>
                        历史兼容参数（阅读 Legado 接口保留项）
                      </summary>
                      <div className="doubaoSettingsGrid" style={{ marginTop: 10 }}>
                        <label className="doubaoField">
                          <span>阅读请求延迟</span>
                          <input type="number" min={0} max={60} value={legacySettings.tts.requestDelay} onChange={(event) => setLegacySettings((settings) => ({ ...settings, tts: { ...settings.tts, requestDelay: Number(event.target.value) } }))} />
                          <small>仅供旧版阅读接口兼容使用，单位秒</small>
                        </label>
                        <label className="doubaoField">
                          <span>正文缓存并发</span>
                          <input type="number" min={1} max={50} value={legacySettings.prefetch.cacheConcurrent} onChange={(event) => setLegacySettings((settings) => ({ ...settings, prefetch: { ...settings.prefetch, cacheConcurrent: Number(event.target.value) } }))} />
                          <small>仅影响历史正文预抓取并发上限</small>
                        </label>
                      </div>
                    </details>
                    <div className="doubaoButtonRow end">
                      <button type="button" className="doubaoSecondaryButton" onClick={() => void runAction("legacy-reset", resetDoubaoLegacySettings, "已恢复默认参数").then((result) => { if (result) setLegacySettings(result); })}>
                        <RefreshCw size={15} /><span>恢复默认</span>
                      </button>
                      <button type="button" className="doubaoPrimaryButton" disabled={pendingAction === "legacy-settings-save"} onClick={() => void onSaveLegacySettings()}>
                        {pendingAction === "legacy-settings-save" ? <Loader2 className="spin" size={16} /> : <ShieldCheck size={16} />}
                        <span>保存参数</span>
                      </button>
                    </div>
                  </section>

                  <section className="doubaoPanel doubaoDeviceCard">
                    <div className="doubaoSectionHeading compact">
                      <div>
                        <ShieldCheck size={18} />
                        <span>
                          <strong>豆包设备标识</strong>
                          <small>WebSocket 请求身份的一部分</small>
                        </span>
                      </div>
                    </div>
                    {deviceId ? (
                      <div className="doubaoDeviceValues">
                        <label>
                          <span>Device ID</span>
                          <code>{deviceId.deviceId}</code>
                          <button type="button" title="复制 Device ID" aria-label="复制 Device ID" onClick={() => void copyText(deviceId.deviceId, "Device ID")}><Clipboard size={14} /></button>
                        </label>
                        <label>
                          <span>Web ID</span>
                          <code>{deviceId.webId}</code>
                          <button type="button" title="复制 Web ID" aria-label="复制 Web ID" onClick={() => void copyText(deviceId.webId, "Web ID")}><Clipboard size={14} /></button>
                        </label>
                        <label className="doubaoCheck">
                          <input type="checkbox" checked={deviceId.autoGenerate} onChange={(event) => void runAction("device-auto", () => setDoubaoDeviceIdAutoGenerate(event.target.checked), "设备 ID 策略已更新").then((result) => { if (result) setDeviceId(result); })} />
                          <span>每次请求自动生成新设备 ID</span>
                        </label>
                        <button type="button" className="doubaoSecondaryButton" onClick={() => void runAction("device-regenerate", regenerateDoubaoDeviceId, "设备 ID 已重新生成").then((result) => { if (result) setDeviceId(result); })}>
                          <RotateCw size={15} /><span>立即重新生成</span>
                        </button>
                      </div>
                    ) : (
                      <div className="doubaoEmptyState small"><Loader2 className="spin" size={22} /><span>正在读取设备标识</span></div>
                    )}
                  </section>

                  <section className="doubaoPanel doubaoDocsPanel">
                    <div className="doubaoSectionHeading">
                      <div>
                        <FileText size={18} />
                        <span>
                          <strong>本地维护文档</strong>
                          <small>不加载上游远程公告或可执行内容</small>
                        </span>
                      </div>
                    </div>
                    <div className="doubaoDocsToolbar">
                      <label>
                        <Search size={15} />
                        <input
                          value={documentQuery}
                          placeholder="搜索文档名称或正文"
                          aria-label="搜索维护文档"
                          onChange={(event) => setDocumentQuery(event.target.value)}
                          onKeyDown={(event) => { if (event.key === "Enter") void onSearchDocuments(); }}
                        />
                      </label>
                      {documentQuery.trim() && (
                        <button type="button" className="doubaoGhostButton" disabled={pendingAction === "docs-search"} onClick={() => { setDocumentQuery(""); void onSearchDocuments(""); }}>清除</button>
                      )}
                      <button type="button" className="doubaoSecondaryButton" disabled={pendingAction === "docs-search"} onClick={() => void onSearchDocuments()}>
                        {pendingAction === "docs-search" ? <Loader2 className="spin" size={15} /> : <Search size={15} />}
                        <span>{pendingAction === "docs-search" ? "搜索中" : "搜索"}</span>
                      </button>
                    </div>
                    <div className="doubaoDocsLayout">
                      <div className="doubaoDocList">
                        {documentsLoading ? (
                          <div className="doubaoEmptyState small">
                            <Loader2 className="spin" size={21} />
                            <strong>正在读取维护文档</strong>
                            <span>只读取当前项目内的说明文件。</span>
                          </div>
                        ) : documents.length ? (
                          documents.map((document) => (
                            <button
                              type="button"
                              key={document.id}
                              className={selectedDocument?.id === document.id ? "active" : ""}
                              aria-pressed={selectedDocument?.id === document.id}
                              onClick={() => void onOpenDocument(document.id)}
                            >
                              <FileText size={16} />
                              <span>
                                <strong>{document.name}</strong>
                                <small>{document.path} · {formatBytes(document.size)}</small>
                              </span>
                            </button>
                          ))
                        ) : (
                          <div className="doubaoEmptyState small">
                            <Search size={21} />
                            <strong>{documentQuery.trim() ? "没有匹配的维护文档" : "暂无本地维护文档"}</strong>
                            <span>{documentQuery.trim() ? "换一个关键词，或清除搜索条件后重试。" : "本版本没有可展示的项目说明文件。"}</span>
                          </div>
                        )}
                      </div>
                      <article className="doubaoDocContent">
                        {selectedDocument ? (
                          <>
                            <header><strong>{selectedDocument.name}</strong><span>{selectedDocument.path}</span></header>
                            <pre>{selectedDocument.content}</pre>
                          </>
                        ) : (
                          <div className="doubaoEmptyState fill"><FileText size={26} /><strong>选择文档阅读</strong></div>
                        )}
                      </article>
                    </div>
                  </section>

                  <section className="doubaoPanel doubaoSafetyCard">
                    <div className="doubaoSectionHeading compact">
                      <div>
                        <ShieldCheck size={18} />
                        <span>
                          <strong>维护版安全边界</strong>
                          <small>已替换上游高风险自更新链路</small>
                        </span>
                      </div>
                    </div>
                    <ul>
                      <li>Cookie 使用 Windows DPAPI 加密，不写明文配置。</li>
                      <li>远程公告与远程文档已改为本地只读内容。</li>
                      <li>不支持上传 ZIP 覆盖正在运行的程序，更新由 Electron 安全流程负责。</li>
                      <li>豆包网页接口未提供稳定性承诺，协议变更集中在独立适配层维护。</li>
                    </ul>
                    <button
                      type="button"
                      className="doubaoSecondaryButton"
                      onClick={() => {
                        void confirmDestructive(
                          "清理任务日志缓存？",
                          "将删除本机保存的豆包任务日志缓存，不影响任务记录和已生成音频。此操作无法撤销。",
                          "清理缓存"
                        ).then((confirmed) => {
                          if (confirmed) void runAction("clean-logs", cleanDoubaoLogCache, "任务日志缓存已清理");
                        });
                      }}
                    >
                      <Trash2 size={15} /><span>清理任务日志缓存</span>
                    </button>
                  </section>
                </div>
              )}
            </div>
          </div>
        )
      ) : (
        /* 待接入云端厂商标准接口预留工作台 */
        <div className="cloudVendorStudio">
          <section className="cloudRackPanel cloudVendorMain" aria-label={`${activeProvider.name} 接口预留详情`}>
            <div className="cloudVendorHero">
              <div className="cloudVendorWatermark" aria-hidden="true">{activeProvider.engineId.toUpperCase()}</div>
              <span
                className="cloudVendorEmblem"
                style={{ "--vendor-hue": activeProvider.accentHue } as CSSProperties}
                aria-hidden="true"
              >
                {activeProvider.monogram}
              </span>
              <div className="cloudVendorHeroCopy">
                <div className="cloudVendorEyebrowRow">
                  <span className="cloudVendorStatusBadge">
                    <Lock size={11} strokeWidth={2.2} />
                    待接入 · 接口预留
                  </span>
                  <span className="cloudVendorOrg">{activeProvider.vendor}</span>
                </div>
                <h2>{activeProvider.name}</h2>
                <p>{activeProvider.description}</p>
                <div className="cloudVendorCapabilities">
                  {activeProvider.capabilities.map((capability) => (
                    <span key={capability}>{capability}</span>
                  ))}
                </div>
              </div>
            </div>

            <div className="cloudVendorPreviewGrid">
              <section className="cloudVendorCard">
                <header>
                  <div>
                    <KeyRound size={15} />
                    <strong>鉴权与接入配置预览</strong>
                  </div>
                  <code>{activeProvider.engineId}</code>
                </header>

                <div className="cloudVendorSpecStrip">
                  <div>
                    <span>认证方式</span>
                    <strong>{activeProvider.authSummary}</strong>
                  </div>
                  <div>
                    <span>输出规格</span>
                    <strong>{activeProvider.sampleRate} · {activeProvider.formats.join(" / ")}</strong>
                  </div>
                </div>

                <div className="cloudVendorEndpoint">
                  <span>标准接口端点</span>
                  <code>{activeProvider.endpointPreview}</code>
                </div>

                <div className="cloudVendorFormPreview">
                  {activeProvider.configFields.map((field) => (
                    <label key={field.key} className="cloudPreviewField">
                      <span>{field.label}</span>
                      <input
                        type={field.secret ? "password" : "text"}
                        disabled
                        value=""
                        placeholder={field.placeholder}
                      />
                    </label>
                  ))}
                </div>

                <div className="cloudVendorPreviewNotice">
                  <ShieldCheck size={15} />
                  <span>后端适配器上线后，将在此直接开放密钥填写（Windows DPAPI 加密）、连通性测试与云端音色拉取。</span>
                </div>
              </section>

              <section className="cloudVendorCard">
                <header>
                  <div>
                    <Layers size={15} />
                    <strong>接入后联动工作台</strong>
                  </div>
                  <span>统一引擎协议</span>
                </header>

                <ul className="cloudVendorTargetList">
                  {activeProvider.plannedSyncTargets.map((target) => (
                    <li key={target}>
                      <CheckCircle2 size={14} />
                      <span>{target}</span>
                    </li>
                  ))}
                </ul>

                <div className="cloudVendorAdapterNote">
                  <strong>适配说明</strong>
                  <p>{activeProvider.adapterNotes}</p>
                </div>

                <div className="cloudVendorCtaRow">
                  <button
                    type="button"
                    className="cloudGenerateBtn"
                    onClick={() => selectProvider("doubao")}
                  >
                    <Sparkles size={16} />
                    <span>切回已就绪的豆包 TTS</span>
                  </button>
                </div>
              </section>
            </div>
          </section>

          <aside className="cloudRackPanel cloudVendorDirectory" aria-label="云端厂商接入清单">
            <div className="cloudPanelHeader">
              <span className="cloudPanelTitle">
                <Cpu size={15} strokeWidth={1.9} />
                <strong>云端厂商矩阵</strong>
              </span>
              <small className="cloudCountPill">{CLOUD_TTS_PROVIDERS.length}</small>
            </div>

            <div className="cloudVendorGroup">
              <span className="cloudVendorGroupLabel">已实现 · 立即可用 ({READY_CLOUD_PROVIDERS.length})</span>
              {READY_CLOUD_PROVIDERS.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  className={selectedProviderId === provider.id ? "cloudVendorDirItem ready active" : "cloudVendorDirItem ready"}
                  onClick={() => selectProvider(provider.id)}
                >
                  <span className="cloudVendorDirMono" style={{ "--vendor-hue": provider.accentHue } as CSSProperties}>
                    {provider.monogram}
                  </span>
                  <span className="cloudVendorDirCopy">
                    <strong>{provider.name}</strong>
                    <small>{usableCookieCount > 0 ? `${usableCookieCount} 账号在线` : "点击进入登录"}</small>
                  </span>
                  <em className="cloudProviderTag ready">就绪</em>
                </button>
              ))}
            </div>

            <div className="cloudVendorGroup scrollable">
              <span className="cloudVendorGroupLabel">等待接入 ({PLANNED_CLOUD_PROVIDERS.length})</span>
              {PLANNED_CLOUD_PROVIDERS.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  className={selectedProviderId === provider.id ? "cloudVendorDirItem planned active" : "cloudVendorDirItem planned"}
                  onClick={() => selectProvider(provider.id)}
                >
                  <span className="cloudVendorDirMono" style={{ "--vendor-hue": provider.accentHue } as CSSProperties}>
                    {provider.monogram}
                  </span>
                  <span className="cloudVendorDirCopy">
                    <strong>{provider.name}</strong>
                    <small>{provider.pillSub}</small>
                  </span>
                  <em className="cloudProviderTag planned">预留</em>
                </button>
              ))}
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
