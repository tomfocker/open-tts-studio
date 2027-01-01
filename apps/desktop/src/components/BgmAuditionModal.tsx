import {
  AlertCircle,
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Crown,
  Download,
  FileAudio2,
  FolderOpen,
  Globe,
  Heart,
  Library,
  Loader2,
  LogOut,
  Mic,
  Music,
  Pause,
  Play,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
  UserCheck,
  Volume2,
  VolumeX,
  X
} from "lucide-react";
import { type ChangeEvent, type DragEvent, type FormEvent, useEffect, useRef, useState } from "react";

import {
  convertNcmFile,
  downloadOnlineBgm,
  fetchNeteaseAuthStatus,
  logoutNeteaseAccount,
  pollNeteaseQrLogin,
  resolveBgmAssetUrl,
  mixAudioWithBgm,
  searchOnlineBgm,
  startNeteaseQrLogin,
  toBgmPreviewUrl,
  toDouyinBgmPreviewUrl
} from "../api";
import type { AppTheme, GlobalBgmMixTarget } from "../app-types";
import type { ConfirmationRequest } from "../ConfirmationDialog";
import type {
  BgmClipUpdatePayload,
  BgmImportResult,
  BgmMixResponse,
  BgmOutputFormat,
  BgmSearchItem,
  BgmSearchScope,
  DouyinBgmSourceMode,
  DouyinBgmState,
  DouyinBgmSyncSettings,
  DouyinBgmTrack,
  NeteaseAccountStatus,
  NeteaseQrPollResult,
  NeteaseQrStartResult,
  SavedBgmClip
} from "../types";
import { AudioWaveform, clampWaveformRatio, formatWaveformClock } from "./AudioWaveform";
import { BgmLibraryManagerPanel } from "./BgmLibraryManagerPanel";
import {
  BgmBedController,
  BgmEnsembleController,
  type BgmMixSettings,
  type BgmTrack,
  decodeBgmArrayBuffer,
  decodeBgmFile,
  normalizeBgmSelection,
  renderMixedWavBlob,
  renderTrimmedBgmWavBlob
} from "../utils/bgmMixer";
import "./bgm-audition.css";

export type BgmVoiceSourceKind = "generated" | "voice_sample";
type BgmSourceTab = "local" | "library" | "search" | "douyin" | "ncm";

const BGM_OUTPUT_FORMAT_KEY = "open-tts-bgm-output-format";
const QUICK_SEARCH_PRESETS = [
  "治愈钢琴",
  "轻音乐 BGM",
  "Vlog 轻快",
  "古风纯音乐",
  "电影感氛围",
  "节奏卡点"
];

function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function isNcmFile(file: File): boolean {
  return file.name.toLowerCase().endsWith(".ncm");
}

function readStoredOutputFormat(): BgmOutputFormat {
  try {
    const raw = window.localStorage.getItem(BGM_OUTPUT_FORMAT_KEY);
    if (raw === "wav" || raw === "mp3") return raw;
  } catch {
    // ignore storage failures
  }
  return "mp3";
}

export type BgmAuditionModalProps = {
  open: boolean;
  theme: AppTheme;
  tracks: BgmTrack[];
  activeTrackId: string | null;
  savedClips: SavedBgmClip[];
  loadingSavedClipId: string | null;
  mixSettings: BgmMixSettings;
  hasGeneratedAudio: boolean;
  generatedAudioLabel: string;
  hasVoiceSample: boolean;
  voiceSampleLabel: string;
  loadVoiceBuffer: (kind: BgmVoiceSourceKind) => Promise<AudioBuffer>;
  onAddTrack: (track: BgmTrack) => void;
  onSelectTrack: (trackId: string) => void;
  onRemoveTrack: (trackId: string) => void;
  onUpdateTrackTrim: (trackId: string, startSeconds: number, endSeconds: number) => void;
  onSaveClipToLibrary: (payload: {
    blob: Blob;
    name: string;
    sourceName: string;
    durationSeconds: number;
    sourceTrimStartSeconds: number;
    sourceTrimEndSeconds: number;
  }) => Promise<SavedBgmClip>;
  onRegisterSavedClip?: (clip: SavedBgmClip) => void;
  onLoadSavedClip: (clip: SavedBgmClip) => Promise<void>;
  onUpdateSavedClip: (clipId: string, payload: BgmClipUpdatePayload) => Promise<SavedBgmClip>;
  onDeleteSavedClip: (clipId: string) => Promise<void>;
  onBatchDeleteSavedClips: (clipIds: string[]) => Promise<void>;
  onRefreshSavedClips: () => Promise<void>;
  externalVoiceTarget?: GlobalBgmMixTarget | null;
  onMixArchived?: (result: BgmMixResponse) => void;
  onSendClipToSeparation?: (clip: SavedBgmClip) => void;
  requestConfirmation?: (request: ConfirmationRequest) => Promise<boolean>;
  onChangeMixSettings: (updater: (prev: BgmMixSettings) => BgmMixSettings) => void;
  onClose: () => void;
};

type NcmBatchEntry = {
  id: string;
  fileName: string;
  status: "converting" | "done" | "error";
  result?: BgmImportResult;
  error?: string;
};

export function BgmAuditionModal({
  open,
  theme,
  tracks,
  activeTrackId,
  savedClips,
  loadingSavedClipId,
  mixSettings,
  hasGeneratedAudio,
  generatedAudioLabel,
  hasVoiceSample,
  voiceSampleLabel,
  loadVoiceBuffer,
  onAddTrack,
  onSelectTrack,
  onRemoveTrack,
  onUpdateTrackTrim,
  onSaveClipToLibrary,
  onRegisterSavedClip,
  onLoadSavedClip,
  onUpdateSavedClip,
  onDeleteSavedClip,
  onBatchDeleteSavedClips,
  onRefreshSavedClips,
  externalVoiceTarget = null,
  onMixArchived,
  onSendClipToSeparation,
  requestConfirmation,
  onChangeMixSettings,
  onClose
}: BgmAuditionModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ncmInputRef = useRef<HTMLInputElement | null>(null);
  const soloPlayerRef = useRef<BgmBedController | null>(null);
  const ensemblePlayerRef = useRef<BgmEnsembleController | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const [sourceTab, setSourceTab] = useState<BgmSourceTab>("local");
  const [outputFormat, setOutputFormat] = useState<BgmOutputFormat>(readStoredOutputFormat);
  const [backendDuckingEnabled, setBackendDuckingEnabled] = useState(true);
  const [backendDuckingDb, setBackendDuckingDb] = useState(10);
  const [backendMixFormat, setBackendMixFormat] = useState<"wav" | "mp3">("mp3");
  const [archivingBackendMix, setArchivingBackendMix] = useState(false);

  // Local import & trim state
  const [dragOver, setDragOver] = useState(false);
  const [importing, setImporting] = useState(false);
  const [soloPlaying, setSoloPlaying] = useState(false);
  const [bgmPlayhead, setBgmPlayhead] = useState(0);
  const [clipNameDraft, setClipNameDraft] = useState("");
  const [libraryFilter, setLibraryFilter] = useState("");
  const [savingClip, setSavingClip] = useState(false);
  const [exportingTrim, setExportingTrim] = useState(false);
  const [deletingClipId, setDeletingClipId] = useState<string | null>(null);

  // Online search & download state
  const [searchQuery, setSearchQuery] = useState("");
  const [searchScope, setSearchScope] = useState<BgmSearchScope>("all");
  const [shortOnly, setShortOnly] = useState(true);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<BgmSearchItem[]>([]);
  const [searchWarnings, setSearchWarnings] = useState<string[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [previewTrackKey, setPreviewTrackKey] = useState<string | null>(null);
  const [previewLoadingKey, setPreviewLoadingKey] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  // NetEase account & QR login state
  const [neteaseAccount, setNeteaseAccount] = useState<NeteaseAccountStatus>({
    logged_in: false,
    nickname: "",
    avatar_url: "",
    vip_type: 0,
    is_vip: false,
    updated_at: ""
  });
  const [neteaseAuthBusy, setNeteaseAuthBusy] = useState(false);
  const [webLoginBusy, setWebLoginBusy] = useState(false);
  const [qrPanelOpen, setQrPanelOpen] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrSession, setQrSession] = useState<NeteaseQrStartResult | null>(null);
  const [qrPollState, setQrPollState] = useState<NeteaseQrPollResult | null>(null);
  const qrPollInFlightRef = useRef(false);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const searchScopeRef = useRef(searchScope);
  searchScopeRef.current = searchScope;

  // NCM converter state
  const [ncmDragOver, setNcmDragOver] = useState(false);
  const [ncmSaveToLibrary, setNcmSaveToLibrary] = useState(false);
  const [ncmConverting, setNcmConverting] = useState(false);
  const [ncmEntries, setNcmEntries] = useState<NcmBatchEntry[]>([]);
  const [loadingConvertedPath, setLoadingConvertedPath] = useState<string | null>(null);
  const [lastConvertedFilePath, setLastConvertedFilePath] = useState<string | null>(null);

  // Douyin persistent login & collected music sync state
  const [douyinState, setDouyinState] = useState<DouyinBgmState | null>(null);
  const [douyinLoginBusy, setDouyinLoginBusy] = useState(false);
  const [douyinActionKey, setDouyinActionKey] = useState<string | null>(null);
  const douyinAutoSyncedOpenRef = useRef(false);

  // Ensemble audition state
  const [voiceSource, setVoiceSource] = useState<BgmVoiceSourceKind>(() =>
    hasGeneratedAudio ? "generated" : "voice_sample"
  );
  const [ensembleLoading, setEnsembleLoading] = useState(false);
  const [ensemblePlaying, setEnsemblePlaying] = useState(false);
  const [ensembleElapsed, setEnsembleElapsed] = useState(0);
  const [ensembleTotal, setEnsembleTotal] = useState(0);
  const [bgmMutedAb, setBgmMutedAb] = useState(false);
  const [exportingMix, setExportingMix] = useState(false);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [libraryStopSignal, setLibraryStopSignal] = useState(0);

  const activeTrack = tracks.find((t) => t.id === activeTrackId) ?? tracks[0] ?? null;

  useEffect(() => {
    try {
      window.localStorage.setItem(BGM_OUTPUT_FORMAT_KEY, outputFormat);
    } catch {
      // ignore
    }
    if (window.desktopDouyinBgm?.updateSettings && douyinState && douyinState.settings.outputFormat !== outputFormat) {
      void window.desktopDouyinBgm.updateSettings({ outputFormat }).then(setDouyinState).catch(() => undefined);
    }
  }, [outputFormat]);

  useEffect(() => {
    if (activeTrack) {
      setClipNameDraft(
        activeTrack.name.endsWith("片段") ? activeTrack.name : `${activeTrack.name} 片段`
      );
    } else {
      setClipNameDraft("");
    }
  }, [activeTrack?.id, activeTrack?.name]);

  useEffect(() => {
    if (voiceSource === "generated" && !hasGeneratedAudio && hasVoiceSample) {
      setVoiceSource("voice_sample");
    } else if (voiceSource === "voice_sample" && !hasVoiceSample && hasGeneratedAudio) {
      setVoiceSource("generated");
    }
  }, [hasGeneratedAudio, hasVoiceSample, voiceSource]);

  const stopOnlinePreview = () => {
    const audio = previewAudioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    setPreviewTrackKey(null);
    setPreviewLoadingKey(null);
  };

  const stopAllAuditions = () => {
    soloPlayerRef.current?.stop(0);
    ensemblePlayerRef.current?.stop();
    stopOnlinePreview();
    setSoloPlaying(false);
    setEnsemblePlaying(false);
    setEnsembleElapsed(0);
    setLibraryStopSignal((n) => n + 1);
  };

  useEffect(() => {
    if (!open) {
      stopAllAuditions();
      setQrPanelOpen(false);
      setQrSession(null);
      setQrPollState(null);
      douyinAutoSyncedOpenRef.current = false;
      return;
    }
    void fetchNeteaseAuthStatus(false)
      .then((status) => setNeteaseAccount(status))
      .catch(() => undefined);

    const douyinBridge = window.desktopDouyinBgm;
    if (!douyinBridge) return;
    const unsubscribe = douyinBridge.onStateChanged(({ state, addedClips }) => {
      setDouyinState(state);
      if (Array.isArray(addedClips)) {
        for (const clip of addedClips) {
          onRegisterSavedClip?.(clip);
        }
      }
    });
    void douyinBridge
      .getState()
      .then((state) => {
        setDouyinState(state);
        if (
          state.account.loggedIn &&
          state.settings.autoSyncOnOpen &&
          !state.needsVerification &&
          !state.syncing &&
          !douyinAutoSyncedOpenRef.current
        ) {
          douyinAutoSyncedOpenRef.current = true;
          void douyinBridge.syncNow().then((res) => {
            setDouyinState(res.state);
            if (Array.isArray(res.addedClips) && res.addedClips.length > 0) {
              for (const clip of res.addedClips) {
                onRegisterSavedClip?.(clip);
              }
              setFeedback(`抖音收藏已自动增量入库 ${res.addedClips.length} 首新配乐。`);
            }
          }).catch(() => undefined);
        }
      })
      .catch(() => undefined);

    return () => {
      unsubscribe?.();
    };
  }, [open]);

  // Poll NetEase QR login status while QR panel is open
  useEffect(() => {
    if (!open || !qrPanelOpen || !qrSession) {
      return;
    }
    if (qrPollState?.status === "confirmed" || qrPollState?.status === "expired") {
      return;
    }
    let cancelled = false;
    const pollOnce = async () => {
      if (cancelled || qrPollInFlightRef.current) return;
      qrPollInFlightRef.current = true;
      try {
        const res = await pollNeteaseQrLogin(qrSession.session_id);
        if (cancelled) return;
        setQrPollState(res);
        if (res.status === "confirmed" && res.account) {
          setNeteaseAccount(res.account);
          setQrPanelOpen(false);
          setQrSession(null);
          setFeedback(res.message);
          setError(null);
          if (searchQueryRef.current.trim()) {
            void executeSearch(searchQueryRef.current, searchScopeRef.current);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setQrPollState({
            status: "error",
            message: err instanceof Error ? err.message : "轮询扫码状态失败",
            nickname: "",
            avatar_url: ""
          });
        }
      } finally {
        qrPollInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void pollOnce();
    }, 1800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, qrPanelOpen, qrSession, qrPollState?.status]);

  useEffect(() => {
    return () => {
      soloPlayerRef.current?.dispose();
      ensemblePlayerRef.current?.dispose();
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current.removeAttribute("src");
        previewAudioRef.current = null;
      }
    };
  }, []);

  // Live volume updates during active audition
  useEffect(() => {
    if (soloPlaying && soloPlayerRef.current) {
      soloPlayerRef.current.setVolume(mixSettings.bgmVolume > 0.02 ? mixSettings.bgmVolume : 0.65);
    }
    if (ensemblePlaying && ensemblePlayerRef.current) {
      ensemblePlayerRef.current.setVoiceVolume(mixSettings.voiceVolume);
      ensemblePlayerRef.current.setBgmVolume(bgmMutedAb ? 0 : mixSettings.bgmVolume);
    }
    if (previewTrackKey && previewAudioRef.current) {
      previewAudioRef.current.volume = Math.max(0.15, Math.min(1, mixSettings.bgmVolume > 0.05 ? mixSettings.bgmVolume : 0.7));
    }
  }, [bgmMutedAb, ensemblePlaying, mixSettings.bgmVolume, mixSettings.voiceVolume, previewTrackKey, soloPlaying]);

  if (!open) {
    return null;
  }

  const loadImportedResultIntoWaveform = async (imported: BgmImportResult) => {
    const response = await fetch(resolveBgmAssetUrl(imported.audio_url));
    if (!response.ok) {
      throw new Error(`无法读取转换后的音频流（HTTP ${response.status}）。`);
    }
    const bytes = await response.arrayBuffer();
    const decoded = await decodeBgmArrayBuffer(bytes, {
      name: imported.name,
      fileSizeBytes: imported.file_size_bytes || bytes.byteLength,
      savedClipId: imported.saved_clip?.id,
      filePath: imported.file_path
    });
    onAddTrack(decoded);
    setBgmPlayhead(0);
    return decoded;
  };

  const handleImportFile = async (file: File | null | undefined) => {
    if (!file) return;
    stopAllAuditions();
    setImporting(true);
    setError(null);
    setFeedback(null);
    setLastConvertedFilePath(null);
    try {
      if (isNcmFile(file)) {
        const converted = await convertNcmFile({
          file,
          outputFormat,
          saveToLibrary: false
        });
        const decoded = await loadImportedResultIntoWaveform(converted);
        setLastConvertedFilePath(converted.file_path);
        setNcmEntries((prev) => [
          {
            id: `ncm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            fileName: file.name,
            status: "done",
            result: converted
          },
          ...prev
        ]);
        setFeedback(
          `已自动将网易云 NCM（${converted.source_format.toUpperCase()}）转为 ${converted.output_format.toUpperCase()}：「${decoded.name}」（${formatWaveformClock(decoded.durationSeconds)}），已载入波形。`
        );
      } else {
        const decoded = await decodeBgmFile(file);
        onAddTrack(decoded);
        setBgmPlayhead(0);
        setFeedback(`已导入「${decoded.name}」（${formatWaveformClock(decoded.durationSeconds)}），可直接在波形上拖拽框选并截取保存。`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "导入背景音乐失败，请检查音频格式。");
    } finally {
      setImporting(false);
    }
  };

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    void handleImportFile(file);
  };

  const onDropFile = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length > 1 && files.every(isNcmFile)) {
      setSourceTab("ncm");
      void handleNcmBatchFiles(files);
      return;
    }
    void handleImportFile(files[0]);
  };

  // --- Online Search & Download ---
  const executeSearch = async (rawQuery?: string, scopeOverride?: BgmSearchScope) => {
    const q = (rawQuery ?? searchQuery).trim();
    const targetScope = scopeOverride ?? searchScope;
    if (!q) {
      setError("请输入歌名、风格关键词，或粘贴 B站/网易云链接。");
      return;
    }
    if (rawQuery !== undefined) {
      setSearchQuery(q);
    }
    if (scopeOverride !== undefined) {
      setSearchScope(scopeOverride);
    }
    stopOnlinePreview();
    setSearching(true);
    setError(null);
    setFeedback(null);
    setSearchWarnings([]);
    try {
      const response = await searchOnlineBgm({
        query: q,
        source: targetScope,
        limit: 16,
        shortOnly
      });
      setSearchResults(response.results);
      setSearchWarnings(response.warnings || []);
      setHasSearched(true);
      if (response.results.length === 0) {
        setFeedback("未找到匹配配乐，可换用更简短的关键词或切换来源重试。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "在线搜索配乐失败，请检查网络连接。");
    } finally {
      setSearching(false);
    }
  };

  const onSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    void executeSearch();
  };

  const handleOpenNeteaseWebLogin = async () => {
    const opener = window.desktopNetease?.openWebLogin;
    if (!opener) {
      setError("网页窗口登录仅在桌面客户端可用，请使用扫码登录。");
      return;
    }
    setWebLoginBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const result = await opener();
      if (result.status === "confirmed") {
        setNeteaseAccount(result.account);
        setQrPanelOpen(false);
        setQrSession(null);
        setQrPollState(null);
        setFeedback(
          `网易云登录成功：${result.account.nickname}${result.account.is_vip ? "（已识别黑胶 VIP，可直接下载完整版）" : "（普通账号）"}`
        );
        if (searchQueryRef.current.trim()) {
          void executeSearch(searchQueryRef.current, searchScopeRef.current);
        }
      } else if (result.status === "timeout") {
        setError("网易云网页登录超时，请重试。");
      } else if (result.status === "error") {
        setError(result.message || "网易云网页登录失败。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "启动网易云网页登录失败。");
    } finally {
      setWebLoginBusy(false);
    }
  };

  const handleOpenNeteaseQrLogin = async () => {
    setQrPanelOpen(true);
    setQrLoading(true);
    setQrPollState(null);
    setError(null);
    try {
      const started = await startNeteaseQrLogin();
      setQrSession(started);
      setQrPollState({
        status: "pending",
        message: "请使用手机网易云音乐 App 扫码登录",
        nickname: "",
        avatar_url: ""
      });
    } catch (err) {
      setQrSession(null);
      setError(err instanceof Error ? err.message : "获取网易云登录二维码失败。");
    } finally {
      setQrLoading(false);
    }
  };

  const handleRefreshNeteaseStatus = async () => {
    setNeteaseAuthBusy(true);
    setError(null);
    try {
      const fresh = await fetchNeteaseAuthStatus(true);
      setNeteaseAccount(fresh);
      setFeedback(
        fresh.logged_in
          ? `已刷新网易云账号：${fresh.nickname}${fresh.is_vip ? "（黑胶 VIP 已生效）" : "（普通账号）"}`
          : "网易云登录已失效，请重新扫码登录。"
      );
      if (searchQuery.trim()) {
        void executeSearch(searchQuery, searchScope);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "刷新网易云账号状态失败。");
    } finally {
      setNeteaseAuthBusy(false);
    }
  };

  const handleLogoutNetease = async () => {
    setNeteaseAuthBusy(true);
    setError(null);
    try {
      await logoutNeteaseAccount();
      setNeteaseAccount({
        logged_in: false,
        nickname: "",
        avatar_url: "",
        vip_type: 0,
        is_vip: false,
        updated_at: ""
      });
      setQrPanelOpen(false);
      setQrSession(null);
      setQrPollState(null);
      setFeedback("已退出网易云账号并清除本地登录凭据。");
      if (searchQuery.trim()) {
        void executeSearch(searchQuery, searchScope);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "退出网易云账号失败。");
    } finally {
      setNeteaseAuthBusy(false);
    }
  };

  const togglePreviewTrack = (item: BgmSearchItem) => {
    const key = `${item.source}:${item.id}`;
    if (previewTrackKey === key || previewLoadingKey === key) {
      stopOnlinePreview();
      return;
    }
    soloPlayerRef.current?.stop(0);
    ensemblePlayerRef.current?.stop();
    setSoloPlaying(false);
    setEnsemblePlaying(false);
    setError(null);

    if (!previewAudioRef.current) {
      previewAudioRef.current = new Audio();
    }
    const audio = previewAudioRef.current;
    audio.pause();
    audio.volume = Math.max(0.15, Math.min(1, mixSettings.bgmVolume > 0.05 ? mixSettings.bgmVolume : 0.7));
    audio.src = toBgmPreviewUrl(item.source, item.id);
    setPreviewLoadingKey(key);
    setPreviewTrackKey(null);

    audio.onplaying = () => {
      setPreviewLoadingKey((curr) => (curr === key ? null : curr));
      setPreviewTrackKey(key);
    };
    audio.onended = () => {
      setPreviewTrackKey((curr) => (curr === key ? null : curr));
      setPreviewLoadingKey((curr) => (curr === key ? null : curr));
    };
    audio.onerror = () => {
      setPreviewTrackKey((curr) => (curr === key ? null : curr));
      setPreviewLoadingKey((curr) => (curr === key ? null : curr));
      setError(`「${item.title}」在线试听不可用，可尝试点击下载或换一条结果。`);
    };

    void audio.play().catch((err) => {
      setPreviewLoadingKey(null);
      setPreviewTrackKey(null);
      setError(err instanceof Error ? `在线试听启动失败：${err.message}` : "在线试听启动失败。");
    });
  };

  const handleDownloadSearchItem = async (item: BgmSearchItem, saveToLibrary: boolean) => {
    const key = `${item.source}:${item.id}:${saveToLibrary ? "save" : "load"}`;
    stopAllAuditions();
    setDownloadingKey(key);
    setError(null);
    setFeedback(null);
    setLastConvertedFilePath(null);
    try {
      const imported = await downloadOnlineBgm({
        source: item.source,
        trackId: item.id,
        title: item.title,
        artist: item.artist,
        outputFormat,
        saveToLibrary
      });
      if (imported.saved_clip) {
        onRegisterSavedClip?.(imported.saved_clip);
      }
      if (saveToLibrary) {
        setLastConvertedFilePath(imported.file_path);
        setFeedback(
          `已下载并存入本地配乐库：「${imported.name}」（${imported.output_format.toUpperCase()} · ${formatWaveformClock(imported.duration_seconds)}）。`
        );
      } else {
        const decoded = await loadImportedResultIntoWaveform(imported);
        setLastConvertedFilePath(imported.file_path);
        setSourceTab("local");
        setFeedback(
          `已下载「${decoded.name}」（${imported.output_format.toUpperCase()} · ${formatWaveformClock(decoded.durationSeconds)}）并载入波形，可直接框选副歌混音或保存。`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "下载在线配乐失败。");
    } finally {
      setDownloadingKey(null);
    }
  };

  // --- Douyin Persistent Login & Collection Sync ---
  const handleDouyinOpenLogin = async (verifyOnly = false) => {
    const bridge = window.desktopDouyinBgm;
    if (!bridge) {
      setError("抖音常态登录与收藏同步仅在桌面客户端可用。");
      return;
    }
    setDouyinLoginBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await bridge.openLogin({ verifyOnly });
      setDouyinState(res.state);
      if (res.status === "confirmed" || res.status === "verified") {
        setFeedback(
          res.status === "confirmed"
            ? `抖音账号「${res.state.account.nickname || "抖音用户"}」已常态登录，正在同步收藏音乐…`
            : "已完成抖音安全验证，正在重新同步收藏…"
        );
        const syncRes = await bridge.syncNow();
        setDouyinState(syncRes.state);
        if (syncRes.ok) {
          if (Array.isArray(syncRes.addedClips) && syncRes.addedClips.length > 0) {
            for (const clip of syncRes.addedClips) {
              onRegisterSavedClip?.(clip);
            }
          }
          setFeedback(syncRes.state.lastSyncSummary || "抖音收藏同步完成。");
        } else if (syncRes.error) {
          setError(syncRes.error);
        }
      } else if (res.status === "timeout") {
        setError("抖音登录窗口已超时，请重试。");
      } else if (res.status === "error") {
        setError(res.message || "打开抖音登录窗口失败。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "抖音登录失败。");
    } finally {
      setDouyinLoginBusy(false);
    }
  };

  const handleDouyinLogout = async () => {
    const bridge = window.desktopDouyinBgm;
    if (!bridge) return;
    stopOnlinePreview();
    setError(null);
    try {
      const next = await bridge.logout();
      setDouyinState(next);
      setFeedback("已退出抖音账号并清理本地抖音会话缓存（已下载到配乐库的音频不受影响）。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "退出抖音登录失败。");
    }
  };

  const handleDouyinUpdateSettings = async (patch: Partial<DouyinBgmSyncSettings>, resyncAfter = false) => {
    const bridge = window.desktopDouyinBgm;
    if (!bridge) return;
    setError(null);
    try {
      const next = await bridge.updateSettings(patch);
      setDouyinState(next);
      if (resyncAfter && next.account.loggedIn) {
        const syncRes = await bridge.syncNow();
        setDouyinState(syncRes.state);
        if (!syncRes.ok && syncRes.error) {
          setError(syncRes.error);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新抖音同步设置失败。");
    }
  };

  const handleDouyinSyncNow = async () => {
    const bridge = window.desktopDouyinBgm;
    if (!bridge) return;
    stopOnlinePreview();
    setError(null);
    setFeedback(null);
    try {
      const res = await bridge.syncNow();
      setDouyinState(res.state);
      if (res.ok) {
        if (Array.isArray(res.addedClips) && res.addedClips.length > 0) {
          for (const clip of res.addedClips) {
            onRegisterSavedClip?.(clip);
          }
        }
        setFeedback(res.state.lastSyncSummary || "抖音收藏同步完成。");
      } else if (res.error) {
        setError(res.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "同步抖音收藏失败。");
    }
  };

  const togglePreviewDouyinTrack = (track: DouyinBgmTrack) => {
    const key = `dy:${track.key}`;
    if (previewTrackKey === key || previewLoadingKey === key) {
      stopOnlinePreview();
      return;
    }
    soloPlayerRef.current?.stop(0);
    ensemblePlayerRef.current?.stop();
    setSoloPlaying(false);
    setEnsemblePlaying(false);
    setError(null);

    if (!previewAudioRef.current) {
      previewAudioRef.current = new Audio();
    }
    const audio = previewAudioRef.current;
    audio.pause();
    audio.volume = Math.max(0.15, Math.min(1, mixSettings.bgmVolume > 0.05 ? mixSettings.bgmVolume : 0.7));
    audio.src = toDouyinBgmPreviewUrl(track.playUrl);
    setPreviewLoadingKey(key);
    setPreviewTrackKey(null);

    audio.onplaying = () => {
      setPreviewLoadingKey((curr) => (curr === key ? null : curr));
      setPreviewTrackKey(key);
    };
    audio.onended = () => {
      setPreviewTrackKey((curr) => (curr === key ? null : curr));
      setPreviewLoadingKey((curr) => (curr === key ? null : curr));
    };
    audio.onerror = () => {
      setPreviewTrackKey((curr) => (curr === key ? null : curr));
      setPreviewLoadingKey((curr) => (curr === key ? null : curr));
      setError(`「${track.title}」抖音音频试听链接可能已过期，请点击「立即同步」刷新链接后重试。`);
    };

    void audio.play().catch((err) => {
      setPreviewLoadingKey(null);
      setPreviewTrackKey(null);
      setError(err instanceof Error ? `试听启动失败：${err.message}` : "试听启动失败。");
    });
  };

  const handleDouyinDownloadTrack = async (track: DouyinBgmTrack, saveToLibrary: boolean) => {
    const bridge = window.desktopDouyinBgm;
    if (!bridge) return;
    const actionKey = `${track.key}:${saveToLibrary ? "save" : "load"}`;
    stopAllAuditions();
    setDouyinActionKey(actionKey);
    setError(null);
    setFeedback(null);
    try {
      const res = await bridge.downloadTrack(track.key, {
        saveToLibrary,
        outputFormat
      });
      setDouyinState(res.state);
      if (res.imported.saved_clip) {
        onRegisterSavedClip?.(res.imported.saved_clip);
      }
      if (saveToLibrary) {
        setLastConvertedFilePath(res.imported.file_path);
        setFeedback(`已将抖音配乐「${res.imported.name}」转为 ${res.imported.output_format.toUpperCase()} 并存入本地配乐库。`);
      } else {
        const decoded = await loadImportedResultIntoWaveform(res.imported);
        setLastConvertedFilePath(res.imported.file_path);
        setSourceTab("local");
        setFeedback(`已下载抖音配乐「${decoded.name}」并载入波形，可直接框选片段混音。`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "下载抖音配乐失败。");
    } finally {
      setDouyinActionKey(null);
    }
  };

  const handleDouyinDownloadAllNew = async () => {
    const bridge = window.desktopDouyinBgm;
    if (!bridge) return;
    stopOnlinePreview();
    setError(null);
    setFeedback(null);
    try {
      const res = await bridge.downloadAllNew({ outputFormat });
      setDouyinState(res.state);
      for (const clip of res.downloaded) {
        onRegisterSavedClip?.(clip);
      }
      if (res.failed.length > 0) {
        setFeedback(`已入库 ${res.downloaded.length} 首抖音配乐，另有 ${res.failed.length} 首下载失败（可重新同步后重试）。`);
      } else if (res.downloaded.length > 0) {
        setFeedback(`已将 ${res.downloaded.length} 首新增抖音收藏音乐自动转为 ${outputFormat.toUpperCase()} 并存入本地配乐库。`);
      } else {
        setFeedback("当前列表中的抖音收藏音乐均已在本地配乐库中。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "批量下载抖音收藏音乐失败。");
    }
  };

  // --- NCM Batch Converter ---
  const handleNcmBatchFiles = async (files: File[]) => {
    const validFiles = files.filter(isNcmFile);
    if (validFiles.length === 0) {
      setError("请选择后缀为 .ncm 的网易云音乐文件。");
      return;
    }
    stopAllAuditions();
    setNcmConverting(true);
    setError(null);
    setFeedback(null);
    setLastConvertedFilePath(null);

    const pending: NcmBatchEntry[] = validFiles.map((file, idx) => ({
      id: `ncm-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      fileName: file.name,
      status: "converting"
    }));
    setNcmEntries((prev) => [...pending, ...prev]);

    let okCount = 0;
    let firstSuccess: BgmImportResult | null = null;
    for (let i = 0; i < validFiles.length; i += 1) {
      const file = validFiles[i];
      const entryId = pending[i].id;
      try {
        const converted = await convertNcmFile({
          file,
          outputFormat,
          saveToLibrary: ncmSaveToLibrary
        });
        if (converted.saved_clip) {
          onRegisterSavedClip?.(converted.saved_clip);
        }
        okCount += 1;
        if (!firstSuccess) {
          firstSuccess = converted;
        }
        setNcmEntries((prev) =>
          prev.map((item) => (item.id === entryId ? { ...item, status: "done", result: converted } : item))
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : "NCM 转换失败。";
        setNcmEntries((prev) =>
          prev.map((item) => (item.id === entryId ? { ...item, status: "error", error: message } : item))
        );
      }
    }

    setNcmConverting(false);
    if (firstSuccess) {
      setLastConvertedFilePath(firstSuccess.file_path);
    }
    if (okCount === validFiles.length) {
      setFeedback(
        `已完成 ${okCount} 个 NCM 文件自动转换为 ${outputFormat.toUpperCase()}${ncmSaveToLibrary ? "并加入本地配乐库" : ""}，可点击「载入波形」试听或「打开位置」查看转换文件。`
      );
    } else if (okCount > 0) {
      setFeedback(`已完成 ${okCount}/${validFiles.length} 个 NCM 转换，失败项请在列表中查看原因。`);
    } else {
      setError("NCM 转换失败，请确认文件为未损坏的网易云 .ncm 文件。");
    }
  };

  const onNcmInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length > 0) {
      void handleNcmBatchFiles(files);
    }
  };

  const onNcmDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setNcmDragOver(false);
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length > 0) {
      void handleNcmBatchFiles(files);
    }
  };

  const handleLoadConvertedToWaveform = async (result: BgmImportResult) => {
    stopAllAuditions();
    setLoadingConvertedPath(result.file_path);
    setError(null);
    setFeedback(null);
    try {
      const decoded = await loadImportedResultIntoWaveform(result);
      setSourceTab("local");
      setFeedback(`已将「${decoded.name}」载入波形，可拖拽框选片段并与配音实时混音。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "载入转换后的音频失败。");
    } finally {
      setLoadingConvertedPath(null);
    }
  };

  const handleDownloadConvertedFile = (result: BgmImportResult) => {
    const anchor = document.createElement("a");
    anchor.href = resolveBgmAssetUrl(result.audio_url);
    const safeName = result.name.replace(/[<>:"/\\|?*]/g, "_").slice(0, 64) || "bgm";
    anchor.download = `${safeName}.${result.output_format}`;
    anchor.click();
  };

  // --- Trim / Save / Solo / Ensemble ---
  const updateTrimRangeByRatio = (startRatio: number, endRatio: number) => {
    if (!activeTrack || activeTrack.durationSeconds <= 0) return;
    const norm = normalizeBgmSelection(
      clampWaveformRatio(startRatio, 0) * activeTrack.durationSeconds,
      clampWaveformRatio(endRatio, 1) * activeTrack.durationSeconds,
      activeTrack.durationSeconds
    );
    onUpdateTrackTrim(activeTrack.id, norm.start, norm.end);
  };

  const updateTrimInput = (edge: "start" | "end", rawValue: string) => {
    if (!activeTrack || activeTrack.durationSeconds <= 0) return;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    const nextStart = edge === "start" ? parsed : activeTrack.trimStartSeconds;
    const nextEnd = edge === "end" ? parsed : activeTrack.trimEndSeconds;
    const norm = normalizeBgmSelection(nextStart, nextEnd, activeTrack.durationSeconds);
    onUpdateTrackTrim(activeTrack.id, norm.start, norm.end);
  };

  const toggleSoloBgm = (seekStartSeconds?: number) => {
    if (!activeTrack) return;
    if (soloPlaying && seekStartSeconds === undefined) {
      soloPlayerRef.current?.stop(0.08);
      setSoloPlaying(false);
      return;
    }
    ensemblePlayerRef.current?.stop();
    stopOnlinePreview();
    setEnsemblePlaying(false);
    setError(null);

    if (!soloPlayerRef.current) {
      soloPlayerRef.current = new BgmBedController();
    }
    setSoloPlaying(true);
    soloPlayerRef.current.startSolo(activeTrack, mixSettings, {
      startAtSeconds: seekStartSeconds,
      onProgress: (pos) => setBgmPlayhead(pos),
      onEnded: () => setSoloPlaying(false)
    });
  };

  const handleSaveTrimmedClip = async () => {
    if (!activeTrack) return;
    const finalName = clipNameDraft.trim() || `${activeTrack.name} 片段`;
    setSavingClip(true);
    setError(null);
    setFeedback(null);
    try {
      const trimmed = await renderTrimmedBgmWavBlob(activeTrack, { fadeEnabled: mixSettings.fadeEnabled });
      const saved = await onSaveClipToLibrary({
        blob: trimmed.blob,
        name: finalName,
        sourceName: activeTrack.name,
        durationSeconds: trimmed.durationSeconds,
        sourceTrimStartSeconds: trimmed.startSeconds,
        sourceTrimEndSeconds: trimmed.endSeconds
      });
      setFeedback(`已将截取的 ${trimmed.durationSeconds.toFixed(1)} 秒配乐保存到本地配乐库：「${saved.name}」（下次打开软件自动保留）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存截取的 BGM 片段失败。");
    } finally {
      setSavingClip(false);
    }
  };

  const handleExportTrimmedWav = async () => {
    if (!activeTrack) return;
    setExportingTrim(true);
    setError(null);
    setFeedback(null);
    try {
      const trimmed = await renderTrimmedBgmWavBlob(activeTrack, { fadeEnabled: mixSettings.fadeEnabled });
      const url = URL.createObjectURL(trimmed.blob);
      const anchor = document.createElement("a");
      const safeName = (clipNameDraft.trim() || activeTrack.name)
        .replace(/[<>:"/\\|?*]/g, "_")
        .slice(0, 48) || "bgm-clip";
      anchor.href = url;
      anchor.download = `${safeName}.wav`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback(`已导出截取的 BGM 片段（${trimmed.durationSeconds.toFixed(1)} 秒 WAV）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出 BGM 选区 WAV 失败。");
    } finally {
      setExportingTrim(false);
    }
  };

  const handleSelectSavedClip = async (clip: SavedBgmClip) => {
    stopAllAuditions();
    setError(null);
    setFeedback(null);
    try {
      await onLoadSavedClip(clip);
      setBgmPlayhead(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载已保存配乐失败。");
    }
  };

  const handleDeleteSavedClip = async (clip: SavedBgmClip) => {
    stopAllAuditions();
    setDeletingClipId(clip.id);
    setError(null);
    setFeedback(null);
    try {
      await onDeleteSavedClip(clip.id);
      setFeedback(`已从本地配乐库移除「${clip.name}」。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除已保存配乐失败。");
    } finally {
      setDeletingClipId(null);
    }
  };

  const toggleEnsemblePlayback = async () => {
    if (ensemblePlaying) {
      ensemblePlayerRef.current?.stop();
      setEnsemblePlaying(false);
      return;
    }
    const canPlayVoice = voiceSource === "generated" ? hasGeneratedAudio : hasVoiceSample;
    if (!canPlayVoice) {
      setError("请先生成一段语音，或在左侧音色库中选择一个带参考音频的角色。");
      return;
    }
    soloPlayerRef.current?.stop(0);
    stopOnlinePreview();
    setSoloPlaying(false);
    setEnsembleLoading(true);
    setError(null);
    setFeedback(null);
    try {
      const voiceBuffer = await loadVoiceBuffer(voiceSource);
      if (!ensemblePlayerRef.current) {
        ensemblePlayerRef.current = new BgmEnsembleController();
      }
      const { totalSeconds } = ensemblePlayerRef.current.start(voiceBuffer, activeTrack, mixSettings, {
        bgmMuted: bgmMutedAb,
        onProgress: (elapsed, total, bgmPos) => {
          setEnsembleElapsed(elapsed);
          setEnsembleTotal(total);
          if (bgmPos !== null) setBgmPlayhead(bgmPos);
        },
        onEnded: () => {
          setEnsemblePlaying(false);
          setEnsembleElapsed(0);
        }
      });
      setEnsembleTotal(totalSeconds);
      setEnsemblePlaying(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法启动人声与配乐合奏试听。");
    } finally {
      setEnsembleLoading(false);
    }
  };

  const handleExportMixedWav = async () => {
    if (!activeTrack) return;
    const canPlayVoice = voiceSource === "generated" ? hasGeneratedAudio : hasVoiceSample;
    if (!canPlayVoice) {
      setError("请先生成语音或选择带样音的角色后再导出混音。");
      return;
    }
    setExportingMix(true);
    setError(null);
    setFeedback(null);
    try {
      const voiceBuffer = await loadVoiceBuffer(voiceSource);
      const blob = await renderMixedWavBlob(voiceBuffer, activeTrack, mixSettings);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const safeName = (voiceSource === "generated" ? generatedAudioLabel : voiceSampleLabel)
        .replace(/[<>:"/\\|?*]/g, "_")
        .slice(0, 32) || "voice";
      anchor.href = url;
      anchor.download = `${safeName}+${activeTrack.name.slice(0, 24)}-mix.wav`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback("混音试听 WAV 已导出。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出混音 WAV 失败。");
    } finally {
      setExportingMix(false);
    }
  };

  const handleBackendDuckingArchive = async () => {
    const clipId = activeTrack?.savedClipId;
    const voiceUrl = externalVoiceTarget?.audioUrl || undefined;
    const voicePath = externalVoiceTarget?.filePath || undefined;
    if (!clipId) {
      setError("请先点击上方「保存到配乐库」或直接从配乐库选中一首 BGM，再执行自动闪避混音归档。");
      return;
    }
    if (!voiceUrl && !voicePath) {
      setError("当前未绑定可归档的人声音频源（请先生成语音，或从云端/批量/成果中心点击「配乐混音」打开）。");
      return;
    }
    setArchivingBackendMix(true);
    setError(null);
    setFeedback(null);
    try {
      const bgmDb = Math.max(-36, Math.min(6, 20 * Math.log10(Math.max(0.02, mixSettings.bgmVolume))));
      const voiceDb = Math.max(-12, Math.min(12, 20 * Math.log10(Math.max(0.1, mixSettings.voiceVolume))));
      const res = await mixAudioWithBgm({
        voice_audio_url: voiceUrl,
        voice_file_path: voicePath,
        bgm_clip_id: clipId,
        output_format: backendMixFormat,
        title_hint: `${(externalVoiceTarget?.title || generatedAudioLabel || "人声").slice(0, 28)}+${(activeTrack?.name || "BGM").slice(0, 18)}`,
        bgm_volume_db: Number(bgmDb.toFixed(1)),
        voice_gain_db: Number(voiceDb.toFixed(1)),
        ducking_enabled: backendDuckingEnabled,
        ducking_db: backendDuckingDb,
        fade_in_ms: mixSettings.fadeEnabled ? 600 : 0,
        fade_out_ms: mixSettings.fadeEnabled ? 1000 : 0,
        bgm_trim_start_seconds: activeTrack?.trimStartSeconds ?? null,
        bgm_trim_end_seconds: activeTrack?.trimEndSeconds ?? null,
        loop_bgm: mixSettings.loopSelection
      });
      setLastConvertedFilePath(res.file_path);
      onMixArchived?.(res);
      setFeedback(
        `已完成${res.ducking_applied ? "自动闪避" : ""}混音并归档至成果中心（${res.output_format.toUpperCase()} · ${res.duration_seconds.toFixed(1)}s）。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "自动闪避混音归档失败。");
    } finally {
      setArchivingBackendMix(false);
    }
  };

  const selectionDuration = activeTrack
    ? Math.max(0, activeTrack.trimEndSeconds - activeTrack.trimStartSeconds)
    : 0;
  const unsavedTracks = tracks.filter((t) => !t.savedClipId);
  const filteredSavedClips = libraryFilter.trim()
    ? savedClips.filter((clip) => clip.name.toLowerCase().includes(libraryFilter.trim().toLowerCase()))
    : savedClips;
  const canAuditionVoice = voiceSource === "generated" ? hasGeneratedAudio : hasVoiceSample;
  const ensembleProgress = ensembleTotal > 0 ? Math.min(100, (ensembleElapsed / ensembleTotal) * 100) : 0;

  return (
    <div
      className="settingsOverlay"
      role="dialog"
      aria-modal="true"
      aria-label="配乐混音试听台"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          stopAllAuditions();
          onClose();
        }
      }}
    >
      <section className={sourceTab === "library" ? "settingsDialog bgmAuditionDialog isLibraryView" : "settingsDialog bgmAuditionDialog"}>
        <header className="settingsHeader">
          <div>
            <strong>配乐试听台（音色 + BGM）</strong>
          </div>
          <div className="bgmAuditionHeaderRight">
            <label
              className={`bgmSyncToggle${mixSettings.enabled && activeTrack ? " active" : ""}`}
              title="开启后，点击主界面播控条或舞台样音试听时自动同步播放选定 BGM 选区"
            >
              <input
                type="checkbox"
                checked={mixSettings.enabled}
                disabled={!activeTrack}
                onChange={(event) => onChangeMixSettings((prev) => ({ ...prev, enabled: event.target.checked }))}
              />
              <span>随主界面同步配乐</span>
            </label>
            <button
              type="button"
              className="modalClose"
              title="关闭"
              aria-label="关闭配乐试听台"
              onClick={() => {
                stopAllAuditions();
                onClose();
              }}
            >
              <X size={18} strokeWidth={2} />
            </button>
          </div>
        </header>

        <div className="settingsBody bgmAuditionBody">
          <input
            ref={fileInputRef}
            className="hiddenFile"
            type="file"
            accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg,.aac,.opus,.ncm"
            aria-label="导入背景音乐文件（含 NCM）"
            onChange={onFileInputChange}
          />
          <input
            ref={ncmInputRef}
            className="hiddenFile"
            type="file"
            accept=".ncm"
            multiple
            aria-label="批量选择网易云 NCM 文件"
            onChange={onNcmInputChange}
          />

          {/* 1. BGM 来源切换（当前选区 / 在线搜索下载 / NCM 批量转码） */}
          <section className="bgmSectionCard">
            <div className="bgmSectionHead">
              <div className="bgmModeTabs" role="tablist" aria-label="配乐来源方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "local"}
                  className={sourceTab === "local" ? "bgmModeTab active" : "bgmModeTab"}
                  onClick={() => setSourceTab("local")}
                >
                  <Music size={14} />
                  <span>配乐选区</span>
                  {activeTrack && <em className="bgmModeBadge">{selectionDuration.toFixed(1)}s</em>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "library"}
                  className={sourceTab === "library" ? "bgmModeTab active" : "bgmModeTab"}
                  onClick={() => {
                    stopAllAuditions();
                    setSourceTab("library");
                  }}
                >
                  <Library size={14} />
                  <span>配乐库管理</span>
                  {savedClips.length > 0 && <em className="bgmModeBadge">{savedClips.length}</em>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "search"}
                  className={sourceTab === "search" ? "bgmModeTab active" : "bgmModeTab"}
                  onClick={() => setSourceTab("search")}
                >
                  <Globe size={14} />
                  <span>在线搜索下载</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "douyin"}
                  className={sourceTab === "douyin" ? "bgmModeTab active" : "bgmModeTab"}
                  onClick={() => setSourceTab("douyin")}
                >
                  <Heart size={14} />
                  <span>抖音收藏</span>
                  {douyinState?.account.loggedIn && (
                    <em className="bgmModeBadge">
                      {douyinState.tracks.length > 0 ? douyinState.tracks.length : "已登"}
                    </em>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "ncm"}
                  className={sourceTab === "ncm" ? "bgmModeTab active" : "bgmModeTab"}
                  onClick={() => setSourceTab("ncm")}
                >
                  <RefreshCw size={14} />
                  <span>NCM 转 WAV/MP3</span>
                  {ncmEntries.length > 0 && <em className="bgmModeBadge">{ncmEntries.length}</em>}
                </button>
              </div>

              <div className="bgmTrimActions">
                <div className="bgmFormatSwitch" role="group" aria-label="下载与 NCM 转换输出格式">
                  <button
                    type="button"
                    className={outputFormat === "mp3" ? "bgmFormatBtn active" : "bgmFormatBtn"}
                    onClick={() => setOutputFormat("mp3")}
                    title="下载及 NCM 转换默认输出 MP3（320kbps，通用省空间）"
                  >
                    MP3
                  </button>
                  <button
                    type="button"
                    className={outputFormat === "wav" ? "bgmFormatBtn active" : "bgmFormatBtn"}
                    onClick={() => setOutputFormat("wav")}
                    title="下载及 NCM 转换默认输出 WAV（无损 PCM16）"
                  >
                    WAV
                  </button>
                </div>

                {sourceTab === "local" && (
                  <button
                    type="button"
                    className="bgmSmallBtn"
                    disabled={importing}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {importing ? <Loader2 className="spin" size={13} /> : <Upload size={13} />}
                    <span>{activeTrack ? "导入本地 / NCM" : "导入本地 / NCM"}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Tab A: 当前配乐选区 + 已保存配乐库 + 本地/NCM 导入 */}
            {sourceTab === "local" && (
              <>
                {savedClips.length > 0 && (
                  <div className="bgmSavedLibrary" aria-label="本地已保存配乐库">
                    <div className="bgmSavedLibraryHead">
                      <span>
                        <Library size={13} />
                        <strong>已保存配乐库</strong>
                        <small>{savedClips.length} 条 · 点击即载入下方波形</small>
                      </span>
                      <div className="bgmSavedLibraryHeadRight">
                        {savedClips.length > 6 && (
                          <label className="bgmLibrarySearchInput">
                            <Search size={12} />
                            <input
                              type="text"
                              value={libraryFilter}
                              placeholder="筛选配乐…"
                              aria-label="筛选已保存配乐库"
                              onChange={(event) => setLibraryFilter(event.target.value)}
                            />
                          </label>
                        )}
                        <button
                          type="button"
                          className="bgmSmallBtn"
                          title="重命名、收藏、标签备注与 ZIP 备份恢复"
                          onClick={() => {
                            stopAllAuditions();
                            setSourceTab("library");
                          }}
                        >
                          <SlidersHorizontal size={12} />
                          <span>管理与备份</span>
                        </button>
                      </div>
                    </div>
                    <div className="bgmSavedClipList">
                      {filteredSavedClips.length > 0 ? (
                        filteredSavedClips.map((clip) => {
                          const isActiveClip = activeTrack?.savedClipId === clip.id;
                          const isLoadingThis = loadingSavedClipId === clip.id;
                          const isDeletingThis = deletingClipId === clip.id;
                          return (
                            <div key={clip.id} className={isActiveClip ? "bgmSavedClipItem active" : "bgmSavedClipItem"}>
                              <button
                                type="button"
                                className="bgmSavedClipSelect"
                                disabled={isLoadingThis || isDeletingThis}
                                onClick={() => void handleSelectSavedClip(clip)}
                              >
                                {isLoadingThis ? (
                                  <Loader2 className="spin" size={13} />
                                ) : clip.favorite ? (
                                  <Star size={12} className="bgmMgrStarMark" fill="currentColor" />
                                ) : (
                                  <Music size={13} />
                                )}
                                <span title={clip.name}>{clip.name}</span>
                                <small>{formatWaveformClock(clip.duration_seconds, true)}</small>
                              </button>
                              <div className="bgmSavedClipItemActions">
                                {window.desktopFiles?.revealInFolder && (
                                  <button
                                    type="button"
                                    className="bgmSavedClipIconBtn"
                                    title={`打开文件位置：${clip.file_path}`}
                                    aria-label={`打开 ${clip.name} 文件位置`}
                                    onClick={() => void window.desktopFiles?.revealInFolder(clip.file_path)}
                                  >
                                    <FolderOpen size={12} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="bgmSavedClipIconBtn danger"
                                  title="从配乐库删除"
                                  aria-label={`删除配乐 ${clip.name}`}
                                  disabled={isDeletingThis}
                                  onClick={() => void handleDeleteSavedClip(clip)}
                                >
                                  {isDeletingThis ? <Loader2 className="spin" size={12} /> : <Trash2 size={12} />}
                                </button>
                              </div>
                            </div>
                          );
                        })
                      ) : (
                        <span className="bgmSectionSub">未找到包含「{libraryFilter.trim()}」的已保存配乐</span>
                      )}
                    </div>
                  </div>
                )}

                {/* 仅展示尚未入库的临时导入/下载音频，避免与上方配乐库重复 */}
                {unsavedTracks.length > 0 && (
                  <div className="bgmTempTrackBar" aria-label="本次临时载入的未入库音频">
                    <span className="bgmTempTrackLabel">临时音频（未入库）</span>
                    <div className="bgmTrackChips" role="tablist">
                      {unsavedTracks.map((track) => (
                        <div
                          key={track.id}
                          className={track.id === activeTrack?.id ? "bgmTempChipWrap active" : "bgmTempChipWrap"}
                        >
                          <button
                            type="button"
                            role="tab"
                            aria-selected={track.id === activeTrack?.id}
                            className="bgmTempChipSelect"
                            onClick={() => {
                              stopAllAuditions();
                              onSelectTrack(track.id);
                              setBgmPlayhead(track.trimStartSeconds);
                            }}
                          >
                            <Music size={12} />
                            <span title={track.name}>{track.name}</span>
                          </button>
                          <button
                            type="button"
                            className="bgmTempChipClose"
                            title="移出临时列表"
                            aria-label={`关闭临时音频 ${track.name}`}
                            onClick={() => {
                              stopAllAuditions();
                              onRemoveTrack(track.id);
                            }}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeTrack ? (
                  <>
                    <div className="bgmActiveTrackBar">
                      <div className="bgmActiveTrackInfo">
                        <Music size={14} />
                        <strong title={activeTrack.name}>{activeTrack.name}</strong>
                        <span className={activeTrack.savedClipId ? "bgmSourceTag synced" : "bgmSourceTag vip"}>
                          {activeTrack.savedClipId ? "来自配乐库" : "未入库临时音频"}
                        </span>
                        <small>
                          总长 {formatWaveformClock(activeTrack.durationSeconds)} · 已选{" "}
                          {selectionDuration.toFixed(1)} 秒
                        </small>
                      </div>
                      <button
                        type="button"
                        className="bgmSmallBtn"
                        title="仅从当前波形区卸载，不会删除已保存配乐库文件"
                        onClick={() => {
                          stopAllAuditions();
                          onRemoveTrack(activeTrack.id);
                        }}
                      >
                        <X size={12} />
                        <span>清空波形</span>
                      </button>
                    </div>

                    <AudioWaveform
                      peaks={activeTrack.peaks}
                      status={activeTrack.peaks.length > 0 ? "ready" : "unavailable"}
                      theme={theme}
                      durationSeconds={activeTrack.durationSeconds}
                      minSelectionSeconds={0.2}
                      progressRatio={activeTrack.durationSeconds > 0 ? bgmPlayhead / activeTrack.durationSeconds : 0}
                      selectionStartRatio={activeTrack.durationSeconds > 0 ? activeTrack.trimStartSeconds / activeTrack.durationSeconds : 0}
                      selectionEndRatio={activeTrack.durationSeconds > 0 ? activeTrack.trimEndSeconds / activeTrack.durationSeconds : 1}
                      editableSelection
                      compact
                      onSeekRatio={(r) => {
                        const sec = clampWaveformRatio(r, 0) * activeTrack.durationSeconds;
                        setBgmPlayhead(sec);
                        if (soloPlaying) {
                          toggleSoloBgm(sec);
                        }
                      }}
                      onSelectionRangeChange={updateTrimRangeByRatio}
                      onSelectionMove={updateTrimRangeByRatio}
                      ariaLabel="背景音乐波形，支持鼠标拖拽框选配乐段落与滚轮放大"
                    />

                    <div className="bgmTrimRow">
                      <div className="bgmTrimInputs">
                        <label className="bgmTrimInputField">
                          <span>起点（秒）</span>
                          <input
                            type="number"
                            min={0}
                            max={Math.max(0, activeTrack.trimEndSeconds - 0.2)}
                            step={0.1}
                            value={Number(activeTrack.trimStartSeconds.toFixed(1))}
                            onChange={(event) => updateTrimInput("start", event.target.value)}
                          />
                        </label>
                        <label className="bgmTrimInputField">
                          <span>终点（秒）</span>
                          <input
                            type="number"
                            min={Math.min(activeTrack.durationSeconds, activeTrack.trimStartSeconds + 0.2)}
                            max={Number(activeTrack.durationSeconds.toFixed(1))}
                            step={0.1}
                            value={Number(activeTrack.trimEndSeconds.toFixed(1))}
                            onChange={(event) => updateTrimInput("end", event.target.value)}
                          />
                        </label>
                      </div>

                      <div className="bgmTrimActions">
                        <button
                          type="button"
                          className="bgmSmallBtn"
                          onClick={() => onUpdateTrackTrim(activeTrack.id, 0, activeTrack.durationSeconds)}
                        >
                          <RotateCcw size={13} />
                          <span>整首</span>
                        </button>
                        <button
                          type="button"
                          className={soloPlaying ? "bgmSmallBtn active" : "bgmSmallBtn"}
                          onClick={() => toggleSoloBgm()}
                        >
                          {soloPlaying ? <Square size={12} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
                          <span>{soloPlaying ? "停止仅听" : "仅听 BGM 选区"}</span>
                        </button>
                      </div>
                    </div>

                    {/* 截取保存当前 BGM 选区 */}
                    <div className="bgmSaveClipBar">
                      <label className="bgmSaveClipNameField">
                        <Scissors size={13} />
                        <input
                          type="text"
                          maxLength={80}
                          placeholder="输入截取后的配乐片段名称"
                          aria-label="截取配乐片段名称"
                          value={clipNameDraft}
                          onChange={(event) => setClipNameDraft(event.target.value)}
                        />
                      </label>
                      <button
                        type="button"
                        className="bgmSmallBtn primary"
                        disabled={savingClip || selectionDuration < 0.2}
                        onClick={() => void handleSaveTrimmedClip()}
                      >
                        {savingClip ? <Loader2 className="spin" size={13} /> : <Save size={13} />}
                        <span>{savingClip ? "保存中…" : "截取保存到配乐库"}</span>
                      </button>
                      <button
                        type="button"
                        className="bgmSmallBtn"
                        disabled={exportingTrim || selectionDuration < 0.2}
                        onClick={() => void handleExportTrimmedWav()}
                      >
                        {exportingTrim ? <Loader2 className="spin" size={13} /> : <Download size={13} />}
                        <span>导出选区 WAV</span>
                      </button>
                    </div>
                  </>
                ) : (
                  <div
                    className={dragOver ? "bgmDropZone dragOver" : "bgmDropZone"}
                    role="button"
                    tabIndex={0}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    onDragOver={(event) => {
                      event.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={onDropFile}
                  >
                    {importing ? <Loader2 className="spin" size={24} /> : <Upload size={24} />}
                    <strong>点击导入或拖入本地背景音乐（支持 .ncm 自动转 {outputFormat.toUpperCase()}）</strong>
                    <small>支持 MP3 / WAV / M4A / FLAC / OGG / 网易云 NCM，或切到上方「在线搜索下载」直接搜歌</small>
                  </div>
                )}
              </>
            )}

            {/* Tab B: 在线搜索与下载配乐（B站配乐 + 网易云音乐 + 链接/BV 号直解） */}
            {sourceTab === "search" && (
              <div className="bgmSearchPane">
                <form className="bgmSearchForm" onSubmit={onSearchSubmit}>
                  <label className="bgmSearchInputWrap">
                    <Search size={15} />
                    <input
                      type="text"
                      value={searchQuery}
                      placeholder="搜歌名、纯音乐氛围，或粘贴 B站/网易云链接、BV 号"
                      aria-label="搜索在线配乐"
                      onChange={(event) => setSearchQuery(event.target.value)}
                    />
                  </label>
                  <button type="submit" className="bgmSmallBtn primary" disabled={searching}>
                    {searching ? <Loader2 className="spin" size={13} /> : <Search size={13} />}
                    <span>{searching ? "搜索中…" : "搜索"}</span>
                  </button>
                </form>

                <div className="bgmSearchToolbar">
                  <div className="bgmScopePills" role="radiogroup" aria-label="配乐搜索来源">
                    {(
                      [
                        { id: "all", label: "全部来源" },
                        { id: "bilibili", label: "B站配乐" },
                        { id: "netease", label: "网易云" }
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={searchScope === opt.id ? "bgmScopePill active" : "bgmScopePill"}
                        onClick={() => {
                          setSearchScope(opt.id);
                          if (searchQuery.trim()) {
                            void executeSearch(searchQuery, opt.id);
                          }
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {searchScope !== "netease" && (
                    <label className="bgmOptionCheck" title="过滤掉超长电台合集，仅看 10 分钟以内的单曲 BGM">
                      <input
                        type="checkbox"
                        checked={shortOnly}
                        onChange={(event) => setShortOnly(event.target.checked)}
                      />
                      <span>仅看 10 分钟内单曲</span>
                    </label>
                  )}
                </div>

                <div className="bgmPresetChips" aria-label="常用配乐风格快捷搜索">
                  {QUICK_SEARCH_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className="bgmPresetChip"
                      disabled={searching}
                      onClick={() => void executeSearch(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                {/* 网易云正版账号登录状态栏 */}
                <div className={neteaseAccount.logged_in ? "bgmNeteaseAuthBar loggedIn" : "bgmNeteaseAuthBar"}>
                  <div className="bgmNeteaseAuthInfo">
                    {neteaseAccount.logged_in ? (
                      <>
                        {neteaseAccount.avatar_url ? (
                          <img
                            className="bgmNeteaseAvatar"
                            src={neteaseAccount.avatar_url}
                            alt=""
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <UserCheck size={15} />
                        )}
                        <strong>{neteaseAccount.nickname || "网易云用户"}</strong>
                        {neteaseAccount.is_vip ? (
                          <span className="bgmVipBadge">
                            <Crown size={11} />
                            <span>黑胶 VIP · 可直下完整版</span>
                          </span>
                        ) : (
                          <span className="bgmSourceTag vip">普通账号（仅免费/已购曲目）</span>
                        )}
                      </>
                    ) : (
                      <>
                        <QrCode size={15} />
                        <span>网易云未登录 · 扫码登录本人 VIP 账号可直接下载完整版并转为 WAV/MP3</span>
                      </>
                    )}
                  </div>
                  <div className="bgmNeteaseAuthActions">
                    {neteaseAccount.logged_in ? (
                      <>
                        <button
                          type="button"
                          className="bgmSmallBtn"
                          disabled={neteaseAuthBusy}
                          title="重新校验网易云登录与 VIP 权限"
                          onClick={() => void handleRefreshNeteaseStatus()}
                        >
                          {neteaseAuthBusy ? <Loader2 className="spin" size={12} /> : <RefreshCw size={12} />}
                          <span>刷新状态</span>
                        </button>
                        <button
                          type="button"
                          className="bgmSmallBtn danger"
                          disabled={neteaseAuthBusy}
                          onClick={() => void handleLogoutNetease()}
                        >
                          <LogOut size={12} />
                          <span>退出</span>
                        </button>
                      </>
                    ) : (
                      <>
                        {window.desktopNetease?.openWebLogin && (
                          <button
                            type="button"
                            className="bgmSmallBtn primary"
                            disabled={webLoginBusy}
                            title="打开官方网易云网页窗口登录（支持扫码/手机号/密码，不受接口风控影响，完成后自动关闭）"
                            onClick={() => void handleOpenNeteaseWebLogin()}
                          >
                            {webLoginBusy ? <Loader2 className="spin" size={13} /> : <Globe size={13} />}
                            <span>{webLoginBusy ? "等待登录…" : "网页窗口登录"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className={qrPanelOpen || window.desktopNetease?.openWebLogin ? "bgmSmallBtn" : "bgmSmallBtn primary"}
                          disabled={qrLoading}
                          onClick={() => {
                            if (qrPanelOpen) {
                              setQrPanelOpen(false);
                              setQrSession(null);
                              setQrPollState(null);
                            } else {
                              void handleOpenNeteaseQrLogin();
                            }
                          }}
                        >
                          {qrLoading ? <Loader2 className="spin" size={13} /> : <QrCode size={13} />}
                          <span>{qrPanelOpen ? "收起二维码" : "快捷扫码"}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {qrPanelOpen && (
                  <div className="bgmQrCard" aria-label="网易云音乐扫码登录">
                    <div className="bgmQrImgBox">
                      {qrLoading ? (
                        <Loader2 className="spin" size={24} />
                      ) : qrSession?.qr_image_data_url ? (
                        <img
                          src={qrSession.qr_image_data_url}
                          alt="网易云音乐登录二维码"
                          className={qrPollState?.status === "expired" ? "expired" : ""}
                        />
                      ) : (
                        <AlertCircle size={22} />
                      )}
                    </div>
                    <div className="bgmQrMeta">
                      <strong>手机网易云音乐 App 扫码授权登录</strong>
                      <p className="bgmQrStatusText">
                        {qrPollState?.status === "scanned" && qrPollState.avatar_url && (
                          <img
                            className="bgmNeteaseAvatar"
                            src={qrPollState.avatar_url}
                            alt=""
                            referrerPolicy="no-referrer"
                          />
                        )}
                        <span>
                          {qrPollState?.message || "正在生成二维码…"}
                          {qrPollState?.status === "scanned" && qrPollState.nickname
                            ? `（${qrPollState.nickname}）`
                            : ""}
                        </span>
                      </p>
                      <small>登录凭据仅经 Windows DPAPI 加密保存在本机，仅用于获取你本人账号拥有权限的音频流。</small>
                      <div className="bgmQrActions">
                        {window.desktopNetease?.openWebLogin && (
                          <button
                            type="button"
                            className="bgmSmallBtn primary"
                            disabled={webLoginBusy}
                            onClick={() => void handleOpenNeteaseWebLogin()}
                          >
                            {webLoginBusy ? <Loader2 className="spin" size={12} /> : <Globe size={12} />}
                            <span>改用网页窗口登录</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="bgmSmallBtn"
                          disabled={qrLoading}
                          onClick={() => void handleOpenNeteaseQrLogin()}
                        >
                          <RefreshCw size={12} />
                          <span>刷新二维码</span>
                        </button>
                        <button
                          type="button"
                          className="bgmSmallBtn"
                          onClick={() => {
                            setQrPanelOpen(false);
                            setQrSession(null);
                            setQrPollState(null);
                          }}
                        >
                          <span>取消</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {searchWarnings.length > 0 && (
                  <div className="bgmSearchWarning">
                    <AlertCircle size={13} />
                    <span>{searchWarnings.join("；")}</span>
                  </div>
                )}

                <div className="bgmSearchList" aria-label="在线配乐搜索结果">
                  {searching ? (
                    <div className="bgmSearchEmpty">
                      <Loader2 className="spin" size={20} />
                      <span>正在搜索配乐…</span>
                    </div>
                  ) : searchResults.length > 0 ? (
                    searchResults.map((item) => {
                      const trackKey = `${item.source}:${item.id}`;
                      const isPreviewing = previewTrackKey === trackKey;
                      const isPreviewLoading = previewLoadingKey === trackKey;
                      const isDownloadingLoad = downloadingKey === `${trackKey}:load`;
                      const isDownloadingSave = downloadingKey === `${trackKey}:save`;
                      const isBusy = Boolean(downloadingKey);
                      return (
                        <div key={trackKey} className={item.vip_only ? "bgmSearchRow muted" : "bgmSearchRow"}>
                          <div className="bgmSearchCover">
                            {item.cover_url ? (
                              <img src={item.cover_url} alt="" referrerPolicy="no-referrer" loading="lazy" />
                            ) : (
                              <Music size={16} />
                            )}
                          </div>
                          <div className="bgmSearchMeta">
                            <strong title={item.title}>{item.title}</strong>
                            <div className="bgmSearchSub">
                              <span>{item.artist || "未知作者"}</span>
                              {item.duration_seconds > 0 && (
                                <span>· {formatWaveformClock(item.duration_seconds)}</span>
                              )}
                              <span
                                className={
                                  item.vip_only
                                    ? "bgmSourceTag vip"
                                    : item.badge.includes("VIP")
                                      ? "bgmSourceTag vipAuth"
                                      : item.source === "bilibili"
                                        ? "bgmSourceTag bili"
                                        : "bgmSourceTag netease"
                                }
                              >
                                {item.badge}
                              </span>
                            </div>
                          </div>
                          <div className="bgmSearchRowActions">
                            {item.downloadable ? (
                              <>
                                <button
                                  type="button"
                                  className={isPreviewing ? "bgmSmallBtn active" : "bgmSmallBtn"}
                                  title={isPreviewing ? "停止试听" : "在线试听"}
                                  aria-label={isPreviewing ? `停止试听 ${item.title}` : `试听 ${item.title}`}
                                  onClick={() => togglePreviewTrack(item)}
                                >
                                  {isPreviewLoading ? (
                                    <Loader2 className="spin" size={13} />
                                  ) : isPreviewing ? (
                                    <Square size={12} fill="currentColor" />
                                  ) : (
                                    <Play size={13} fill="currentColor" />
                                  )}
                                  <span>{isPreviewing ? "停止" : "试听"}</span>
                                </button>
                                <button
                                  type="button"
                                  className="bgmSmallBtn primary"
                                  disabled={isBusy}
                                  title={`下载为 ${outputFormat.toUpperCase()} 并载入波形裁切`}
                                  onClick={() => void handleDownloadSearchItem(item, false)}
                                >
                                  {isDownloadingLoad ? <Loader2 className="spin" size={13} /> : <Download size={13} />}
                                  <span>{isDownloadingLoad ? "下载中…" : "下载载入"}</span>
                                </button>
                                <button
                                  type="button"
                                  className="bgmSmallBtn"
                                  disabled={isBusy}
                                  title={`下载为 ${outputFormat.toUpperCase()} 并直接存入本地配乐库`}
                                  aria-label={`存入配乐库 ${item.title}`}
                                  onClick={() => void handleDownloadSearchItem(item, true)}
                                >
                                  {isDownloadingSave ? <Loader2 className="spin" size={13} /> : <BookmarkPlus size={13} />}
                                </button>
                              </>
                            ) : (
                              <>
                                {!neteaseAccount.logged_in && item.source === "netease" && (
                                  <button
                                    type="button"
                                    className="bgmSmallBtn primary"
                                    disabled={webLoginBusy}
                                    title="登录你的网易云 VIP 账号后即可直接下载转换完整版"
                                    onClick={() => {
                                      if (window.desktopNetease?.openWebLogin) {
                                        void handleOpenNeteaseWebLogin();
                                      } else {
                                        void handleOpenNeteaseQrLogin();
                                      }
                                    }}
                                  >
                                    {window.desktopNetease?.openWebLogin ? <Globe size={12} /> : <QrCode size={12} />}
                                    <span>登录网易云</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="bgmSmallBtn"
                                  title="点击去 B站搜索同名纯音乐，或在本地下载 .ncm 后拖入「NCM 转 WAV/MP3」"
                                  onClick={() => void executeSearch(`${item.title} ${item.artist}`.trim(), "bilibili")}
                                >
                                  <Search size={12} />
                                  <span>去 B站搜同名</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div className="bgmSearchEmpty">
                      <Search size={20} />
                      <span>
                        {hasSearched
                          ? "没有匹配的在线配乐结果"
                          : "输入关键词或点上方风格标签搜索配乐，支持在线试听与一键下载转 MP3/WAV"}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab C: 抖音常态登录与收藏音乐自动增量同步 */}
            {sourceTab === "douyin" && (
              <div className="bgmDouyinPane">
                {!window.desktopDouyinBgm ? (
                  <div className="bgmSearchEmpty">
                    <Heart size={20} />
                    <span>抖音常态登录与收藏音乐同步需在桌面客户端（Electron）中运行。</span>
                  </div>
                ) : (
                  <>
                    {/* 抖音常态登录账号栏 */}
                    <div className={douyinState?.account.loggedIn ? "bgmDouyinAuthBar loggedIn" : "bgmDouyinAuthBar"}>
                      <div className="bgmNeteaseAuthInfo">
                        {douyinState?.account.loggedIn ? (
                          <>
                            {douyinState.account.avatarUrl ? (
                              <img
                                className="bgmNeteaseAvatar"
                                src={douyinState.account.avatarUrl}
                                alt=""
                                referrerPolicy="no-referrer"
                              />
                            ) : (
                              <UserCheck size={15} />
                            )}
                            <strong>{douyinState.account.nickname || "抖音用户"}</strong>
                            <span className="bgmDouyinLiveBadge">已常态登录</span>
                            {douyinState.lastSyncSummary && (
                              <span className="bgmSectionSub">· {douyinState.lastSyncSummary}</span>
                            )}
                          </>
                        ) : (
                          <>
                            <Heart size={15} />
                            <span>抖音未登录 · 登录一次常态保活，自动读取收藏的音乐/收藏夹并转为 {outputFormat.toUpperCase()} 入配乐库</span>
                          </>
                        )}
                      </div>
                      <div className="bgmNeteaseAuthActions">
                        {douyinState?.account.loggedIn ? (
                          <>
                            <button
                              type="button"
                              className="bgmSmallBtn primary"
                              disabled={douyinState.syncing || douyinState.downloading}
                              onClick={() => void handleDouyinSyncNow()}
                            >
                              {douyinState.syncing ? <Loader2 className="spin" size={13} /> : <RefreshCw size={13} />}
                              <span>{douyinState.syncing ? "同步中…" : "立即同步"}</span>
                            </button>
                            <button
                              type="button"
                              className="bgmSmallBtn"
                              disabled={douyinLoginBusy}
                              title="打开官方抖音网页窗口进行滑块验证或切换账号"
                              onClick={() => void handleDouyinOpenLogin(true)}
                            >
                              <Globe size={12} />
                              <span>验证/切换</span>
                            </button>
                            <button
                              type="button"
                              className="bgmSmallBtn danger"
                              disabled={douyinState.syncing || douyinState.downloading}
                              onClick={() => void handleDouyinLogout()}
                            >
                              <LogOut size={12} />
                              <span>退出</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="bgmSmallBtn primary"
                            disabled={douyinLoginBusy}
                            onClick={() => void handleDouyinOpenLogin(false)}
                          >
                            {douyinLoginBusy ? <Loader2 className="spin" size={13} /> : <Globe size={13} />}
                            <span>{douyinLoginBusy ? "等待登录…" : "登录抖音账号"}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {douyinState?.needsVerification && (
                      <div className="bgmSearchWarning">
                        <ShieldAlert size={14} />
                        <span className="bgmFeedbackText">
                          {douyinState.lastError || "抖音触发安全验证或滑块校验，请点击右侧打开官方窗口手动验证后自动恢复同步。"}
                        </span>
                        <button
                          type="button"
                          className="bgmSmallBtn primary"
                          disabled={douyinLoginBusy}
                          onClick={() => void handleDouyinOpenLogin(true)}
                        >
                          <span>打开抖音窗口验证</span>
                        </button>
                      </div>
                    )}

                    {/* 同步来源与自动化规则栏 */}
                    {douyinState && (
                      <div className="bgmDouyinConfigBox">
                        <div className="bgmSearchToolbar">
                          <div className="bgmScopePills" role="radiogroup" aria-label="抖音配乐收藏来源">
                            {(
                              [
                                { id: "music", label: "收藏的音乐" },
                                { id: "folder", label: "指定收藏夹" },
                                { id: "videos", label: "收藏视频配乐" }
                              ] as Array<{ id: DouyinBgmSourceMode; label: string }>
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                className={douyinState.settings.sourceMode === opt.id ? "bgmScopePill active" : "bgmScopePill"}
                                disabled={douyinState.syncing}
                                onClick={() =>
                                  void handleDouyinUpdateSettings({ sourceMode: opt.id }, douyinState.account.loggedIn)
                                }
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>

                          {douyinState.settings.sourceMode === "folder" && (
                            <label className="bgmDouyinFolderSelect">
                              <span>收藏夹：</span>
                              <select
                                aria-label="选择抖音自定义收藏夹"
                                value={douyinState.settings.selectedFolderId}
                                disabled={douyinState.syncing || douyinState.folders.length === 0}
                                onChange={(event) => {
                                  const fid = event.target.value;
                                  const picked = douyinState.folders.find((f) => f.id === fid);
                                  void handleDouyinUpdateSettings(
                                    { selectedFolderId: fid, selectedFolderName: picked?.name || "" },
                                    douyinState.account.loggedIn
                                  );
                                }}
                              >
                                {douyinState.folders.length === 0 ? (
                                  <option value="">请先点「立即同步」拉取收藏夹</option>
                                ) : (
                                  douyinState.folders.map((folder) => (
                                    <option key={folder.id} value={folder.id}>
                                      {folder.name}（{folder.totalCount}）
                                    </option>
                                  ))
                                )}
                              </select>
                            </label>
                          )}
                        </div>

                        <div className="bgmDouyinAutoRow">
                          <label className="bgmOptionCheck">
                            <input
                              type="checkbox"
                              checked={douyinState.settings.autoSyncOnOpen}
                              onChange={(event) =>
                                void handleDouyinUpdateSettings({ autoSyncOnOpen: event.target.checked })
                              }
                            />
                            <span>打开配乐台自动同步</span>
                          </label>
                          <label className="bgmOptionCheck">
                            <input
                              type="checkbox"
                              checked={douyinState.settings.autoDownloadNew}
                              onChange={(event) =>
                                void handleDouyinUpdateSettings({ autoDownloadNew: event.target.checked })
                              }
                            />
                            <span>发现新收藏自动下载入库</span>
                          </label>
                          <label className="bgmOptionCheck">
                            <input
                              type="checkbox"
                              checked={douyinState.settings.backgroundSyncEnabled}
                              onChange={(event) =>
                                void handleDouyinUpdateSettings({ backgroundSyncEnabled: event.target.checked })
                              }
                            />
                            <Clock size={12} />
                            <span>后台定时同步</span>
                          </label>
                          {douyinState.settings.backgroundSyncEnabled && (
                            <select
                              className="bgmDouyinIntervalSelect"
                              aria-label="后台同步间隔"
                              value={douyinState.settings.backgroundIntervalMinutes}
                              onChange={(event) =>
                                void handleDouyinUpdateSettings({
                                  backgroundIntervalMinutes: Number(event.target.value) as 15 | 30 | 60
                                })
                              }
                            >
                              <option value={15}>每 15 分钟</option>
                              <option value={30}>每 30 分钟</option>
                              <option value={60}>每 60 分钟</option>
                            </select>
                          )}
                        </div>
                      </div>
                    )}

                    {/* 下载进度或新增汇总栏 */}
                    {douyinState?.downloading && douyinState.downloadProgress && (
                      <div className="bgmFeedback">
                        <Loader2 className="spin" size={14} />
                        <span className="bgmFeedbackText">
                          正在自动下载并转为 {outputFormat.toUpperCase()}（{douyinState.downloadProgress.current}/
                          {douyinState.downloadProgress.total}）：{douyinState.downloadProgress.title}
                        </span>
                      </div>
                    )}

                    {douyinState?.account.loggedIn && douyinState.tracks.length > 0 && (() => {
                      const unsyncedCount = douyinState.tracks.filter((t) => !t.syncedClipId).length;
                      const syncedInView = douyinState.tracks.length - unsyncedCount;
                      return (
                        <div className="bgmDouyinSummaryBar">
                          <span>
                            当前列表 <strong>{douyinState.tracks.length}</strong> 首 · 已入配乐库{" "}
                            <strong>{syncedInView}</strong> 首 · 新增待下载 <strong>{unsyncedCount}</strong> 首
                          </span>
                          {unsyncedCount > 0 && (
                            <button
                              type="button"
                              className="bgmSmallBtn primary"
                              disabled={douyinState.downloading || douyinState.syncing}
                              onClick={() => void handleDouyinDownloadAllNew()}
                            >
                              {douyinState.downloading ? <Loader2 className="spin" size={12} /> : <Download size={12} />}
                              <span>一键下载全部新增（{unsyncedCount}）</span>
                            </button>
                          )}
                        </div>
                      );
                    })()}

                    {/* 抖音收藏音乐列表 */}
                    <div className="bgmSearchList" aria-label="抖音收藏音乐列表">
                      {douyinState?.syncing ? (
                        <div className="bgmSearchEmpty">
                          <Loader2 className="spin" size={20} />
                          <span>正在通过隔离浏览器读取你的抖音收藏列表…</span>
                        </div>
                      ) : douyinState?.tracks && douyinState.tracks.length > 0 ? (
                        douyinState.tracks.map((track) => {
                          const pKey = `dy:${track.key}`;
                          const isPreviewing = previewTrackKey === pKey;
                          const isPreviewLoading = previewLoadingKey === pKey;
                          const isLoadingTrack = douyinActionKey === `${track.key}:load`;
                          const isSavingTrack = douyinActionKey === `${track.key}:save`;
                          const matchedSavedClip = track.syncedClipId
                            ? savedClips.find((c) => c.id === track.syncedClipId) || null
                            : null;
                          return (
                            <div key={track.key} className="bgmSearchRow">
                              <div className="bgmSearchCover">
                                {track.coverUrl ? (
                                  <img src={track.coverUrl} alt="" referrerPolicy="no-referrer" loading="lazy" />
                                ) : (
                                  <Music size={16} />
                                )}
                              </div>
                              <div className="bgmSearchMeta">
                                <strong title={track.title}>{track.title}</strong>
                                <div className="bgmSearchSub">
                                  <span>{track.author}</span>
                                  {track.durationSeconds > 0 && (
                                    <span>· {formatWaveformClock(track.durationSeconds)}</span>
                                  )}
                                  <span className="bgmSourceTag douyin">{track.sourceLabel}</span>
                                  {track.syncedClipId && <span className="bgmSourceTag synced">已入库</span>}
                                </div>
                              </div>
                              <div className="bgmSearchRowActions">
                                <button
                                  type="button"
                                  className={isPreviewing ? "bgmSmallBtn active" : "bgmSmallBtn"}
                                  title={isPreviewing ? "停止试听" : "在线试听"}
                                  onClick={() => togglePreviewDouyinTrack(track)}
                                >
                                  {isPreviewLoading ? (
                                    <Loader2 className="spin" size={13} />
                                  ) : isPreviewing ? (
                                    <Square size={12} fill="currentColor" />
                                  ) : (
                                    <Play size={13} fill="currentColor" />
                                  )}
                                  <span>{isPreviewing ? "停止" : "试听"}</span>
                                </button>
                                {matchedSavedClip ? (
                                  <button
                                    type="button"
                                    className="bgmSmallBtn primary"
                                    disabled={loadingSavedClipId === matchedSavedClip.id}
                                    onClick={() => {
                                      void handleSelectSavedClip(matchedSavedClip).then(() => setSourceTab("local"));
                                    }}
                                  >
                                    {loadingSavedClipId === matchedSavedClip.id ? (
                                      <Loader2 className="spin" size={12} />
                                    ) : (
                                      <Music size={12} />
                                    )}
                                    <span>载入波形</span>
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="bgmSmallBtn primary"
                                      disabled={Boolean(douyinActionKey) || douyinState.downloading}
                                      onClick={() => void handleDouyinDownloadTrack(track, false)}
                                    >
                                      {isLoadingTrack ? <Loader2 className="spin" size={12} /> : <Download size={12} />}
                                      <span>{isLoadingTrack ? "下载中…" : "下载载入"}</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="bgmSmallBtn"
                                      disabled={Boolean(douyinActionKey) || douyinState.downloading}
                                      title={`下载为 ${outputFormat.toUpperCase()} 并存入本地配乐库`}
                                      onClick={() => void handleDouyinDownloadTrack(track, true)}
                                    >
                                      {isSavingTrack ? <Loader2 className="spin" size={12} /> : <BookmarkPlus size={12} />}
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })
                      ) : (
                        <div className="bgmSearchEmpty">
                          <Heart size={20} />
                          <span>
                            {douyinState?.account.loggedIn
                              ? douyinState.lastError || "暂无同步结果，点击上方「立即同步」读取你在抖音收藏的音乐或切换收藏夹"
                              : "点击上方「登录抖音账号」在官方窗口登录一次，后续重启软件自动保持登录并增量同步配乐"}
                          </span>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Tab D: 网易云 NCM 专用格式批量自动转 WAV / MP3 */}
            {sourceTab === "ncm" && (
              <div className="bgmNcmPane">
                <div className="bgmNcmOptionsRow">
                  <label className="bgmOptionCheck">
                    <input
                      type="checkbox"
                      checked={ncmSaveToLibrary}
                      onChange={(event) => setNcmSaveToLibrary(event.target.checked)}
                    />
                    <span>转换后同时加入本地配乐库</span>
                  </label>
                  <span className="bgmSectionSub">
                    当前目标格式：<strong>{outputFormat.toUpperCase()}</strong>（可在右上角切换 MP3 / WAV）
                  </span>
                </div>

                <div
                  className={ncmDragOver ? "bgmDropZone compact dragOver" : "bgmDropZone compact"}
                  role="button"
                  tabIndex={0}
                  onClick={() => ncmInputRef.current?.click()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      ncmInputRef.current?.click();
                    }
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setNcmDragOver(true);
                  }}
                  onDragLeave={() => setNcmDragOver(false)}
                  onDrop={onNcmDrop}
                >
                  {ncmConverting ? <Loader2 className="spin" size={22} /> : <FileAudio2 size={22} />}
                  <strong>点击选择或拖入一个/多个网易云 .ncm 文件</strong>
                  <small>
                    自动解析歌名与歌手，无损还原并转为 {outputFormat === "mp3" ? "MP3（320kbps）" : "WAV（PCM16）"}，支持直接载入波形或定位输出文件
                  </small>
                </div>

                {ncmEntries.length > 0 && (
                  <div className="bgmNcmList" aria-label="NCM 转换结果列表">
                    {ncmEntries.map((entry) => (
                      <div key={entry.id} className="bgmNcmRow">
                        <div className="bgmNcmInfo">
                          <div className="bgmNcmTitleRow">
                            {entry.status === "converting" ? (
                              <Loader2 className="spin" size={14} />
                            ) : entry.status === "done" ? (
                              <CheckCircle2 size={14} className="bgmNcmOkIcon" />
                            ) : (
                              <AlertCircle size={14} className="bgmNcmErrIcon" />
                            )}
                            <strong title={entry.result?.name || entry.fileName}>
                              {entry.result?.name || entry.fileName}
                            </strong>
                          </div>
                          <div className="bgmSearchSub">
                            {entry.status === "converting" && <span>正在解密并转换为 {outputFormat.toUpperCase()}…</span>}
                            {entry.status === "error" && <span className="bgmNcmErrText">{entry.error}</span>}
                            {entry.status === "done" && entry.result && (
                              <>
                                <span className="bgmSourceTag netease">
                                  NCM({entry.result.source_format.toUpperCase()}) → {entry.result.output_format.toUpperCase()}
                                </span>
                                {entry.result.duration_seconds > 0 && (
                                  <span>· {formatWaveformClock(entry.result.duration_seconds)}</span>
                                )}
                                {entry.result.file_size_bytes > 0 && (
                                  <span>· {formatBytesCompact(entry.result.file_size_bytes)}</span>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        {entry.status === "done" && entry.result && (
                          <div className="bgmSearchRowActions">
                            <button
                              type="button"
                              className="bgmSmallBtn primary"
                              disabled={loadingConvertedPath === entry.result.file_path}
                              onClick={() => void handleLoadConvertedToWaveform(entry.result!)}
                            >
                              {loadingConvertedPath === entry.result.file_path ? (
                                <Loader2 className="spin" size={12} />
                              ) : (
                                <Music size={12} />
                              )}
                              <span>载入波形</span>
                            </button>
                            {window.desktopFiles?.revealInFolder && (
                              <button
                                type="button"
                                className="bgmSmallBtn"
                                title={`打开转换后的文件：${entry.result.file_path}`}
                                onClick={() => void window.desktopFiles?.revealInFolder(entry.result!.file_path)}
                              >
                                <FolderOpen size={12} />
                                <span>位置</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="bgmSmallBtn"
                              title={`另存为 .${entry.result.output_format}`}
                              onClick={() => handleDownloadConvertedFile(entry.result!)}
                            >
                              <Download size={12} />
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* Tab L: 配乐库统一综合管理（重命名/收藏/标签/备注/ZIP备份恢复） */}
            {sourceTab === "library" && (
              <BgmLibraryManagerPanel
                savedClips={savedClips}
                activeClipId={activeTrack?.savedClipId ?? null}
                loadingSavedClipId={loadingSavedClipId}
                outputFormat={outputFormat}
                stopSignal={libraryStopSignal}
                onStopExternalAudio={() => {
                  soloPlayerRef.current?.stop(0);
                  ensemblePlayerRef.current?.stop();
                  stopOnlinePreview();
                  setSoloPlaying(false);
                  setEnsemblePlaying(false);
                  setEnsembleElapsed(0);
                }}
                onSelectAndLoadToWaveform={async (clip) => {
                  await handleSelectSavedClip(clip);
                  setSourceTab("local");
                }}
                onUpdateClip={onUpdateSavedClip}
                onDeleteClip={onDeleteSavedClip}
                onBatchDeleteClips={onBatchDeleteSavedClips}
                onRefreshLibrary={onRefreshSavedClips}
                onRegisterSavedClip={onRegisterSavedClip}
                onSendClipToSeparation={onSendClipToSeparation}
                requestConfirmation={requestConfirmation}
              />
            )}
          </section>

          {/* 2. 人声 + BGM 混音试听与实时调音（配乐库管理页隐藏以释放双栏空间） */}
          {sourceTab !== "library" && (
          <section className="bgmSectionCard">
            <div className="bgmSectionHead">
              <div className="bgmSectionTitle">
                <Sparkles size={16} />
                <span>音色 + BGM 综合试听{externalVoiceTarget ? ` · ${externalVoiceTarget.title}` : ""}</span>
                <span className="bgmSectionSub">实时混音不改原文件 · 支持后端自动闪避归档</span>
              </div>
            </div>

            <div className="bgmVoiceSourceTabs" role="radiogroup" aria-label="选择混音人声来源">
              <button
                type="button"
                className={voiceSource === "generated" ? "bgmVoiceSourceTab active" : "bgmVoiceSourceTab"}
                disabled={!hasGeneratedAudio}
                onClick={() => {
                  if (ensemblePlaying) {
                    ensemblePlayerRef.current?.stop();
                    setEnsemblePlaying(false);
                  }
                  setVoiceSource("generated");
                }}
              >
                <Volume2 size={16} />
                <span>
                  <strong>当前生成配音</strong>
                  <small>{hasGeneratedAudio ? generatedAudioLabel : "尚未生成音频"}</small>
                </span>
              </button>
              <button
                type="button"
                className={voiceSource === "voice_sample" ? "bgmVoiceSourceTab active" : "bgmVoiceSourceTab"}
                disabled={!hasVoiceSample}
                onClick={() => {
                  if (ensemblePlaying) {
                    ensemblePlayerRef.current?.stop();
                    setEnsemblePlaying(false);
                  }
                  setVoiceSource("voice_sample");
                }}
              >
                <Mic size={16} />
                <span>
                  <strong>当前选中角色样音</strong>
                  <small>{hasVoiceSample ? voiceSampleLabel : "未选择带样音的角色"}</small>
                </span>
              </button>
            </div>

            <div className="bgmMixerSliders">
              <label className="bgmSliderField">
                <span className="bgmSliderHead">
                  <span>人声音量</span>
                  <output>{Math.round(mixSettings.voiceVolume * 100)}%</output>
                </span>
                <input
                  type="range"
                  min={0}
                  max={150}
                  step={5}
                  value={Math.round(mixSettings.voiceVolume * 100)}
                  onChange={(event) =>
                    onChangeMixSettings((prev) => ({ ...prev, voiceVolume: Number(event.target.value) / 100 }))
                  }
                />
              </label>
              <label className="bgmSliderField">
                <span className="bgmSliderHead">
                  <span>BGM 音量</span>
                  <output>{Math.round(mixSettings.bgmVolume * 100)}%</output>
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(mixSettings.bgmVolume * 100)}
                  onChange={(event) =>
                    onChangeMixSettings((prev) => ({ ...prev, bgmVolume: Number(event.target.value) / 100 }))
                  }
                />
              </label>
              <label className="bgmSliderField">
                <span className="bgmSliderHead">
                  <span>BGM 前奏铺垫</span>
                  <output>{mixSettings.introDelaySeconds.toFixed(1)}s</output>
                </span>
                <input
                  type="range"
                  min={0}
                  max={50}
                  step={5}
                  value={Math.round(mixSettings.introDelaySeconds * 10)}
                  onChange={(event) =>
                    onChangeMixSettings((prev) => ({ ...prev, introDelaySeconds: Number(event.target.value) / 10 }))
                  }
                />
              </label>
            </div>

            <div className="bgmOptionRow">
              <label className="bgmOptionCheck">
                <input
                  type="checkbox"
                  checked={mixSettings.loopSelection}
                  onChange={(event) => onChangeMixSettings((prev) => ({ ...prev, loopSelection: event.target.checked }))}
                />
                <span>选区循环铺底</span>
              </label>
              <label className="bgmOptionCheck">
                <input
                  type="checkbox"
                  checked={mixSettings.fadeEnabled}
                  onChange={(event) => onChangeMixSettings((prev) => ({ ...prev, fadeEnabled: event.target.checked }))}
                />
                <span>首尾平滑淡入淡出</span>
              </label>
              <label className="bgmOptionCheck" title="开口说话时自动压低背景音乐，静音停顿平滑回升">
                <input
                  type="checkbox"
                  checked={backendDuckingEnabled}
                  onChange={(event) => setBackendDuckingEnabled(event.target.checked)}
                />
                <span>人声自动闪避（-{backendDuckingDb}dB）</span>
              </label>
              {backendDuckingEnabled && (
                <input
                  type="range"
                  min={4}
                  max={20}
                  step={2}
                  value={backendDuckingDb}
                  aria-label="自动闪避深度"
                  style={{ width: "86px" }}
                  onChange={(event) => setBackendDuckingDb(Number(event.target.value))}
                />
              )}
              <select
                value={backendMixFormat}
                aria-label="混音归档格式"
                onChange={(event) => setBackendMixFormat(event.target.value as "wav" | "mp3")}
                style={{ padding: "3px 8px", borderRadius: "6px", fontSize: "12px" }}
              >
                <option value="mp3">归档 MP3</option>
                <option value="wav">归档 WAV</option>
              </select>
            </div>

            <div className="bgmTransportDeck">
              <button
                type="button"
                className="bgmEnsemblePlayBtn"
                disabled={ensembleLoading || !canAuditionVoice}
                onClick={() => void toggleEnsemblePlayback()}
              >
                {ensembleLoading ? (
                  <Loader2 className="spin" size={16} />
                ) : ensemblePlaying ? (
                  <Pause size={16} fill="currentColor" />
                ) : (
                  <Play size={16} fill="currentColor" />
                )}
                <span>
                  {ensemblePlaying
                    ? "停止合奏"
                    : activeTrack
                      ? "合奏试听（人声 + BGM）"
                      : "仅试听人声"}
                </span>
              </button>

              <div className="bgmTransportProgress">
                <div className="bgmTransportBar">
                  <span style={{ width: `${ensembleProgress}%` }} />
                </div>
                <div className="bgmTransportClock">
                  <span>{formatWaveformClock(ensembleElapsed, true)}</span>
                  <span>{ensembleTotal > 0 ? formatWaveformClock(ensembleTotal, true) : "待播放"}</span>
                </div>
              </div>

              <button
                type="button"
                className={bgmMutedAb ? "bgmSmallBtn active" : "bgmSmallBtn"}
                disabled={!activeTrack}
                title="切换静音 BGM，便于 A/B 对比纯人声与配乐效果"
                onClick={() => setBgmMutedAb((prev) => !prev)}
              >
                {bgmMutedAb ? <VolumeX size={14} /> : <Volume2 size={14} />}
                <span>{bgmMutedAb ? "已静音 BGM" : "静音 BGM 对比"}</span>
              </button>

              <button
                type="button"
                className="bgmSmallBtn"
                disabled={!activeTrack || !canAuditionVoice || exportingMix}
                onClick={() => void handleExportMixedWav()}
              >
                {exportingMix ? <Loader2 className="spin" size={14} /> : <Download size={14} />}
                <span>导出混音 WAV</span>
              </button>

              <button
                type="button"
                className="bgmSmallBtn primary"
                disabled={!activeTrack?.savedClipId || (!externalVoiceTarget?.audioUrl && !externalVoiceTarget?.filePath) || archivingBackendMix}
                title={
                  !activeTrack?.savedClipId
                    ? "请先将当前配乐保存到配乐库或从配乐库载入"
                    : "使用后端自动闪避引擎混音并归档至成果中心"
                }
                onClick={() => void handleBackendDuckingArchive()}
              >
                {archivingBackendMix ? <Loader2 className="spin" size={14} /> : <Sparkles size={14} />}
                <span>{archivingBackendMix ? "混音归档中…" : `自动闪避归档 ${backendMixFormat.toUpperCase()}`}</span>
              </button>
            </div>
          </section>
          )}

          {sourceTab !== "library" && (error || feedback) && (
            <div className={error ? "bgmFeedback error" : "bgmFeedback"} role={error ? "alert" : "status"}>
              <AlertCircle size={15} />
              <span className="bgmFeedbackText">{error || feedback}</span>
              {!error && lastConvertedFilePath && window.desktopFiles?.revealInFolder && (
                <button
                  type="button"
                  className="bgmSmallBtn"
                  onClick={() => void window.desktopFiles?.revealInFolder(lastConvertedFilePath)}
                >
                  <FolderOpen size={12} />
                  <span>打开文件位置</span>
                </button>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
