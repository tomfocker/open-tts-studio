import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Copy,
  Cpu,
  Download,
  FileText,
  Film,
  FolderOpen,
  Gauge,
  Layers,
  Library,
  Link2,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Maximize2,
  Mic2,
  Minimize2,
  Minus,
  Music,
  Info,
  Pause,
  Palette,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Radio,
  Save,
  Search,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Star,
  Moon,
  Sun,
  Trash2,
  Upload,
  Volume2,
  Wand2,
  Waves,
  Wifi,
  X
} from "lucide-react";
import QRCode from "qrcode";
import appIconUrl from "./assets/app-icon.png";
import { CSSProperties, ChangeEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ConfirmationDialog, type ConfirmationRequest } from "./ConfirmationDialog";
import { ErrorBoundary } from "./components/ErrorBoundary";

import {
  activateVoiceReference,
  activateModelPackage,
  cancelBatchProject,
  cancelSpeechJob,
  checkModelInstance,
  cleanVoiceReference,
  createSpeechJob,
  createVoiceReference,
  createVoice,
  createBatchProject,
  deleteAudioAsset,
  batchDeleteSavedBgmClips,
  deleteSavedBgmClip,
  updateSavedBgmClip,
  clearTaskRecords,
  deleteBatchProjectSegmentHistory,
  deleteSpeechJobHistoryRecord,
  deleteTaskRecord,
  deleteVoice,
  deleteVoiceReference,
  exportVoicePackage,
  fetchAppSettings,
  fetchAudioAssets,
  fetchBatchProjects,
  fetchModelInstances,
  fetchModelPackages,
  fetchModels,
  fetchSavedBgmClips,
  fetchSpeechJob,
  fetchSystemStatus,
  fetchTaskSummaries,
  fetchVocalCleanCapabilities,
  fetchVoiceQuality,
  fetchVoices,
  exportSettingsBackup,
  fetchDoubaoStatus,
  fetchDoubaoVoices,
  fetchDoubaoPrefetchTasks,
  fetchDoubaoPrefetchTaskSummary,
  getApiBase,
  importSettingsBackup,
  importVoicePackage,
  fetchRealtimePrewarmStatus,
  inspectModelPackage,
  prewarmRealtimeRuntime,
  type RealtimeEngineId,
  type RealtimePrewarmStatus,
  polishVoicePrompt,
  pauseDoubaoPrefetch,
  resumeDoubaoPrefetch,
  cancelDoubaoPrefetch,
  retryDoubaoPrefetch,
  registerModelPackage,
  releaseRealtimeRuntime,
  reserveRealtimeRuntime,
  retryBatchProject,
  retrySpeechJob,
  recognizeVoiceReferenceClip,
  repairVoiceAudio,
  runBatchProject,
  resumeBatchProject,
  saveAppSettings,
  saveBgmClip,
  testLlmConnection,
  transformLlmText,
  startModelRuntime,
  stopModelRuntime,
  toAudioUrl,
  toBgmAudioUrl,
  toVoiceReferenceAudioUrl,
  updateBatchProject,
  updateModelPackage,
  updateModelInstance,
  updateVoice,
  updateVoiceReference,
  type GenerateSpeechOptions
} from "./api";
import { DoubaoRealtimeWorkspace } from "./DoubaoRealtimeWorkspace";
import { DoubaoWorkspace } from "./DoubaoWorkspace";
import { EnhancementWorkspace } from "./EnhancementWorkspace";
import { MediaSamplerWorkspace, type MediaSamplerVoiceSample } from "./MediaSamplerWorkspace";
import { LiveOscilloscope } from "./components/LiveOscilloscope";
import { SettingsCenterModal } from "./components/SettingsCenterModal";
import { VinylStageHero } from "./components/VinylStageHero";
import { SeparationWorkspace } from "./SeparationWorkspace";
import { RealtimeWorkspace } from "./RealtimeWorkspace";
import { TranscriptionWorkspace } from "./TranscriptionWorkspace";
import type {
  AudioAsset,
  AppUpdateState,
  AppSettings,
  BatchProject,
  BatchProjectCreate,
  BilibiliAudioOptionsResult,
  BilibiliDownloadVideoRequest,
  BilibiliDownloadVideoResult,
  BilibiliExtractLocalSampleResult,
  BilibiliExtractSampleRequest,
  BilibiliExtractSampleResult,
  BilibiliLoginQrPayload,
  BilibiliLoginSession,
  BilibiliMediaHistoryEntry,
  BilibiliMediaHistoryItem,
  BilibiliParsedItem,
  BilibiliParsedLink,
  BilibiliPollLoginPayload,
  BilibiliSamplerState,
  BilibiliVideoQuality,
  DoubaoStatus,
  DoubaoVoice,
  DoubaoPrefetchTask,
  DoubaoPrefetchTaskSummary,
  ModelDirectory,
  ModelHealthResult,
  ModelInfo,
  ModelInstanceProfile,
  ModelPackageRecord,
  QwenRuntimeResolution,
  IpcResponse,
  SpeechResult,
  SpeechJob,
  BgmClipUpdatePayload,
  SavedBgmClip,
  SettingsBackup,
  SystemStatus,
  TaskResult,
  TaskSummary,
  VocalCleanCapabilities,
  VocalCleanMode,
  VoiceInfo,
  VoiceQualityReport,
  WorkerStatus,
  GlobalLlmSettings,
  LlmPolishResult,
  LlmTextTransformResult
} from "./types";

import {
  AudioWaveform,
  SAMPLER_MIN_CLIP_SECONDS,
  VIDEO_WAVEFORM_MAX_ANALYSIS_BYTES,
  WAVEFORM_MAX_ANALYSIS_BYTES,
  clampWaveformRatio,
  decodeWaveformPeaks
} from "./components/AudioWaveform";
import { BgmAuditionModal, type BgmVoiceSourceKind } from "./components/BgmAuditionModal";
import { BatchDubbingWorkspace } from "./components/BatchDubbingWorkspace";
import {
  BgmBedController,
  DEFAULT_BGM_MIX_SETTINGS,
  type BgmMixSettings,
  type BgmTrack,
  decodeAudioBufferFromBytes,
  decodeBgmArrayBuffer
} from "./utils/bgmMixer";
import {
  cloneModeLabels,
  type AccentTheme,
  type AppTheme,
  type CloneMode,
  type DesktopStorageInfo,
  type DrawCandidate,
  type DrawSession,
  type PendingModelSwitch,
  type PrimaryWorkspace,
  type ReferenceAudioEditorState,
  type ReferenceAudioEditorTarget,
  type ResultVoiceSaveMode,
  type SettingsDraft,
  type SettingsSection,
  type TaskCenterResult,
  type ThemeTransitionDocument,
  type VoiceAvatar,
  type VoiceAvatarPackId,
  type VoiceLibrarySaveSource,
  type VoiceManagerDraft,
  type VoicePreset,
  type VoiceReferencePreset,
  type WaveformStatus,
  type ModelWarmupState
} from "./app-types";
import {
  APP_ACCENT_STORAGE_KEY,
  APP_THEME_STORAGE_KEY,
  VOICE_AVATAR_PACKS,
  VOICE_AVATAR_STORAGE_KEY,
  VOICE_FAVORITES_STORAGE_KEY,
  accentThemeOptions,
  defaultGlobalLlmSettings,
  generationPhases,
  indexTts2ParameterHints,
  readAccentTheme,
  readAppTheme,
  readVoiceAvatars,
  readVoiceFavorites,
  resolveVoiceAvatarPack,
  voiceAvatarAuraFor,
  voiceAvatarFor,
  voiceAvatarPackStyle,
  voiceAvatarStyle,
  breezeTts2ParameterHints,
  voicePresets,
  voxcpm2ParameterHints
} from "./utils/app-presets";
import {
  asEbookTaskSummary,
  audioAssetOriginLabel,
  audioAssetSourceLabel,
  batchProjectProgress,
  batchProjectStatusLabel,
  batchSegmentStatusLabel,
  buildTaskDiagnosticText,
  capabilityHint,
  clampPercent,
  cloneModeNeedsReferenceText,
  cloneModeNeedsVoice,
  commercialUseLabel,
  controlPromptGuide,
  controlPromptPlaceholder,
  createDefaultBilibiliSamplerState,
  createGeneratedReferenceName,
  createGeneratedVoiceName,
  createImportedVoicePreset,
  createModelProfileDraft,
  createSettingsDraft,
  createVoiceManagerDraft,
  displayTaskTitle,
  ebookChapterStatusLabel,
  ebookPrefetchProgress,
  featureLabel,
  formatAssetSize,
  formatDuration,
  formatHistoryTime,
  formatMemory,
  formatPackageSize,
  formatPercent,
  formatSamplerClipSeconds,
  formatSamplerItemMeta,
  formatSamplerTransferBytes,
  formatSamplerTransferRate,
  formatSamplerVideoQuality,
  formatUptime,
  getAudioMimeType,
  getControlPromptPresets,
  getFileBaseName,
  getGenerationProgress,
  getSamplerDefaultName,
  getSpeechJobProgress,
  getSupportedCloneModes,
  getWorkerStatusForModel,
  hasFeature,
  isBackendConnectionError,
  isLocalApiModel,
  isLocalSynthesisModel,
  isModelInstanceUsable,
  isRealtimeExclusiveTtsModel,
  isRuntimeControllable,
  isTerminalTaskStatus,
  localDefaultModelId,
  modelBadge,
  modelIdentifierLabel,
  modelInstanceStatusLabel,
  modelPackageAdapterLabel,
  modelPackageSourceLabel,
  modelPackageStateLabel,
  modelProfileDraftChanged,
  parseBatchSegments,
  parseOptionalSeconds,
  qwenRuntimeLabel,
  referenceAudioRecommendation,
  resolveTaskResultUrl,
  resultDateGroup,
  runtimeTypeLabel,
  samplerKindLabel,
  samplerPollStatusLabel,
  samplerStageLabel,
  samplerTaskProgress,
  settingsDraftHasChanges,
  supportsControlPrompt,
  supportsRequestCapability,
  supportsVocalEventTags,
  taskEventStageLabel,
  taskHasMissingResult,
  taskResultContextLabel,
  taskResultIcon,
  taskResultKindLabel,
  taskResultRelationLabel,
  taskSourceLabel,
  taskStatusLabel,
  voiceAuthorizationLabel,
  voiceColorFromId,
  voiceQualityLabel,
  voiceSourceLabel,
  workerBadgeText,
  workerDetailText,
  workerReleaseText
} from "./utils/app-helpers";

function formatReadableReferenceFileName(path?: string | null): string | null {
  if (!path) return null;
  const base = getFileBaseName(path).trim();
  if (!base) return null;
  const stem = base.replace(/\.[^.]+$/, "");
  if (/^[0-9a-f]{20,}$/i.test(stem) || /^[0-9a-f-]{32,}$/i.test(stem)) {
    return null;
  }
  return base;
}

export function App() {
  const [theme, setTheme] = useState<AppTheme>(readAppTheme);
  const [accentTheme, setAccentTheme] = useState<AccentTheme>(readAccentTheme);
  const [themeTransitioning, setThemeTransitioning] = useState(false);
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState("indextts2");
  const [pendingModelSwitch, setPendingModelSwitch] = useState<PendingModelSwitch | null>(null);
  const [selectedVoice, setSelectedVoice] = useState("custom");
  const [customVoices, setCustomVoices] = useState<VoicePreset[]>([]);
  const [voiceAvatars, setVoiceAvatars] = useState<Record<string, VoiceAvatar>>(readVoiceAvatars);
  const [voiceFavoriteIds, setVoiceFavoriteIds] = useState<string[]>(readVoiceFavorites);
  const [voiceManagerOpen, setVoiceManagerOpen] = useState(false);
  const [managedVoiceId, setManagedVoiceId] = useState<string | null>(null);
  const [managedReferenceId, setManagedReferenceId] = useState<string | null>(null);
  const [voiceManagerDraft, setVoiceManagerDraft] = useState<VoiceManagerDraft>(() => createVoiceManagerDraft(null));
  const [voiceManagerAction, setVoiceManagerAction] = useState<string | null>(null);
  const [voiceManagerMessage, setVoiceManagerMessage] = useState<string | null>(null);
  const [voiceManagerError, setVoiceManagerError] = useState<string | null>(null);
  const [voiceManagerQuery, setVoiceManagerQuery] = useState("");
  const [voiceManagerFilter, setVoiceManagerFilter] = useState<"all" | "favorites">("all");
  const [voiceManagerPreviewId, setVoiceManagerPreviewId] = useState<string | null>(null);
  const [voiceManagerPreviewPlaying, setVoiceManagerPreviewPlaying] = useState(false);
  const [voiceManagerPreviewLoading, setVoiceManagerPreviewLoading] = useState(false);
  const [voiceManagerPreviewTime, setVoiceManagerPreviewTime] = useState(0);
  const [voiceManagerPreviewDuration, setVoiceManagerPreviewDuration] = useState(0);
  const [voiceManagerPreviewPeaks, setVoiceManagerPreviewPeaks] = useState<number[]>([]);
  const [voiceManagerPreviewWaveformStatus, setVoiceManagerPreviewWaveformStatus] = useState<WaveformStatus>("idle");
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [avatarPickerPackId, setAvatarPickerPackId] = useState<VoiceAvatarPackId>("studio");
  const [managedReferenceQuality, setManagedReferenceQuality] = useState<VoiceQualityReport | null>(null);
  const [managedReferenceQualityLoading, setManagedReferenceQualityLoading] = useState(false);
  const [voiceCleanCapabilities, setVoiceCleanCapabilities] = useState<VocalCleanCapabilities | null>(null);
  const [voiceCleanPanelOpen, setVoiceCleanPanelOpen] = useState(false);
  const [voiceCleanMode, setVoiceCleanMode] = useState<VocalCleanMode>("separate_and_denoise");
  const [voiceCleanApplyMode, setVoiceCleanApplyMode] = useState<"append" | "replace">("append");
  const [voiceCleanTrimSilence, setVoiceCleanTrimSilence] = useState(false);
  const [voiceManagerAudioVersion, setVoiceManagerAudioVersion] = useState(0);
  const [cloneMode, setCloneMode] = useState<CloneMode>("可控克隆");
  const [input, setInput] = useState("你好，这是 IndexTTS2 的本地桌面软件测试。");
  const [controlPromptDrafts, setControlPromptDrafts] = useState<Record<string, string>>({});
  const [referenceText, setReferenceText] = useState("");
  const [cfg, setCfg] = useState(2);
  const [breezeCfg, setBreezeCfg] = useState(4);
  const [steps, setSteps] = useState(10);
  const [indexTemperature, setIndexTemperature] = useState(0.8);
  const [indexTopP, setIndexTopP] = useState(0.8);
  const [indexTopK, setIndexTopK] = useState(30);
  const [indexNumBeams, setIndexNumBeams] = useState(3);
  const [indexRepetitionPenalty, setIndexRepetitionPenalty] = useState(10);
  const [indexMaxMelTokens, setIndexMaxMelTokens] = useState(1500);
  const [speed, setSpeed] = useState(1);
  const [normalizeText, setNormalizeText] = useState(true);
  const [denoise, setDenoise] = useState(false);
  const [result, setResult] = useState<SpeechResult | null>(null);
  const [resultReferenceText, setResultReferenceText] = useState("");
  const [resultModelName, setResultModelName] = useState("");
  const [resultVoiceName, setResultVoiceName] = useState("");
  const [savedVoicePath, setSavedVoicePath] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [generationStartedAt, setGenerationStartedAt] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [activeSpeechJob, setActiveSpeechJob] = useState<SpeechJob | null>(null);
  const [activeSpeechContext, setActiveSpeechContext] = useState<{ modelName: string; voiceName: string } | null>(null);
  const [drawMenuOpen, setDrawMenuOpen] = useState(false);
  const [editorExpanded, setEditorExpanded] = useState(false);
  const [vocalMenuOpen, setVocalMenuOpen] = useState(false);
  const [stageSamplePlaying, setStageSamplePlaying] = useState(false);
  const [stageSampleLoading, setStageSampleLoading] = useState(false);
  const [stageSampleError, setStageSampleError] = useState<string | null>(null);
  const [drawSession, setDrawSession] = useState<DrawSession | null>(null);
  const [drawCandidates, setDrawCandidates] = useState<DrawCandidate[]>([]);
  const [selectedDrawCandidateId, setSelectedDrawCandidateId] = useState<string | null>(null);
  const [taskCenterOpen, setTaskCenterOpen] = useState(false);
  const [taskCenterSearch, setTaskCenterSearch] = useState("");
  const [taskCenterTaskSearch, setTaskCenterTaskSearch] = useState("");
  const [taskCenterStatusFilter, setTaskCenterStatusFilter] = useState("all");
  const [taskCenterTaskSourceFilter, setTaskCenterTaskSourceFilter] = useState("all");
  const [taskCenterResultFilter, setTaskCenterResultFilter] = useState("all");
  const [taskCenterSourceFilter, setTaskCenterSourceFilter] = useState("all");
  const [assetFiltersOpen, setAssetFiltersOpen] = useState(false);
  const [selectedTaskResultIds, setSelectedTaskResultIds] = useState<string[]>([]);
  const [selectedTaskResultId, setSelectedTaskResultId] = useState<string | null>(null);
  const [collapsedResultDateGroups, setCollapsedResultDateGroups] = useState<Set<string>>(new Set());
  const seenResultDateGroupsRef = useRef<Set<string>>(new Set());
  const assetListPanelRef = useRef<HTMLElement | null>(null);
  const assetInspectorRef = useRef<HTMLElement | null>(null);
  const assetCenterAudioRef = useRef<HTMLAudioElement | null>(null);
  const assetAutoPlayIdRef = useRef<string | null>(null);
  const [assetCenterPlayingId, setAssetCenterPlayingId] = useState<string | null>(null);
  const [assetCenterAudioError, setAssetCenterAudioError] = useState<string | null>(null);
  const ebookInspectorSegmentsRef = useRef<HTMLDivElement | null>(null);
  const [bilibiliHistoryItems, setBilibiliHistoryItems] = useState<BilibiliMediaHistoryItem[]>([]);
  const [remoteTasks, setRemoteTasks] = useState<TaskSummary[]>([]);
  const [ebookPrefetchTasks, setEbookPrefetchTasks] = useState<DoubaoPrefetchTask[]>([]);
  const [taskCenterAction, setTaskCenterAction] = useState<string | null>(null);
  const [taskCenterRefreshing, setTaskCenterRefreshing] = useState(false);
  const [taskSummariesLoading, setTaskSummariesLoading] = useState(false);
  const [taskCenterError, setTaskCenterError] = useState<string | null>(null);
  const [taskCenterMessage, setTaskCenterMessage] = useState<string | null>(null);
  const [ebookInspectorSummary, setEbookInspectorSummary] = useState<DoubaoPrefetchTaskSummary | null>(null);
  const [ebookInspectorLoading, setEbookInspectorLoading] = useState(false);
  const [ebookInspectorError, setEbookInspectorError] = useState<string | null>(null);
  const [ebookInspectorChapterId, setEbookInspectorChapterId] = useState<string | null>(null);
  const [taskHistoryClearConfirmOpen, setTaskHistoryClearConfirmOpen] = useState(false);
  const [taskHistoryClearTargetIds, setTaskHistoryClearTargetIds] = useState<string[]>([]);
  const [taskHistoryClearTargetLabel, setTaskHistoryClearTargetLabel] = useState("全部已结束");
  const [audioLibraryOpen, setAudioLibraryOpen] = useState(false);
  const [monitorPanelOpen, setMonitorPanelOpen] = useState(false);
  const [audioAssets, setAudioAssets] = useState<AudioAsset[]>([]);
  const [selectedAudioAssetPath, setSelectedAudioAssetPath] = useState<string | null>(null);
  const [audioLibrarySearch, setAudioLibrarySearch] = useState("");
  const [audioLibrarySource, setAudioLibrarySource] = useState("all");
  const [audioLibraryLoading, setAudioLibraryLoading] = useState(false);
  const [audioLibraryAction, setAudioLibraryAction] = useState<string | null>(null);
  const [audioLibraryError, setAudioLibraryError] = useState<string | null>(null);
  const [audioLibraryMessage, setAudioLibraryMessage] = useState<string | null>(null);
  const [audioAssetPlaying, setAudioAssetPlaying] = useState(false);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [appSettingsLoading, setAppSettingsLoading] = useState(false);
  const [globalLlmSettings, setGlobalLlmSettings] = useState<GlobalLlmSettings>(defaultGlobalLlmSettings);
  const [savedGlobalLlmSettings, setSavedGlobalLlmSettings] = useState<GlobalLlmSettings>(defaultGlobalLlmSettings);
  const [globalLlmLoading, setGlobalLlmLoading] = useState(false);
  const [globalLlmSaving, setGlobalLlmSaving] = useState(false);
  const [globalLlmTesting, setGlobalLlmTesting] = useState(false);
  const [globalLlmMessage, setGlobalLlmMessage] = useState<string | null>(null);
  const [globalLlmError, setGlobalLlmError] = useState<string | null>(null);
  const [promptPolishBusy, setPromptPolishBusy] = useState(false);
  const [promptPolishResult, setPromptPolishResult] = useState<LlmPolishResult | null>(null);
  const [promptPolishError, setPromptPolishError] = useState<string | null>(null);
  const [scriptRewriteBusy, setScriptRewriteBusy] = useState(false);
  const [scriptRewriteResult, setScriptRewriteResult] = useState<LlmTextTransformResult | null>(null);
  const [scriptRewriteError, setScriptRewriteError] = useState<string | null>(null);
  const [modelInstances, setModelInstances] = useState<ModelInstanceProfile[]>([]);
  const [storageInfo, setStorageInfo] = useState<DesktopStorageInfo | null>(null);
  const [storageActionPending, setStorageActionPending] = useState(false);
  const [storageMessage, setStorageMessage] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<SettingsDraft>(() => createSettingsDraft(null));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("common");
  const settingsBodyRef = useRef<HTMLDivElement | null>(null);
  const settingsNavigationTargetRef = useRef<string | null>(null);
  const [settingsNavigationRequest, setSettingsNavigationRequest] = useState(0);
  const modalRestoreFocusRef = useRef<HTMLElement | null>(null);
  const previousModalKeyRef = useRef<string | null>(null);
  const [appConfirmation, setAppConfirmation] = useState<ConfirmationRequest | null>(null);
  const appConfirmationResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsMigrationAction, setSettingsMigrationAction] = useState<"export" | "import" | null>(null);
  const [globalRefreshing, setGlobalRefreshing] = useState(false);
  const [globalRefreshMessage, setGlobalRefreshMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateState | null>(null);
  const defaultModelAppliedRef = useRef(false);
  const startupPrewarmAttemptedRef = useRef(false);
  const startupModelHealthCheckedRef = useRef(false);
  const systemStatusRequestRef = useRef(false);
  const taskSummariesRequestRef = useRef<Promise<void> | null>(null);
  const batchProjectsRequestRef = useRef<Promise<void> | null>(null);
  const backendRecoveryRequestRef = useRef(false);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [checkingModelId, setCheckingModelId] = useState<string | null>(null);
  const [runtimeActionModelId, setRuntimeActionModelId] = useState<string | null>(null);
  const [modelWarmupState, setModelWarmupState] = useState<ModelWarmupState | null>(null);
  const [modelHealthResults, setModelHealthResults] = useState<Record<string, ModelHealthResult>>({});
  const [voiceImporting, setVoiceImporting] = useState(false);
  const [voiceImportMenuOpen, setVoiceImportMenuOpen] = useState(false);
  const [referenceAudioEditor, setReferenceAudioEditor] = useState<ReferenceAudioEditorState | null>(null);
  const [referenceAudioEditorSaving, setReferenceAudioEditorSaving] = useState(false);
  const [referenceAudioEditorError, setReferenceAudioEditorError] = useState<string | null>(null);
  const [referenceAudioPreviewTime, setReferenceAudioPreviewTime] = useState(0);
  const [referenceAudioPreviewPlaying, setReferenceAudioPreviewPlaying] = useState(false);
  const [referenceAudioWaveformPeaks, setReferenceAudioWaveformPeaks] = useState<number[]>([]);
  const [referenceAudioWaveformStatus, setReferenceAudioWaveformStatus] = useState<WaveformStatus>("idle");
  const [recognizingVoiceIds, setRecognizingVoiceIds] = useState<string[]>([]);
  const [voiceSaving, setVoiceSaving] = useState(false);
  const [resultVoiceSaveOpen, setResultVoiceSaveOpen] = useState(false);
  const [voiceLibrarySaveSource, setVoiceLibrarySaveSource] = useState<VoiceLibrarySaveSource | null>(null);
  const [resultVoiceSaveMode, setResultVoiceSaveMode] = useState<ResultVoiceSaveMode>("create");
  const [resultVoiceSaveTargetId, setResultVoiceSaveTargetId] = useState("");
  const [resultVoiceSaveName, setResultVoiceSaveName] = useState("");
  const [resultVoiceSaveError, setResultVoiceSaveError] = useState<string | null>(null);
  const [voiceMessage, setVoiceMessage] = useState<string | null>(null);
  const [voiceQuality, setVoiceQuality] = useState<VoiceQualityReport | null>(null);
  const [voiceQualityById, setVoiceQualityById] = useState<Record<string, VoiceQualityReport>>({});
  const [voiceQualityLoading, setVoiceQualityLoading] = useState(false);
  const [samplerOpen, setSamplerOpen] = useState(false);
  const [samplerState, setSamplerState] = useState<BilibiliSamplerState>(() => createDefaultBilibiliSamplerState());
  const [samplerMediaOptions, setSamplerMediaOptions] = useState<BilibiliAudioOptionsResult | null>(null);
  const [samplerVideoPreview, setSamplerVideoPreview] = useState<BilibiliDownloadVideoResult | null>(null);
  const [samplerVideoPreviewError, setSamplerVideoPreviewError] = useState<string | null>(null);
  const [samplerVideoDuration, setSamplerVideoDuration] = useState(0);
  const [samplerVideoCurrentTime, setSamplerVideoCurrentTime] = useState(0);
  const [samplerVideoWaveformPeaks, setSamplerVideoWaveformPeaks] = useState<number[]>([]);
  const [samplerVideoWaveformStatus, setSamplerVideoWaveformStatus] = useState<WaveformStatus>("idle");
  const [samplerLink, setSamplerLink] = useState("");
  const [samplerQrPayload, setSamplerQrPayload] = useState<BilibiliLoginQrPayload | null>(null);
  const [samplerQrCodeUrl, setSamplerQrCodeUrl] = useState<string | null>(null);
  const [samplerPendingAction, setSamplerPendingAction] = useState<string | null>(null);
  const [samplerStartSeconds, setSamplerStartSeconds] = useState("");
  const [samplerEndSeconds, setSamplerEndSeconds] = useState("");
  const [samplerName, setSamplerName] = useState("");
  const [samplerReferenceText, setSamplerReferenceText] = useState("");
  const [samplerMessage, setSamplerMessage] = useState<string | null>(null);
  const [realtimeProviderTab, setRealtimeProviderTab] = useState<"local" | "cloud">("local");
  const [realtimeEntryConfirmOpen, setRealtimeEntryConfirmOpen] = useState(false);
  const [realtimeRuntimeState, setRealtimeRuntimeState] = useState<"idle" | "reserving" | "ready" | "error">("idle");
  const [realtimeRuntimeMessage, setRealtimeRuntimeMessage] = useState("");
  const [realtimePrewarmStatus, setRealtimePrewarmStatus] = useState<RealtimePrewarmStatus | null>(null);
  const [realtimeEngine, setRealtimeEngine] = useState<RealtimeEngineId>(() => {
    const saved = window.localStorage.getItem("opentts-realtime-engine");
    return saved === "breeze_tts2" || saved === "voxcpm2" || saved === "auto" ? saved : "auto";
  });
  const [realtimeResolvedEngine, setRealtimeResolvedEngine] = useState<"breeze_tts2" | "voxcpm2">(() => (
    window.localStorage.getItem("opentts-realtime-engine") === "voxcpm2" ? "voxcpm2" : "breeze_tts2"
  ));
  const realtimeReservedRef = useRef(false);
  const workbenchNavRef = useRef<HTMLDivElement>(null);
  const workspaceFocusTargetRef = useRef<PrimaryWorkspace | null>(null);
  const [activeWorkspace, setActiveWorkspace] = useState<PrimaryWorkspace>("creation");
  const [workspaceTransition, setWorkspaceTransition] = useState<"idle" | "entering">("idle");
  const workspaceTransitionTimersRef = useRef<number[]>([]);
  const [workbenchIndicator, setWorkbenchIndicator] = useState({ left: 4, width: 0, ready: false });
  const [workbenchNavScrollState, setWorkbenchNavScrollState] = useState({ canScrollBackward: false, canScrollForward: false });
  const [doubaoStatus, setDoubaoStatus] = useState<DoubaoStatus | null>(null);
  const [doubaoVoices, setDoubaoVoices] = useState<DoubaoVoice[]>([]);
  const [doubaoStateError, setDoubaoStateError] = useState<string | null>(null);
  const [doubaoVoiceSearch, setDoubaoVoiceSearch] = useState("");
  const [selectedDoubaoVoiceId, setSelectedDoubaoVoiceId] = useState("");
  const [doubaoPitch, setDoubaoPitch] = useState(0);
  const [doubaoFormat, setDoubaoFormat] = useState<"wav" | "mp3">("mp3");
  const [batchProjects, setBatchProjects] = useState<BatchProject[]>([]);
  const [doubaoInitialTab, setDoubaoInitialTab] = useState<"synthesis" | "accounts">("synthesis");
  const [batchLaunchState, setBatchLaunchState] = useState<{
    modelId?: string;
    voiceId?: string;
    pasteText?: string;
    nonce: number;
  }>({ nonce: 0 });
  const [editingBatchProjectId, setEditingBatchProjectId] = useState<string | null>(null);
  const [batchProjectTitle, setBatchProjectTitle] = useState("未命名配音项目");
  const [batchProjectModel, setBatchProjectModel] = useState(selectedModel);
  const [batchProjectVoiceId, setBatchProjectVoiceId] = useState(selectedVoice);
  const [batchProjectDoubaoVoiceId, setBatchProjectDoubaoVoiceId] = useState("");
  const [batchProjectDoubaoPitch, setBatchProjectDoubaoPitch] = useState(0);
  const [batchProjectDoubaoFormat, setBatchProjectDoubaoFormat] = useState<"wav" | "mp3">("mp3");
  const [batchProjectSegments, setBatchProjectSegments] = useState<string[]>([]);
  const [batchProjectMessage, setBatchProjectMessage] = useState<string | null>(null);
  const [batchProjectError, setBatchProjectError] = useState<string | null>(null);
  const [batchProjectAction, setBatchProjectAction] = useState<"save" | "run" | "retry" | "cancel" | "resume" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackTime, setPlaybackTime] = useState(0);
  const [playbackDuration, setPlaybackDuration] = useState(0);
  const [resultWaveformPeaks, setResultWaveformPeaks] = useState<number[]>([]);
  const [resultWaveformStatus, setResultWaveformStatus] = useState<WaveformStatus>("idle");
  const [bgmModalOpen, setBgmModalOpen] = useState(false);
  const [bgmTracks, setBgmTracks] = useState<BgmTrack[]>([]);
  const [activeBgmTrackId, setActiveBgmTrackId] = useState<string | null>(null);
  const [savedBgmClips, setSavedBgmClips] = useState<SavedBgmClip[]>([]);
  const [loadingSavedBgmClipId, setLoadingSavedBgmClipId] = useState<string | null>(null);
  const [bgmMixSettings, setBgmMixSettings] = useState<BgmMixSettings>(DEFAULT_BGM_MIX_SETTINGS);
  const bgmBedRef = useRef<BgmBedController | null>(null);
  const activeBgmTrack = useMemo(
    () => bgmTracks.find((track) => track.id === activeBgmTrackId) ?? bgmTracks[0] ?? null,
    [activeBgmTrackId, bgmTracks]
  );
  const activeBgmTrackRef = useRef<BgmTrack | null>(activeBgmTrack);
  activeBgmTrackRef.current = activeBgmTrack;
  const bgmMixSettingsRef = useRef<BgmMixSettings>(bgmMixSettings);
  bgmMixSettingsRef.current = bgmMixSettings;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const drawMenuRef = useRef<HTMLDivElement | null>(null);
  const vocalMenuRef = useRef<HTMLDivElement | null>(null);
  const targetTextRef = useRef<HTMLTextAreaElement | null>(null);
  const stageSampleAudioRef = useRef<HTMLAudioElement | null>(null);
  const stageSampleObjectUrlRef = useRef<string | null>(null);
  const themeTransitionTimerRef = useRef<number | null>(null);
  const audioAssetRef = useRef<HTMLAudioElement | null>(null);
  const samplerVideoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const samplerVideoPreviewPanelRef = useRef<HTMLElement | null>(null);
  const samplerVideoWaveformRequestRef = useRef(0);
  const referenceAudioPreviewRef = useRef<HTMLAudioElement | null>(null);
  const referenceAudioPreviewUrlRef = useRef<string | null>(null);
  const referenceAudioWaveformRequestRef = useRef(0);
  const voiceManagerPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceManagerPreviewUrlRef = useRef<string | null>(null);
  const voiceManagerPreviewWaveformRequestRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
  const batchFileInputRef = useRef<HTMLInputElement | null>(null);
  const lastSamplerDefaultNameRef = useRef("");
  const selectedModelRef = useRef(selectedModel);
  const realtimeRuntimeSyncRef = useRef<Promise<void>>(Promise.resolve());
  const selectedVoiceRef = useRef(selectedVoice);
  const managedVoiceIdRef = useRef(managedVoiceId);
  const voiceRecognitionRequestsRef = useRef(new Map<string, Promise<void>>());
  const pendingModelWarmupRef = useRef<string | null>(null);
  const modelWarmupEpochRef = useRef(0);
  const drawSessionRef = useRef<DrawSession | null>(null);

  const requestConfirmation = useCallback((request: ConfirmationRequest) => new Promise<boolean>((resolve) => {
    appConfirmationResolverRef.current?.(false);
    appConfirmationResolverRef.current = resolve;
    setAppConfirmation(request);
  }), []);

  const stopCompanionBgm = useCallback((fadeOutSeconds = 0.12) => {
    bgmBedRef.current?.stop(fadeOutSeconds);
  }, []);

  const startCompanionBgm = useCallback((elapsedSeconds = 0) => {
    const track = activeBgmTrackRef.current;
    const settings = bgmMixSettingsRef.current;
    if (!track || !settings.enabled) {
      bgmBedRef.current?.stop(0);
      return;
    }
    if (!bgmBedRef.current) {
      bgmBedRef.current = new BgmBedController();
    }
    bgmBedRef.current.startCompanion(track, settings, elapsedSeconds);
  }, []);

  useEffect(() => {
    if (!activeBgmTrack || !bgmMixSettings.enabled) {
      bgmBedRef.current?.stop(0.1);
    } else if (bgmBedRef.current?.isPlaying()) {
      bgmBedRef.current.setVolume(bgmMixSettings.bgmVolume);
    }
    if (audioRef.current) {
      audioRef.current.volume = Math.max(0, Math.min(1, bgmMixSettings.voiceVolume));
    }
  }, [activeBgmTrack, bgmMixSettings.bgmVolume, bgmMixSettings.enabled, bgmMixSettings.voiceVolume]);

  useEffect(() => {
    const bridge = window.desktopDouyinBgm;
    if (!bridge?.onStateChanged) return;
    return bridge.onStateChanged(({ addedClips }) => {
      if (Array.isArray(addedClips) && addedClips.length > 0) {
        setSavedBgmClips((prev) => {
          const addedIds = new Set(addedClips.map((item) => item.id));
          return [...addedClips, ...prev.filter((item) => !addedIds.has(item.id))];
        });
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      bgmBedRef.current?.dispose();
    };
  }, []);

  const settleConfirmation = useCallback((confirmed: boolean) => {
    const resolver = appConfirmationResolverRef.current;
    appConfirmationResolverRef.current = null;
    setAppConfirmation(null);
    resolver?.(confirmed);
  }, []);

  useEffect(() => () => {
    appConfirmationResolverRef.current?.(false);
    appConfirmationResolverRef.current = null;
  }, []);

  // Dialogs render in a single document so keyboard dismissal and focus
  // restoration need one shared topmost-layer rule. Keep this order aligned
  // with the overlay order at the bottom of the component.
  const topmostModalKey = appConfirmation
    ? "app-confirmation"
    : settingsOpen
    ? "settings"
    : bgmModalOpen
      ? "bgm-audition"
      : samplerOpen
      ? "sampler"
      : pendingModelSwitch
        ? "model-switch"
        : realtimeEntryConfirmOpen
          ? "realtime-entry"
          : taskCenterOpen
            ? (taskHistoryClearConfirmOpen ? "task-history-confirm" : "task-center")
            : audioLibraryOpen
              ? "audio-library"
              : referenceAudioEditor
                ? "reference-editor"
                : voiceManagerOpen
                  ? "voice-manager"
                  : resultVoiceSaveOpen
                    ? "voice-save"
                    : monitorPanelOpen
                      ? "monitor"
                      : null;

  const localModels = useMemo(
    () => models.filter(isLocalSynthesisModel),
    [models]
  );
  const selectedModelInfo = useMemo(
    () => localModels.find((model) => model.id === selectedModel),
    [localModels, selectedModel]
  );
  const selectedModelInstance = useMemo(
    () => modelInstances.find((instance) => instance.model_id === selectedModel),
    [modelInstances, selectedModel]
  );
  const isDoubao = selectedModel === "doubao-web";
  const selectedDoubaoVoice = useMemo(
    () => doubaoVoices.find((voice) => voice.style_id === selectedDoubaoVoiceId) ?? doubaoVoices[0] ?? null,
    [doubaoVoices, selectedDoubaoVoiceId]
  );
  const visibleDoubaoVoices = useMemo(() => {
    const query = doubaoVoiceSearch.trim().toLocaleLowerCase();
    if (!query) {
      return doubaoVoices;
    }
    return doubaoVoices.filter((voice) =>
      [voice.name, voice.gender, voice.age, voice.language, ...voice.tags]
        .filter(Boolean)
        .some((value) => value.toLocaleLowerCase().includes(query))
    );
  }, [doubaoVoiceSearch, doubaoVoices]);
  const batchProjectDoubaoVoice = useMemo(
    () => doubaoVoices.find((voice) => voice.style_id === batchProjectDoubaoVoiceId) ?? doubaoVoices[0] ?? null,
    [batchProjectDoubaoVoiceId, doubaoVoices]
  );
  const batchProjectModelInfo = useMemo(
    () => localModels.find((model) => model.id === batchProjectModel),
    [localModels, batchProjectModel]
  );
  const batchProjectVoices = useMemo(
    () => customVoices.filter((voice) => !voice.modelBinding || voice.modelBinding.modelId === batchProjectModel),
    [customVoices, batchProjectModel]
  );
  const batchProjectVoiceInfo = useMemo(
    () => batchProjectVoices.find((voice) => voice.id === batchProjectVoiceId) ?? batchProjectVoices[0] ?? null,
    [batchProjectVoices, batchProjectVoiceId]
  );

  const visibleManagedVoices = useMemo(
    () => customVoices.filter((voice) => !voice.modelBinding || voice.modelBinding.modelId === selectedModel),
    [customVoices, selectedModel]
  );
  const appendableVoiceRoles = useMemo(
    () => customVoices.filter((voice) => !voice.modelBinding),
    [customVoices]
  );
  const availableVoices = visibleManagedVoices;

  const selectedVoiceInfo = useMemo(
    () => availableVoices.find((voice) => voice.id === selectedVoice) ?? availableVoices[0] ?? voicePresets[0],
    [availableVoices, selectedVoice]
  );
  const hasSelectedVoice = selectedVoice !== "custom" && availableVoices.some((voice) => voice.id === selectedVoice);
  const selectedVoiceReference = hasSelectedVoice
    ? selectedVoiceInfo.references.find((reference) => reference.id === selectedVoiceInfo.activeReferenceId)
      ?? selectedVoiceInfo.references[0]
      ?? null
    : null;
  const selectedVoiceRecognitionKey = selectedVoiceReference ? `${selectedVoiceInfo.id}:${selectedVoiceReference.id}` : "";
  const managedVoice = useMemo(
    () => visibleManagedVoices.find((voice) => voice.id === managedVoiceId) ?? visibleManagedVoices[0] ?? null,
    [visibleManagedVoices, managedVoiceId]
  );
  const managedReference = useMemo(
    () => managedVoice?.references.find((reference) => reference.id === managedReferenceId)
      ?? managedVoice?.references.find((reference) => reference.id === managedVoice.activeReferenceId)
      ?? managedVoice?.references[0]
      ?? null,
    [managedReferenceId, managedVoice]
  );
  const filteredManagedVoices = useMemo(() => {
    const query = voiceManagerQuery.trim().toLocaleLowerCase();
    return visibleManagedVoices.filter((voice) =>
      (voiceManagerFilter !== "favorites" || voiceFavoriteIds.includes(voice.id))
      && (!query || [voice.name, voice.subtitle, ...voice.references.map((reference) => reference.name)]
        .some((value) => value.toLocaleLowerCase().includes(query)))
    );
  }, [voiceFavoriteIds, voiceManagerFilter, visibleManagedVoices, voiceManagerQuery]);
  const visibleFavoriteVoiceCount = useMemo(
    () => visibleManagedVoices.filter((voice) => voiceFavoriteIds.includes(voice.id)).length,
    [voiceFavoriteIds, visibleManagedVoices]
  );
  const settingsDirty = useMemo(
    () => settingsDraftHasChanges(settingsDraft, appSettings),
    [appSettings, settingsDraft]
  );
  const globalLlmDirty = useMemo(
    () => globalLlmSettings.baseUrl !== savedGlobalLlmSettings.baseUrl
      || globalLlmSettings.model !== savedGlobalLlmSettings.model
      || globalLlmSettings.apiKey !== savedGlobalLlmSettings.apiKey,
    [globalLlmSettings, savedGlobalLlmSettings]
  );
  const voiceManagerDirty = useMemo(() => {
    if (!managedVoice) {
      return false;
    }
    if (voiceManagerDraft.name.trim() !== managedVoice.name) {
      return true;
    }
    if (!managedReference) {
      return false;
    }
    return voiceManagerDraft.referenceName.trim() !== managedReference.name
      || (voiceManagerDraft.referenceText.trim() || "") !== (managedReference.referenceText?.trim() || "");
  }, [managedReference, managedVoice, voiceManagerDraft]);
  const managedReferenceRecognitionKey = managedVoice && managedReference ? `${managedVoice.id}:${managedReference.id}` : "";
  const editingBatchProject = useMemo(
    () => batchProjects.find((project) => project.id === editingBatchProjectId) ?? null,
    [batchProjects, editingBatchProjectId]
  );
  const batchProjectLocked =
    editingBatchProject?.status === "queued" ||
    editingBatchProject?.status === "running" ||
    editingBatchProject?.status === "cancelling";
  const batchProjectCanStop = editingBatchProject?.status === "queued" || editingBatchProject?.status === "running";
  const batchProjectCanResume = editingBatchProject?.status === "cancelled";
  const batchProjectSegmentCount = batchProjectSegments.filter((segment) => segment.trim()).length;
  const batchProjectReferenceText = batchProjectVoiceInfo?.referenceText?.trim() ?? "";
  const batchProjectHasReference = Boolean(batchProjectVoiceInfo?.referenceAudio);
  const batchProjectShowsControlPrompt = supportsControlPrompt(batchProjectModelInfo, cloneMode);
  const batchProjectShowsSpeedControl = hasFeature(batchProjectModelInfo, "duration_control");

  const supportedCloneModes = useMemo(() => getSupportedCloneModes(selectedModelInfo), [selectedModelInfo]);
  const startupModelOptions = useMemo(() => {
    const enabledModelIds = new Set(modelInstances.filter((instance) => instance.enabled).map((instance) => instance.model_id));
    const enabledModels = localModels.filter((model) => enabledModelIds.has(model.id));
    return enabledModels.length > 0 ? enabledModels : localModels;
  }, [localModels, modelInstances]);
  const supportedCloneModeKey = supportedCloneModes.join("|");
  const needsReferenceAudio = cloneModeNeedsVoice(cloneMode);
  const effectiveReferenceText = referenceText.trim();
  const needsExtremeReferenceText = cloneModeNeedsReferenceText(cloneMode, selectedModelInfo);
  const showControlPrompt = supportsControlPrompt(selectedModelInfo, cloneMode);
  const showVocalEventTags = supportsVocalEventTags(selectedModelInfo, cloneMode);
  const isEditorExpanded = editorExpanded && !loading && drawCandidates.length === 0;
  const canPlayStageVoiceSample = Boolean(!isDoubao && needsReferenceAudio && hasSelectedVoice && selectedVoiceReference?.referenceAudio);
  const controlPromptContextKey = `${selectedModel}:${cloneMode}`;
  const controlPrompt = controlPromptDrafts[controlPromptContextKey] ?? "";
  const controlPromptPresets = getControlPromptPresets(selectedModelInfo, cloneMode);
  const setControlPrompt = (value: string) => {
    setControlPromptDrafts((drafts) => ({ ...drafts, [controlPromptContextKey]: value }));
  };
  const selectCloneMode = (mode: CloneMode) => {
    setCloneMode(mode);
    if (mode === "音色设计" || mode === "文本生成") {
      selectedVoiceRef.current = "custom";
      setSelectedVoice("custom");
      setReferenceText("");
    }
  };
  const selectVoiceForClone = (voice: VoicePreset) => {
    selectedVoiceRef.current = voice.id;
    setSelectedVoice(voice.id);
    setReferenceText(voice.referenceText ?? "");
    if (cloneMode === "音色设计" || cloneMode === "文本生成") {
      const nextMode = supportedCloneModes.includes("可控克隆") ? "可控克隆" : supportedCloneModes[0];
      setCloneMode(nextMode);
    }
  };
  // 音色库是角色资产，不是某一种生成模式的临时参数。音色设计模式仍可
  // 查看和管理角色；选择角色时则明确切回克隆模式，避免两种输入来源并存。
  const showVoiceLibrary = true;
  const isBreezeModel = selectedModel === "breeze_tts2";
  const showVoxCpmSteps = selectedModel === "voxcpm2";
  const showBreezeCfg = isBreezeModel && (cloneMode === "音色设计" || cloneMode === "可控克隆");
  const breezeCfgEnabled = showBreezeCfg && controlPrompt.trim().length > 0;
  const showCfgSteps = showVoxCpmSteps;
  const showIndexSampling = selectedModel === "indextts2";
  const showSpeedControl = hasFeature(selectedModelInfo, "duration_control");
  const showNormalizeToggle = selectedModel === "voxcpm2";
  const showDenoiseToggle = selectedModel === "voxcpm2";
  const hasParameterControls = showVoxCpmSteps || showBreezeCfg || showIndexSampling || showSpeedControl || showNormalizeToggle || showDenoiseToggle;
  const hasActiveBatchGeneration = batchProjects.some((project) =>
    project.status === "queued" || project.status === "running" || project.status === "cancelling"
  );
  const modelWarmupBusy = modelWarmupState?.status === "waiting" || modelWarmupState?.status === "warming";
  const isRealtimeWorkspace = activeWorkspace === "realtime" && realtimeProviderTab === "local";
  const modelSwitchLocked = loading || hasActiveBatchGeneration || modelWarmupBusy;
  const modelSwitchLockMessage = loading
    ? "当前语音任务正在生成，模型切换已锁定。任务结束后才能切换。"
    : hasActiveBatchGeneration
      ? "批量语音任务正在执行或排队，模型切换已锁定。任务结束后才能切换。"
      : modelWarmupState?.message ?? "模型正在预热，完成后才能继续切换。";
  const online = models.length > 0 && !backendError;
  const visibleError = error ?? backendError;
  const resultSavedToVoiceLibrary = Boolean(result && savedVoicePath === result.file_path);
  const referenceAudioSelectionDuration = referenceAudioEditor
    ? Math.max(0, referenceAudioEditor.trimEndSeconds - referenceAudioEditor.trimStartSeconds)
    : 0;
  const doubaoUsable = doubaoStatus?.status === "ready" && (doubaoStatus.cookies.valid ?? 0) > 0;
  const currentVoiceName = isDoubao ? selectedDoubaoVoice?.name ?? "未选择音色" : hasSelectedVoice ? selectedVoiceInfo.name : "未选择角色";
  const canGenerate =
    input.trim().length > 0 &&
    !loading &&
    (!modelWarmupBusy || isDoubao) &&
    (isDoubao ? doubaoUsable && Boolean(selectedDoubaoVoice) : isModelInstanceUsable(selectedModelInstance)) &&
    (!needsReferenceAudio || (hasSelectedVoice && Boolean(selectedVoiceInfo.referenceAudio))) &&
    (!needsExtremeReferenceText || effectiveReferenceText.trim().length > 0);
  const audioUrl = result ? toAudioUrl(result.audio_url) : "";
  const progress = playbackDuration > 0 ? Math.min((playbackTime / playbackDuration) * 100, 100) : 0;
  const generationProgress = activeSpeechJob
    ? getSpeechJobProgress(activeSpeechJob, elapsedSeconds)
    : getGenerationProgress(selectedModel, elapsedSeconds);
  const activeGenerationPhases = isDoubao
    ? ["校验账号", "等待队列", "云端合成", "保存音频"]
    : generationPhases;
  const apiBaseLabel = getApiBase().replace(/^https?:\/\//, "");
  const realtimeActiveModelInfo = localModels.find((model) => model.id === realtimeResolvedEngine)
    ?? localModels.find((model) => model.id === "breeze_tts2")
    ?? localModels.find((model) => model.id === "voxcpm2");
  const realtimeActiveModelInstance = modelInstances.find((instance) => instance.model_id === realtimeResolvedEngine)
    ?? modelInstances.find((instance) => instance.model_id === "breeze_tts2")
    ?? modelInstances.find((instance) => instance.model_id === "voxcpm2");
  const inspectorModelInfo = isRealtimeWorkspace ? realtimeActiveModelInfo : selectedModelInfo;
  const inspectorModelInstance = isRealtimeWorkspace ? realtimeActiveModelInstance : selectedModelInstance;
  const realtimeEngineLabel = realtimeResolvedEngine === "breeze_tts2" ? "Breeze TTS 2.0 纯克隆" : "VoxCPM2 6步流式";
  const realtimeEngineStatus = realtimeRuntimeState === "ready"
    ? `${realtimeEngineLabel} + CPU ASR 已就绪`
    : realtimeRuntimeState === "reserving"
      ? "正在预热实时引擎"
      : realtimeRuntimeState === "error"
        ? "预热异常"
        : "等待启动本地引擎";
  const workerStatus =
    isRealtimeWorkspace || isDoubao
      ? undefined
      : selectedModel === "voxcpm2"
        ? systemStatus?.workers.voxcpm2
        : selectedModel === "breeze_tts2"
          ? systemStatus?.workers.breeze_tts2
          : systemStatus?.workers.indextts2;
  const pendingSwitchLoadedModels = (pendingModelSwitch?.loadedModelIds ?? []).map(
    (modelId) => models.find((model) => model.id === modelId)?.display_name ?? modelId
  );
  const pendingSwitchTarget = pendingModelSwitch
    ? models.find((model) => model.id === pendingModelSwitch.targetModelId)
    : null;
  const pendingSwitchTargetInstance = pendingModelSwitch
    ? modelInstances.find((instance) => instance.model_id === pendingModelSwitch.targetModelId)
    : undefined;
  const pendingSwitchIsCloud = pendingModelSwitch?.targetModelId === "doubao-web";
  const pendingSwitchTargetUsable = pendingSwitchIsCloud || isModelInstanceUsable(pendingSwitchTargetInstance);
  const pendingSwitchTargetLoaded = Boolean(
    pendingModelSwitch
      && !pendingSwitchIsCloud
      && systemStatus?.workers?.[pendingModelSwitch.targetModelId as keyof SystemStatus["workers"]]?.loaded
  );
  const samplerBridgeAvailable = typeof window !== "undefined" && Boolean(window.desktopBilibiliSampler);
  const samplerSelectedItem = useMemo(() => {
    const parsedLink = samplerState.parsedLink;
    if (!parsedLink) {
      return null;
    }
    return parsedLink.items.find((item) => item.id === samplerState.selection.itemId) ?? parsedLink.items[0] ?? null;
  }, [samplerState.parsedLink, samplerState.selection.itemId]);
  const samplerDefaultName = useMemo(
    () => getSamplerDefaultName(samplerState.parsedLink, samplerSelectedItem),
    [samplerState.parsedLink, samplerSelectedItem]
  );
  const samplerStartValue = parseOptionalSeconds(samplerStartSeconds);
  const samplerEndValue = parseOptionalSeconds(samplerEndSeconds);
  const samplerSelectionStartSeconds = samplerVideoDuration > 0
    ? Math.max(0, Math.min(samplerVideoDuration, Number.isFinite(samplerStartValue) ? samplerStartValue ?? 0 : 0))
    : 0;
  const samplerSelectionEndSeconds = samplerVideoDuration > 0
    ? Math.max(samplerSelectionStartSeconds, Math.min(samplerVideoDuration, Number.isFinite(samplerEndValue) ? samplerEndValue ?? samplerVideoDuration : samplerVideoDuration))
    : 0;
  const samplerClipError =
    Number.isNaN(samplerStartValue)
      ? "开始时间必须是数字"
      : Number.isNaN(samplerEndValue)
        ? "结束时间必须是数字"
        : samplerStartValue !== null && samplerStartValue < 0
          ? "开始时间不能小于 0"
          : samplerVideoDuration > 0 && samplerStartValue !== null && samplerStartValue > samplerVideoDuration
            ? "开始时间不能超过视频总时长"
            : samplerVideoDuration > 0 && samplerEndValue !== null && samplerEndValue > samplerVideoDuration
              ? "结束时间不能超过视频总时长"
          : samplerEndValue !== null && samplerEndValue <= (samplerStartValue ?? 0)
            ? "结束时间必须大于开始时间"
            : null;
  const samplerExtracting = ["downloading-video", "downloading-audio", "converting", "merging"].includes(samplerState.taskStage);
  const samplerBusy =
    Boolean(samplerPendingAction) ||
    samplerState.taskStage === "parsing" ||
    samplerState.taskStage === "loading-audio-options" ||
    samplerExtracting;
  const samplerCanExtract = Boolean(
    samplerBridgeAvailable &&
      samplerState.parsedLink &&
      samplerSelectedItem &&
      samplerState.audioOptionSummary?.hasAudio &&
      samplerName.trim() &&
      !samplerClipError &&
      !samplerBusy
  );
  const samplerCanDownloadVideo = Boolean(
    samplerBridgeAvailable &&
      samplerState.parsedLink &&
      samplerSelectedItem &&
      samplerState.audioOptionSummary?.hasAudio &&
      samplerState.audioOptionSummary?.hasVideo &&
      !samplerBusy
  );
  const samplerFeedback = samplerState.error ?? samplerClipError ?? samplerMessage;
  const samplerFeedbackIsError = Boolean(samplerState.error || samplerClipError);
  const samplerTask = useMemo<TaskSummary | null>(() => {
    const stage = samplerState.taskStage;
    if (stage === "idle" && !samplerPendingAction) {
      return null;
    }
    const status = stage === "completed"
      ? "completed"
      : stage === "failed"
        ? "failed"
        : stage === "cancelled"
          ? "cancelled"
          : "running";
    const now = new Date().toISOString();
    const message = samplerState.error ?? samplerStageLabel(stage);
    return {
      id: "desktop-bilibili-sampler",
      source: "bilibili",
      title: samplerState.parsedLink?.title ?? "B 站音色取样",
      status,
      stage,
      progress_percent: samplerTaskProgress(stage),
      created_at: now,
      updated_at: now,
      error: samplerState.error,
      retryable: status === "failed" || status === "cancelled",
      cancelable: ["downloading-video", "downloading-audio", "converting", "merging"].includes(stage),
      events: [{ occurred_at: now, stage, message, level: samplerState.error ? "error" : "info" }],
      results: []
    };
  }, [samplerPendingAction, samplerState]);
  const taskCenterTasks = useMemo(() => {
    const ebookTasks = ebookPrefetchTasks.map(asEbookTaskSummary);
    const allTasks = samplerTask
      ? [samplerTask, ...ebookTasks, ...remoteTasks]
      : [...ebookTasks, ...remoteTasks];
    return [...allTasks].sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at));
  }, [ebookPrefetchTasks, remoteTasks, samplerTask]);
  const taskCenterResults = useMemo<TaskCenterResult[]>(() => {
    const results: TaskCenterResult[] = [];
    const representedFilePaths = new Set<string>();
    for (const task of taskCenterTasks) {
      for (const result of task.results ?? []) {
        // 已手动删除的实体文件不再在成果中心留死尸，避免成果库出现灰色空壳。
        if (result.file_path && !result.exists) {
          continue;
        }
        if (result.file_path) {
          representedFilePaths.add(result.file_path);
        }
        results.push({
          ...result,
          task_id: task.id,
          task_title: task.title,
          source: task.source,
          status: task.status,
          created_at: task.completed_at ?? task.updated_at,
          asset: result.file_path ? audioAssets.find((asset) => asset.file_path === result.file_path) ?? null : null,
          relation: "task",
          summary_only: result.kind === "ebook"
        });
      }
    }
    for (const asset of audioAssets) {
      if (representedFilePaths.has(asset.file_path)) {
        continue;
      }
      results.push({
        id: `asset:${asset.asset_id}`,
        kind: "audio",
        label: audioAssetSourceLabel(asset.source),
        file_name: asset.file_name,
        file_path: asset.file_path,
        url: asset.audio_url,
        mime_type: null,
        size_bytes: asset.file_size_bytes,
        duration_seconds: asset.duration_seconds,
        model: asset.model,
        text: asset.text,
        exists: true,
        downloadable: true,
        task_id: asset.task_id ?? `asset:${asset.asset_id}`,
        task_title: asset.project_title ?? asset.file_name,
        source: asset.source,
        status: "completed",
        created_at: asset.modified_at,
        asset,
        relation: "orphan"
      });
    }
    for (const item of bilibiliHistoryItems) {
      if (!item.exists) {
        continue;
      }
      results.push({
        id: `bilibili:${item.id}`,
        kind: "video",
        label: "B 站视频下载",
        file_name: `${item.title ?? item.itemTitle ?? "B站视频"}.mp4`,
        file_path: null,
        url: item.previewUrl,
        mime_type: "video/mp4",
        size_bytes: item.fileSizeBytes,
        duration_seconds: null,
        model: item.videoQuality?.label ?? "B 站下载",
        text: item.itemTitle ?? item.title,
        exists: item.exists,
        downloadable: true,
        task_id: `bilibili:${item.id}`,
        task_title: item.title ?? item.itemTitle ?? "B 站视频",
        source: "bilibili",
        status: "completed",
        created_at: item.downloadedAt,
        asset: null,
        bilibili_history_id: item.id,
        relation: "history"
      });
    }
    return results.sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));
  }, [audioAssets, bilibiliHistoryItems, taskCenterTasks]);
  const visibleTaskCenterResults = useMemo(() => {
    const search = taskCenterSearch.trim().toLocaleLowerCase();
    return taskCenterResults.filter((result) => {
      const matchesKind = taskCenterResultFilter === "all"
        || result.kind === taskCenterResultFilter
        || (taskCenterResultFilter === "orphan" && result.relation === "orphan")
        || (taskCenterResultFilter === "audio_family" && ["audio", "enhancement", "separation"].includes(result.kind))
        || (taskCenterResultFilter === "ebook" && result.kind === "ebook")
        || (taskCenterResultFilter === "documents" && ["transcript", "subtitle", "alignment"].includes(result.kind))
        || (taskCenterResultFilter === "media_ebooks" && ["video", "ebook"].includes(result.kind))
        || (taskCenterResultFilter === "media" && ["audio", "enhancement", "separation", "video"].includes(result.kind));
      if (!matchesKind) {
        return false;
      }
      if (taskCenterSourceFilter !== "all" && result.source !== taskCenterSourceFilter) {
        return false;
      }
      if (!search) {
        return true;
      }
      return [result.file_name, result.label, result.task_title, result.model, result.text, taskSourceLabel(result.source), taskResultRelationLabel(result.relation)]
        .filter((value): value is string => Boolean(value))
        .some((value) => value.toLocaleLowerCase().includes(search));
    });
  }, [taskCenterResultFilter, taskCenterResults, taskCenterSearch, taskCenterSourceFilter]);
  const visibleTaskCenterResultGroups = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; results: TaskCenterResult[] }>();
    for (const result of visibleTaskCenterResults) {
      const dateGroup = resultDateGroup(result.created_at);
      const group = groups.get(dateGroup.key) ?? { ...dateGroup, results: [] };
      group.results.push(result);
      groups.set(dateGroup.key, group);
    }
    return [...groups.values()];
  }, [visibleTaskCenterResults]);
  useEffect(() => {
    setCollapsedResultDateGroups((current) => {
      if (visibleTaskCenterResultGroups.length === 0) return new Set();
      const visibleKeys = new Set(visibleTaskCenterResultGroups.map((group) => group.key));
      const newlyVisibleGroups = visibleTaskCenterResultGroups.filter((group) => !seenResultDateGroupsRef.current.has(group.key));
      const next = new Set([...current].filter((key) => visibleKeys.has(key)));
      for (const group of newlyVisibleGroups) {
        if (group.key !== visibleTaskCenterResultGroups[0].key) next.add(group.key);
      }
      // The first group is the user's current result window.  Keep it open
      // after a filter/search change even if that date group was previously
      // collapsed while browsing another result set.
      next.delete(visibleTaskCenterResultGroups[0].key);
      seenResultDateGroupsRef.current = visibleKeys;
      return next;
    });
  }, [visibleTaskCenterResultGroups]);
  useEffect(() => {
    const visibleIds = new Set(visibleTaskCenterResults.map((result) => result.id));
    setSelectedTaskResultIds((current) => {
      const next = current.filter((id) => visibleIds.has(id));
      return next.length === current.length ? current : next;
    });
    setSelectedTaskResultId((current) => {
      if (!visibleTaskCenterResults.length) {
        return null;
      }
      return current && visibleIds.has(current) ? current : visibleTaskCenterResults[0].id;
    });
  }, [visibleTaskCenterResults]);
  const selectedTaskResults = useMemo(
    () => taskCenterResults.filter((result) => selectedTaskResultIds.includes(result.id)),
    [selectedTaskResultIds, taskCenterResults]
  );
  const selectableVisibleTaskResults = useMemo(
    () => visibleTaskCenterResults.filter((result) => !result.summary_only),
    [visibleTaskCenterResults]
  );
  const allVisibleTaskResultsSelected = selectableVisibleTaskResults.length > 0
    && selectableVisibleTaskResults.every((result) => selectedTaskResultIds.includes(result.id));
  const activeTaskCount = useMemo(
    () => taskCenterTasks.filter((task) => task.status === "queued" || task.status === "running" || task.status === "cancelling").length,
    [taskCenterTasks]
  );
  const retryableTaskCount = useMemo(
    () => taskCenterTasks.filter((task) => task.retryable).length,
    [taskCenterTasks]
  );
  const retryableManageTaskCount = useMemo(
    () => taskCenterTasks.filter((task) => task.retryable && ["speech", "batch_project"].includes(task.source)).length,
    [taskCenterTasks]
  );
  const missingTaskResultCount = useMemo(
    () => taskCenterResults.filter((result) => !result.exists).length,
    [taskCenterResults]
  );
  const orphanTaskResultCount = useMemo(
    () => taskCenterResults.filter((result) => result.relation === "orphan").length,
    [taskCenterResults]
  );
  const selectedTaskResult = useMemo(
    () => visibleTaskCenterResults.find((result) => result.id === selectedTaskResultId) ?? visibleTaskCenterResults[0] ?? null,
    [selectedTaskResultId, visibleTaskCenterResults]
  );
  const selectedEbookTaskId = selectedTaskResult?.summary_only
    ? selectedTaskResult.task_id.replace(/^ebook:/, "")
    : null;
  useEffect(() => {
    let disposed = false;
    if (!selectedEbookTaskId) {
      setEbookInspectorSummary(null);
      setEbookInspectorChapterId(null);
      setEbookInspectorError(null);
      setEbookInspectorLoading(false);
      return undefined;
    }
    setEbookInspectorLoading(true);
    setEbookInspectorError(null);
    void fetchDoubaoPrefetchTaskSummary(selectedEbookTaskId)
      .then((summary) => {
        if (disposed) return;
        setEbookInspectorSummary(summary);
        setEbookInspectorChapterId((current) => current && summary.chapters.some((chapter) => chapter.chapterId === current)
          ? current
          : summary.chapters[0]?.chapterId ?? null);
      })
      .catch((error) => {
        if (disposed) return;
        setEbookInspectorSummary(null);
        setEbookInspectorError(error instanceof Error ? error.message : "无法读取电子书章节成果");
      })
      .finally(() => {
        if (!disposed) setEbookInspectorLoading(false);
      });
    return () => { disposed = true; };
  }, [selectedEbookTaskId]);
  const selectedEbookChapter = ebookInspectorSummary?.chapters.find((chapter) => chapter.chapterId === ebookInspectorChapterId)
    ?? ebookInspectorSummary?.chapters[0]
    ?? null;
  useEffect(() => {
    ebookInspectorSegmentsRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [ebookInspectorChapterId, selectedEbookTaskId]);
  const taskResultSources = useMemo(
    () => [...new Set(taskCenterResults.map((result) => result.source))]
      .map((source) => ({ source, count: taskCenterResults.filter((result) => result.source === source).length }))
      .sort((left, right) => right.count - left.count),
    [taskCenterResults]
  );
  const completedTaskCount = useMemo(
    () => taskCenterTasks.filter((task) => ["succeeded", "completed"].includes(task.status)).length,
    [taskCenterTasks]
  );
  const failedTaskCount = useMemo(
    () => taskCenterTasks.filter((task) => task.status === "failed").length,
    [taskCenterTasks]
  );
  const cancelledTaskCount = useMemo(
    () => taskCenterTasks.filter((task) => task.status === "cancelled").length,
    [taskCenterTasks]
  );
  const taskCenterSources = useMemo(
    () => [...new Set(taskCenterTasks.map((task) => task.source))]
      .map((source) => ({ source, count: taskCenterTasks.filter((task) => task.source === source).length }))
      .sort((left, right) => right.count - left.count),
    [taskCenterTasks]
  );
  const visibleTaskCenterTasks = useMemo(() => {
    const search = taskCenterTaskSearch.trim().toLocaleLowerCase();
    return taskCenterTasks.filter((task) => {
      const isActive = ["queued", "running", "cancelling"].includes(task.status);
      const matchesStatus = taskCenterStatusFilter === "all"
        || (taskCenterStatusFilter === "active" && isActive)
        || (taskCenterStatusFilter === "completed" && ["succeeded", "completed"].includes(task.status))
        || (taskCenterStatusFilter === "failed" && task.status === "failed")
        || (taskCenterStatusFilter === "attention" && task.retryable)
        || (taskCenterStatusFilter === "cancelled" && task.status === "cancelled")
        || (taskCenterStatusFilter === "missing" && taskHasMissingResult(task));
      const matchesSource = taskCenterTaskSourceFilter === "all"
        || (taskCenterTaskSourceFilter === "batch" && ["batch_project", "ebook"].includes(task.source))
        || task.source === taskCenterTaskSourceFilter;
      if (!matchesStatus || !matchesSource) {
        return false;
      }
      if (!search) {
        return true;
      }
      return [task.title, task.stage, task.error, taskSourceLabel(task.source), ...task.events.map((event) => event.message)]
        .filter((value): value is string => Boolean(value))
        .some((value) => value.toLocaleLowerCase().includes(search));
    });
  }, [taskCenterStatusFilter, taskCenterTaskSearch, taskCenterTaskSourceFilter, taskCenterTasks]);
  const taskCenterFiltersActive = Boolean(
    taskCenterTaskSearch.trim()
    || taskCenterStatusFilter !== "all"
    || taskCenterTaskSourceFilter !== "all"
  );
  const isTaskDeletable = (task: TaskSummary) =>
    task.source !== "bilibili"
    && !["queued", "running", "cancelling", "processing", "pending"].includes(task.status);
  const clearableTasks = useMemo(
    () => taskCenterTasks.filter(isTaskDeletable),
    [taskCenterTasks]
  );
  const visibleClearableTasks = useMemo(
    () => visibleTaskCenterTasks.filter(isTaskDeletable),
    [visibleTaskCenterTasks]
  );
  const taskHistoryClearCandidates = taskCenterFiltersActive ? visibleClearableTasks : clearableTasks;
  const taskHistoryClearScopeLabel = taskCenterFiltersActive ? "当前筛选" : "全部已结束";

  useEffect(() => {
    setAssetCenterAudioError(null);
    const activeId = selectedTaskResult?.id ?? null;
    if (!activeId) {
      setAssetCenterPlayingId(null);
      return;
    }
    if (assetAutoPlayIdRef.current === activeId) {
      assetAutoPlayIdRef.current = null;
      const frame = window.requestAnimationFrame(() => {
        const audio = assetCenterAudioRef.current;
        if (!audio) return;
        audio.currentTime = 0;
        void audio.play().catch((err) => {
          setAssetCenterPlayingId(null);
          setAssetCenterAudioError(err instanceof Error ? `无法播放：${err.message}` : "该音频暂无法在软件内播放。");
        });
      });
      return () => window.cancelAnimationFrame(frame);
    }
    setAssetCenterPlayingId((current) => (current === activeId ? current : null));
  }, [selectedTaskResult?.id]);
  const visibleAudioAssets = useMemo(() => {
    const search = audioLibrarySearch.trim().toLocaleLowerCase();
    return audioAssets.filter((asset) => {
      if (audioLibrarySource !== "all" && asset.origin !== audioLibrarySource) {
        return false;
      }
      if (!search) {
        return true;
      }
      return [asset.file_name, asset.model, asset.text, asset.project_title]
        .filter((value): value is string => Boolean(value))
        .some((value) => value.toLocaleLowerCase().includes(search));
    });
  }, [audioAssets, audioLibrarySearch, audioLibrarySource]);
  useEffect(() => {
    setSelectedAudioAssetPath((current) => current && visibleAudioAssets.some((asset) => asset.file_path === current)
      ? current
      : visibleAudioAssets[0]?.file_path ?? null
    );
  }, [visibleAudioAssets]);
  const selectedAudioAsset = useMemo(
    () => visibleAudioAssets.find((asset) => asset.file_path === selectedAudioAssetPath) ?? visibleAudioAssets[0] ?? null,
    [selectedAudioAssetPath, visibleAudioAssets]
  );
  const gpuAvailable = Boolean(systemStatus?.gpu.available);
  const resourceMetrics = [
    {
      id: "cpu",
      label: "CPU",
      value: systemStatus?.system.cpu_percent,
      detail: formatPercent(systemStatus?.system.cpu_percent),
      available: Boolean(systemStatus)
    },
    {
      id: "memory",
      label: "内存",
      value: systemStatus?.system.memory_percent,
      detail: formatMemory(systemStatus?.system.memory_used_mb, systemStatus?.system.memory_total_mb),
      available: Boolean(systemStatus)
    },
    {
      id: "gpu",
      label: "GPU",
      value: systemStatus?.gpu.utilization_percent,
      detail: gpuAvailable ? formatPercent(systemStatus?.gpu.utilization_percent) : "未检测到",
      available: gpuAvailable
    },
    {
      id: "vram",
      label: "显存",
      value: systemStatus?.gpu.memory_percent,
      detail: gpuAvailable ? formatMemory(systemStatus?.gpu.memory_used_mb, systemStatus?.gpu.memory_total_mb) : "未检测到",
      available: gpuAvailable
    }
  ];

  function renderSystemMonitorPanels() {
    return (
      <>
        <section className="softPanel inspectorPanel">
          <LiveOscilloscope
            theme={theme}
            accentTheme={accentTheme}
            active={loading || isPlaying}
            online={online}
            vramUsedMb={systemStatus?.gpu.memory_used_mb}
            vramTotalMb={systemStatus?.gpu.memory_total_mb}
          />
          <div className="panelTitle">
            <Server size={17} strokeWidth={1.9} />
            <span>运行状态</span>
          </div>
          <div className="workerSummary">
            <div className="statusBadgeRow">
              <span className={isRealtimeWorkspace ? (realtimeRuntimeState === "ready" ? "workerBadge loaded" : realtimeRuntimeState === "error" ? "workerBadge warning" : "workerBadge") : isDoubao ? (doubaoUsable ? "workerBadge loaded" : "workerBadge warning") : workerStatus?.loaded ? "workerBadge loaded" : "workerBadge"}>
                {isRealtimeWorkspace ? (realtimeRuntimeState === "ready" ? "实时已预热" : realtimeRuntimeState === "reserving" ? "预热中" : realtimeRuntimeState === "error" ? "预热异常" : "待命") : isDoubao ? (doubaoUsable ? "云端就绪" : "需要登录") : workerBadgeText(workerStatus, selectedModel)}
              </span>
              <strong>{isRealtimeWorkspace ? realtimeEngineStatus : workerReleaseText(workerStatus, selectedModel)}</strong>
            </div>
            <span className="workerDetail">
              {isRealtimeWorkspace ? "GPU 专注流式发声（Breeze / VoxCPM2），CPU 零显存运行实时 ASR 与 Smart Turn，互不争抢显存。" : isDoubao && doubaoStateError ? doubaoStateError : workerDetailText(workerStatus, selectedModel)}
            </span>
          </div>
          <div className="inspectorRows">
            <div>
              <span>{isRealtimeWorkspace ? "实时引擎" : "当前模型"}</span>
              <strong>{isRealtimeWorkspace ? realtimeEngineLabel : selectedModelInfo?.display_name ?? selectedModel}</strong>
            </div>
            <div>
              <span>模型健康</span>
              <strong>{isRealtimeWorkspace ? modelInstanceStatusLabel(inspectorModelInstance?.status) : isDoubao ? (doubaoUsable ? "账号可用" : "等待账号") : modelInstanceStatusLabel(selectedModelInstance?.status)}</strong>
            </div>
            <div>
              <span>后端运行</span>
              <strong>{systemStatus ? formatUptime(systemStatus.api.uptime_seconds) : "-"}</strong>
            </div>
            <div>
              <span>显存建议</span>
              <strong>{isDoubao && !isRealtimeWorkspace ? "不占用本地显存" : inspectorModelInfo ? `${inspectorModelInfo.recommended_vram_gb} GB` : "-"}</strong>
            </div>
            <div>
              <span>采样率</span>
              <strong>{inspectorModelInfo ? `${inspectorModelInfo.native_sample_rate} Hz` : "-"}</strong>
            </div>
            <div>
              <span>商用状态</span>
              <strong>{commercialUseLabel(inspectorModelInfo)}</strong>
            </div>
          </div>
        </section>

        <section className="softPanel resourcePanel">
          <div className="panelTitle">
            <Cpu size={17} strokeWidth={1.9} />
            <span>系统监控</span>
          </div>
          <div className="resourceList">
            {resourceMetrics.map((metric) => (
              <div key={metric.id} className={metric.available ? "resourceMetric" : "resourceMetric unavailable"}>
                <div className="metricHeader">
                  <span>{metric.label}</span>
                  <strong>{metric.detail}</strong>
                </div>
                <div className="metricTrack" aria-label={metric.label}>
                  <span style={{ width: `${metric.available ? clampPercent(metric.value) : 0}%` }} />
                </div>
              </div>
            ))}
          </div>
          <p className="monitorNote">
            {gpuAvailable
              ? systemStatus?.gpu.name ?? "GPU 状态已接入"
              : "未检测到 NVIDIA GPU，显存数据会保持为空。"}
          </p>
        </section>

        {(loading || result) && (
          <section className="softPanel meterPanel">
            <div className="panelTitle">
              <Gauge size={17} strokeWidth={1.9} />
              <span>任务监控</span>
            </div>
            <div className="taskStatusCard">
              <div className="taskState">
                <span className={loading ? "taskStateIcon active" : "taskStateIcon"}>
                  {loading ? <Loader2 className="spin" size={18} /> : <Gauge size={18} strokeWidth={1.9} />}
                </span>
                <div>
                  <strong>{loading ? generationProgress.phaseTitle : "生成完成"}</strong>
                  <span>{loading ? generationProgress.detail : "音频已写入本地输出目录。"}</span>
                </div>
              </div>
              <div className="sideProgress">
                <span style={{ width: `${loading ? generationProgress.percent : 100}%` }} />
              </div>
            </div>
            <div className="meterMeta">
              <span>{loading ? "推理中" : "已完成"}</span>
              <strong>{loading ? formatDuration(elapsedSeconds) : formatDuration(result?.duration_seconds)}</strong>
            </div>
          </section>
        )}

        {visibleError && (
          <section className="errorPanel">
            <AlertCircle size={18} strokeWidth={1.9} />
            <span>{visibleError}</span>
          </section>
        )}
      </>
    );
  }

  async function loadModels() {
    setBackendError(null);
    try {
      const loaded = await fetchModels();
      setModels(loaded);
      const availableLocalModels = loaded.filter(isLocalSynthesisModel);
      const preferred = availableLocalModels.find((model) => model.id === "indextts2") ?? availableLocalModels[0];
      if (preferred && !availableLocalModels.some((model) => model.id === selectedModel)) {
        setSelectedModel(preferred.id);
      }
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : "无法连接本地 API");
      void recoverLocalBackend();
    }
  }

  async function recoverLocalBackend() {
    if (!window.desktopBackend?.ensureOnline || backendRecoveryRequestRef.current) {
      return;
    }
    backendRecoveryRequestRef.current = true;
    setBackendError("本地后端连接中断，正在自动恢复…");
    try {
      const recovery = await window.desktopBackend.ensureOnline();
      if (!recovery.ready) {
        setBackendError(recovery.message || "本地后端暂未恢复，请查看任务诊断后重试。");
        return;
      }
      setBackendError(null);
      await Promise.all([
        loadModels(),
        loadVoices(),
        loadSystemStatus(),
        loadModelInstances(),
        loadTaskSummaries(),
        loadDoubaoState()
      ]);
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : "本地后端自动恢复失败。");
    } finally {
      backendRecoveryRequestRef.current = false;
    }
  }

  async function loadVoices() {
    try {
      const loadedVoices = await fetchVoices();
      setCustomVoices(
        loadedVoices
          .map(createImportedVoicePreset)
          .filter((voice): voice is VoicePreset => Boolean(voice))
      );
    } catch (err) {
      setBackendError(err instanceof Error ? `音色库读取失败：${err.message}` : "音色库读取失败，请稍后重试。");
      if (isBackendConnectionError(err)) {
        void recoverLocalBackend();
      }
    }
  }

  async function loadDoubaoState() {
    setDoubaoStateError(null);
    try {
      const [nextStatus, nextVoices] = await Promise.all([fetchDoubaoStatus(), fetchDoubaoVoices()]);
      setDoubaoStatus(nextStatus);
      setDoubaoVoices(nextVoices);
      setSelectedDoubaoVoiceId((current) =>
        current && nextVoices.some((voice) => voice.style_id === current) ? current : nextVoices[0]?.style_id ?? ""
      );
      setBatchProjectDoubaoVoiceId((current) =>
        current && nextVoices.some((voice) => voice.style_id === current) ? current : nextVoices[0]?.style_id ?? ""
      );
    } catch (err) {
      setDoubaoStateError(err instanceof Error ? err.message : "无法读取豆包服务状态");
    }
  }

  function mergeManagedVoice(voice: VoiceInfo, select = false, preserveDraft = false) {
    const preset = createImportedVoicePreset(voice);
    if (!preset) {
      return;
    }
    const previous = customVoices.find((item) => item.id === preset.id);
    const preferredReferenceId = previous?.references.find((reference) => reference.id === managedReferenceId)?.id
      ?? preset.activeReferenceId
      ?? preset.references[0]?.id
      ?? null;
    setCustomVoices((voices) => [...voices.filter((item) => item.id !== preset.id), preset]);
    managedVoiceIdRef.current = preset.id;
    setManagedVoiceId(preset.id);
    setManagedReferenceId(preferredReferenceId);
    if (preserveDraft) {
      setVoiceManagerDraft((draft) => ({ ...draft, name: preset.name }));
    } else {
      setVoiceManagerDraft(createVoiceManagerDraft(preset, preferredReferenceId));
    }
    if (select) {
      selectedVoiceRef.current = preset.id;
      setSelectedVoice(preset.id);
      setReferenceText(preset.referenceText ?? "");
    }
  }

  function applyRecognizedVoice(voice: VoiceInfo) {
    const preset = createImportedVoicePreset(voice);
    if (!preset) {
      return;
    }
    setCustomVoices((voices) => [...voices.filter((item) => item.id !== preset.id), preset]);
    if (selectedVoiceRef.current === preset.id) {
      setReferenceText(preset.referenceText ?? "");
    }
    if (managedVoiceIdRef.current === preset.id) {
      const selectedReference = preset.references.find((reference) => reference.id === managedReferenceId)
        ?? preset.references.find((reference) => reference.id === preset.activeReferenceId)
        ?? preset.references[0];
      setVoiceManagerDraft((draft) => ({
        ...draft,
        referenceName: selectedReference?.name ?? "",
        referenceText: selectedReference?.referenceText ?? ""
      }));
    }
  }

  function startAutomaticVoiceRecognition(voice: VoiceInfo, referenceId = voice.active_reference_id ?? voice.references[0]?.id) {
    const reference = voice.references.find((item) => item.id === referenceId);
    const requestKey = referenceId ? `${voice.id}:${referenceId}` : voice.id;
    if (!reference?.reference_audio || voiceRecognitionRequestsRef.current.has(requestKey)) {
      return;
    }

    setRecognizingVoiceIds((ids) => [...new Set([...ids, requestKey])]);
    if (selectedVoiceRef.current === voice.id && voice.active_reference_id === reference.id) {
      setVoiceMessage(`${voice.name} 已导入，正在后台识别参考文本…`);
    }
    if (managedVoiceIdRef.current === voice.id && managedReferenceId === reference.id) {
      setVoiceManagerError(null);
      setVoiceManagerMessage("新参考音频已保存，正在后台识别对应原文…");
    }

    const recognition = (async () => {
      try {
        const result = await recognizeVoiceReferenceClip(voice.id, reference.id);
        const updated = await updateVoiceReference(voice.id, reference.id, { reference_text: result.text });
        applyRecognizedVoice(updated);
        if (selectedVoiceRef.current === voice.id && updated.active_reference_id === reference.id) {
          setVoiceMessage(`${voice.name} 的参考文本已自动识别，请在生成前核对。`);
        }
        if (managedVoiceIdRef.current === voice.id && managedReferenceId === reference.id) {
          setVoiceManagerMessage("参考文本已自动识别并保存，建议核对后再用于极致克隆。");
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "参考音频识别失败";
        if (selectedVoiceRef.current === voice.id && voice.active_reference_id === reference.id) {
          setVoiceMessage(`自动识别未完成：${message}。可以稍后在音色库中重试。`);
        }
        if (managedVoiceIdRef.current === voice.id && managedReferenceId === reference.id) {
          setVoiceManagerError(`自动识别未完成：${message}`);
        }
      } finally {
        voiceRecognitionRequestsRef.current.delete(requestKey);
        setRecognizingVoiceIds((ids) => ids.filter((id) => id !== requestKey));
        if (voiceRecognitionRequestsRef.current.size === 0 && pendingModelWarmupRef.current) {
          const modelId = pendingModelWarmupRef.current;
          void runModelWarmup(modelId);
        }
      }
    })();

    voiceRecognitionRequestsRef.current.set(requestKey, recognition);
    if (selectedModelRef.current !== "voxcpm2") {
      queueModelWarmup(selectedModelRef.current);
    }
  }

  function stopVoiceManagerPreview() {
    stopCompanionBgm(0.08);
    voiceManagerPreviewWaveformRequestRef.current += 1;
    const player = voiceManagerPreviewAudioRef.current;
    if (player) {
      player.onplay = null;
      player.onpause = null;
      player.onended = null;
      player.ontimeupdate = null;
      player.onloadedmetadata = null;
      player.onerror = null;
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
    voiceManagerPreviewAudioRef.current = null;
    if (voiceManagerPreviewUrlRef.current) {
      URL.revokeObjectURL(voiceManagerPreviewUrlRef.current);
      voiceManagerPreviewUrlRef.current = null;
    }
    setVoiceManagerPreviewId(null);
    setVoiceManagerPreviewPlaying(false);
    setVoiceManagerPreviewLoading(false);
    setVoiceManagerPreviewTime(0);
    setVoiceManagerPreviewDuration(0);
    setVoiceManagerPreviewPeaks([]);
    setVoiceManagerPreviewWaveformStatus("idle");
  }

  async function toggleVoiceManagerPreview(reference: VoiceReferencePreset) {
    if (!reference.referenceAudio) {
      setVoiceManagerError("该参考片段没有可试听的音频。");
      return;
    }
    const currentPlayer = voiceManagerPreviewAudioRef.current;
    if (voiceManagerPreviewId === reference.id && currentPlayer) {
      if (currentPlayer.paused) {
        try {
          await currentPlayer.play();
        } catch (err) {
          setVoiceManagerError(err instanceof Error ? err.message : "无法播放这条参考音频。");
        }
      } else {
        currentPlayer.pause();
      }
      return;
    }

    stopVoiceManagerPreview();
    setVoiceManagerPreviewLoading(true);
    setVoiceManagerPreviewWaveformStatus("loading");
    setVoiceManagerError(null);
    try {
      let audioBuffer: ArrayBuffer | null = null;
      let previewUrl: string | null = null;
      let ownsObjectUrl = false;

      if (managedVoice) {
        const streamUrl = toVoiceReferenceAudioUrl(managedVoice.id, reference.id, voiceManagerAudioVersion);
        try {
          const response = await fetch(streamUrl);
          if (response.ok) {
            audioBuffer = await response.arrayBuffer();
            previewUrl = URL.createObjectURL(new Blob([audioBuffer], { type: getAudioMimeType(reference.referenceAudio) }));
            ownsObjectUrl = true;
          }
        } catch {
          // Fall back to Electron IPC below if HTTP fetch fails.
        }
      }

      if (!previewUrl) {
        const readAudio = reference.referenceAudioManaged ? window.desktopFiles?.readManagedReferenceAudio : window.desktopFiles?.readSelectedAudio;
        if (!readAudio) {
          throw new Error("无法读取这条参考音频，请确认音频文件仍存在。");
        }
        const audioBytes = await readAudio(reference.referenceAudio);
        audioBuffer = new Uint8Array(audioBytes).buffer;
        previewUrl = URL.createObjectURL(new Blob([audioBuffer], { type: getAudioMimeType(reference.referenceAudio) }));
        ownsObjectUrl = true;
      }

      const player = new Audio(previewUrl);
      const waveformRequestId = voiceManagerPreviewWaveformRequestRef.current + 1;
      voiceManagerPreviewWaveformRequestRef.current = waveformRequestId;
      voiceManagerPreviewUrlRef.current = ownsObjectUrl ? previewUrl : null;
      voiceManagerPreviewAudioRef.current = player;
      setVoiceManagerPreviewId(reference.id);
      setVoiceManagerPreviewTime(0);
      setVoiceManagerPreviewPeaks([]);
      player.preload = "metadata";
      player.volume = Math.max(0, Math.min(1, bgmMixSettingsRef.current.voiceVolume));
      player.onplay = () => {
        setVoiceManagerPreviewPlaying(true);
        startCompanionBgm(player.currentTime || 0);
      };
      player.onpause = () => {
        setVoiceManagerPreviewPlaying(false);
        stopCompanionBgm(0.1);
      };
      player.onended = () => {
        setVoiceManagerPreviewPlaying(false);
        setVoiceManagerPreviewTime(0);
        stopCompanionBgm(0.12);
      };
      player.ontimeupdate = () => setVoiceManagerPreviewTime(player.currentTime);
      player.onloadedmetadata = () => setVoiceManagerPreviewDuration(Number.isFinite(player.duration) ? player.duration : 0);
      player.onerror = () => setVoiceManagerError("这条音频无法在应用内播放，请检查编码或换一个文件。");
      if (audioBuffer) {
        void decodeWaveformPeaks(audioBuffer.slice(0))
          .then((peaks) => {
            if (voiceManagerPreviewWaveformRequestRef.current === waveformRequestId) {
              setVoiceManagerPreviewPeaks(peaks);
              setVoiceManagerPreviewWaveformStatus("ready");
            }
          })
          .catch(() => {
            if (voiceManagerPreviewWaveformRequestRef.current === waveformRequestId) {
              setVoiceManagerPreviewWaveformStatus("unavailable");
            }
          });
      }
      await player.play();
    } catch (err) {
      stopVoiceManagerPreview();
      setVoiceManagerError(err instanceof Error ? err.message : "无法读取这条参考音频。");
    } finally {
      setVoiceManagerPreviewLoading(false);
    }
  }

  async function refreshWorkspaceState() {
    if (globalRefreshing) {
      return;
    }
    setGlobalRefreshing(true);
    setGlobalRefreshMessage(null);
    try {
      await Promise.all([
        loadModels(),
        loadVoices(),
        loadSystemStatus(),
        loadAppSettings(),
        loadModelInstances(),
        loadTaskSummaries(),
        loadDoubaoState()
      ]);
      setGlobalRefreshMessage({ tone: "success", text: "状态已同步" });
    } catch (err) {
      setGlobalRefreshMessage({
        tone: "error",
        text: err instanceof Error ? `部分状态刷新失败：${err.message}` : "部分状态刷新失败，请稍后重试。"
      });
    } finally {
      setGlobalRefreshing(false);
    }
  }

  async function closeVoiceManager() {
    if (voiceManagerDirty) {
      const confirmed = await requestConfirmation({
        title: "放弃音色修改？",
        message: "当前角色名称或参考片段文字还有未保存修改，关闭后这些修改会丢失。",
        confirmLabel: "放弃修改",
        tone: "danger"
      });
      if (!confirmed) {
        return;
      }
    }
    stopVoiceManagerPreview();
    setVoiceManagerOpen(false);
  }

  function openVoiceManager() {
    stopVoiceManagerPreview();
    const preferred = visibleManagedVoices.find((voice) => voice.id === selectedVoice) ?? visibleManagedVoices[0] ?? null;
    setManagedVoiceId(preferred?.id ?? null);
    const referenceId = preferred?.activeReferenceId ?? preferred?.references[0]?.id ?? null;
    setManagedReferenceId(referenceId);
    setVoiceManagerDraft(createVoiceManagerDraft(preferred, referenceId));
    setVoiceManagerError(null);
    setVoiceManagerMessage(null);
    setVoiceManagerQuery("");
    setVoiceManagerFilter("all");
    setAvatarPickerOpen(false);
    setVoiceCleanPanelOpen(false);
    setVoiceManagerOpen(true);
    void loadVoices();
    void fetchVocalCleanCapabilities()
      .then((caps) => {
        setVoiceCleanCapabilities(caps);
        setVoiceCleanMode(caps.recommended_mode);
      })
      .catch(() => setVoiceCleanCapabilities(null));
  }

  async function selectManagedVoice(voice: VoicePreset) {
    if (voice.id === managedVoice?.id) {
      return;
    }
    if (voiceManagerDirty) {
      const confirmed = await requestConfirmation({
        title: "切换角色并放弃未保存修改？",
        message: "当前角色名称或参考片段文本有未保存修改，切换后会丢失这些更改。",
        confirmLabel: "放弃并切换",
        tone: "danger"
      });
      if (!confirmed) {
        return;
      }
    }
    stopVoiceManagerPreview();
    setManagedVoiceId(voice.id);
    const referenceId = voice.activeReferenceId ?? voice.references[0]?.id ?? null;
    setManagedReferenceId(referenceId);
    setVoiceManagerDraft(createVoiceManagerDraft(voice, referenceId));
    setVoiceManagerError(null);
    setVoiceManagerMessage(null);
    setAvatarPickerOpen(false);
    setVoiceCleanPanelOpen(false);
  }

  async function selectManagedReference(referenceId: string) {
    if (!managedVoice || referenceId === managedReference?.id) {
      return;
    }
    if (voiceManagerDirty) {
      const confirmed = await requestConfirmation({
        title: "切换片段并放弃未保存修改？",
        message: "当前参考片段有未保存修改，切换后会丢失这些更改。",
        confirmLabel: "放弃并切换",
        tone: "danger"
      });
      if (!confirmed) {
        return;
      }
    }
    stopVoiceManagerPreview();
    setManagedReferenceId(referenceId);
    setVoiceManagerDraft(createVoiceManagerDraft(managedVoice, referenceId));
    setVoiceManagerError(null);
    setVoiceManagerMessage(null);
    setVoiceCleanPanelOpen(false);
  }

  async function onUseManagedVoiceAndClose() {
    if (!managedVoice) {
      return;
    }
    if (voiceManagerDirty) {
      const confirmed = await requestConfirmation({
        title: "放弃音色修改并选用此角色？",
        message: "当前有未保存修改，关闭后这些修改会丢失。",
        confirmLabel: "放弃并选用",
        tone: "danger"
      });
      if (!confirmed) {
        return;
      }
    }
    selectVoiceForClone(managedVoice);
    stopVoiceManagerPreview();
    setVoiceManagerOpen(false);
  }

  async function onSaveVoiceManagerDetails() {
    if (!managedVoice) {
      return;
    }
    if (!voiceManagerDraft.name.trim()) {
      setVoiceManagerError("请填写角色名称。");
      return;
    }
    if (managedReference && !voiceManagerDraft.referenceName.trim()) {
      setVoiceManagerError("请填写参考片段名称。");
      return;
    }
    setVoiceManagerAction("save");
    setVoiceManagerError(null);
    try {
      const roleNameChanged = voiceManagerDraft.name.trim() !== managedVoice.name;
      const referenceChanged = Boolean(managedReference && (
        voiceManagerDraft.referenceName.trim() !== managedReference.name
        || (voiceManagerDraft.referenceText.trim() || "") !== (managedReference.referenceText?.trim() || "")
      ));
      const renamedRole = roleNameChanged
        ? await updateVoice(managedVoice.id, { name: voiceManagerDraft.name.trim() })
        : null;
      if (roleNameChanged && !referenceChanged) {
        mergeManagedVoice(renamedRole!, selectedVoice === renamedRole!.id);
        setVoiceManagerMessage("角色名称已保存。");
        return;
      }
      let updated: VoiceInfo;
      if (managedReference && referenceChanged) {
        try {
          updated = await updateVoiceReference(renamedRole?.id ?? managedVoice.id, managedReference.id, {
            name: voiceManagerDraft.referenceName.trim(),
            reference_text: voiceManagerDraft.referenceText.trim() || null
          });
        } catch (referenceError) {
          if (renamedRole) {
            mergeManagedVoice(renamedRole, selectedVoice === renamedRole.id, true);
            throw new Error(`角色名称已保存，但参考片段保存失败：${referenceError instanceof Error ? referenceError.message : "请稍后重试"}`);
          }
          throw referenceError;
        }
      } else if (renamedRole) {
        updated = renamedRole;
      } else {
        return;
      }
      mergeManagedVoice(updated, selectedVoice === updated.id);
      setVoiceManagerMessage(managedReference ? "角色名称和当前参考片段已保存。" : "角色名称已保存。");
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "保存音色失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function openReferenceAudioEditor(sourcePath: string, target: ReferenceAudioEditorTarget, source: "selected" | "managed" = "selected") {
    const readAudio = source === "managed" ? window.desktopFiles?.readManagedReferenceAudio : window.desktopFiles?.readSelectedAudio;
    if (!readAudio) {
      throw new Error("此版本暂不支持导入前试听，请更新桌面软件后重试。");
    }
    const audioBytes = await readAudio(sourcePath);
    const previewUrl = URL.createObjectURL(new Blob([new Uint8Array(audioBytes).buffer], { type: getAudioMimeType(sourcePath) }));
    if (referenceAudioPreviewUrlRef.current) {
      URL.revokeObjectURL(referenceAudioPreviewUrlRef.current);
    }
    referenceAudioPreviewUrlRef.current = previewUrl;
    setReferenceAudioPreviewTime(0);
    setReferenceAudioEditorError(null);
    const waveformRequestId = referenceAudioWaveformRequestRef.current + 1;
    referenceAudioWaveformRequestRef.current = waveformRequestId;
    setReferenceAudioWaveformPeaks([]);
    setReferenceAudioWaveformStatus("loading");
    setReferenceAudioEditor({
      sourcePath,
      previewUrl,
      name: getFileBaseName(sourcePath),
      durationSeconds: 0,
      trimStartSeconds: 0,
      trimEndSeconds: 0,
      autoRecognize: target.kind !== "trim",
      target
    });
    void decodeWaveformPeaks(new Uint8Array(audioBytes).buffer)
      .then((peaks) => {
        if (referenceAudioWaveformRequestRef.current === waveformRequestId) {
          setReferenceAudioWaveformPeaks(peaks);
          setReferenceAudioWaveformStatus(peaks.length > 0 ? "ready" : "unavailable");
        }
      })
      .catch(() => {
        if (referenceAudioWaveformRequestRef.current === waveformRequestId) {
          setReferenceAudioWaveformPeaks([]);
          setReferenceAudioWaveformStatus("unavailable");
        }
      });
  }

  function closeReferenceAudioEditor() {
    referenceAudioPreviewRef.current?.pause();
    if (referenceAudioPreviewUrlRef.current) {
      URL.revokeObjectURL(referenceAudioPreviewUrlRef.current);
      referenceAudioPreviewUrlRef.current = null;
    }
    referenceAudioWaveformRequestRef.current += 1;
    setReferenceAudioPreviewTime(0);
    setReferenceAudioPreviewPlaying(false);
    setReferenceAudioWaveformPeaks([]);
    setReferenceAudioWaveformStatus("idle");
    setReferenceAudioEditorError(null);
    setReferenceAudioEditor(null);
  }

  function onReferenceAudioMetadataLoaded(durationSeconds: number) {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      setReferenceAudioEditorError("无法读取这条音频的时长，请换一个可正常播放的文件。");
      return;
    }
    setReferenceAudioEditor((editor) =>
      editor
        ? {
            ...editor,
            durationSeconds,
            trimStartSeconds: 0,
            trimEndSeconds: durationSeconds
          }
        : editor
    );
  }

  function updateReferenceAudioTrim(boundary: "start" | "end", rawValue: string) {
    const value = Number(rawValue);
    if (!Number.isFinite(value)) {
      return;
    }
    setReferenceAudioEditor((editor) => {
      if (!editor || editor.durationSeconds <= 0) {
        return editor;
      }
      const minimumGap = Math.min(0.1, editor.durationSeconds);
      if (boundary === "start") {
        return {
          ...editor,
          trimStartSeconds: Math.max(0, Math.min(value, editor.trimEndSeconds - minimumGap))
        };
      }
      return {
        ...editor,
        trimEndSeconds: Math.min(editor.durationSeconds, Math.max(value, editor.trimStartSeconds + minimumGap))
      };
    });
  }

  function onReferenceAudioPreviewTimeUpdate(currentTime: number) {
    setReferenceAudioPreviewTime(currentTime);
    const editor = referenceAudioEditor;
    const player = referenceAudioPreviewRef.current;
    if (editor && player && editor.trimEndSeconds > editor.trimStartSeconds && currentTime >= editor.trimEndSeconds) {
      player.currentTime = editor.trimEndSeconds;
      player.pause();
    }
  }

  function seekReferenceAudioPreview(ratio: number) {
    const editor = referenceAudioEditor;
    const player = referenceAudioPreviewRef.current;
    if (!editor || !player || editor.durationSeconds <= 0) {
      return;
    }
    const nextTime = Math.max(0, Math.min(editor.durationSeconds, ratio * editor.durationSeconds));
    player.currentTime = nextTime;
    setReferenceAudioPreviewTime(nextTime);
  }

  function updateReferenceAudioTrimRatio(boundary: "start" | "end", ratio: number) {
    const durationSeconds = referenceAudioEditor?.durationSeconds ?? 0;
    if (durationSeconds <= 0) {
      return;
    }
    updateReferenceAudioTrim(boundary, String(ratio * durationSeconds));
  }

  function updateReferenceAudioTrimRange(startRatio: number, endRatio: number) {
    setReferenceAudioEditor((editor) => {
      if (!editor || editor.durationSeconds <= 0) {
        return editor;
      }
      const minClip = Math.min(0.1, editor.durationSeconds);
      const rawStart = clampWaveformRatio(Math.min(startRatio, endRatio), 0) * editor.durationSeconds;
      const rawEnd = clampWaveformRatio(Math.max(startRatio, endRatio), 1) * editor.durationSeconds;
      const start = Math.max(0, Math.min(editor.durationSeconds - minClip, rawStart));
      const end = Math.max(start + minClip, Math.min(editor.durationSeconds, rawEnd));
      return {
        ...editor,
        trimStartSeconds: start,
        trimEndSeconds: end
      };
    });
  }

  async function toggleReferenceAudioPreview() {
    const player = referenceAudioPreviewRef.current;
    const editor = referenceAudioEditor;
    if (!player || !editor) {
      return;
    }
    if (player.paused) {
      try {
        if (player.currentTime < editor.trimStartSeconds || player.currentTime >= editor.trimEndSeconds) {
          player.currentTime = editor.trimStartSeconds;
        }
        await player.play();
        setReferenceAudioPreviewPlaying(true);
      } catch (err) {
        setReferenceAudioEditorError(err instanceof Error ? err.message : "无法播放这条参考音频。");
      }
    } else {
      player.pause();
      setReferenceAudioPreviewPlaying(false);
    }
  }

  async function saveReferenceAudioEditor() {
    const editor = referenceAudioEditor;
    if (!editor || !editor.name.trim()) {
      setReferenceAudioEditorError(editor?.target.kind === "create" ? "请填写角色名称。" : "请填写参考片段名称。");
      return;
    }
    if (editor.durationSeconds <= 0 || editor.trimEndSeconds <= editor.trimStartSeconds) {
      setReferenceAudioEditorError("请等待音频加载完成后再设置裁切范围。");
      return;
    }

    const hasTrimmedSelection = editor.trimStartSeconds > 0.05 || editor.trimEndSeconds < editor.durationSeconds - 0.05;
    const trimPayload = hasTrimmedSelection
      ? {
          trim_start_seconds: Number(editor.trimStartSeconds.toFixed(3)),
          trim_end_seconds: Number(editor.trimEndSeconds.toFixed(3))
        }
      : {};
    setReferenceAudioEditorSaving(true);
    setReferenceAudioEditorError(null);
    try {
      if (editor.target.kind === "create") {
        setVoiceImporting(true);
        const createdVoice = await createVoice({
          name: editor.name.trim(),
          reference_audio: editor.sourcePath,
          reference_name: "主参考",
          authorization_status: "authorized",
          source_type: "local_import",
          ...trimPayload
        });
        const preset = createImportedVoicePreset(createdVoice);
        if (preset) {
          setCustomVoices((voices) => [...voices.filter((voice) => voice.id !== preset.id), preset]);
          selectedVoiceRef.current = preset.id;
          setSelectedVoice(preset.id);
          setReferenceText("");
          setVoiceMessage(
            editor.autoRecognize
              ? `已保存 ${preset.name}，正在识别选中片段的参考文本…`
              : `已保存 ${preset.name}。可在音色库中识别或填写参考文本。`
          );
          if (editor.autoRecognize) {
            startAutomaticVoiceRecognition(createdVoice);
          }
        }
      } else if (editor.target.kind === "append") {
        const updated = await createVoiceReference(editor.target.voiceId, {
          name: editor.name.trim(),
          reference_audio: editor.sourcePath,
          reference_text: null,
          source_type: "local_import",
          ...trimPayload
        });
        mergeManagedVoice(updated, selectedVoice === updated.id);
        const newReference = updated.references[updated.references.length - 1];
        setManagedReferenceId(newReference?.id ?? updated.active_reference_id ?? null);
        setVoiceManagerDraft(createVoiceManagerDraft(createImportedVoicePreset(updated), newReference?.id));
        setVoiceManagerMessage(
          editor.autoRecognize
            ? "参考片段已添加，正在识别该片段的参考文本。"
            : "参考片段已添加。可设为当前参考后用于生成。"
        );
        if (editor.autoRecognize) {
          startAutomaticVoiceRecognition(updated, newReference?.id);
        }
      } else {
        const updated = await updateVoiceReference(editor.target.voiceId, editor.target.referenceId, {
          reference_audio: editor.sourcePath,
          ...(editor.target.kind === "replace" ? { reference_text: null } : {}),
          ...trimPayload
        });
        mergeManagedVoice(updated, selectedVoice === updated.id);
        setManagedReferenceId(editor.target.referenceId);
        setVoiceManagerDraft(createVoiceManagerDraft(createImportedVoicePreset(updated), editor.target.referenceId));
        if (selectedVoice === updated.id && updated.active_reference_id === editor.target.referenceId) {
          setReferenceText(editor.target.kind === "replace" ? "" : updated.reference_text ?? "");
        }
        setVoiceManagerMessage(
          editor.autoRecognize
            ? editor.target.kind === "trim" ? "参考片段已裁切，正在重新识别当前片段的参考文本。" : "参考片段已替换，正在识别当前片段的参考文本。"
            : editor.target.kind === "trim" ? "参考片段已裁切，原参考文本已保留，请确认内容仍匹配。" : "参考片段已替换。需要时可点击“识别参考文本”。"
        );
        if (editor.autoRecognize) {
          startAutomaticVoiceRecognition(updated, editor.target.referenceId);
        }
      }
      closeReferenceAudioEditor();
    } catch (err) {
      setReferenceAudioEditorError(err instanceof Error ? err.message : "保存参考音频失败");
    } finally {
      setVoiceImporting(false);
      setReferenceAudioEditorSaving(false);
    }
  }

  async function onReplaceVoiceReference() {
    if (!managedVoice || !managedReference || !window.desktopFiles?.selectReferenceAudio) {
      setVoiceManagerError("请在桌面软件中选择参考音频。");
      return;
    }
    setVoiceManagerAction("replace-audio");
    setVoiceManagerError(null);
    try {
      const audioPath = await window.desktopFiles.selectReferenceAudio();
      if (!audioPath) {
        return;
      }
      await openReferenceAudioEditor(audioPath, { kind: "replace", voiceId: managedVoice.id, referenceId: managedReference.id });
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "替换参考音频失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onTrimManagedVoiceReference() {
    if (!managedVoice || !managedReference?.referenceAudio || !managedReference.referenceAudioManaged) {
      setVoiceManagerError("只有音色库托管的参考片段可以直接裁切；外部路径请先替换或重新导入。");
      return;
    }
    setVoiceManagerAction("trim-reference");
    setVoiceManagerError(null);
    try {
      await openReferenceAudioEditor(
        managedReference.referenceAudio,
        { kind: "trim", voiceId: managedVoice.id, referenceId: managedReference.id },
        "managed"
      );
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "打开参考片段裁切失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onAddVoiceReference() {
    if (!managedVoice || !window.desktopFiles?.selectReferenceAudio) {
      setVoiceManagerError("请在桌面软件中选择参考音频。");
      return;
    }
    setVoiceManagerAction("add-reference");
    setVoiceManagerError(null);
    try {
      const audioPath = await window.desktopFiles.selectReferenceAudio();
      if (!audioPath) {
        return;
      }
      await openReferenceAudioEditor(audioPath, { kind: "append", voiceId: managedVoice.id });
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "添加参考片段失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onActivateManagedReference(referenceId: string) {
    if (!managedVoice || referenceId === managedVoice.activeReferenceId) {
      return;
    }
    setVoiceManagerAction("activate-reference");
    setVoiceManagerError(null);
    try {
      const updated = await activateVoiceReference(managedVoice.id, referenceId);
      mergeManagedVoice(updated, selectedVoice === updated.id);
      setManagedReferenceId(referenceId);
      setVoiceManagerDraft(createVoiceManagerDraft(createImportedVoicePreset(updated), referenceId));
      if (selectedVoice === updated.id) {
        setReferenceText(updated.reference_text ?? "");
      }
      setVoiceManagerMessage("已设为当前参考。后续生成会使用这条片段。");
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "切换当前参考失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onDeleteManagedReference(referenceId: string) {
    if (!managedVoice || managedVoice.references.length <= 1) {
      setVoiceManagerError("角色至少保留一条参考片段；如需删除角色，请删除整个档案。");
      return;
    }
    const reference = managedVoice.references.find((item) => item.id === referenceId);
    if (!reference) {
      return;
    }
    if (!await requestConfirmation({
      title: "删除参考片段？",
      message: `将删除参考片段「${reference.name}」，其托管音频也会从角色目录移除。`,
      confirmLabel: "删除",
      tone: "danger"
    })) {
      return;
    }
    setVoiceManagerAction("delete-reference");
    setVoiceManagerError(null);
    try {
      const updated = await deleteVoiceReference(managedVoice.id, referenceId);
      const nextReferenceId = updated.active_reference_id ?? updated.references[0]?.id ?? null;
      mergeManagedVoice(updated, selectedVoice === updated.id);
      setManagedReferenceId(nextReferenceId);
      setVoiceManagerDraft(createVoiceManagerDraft(createImportedVoicePreset(updated), nextReferenceId));
      if (selectedVoice === updated.id) {
        setReferenceText(updated.reference_text ?? "");
      }
      setVoiceManagerMessage("参考片段已删除。");
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "删除参考片段失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onRecognizeManagedVoiceReference() {
    if (!managedVoice || !managedReference?.referenceAudio) {
      setVoiceManagerError("该参考片段没有可识别的音频。");
      return;
    }
    setVoiceManagerAction("recognize");
    setVoiceManagerError(null);
    setVoiceManagerMessage(null);
    const shouldRestoreModel = selectedModelRef.current !== "voxcpm2";
    if (shouldRestoreModel) {
      pendingModelWarmupRef.current = selectedModelRef.current;
      setModelWarmupState({
        modelId: selectedModelRef.current,
        status: "waiting",
        message: "正在识别参考音频，完成后会恢复并预热当前模型。"
      });
    }
    try {
      const result = await recognizeVoiceReferenceClip(managedVoice.id, managedReference.id);
      setVoiceManagerDraft((draft) => ({ ...draft, referenceText: result.text }));
      if (selectedVoice === managedVoice.id && managedVoice.activeReferenceId === managedReference.id) {
        setReferenceText(result.text);
      }
      setVoiceManagerMessage("该片段的参考文本已识别并填入草稿，请核对后点击保存。");
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "参考音频识别失败");
    } finally {
      setVoiceManagerAction(null);
      if (shouldRestoreModel) {
        queueModelWarmup(selectedModelRef.current);
      }
    }
  }

  async function onRepairManagedVoiceAudio() {
    if (!managedVoice || !managedReference?.referenceAudio) {
      setVoiceManagerError("该参考片段没有可修复的音频。");
      return;
    }
    if (!managedReference.referenceAudioManaged) {
      setVoiceManagerError("这条音频未由音色库托管，请替换或重新导入后再修复。");
      return;
    }
    setVoiceManagerAction("repair-audio");
    setVoiceManagerError(null);
    setVoiceManagerMessage(null);
    try {
      const repaired = await repairVoiceAudio(managedVoice.id, managedReference.id);
      mergeManagedVoice(repaired.voice, selectedVoice === repaired.voice.id);
      setVoiceManagerAudioVersion((version) => version + 1);
      setVoiceManagerMessage(
        repaired.converted
          ? "已转换为兼容的单声道 PCM 16-bit WAV，原生成文件未改动。"
          : "该参考音频已经是兼容的单声道 PCM 16-bit WAV。"
      );
      await loadVoiceQuality(repaired.voice.id);
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "修复参考音频失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onCleanManagedVoiceReference() {
    if (!managedVoice || !managedReference?.referenceAudio) {
      setVoiceManagerError("该参考片段没有可净化的音频。");
      return;
    }
    stopVoiceManagerPreview();
    setVoiceManagerAction("clean-vocal");
    setVoiceManagerError(null);
    setVoiceManagerMessage(null);
    try {
      const cleaned = await cleanVoiceReference(managedVoice.id, managedReference.id, {
        mode: voiceCleanMode,
        enhancement_preset: "light",
        trim_silence: voiceCleanTrimSilence,
        apply_mode: voiceCleanApplyMode,
        activate_new: true
      });
      mergeManagedVoice(cleaned.voice, selectedVoice === cleaned.voice.id);
      setManagedReferenceId(cleaned.reference_id);
      setVoiceManagerDraft(createVoiceManagerDraft(createImportedVoicePreset(cleaned.voice), cleaned.reference_id));
      setVoiceManagerAudioVersion((version) => version + 1);
      setVoiceCleanPanelOpen(false);
      const steps = cleaned.clean.steps_applied.join(" · ");
      setVoiceManagerMessage(
        voiceCleanApplyMode === "append"
          ? `已提取干净人声并另存为新参考片段且设为当前参考（${steps || "已完成"}）。`
          : `已用干净人声替换当前片段（${steps || "已完成"}）。`
      );
      await loadVoiceQuality(cleaned.voice.id);
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "提取干净人声失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onRevealManagedReferenceFolder() {
    if (!managedReference?.referenceAudio || !window.desktopFiles?.revealInFolder) {
      return;
    }
    try {
      await window.desktopFiles.revealInFolder(managedReference.referenceAudio);
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "无法在资源管理器中显示文件");
    }
  }

  async function onExportVoicePackage() {
    if (!managedVoice || !window.desktopFiles?.saveVoicePackage) {
      setVoiceManagerError("请在桌面软件中导出音色包。");
      return;
    }
    setVoiceManagerAction("export");
    setVoiceManagerError(null);
    try {
      const exported = await exportVoicePackage(managedVoice.id);
      const savedPath = await window.desktopFiles.saveVoicePackage(exported.export_path, exported.file_name);
      setVoiceManagerMessage(savedPath ? `音色包已导出：${savedPath}` : "已取消保存音色包。");
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "导出音色包失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onImportVoicePackage() {
    if (!window.desktopFiles?.selectVoicePackage) {
      setVoiceManagerError("请在桌面软件中导入音色包。");
      return;
    }
    setVoiceManagerAction("import");
    setVoiceManagerError(null);
    try {
      const packagePath = await window.desktopFiles.selectVoicePackage();
      if (!packagePath) {
        return;
      }
      const imported = await importVoicePackage(packagePath);
      mergeManagedVoice(imported, true);
      selectedVoiceRef.current = imported.id;
      setVoiceManagerMessage(`已导入音色包：${imported.name}`);
      if (!imported.reference_text) {
        startAutomaticVoiceRecognition(imported);
      }
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "导入音色包失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function onDeleteManagedVoice() {
    if (!managedVoice) {
      return;
    }
    if (!await requestConfirmation({
      title: "删除角色音色？",
      message: `将删除音色「${managedVoice.name}」。已托管的音频文件会保留，避免误删。`,
      confirmLabel: "删除",
      tone: "danger"
    })) {
      return;
    }
    setVoiceManagerAction("delete");
    setVoiceManagerError(null);
    try {
      await deleteVoice(managedVoice.id);
      const remainingVoices = customVoices.filter((voice) => voice.id !== managedVoice.id);
      const nextVoice = visibleManagedVoices.find((voice) => voice.id !== managedVoice.id) ?? null;
      const nextReferenceId = nextVoice?.activeReferenceId ?? nextVoice?.references[0]?.id ?? null;
      setCustomVoices(remainingVoices);
      setVoiceAvatars((avatars) => {
        const { [managedVoice.id]: _removed, ...remaining } = avatars;
        return remaining;
      });
      if (selectedVoice === managedVoice.id) {
        setSelectedVoice("custom");
      }
      managedVoiceIdRef.current = nextVoice?.id ?? null;
      setManagedVoiceId(nextVoice?.id ?? null);
      setManagedReferenceId(nextReferenceId);
      setVoiceManagerDraft(createVoiceManagerDraft(nextVoice, nextReferenceId));
      setVoiceManagerMessage("音色档案已删除，托管音频仍保留在本地。");
    } catch (err) {
      setVoiceManagerError(err instanceof Error ? err.message : "删除音色失败");
    } finally {
      setVoiceManagerAction(null);
    }
  }

  async function loadVoiceQuality(voiceId: string) {
    setVoiceQualityLoading(true);
    try {
      const report = await fetchVoiceQuality(voiceId);
      setVoiceQuality(report);
      setVoiceQualityById((reports) => ({ ...reports, [voiceId]: report }));
    } catch {
      setVoiceQuality(null);
    } finally {
      setVoiceQualityLoading(false);
    }
  }

  async function loadBatchProjects() {
    if (batchProjectsRequestRef.current) {
      return batchProjectsRequestRef.current;
    }
    const request = (async () => {
      try {
        const projects = await fetchBatchProjects();
        setBatchProjects(projects);
      } catch (err) {
        setBatchProjectError(err instanceof Error ? err.message : "无法读取批量项目");
      }
    })();
    batchProjectsRequestRef.current = request;
    try {
      await request;
    } finally {
      if (batchProjectsRequestRef.current === request) {
        batchProjectsRequestRef.current = null;
      }
    }
  }

  function createBatchProjectWorkspace() {
    setRealtimeEntryConfirmOpen(false);
    releaseRealtimeRuntimeReservation();
    setBatchProjectError(null);
    setBatchProjectMessage(null);
    setEditingBatchProjectId(null);
    setBatchProjectTitle(`配音项目 ${new Date().toLocaleDateString()}`);
    setBatchProjectModel(selectedModel);
    setBatchProjectVoiceId(selectedVoice);
    setBatchProjectSegments(parseBatchSegments(input));
    selectWorkspace("batch");
    void loadBatchProjects();
  }

  function openBatchWorkspace(preferredModelId?: string) {
    setRealtimeEntryConfirmOpen(false);
    releaseRealtimeRuntimeReservation();
    const shouldCarryText = activeWorkspace !== "batch" && !preferredModelId && Boolean(input.trim());
    setBatchLaunchState((prev) => ({
      modelId: preferredModelId || (activeWorkspace !== "batch" ? selectedModel : prev.modelId),
      voiceId: selectedVoice,
      pasteText: shouldCarryText ? input : undefined,
      nonce: prev.nonce + 1
    }));
    selectWorkspace("batch");
    void loadBatchProjects();
    void loadDoubaoState();
  }

  function selectRealtimeProviderTab(provider: "local" | "cloud") {
    if (provider === realtimeProviderTab) return;
    if (provider === "cloud") {
      setRealtimeEntryConfirmOpen(false);
      releaseRealtimeRuntimeReservation();
      setRealtimeProviderTab("cloud");
      void loadDoubaoState();
      return;
    }
    setRealtimeProviderTab("local");
  }

  async function onRecognizeSelectedVoiceReference() {
    if (!hasSelectedVoice || !selectedVoiceReference?.referenceAudio) {
      setError("当前角色没有可识别的参考音频。");
      return;
    }
    const requestKey = `${selectedVoiceInfo.id}:${selectedVoiceReference.id}`;
    setRecognizingVoiceIds((ids) => [...new Set([...ids, requestKey])]);
    setError(null);
    setVoiceMessage("正在识别当前角色的参考原文…");
    try {
      const result = await recognizeVoiceReferenceClip(selectedVoiceInfo.id, selectedVoiceReference.id);
      const updated = await updateVoiceReference(selectedVoiceInfo.id, selectedVoiceReference.id, {
        reference_text: result.text
      });
      applyRecognizedVoice(updated);
      setReferenceText(result.text);
      setVoiceMessage("参考原文已识别并保存，请核对后生成。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "参考音频识别失败");
    } finally {
      setRecognizingVoiceIds((ids) => ids.filter((id) => id !== requestKey));
    }
  }

  function selectVoiceAvatar(index: number, packId: VoiceAvatarPackId = "studio") {
    if (!managedVoice) return;
    setVoiceAvatars((current) => ({ ...current, [managedVoice.id]: { kind: "pack", packId, index } }));
    setAvatarPickerOpen(false);
    setVoiceManagerMessage("头像已更新，音色卡片和角色列表会立即同步。");
  }

  function toggleVoiceFavorite(voiceId: string) {
    setVoiceFavoriteIds((current) => current.includes(voiceId)
      ? current.filter((id) => id !== voiceId)
      : [...current, voiceId]);
  }

  function onCustomAvatarSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !managedVoice || !file.type.startsWith("image/")) return;
    if (file.size > 3 * 1024 * 1024) {
      setVoiceManagerError("头像图片请控制在 3 MB 以内。");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") return;
      setVoiceAvatars((current) => ({ ...current, [managedVoice.id]: { kind: "custom", dataUrl: reader.result as string } }));
      setAvatarPickerOpen(false);
      setVoiceManagerMessage("自定义头像已更新。");
    };
    reader.onerror = () => setVoiceManagerError("读取头像图片失败，请换一张图片重试。");
    reader.readAsDataURL(file);
  }

  function openRealtimeWorkspace() {
    if (activeWorkspace === "realtime" && realtimeProviderTab === "local" && realtimeRuntimeState !== "idle") {
      return;
    }
    setRealtimeEntryConfirmOpen(true);
  }

  function confirmRealtimeWorkspace() {
    setRealtimeEntryConfirmOpen(false);
    setRealtimeProviderTab("local");
    if (activeWorkspace !== "realtime") {
      selectWorkspace("realtime");
    }
    // Whispera uses a dedicated VoxCPM worker. Reserve that model's GPU
    // residency before a session can start so the normal HTTP worker cannot
    // warm the same weights in parallel.
    modelWarmupEpochRef.current += 1;
    pendingModelWarmupRef.current = null;
    setPendingModelSwitch(null);
    setModelWarmupState(null);
    reserveRealtimeRuntimeReservation();
  }

  useEffect(() => {
    if (realtimeRuntimeState !== "reserving") {
      return;
    }
    let cancelled = false;
    const poll = () => {
      void fetchRealtimePrewarmStatus()
        .then((status) => {
          if (!cancelled) {
            setRealtimePrewarmStatus(status);
          }
        })
        .catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, 420);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [realtimeRuntimeState]);

  function selectRealtimeEngine(nextEngine: RealtimeEngineId) {
    setRealtimeEngine(nextEngine);
    window.localStorage.setItem("opentts-realtime-engine", nextEngine);
    if (nextEngine === "breeze_tts2" || nextEngine === "voxcpm2") {
      setRealtimeResolvedEngine(nextEngine);
    }
    if (realtimeRuntimeState !== "idle") {
      reserveRealtimeRuntimeReservation(nextEngine);
    }
  }

  function reserveRealtimeRuntimeReservation(engineOverride?: RealtimeEngineId) {
    const targetEngine = engineOverride ?? realtimeEngine;
    if (engineOverride) {
      setRealtimeEngine(engineOverride);
      window.localStorage.setItem("opentts-realtime-engine", engineOverride);
    }
    const targetLabel = targetEngine === "voxcpm2"
      ? "VoxCPM2 极速流式"
      : targetEngine === "breeze_tts2"
        ? "Breeze TTS 2.0 纯克隆流式"
        : "实时流式语音引擎（优先 Breeze TTS 2.0）";
    realtimeReservedRef.current = true;
    setRealtimePrewarmStatus(null);
    setRealtimeRuntimeState("reserving");
    setRealtimeRuntimeMessage(`正在整理显存并并行预热 ${targetLabel} + CPU 零显存 ASR…`);
    realtimeRuntimeSyncRef.current = realtimeRuntimeSyncRef.current
      .catch(() => undefined)
      .then(async () => {
        const result = await reserveRealtimeRuntime(targetEngine);
        const activeEngine = (result.engine === "voxcpm2" ? "voxcpm2" : "breeze_tts2") as "breeze_tts2" | "voxcpm2";
        setRealtimeResolvedEngine(activeEngine);
        const engineName = activeEngine === "breeze_tts2" ? "Breeze TTS 2.0" : "VoxCPM2（6步流式）";
        const releasedNames = (result.released_models ?? [])
          .map((modelId) => models.find((model) => model.id === modelId)?.display_name ?? modelId)
          .join("、");
        setRealtimeRuntimeMessage(releasedNames
          ? `已释放 ${releasedNames}，正在并行加载 ${engineName}（GPU）与 CPU 识别进程…`
          : `正在并行加载 ${engineName}（GPU）与 CPU 零显存 ASR…`
        );
        const savedRealtime = await window.desktopRealtimeSettings?.load().catch(() => null);
        const savedStepsRaw = Number(window.localStorage.getItem("opentts-realtime-vox-steps"));
        const savedSteps = Number.isFinite(savedStepsRaw) && savedStepsRaw >= 4 && savedStepsRaw <= 10 ? savedStepsRaw : 6;
        const prewarm = await prewarmRealtimeRuntime({
          engine: activeEngine,
          asrDevice: "cpu",
          voiceId: savedRealtime?.voiceId || null,
          voxcpmSteps: savedSteps
        });
        if (!prewarm.worker?.loaded || !prewarm.asr?.worker?.loaded) {
          throw new Error(`${engineName} 或 CPU 实时 ASR 未能完成预热。`);
        }
        const resolved = (prewarm.engine === "voxcpm2" ? "voxcpm2" : "breeze_tts2") as "breeze_tts2" | "voxcpm2";
        setRealtimeResolvedEngine(resolved);
        const finalName = resolved === "breeze_tts2" ? "Breeze TTS 2.0（纯克隆 0.18s 首音）" : "VoxCPM2（6 步极速流式）";
        const asrLabel = prewarm.asr?.backend === "sherpa_onnx" ? "sherpa-onnx CPU 流式 ASR" : "SenseVoice CPU 零显存 ASR";
        const turnLabel = prewarm.smart_turn?.available ? " + Smart Turn v3 语义停顿" : "";
        setRealtimeRuntimeState("ready");
        setRealtimeRuntimeMessage(`${finalName} + ${asrLabel}${turnLabel}已就绪，支持步间软打断与外放 AEC3。`);
        await loadSystemStatus();
      })
      .catch(async (err) => {
        const message = err instanceof Error ? err.message : "无法预约实时语音所需的显存。";
        realtimeReservedRef.current = false;
        await releaseRealtimeRuntime({ keepTtsWarm: true }).catch(() => undefined);
        setRealtimeRuntimeState("error");
        setRealtimeRuntimeMessage(message);
        setModelWarmupState({
          modelId: realtimeResolvedEngine,
          status: "failed",
          message: `实时语音未能完成预热：${message}`
        });
      });
  }

  function releaseRealtimeRuntimeReservation(forceReleaseTts = false) {
    const hadReservation = realtimeReservedRef.current;
    realtimeReservedRef.current = false;
    setRealtimePrewarmStatus(null);
    setRealtimeRuntimeState("idle");
    setRealtimeRuntimeMessage("");
    if (!forceReleaseTts && !hadReservation) {
      return;
    }
    realtimeRuntimeSyncRef.current = realtimeRuntimeSyncRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          // Leaving the realtime tab keeps Breeze/VoxCPM2 warm for Studio reuse;
          // clicking the explicit "释放显存" button releases the GPU TTS worker too.
          await releaseRealtimeRuntime({ keepTtsWarm: !forceReleaseTts });
        } finally {
          void loadSystemStatus();
        }
      })
      .catch(() => {
        // Leaving realtime must never prevent navigation.
      });
  }

  function selectWorkspace(workbench: PrimaryWorkspace, bypassSettingsGuard = false) {
    if (settingsOpen && !bypassSettingsGuard) {
      void closeSettings().then((closed) => {
        if (closed) {
          selectWorkspace(workbench, true);
        }
      });
      return;
    }
    if (workbench !== "realtime") {
      setRealtimeEntryConfirmOpen(false);
      releaseRealtimeRuntimeReservation();
    }
    if (workbench === "batch") {
      void loadBatchProjects();
      void loadDoubaoState();
    } else if (workbench === "doubao" || workbench === "realtime") {
      void loadDoubaoState();
    }
    if (workbench === activeWorkspace) return;
    workspaceFocusTargetRef.current = workbench;
    workspaceTransitionTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      setActiveWorkspace(workbench);
      setWorkspaceTransition("idle");
      return;
    }
    // Swap at the beginning of the fade so grid changes never occur while the old view is translated.
    // The prior two-stage slide made the main canvas appear to jump when its width changed.
    setActiveWorkspace(workbench);
    setWorkspaceTransition("entering");
    const settleTimer = window.setTimeout(() => setWorkspaceTransition("idle"), 180);
    workspaceTransitionTimersRef.current = [settleTimer];
  }

  function scrollWorkbenchNavigation(direction: -1 | 1) {
    const navigation = workbenchNavRef.current;
    if (!navigation) return;
    navigation.scrollBy({
      left: direction * 220,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"
    });
  }

  function handleWorkbenchNavigationKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-workbench-id]"));
    if (!buttons.length) return;
    const focusedIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const currentIndex = focusedIndex >= 0 ? focusedIndex : buttons.findIndex((button) => button.dataset.workbenchId === activeWorkspace);
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault();
    const nextButton = buttons[nextIndex];
    nextButton?.focus({ preventScroll: true });
    nextButton?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  useEffect(() => () => {
    workspaceTransitionTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    // A renderer refresh must not leave the API believing that a no-longer
    // visible realtime workspace still owns VoxCPM2. Chain behind a pending
    // reservation so a late reserve response cannot win this final release.
    void realtimeRuntimeSyncRef.current
      .catch(() => undefined)
      .then(() => releaseRealtimeRuntime())
      .catch(() => undefined);
  }, []);

  useLayoutEffect(() => {
    const navigation = workbenchNavRef.current;
    const activeButton = navigation?.querySelector<HTMLButtonElement>(`[data-workbench-id="${activeWorkspace}"]`);
    if (!navigation || !activeButton) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const alignActiveButton = () => {
      const maxScrollLeft = Math.max(0, navigation.scrollWidth - navigation.clientWidth);
      if (maxScrollLeft <= 0) return;
      const desiredScrollLeft = activeButton.offsetLeft - Math.max(0, (navigation.clientWidth - activeButton.offsetWidth) / 2);
      const buttonStarts = Array.from(navigation.querySelectorAll<HTMLButtonElement>("[data-workbench-id]"))
        .map((button) => Math.max(0, button.offsetLeft - 5));
      const targetScrollLeft = buttonStarts.reduce((closest, start) =>
        Math.abs(start - desiredScrollLeft) < Math.abs(closest - desiredScrollLeft) ? start : closest,
        buttonStarts[0] ?? 0
      );
      if (Math.abs(navigation.scrollLeft - targetScrollLeft) > 1) {
        navigation.scrollTo({ left: Math.min(maxScrollLeft, targetScrollLeft), behavior: reduceMotion ? "auto" : "smooth" });
      }
    };
    const updateIndicator = () => {
      setWorkbenchIndicator({ left: activeButton.offsetLeft, width: activeButton.offsetWidth, ready: true });
      alignActiveButton();
    };
    const updateScrollState = () => {
      const edgeThreshold = 18;
      const maxScrollLeft = Math.max(0, navigation.scrollWidth - navigation.clientWidth);
      setWorkbenchNavScrollState({
        canScrollBackward: navigation.scrollLeft > edgeThreshold,
        canScrollForward: navigation.scrollLeft < maxScrollLeft - edgeThreshold
      });
    };
    updateIndicator();
    updateScrollState();
    alignActiveButton();
    const scrollFrame = window.requestAnimationFrame(updateScrollState);
    const scrollSettleTimer = window.setTimeout(updateScrollState, 360);
    const observer = new ResizeObserver(updateIndicator);
    observer.observe(navigation);
    observer.observe(activeButton);
    navigation.addEventListener("scroll", updateScrollState, { passive: true });
    const scrollStateObserver = new ResizeObserver(updateScrollState);
    scrollStateObserver.observe(navigation);
    return () => {
      window.cancelAnimationFrame(scrollFrame);
      window.clearTimeout(scrollSettleTimer);
      observer.disconnect();
      scrollStateObserver.disconnect();
      navigation.removeEventListener("scroll", updateScrollState);
    };
  }, [activeWorkspace]);

  useEffect(() => {
    if (workspaceFocusTargetRef.current !== activeWorkspace) return undefined;
    const focusTimer = window.setTimeout(() => {
      if (workspaceFocusTargetRef.current !== activeWorkspace) return;
      workbenchNavRef.current?.querySelector<HTMLButtonElement>(`[data-workbench-id="${activeWorkspace}"]`)?.focus({ preventScroll: true });
      workspaceFocusTargetRef.current = null;
    }, 0);
    return () => window.clearTimeout(focusTimer);
  }, [activeWorkspace]);

  function editBatchProject(project: BatchProject) {
    if (project.model === "doubao-web") {
      setBatchProjectError("旧版豆包批量项目只保留历史记录；云端语音请从顶部“云端语音合成”入口重新创建。");
      setBatchProjectMessage(null);
      return;
    }
    releaseRealtimeRuntimeReservation();
    selectWorkspace("batch");
    setEditingBatchProjectId(project.id);
    setBatchProjectTitle(project.title);
    setBatchProjectModel(project.model);
    setBatchProjectSegments(project.segments.map((segment) => segment.text));
    const matchingVoice = customVoices.find((voice) => voice.referenceAudio === project.reference_audio);
    setBatchProjectVoiceId(matchingVoice?.id ?? "");
    if (project.model === "voxcpm2") {
      setCfg(project.cfg ?? 2);
      setSteps(project.inference_steps ?? 10);
      setNormalizeText(project.normalize ?? true);
      setDenoise(project.denoise ?? false);
    } else if (project.model === "breeze_tts2") {
      setBreezeCfg(project.cfg ?? 4);
    } else if (project.model === "indextts2") {
      setIndexTemperature(project.temperature ?? 0.8);
      setIndexTopP(project.top_p ?? 0.8);
      setIndexTopK(project.top_k ?? 30);
      setIndexNumBeams(project.num_beams ?? 3);
      setIndexRepetitionPenalty(project.repetition_penalty ?? 10);
      setIndexMaxMelTokens(project.max_mel_tokens ?? 1500);
    }
    setBatchProjectError(null);
    setBatchProjectMessage(`正在编辑：${project.title}`);
  }

  function updateBatchSegment(index: number, value: string) {
    setBatchProjectSegments((segments) => segments.map((segment, segmentIndex) => (segmentIndex === index ? value : segment)));
  }

  function removeBatchSegment(index: number) {
    setBatchProjectSegments((segments) => segments.filter((_, segmentIndex) => segmentIndex !== index));
  }

  function onImportBatchSource(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const imported = parseBatchSegments(String(reader.result ?? ""), file.name);
      if (imported.length === 0) {
        setBatchProjectError("未从该文件识别到可生成的文本片段");
        return;
      }
      setBatchProjectSegments(imported);
      setBatchProjectMessage(`已导入 ${imported.length} 个片段：${file.name}`);
      setBatchProjectError(null);
    };
    reader.onerror = () => setBatchProjectError("读取文本文件失败");
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  }

  async function saveBatchProject(shouldRun: boolean) {
    const segments = batchProjectSegments.map((segment) => segment.trim()).filter(Boolean);
    if (!batchProjectTitle.trim()) {
      setBatchProjectError("请填写项目名称");
      return;
    }
    if (segments.length === 0) {
      setBatchProjectError("请至少保留一个文本片段");
      return;
    }
    if (!batchProjectHasReference) {
      setBatchProjectError("请选择带参考音频的本地音色");
      return;
    }
    if (batchProjectModel === "breeze_tts2" && !batchProjectReferenceText) {
      setBatchProjectError("Breeze TTS 2 使用参考音色时必须先补齐参考文本");
      return;
    }
    const batchEmotion = batchProjectShowsControlPrompt && supportsRequestCapability(batchProjectModelInfo, "control_prompt")
      ? controlPrompt.trim() || undefined
      : undefined;
    setBatchProjectAction(shouldRun ? "run" : "save");
    setBatchProjectError(null);
    try {
      const payload: BatchProjectCreate = {
        title: batchProjectTitle.trim(),
        model: batchProjectModel,
        segments: segments.map((text) => ({ text })),
        voice: undefined,
        response_format: "wav",
        reference_audio: batchProjectVoiceInfo?.referenceAudio,
        reference_text: supportsRequestCapability(batchProjectModelInfo, "reference_text")
          ? batchProjectReferenceText || undefined
          : undefined,
        emotion: batchEmotion,
        speed: batchProjectShowsSpeedControl ? speed : 1,
        cfg: batchProjectModel === "voxcpm2"
          ? cfg
          : batchProjectModel === "breeze_tts2" && batchEmotion
            ? breezeCfg
            : undefined,
        inference_steps: batchProjectModel === "voxcpm2" ? steps : undefined,
        temperature: batchProjectModel === "indextts2" ? indexTemperature : undefined,
        top_p: batchProjectModel === "indextts2" ? indexTopP : undefined,
        top_k: batchProjectModel === "indextts2" ? indexTopK : undefined,
        num_beams: batchProjectModel === "indextts2" ? indexNumBeams : undefined,
        repetition_penalty: batchProjectModel === "indextts2" ? indexRepetitionPenalty : undefined,
        max_mel_tokens: batchProjectModel === "indextts2" ? indexMaxMelTokens : undefined,
        normalize: batchProjectModel === "voxcpm2" ? normalizeText : undefined,
        denoise: batchProjectModel === "voxcpm2" ? denoise : undefined
      };
      const project = editingBatchProjectId
        ? await updateBatchProject(editingBatchProjectId, payload)
        : await createBatchProject(payload);
      setEditingBatchProjectId(project.id);
      if (shouldRun) {
        await runBatchProject(project.id);
        setBatchProjectMessage(`${project.title} 已加入串行生成队列`);
      } else {
        setBatchProjectMessage(`${project.title} 已保存为草稿`);
      }
      await loadBatchProjects();
    } catch (err) {
      setBatchProjectError(err instanceof Error ? err.message : "保存批量项目失败");
    } finally {
      setBatchProjectAction(null);
    }
  }

  async function onRunExistingBatchProject(project: BatchProject, retry = false) {
    setBatchProjectAction(retry ? "retry" : "run");
    setBatchProjectError(null);
    try {
      await (retry ? retryBatchProject(project.id) : runBatchProject(project.id));
      setBatchProjectMessage(`${project.title} 已加入串行生成队列`);
      await loadBatchProjects();
    } catch (err) {
      setBatchProjectError(err instanceof Error ? err.message : "启动批量项目失败");
    } finally {
      setBatchProjectAction(null);
    }
  }

  async function onCancelBatchProject(project: BatchProject) {
    setBatchProjectAction("cancel");
    setBatchProjectError(null);
    try {
      const updated = await cancelBatchProject(project.id);
      setBatchProjectMessage(
        updated.status === "cancelling"
          ? `${project.title} 会在当前段落完成后安全停止`
          : `${project.title} 已从生成队列中移除`
      );
      await Promise.all([loadBatchProjects(), loadTaskSummaries()]);
    } catch (err) {
      setBatchProjectError(err instanceof Error ? err.message : "停止批量项目失败");
    } finally {
      setBatchProjectAction(null);
    }
  }

  async function onResumeBatchProject(project: BatchProject) {
    setBatchProjectAction("resume");
    setBatchProjectError(null);
    try {
      await resumeBatchProject(project.id);
      setBatchProjectMessage(`${project.title} 已从上次停止的位置继续进入队列`);
      await Promise.all([loadBatchProjects(), loadTaskSummaries()]);
    } catch (err) {
      setBatchProjectError(err instanceof Error ? err.message : "继续批量项目失败");
    } finally {
      setBatchProjectAction(null);
    }
  }

  async function openBatchOutputDirectory() {
    if (!appSettings?.output_dir || !window.desktopFiles?.openPath) {
      setBatchProjectError("请在桌面软件中打开输出目录");
      return;
    }
    try {
      const errorMessage = await window.desktopFiles.openPath(appSettings.output_dir);
      if (errorMessage) {
        throw new Error(errorMessage);
      }
    } catch (err) {
      setBatchProjectError(err instanceof Error ? err.message : "打开输出目录失败");
    }
  }

  async function openOutputDirectory() {
    if (!appSettings?.output_dir || !window.desktopFiles?.openPath) {
      setError("请在桌面软件中打开输出目录");
      return;
    }
    try {
      const errorMessage = await window.desktopFiles.openPath(appSettings.output_dir);
      if (errorMessage) {
        throw new Error(errorMessage);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "打开输出目录失败");
    }
  }

  async function loadSystemStatus() {
    if (systemStatusRequestRef.current) {
      return;
    }
    systemStatusRequestRef.current = true;
    try {
      const status = await fetchSystemStatus();
      setSystemStatus(status);
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : "本地后端连接中断");
      void recoverLocalBackend();
    } finally {
      systemStatusRequestRef.current = false;
    }
  }

  async function loadAppSettings() {
    setAppSettingsLoading(true);
    try {
      const loadedSettings = await fetchAppSettings();
      setAppSettings(loadedSettings);
      setSettingsDraft(createSettingsDraft(loadedSettings));
    } catch (err) {
      setBackendError(err instanceof Error ? `设置读取失败：${err.message}` : "设置读取失败，请稍后重试。");
    } finally {
      setAppSettingsLoading(false);
    }
  }

  async function loadStorageInfo() {
    if (!window.desktopStorage?.getInfo) {
      return;
    }
    try {
      const info = await window.desktopStorage.getInfo();
      setStorageInfo(info);
    } catch {
      // Non-fatal: fallback to backend appSettings.storage_root
    }
  }

  async function onChooseUnifiedStorageRoot() {
    if (!window.desktopStorage?.chooseRoot) {
      setStorageError("请在桌面软件中更换统一存储目录。");
      return;
    }
    setStorageActionPending(true);
    setStorageError(null);
    setStorageMessage(null);
    try {
      const result = await window.desktopStorage.chooseRoot();
      if (result.data) {
        setStorageInfo(result.data);
      }
      if (result.cancelled) {
        return;
      }
      if (!result.success) {
        setStorageError(result.error ?? "无法设置新的统一存储目录。");
        return;
      }
      if (result.data?.pendingRestartRoot) {
        setStorageMessage(`已设置新目录 ${result.data.pendingRestartRoot}，重启软件后生效。`);
      } else {
        setStorageMessage("所选目录与当前统一存储目录相同，无需重启。");
      }
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : "更换统一存储目录失败。");
    } finally {
      setStorageActionPending(false);
    }
  }

  async function onResetUnifiedStorageRoot() {
    if (!window.desktopStorage?.resetDefault) {
      return;
    }
    setStorageActionPending(true);
    setStorageError(null);
    setStorageMessage(null);
    try {
      const result = await window.desktopStorage.resetDefault();
      if (result.data) {
        setStorageInfo(result.data);
      }
      if (!result.success) {
        setStorageError(result.error ?? "无法恢复默认存储目录。");
        return;
      }
      setStorageMessage(
        result.data?.pendingRestartRoot
          ? `已恢复默认存储目录 ${result.data.defaultRoot}，重启软件后生效。`
          : "当前已使用默认统一存储目录。"
      );
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : "恢复默认存储目录失败。");
    } finally {
      setStorageActionPending(false);
    }
  }

  async function onRelaunchAppForStorage() {
    if (!window.desktopStorage?.relaunch) {
      return;
    }
    if (settingsDirty || globalLlmDirty) {
      const confirmed = await requestConfirmation({
        title: "直接重启软件？",
        message: "设置中心里还有未保存的修改。是否放弃这些修改并立即重启以启用新的统一存储目录？",
        confirmLabel: "立即重启",
        tone: "danger"
      });
      if (!confirmed) {
        return;
      }
    }
    setStorageActionPending(true);
    try {
      await window.desktopStorage.relaunch();
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : "自动重启失败，请手动关闭并重新打开软件。");
      setStorageActionPending(false);
    }
  }

  async function loadModelInstances() {
    try {
      const instances = await fetchModelInstances();
      setModelInstances(instances);
      const untestedEnabledInstances = instances.filter((instance) => instance.enabled && instance.status === "untested");
      if (untestedEnabledInstances.length > 0 && !startupModelHealthCheckedRef.current) {
        startupModelHealthCheckedRef.current = true;
        const checks = await Promise.allSettled(untestedEnabledInstances.map((instance) => checkModelInstance(instance.model_id)));
        setModelHealthResults((results) => {
          const next = { ...results };
          for (const check of checks) {
            if (check.status === "fulfilled") {
              next[check.value.model_id] = check.value;
            }
          }
          return next;
        });
        const refreshedInstances = await fetchModelInstances();
        setModelInstances(refreshedInstances);
      }
    } catch (err) {
      if (settingsOpen) {
        setSettingsError(err instanceof Error ? `模型状态读取失败：${err.message}` : "模型状态读取失败，请稍后重试。");
      }
    }
  }

  async function loadTaskSummaries() {
    if (taskSummariesRequestRef.current) {
      return taskSummariesRequestRef.current;
    }
    setTaskSummariesLoading(true);
    const request = (async () => {
      try {
        const [tasks, ebookTasks] = await Promise.all([
          fetchTaskSummaries(),
          fetchDoubaoPrefetchTasks().catch(() => [] as DoubaoPrefetchTask[])
        ]);
        setRemoteTasks(tasks);
        setEbookPrefetchTasks(ebookTasks);
      } catch (err) {
        setTaskCenterError(err instanceof Error ? `任务记录读取失败：${err.message}` : "任务记录读取失败，请稍后重试。");
      }
    })();
    taskSummariesRequestRef.current = request;
    try {
      await request;
    } finally {
      if (taskSummariesRequestRef.current === request) {
        taskSummariesRequestRef.current = null;
      }
      setTaskSummariesLoading(false);
    }
  }

  async function loadAudioAssets() {
    setAudioLibraryLoading(true);
    try {
      const assets = await fetchAudioAssets();
      setAudioAssets(assets);
      setSelectedAudioAssetPath((current) =>
        current && assets.some((asset) => asset.file_path === current) ? current : assets[0]?.file_path ?? null
      );
    } catch (err) {
      setAudioLibraryError(err instanceof Error ? err.message : "无法读取输出目录中的音频资产");
      if (isBackendConnectionError(err)) {
        void recoverLocalBackend();
      }
    } finally {
      setAudioLibraryLoading(false);
    }
  }

  async function loadGlobalLlmSettings() {
    const bridge = window.desktopLlmSettings;
    if (!bridge) return;
    setGlobalLlmLoading(true);
    try {
      const settings = await bridge.load();
      const loaded = { ...defaultGlobalLlmSettings, ...settings };
      setGlobalLlmSettings(loaded);
      setSavedGlobalLlmSettings(loaded);
    } catch (err) {
      setGlobalLlmError(err instanceof Error ? err.message : "读取全局 LLM 配置失败");
    } finally {
      setGlobalLlmLoading(false);
    }
  }

  async function loadBilibiliHistory() {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge) {
      setBilibiliHistoryItems([]);
      return;
    }
    try {
      const listed = await bridge.listHistory();
      if (!listed.success || !listed.data) {
        throw new Error(listed.error ?? "无法读取 B 站下载历史");
      }
      const details = await Promise.all(
        listed.data.slice(0, 120).map(async (entry) => {
          if (!entry.exists) {
            return { ...entry, previewUrl: "" };
          }
          const detail = await bridge.getHistoryItem(entry.id);
          return detail.success && detail.data
            ? detail.data
            : { ...entry, exists: false, previewUrl: "" };
        })
      );
      setBilibiliHistoryItems(details);
    } catch (err) {
      if (window.desktopBilibiliSampler) {
        setTaskCenterError(err instanceof Error ? err.message : "无法读取 B 站下载历史");
      }
    }
  }

  async function refreshTaskCenter() {
    if (taskCenterRefreshing) {
      return;
    }
    setTaskCenterRefreshing(true);
    setTaskCenterError(null);
    setTaskCenterMessage(null);
    try {
      await Promise.all([
        loadTaskSummaries(),
        loadBatchProjects(),
        loadAudioAssets(),
        loadBilibiliHistory()
      ]);
      setTaskCenterMessage("成果与任务已刷新。");
    } finally {
      setTaskCenterRefreshing(false);
    }
  }

  function openAudioLibrary(selectedResultId?: string | null, autoPlay = false) {
    setAudioLibraryError(null);
    setAudioLibraryMessage(null);
    setTaskCenterError(null);
    setTaskCenterMessage(null);
    setAssetCenterAudioError(null);
    if (selectedResultId && autoPlay) {
      assetAutoPlayIdRef.current = selectedResultId;
    } else {
      assetAutoPlayIdRef.current = null;
    }
    setSelectedTaskResultId(selectedResultId ?? null);
    selectWorkspace("assets");
    void loadTaskSummaries();
    void loadBatchProjects();
    void loadAudioAssets();
    void loadBilibiliHistory();
  }

  async function onToggleAssetResultPlayback(target: TaskCenterResult) {
    if (!target.url || !target.exists) {
      setAssetCenterAudioError("该成果没有可直接试听的本地音频。");
      return;
    }
    setAssetCenterAudioError(null);
    if (selectedTaskResult?.id === target.id && assetCenterAudioRef.current) {
      const audio = assetCenterAudioRef.current;
      if (audio.paused) {
        try {
          await audio.play();
        } catch (err) {
          setAssetCenterPlayingId(null);
          setAssetCenterAudioError(err instanceof Error ? `无法播放：${err.message}` : "该音频暂无法在软件内播放。");
        }
      } else {
        audio.pause();
      }
      return;
    }
    assetAutoPlayIdRef.current = target.id;
    setSelectedTaskResultId(target.id);
  }

  async function onCopyTaskResultText(target: TaskCenterResult) {
    if (!target.text) {
      setTaskCenterError("该成果没有可复制的文本内容。");
      return;
    }
    try {
      if (window.desktopClipboard?.writeText) {
        await window.desktopClipboard.writeText(target.text);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(target.text);
      } else {
        throw new Error("当前环境不支持写入剪贴板。");
      }
      setTaskCenterMessage(`已复制「${target.file_name}」的文本内容。`);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "复制文本失败");
    }
  }

  async function onOpenAudioAsset(asset: AudioAsset) {
    if (!window.desktopFiles?.openPath) {
      setAudioLibraryError("请在桌面软件中打开本地音频文件");
      return;
    }
    setAudioLibraryAction(`open-${asset.file_path}`);
    setAudioLibraryError(null);
    try {
      const errorMessage = await window.desktopFiles.openPath(asset.file_path);
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      setAudioLibraryMessage(`${asset.file_name} 已交给系统默认音频程序打开。`);
    } catch (err) {
      setAudioLibraryError(err instanceof Error ? err.message : "打开音频文件失败");
    } finally {
      setAudioLibraryAction(null);
    }
  }

  async function onRevealAudioAsset(asset: AudioAsset) {
    if (!window.desktopFiles?.revealInFolder) {
      setAudioLibraryError("请在桌面软件中定位本地音频文件");
      return;
    }
    setAudioLibraryAction(`reveal-${asset.file_path}`);
    setAudioLibraryError(null);
    try {
      await window.desktopFiles.revealInFolder(asset.file_path);
      setAudioLibraryMessage(`已在资源管理器中定位 ${asset.file_name}。`);
    } catch (err) {
      setAudioLibraryError(err instanceof Error ? err.message : "打开所在目录失败");
    } finally {
      setAudioLibraryAction(null);
    }
  }

  async function onDeleteAudioAsset(asset: AudioAsset) {
    const confirmed = await requestConfirmation({
      title: "删除本地音频？",
      message: `将删除“${asset.file_name}”及其位于受监控输出目录中的本地实体文件。此操作无法撤销。`,
      confirmLabel: "删除",
      tone: "danger"
    });
    if (!confirmed) {
      return;
    }
    setAudioLibraryAction(`delete-${asset.file_path}`);
    setAudioLibraryError(null);
    setAudioLibraryMessage(null);
    try {
      audioAssetRef.current?.pause();
      await deleteAudioAsset(asset.asset_id);
      setAudioAssets((current) => current.filter((item) => item.asset_id !== asset.asset_id));
      setSelectedAudioAssetPath((current) => (current === asset.file_path ? null : current));
      setAudioLibraryMessage(`已删除本地文件：${asset.file_name}`);
      await loadAudioAssets();
    } catch (err) {
      setAudioLibraryError(err instanceof Error ? err.message : "删除本地音频文件失败");
    } finally {
      setAudioLibraryAction(null);
    }
  }

  async function onToggleAudioAssetPlayback() {
    const audio = audioAssetRef.current;
    if (!audio) {
      return;
    }
    setAudioLibraryError(null);
    try {
      if (audio.paused) {
        await audio.play();
      } else {
        audio.pause();
      }
    } catch (err) {
      setAudioLibraryError(err instanceof Error ? err.message : "无法在软件内播放该音频");
    }
  }

  function onAddAudioAssetToVoiceLibrary(asset: AudioAsset) {
    openVoiceLibrarySaveDialog({
      kind: "asset",
      filePath: asset.file_path,
      referenceText: asset.text ?? undefined,
      modelName: asset.model ?? "本地音频",
      sourceVoiceName: getFileBaseName(asset.file_name),
      displayName: asset.file_name,
      durationSeconds: asset.duration_seconds ?? undefined,
      authorizationStatus: asset.source === "untracked" ? "user_managed_output" : asset.origin === "cloud" ? "generated_cloud" : "generated_local",
      sourceType: asset.source === "untracked" ? "local_output" : asset.origin === "cloud" ? "cloud_generated" : "generated"
    });
  }

  function setSamplerFailure(message: string) {
    setSamplerMessage(null);
    setSamplerState((state) => ({
      ...state,
      taskStage: "failed",
      error: message
    }));
  }

  function requireSamplerBridge() {
    if (!window.desktopBilibiliSampler) {
      setSamplerFailure("请在桌面软件中使用 B 站取样");
      return null;
    }
    return window.desktopBilibiliSampler;
  }

  async function refreshSamplerSession(showError = false) {
    const sampler = window.desktopBilibiliSampler;
    if (!sampler) {
      if (showError) {
        setSamplerFailure("请在桌面软件中使用 B 站取样");
      }
      return;
    }
    try {
      const response = await sampler.getSession();
      if (!response.success || !response.data) {
        if (showError) {
          setSamplerFailure(response.error ?? "加载 B 站登录状态失败");
        }
        return;
      }
      const loginSession = response.data;
      setSamplerState((state) => ({
        ...state,
        loginSession,
        error: null
      }));
    } catch (err) {
      if (showError) {
        setSamplerFailure(err instanceof Error ? err.message : "加载 B 站登录状态失败");
      }
    }
  }

  function openSampler() {
    setSamplerOpen(true);
    setSamplerMessage(null);
    void refreshSamplerSession(true);
  }

  async function onSamplerStartLogin() {
    const sampler = requireSamplerBridge();
    if (!sampler) {
      return;
    }
    setSamplerPendingAction("login");
    setSamplerMessage(null);
    setSamplerState((state) => ({ ...state, error: null }));
    try {
      const response = await sampler.startLogin();
      if (!response.success || !response.data) {
        throw new Error(response.error ?? "生成 B 站登录二维码失败");
      }
      setSamplerQrPayload(response.data);
      setSamplerMessage("二维码已生成，正在等待扫码确认");
    } catch (err) {
      setSamplerFailure(err instanceof Error ? err.message : "生成 B 站登录二维码失败");
    } finally {
      setSamplerPendingAction(null);
    }
  }

  async function onSamplerLogout() {
    const sampler = requireSamplerBridge();
    if (!sampler) {
      return;
    }
    setSamplerPendingAction("logout");
    setSamplerMessage(null);
    try {
      const response = await sampler.logout();
      if (!response.success) {
        throw new Error(response.error ?? "退出 B 站登录失败");
      }
      setSamplerQrPayload(null);
      setSamplerState((state) => ({
        ...state,
        loginSession: createDefaultBilibiliSamplerState().loginSession,
        error: null
      }));
      setSamplerMessage("已退出 B 站登录");
    } catch (err) {
      setSamplerFailure(err instanceof Error ? err.message : "退出 B 站登录失败");
    } finally {
      setSamplerPendingAction(null);
    }
  }

  async function onSamplerParseLink() {
    const sampler = requireSamplerBridge();
    if (!sampler) {
      return;
    }
    const link = samplerLink.trim();
    if (!link) {
      setSamplerFailure("请先粘贴 B 站链接");
      return;
    }
    setSamplerPendingAction("parse");
    setSamplerMessage(null);
    setSamplerState((state) => ({ ...state, error: null }));
    try {
      const response = await sampler.parseLink(link);
      if (!response.success || !response.data) {
        throw new Error(response.error ?? "解析 B 站链接失败");
      }
      const parsedLink = response.data;
      setSamplerState((state) => ({
        ...state,
        parsedLink,
        selection: { itemId: parsedLink.selectedItemId, qn: null },
        audioOptionSummary: null,
        taskStage: "idle",
        error: null
      }));
      setSamplerMediaOptions(null);
      setSamplerVideoPreview(null);
      setSamplerVideoPreviewError(null);
      setSamplerVideoDuration(0);
      setSamplerVideoCurrentTime(0);
      setSamplerVideoWaveformPeaks([]);
      setSamplerVideoWaveformStatus("idle");

      const audioResponse = await sampler.loadAudioOptions(parsedLink.kind, parsedLink.selectedItemId);
      if (!audioResponse.success || !audioResponse.data) {
        throw new Error(audioResponse.error ?? "加载音频流失败");
      }
      setSamplerState((state) => ({
        ...state,
        selection: { itemId: audioResponse.data!.itemId, qn: audioResponse.data!.selectedVideo?.qn ?? null },
        audioOptionSummary: audioResponse.data!.summary,
        taskStage: "idle",
        error: null
      }));
      setSamplerMediaOptions(audioResponse.data);
      setSamplerMessage(audioResponse.data.summary.hasAudio ? "音频流已就绪" : audioResponse.data.summary.disabledReason ?? "没有可用音频流");
    } catch (err) {
      setSamplerFailure(err instanceof Error ? err.message : "解析 B 站链接失败");
    } finally {
      setSamplerPendingAction(null);
    }
  }

  async function onSamplerSelectItem(itemId: string) {
    const sampler = requireSamplerBridge();
    if (!sampler || !samplerState.parsedLink) {
      return;
    }
    setSamplerPendingAction("load-audio");
    setSamplerMessage(null);
    setSamplerState((state) => ({
      ...state,
      selection: { itemId, qn: null },
      audioOptionSummary: null,
      error: null
    }));
    setSamplerMediaOptions(null);
    try {
      const response = await sampler.loadAudioOptions(samplerState.parsedLink.kind, itemId);
      if (!response.success || !response.data) {
        throw new Error(response.error ?? "加载音频流失败");
      }
      setSamplerState((state) => ({
        ...state,
        selection: { itemId: response.data!.itemId, qn: response.data!.selectedVideo?.qn ?? null },
        audioOptionSummary: response.data!.summary,
        taskStage: "idle",
        error: null
      }));
      setSamplerMediaOptions(response.data);
      setSamplerMessage(response.data.summary.hasAudio ? "音频流已就绪" : response.data.summary.disabledReason ?? "没有可用音频流");
    } catch (err) {
      setSamplerFailure(err instanceof Error ? err.message : "加载音频流失败");
    } finally {
      setSamplerPendingAction(null);
    }
  }

  async function onSamplerExtractAndSave() {
    const sampler = requireSamplerBridge();
    if (!sampler) {
      return;
    }
    if (samplerClipError) {
      return;
    }
    if (!samplerState.parsedLink || !samplerSelectedItem || !samplerState.audioOptionSummary?.hasAudio) {
      setSamplerFailure("请先解析链接并选择可用音频流");
      return;
    }

    const voiceName = samplerName.trim() || samplerDefaultName;
    setSamplerPendingAction("extract");
    setSamplerMessage(null);
    setSamplerState((state) => ({ ...state, error: null }));
    try {
      const response = await sampler.extractSample({
        startSeconds: samplerStartValue,
        endSeconds: samplerEndValue,
        sampleName: voiceName
      });
      if (!response.success || !response.data) {
        throw new Error(response.error ?? "取样失败");
      }

      const voice = await createVoice({
        name: voiceName,
        reference_audio: response.data.audioPath,
        reference_text: samplerReferenceText.trim() || undefined,
        authorization_status: "source_bilibili_authorized",
        source_type: "bilibili",
        source_url: samplerLink.trim() || undefined
      });
      const preset = createImportedVoicePreset(voice);
      if (!preset) {
        throw new Error("取样音频已生成，但音色库没有返回参考音频路径");
      }
      setCustomVoices((voices) => [...voices.filter((item) => item.id !== preset.id), preset]);
      selectedVoiceRef.current = preset.id;
      setSelectedVoice(preset.id);
      if (samplerReferenceText.trim()) {
        setReferenceText(samplerReferenceText.trim());
      } else if (preset.referenceText) {
        setReferenceText(preset.referenceText);
      }
      setVoiceMessage(`已从 B 站取样：${preset.name}`);
      setSamplerMessage(`已加入音色库：${preset.name}，${formatDuration(response.data.durationSeconds)}`);
      setSamplerOpen(false);
      void loadVoices();
      if (!samplerReferenceText.trim()) {
        startAutomaticVoiceRecognition(voice);
      }
    } catch (err) {
      setSamplerFailure(err instanceof Error ? err.message : "取样失败");
    } finally {
      setSamplerPendingAction(null);
    }
  }

  async function onMediaSamplerCreateVoice(input: MediaSamplerVoiceSample) {
    const sourceType = input.sourceType ?? "bilibili";
    if (input.targetVoiceId) {
      const appended = await createVoiceReference(input.targetVoiceId, {
        name: input.referenceName?.trim() || "采样片段",
        reference_audio: input.audioPath,
        reference_text: null,
        source_type: sourceType
      });
      const newReference = appended.references[appended.references.length - 1];
      const finalVoice = newReference
        ? await activateVoiceReference(appended.id, newReference.id)
        : appended;
      mergeManagedVoice(finalVoice, true);
      selectedVoiceRef.current = finalVoice.id;
      setSelectedVoice(finalVoice.id);
      setReferenceText(finalVoice.reference_text ?? "");
      setVoiceMessage(`已将采样片段追加至角色「${finalVoice.name}」并设为当前参考`);
      void loadVoices();
      startAutomaticVoiceRecognition(finalVoice, newReference?.id);
      return finalVoice.name;
    }

    const voice = await createVoice({
      name: input.name,
      reference_audio: input.audioPath,
      reference_name: input.referenceName?.trim() || "主参考",
      authorization_status: sourceType === "bilibili" ? "source_bilibili_authorized" : "authorized",
      source_type: sourceType
    });
    const preset = createImportedVoicePreset(voice);
    if (!preset) {
      throw new Error("片段已提取，但音色库没有返回可用的参考音频");
    }
    setCustomVoices((voices) => [...voices.filter((item) => item.id !== preset.id), preset]);
    selectedVoiceRef.current = preset.id;
    setSelectedVoice(preset.id);
    setReferenceText(preset.referenceText ?? "");
    setVoiceMessage(`已从本地媒体片段加入音色库：${preset.name}`);
    void loadVoices();
    startAutomaticVoiceRecognition(voice);
    return preset.name;
  }

  async function onSamplerSelectVideoQuality(qn: number) {
    const sampler = requireSamplerBridge();
    const parsedLink = samplerState.parsedLink;
    const itemId = samplerState.selection.itemId;
    if (!sampler || !parsedLink || !itemId || !Number.isFinite(qn) || qn <= 0) {
      return;
    }
    setSamplerPendingAction("load-quality");
    setSamplerMessage(null);
    setSamplerState((state) => ({ ...state, error: null }));
    try {
      const response = await sampler.loadAudioOptions(parsedLink.kind, itemId, qn);
      if (!response.success || !response.data) {
        throw new Error(response.error ?? "切换视频清晰度失败");
      }
      const { selectedVideo } = response.data;
      setSamplerState((state) => ({
        ...state,
        selection: { itemId: response.data!.itemId, qn: selectedVideo?.qn ?? null },
        audioOptionSummary: response.data!.summary,
        taskStage: "idle",
        error: null
      }));
      setSamplerMediaOptions(response.data);
      if (selectedVideo?.fellBack) {
        const requestedLabel = response.data.qnOptions.find((option) => option.qn === qn)?.label ?? `${qn}P`;
        setSamplerMessage(`请求 ${requestedLabel}，B 站实际返回 ${formatSamplerVideoQuality(selectedVideo)}`);
      } else if (selectedVideo) {
        setSamplerMessage(`视频清晰度已切换：${formatSamplerVideoQuality(selectedVideo)}`);
      }
    } catch (err) {
      setSamplerFailure(err instanceof Error ? err.message : "切换视频清晰度失败");
    } finally {
      setSamplerPendingAction(null);
    }
  }

  async function onSamplerDownloadVideo() {
    const sampler = requireSamplerBridge();
    if (!sampler) {
      return;
    }
    if (!samplerState.parsedLink || !samplerSelectedItem || !samplerState.audioOptionSummary?.hasAudio || !samplerState.audioOptionSummary.hasVideo) {
      setSamplerFailure("请先解析链接并选择同时含音频和视频的条目");
      return;
    }

    setSamplerPendingAction("download-video");
    setSamplerMessage(null);
    setSamplerState((state) => ({ ...state, error: null }));
    try {
      const response = await sampler.downloadVideo({ fileName: samplerDefaultName });
      if (!response.success || !response.data) {
        throw new Error(response.error ?? "下载 MP4 失败");
      }
      setSamplerVideoPreview(response.data);
      setSamplerVideoPreviewError(response.data.previewUrl ? null : "当前桌面运行时不支持软件内视频预览，请重启软件后重试。");
      const quality = response.data.videoQuality ? `（${formatSamplerVideoQuality(response.data.videoQuality)}）` : "";
      setSamplerMessage(`MP4 已保存${quality}：${response.data.videoPath}`);
    } catch (err) {
      setSamplerFailure(err instanceof Error ? err.message : "下载 MP4 失败");
    } finally {
      setSamplerPendingAction(null);
    }
  }

  async function onSamplerOpenDownloadedVideo() {
    const videoPath = samplerVideoPreview?.videoPath;
    if (!videoPath || !window.desktopFiles?.openPath) {
      setSamplerVideoPreviewError("请在桌面软件中打开本地视频文件");
      return;
    }
    try {
      const errorMessage = await window.desktopFiles.openPath(videoPath);
      if (errorMessage) {
        throw new Error(errorMessage);
      }
    } catch (err) {
      setSamplerVideoPreviewError(err instanceof Error ? err.message : "打开本地视频失败");
    }
  }

  async function onSamplerRevealDownloadedVideo() {
    const videoPath = samplerVideoPreview?.videoPath;
    if (!videoPath || !window.desktopFiles?.revealInFolder) {
      setSamplerVideoPreviewError("请在桌面软件中定位本地视频文件");
      return;
    }
    try {
      await window.desktopFiles.revealInFolder(videoPath);
    } catch (err) {
      setSamplerVideoPreviewError(err instanceof Error ? err.message : "定位本地视频失败");
    }
  }

  function onSamplerVideoMetadataLoaded(durationSeconds: number) {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      setSamplerVideoPreviewError("无法读取视频总时长，暂时不能使用波形选区。");
      return;
    }
    setSamplerVideoDuration(durationSeconds);
    setSamplerVideoCurrentTime(0);
    setSamplerStartSeconds((value) => {
      const parsed = parseOptionalSeconds(value);
      return parsed === null ? "0.0" : formatSamplerClipSeconds(Math.min(Math.max(0, parsed), durationSeconds));
    });
    setSamplerEndSeconds((value) => {
      const parsed = parseOptionalSeconds(value);
      return parsed === null ? formatSamplerClipSeconds(durationSeconds) : formatSamplerClipSeconds(Math.min(Math.max(0, parsed), durationSeconds));
    });
  }

  function seekSamplerVideoPreview(ratio: number) {
    const video = samplerVideoPreviewRef.current;
    const duration = samplerVideoDuration || video?.duration || 0;
    if (!video || !Number.isFinite(duration) || duration <= 0) {
      return;
    }
    const nextTime = clampWaveformRatio(ratio, 0) * duration;
    video.currentTime = nextTime;
    setSamplerVideoCurrentTime(nextTime);
    void video.play().catch(() => undefined);
  }

  function updateSamplerVideoSelection(boundary: "start" | "end", ratio: number) {
    if (!Number.isFinite(samplerVideoDuration) || samplerVideoDuration <= 0) {
      return;
    }
    const minimumClip = Math.min(SAMPLER_MIN_CLIP_SECONDS, samplerVideoDuration);
    const requested = clampWaveformRatio(ratio, 0) * samplerVideoDuration;
    const currentStart = samplerSelectionStartSeconds;
    const currentEnd = samplerSelectionEndSeconds;
    const nextStart = boundary === "start"
      ? Math.min(Math.max(0, requested), Math.max(0, currentEnd - minimumClip))
      : currentStart;
    const nextEnd = boundary === "end"
      ? Math.max(Math.min(samplerVideoDuration, requested), Math.min(samplerVideoDuration, currentStart + minimumClip))
      : currentEnd;
    setSamplerStartSeconds(formatSamplerClipSeconds(nextStart));
    setSamplerEndSeconds(formatSamplerClipSeconds(nextEnd));
  }

  function moveSamplerVideoSelection(startRatio: number, endRatio: number) {
    if (!Number.isFinite(samplerVideoDuration) || samplerVideoDuration <= 0) {
      return;
    }
    const startSeconds = clampWaveformRatio(startRatio, 0) * samplerVideoDuration;
    const endSeconds = clampWaveformRatio(endRatio, 1) * samplerVideoDuration;
    setSamplerStartSeconds(formatSamplerClipSeconds(Math.min(startSeconds, endSeconds)));
    setSamplerEndSeconds(formatSamplerClipSeconds(Math.max(startSeconds, endSeconds)));
  }

  async function onSamplerCancel() {
    if (!samplerExtracting) {
      samplerVideoPreviewRef.current?.pause();
      setSamplerOpen(false);
      return;
    }
    const sampler = requireSamplerBridge();
    if (!sampler) {
      return;
    }
    setSamplerPendingAction("cancel-extract");
    try {
      const response = await sampler.cancelExtract();
      if (!response.success) {
        throw new Error(response.error ?? "取消取样失败");
      }
      setSamplerMessage("已请求取消取样");
    } catch (err) {
      setSamplerFailure(err instanceof Error ? err.message : "取消取样失败");
    } finally {
      setSamplerPendingAction(null);
    }
  }

  async function onImportVoice() {
    if (!window.desktopFiles?.selectReferenceAudio) {
      setError("请在桌面软件中导入参考音频");
      return;
    }
    setVoiceImporting(true);
    setVoiceMessage(null);
    setError(null);
    try {
      const audioPath = await window.desktopFiles.selectReferenceAudio();
      if (!audioPath) {
        return;
      }
      await openReferenceAudioEditor(audioPath, { kind: "create" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "导入音色失败");
    } finally {
      setVoiceImporting(false);
    }
  }

  function generatedVoiceLibraryRoleName(source: VoiceLibrarySaveSource | null) {
    if (!source) {
      return "本地生成音色";
    }
    return createGeneratedVoiceName(source.modelName, source.sourceVoiceName);
  }

  function generatedVoiceLibraryReferenceName(source: VoiceLibrarySaveSource | null) {
    if (!source) {
      return "生成参考片段";
    }
    return createGeneratedReferenceName(source.modelName);
  }

  function openVoiceLibrarySaveDialog(source: VoiceLibrarySaveSource) {
    const selectedRole = appendableVoiceRoles.find((voice) => voice.id === selectedVoice);
    const defaultRole = selectedRole ?? appendableVoiceRoles[0];
    const mode: ResultVoiceSaveMode = defaultRole ? "append" : "create";
    setVoiceLibrarySaveSource(source);
    setResultVoiceSaveMode(mode);
    setResultVoiceSaveTargetId(defaultRole?.id ?? "");
    setResultVoiceSaveName(mode === "append" ? generatedVoiceLibraryReferenceName(source) : generatedVoiceLibraryRoleName(source));
    setResultVoiceSaveError(null);
    setResultVoiceSaveOpen(true);
  }

  function openResultVoiceSaveDialog() {
    if (!result || resultSavedToVoiceLibrary) {
      return;
    }
    openVoiceLibrarySaveDialog({
      kind: "result",
      filePath: result.file_path,
      referenceText: resultReferenceText || input.trim() || undefined,
      modelName: resultModelName || selectedModelInfo?.display_name || result.model,
      sourceVoiceName: resultVoiceName || selectedVoiceInfo.name,
      displayName: getFileBaseName(result.file_path),
      durationSeconds: result.duration_seconds,
      authorizationStatus: "generated_local",
      sourceType: "generated"
    });
  }

  function closeVoiceLibrarySaveDialog() {
    if (voiceSaving) {
      return;
    }
    setResultVoiceSaveOpen(false);
    setVoiceLibrarySaveSource(null);
    setResultVoiceSaveError(null);
  }

  function selectResultVoiceSaveMode(mode: ResultVoiceSaveMode) {
    setResultVoiceSaveMode(mode);
    setResultVoiceSaveName(mode === "append" ? generatedVoiceLibraryReferenceName(voiceLibrarySaveSource) : generatedVoiceLibraryRoleName(voiceLibrarySaveSource));
    setResultVoiceSaveError(null);
  }

  async function onSaveResultToVoiceLibrary() {
    const source = voiceLibrarySaveSource;
    if (!source || (source.kind === "result" && resultSavedToVoiceLibrary)) {
      return;
    }
    if (!resultVoiceSaveName.trim()) {
      setResultVoiceSaveError(resultVoiceSaveMode === "append" ? "请填写参考片段名称。" : "请填写角色名称。");
      return;
    }
    const targetRole = appendableVoiceRoles.find((voice) => voice.id === resultVoiceSaveTargetId);
    if (resultVoiceSaveMode === "append" && !targetRole) {
      setResultVoiceSaveError("请选择要加入的已有角色。");
      return;
    }
    setVoiceSaving(true);
    setVoiceMessage(null);
    setError(null);
    setResultVoiceSaveError(null);
    try {
      const referenceText = source.referenceText;
      if (resultVoiceSaveMode === "append" && targetRole) {
        const voice = await createVoiceReference(targetRole.id, {
          name: resultVoiceSaveName.trim(),
          reference_audio: source.filePath,
          reference_text: referenceText,
          source_type: source.sourceType
        });
        const preset = createImportedVoicePreset(voice);
        if (preset) {
          setCustomVoices((voices) => [...voices.filter((item) => item.id !== preset.id), preset]);
        }
        const appendedReference = voice.references[voice.references.length - 1];
        if (source.kind === "result") {
          setSavedVoicePath(source.filePath);
        } else {
          setAudioLibraryMessage(`${source.displayName} 已作为参考片段加入角色「${targetRole.name}」。`);
        }
        setVoiceMessage(`已作为参考片段加入角色「${targetRole.name}」，当前参考未改变。`);
        if (!referenceText && appendedReference) {
          startAutomaticVoiceRecognition(voice, appendedReference.id);
        }
      } else {
        const voice = await createVoice({
          name: resultVoiceSaveName.trim(),
          reference_audio: source.filePath,
          reference_text: referenceText,
          authorization_status: source.authorizationStatus,
          source_type: source.sourceType
        });
        const preset = createImportedVoicePreset(voice);
        if (preset) {
          setCustomVoices((voices) => [...voices.filter((item) => item.id !== preset.id), preset]);
          setSelectedVoice(preset.id);
          if (preset.referenceText) {
            setReferenceText(preset.referenceText);
          }
          if (source.kind === "result") {
            setSavedVoicePath(source.filePath);
          } else {
            setAudioLibraryMessage(`${source.displayName} 已创建为角色「${preset.name}」。`);
          }
          setVoiceMessage(`已创建角色：${preset.name}`);
          if (!referenceText) {
            startAutomaticVoiceRecognition(voice);
          }
        }
      }
      setResultVoiceSaveOpen(false);
      setVoiceLibrarySaveSource(null);
    } catch (err) {
      setResultVoiceSaveError(err instanceof Error ? err.message : "加入音色库失败");
    } finally {
      setVoiceSaving(false);
    }
  }

  function openSettings(initialSection: SettingsSection = "common") {
    setSettingsDraft(createSettingsDraft(appSettings));
    settingsNavigationTargetRef.current = null;
    setSettingsSection(initialSection);
    void loadStorageInfo();
    void loadAppSettings();
    void loadGlobalLlmSettings();
    setSettingsError(null);
    setSettingsMessage(null);
    setStorageError(null);
    setStorageMessage(null);
    void loadModelInstances();
    setSettingsOpen(true);
  }

  async function closeSettings(): Promise<boolean> {
    if (settingsSaving || settingsMigrationAction) {
      return false;
    }
    if (settingsDirty || globalLlmDirty) {
      const confirmed = await requestConfirmation({
        title: "放弃未保存修改？",
        message: "设置中心里还有未保存的修改，关闭后这些修改会丢失。",
        confirmLabel: "放弃修改",
        tone: "danger"
      });
      if (!confirmed) {
        return false;
      }
      setSettingsDraft(createSettingsDraft(appSettings));
      setGlobalLlmSettings(savedGlobalLlmSettings);
    }
    setSettingsOpen(false);
    return true;
  }

  function restoreSettingsDraft() {
    setSettingsDraft(createSettingsDraft(appSettings));
    setGlobalLlmSettings(savedGlobalLlmSettings);
    setGlobalLlmError(null);
    setGlobalLlmMessage(null);
    setSettingsError(null);
    setSettingsMessage("已还原上次保存的设置。");
  }

  function navigateSettingsSection(section: SettingsSection, targetSelector?: string) {
    settingsNavigationTargetRef.current = targetSelector ?? null;
    setSettingsSection(section);
    setSettingsNavigationRequest((current) => current + 1);
  }

  async function onSaveGlobalLlmSettings() {
    const bridge = window.desktopLlmSettings;
    if (!bridge) {
      setGlobalLlmError("请在桌面软件中保存全局 LLM 配置。");
      return;
    }
    if (!globalLlmSettings.baseUrl.trim() || !globalLlmSettings.model.trim()) {
      setGlobalLlmError("LLM 地址和模型名不能为空。");
      return;
    }
    setGlobalLlmSaving(true);
    setGlobalLlmError(null);
    setGlobalLlmMessage(null);
    try {
      const saved = { ...globalLlmSettings, baseUrl: globalLlmSettings.baseUrl.trim(), model: globalLlmSettings.model.trim() };
      await bridge.save(saved);
      setGlobalLlmSettings(saved);
      setSavedGlobalLlmSettings(saved);
      setGlobalLlmMessage("全局 LLM 配置已保存；实时语音会话会自动复用。");
      window.dispatchEvent(new Event("opentts:llm-settings-changed"));
    } catch (err) {
      setGlobalLlmError(err instanceof Error ? err.message : "保存全局 LLM 配置失败");
    } finally {
      setGlobalLlmSaving(false);
    }
  }

  async function onTestGlobalLlm() {
    if (!globalLlmSettings.baseUrl.trim() || !globalLlmSettings.model.trim()) {
      setGlobalLlmError("请先填写 LLM 地址和模型名。");
      return;
    }
    setGlobalLlmTesting(true);
    setGlobalLlmError(null);
    setGlobalLlmMessage(null);
    try {
      const result = await testLlmConnection(globalLlmSettings);
      const ttftPart = typeof result.ttft_ms === "number" ? ` · 首字 ${Math.round(result.ttft_ms)}ms` : "";
      const slowHint = result.slow_for_realtime
        ? "（响应偏慢，适合文案润色，实时语音对话建议换更快模型或本地 Ollama）"
        : "";
      setGlobalLlmMessage(`连接成功：${result.model}${ttftPart} · ${result.reply}${slowHint}`);
    } catch (err) {
      setGlobalLlmError(err instanceof Error ? err.message : "LLM 连接测试失败");
    } finally {
      setGlobalLlmTesting(false);
    }
  }

  async function onPolishControlPrompt() {
    const keywords = controlPrompt.trim();
    if (!keywords) {
      setPromptPolishError("先在提示词框输入几个关键词，例如“温柔 少女 轻声”。");
      setPromptPolishResult(null);
      return;
    }
    if (!globalLlmSettings.baseUrl.trim() || !globalLlmSettings.model.trim()) {
      setPromptPolishError("请先在设置 → 全局 LLM 中填写接口地址和模型名。");
      setPromptPolishResult(null);
      return;
    }
    setPromptPolishBusy(true);
    setPromptPolishError(null);
    try {
      const polished = await polishVoicePrompt(globalLlmSettings, keywords, {
        modelName: selectedModelInfo?.display_name ?? selectedModel,
        mode: cloneMode
      });
      setPromptPolishResult(polished);
    } catch (err) {
      setPromptPolishError(err instanceof Error ? err.message : "AI 润色失败");
      setPromptPolishResult(null);
    } finally {
      setPromptPolishBusy(false);
    }
  }

  async function onRewriteScript() {
    const source = input.trim();
    if (!source) {
      setScriptRewriteError("先在文本框输入一段内容。");
      setScriptRewriteResult(null);
      return;
    }
    if (!globalLlmSettings.baseUrl.trim() || !globalLlmSettings.model.trim()) {
      setScriptRewriteError("请先在设置 → 全局 LLM 中填写接口地址和模型名。");
      setScriptRewriteResult(null);
      return;
    }
    setScriptRewriteBusy(true);
    setScriptRewriteError(null);
    try {
      const rewritten = await transformLlmText(globalLlmSettings, source, "rewrite_script", {
        style: "自然、顺口、适合直接朗读；保留原文事实，不要添加 Markdown"
      });
      setScriptRewriteResult(rewritten);
    } catch (err) {
      setScriptRewriteError(err instanceof Error ? err.message : "配音稿改写失败");
      setScriptRewriteResult(null);
    } finally {
      setScriptRewriteBusy(false);
    }
  }

  async function onSaveSettings() {
    if (!settingsDirty && globalLlmDirty) {
      await onSaveGlobalLlmSettings();
      return;
    }

    if (!settingsDraft.api_host.trim()) {
      setSettingsError("监听地址不能为空");
      return;
    }

    const apiPort = Number(settingsDraft.api_port);
    if (!Number.isInteger(apiPort) || apiPort < 1024 || apiPort > 65535) {
      setSettingsError("端口需要是 1024–65535 之间的整数");
      return;
    }

    const idleTimeouts = [
      Number(settingsDraft.indextts2_idle_timeout_seconds),
      Number(settingsDraft.local_api_idle_timeout_seconds)
    ];
    if (idleTimeouts.some((seconds) => !Number.isFinite(seconds) || seconds < 30 || seconds > 86400)) {
      setSettingsError("空闲释放时间需要在 30–86400 秒之间");
      return;
    }

    setSettingsSaving(true);
    setSettingsError(null);
    setSettingsMessage(null);
    try {
      const savedSettings = await saveAppSettings({
        api_host: settingsDraft.api_host.trim(),
        api_port: apiPort,
        indextts2_idle_timeout_seconds: idleTimeouts[0],
        local_api_idle_timeout_seconds: idleTimeouts[1],
        asr_backend: settingsDraft.asr_backend,
        audio_enhancement_device: settingsDraft.audio_enhancement_device,
        audio_separation_device: settingsDraft.audio_separation_device,
        default_model_id: settingsDraft.default_model_id,
        prewarm_default_model_on_startup: settingsDraft.prewarm_default_model_on_startup
      });
      setAppSettings(savedSettings);
      setSettingsDraft(createSettingsDraft(savedSettings));
      if (localModels.some((model) => model.id === savedSettings.default_model_id)) {
        setSelectedModel(savedSettings.default_model_id);
      }
      if (globalLlmDirty) {
        await onSaveGlobalLlmSettings();
      }
      setSettingsMessage(globalLlmDirty ? "常规设置与 AI 文本助手配置均已保存" : "设置已保存");
      void loadSystemStatus();
      void loadModelInstances();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSettingsSaving(false);
    }
  }

  async function onExportSettingsBackup() {
    if (!window.desktopFiles?.saveSettingsBackup) {
      setSettingsError("请在桌面软件中导出设置备份");
      return;
    }

    setSettingsMigrationAction("export");
    setSettingsError(null);
    setSettingsMessage(null);
    try {
      const backup = await exportSettingsBackup();
      const savedPath = await window.desktopFiles.saveSettingsBackup(JSON.stringify(backup, null, 2));
      if (savedPath) {
        setSettingsMessage(`设置备份已保存到：${savedPath}`);
      }
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : "导出设置备份失败");
    } finally {
      setSettingsMigrationAction(null);
    }
  }

  async function onImportSettingsBackup() {
    if (!window.desktopFiles?.selectSettingsBackup) {
      setSettingsError("请在桌面软件中导入设置备份");
      return;
    }

    setSettingsMigrationAction("import");
    setSettingsError(null);
    setSettingsMessage(null);
    try {
      const selectedBackup = await window.desktopFiles.selectSettingsBackup();
      if (!selectedBackup) {
        return;
      }
      let backup: SettingsBackup;
      try {
        backup = JSON.parse(selectedBackup.content) as SettingsBackup;
      } catch {
        throw new Error("所选文件不是有效的 JSON 设置备份");
      }
      const importedSettings = await importSettingsBackup(backup);
      setAppSettings(importedSettings);
      setSettingsDraft(createSettingsDraft(importedSettings));
      await Promise.all([loadModelInstances(), loadSystemStatus()]);
      setSettingsMessage(`已导入设置备份：${selectedBackup.path}。如修改了 API 地址或端口，请重启软件。`);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : "导入设置备份失败");
    } finally {
      setSettingsMigrationAction(null);
    }
  }

  async function openModelDirectory(directory: ModelDirectory) {
    if (!window.desktopFiles?.openPath) {
      setSettingsError("当前预览环境不支持打开目录");
      return;
    }
    setSettingsError(null);
    try {
      const resultMessage = await window.desktopFiles.openPath(directory.path);
      if (resultMessage) {
        setSettingsError(resultMessage);
      }
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : "无法打开目录");
    }
  }

  async function onCheckModelInstance(instance: ModelInstanceProfile) {
    setCheckingModelId(instance.model_id);
    setSettingsError(null);
    try {
      const result = await checkModelInstance(instance.model_id);
      setModelHealthResults((results) => ({ ...results, [instance.model_id]: result }));
      await loadModelInstances();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : "检查模型失败");
    } finally {
      setCheckingModelId(null);
    }
  }

  async function onToggleModelInstance(instance: ModelInstanceProfile) {
    setSettingsError(null);
    try {
      const updated = await updateModelInstance(instance.model_id, { enabled: !instance.enabled });
      setModelInstances((items) => items.map((item) => (item.model_id === updated.model_id ? updated : item)));
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : "切换模型状态失败");
    }
  }

  function selectModel(modelId: string) {
    selectedModelRef.current = modelId;
    setSelectedModel(modelId);
  }

  function applyRuntimeWorkerUpdate(
    modelId: string,
    worker: WorkerStatus,
    releasedModels?: string[]
  ) {
    setSystemStatus((current) => {
      if (!current) return current;
      const nextWorkers: Record<string, WorkerStatus> = { ...current.workers, [modelId]: worker };
      for (const releasedId of releasedModels ?? []) {
        const previous = nextWorkers[releasedId];
        if (previous) {
          nextWorkers[releasedId] = {
            ...previous,
            loaded: false,
            managed: false,
            state: "released",
            can_stop: false,
            active_requests: 0
          };
        }
      }
      return { ...current, workers: nextWorkers as SystemStatus["workers"] };
    });
  }

  async function runModelWarmup(modelId: string) {
    const warmupEpoch = ++modelWarmupEpochRef.current;
    if (modelId === "doubao-web") {
      pendingModelWarmupRef.current = null;
      setModelWarmupState(null);
      return;
    }
    if (isRealtimeWorkspace && isRealtimeExclusiveTtsModel(modelId)) {
      pendingModelWarmupRef.current = null;
      return;
    }
    const model = models.find((candidate) => candidate.id === modelId);
    const instance = modelInstances.find((candidate) => candidate.model_id === modelId);
    const displayName = model?.display_name ?? instance?.display_name ?? modelId;
    if (!instance || !isModelInstanceUsable(instance)) {
      pendingModelWarmupRef.current = null;
      setModelWarmupState({
        modelId,
        status: "failed",
        message: `${displayName} 尚未配置可用模型实例，已跳过预热。`
      });
      return;
    }
    pendingModelWarmupRef.current = null;
    setModelWarmupState({ modelId, status: "warming", message: `${displayName} 正在加载到显存…` });
    try {
      const result = await startModelRuntime(modelId);
      if (warmupEpoch !== modelWarmupEpochRef.current) return;
      applyRuntimeWorkerUpdate(modelId, result.worker, result.released_models);
      const releasedNames = (result.released_models ?? [])
        .map((id) => models.find((candidate) => candidate.id === id)?.display_name ?? id)
        .join("、");
      setModelWarmupState({
        modelId,
        status: "ready",
        message: releasedNames
          ? `${displayName} 已就绪（已释放 ${releasedNames} 显存），可直接生成。`
          : `${displayName} 已热驻留显存，可直接开始生成。`
      });
      await loadSystemStatus();
    } catch (err) {
      if (warmupEpoch !== modelWarmupEpochRef.current) return;
      setModelWarmupState({
        modelId,
        status: "failed",
        message: err instanceof Error ? `预热失败：${err.message}` : `${displayName} 预热失败。`
      });
    }
  }

  function queueModelWarmup(modelId: string) {
    if (modelId === "doubao-web") {
      pendingModelWarmupRef.current = null;
      setModelWarmupState(null);
      return;
    }
    if (isRealtimeWorkspace && isRealtimeExclusiveTtsModel(modelId)) {
      pendingModelWarmupRef.current = null;
      return;
    }
    const displayName = models.find((candidate) => candidate.id === modelId)?.display_name ?? modelId;
    pendingModelWarmupRef.current = modelId;
    if (voiceRecognitionRequestsRef.current.size > 0) {
      setModelWarmupState({
        modelId,
        status: "waiting",
        message: `正在识别参考音频，完成后将自动预热 ${displayName}。`
      });
      return;
    }
    void runModelWarmup(modelId);
  }

  async function onStartModelRuntime(instance: ModelInstanceProfile) {
    const warmupEpoch = ++modelWarmupEpochRef.current;
    pendingModelWarmupRef.current = null;
    setRuntimeActionModelId(instance.model_id);
    setSettingsError(null);
    setSettingsMessage(null);
    setModelWarmupState({
      modelId: instance.model_id,
      status: "warming",
      message: `${instance.display_name} 正在加载到显存…`
    });
    try {
      const result = await startModelRuntime(instance.model_id);
      const releasedNames = (result.released_models ?? [])
        .map((modelId) => models.find((model) => model.id === modelId)?.display_name ?? modelId)
        .join("、");
      setSettingsMessage(
        releasedNames
          ? `${instance.display_name} 已完成预热，并释放了 ${releasedNames} 的显存。`
          : `${instance.display_name} 已完成预热，可以直接开始生成。`
      );
      applyRuntimeWorkerUpdate(instance.model_id, result.worker, result.released_models);
      if (warmupEpoch === modelWarmupEpochRef.current) {
        setModelWarmupState({
          modelId: instance.model_id,
          status: "ready",
          message: releasedNames
            ? `${instance.display_name} 已就绪（已释放 ${releasedNames} 显存），可直接生成。`
            : `${instance.display_name} 已热驻留显存，可直接开始生成。`
        });
      }
      await loadSystemStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "启动模型运行时失败";
      setSettingsError(msg);
      if (warmupEpoch === modelWarmupEpochRef.current) {
        setModelWarmupState({
          modelId: instance.model_id,
          status: "failed",
          message: `预热失败：${msg}`
        });
      }
    } finally {
      setRuntimeActionModelId(null);
    }
  }

  async function onStopModelRuntime(instance: ModelInstanceProfile) {
    setRuntimeActionModelId(instance.model_id);
    setSettingsError(null);
    setSettingsMessage(null);
    try {
      const result = await stopModelRuntime(instance.model_id);
      setSettingsMessage(
        result.released
          ? `${instance.display_name} 已停止，显存会在进程退出后释放。`
          : `${instance.display_name} 当前没有由本软件托管的运行时。`
      );
      applyRuntimeWorkerUpdate(instance.model_id, result.worker);
      if (result.released) {
        setModelWarmupState((current) => (current?.modelId === instance.model_id ? null : current));
      }
      await loadSystemStatus();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : "释放模型运行时失败");
    } finally {
      setRuntimeActionModelId(null);
    }
  }

  function requestModelSwitch(targetModelId: string) {
    if (isRealtimeWorkspace) {
      return;
    }
    if (targetModelId === selectedModel) {
      return;
    }
    if (modelSwitchLocked) {
      return;
    }
    const workers = systemStatus?.workers;
    const loadedModelIds = workers
      ? (["indextts2", "voxcpm2", "breeze_tts2"] as const).filter(
          (modelId) => modelId !== targetModelId && workers[modelId]?.loaded
        )
      : [];
    // Every manual model change takes the same confirmation path.  Before this
    // point a dialog appeared only when a monitoring snapshot happened to show
    // another resident worker, while an equally consequential preheat could
    // start without any explanation.
    setPendingModelSwitch({ targetModelId, loadedModelIds });
  }

  function confirmModelSwitch() {
    if (!pendingModelSwitch || modelSwitchLocked || isRealtimeWorkspace) {
      setPendingModelSwitch(null);
      return;
    }
    const { targetModelId, loadedModelIds } = pendingModelSwitch;
    selectModel(targetModelId);
    setPendingModelSwitch(null);

    if (targetModelId === "doubao-web") {
      modelWarmupEpochRef.current += 1;
      pendingModelWarmupRef.current = null;
      setModelWarmupState(null);
      return;
    }

    const targetInstance = modelInstances.find((candidate) => candidate.model_id === targetModelId);
    const targetDisplayName = models.find((candidate) => candidate.id === targetModelId)?.display_name ?? targetModelId;
    if (!targetInstance || !isModelInstanceUsable(targetInstance)) {
      modelWarmupEpochRef.current += 1;
      pendingModelWarmupRef.current = null;
      setModelWarmupState({
        modelId: targetModelId,
        status: "failed",
        message: `${targetDisplayName} 尚未配置可用模型实例，已跳过预热。`
      });
      return;
    }

    const targetWorker = systemStatus?.workers?.[targetModelId as keyof SystemStatus["workers"]];
    if (targetWorker?.loaded && loadedModelIds.length === 0) {
      modelWarmupEpochRef.current += 1;
      pendingModelWarmupRef.current = null;
      setModelWarmupState({
        modelId: targetModelId,
        status: "ready",
        message: `${targetDisplayName} 已热驻留显存，可直接开始生成。`
      });
      return;
    }

    queueModelWarmup(targetModelId);
  }

  function createCurrentSpeechOptions(): GenerateSpeechOptions {
    const trimmedPrompt = showControlPrompt ? controlPrompt.trim() : "";
    const sendVoicePrompt = isBreezeModel && cloneMode === "音色设计" && trimmedPrompt.length > 0;
    return {
      voice: supportsRequestCapability(selectedModelInfo, "voice") && hasSelectedVoice ? selectedVoice : undefined,
      voicePrompt: sendVoicePrompt ? trimmedPrompt : undefined,
      referenceAudio: needsReferenceAudio && supportsRequestCapability(selectedModelInfo, "reference_audio")
        ? hasSelectedVoice ? selectedVoiceInfo.referenceAudio : undefined
        : undefined,
      referenceText: supportsRequestCapability(selectedModelInfo, "reference_text")
        && needsExtremeReferenceText
        ? effectiveReferenceText.trim() || undefined
        : undefined,
      emotion: !sendVoicePrompt && showControlPrompt && supportsRequestCapability(selectedModelInfo, "control_prompt")
        ? trimmedPrompt || undefined
        : undefined,
      speed: showSpeedControl ? speed : 1,
      responseFormat: "wav",
      cfg: showVoxCpmSteps ? cfg : breezeCfgEnabled ? breezeCfg : undefined,
      inferenceSteps: showVoxCpmSteps ? steps : undefined,
      temperature: showIndexSampling ? indexTemperature : undefined,
      topP: showIndexSampling ? indexTopP : undefined,
      topK: showIndexSampling ? indexTopK : undefined,
      numBeams: showIndexSampling ? indexNumBeams : undefined,
      repetitionPenalty: showIndexSampling ? indexRepetitionPenalty : undefined,
      maxMelTokens: showIndexSampling ? indexMaxMelTokens : undefined,
      normalize: showNormalizeToggle ? normalizeText : undefined,
      denoise: showDenoiseToggle ? denoise : undefined
    };
  }

  function publishDrawSession(session: DrawSession | null) {
    setDrawSession(session ? { ...session } : null);
  }

  function selectDrawCandidate(candidate: DrawCandidate) {
    audioRef.current?.pause();
    setIsPlaying(false);
    setResult(candidate.result);
    setResultReferenceText(candidate.input);
    setResultModelName(candidate.modelName);
    setResultVoiceName(candidate.voiceName);
    setSavedVoicePath(null);
    setPlaybackTime(0);
    setPlaybackDuration(candidate.result.duration_seconds);
    setSelectedDrawCandidateId(candidate.id);
  }

  function finishDrawSession(session: DrawSession, status: Extract<DrawSession["status"], "completed" | "cancelled">) {
    if (drawSessionRef.current?.id !== session.id) {
      return;
    }
    session.status = status;
    session.activeJobId = null;
    session.handlingTerminalJob = false;
    drawSessionRef.current = null;
    publishDrawSession(session);
    setLoading(false);
    setGenerationStartedAt(null);
    setActiveSpeechJob(null);
    setActiveSpeechContext(null);
    if (status === "completed" && session.successful === 0) {
      setError("抽卡已结束，但没有生成出可用音频。请查看任务中心中的失败原因。");
    }
    void loadSystemStatus();
  }

  async function startNextDrawJob(session: DrawSession) {
    if (drawSessionRef.current?.id !== session.id) {
      return;
    }
    if (session.cancelRequested) {
      finishDrawSession(session, "cancelled");
      return;
    }
    session.handlingTerminalJob = false;
    session.activeJobId = null;
    publishDrawSession(session);
    try {
      const job = await createSpeechJob(session.model, session.input, session.options);
      if (drawSessionRef.current?.id !== session.id || session.cancelRequested) {
        await cancelSpeechJob(job.id, false).catch(() => undefined);
        if (drawSessionRef.current?.id === session.id) {
          finishDrawSession(session, "cancelled");
        }
        return;
      }
      session.activeJobId = job.id;
      publishDrawSession(session);
      setActiveSpeechContext({ modelName: session.modelName, voiceName: session.voiceName });
      setActiveSpeechJob(job);
      void loadTaskSummaries();
    } catch (err) {
      session.failed += 1;
      if (session.currentIndex >= session.total || session.cancelRequested) {
        finishDrawSession(session, session.cancelRequested ? "cancelled" : "completed");
        return;
      }
      session.currentIndex += 1;
      publishDrawSession(session);
      void startNextDrawJob(session);
    }
  }

  async function handleDrawTerminalJob(job: SpeechJob) {
    const session = drawSessionRef.current;
    if (!session || session.activeJobId !== job.id) {
      return false;
    }
    if (session.handlingTerminalJob) {
      return true;
    }
    session.handlingTerminalJob = true;
    if (job.status === "succeeded" && job.result) {
      const candidate: DrawCandidate = {
        id: job.id,
        index: session.currentIndex,
        result: job.result,
        modelName: session.modelName,
        voiceName: session.voiceName,
        input: session.input
      };
      session.successful += 1;
      setDrawCandidates((candidates) => [...candidates, candidate]);
      if (session.successful === 1) {
        selectDrawCandidate(candidate);
      }
    } else if (job.status !== "cancelled") {
      session.failed += 1;
    }

    setActiveSpeechJob(null);
    setActiveSpeechContext(null);
    session.activeJobId = null;
    if (session.cancelRequested || job.status === "cancelled") {
      finishDrawSession(session, "cancelled");
      return true;
    }
    if (session.currentIndex >= session.total) {
      finishDrawSession(session, "completed");
      return true;
    }
    session.currentIndex += 1;
    publishDrawSession(session);
    void startNextDrawJob(session);
    return true;
  }

  async function onDrawGenerate(count: 2 | 3 | 4) {
    if (!canGenerate) {
      return;
    }
    const requestText = input.trim();
    const session: DrawSession = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      total: count,
      currentIndex: 1,
      successful: 0,
      failed: 0,
      status: "running",
      activeJobId: null,
      cancelRequested: false,
      model: selectedModel,
      input: requestText,
      options: createCurrentSpeechOptions(),
      modelName: selectedModelInfo?.display_name ?? selectedModel,
      voiceName: currentVoiceName,
      handlingTerminalJob: false
    };
    setLoading(true);
    setError(null);
    setIsPlaying(false);
    setResult(null);
    setResultReferenceText("");
    setResultModelName("");
    setResultVoiceName("");
    setSavedVoicePath(null);
    setDrawCandidates([]);
    setSelectedDrawCandidateId(null);
    drawSessionRef.current = session;
    publishDrawSession(session);
    setGenerationStartedAt(Date.now());
    setElapsedSeconds(0);
    await startNextDrawJob(session);
  }

  async function onGenerate() {
    setLoading(true);
    setError(null);
    setIsPlaying(false);
    setResult(null);
    setResultReferenceText("");
    setResultModelName("");
    setResultVoiceName("");
    setSavedVoicePath(null);
    drawSessionRef.current = null;
    setDrawSession(null);
    setDrawCandidates([]);
    setSelectedDrawCandidateId(null);
    const startedAt = Date.now();
    const requestText = input.trim();
    const requestModelName = selectedModelInfo?.display_name ?? selectedModel;
    const requestVoiceName = currentVoiceName;
    setGenerationStartedAt(startedAt);
    setElapsedSeconds(0);
    try {
      const job = await createSpeechJob(selectedModel, requestText, createCurrentSpeechOptions());
      setActiveSpeechContext({ modelName: requestModelName, voiceName: requestVoiceName });
      setActiveSpeechJob(job);
      void loadTaskSummaries();
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成失败");
      setLoading(false);
      setGenerationStartedAt(null);
      if (isBackendConnectionError(err)) {
        void recoverLocalBackend();
      }
      void loadSystemStatus();
    }
  }

  async function onForceStopActiveGeneration() {
    const activeDrawSession = drawSessionRef.current;
    if (!activeSpeechJob && !activeDrawSession) {
      return;
    }
    const isCloudJob = activeSpeechJob?.request.model === "doubao-web";
    const drawMessage = activeDrawSession
      ? `将停止本轮抽卡，已完成的 ${activeDrawSession.successful} 条会保留，后续 ${Math.max(0, activeDrawSession.total - activeDrawSession.currentIndex)} 条不再生成。是否继续？`
      : isCloudJob
        ? "将终止当前豆包生成请求，未保存的本次结果会丢失，是否继续？"
        : "将终止当前生成并关闭该模型进程以释放显存。未保存的本次结果会丢失，是否继续？";
    if (!await requestConfirmation({
      title: "停止当前生成？",
      message: drawMessage,
      confirmLabel: "停止生成",
      tone: "danger"
    })) {
      return;
    }
    setError(null);
    try {
      if (activeDrawSession) {
        activeDrawSession.cancelRequested = true;
        activeDrawSession.status = "stopping";
        publishDrawSession(activeDrawSession);
      }
      if (!activeSpeechJob) {
        if (activeDrawSession) {
          finishDrawSession(activeDrawSession, "cancelled");
        }
        return;
      }
      const cancelled = await cancelSpeechJob(activeSpeechJob.id, true);
      setActiveSpeechJob(cancelled);
      setTaskCenterMessage(activeDrawSession ? "已停止本轮抽卡，正在结束当前任务。" : isCloudJob ? "已终止豆包生成请求。" : "已终止无响应的生成任务，模型显存正在释放。");
      void loadTaskSummaries();
    } catch (err) {
      setError(err instanceof Error ? err.message : "终止生成失败");
    }
  }

  async function onCancelTask(task: TaskSummary) {
    setTaskCenterAction(`cancel-${task.id}`);
    setTaskCenterError(null);
    try {
      if (task.source === "speech") {
        const activeDrawSession = drawSessionRef.current;
        if (activeDrawSession?.activeJobId === task.id) {
          activeDrawSession.cancelRequested = true;
          activeDrawSession.status = "stopping";
          publishDrawSession(activeDrawSession);
        }
        const force = task.status === "running";
        await cancelSpeechJob(task.id, force);
        setTaskCenterMessage(activeDrawSession?.activeJobId === task.id ? "已停止本轮抽卡，当前任务结束后不会继续生成。" : force ? "已终止当前生成，并请求释放模型显存。" : "排队生成任务已取消。");
      } else if (task.source === "batch_project") {
        const projectId = task.id.replace(/^project:/, "");
        const updated = await cancelBatchProject(projectId);
        await loadBatchProjects();
        setTaskCenterMessage(
          updated.status === "cancelling"
            ? "批量项目会在当前段落完成后安全停止。"
            : "批量项目已从生成队列中移除。"
        );
      } else if (task.source === "bilibili") {
        await onSamplerCancel();
        setTaskCenterMessage("已向 B 站取样任务发送取消请求。");
      } else if (task.source === "ebook") {
        await cancelDoubaoPrefetch(task.id.replace(/^ebook:/, ""));
        setTaskCenterMessage("电子书预制任务已停止，已完成章节会保留。");
      } else {
        throw new Error("当前任务类型暂不支持安全取消。");
      }
      await loadTaskSummaries();
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "取消任务失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onRetryTask(task: TaskSummary) {
    setTaskCenterAction(`retry-${task.id}`);
    setTaskCenterError(null);
    try {
      if (task.source === "speech") {
        const retried = await retrySpeechJob(task.id);
        const retryModelName = models.find((model) => model.id === retried.request.model)?.display_name ?? retried.request.model;
        setActiveSpeechContext({ modelName: retryModelName, voiceName: "任务重试" });
        setActiveSpeechJob(retried);
        setLoading(true);
        setGenerationStartedAt(Date.now());
        setElapsedSeconds(0);
        setTaskCenterMessage("失败的单句任务已重新进入本地队列。");
      } else if (task.source === "batch_project") {
        const projectId = task.id.replace(/^project:/, "");
        if (task.status === "cancelled") {
          await resumeBatchProject(projectId);
        } else {
          await retryBatchProject(projectId);
        }
        await loadBatchProjects();
        setTaskCenterMessage(task.status === "cancelled" ? "批量项目已从停止位置继续进入队列。" : "批量项目已重新进入串行队列。");
      } else if (task.source === "bilibili") {
        setSamplerOpen(true);
        setTaskCenterOpen(false);
        setTaskCenterMessage("已打开 B 站取样窗口，请重新发起操作。");
      } else if (task.source === "ebook") {
        const taskId = task.id.replace(/^ebook:/, "");
        if (task.status === "paused" || task.status === "cancelled") {
          await resumeDoubaoPrefetch(taskId);
        } else {
          await retryDoubaoPrefetch(taskId);
        }
        setTaskCenterMessage("电子书失败章节已重新排队。");
      } else {
        throw new Error("当前任务类型暂不支持重试。");
      }
      await loadTaskSummaries();
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "重试任务失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onRetryAllManageableTasks() {
    const candidates = taskCenterTasks.filter(
      (task) => task.retryable && ["speech", "batch_project"].includes(task.source)
    );
    if (!candidates.length) {
      setTaskCenterMessage("当前没有可批量重试的单句生成或批量旁白任务。");
      return;
    }
    if (!await requestConfirmation({
      title: "重新排队任务？",
      message: `将把 ${candidates.length} 项失败或已取消任务重新加入本地串行队列。`,
      confirmLabel: "重新排队"
    })) {
      return;
    }
    setTaskCenterAction("retry-all");
    setTaskCenterError(null);
    setTaskCenterMessage(null);
    let succeeded = 0;
    let failed = 0;
    try {
      for (const task of candidates) {
        try {
          if (task.source === "speech") {
            await retrySpeechJob(task.id);
          } else {
            const projectId = task.id.replace(/^project:/, "");
            if (task.status === "cancelled") {
              await resumeBatchProject(projectId);
            } else {
              await retryBatchProject(projectId);
            }
          }
          succeeded += 1;
        } catch {
          failed += 1;
        }
      }
      await loadBatchProjects();
      await loadTaskSummaries();
      setTaskCenterMessage(
        failed > 0
          ? `已重新排队 ${succeeded} 项，另有 ${failed} 项未能重试，请查看对应任务诊断。`
          : `已重新排队 ${succeeded} 项任务，后端会按串行队列依次处理。`
      );
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "批量重试任务失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  function openTaskHistoryClearConfirm() {
    const targetIds = taskHistoryClearCandidates.map((task) => task.id);
    if (targetIds.length === 0) {
      setTaskCenterMessage(taskCenterFiltersActive ? "当前筛选中没有可清理的已结束任务。" : "没有可清理的已结束任务。");
      return;
    }
    setTaskCenterError(null);
    setTaskCenterMessage(null);
    setTaskHistoryClearTargetIds(targetIds);
    setTaskHistoryClearTargetLabel(taskCenterFiltersActive ? "当前筛选中的" : "全部");
    setTaskHistoryClearConfirmOpen(true);
  }

  function closeTaskHistoryClearConfirm() {
    setTaskHistoryClearConfirmOpen(false);
    setTaskHistoryClearTargetIds([]);
    setTaskHistoryClearTargetLabel("全部已结束");
  }

  function closeTaskCenter() {
    closeTaskHistoryClearConfirm();
    setTaskCenterOpen(false);
  }

  async function onClearSpeechHistory() {
    const targetIds = [...taskHistoryClearTargetIds];
    if (targetIds.length === 0) {
      closeTaskHistoryClearConfirm();
      return;
    }
    setTaskCenterAction("clear-history");
    setTaskCenterError(null);
    setTaskCenterMessage(null);
    try {
      const outcome = await clearTaskRecords(targetIds);
      const removedIdSet = new Set(outcome.removed_ids);
      setRemoteTasks((tasks) => tasks.filter((task) => !removedIdSet.has(task.id)));
      setEbookPrefetchTasks((tasks) => tasks.filter((task) => !removedIdSet.has(`ebook:${task.taskId}`)));
      closeTaskHistoryClearConfirm();
      await Promise.all([loadTaskSummaries(), loadBatchProjects(), loadAudioAssets()]);
      setTaskCenterMessage(
        outcome.skipped_tasks > 0
          ? `已清理 ${outcome.removed_tasks} 条任务记录（含 ${outcome.removed_logs} 份日志），另有 ${outcome.skipped_tasks} 条进行中或已不存在；成果中心里的音频与文件已完整保留。`
          : `已清理 ${outcome.removed_tasks} 条任务记录（含 ${outcome.removed_logs} 份日志）；成果中心里的音频与文件已完整保留。`
      );
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "清理任务记录失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onDeleteTaskHistoryRecord(task: TaskSummary) {
    if (!await requestConfirmation({
      title: "删除任务记录？",
      message: `将删除“${displayTaskTitle(task.title)}”的任务记录与诊断日志。已生成的音频与输出文件会完整保留在成果中心，不会被删除。`,
      confirmLabel: "删除记录",
      tone: "danger"
    })) {
      return;
    }
    setTaskCenterAction(`delete-history-${task.id}`);
    setTaskCenterError(null);
    setTaskCenterMessage(null);
    try {
      const result = await deleteTaskRecord(task.id);
      setRemoteTasks((tasks) => tasks.filter((item) => item.id !== task.id));
      if (task.id.startsWith("ebook:")) {
        const rawId = task.id.replace(/^ebook:/, "");
        setEbookPrefetchTasks((tasks) => tasks.filter((item) => item.taskId !== rawId));
      }
      await Promise.all([loadTaskSummaries(), loadBatchProjects(), loadAudioAssets()]);
      setTaskCenterMessage(`已删除任务记录${result.removed_logs ? "和诊断日志" : ""}；成果中心里的文件仍完整保留。`);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "删除任务记录失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onClearMissingTaskRecords(task: TaskSummary) {
    const missingResults = (task.results ?? []).filter((result) => !result.exists);
    const isSpeechTask = ["speech", "realtime"].includes(task.source);
    const projectId = task.source === "batch_project" && task.id.startsWith("project:")
      ? task.id.replace(/^project:/, "")
      : null;
    const removableBatchResults = projectId
      ? missingResults
        .map((result) => ({ result, segmentId: result.id.split(":segment:").pop() ?? "" }))
        .filter(({ result, segmentId }) => result.id.includes(":segment:") && segmentId)
      : [];
    if (missingResults.length === 0) {
      setTaskCenterError("这项任务没有可清理的缺失文件记录。");
      return;
    }
    if (!isSpeechTask && removableBatchResults.length === 0) {
      setTaskCenterError("这类任务暂不支持批量清理缺失记录，请在成果详情中逐项处理。");
      return;
    }
    const confirmed = await requestConfirmation({
      title: "移除缺失记录？",
      message: isSpeechTask
        ? `将移除“${task.title}”的缺失任务记录，只删除任务记录和诊断日志，不会删除其他成果文件。`
        : `将移除“${task.title}”中的 ${removableBatchResults.length} 条缺失成果记录，只清理任务记录，不会删除其他成果文件。`,
      confirmLabel: "移除记录",
      tone: "danger"
    });
    if (!confirmed) return;
    setTaskCenterAction(`clear-missing-${task.id}`);
    setTaskCenterError(null);
    setTaskCenterMessage(null);
    try {
      if (isSpeechTask) {
        await deleteSpeechJobHistoryRecord(task.id);
        setRemoteTasks((tasks) => tasks.filter((item) => item.id !== task.id));
      } else if (projectId) {
        for (const { segmentId } of removableBatchResults) {
          await deleteBatchProjectSegmentHistory(projectId, segmentId);
        }
        const missingIds = new Set(removableBatchResults.map(({ result }) => result.id));
        setRemoteTasks((tasks) => tasks.map((item) => item.id === task.id
          ? { ...item, results: item.results.filter((result) => !missingIds.has(result.id)) }
          : item));
      }
      setSelectedTaskResultIds((ids) => ids.filter((id) => !missingResults.some((result) => result.id === id)));
      await Promise.all([loadTaskSummaries(), loadBatchProjects(), loadAudioAssets()]);
      setTaskCenterMessage(isSpeechTask ? `已移除缺失任务记录：${task.title}。` : `已移除 ${removableBatchResults.length} 条缺失成果记录。`);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "清理缺失记录失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function openTaskLog(task: TaskSummary) {
    if (!task.log_file || !window.desktopFiles?.openPath) {
      setTaskCenterError("当前任务没有可打开的本地日志文件。");
      return;
    }
    try {
      const errorMessage = await window.desktopFiles.openPath(task.log_file);
      if (errorMessage) {
        throw new Error(errorMessage);
      }
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "打开任务日志失败");
    }
  }

  async function copyTaskDiagnostics(task: TaskSummary) {
    setTaskCenterAction(`copy-${task.id}`);
    setTaskCenterError(null);
    try {
      const content = buildTaskDiagnosticText(task);
      if (window.desktopClipboard?.writeText) {
        await window.desktopClipboard.writeText(content);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
      } else {
        throw new Error("当前环境不支持写入剪贴板。");
      }
      setTaskCenterMessage("任务诊断已复制，可直接粘贴到反馈或排障消息中。");
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "复制任务诊断失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onOpenTaskResult(result: TaskCenterResult) {
    if (result.summary_only) {
      setSelectedTaskResultId(result.id);
      setTaskCenterMessage(`已打开 ${result.file_name} 的章节成果。`);
      return;
    }
    if (result.bilibili_history_id) {
      setSamplerOpen(true);
      setTaskCenterOpen(false);
      setSamplerMessage("已打开媒体采样工作台；可在下载历史中继续预览、取样或转写该视频。");
      return;
    }
    if (!result.file_path || !window.desktopFiles?.openPath) {
      await onDownloadTaskResult(result);
      return;
    }
    setTaskCenterAction(`open-result-${result.id}`);
    setTaskCenterError(null);
    try {
      const errorMessage = await window.desktopFiles.openPath(result.file_path);
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      setTaskCenterMessage(`已打开 ${result.file_name}。`);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "打开结果文件失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onRevealTaskResult(result: TaskCenterResult) {
    if (!result.file_path || !window.desktopFiles?.revealInFolder) {
      setTaskCenterError("该结果尚未生成本地实体文件，无法定位目录。");
      return;
    }
    setTaskCenterAction(`reveal-result-${result.id}`);
    setTaskCenterError(null);
    try {
      await window.desktopFiles.revealInFolder(result.file_path);
      setTaskCenterMessage(`已在资源管理器中定位 ${result.file_name}。`);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "打开所在目录失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onOpenEbookDirectory(path: string | undefined, label: string) {
    if (!path || !window.desktopFiles?.openPath) {
      setTaskCenterError("电子书目录尚未准备好，或当前不是桌面预览环境。");
      return;
    }
    setTaskCenterAction(`open-ebook-${label}`);
    setTaskCenterError(null);
    try {
      const errorMessage = await window.desktopFiles.openPath(path);
      if (errorMessage) throw new Error(errorMessage);
      setTaskCenterMessage(`已打开${label}目录。`);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : `打开${label}目录失败`);
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onDownloadTaskResult(result: TaskCenterResult) {
    if (!result.url) {
      setTaskCenterError("该结果没有可导出的内容地址。");
      return;
    }
    setTaskCenterAction(`download-result-${result.id}`);
    setTaskCenterError(null);
    try {
      const anchor = document.createElement("a");
      anchor.href = resolveTaskResultUrl(result.url);
      anchor.download = result.file_name;
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTaskCenterMessage(`${result.file_name} 已开始导出。`);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "导出结果失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onDeleteTaskResult(result: TaskCenterResult) {
    if (result.summary_only) {
      setTaskCenterError("电子书成果是章节汇总，请在任务中心管理预制进度和缓存文件。");
      return;
    }
    if (result.bilibili_history_id) {
      const bridge = window.desktopBilibiliSampler;
      if (!bridge) {
        setTaskCenterError("请在桌面软件中管理 B 站下载历史。");
        return;
      }
      const confirmed = await requestConfirmation({
        title: "移除下载记录？",
        message: `将移除“${result.file_name}”的 B 站下载记录。本地 MP4 文件会保留，不会被删除。`,
        confirmLabel: "移除记录",
        tone: "danger"
      });
      if (!confirmed) {
        return;
      }
      setTaskCenterAction(`delete-result-${result.id}`);
      setTaskCenterError(null);
      try {
        const response = await bridge.removeHistory(result.bilibili_history_id);
        if (!response.success) {
          throw new Error(response.error ?? "移除 B 站下载记录失败");
        }
        setBilibiliHistoryItems((items) => items.filter((item) => item.id !== result.bilibili_history_id));
        setSelectedTaskResultIds((ids) => ids.filter((id) => id !== result.id));
        if (selectedTaskResultId === result.id) setSelectedTaskResultId(null);
        setTaskCenterMessage(`已移除下载记录：${result.file_name}；本地 MP4 文件仍保留。`);
      } catch (err) {
        setTaskCenterError(err instanceof Error ? err.message : "移除 B 站下载记录失败");
      } finally {
        setTaskCenterAction(null);
      }
      return;
    }
    if (!result.exists && ["speech", "realtime"].includes(result.source) && result.task_id) {
      const confirmed = await requestConfirmation({
        title: "移除缺失记录？",
        message: `将移除“${result.file_name}”的缺失任务记录，只删除任务记录和诊断日志，不会删除其他成果文件。`,
        confirmLabel: "移除记录",
        tone: "danger"
      });
      if (!confirmed) return;
      setTaskCenterAction(`delete-result-${result.id}`);
      setTaskCenterError(null);
      try {
        await deleteSpeechJobHistoryRecord(result.task_id);
        // Remove it optimistically so the deleted record cannot remain selected
        // while the task-center refresh is still in flight.
        setRemoteTasks((tasks) => tasks.filter((task) => task.id !== result.task_id));
        setSelectedTaskResultIds((ids) => ids.filter((id) => id !== result.id));
        if (selectedTaskResultId === result.id) setSelectedTaskResultId(null);
        await Promise.all([loadTaskSummaries(), loadAudioAssets()]);
        setTaskCenterMessage(`已移除任务记录：${result.file_name}；${result.exists ? "实体文件仍保留在成果中心的未关联文件中。" : "对应文件已不存在，其他文件未受影响。"}`);
      } catch (err) {
        setTaskCenterError(err instanceof Error ? err.message : "移除缺失任务记录失败");
      } finally {
        setTaskCenterAction(null);
      }
      return;
    }
    if (!result.exists && result.source === "batch_project" && result.task_id.startsWith("project:") && result.id.includes(":segment:")) {
      const projectId = result.task_id.replace(/^project:/, "");
      const segmentId = result.id.split(":segment:").pop() ?? "";
      if (!projectId || !segmentId) {
        setTaskCenterError("无法定位这条批量成果记录。");
        return;
      }
      const confirmed = await requestConfirmation({
        title: "移除批量成果记录？",
        message: `将移除“${result.file_name}”的批量成果记录，只清理任务中的成果记录，不会删除其他文件。`,
        confirmLabel: "移除记录",
        tone: "danger"
      });
      if (!confirmed) return;
      setTaskCenterAction(`delete-result-${result.id}`);
      setTaskCenterError(null);
      try {
        await deleteBatchProjectSegmentHistory(projectId, segmentId);
        setRemoteTasks((tasks) => tasks.map((task) => task.id === result.task_id
          ? { ...task, results: task.results.filter((item) => item.id !== result.id) }
          : task));
        setSelectedTaskResultIds((ids) => ids.filter((id) => id !== result.id));
        if (selectedTaskResultId === result.id) setSelectedTaskResultId(null);
        await Promise.all([loadTaskSummaries(), loadBatchProjects(), loadAudioAssets()]);
        setTaskCenterMessage(`已移除批量成果记录：${result.file_name}。`);
      } catch (err) {
        setTaskCenterError(err instanceof Error ? err.message : "移除批量成果记录失败");
      } finally {
        setTaskCenterAction(null);
      }
      return;
    }
    if (!result.asset && ["transcript", "subtitle", "alignment"].includes(result.kind) && result.task_id) {
      const confirmed = await requestConfirmation({
        title: "移除成果记录？",
        message: `将移除“${result.file_name}”对应的转写/对齐记录，不会删除你的原始音视频文件。`,
        confirmLabel: "移除记录",
        tone: "danger"
      });
      if (!confirmed) {
        return;
      }
      setTaskCenterAction(`delete-result-${result.id}`);
      setTaskCenterError(null);
      try {
        await deleteTaskRecord(result.task_id);
        setRemoteTasks((tasks) => tasks.filter((task) => task.id !== result.task_id));
        setSelectedTaskResultIds((ids) => ids.filter((id) => id !== result.id));
        if (selectedTaskResultId === result.id) setSelectedTaskResultId(null);
        await loadTaskSummaries();
        setTaskCenterMessage(`已移除记录：${result.file_name}。`);
      } catch (err) {
        setTaskCenterError(err instanceof Error ? err.message : "移除记录失败");
      } finally {
        setTaskCenterAction(null);
      }
      return;
    }
    if (!result.asset) {
      setTaskCenterError("该结果不是受监控输出目录中的音频文件，暂不能从这里删除实体文件。");
      return;
    }
    const confirmed = await requestConfirmation({
      title: "删除本地文件？",
      message: `将删除“${result.file_name}”对应的本地实体文件。此操作无法撤销。`,
      confirmLabel: "删除",
      tone: "danger"
    });
    if (!confirmed) {
      return;
    }
    setTaskCenterAction(`delete-result-${result.id}`);
    setTaskCenterError(null);
    try {
      audioAssetRef.current?.pause();
      assetCenterAudioRef.current?.pause();
      setAssetCenterPlayingId(null);
      await deleteAudioAsset(result.asset.asset_id);
      setAudioAssets((current) => current.filter((asset) => asset.asset_id !== result.asset?.asset_id));
      setSelectedTaskResultIds((ids) => ids.filter((id) => id !== result.id));
      if (selectedTaskResultId === result.id) setSelectedTaskResultId(null);
      setTaskCenterMessage(`已删除本地文件：${result.file_name}`);
      await Promise.all([loadTaskSummaries(), loadAudioAssets()]);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "删除本地文件失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  function toggleTaskResultSelection(resultId: string) {
    setSelectedTaskResultIds((ids) => ids.includes(resultId) ? ids.filter((id) => id !== resultId) : [...ids, resultId]);
  }

  function toggleAllVisibleTaskResults() {
    setSelectedTaskResultIds((ids) => {
      if (allVisibleTaskResultsSelected) {
        const visibleIds = new Set(selectableVisibleTaskResults.map((result) => result.id));
        return ids.filter((id) => !visibleIds.has(id));
      }
      return [...new Set([...ids, ...selectableVisibleTaskResults.map((result) => result.id)])];
    });
  }

  async function onBatchDownloadTaskResults() {
    const downloadable = selectedTaskResults.filter((result) => result.url && result.exists);
    if (!downloadable.length) {
      setTaskCenterError("所选结果没有可导出的内容。");
      return;
    }
    setTaskCenterAction("batch-download");
    setTaskCenterError(null);
    try {
      for (const result of downloadable) {
        const anchor = document.createElement("a");
        anchor.href = resolveTaskResultUrl(result.url!);
        anchor.download = result.file_name;
        anchor.rel = "noopener";
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        await new Promise((resolve) => window.setTimeout(resolve, 80));
      }
      setTaskCenterMessage(`已开始导出 ${downloadable.length} 个结果。`);
    } catch (err) {
      setTaskCenterError(err instanceof Error ? err.message : "批量导出失败");
    } finally {
      setTaskCenterAction(null);
    }
  }

  async function onBatchDeleteTaskResults() {
    const audioResults = selectedTaskResults.filter((result) => result.asset);
    const historyResults = selectedTaskResults.filter((result) => result.bilibili_history_id);
    const documentResults = selectedTaskResults.filter(
      (result) => !result.asset && !result.bilibili_history_id && ["transcript", "subtitle", "alignment"].includes(result.kind) && result.task_id
    );
    if (!audioResults.length && !historyResults.length && !documentResults.length) {
      setTaskCenterError("所选成果没有可清理的文件或记录。");
      return;
    }
    const bridge = historyResults.length ? window.desktopBilibiliSampler : null;
    if (historyResults.length && !bridge) {
      setTaskCenterError("当前预览环境不能移除 B 站下载记录，请在桌面软件中执行批量清理。");
      return;
    }
    const warning = [
      audioResults.length ? `删除 ${audioResults.length} 个本地音频文件` : "",
      documentResults.length ? `移除 ${documentResults.length} 条转写/对齐记录` : "",
      historyResults.length ? `移除 ${historyResults.length} 条 B 站下载记录（MP4 文件保留）` : ""
    ].filter(Boolean).join("；");
    if (!await requestConfirmation({
      title: "确认批量清理？",
      message: `${warning}。此操作不可撤销。`,
      confirmLabel: "开始清理",
      tone: "danger"
    })) {
      return;
    }
    setTaskCenterAction("batch-delete");
    setTaskCenterError(null);
    let removedAudioCount = 0;
    let removedDocCount = 0;
    let removedHistoryCount = 0;
    try {
      assetCenterAudioRef.current?.pause();
      setAssetCenterPlayingId(null);
      for (const result of audioResults) {
        await deleteAudioAsset(result.asset!.asset_id);
        removedAudioCount += 1;
      }
      if (documentResults.length > 0) {
        const docTaskIds = [...new Set(documentResults.map((result) => result.task_id))];
        const outcome = await clearTaskRecords(docTaskIds);
        removedDocCount = outcome.removed_tasks;
      }
      for (const result of historyResults) {
        const response = await bridge!.removeHistory(result.bilibili_history_id!);
        if (!response.success) {
          throw new Error(response.error ?? `移除 ${result.file_name} 失败`);
        }
        removedHistoryCount += 1;
      }
      setAudioAssets((assets) => assets.filter((asset) => !audioResults.some((result) => result.asset?.asset_id === asset.asset_id)));
      setBilibiliHistoryItems((items) => items.filter((item) => !historyResults.some((result) => result.bilibili_history_id === item.id)));
      setSelectedTaskResultIds([]);
      if (selectedTaskResultId && selectedTaskResults.some((result) => result.id === selectedTaskResultId)) {
        setSelectedTaskResultId(null);
      }
      setTaskCenterMessage(`已完成清理：${warning}。`);
      await Promise.all([loadTaskSummaries(), loadAudioAssets()]);
    } catch (err) {
      await Promise.all([loadTaskSummaries(), loadAudioAssets(), loadBilibiliHistory()]);
      const removedSummary = [
        removedAudioCount ? `${removedAudioCount} 个本地音频文件` : "",
        removedDocCount ? `${removedDocCount} 条转写/对齐记录` : "",
        removedHistoryCount ? `${removedHistoryCount} 条 B 站下载记录` : ""
      ].filter(Boolean).join("、");
      const reason = err instanceof Error ? err.message : "批量清理失败";
      setTaskCenterError(removedSummary ? `批量清理未全部完成：已处理 ${removedSummary}；${reason}` : reason);
    } finally {
      setTaskCenterAction(null);
    }
  }

  const stopStageSamplePreview = useCallback(() => {
    stopCompanionBgm(0.08);
    const player = stageSampleAudioRef.current;
    if (player) {
      player.onplay = null;
      player.onpause = null;
      player.onended = null;
      player.onerror = null;
      player.pause();
      player.src = "";
      stageSampleAudioRef.current = null;
    }
    if (stageSampleObjectUrlRef.current) {
      URL.revokeObjectURL(stageSampleObjectUrlRef.current);
      stageSampleObjectUrlRef.current = null;
    }
    setStageSamplePlaying(false);
    setStageSampleLoading(false);
  }, []);

  async function toggleStageSamplePlayback() {
    if (stageSampleAudioRef.current && !stageSampleAudioRef.current.paused) {
      stopStageSamplePreview();
      return;
    }
    if (!hasSelectedVoice || !selectedVoiceReference?.referenceAudio) {
      return;
    }
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    stopStageSamplePreview();
    setStageSampleLoading(true);
    setStageSampleError(null);
    try {
      let sourceUrl: string | null = null;
      let ownsObjectUrl = false;
      const streamUrl = toVoiceReferenceAudioUrl(selectedVoiceInfo.id, selectedVoiceReference.id, voiceManagerAudioVersion);
      try {
        const response = await fetch(streamUrl);
        if (response.ok) {
          const buffer = await response.arrayBuffer();
          sourceUrl = URL.createObjectURL(new Blob([buffer], { type: getAudioMimeType(selectedVoiceReference.referenceAudio) }));
          ownsObjectUrl = true;
        }
      } catch {
        // Fall back to Electron desktop file bridge if local HTTP stream is unavailable.
      }
      if (!sourceUrl) {
        const readAudio = selectedVoiceReference.referenceAudioManaged
          ? window.desktopFiles?.readManagedReferenceAudio
          : window.desktopFiles?.readSelectedAudio;
        if (!readAudio) {
          throw new Error("无法读取当前角色的样音文件，请确认音频文件仍存在。");
        }
        const audioBytes = await readAudio(selectedVoiceReference.referenceAudio);
        const buffer = new Uint8Array(audioBytes).buffer;
        sourceUrl = URL.createObjectURL(new Blob([buffer], { type: getAudioMimeType(selectedVoiceReference.referenceAudio) }));
        ownsObjectUrl = true;
      }
      const player = new Audio(sourceUrl);
      player.volume = Math.max(0, Math.min(1, bgmMixSettingsRef.current.voiceVolume));
      stageSampleAudioRef.current = player;
      stageSampleObjectUrlRef.current = ownsObjectUrl ? sourceUrl : null;
      player.onplay = () => {
        setStageSampleLoading(false);
        setStageSamplePlaying(true);
        startCompanionBgm(0);
      };
      player.onpause = () => {
        setStageSamplePlaying(false);
        stopCompanionBgm(0.1);
      };
      player.onended = () => {
        stopStageSamplePreview();
      };
      player.onerror = () => {
        stopStageSamplePreview();
        setStageSampleError("无法播放该角色样音，请检查参考音频格式或前往音色库管理修复。");
      };
      await player.play();
    } catch (sampleError) {
      stopStageSamplePreview();
      setStageSampleError(sampleError instanceof Error ? sampleError.message : "角色样音试听失败。");
    }
  }

  function insertVocalEventTag(tag: string) {
    const textarea = targetTextRef.current;
    if (textarea) {
      const start = textarea.selectionStart ?? input.length;
      const end = textarea.selectionEnd ?? input.length;
      const before = input.slice(0, start);
      const after = input.slice(end);
      const needsLeadingSpace = before.length > 0 && !/\s$/.test(before) && /^[a-zA-Z(]/.test(tag);
      const inserted = `${needsLeadingSpace ? " " : ""}${tag}`;
      const nextValue = `${before}${inserted}${after}`;
      const nextCaret = before.length + inserted.length;
      setInput(nextValue);
      setVocalMenuOpen(false);
      window.requestAnimationFrame(() => {
        textarea.focus();
        textarea.setSelectionRange(nextCaret, nextCaret);
      });
      return;
    }
    setInput((prev) => `${prev}${prev.endsWith(" ") || prev.length === 0 ? "" : " "}${tag}`);
    setVocalMenuOpen(false);
  }

  async function togglePlayback() {
    if (!audioRef.current || !result) {
      return;
    }
    if (audioRef.current.paused) {
      stopStageSamplePreview();
      audioRef.current.volume = Math.max(0, Math.min(1, bgmMixSettingsRef.current.voiceVolume));
      await audioRef.current.play();
      startCompanionBgm(audioRef.current.currentTime || 0);
      setIsPlaying(true);
    } else {
      audioRef.current.pause();
      stopCompanionBgm(0.12);
      setIsPlaying(false);
    }
  }

  function seekGeneratedAudio(ratio: number) {
    const player = audioRef.current;
    const durationSeconds = playbackDuration || result?.duration_seconds || 0;
    if (!player || durationSeconds <= 0) {
      return;
    }
    const nextTime = Math.max(0, Math.min(durationSeconds, ratio * durationSeconds));
    player.currentTime = nextTime;
    setPlaybackTime(nextTime);
    if (!player.paused) {
      startCompanionBgm(nextTime);
    }
  }

  const loadSavedBgmClips = useCallback(async () => {
    try {
      const clips = await fetchSavedBgmClips();
      setSavedBgmClips(clips);
    } catch {
      // Non-fatal while backend is offline.
    }
  }, []);

  function openBgmAuditionModal() {
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    stopStageSamplePreview();
    stopVoiceManagerPreview();
    stopCompanionBgm(0);
    void loadSavedBgmClips();
    setBgmModalOpen(true);
  }

  async function onSaveBgmClipToLibrary(payload: {
    blob: Blob;
    name: string;
    sourceName: string;
    durationSeconds: number;
    sourceTrimStartSeconds: number;
    sourceTrimEndSeconds: number;
  }): Promise<SavedBgmClip> {
    const saved = await saveBgmClip(payload);
    setSavedBgmClips((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
    return saved;
  }

  async function onLoadSavedBgmClip(clip: SavedBgmClip): Promise<void> {
    const existing = bgmTracks.find((track) => track.savedClipId === clip.id);
    if (existing) {
      setActiveBgmTrackId(existing.id);
      return;
    }
    setLoadingSavedBgmClipId(clip.id);
    try {
      const response = await fetch(toBgmAudioUrl(clip.id));
      if (!response.ok) {
        throw new Error(`无法读取已保存配乐（HTTP ${response.status}）。`);
      }
      const bytes = await response.arrayBuffer();
      const decoded = await decodeBgmArrayBuffer(bytes, {
        name: clip.name,
        fileSizeBytes: clip.file_size_bytes || bytes.byteLength,
        savedClipId: clip.id,
        filePath: clip.file_path
      });
      setBgmTracks((prev) => [decoded, ...prev]);
      setActiveBgmTrackId(decoded.id);
    } finally {
      setLoadingSavedBgmClipId((current) => (current === clip.id ? null : current));
    }
  }

  async function onUpdateSavedBgmClip(clipId: string, payload: BgmClipUpdatePayload): Promise<SavedBgmClip> {
    const updated = await updateSavedBgmClip(clipId, payload);
    setSavedBgmClips((prev) => prev.map((item) => (item.id === clipId ? updated : item)));
    if (payload.name) {
      setBgmTracks((prev) => prev.map((track) => (
        track.savedClipId === clipId ? { ...track, name: updated.name } : track
      )));
    }
    return updated;
  }

  async function onDeleteSavedBgmClip(clipId: string): Promise<void> {
    await deleteSavedBgmClip(clipId);
    setSavedBgmClips((prev) => prev.filter((item) => item.id !== clipId));
    setBgmTracks((prev) => {
      const removed = prev.find((track) => track.savedClipId === clipId);
      const next = prev.filter((track) => track.savedClipId !== clipId);
      if (removed && activeBgmTrackId === removed.id) {
        setActiveBgmTrackId(next[0]?.id ?? null);
      }
      return next;
    });
  }

  async function onBatchDeleteSavedBgmClips(clipIds: string[]): Promise<void> {
    const result = await batchDeleteSavedBgmClips(clipIds);
    const deletedSet = new Set(result.deleted_ids);
    if (deletedSet.size === 0) return;
    setSavedBgmClips((prev) => prev.filter((item) => !deletedSet.has(item.id)));
    setBgmTracks((prev) => {
      const removedActive = prev.some((track) => track.savedClipId && deletedSet.has(track.savedClipId) && track.id === activeBgmTrackId);
      const next = prev.filter((track) => !track.savedClipId || !deletedSet.has(track.savedClipId));
      if (removedActive) {
        setActiveBgmTrackId(next[0]?.id ?? null);
      }
      return next;
    });
  }

  async function loadBgmVoiceBuffer(kind: BgmVoiceSourceKind): Promise<AudioBuffer> {
    if (kind === "generated") {
      if (!audioUrl) {
        throw new Error("当前还没有生成好的语音文件。");
      }
      const response = await fetch(audioUrl);
      if (!response.ok) {
        throw new Error(`无法加载当前生成音频（HTTP ${response.status}）。`);
      }
      return decodeAudioBufferFromBytes(await response.arrayBuffer());
    }
    if (!hasSelectedVoice || !selectedVoiceReference?.referenceAudio) {
      throw new Error("当前未选择带参考音频的角色。");
    }
    const streamUrl = toVoiceReferenceAudioUrl(selectedVoiceInfo.id, selectedVoiceReference.id, voiceManagerAudioVersion);
    try {
      const response = await fetch(streamUrl);
      if (response.ok) {
        return decodeAudioBufferFromBytes(await response.arrayBuffer());
      }
    } catch {
      // Fall back to Electron file bridge below.
    }
    const readAudio = selectedVoiceReference.referenceAudioManaged
      ? window.desktopFiles?.readManagedReferenceAudio
      : window.desktopFiles?.readSelectedAudio;
    if (!readAudio) {
      throw new Error("无法读取当前角色的参考样音。");
    }
    const audioBytes = await readAudio(selectedVoiceReference.referenceAudio);
    return decodeAudioBufferFromBytes(new Uint8Array(audioBytes).buffer);
  }

  function onImportText(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setInput(String(reader.result ?? ""));
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  }

  async function onCheckAppUpdate() {
    if (!window.desktopUpdater) {
      return;
    }
    try {
      setAppUpdate(await window.desktopUpdater.check());
    } catch (err) {
      setAppUpdate((current) => ({
        status: "error",
        currentVersion: current?.currentVersion ?? "-",
        message: err instanceof Error ? err.message : "检查更新失败"
      }));
    }
  }

  async function onDownloadAppUpdate() {
    if (!window.desktopUpdater) {
      return;
    }
    try {
      setAppUpdate(await window.desktopUpdater.download());
    } catch (err) {
      setAppUpdate((current) => ({
        status: "error",
        currentVersion: current?.currentVersion ?? "-",
        message: err instanceof Error ? err.message : "下载更新失败"
      }));
    }
  }

  async function onInstallAppUpdate() {
    if (!window.desktopUpdater) {
      return;
    }
    try {
      setAppUpdate(await window.desktopUpdater.install());
    } catch (err) {
      setAppUpdate((current) => ({
        status: "error",
        currentVersion: current?.currentVersion ?? "-",
        message: err instanceof Error ? err.message : "安装更新失败"
      }));
    }
  }

  useEffect(() => {
    return () => {
      if (referenceAudioPreviewUrlRef.current) {
        URL.revokeObjectURL(referenceAudioPreviewUrlRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!drawMenuOpen) {
      return undefined;
    }
    const closeOnOutsidePointer = (event: MouseEvent) => {
      if (event.target instanceof Node && !drawMenuRef.current?.contains(event.target)) {
        setDrawMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", closeOnOutsidePointer);
    return () => document.removeEventListener("mousedown", closeOnOutsidePointer);
  }, [drawMenuOpen]);

  useEffect(() => {
    if (!vocalMenuOpen) {
      return undefined;
    }
    const closeOnOutsidePointer = (event: MouseEvent) => {
      if (event.target instanceof Node && !vocalMenuRef.current?.contains(event.target)) {
        setVocalMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", closeOnOutsidePointer);
    return () => document.removeEventListener("mousedown", closeOnOutsidePointer);
  }, [vocalMenuOpen]);

  useEffect(() => {
    if (!showVocalEventTags) {
      setVocalMenuOpen(false);
    }
  }, [showVocalEventTags]);

  useEffect(() => {
    if (loading) {
      setDrawMenuOpen(false);
      setVocalMenuOpen(false);
      stopStageSamplePreview();
    }
  }, [loading, stopStageSamplePreview]);

  useEffect(() => {
    if (activeWorkspace !== "creation") {
      setEditorExpanded(false);
      setVocalMenuOpen(false);
      stopStageSamplePreview();
    }
  }, [activeWorkspace, stopStageSamplePreview]);

  useEffect(() => {
    stopStageSamplePreview();
    setStageSampleError(null);
  }, [cloneMode, selectedModel, selectedVoice, selectedVoiceReference?.id, stopStageSamplePreview]);

  useEffect(() => () => {
    stopStageSamplePreview();
  }, [stopStageSamplePreview]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.desktopWindow?.setTheme?.(theme);
    try {
      window.localStorage.setItem(APP_THEME_STORAGE_KEY, theme);
    } catch {
      // Theme persistence is optional when the host blocks local storage.
    }
  }, [theme]);

  useEffect(() => {
    let disposed = false;
    void window.desktopWindow?.isMaximized?.().then((maximized) => {
      if (!disposed) setIsWindowMaximized(Boolean(maximized));
    }).catch(() => {});
    const unsubscribe = window.desktopWindow?.onMaximizedChanged?.((maximized) => {
      setIsWindowMaximized(Boolean(maximized));
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.accent = accentTheme;
    try {
      window.localStorage.setItem(APP_ACCENT_STORAGE_KEY, accentTheme);
    } catch {
      // Accent persistence is optional when the host blocks local storage.
    }
  }, [accentTheme]);

  useEffect(() => {
    try {
      window.localStorage.setItem(VOICE_AVATAR_STORAGE_KEY, JSON.stringify(voiceAvatars));
    } catch {
      // Avatar persistence is optional when the host blocks local storage.
    }
  }, [voiceAvatars]);

  useEffect(() => {
    try {
      window.localStorage.setItem(VOICE_FAVORITES_STORAGE_KEY, JSON.stringify(voiceFavoriteIds));
    } catch {
      // Favorite persistence is optional when the host blocks local storage.
    }
  }, [voiceFavoriteIds]);

  useEffect(() => {
    if (!voiceManagerOpen || !managedVoice || !managedReference) {
      setManagedReferenceQuality(null);
      setManagedReferenceQualityLoading(false);
      return;
    }
    let cancelled = false;
    setManagedReferenceQualityLoading(true);
    void fetchVoiceQuality(managedVoice.id, managedReference.id)
      .then((report) => {
        if (!cancelled) {
          setManagedReferenceQuality(report);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setManagedReferenceQuality(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setManagedReferenceQualityLoading(false);
        }
      });

    if (voiceManagerPreviewId !== managedReference.id && managedReference.referenceAudio) {
      const requestId = voiceManagerPreviewWaveformRequestRef.current + 1;
      voiceManagerPreviewWaveformRequestRef.current = requestId;
      setVoiceManagerPreviewWaveformStatus("loading");
      setVoiceManagerPreviewPeaks([]);
      const streamUrl = toVoiceReferenceAudioUrl(managedVoice.id, managedReference.id, voiceManagerAudioVersion);
      void fetch(streamUrl)
        .then(async (response) => {
          if (!response.ok) throw new Error("audio stream unavailable");
          const buffer = await response.arrayBuffer();
          const peaks = await decodeWaveformPeaks(buffer);
          if (!cancelled && voiceManagerPreviewWaveformRequestRef.current === requestId) {
            setVoiceManagerPreviewPeaks(peaks);
            setVoiceManagerPreviewWaveformStatus(peaks.length > 0 ? "ready" : "unavailable");
          }
        })
        .catch(() => {
          if (!cancelled && voiceManagerPreviewWaveformRequestRef.current === requestId) {
            setVoiceManagerPreviewWaveformStatus("unavailable");
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [voiceManagerOpen, managedVoice?.id, managedReference?.id, managedReference?.referenceAudio, voiceManagerAudioVersion]);

  useEffect(() => {
    return () => {
      if (themeTransitionTimerRef.current !== null) {
        window.clearTimeout(themeTransitionTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    void loadStorageInfo();
    loadModels();
    loadVoices();
    void loadDoubaoState();
    loadSystemStatus();
    loadAppSettings();
    loadGlobalLlmSettings();
    loadModelInstances();
    loadTaskSummaries();
    void loadBatchProjects();
    void refreshSamplerSession(false);
  }, []);

  useEffect(() => {
    if (online && !appSettings && !appSettingsLoading) {
      void loadAppSettings();
    }
  }, [online, appSettings, appSettingsLoading]);

  useEffect(() => {
    if (!settingsOpen) return undefined;
    const body = settingsBodyRef.current;
    if (!body) return undefined;
    const targetSelector = settingsNavigationTargetRef.current;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frame = window.requestAnimationFrame(() => {
      if (targetSelector) {
        const target = body.querySelector<HTMLElement>(targetSelector);
        if (target instanceof HTMLDetailsElement) {
          target.open = true;
        }
        target?.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
      } else {
        body.scrollTo({ top: 0, behavior: "auto" });
      }
      settingsNavigationTargetRef.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [settingsNavigationRequest, settingsOpen, settingsSection]);

  useEffect(() => {
    const wasOpen = previousModalKeyRef.current !== null;
    if (!topmostModalKey) {
      if (wasOpen) {
        modalRestoreFocusRef.current?.focus({ preventScroll: true });
        modalRestoreFocusRef.current = null;
      }
      previousModalKeyRef.current = null;
      return undefined;
    }

    if (!wasOpen) {
      const activeElement = document.activeElement;
      modalRestoreFocusRef.current = activeElement instanceof HTMLElement ? activeElement : null;
    }
    previousModalKeyRef.current = topmostModalKey;

    const focusTimer = window.requestAnimationFrame(() => {
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'));
      const dialog = dialogs[dialogs.length - 1];
      const firstFocusable = dialog?.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
      );
      firstFocusable?.focus({ preventScroll: true });
    });

    return () => window.cancelAnimationFrame(focusTimer);
  }, [topmostModalKey]);

  useEffect(() => {
    if (!topmostModalKey && !drawMenuOpen && !vocalMenuOpen && !voiceImportMenuOpen && !avatarPickerOpen) {
      return undefined;
    }

    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (drawMenuOpen) {
          setDrawMenuOpen(false);
        } else if (vocalMenuOpen) {
          setVocalMenuOpen(false);
        } else if (voiceImportMenuOpen) {
          setVoiceImportMenuOpen(false);
        } else if (avatarPickerOpen) {
          setAvatarPickerOpen(false);
        } else {
          switch (topmostModalKey) {
            case "app-confirmation":
              settleConfirmation(false);
              break;
            case "settings":
              void closeSettings();
              break;
            case "bgm-audition":
              setBgmModalOpen(false);
              break;
            case "sampler":
              void onSamplerCancel();
              break;
            case "model-switch":
              setPendingModelSwitch(null);
              break;
            case "realtime-entry":
              setRealtimeEntryConfirmOpen(false);
              break;
            case "task-history-confirm":
              closeTaskHistoryClearConfirm();
              break;
            case "task-center":
              closeTaskCenter();
              break;
            case "audio-library":
              setAudioLibraryOpen(false);
              break;
            case "reference-editor":
              closeReferenceAudioEditor();
              break;
            case "voice-manager":
              void closeVoiceManager();
              break;
            case "voice-save":
              closeVoiceLibrarySaveDialog();
              break;
            case "monitor":
              setMonitorPanelOpen(false);
              break;
            default:
              break;
          }
        }
        return;
      }

      if (event.key !== "Tab" || !topmostModalKey) {
        return;
      }
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'));
      const dialog = dialogs[dialogs.length - 1];
      if (!dialog) {
        return;
      }
      const focusableElements = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
      )).filter((element) => element.offsetParent !== null);
      if (focusableElements.length === 0) {
        event.preventDefault();
        return;
      }
      const currentIndex = focusableElements.indexOf(document.activeElement as HTMLElement);
      const nextIndex = event.shiftKey
        ? (currentIndex <= 0 ? focusableElements.length - 1 : currentIndex - 1)
        : (currentIndex === focusableElements.length - 1 ? 0 : currentIndex + 1);
      if (currentIndex === -1 || nextIndex !== currentIndex + (event.shiftKey ? -1 : 1)) {
        event.preventDefault();
        focusableElements[nextIndex]?.focus();
      }
    };

    document.addEventListener("keydown", onGlobalKeyDown);
    return () => document.removeEventListener("keydown", onGlobalKeyDown);
  }, [activeWorkspace, avatarPickerOpen, closeReferenceAudioEditor, closeSettings, closeVoiceLibrarySaveDialog, closeVoiceManager, drawMenuOpen, onSamplerCancel, selectWorkspace, settleConfirmation, topmostModalKey, vocalMenuOpen, voiceImportMenuOpen]);

  useEffect(() => {
    selectedModelRef.current = selectedModel;
  }, [selectedModel]);

  useEffect(() => {
    selectedVoiceRef.current = selectedVoice;
  }, [selectedVoice]);

  useEffect(() => {
    if (selectedVoice === "custom" || availableVoices.some((voice) => voice.id === selectedVoice)) {
      return;
    }
    setSelectedVoice(availableVoices[0]?.id ?? "custom");
  }, [availableVoices, selectedVoice]);

  useEffect(() => {
    managedVoiceIdRef.current = managedVoiceId;
  }, [managedVoiceId]);

  useEffect(() => {
    const updater = window.desktopUpdater;
    if (!updater) {
      return undefined;
    }
    let disposed = false;
    void updater.getState().then((state) => {
      if (!disposed) {
        setAppUpdate(state);
      }
    });
    const unsubscribe = updater.onStateChanged((state) => setAppUpdate(state));
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (defaultModelAppliedRef.current || !appSettings || localModels.length === 0) {
      return;
    }
    const configuredModel = localModels.find((model) => model.id === appSettings.default_model_id)
      ?? localModels.find((model) => model.id === "indextts2")
      ?? localModels[0];
    if (configuredModel) {
      setSelectedModel(configuredModel.id);
    }
    defaultModelAppliedRef.current = true;
  }, [appSettings, localModels]);

  useEffect(() => {
    if (
      startupPrewarmAttemptedRef.current ||
      !appSettings?.prewarm_default_model_on_startup ||
      localModels.length === 0
    ) {
      return;
    }
    if (appSettings.default_model_id === "doubao-web") {
      startupPrewarmAttemptedRef.current = true;
      setSettingsMessage("已将旧版“豆包默认模型”迁移为本地合成入口；云端合成请从顶部独立入口进入。");
      return;
    }
    if (modelInstances.length === 0) {
      return;
    }
    startupPrewarmAttemptedRef.current = true;
    const model = localModels.find((candidate) => candidate.id === appSettings.default_model_id);
    const instance = modelInstances.find((candidate) => candidate.model_id === appSettings.default_model_id);
    if (!model || !instance || !isModelInstanceUsable(instance)) {
      setSettingsMessage("启动预热已跳过：默认模型未启用或尚不可用。");
      return;
    }
    setSelectedModel(model.id);
    queueModelWarmup(model.id);
  }, [appSettings, localModels, modelInstances]);

  useEffect(() => {
    if (modelWarmupState?.status !== "ready") {
      return;
    }
    const worker = systemStatus?.workers?.[modelWarmupState.modelId as keyof SystemStatus["workers"]];
    if (worker && !worker.loaded) {
      setModelWarmupState(null);
    }
  }, [modelWarmupState, systemStatus]);

  useEffect(() => {
    if (!window.desktopBilibiliSampler?.onStateChanged) {
      return undefined;
    }
    return window.desktopBilibiliSampler.onStateChanged((state) => {
      setSamplerState(state);
    });
  }, []);

  useEffect(() => {
    if (!samplerVideoPreview) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      samplerVideoPreviewPanelRef.current?.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
        block: "center"
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [samplerVideoPreview]);

  useEffect(() => {
    const previewUrl = samplerVideoPreview?.previewUrl;
    const requestId = samplerVideoWaveformRequestRef.current + 1;
    samplerVideoWaveformRequestRef.current = requestId;
    setSamplerVideoWaveformPeaks([]);
    if (!previewUrl) {
      setSamplerVideoWaveformStatus("idle");
      return;
    }

    let disposed = false;
    setSamplerVideoWaveformStatus("loading");
    void fetch(previewUrl)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`视频读取失败：${response.status}`);
        }
        const contentLength = Number(response.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > VIDEO_WAVEFORM_MAX_ANALYSIS_BYTES) {
          throw new Error("媒体文件较大，已跳过波形分析");
        }
        return decodeWaveformPeaks(await response.arrayBuffer(), VIDEO_WAVEFORM_MAX_ANALYSIS_BYTES);
      })
      .then((peaks) => {
        if (disposed || samplerVideoWaveformRequestRef.current !== requestId) {
          return;
        }
        setSamplerVideoWaveformPeaks(peaks);
        setSamplerVideoWaveformStatus(peaks.length > 0 ? "ready" : "unavailable");
      })
      .catch(() => {
        if (disposed || samplerVideoWaveformRequestRef.current !== requestId) {
          return;
        }
        setSamplerVideoWaveformPeaks([]);
        setSamplerVideoWaveformStatus("unavailable");
      });
    return () => {
      disposed = true;
    };
  }, [samplerVideoPreview?.previewUrl]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadSystemStatus();
    }, 3000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!activeSpeechJob?.id) {
      return undefined;
    }
    let disposed = false;
    const pollJob = async () => {
      try {
        const job = await fetchSpeechJob(activeSpeechJob.id);
        if (disposed) {
          return;
        }
        setActiveSpeechJob(job);
        void loadTaskSummaries();
        if (!isTerminalTaskStatus(job.status)) {
          return;
        }
        if (await handleDrawTerminalJob(job)) {
          void loadModelInstances();
          if (job.request.model === "doubao-web") {
            void loadDoubaoState();
          }
          return;
        }
        if (job.status === "succeeded" && job.result) {
          setResult(job.result);
          setResultReferenceText(job.request.input);
          setResultModelName(activeSpeechContext?.modelName ?? job.request.model);
          setResultVoiceName(activeSpeechContext?.voiceName ?? "本地任务");
          setPlaybackTime(0);
          setPlaybackDuration(job.result.duration_seconds);
          void loadModelInstances();
          if (job.request.model === "doubao-web") {
            void loadDoubaoState();
          }
        } else {
          setError(job.error ?? (job.status === "cancelled" ? "生成任务已取消" : "生成失败"));
        }
        setLoading(false);
        setGenerationStartedAt(null);
        setActiveSpeechJob(null);
        setActiveSpeechContext(null);
        void loadSystemStatus();
      } catch (err) {
        if (disposed) {
          return;
        }
        if (isBackendConnectionError(err)) {
          setBackendError("生成任务与本地后端暂时断开，正在恢复连接…");
          void recoverLocalBackend();
          return;
        }
        setError(err instanceof Error ? err.message : "读取生成任务状态失败");
        setLoading(false);
        setGenerationStartedAt(null);
        setActiveSpeechJob(null);
        setActiveSpeechContext(null);
      }
    };
    void pollJob();
    const timer = window.setInterval(() => void pollJob(), 900);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [activeSpeechContext, activeSpeechJob?.id]);

  useEffect(() => {
    const hasActiveBatch = batchProjects.some(
      (project) => project.status === "queued" || project.status === "running" || project.status === "cancelling"
    );
    const shouldPoll = taskCenterOpen || activeWorkspace === "assets" || Boolean(activeSpeechJob) || hasActiveBatch || samplerBusy;
    if (!shouldPoll) {
      return undefined;
    }
    void loadTaskSummaries();
    const timer = window.setInterval(() => void loadTaskSummaries(), 1200);
    return () => window.clearInterval(timer);
  }, [activeSpeechJob, activeWorkspace, batchProjects, samplerBusy, taskCenterOpen]);

  useEffect(() => {
    if (!taskCenterOpen && activeWorkspace !== "assets") {
      return undefined;
    }
    void loadBatchProjects();
    const timer = window.setInterval(() => void loadBatchProjects(), 5_000);
    return () => window.clearInterval(timer);
  }, [activeWorkspace, taskCenterOpen]);

  useEffect(() => {
    const hasActiveBatch = batchProjects.some(
      (project) => project.status === "queued" || project.status === "running" || project.status === "cancelling"
    );
    void window.desktopSystem?.setKeepAwake(hasActiveBatch, "batch-tts");
    void window.desktopSystem?.setActiveTasks?.("batch-tts", hasActiveBatch, "批量配音任务");
    return () => {
      if (hasActiveBatch) {
        void window.desktopSystem?.setKeepAwake(false, "batch-tts");
        void window.desktopSystem?.setActiveTasks?.("batch-tts", false);
      }
    };
  }, [batchProjects]);

  useEffect(() => {
    const activeSingleSpeech = loading || Boolean(
      activeSpeechJob && (activeSpeechJob.status === "queued" || activeSpeechJob.status === "running")
    );
    void window.desktopSystem?.setActiveTasks?.("single-tts", activeSingleSpeech, "语音合成");
    return () => {
      if (activeSingleSpeech) {
        void window.desktopSystem?.setActiveTasks?.("single-tts", false);
      }
    };
  }, [activeSpeechJob, loading]);

  useEffect(() => {
    const onStatusChanged = window.desktopBackend?.onStatusChanged;
    if (!onStatusChanged) {
      return undefined;
    }
    return onStatusChanged((payload) => {
      if (payload.ready) {
        setBackendError((current) => (current && current.includes("本地后端") ? null : current));
      } else if (payload.error) {
        setBackendError(payload.error);
      }
    });
  }, []);

  useEffect(() => {
    if (activeWorkspace !== "batch") {
      return undefined;
    }
    const hasActiveProject = batchProjects.some(
      (project) => project.status === "queued" || project.status === "running" || project.status === "cancelling"
    );
    if (!hasActiveProject) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void loadBatchProjects();
    }, 1600);
    return () => window.clearInterval(timer);
  }, [activeWorkspace, batchProjects]);

  useEffect(() => {
    setIsPlaying(false);
    setPlaybackTime(0);
  }, [audioUrl]);

  useEffect(() => {
    const audio = audioAssetRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    setAudioAssetPlaying(false);
  }, [selectedAudioAsset?.file_path]);

  useEffect(() => {
    if ((!audioLibraryOpen && !taskCenterOpen && activeWorkspace !== "assets") || audioLibraryAction) {
      return undefined;
    }
    // The library is a live view of the monitored output directory.  A short
    // poll catches files created or removed outside this window without
    // relying on an Electron file watcher or taking control of the desktop.
    const timer = window.setInterval(() => {
      void loadAudioAssets();
      void loadBilibiliHistory();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [activeWorkspace, audioLibraryAction, audioLibraryOpen, taskCenterOpen]);

  useEffect(() => {
    if (!audioUrl) {
      setResultWaveformPeaks([]);
      setResultWaveformStatus("idle");
      return undefined;
    }
    const controller = new AbortController();
    let disposed = false;
    setResultWaveformPeaks([]);
    setResultWaveformStatus("loading");
    void (async () => {
      try {
        const response = await fetch(audioUrl, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`音频读取失败：${response.status}`);
        }
        const peaks = await decodeWaveformPeaks(await response.arrayBuffer());
        if (!disposed) {
          setResultWaveformPeaks(peaks);
          setResultWaveformStatus(peaks.length > 0 ? "ready" : "unavailable");
        }
      } catch (err) {
        if (!disposed && !(err instanceof DOMException && err.name === "AbortError")) {
          setResultWaveformPeaks([]);
          setResultWaveformStatus("unavailable");
        }
      }
    })();
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [audioUrl]);

  useEffect(() => {
    setReferenceText(hasSelectedVoice ? selectedVoiceInfo.referenceText ?? "" : "");
  }, [hasSelectedVoice, selectedVoiceInfo.id, selectedVoiceInfo.referenceText]);

  useEffect(() => {
    const importedVoice = customVoices.find((voice) => voice.id === selectedVoice);
    if (!importedVoice?.referenceAudio) {
      setVoiceQuality(null);
      setVoiceQualityLoading(false);
      return;
    }
    void loadVoiceQuality(importedVoice.id);
  }, [customVoices, selectedVoice]);

  useEffect(() => {
    if (!voiceMessage) {
      return undefined;
    }
    const timer = window.setTimeout(() => setVoiceMessage(null), 5600);
    return () => window.clearTimeout(timer);
  }, [voiceMessage]);

  useEffect(() => {
    if (!globalRefreshMessage) {
      return undefined;
    }
    const timer = window.setTimeout(() => setGlobalRefreshMessage(null), 3600);
    return () => window.clearTimeout(timer);
  }, [globalRefreshMessage]);

  useEffect(() => {
    const sampler = window.desktopBilibiliSampler;
    if (!samplerOpen || !sampler || !samplerQrPayload?.authCode || samplerState.loginSession.isLoggedIn) {
      return undefined;
    }

    let disposed = false;
    let timer: number | null = null;
    const poll = async () => {
      try {
        const response = await sampler.pollLogin();
        if (disposed) {
          return;
        }
        if (!response.success || !response.data) {
          setSamplerQrPayload(null);
          setSamplerFailure(response.error ?? "B 站二维码登录失败，请重新获取二维码");
          return;
        }
        if (response.data.loginSession) {
          setSamplerState((state) => ({ ...state, loginSession: response.data!.loginSession!, error: null }));
        }
        if (response.data.status === "confirmed") {
          setSamplerQrPayload(null);
          setSamplerMessage("登录成功");
          return;
        }
        setSamplerMessage(samplerPollStatusLabel(response.data.status));
        timer = window.setTimeout(() => void poll(), 1400);
      } catch (err) {
        if (!disposed) {
          setSamplerQrPayload(null);
          setSamplerFailure(err instanceof Error ? err.message : "B 站二维码登录失败，请重新获取二维码");
        }
      }
    };

    timer = window.setTimeout(() => void poll(), 500);
    return () => {
      disposed = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [samplerOpen, samplerQrPayload?.authCode, samplerState.loginSession.isLoggedIn]);

  useEffect(() => {
    let disposed = false;
    if (!samplerQrPayload?.qrUrl) {
      setSamplerQrCodeUrl(null);
      return undefined;
    }
    QRCode.toDataURL(samplerQrPayload.qrUrl, {
      margin: 1,
      width: 184,
      color: {
        dark: "#263441",
        light: "#f7fbff"
      }
    })
      .then((dataUrl) => {
        if (!disposed) {
          setSamplerQrCodeUrl(dataUrl);
        }
      })
      .catch(() => {
        if (!disposed) {
          setSamplerQrCodeUrl(null);
        }
      });
    return () => {
      disposed = true;
    };
  }, [samplerQrPayload?.qrUrl]);

  useEffect(() => {
    const lastDefault = lastSamplerDefaultNameRef.current;
    setSamplerName((current) => (!current.trim() || current === lastDefault ? samplerDefaultName : current));
    lastSamplerDefaultNameRef.current = samplerDefaultName;
  }, [samplerDefaultName]);

  useEffect(() => {
    if (localModels.length === 0 || localModels.some((model) => model.id === selectedModel)) {
      return;
    }
    const fallback = localModels.find((model) => model.id === "indextts2") ?? localModels[0];
    if (fallback) {
      setSelectedModel(fallback.id);
    }
  }, [localModels, selectedModel]);

  useEffect(() => {
    if (!supportedCloneModes.includes(cloneMode)) {
      setCloneMode(supportedCloneModes[0]);
    }
  }, [cloneMode, supportedCloneModeKey]);

  useEffect(() => {
    if ((cloneMode !== "音色设计" && cloneMode !== "文本生成") || selectedVoice === "custom") {
      return;
    }
    selectedVoiceRef.current = "custom";
    setSelectedVoice("custom");
    setReferenceText("");
  }, [cloneMode, selectedVoice]);

  useEffect(() => {
    if (modelSwitchLocked) {
      setPendingModelSwitch(null);
    }
  }, [modelSwitchLocked]);

  useEffect(() => {
    if (!loading || !generationStartedAt) {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - generationStartedAt) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [generationStartedAt, loading]);

  function renderBatchProjectWorkspace() {
    const projectLocked = batchProjectLocked || Boolean(batchProjectAction);
    const projectProgress = editingBatchProject ? batchProjectProgress(editingBatchProject) : null;
    return (
      <section className="batchWorkspacePanel" aria-label="批量任务工作区">
        <header className="batchWorkspaceHeader">
          <div className="batchWorkspaceIdentity">
            <span className="batchWorkspaceEyebrow"><FileText size={15} strokeWidth={1.9} /> 批量任务</span>
            <strong>{editingBatchProject?.title ?? "新建配音项目"}</strong>
            <small>
              {projectProgress
                ? `${batchProjectStatusLabel(editingBatchProject?.status ?? "draft")} · ${projectProgress.completed}/${projectProgress.total} 完成${projectProgress.failed ? ` · ${projectProgress.failed} 失败` : ""}`
                : "按片段串行生成，避免显存争抢。"}
            </small>
          </div>
          <div className="batchWorkspaceHeaderActions">
            <button type="button" className="pathPickButton" onClick={createBatchProjectWorkspace} disabled={Boolean(batchProjectAction)}>
              <Plus size={15} strokeWidth={1.9} />
              <span>新建项目</span>
            </button>
            <button type="button" className="pathPickButton" onClick={() => void openBatchOutputDirectory()}>
              <FolderOpen size={15} strokeWidth={1.9} />
              <span>打开输出</span>
            </button>
          </div>
        </header>

        <div className="batchWorkspaceLayout">
          <section className="batchWorkspaceComposer">
            <div className="batchWorkspaceSection batchProjectSetup">
              <div className="batchWorkspaceSectionTitle">
                <SlidersHorizontal size={16} strokeWidth={1.9} />
                <span>项目设置</span>
                <small>参数会随项目快照保存</small>
              </div>
              <div className="batchProjectConfigGrid">
                <label className="settingsField">
                  <span>项目名称</span>
                  <input value={batchProjectTitle} disabled={projectLocked} onChange={(event) => setBatchProjectTitle(event.target.value)} />
                </label>
                <label className="settingsField">
                  <span>生成模型</span>
                  <select
                    value={batchProjectModel}
                    disabled={projectLocked}
                    onChange={(event) => {
                      const modelId = event.target.value;
                      const compatibleVoice = customVoices.find((voice) =>
                        voice.id === batchProjectVoiceId && (!voice.modelBinding || voice.modelBinding.modelId === modelId)
                      ) ?? customVoices.find((voice) => !voice.modelBinding || voice.modelBinding.modelId === modelId);
                      setBatchProjectModel(modelId);
                      setBatchProjectVoiceId(compatibleVoice?.id ?? "");
                    }}
                  >
                    {localModels.map((model) => <option key={model.id} value={model.id}>{model.display_name}</option>)}
                  </select>
                </label>
              </div>

              <label className="settingsField batchVoiceField">
                <span>项目音色</span>
                <select
                  value={batchProjectVoiceInfo?.id ?? ""}
                  disabled={projectLocked || batchProjectVoices.length === 0}
                  onChange={(event) => setBatchProjectVoiceId(event.target.value)}
                >
                  {batchProjectVoices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name}{voice.referenceText ? " · 已有提示词" : ""}</option>)}
                </select>
              </label>
              <div className={batchProjectHasReference ? "batchProjectReference" : "batchProjectReference batchProjectReferenceWarning"}>
                <span>参考音频</span>
                <strong>{batchProjectVoiceInfo?.name ?? "未选择音色"}</strong>
                <em>{batchProjectHasReference ? (batchProjectReferenceText ? "参考提示词会随项目保存" : "未填写参考提示词，建议先在音色库识别或补充") : "请选择带参考音频的音色后再生成"}</em>
              </div>
            </div>

            <div className="batchWorkspaceSection batchSegmentsSection">
              <div className="batchWorkspaceSectionTitle">
                <FileText size={16} strokeWidth={1.9} />
                <span>文本片段</span>
                <small>分段生成，支持断点续传</small>
              </div>
              <div className="batchProjectImportRow">
                <button type="button" className="pathPickButton" disabled={projectLocked} onClick={() => batchFileInputRef.current?.click()}>
                  <Upload size={15} strokeWidth={1.9} />
                  <span>导入 TXT / SRT</span>
                </button>
                <button type="button" className="pathPickButton" disabled={projectLocked} onClick={() => setBatchProjectSegments((segments) => [...segments, ""])}>
                  <Plus size={15} strokeWidth={1.9} />
                  <span>新增片段</span>
                </button>
                <input ref={batchFileInputRef} className="hiddenFile" type="file" accept=".txt,.srt,.vtt,text/plain" aria-label="选择批量文本文件" onChange={onImportBatchSource} />
                <span>{batchProjectSegmentCount} 个有效片段</span>
              </div>
              {batchProjectSegments.length === 0 ? (
                <div className="batchProjectEmpty">
                  <FileText size={20} strokeWidth={1.8} />
                  <strong>暂无片段</strong>
                  <span>TXT 按行/段落分段，SRT/VTT 会自动去除时间轴。</span>
                </div>
              ) : (
                <div className="batchSegmentList batchWorkspaceSegmentList">
                  {batchProjectSegments.map((segment, index) => {
                    const segmentState = editingBatchProject?.segments[index];
                    return (
                      <div key={`${editingBatchProjectId ?? "new"}-${index}`} className="batchSegmentItem">
                        <span>{index + 1}</span>
                        <textarea
                          value={segment}
                          rows={2}
                          disabled={projectLocked}
                          placeholder="输入本段文本"
                          onChange={(event) => updateBatchSegment(index, event.target.value)}
                        />
                        {segmentState && <em className={`batchSegmentState ${segmentState.status}`}>{batchSegmentStatusLabel(segmentState.status)}</em>}
                        <button type="button" className="pathPickButton batchSegmentRemove" disabled={projectLocked || batchProjectSegments.length === 1} onClick={() => removeBatchSegment(index)} title="移除片段">
                          <Trash2 size={15} strokeWidth={1.9} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          <aside className="batchWorkspaceQueue" aria-label="批量项目队列">
            <div className="batchWorkspaceSectionTitle">
              <Library size={16} strokeWidth={1.9} />
              <span>项目队列</span>
              <button type="button" className="iconTextButton" title="刷新项目队列" onClick={() => void loadBatchProjects()}><RefreshCw size={15} strokeWidth={1.9} /></button>
            </div>
            {batchProjects.length === 0 ? (
              <div className="batchProjectEmpty compact">
                <Library size={19} strokeWidth={1.8} />
                <strong>暂无批量项目</strong>
              </div>
            ) : (
              <div className="batchProjectList batchWorkspaceProjectList">
                {batchProjects.map((project) => {
                  const progress = batchProjectProgress(project);
                  return (
                    <div key={project.id} className={project.id === editingBatchProjectId ? "batchProjectRow active" : "batchProjectRow"}>
                      <button type="button" className="batchProjectSelect" onClick={() => editBatchProject(project)}>
                        <div>
                          <strong>{project.title}</strong>
                          <span>{models.find((model) => model.id === project.model)?.display_name ?? project.model} · {progress.completed}/{progress.total} 完成{progress.failed ? ` · ${progress.failed} 失败` : ""}</span>
                        </div>
                        <em className={project.status}>{batchProjectStatusLabel(project.status)}</em>
                      </button>
                      <div className="batchProjectRowActions">
                        {project.status === "failed" ? (
                          <button type="button" className="pathPickButton" disabled={Boolean(batchProjectAction)} onClick={() => void onRunExistingBatchProject(project, true)}>
                            {batchProjectAction === "retry" ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} strokeWidth={1.9} />}
                            <span>重试</span>
                          </button>
                        ) : project.status === "cancelled" ? (
                          <button type="button" className="pathPickButton" disabled={Boolean(batchProjectAction)} onClick={() => void onResumeBatchProject(project)}>
                            {batchProjectAction === "resume" ? <Loader2 className="spin" size={15} /> : <Play size={15} strokeWidth={1.9} />}
                            <span>继续</span>
                          </button>
                        ) : project.status === "cancelling" ? (
                          <button type="button" className="pathPickButton runtimeStopButton" disabled><Loader2 className="spin" size={15} /><span>停止中</span></button>
                        ) : project.status === "queued" || project.status === "running" ? (
                          <button type="button" className="pathPickButton runtimeStopButton" disabled={Boolean(batchProjectAction)} onClick={() => void onCancelBatchProject(project)}>
                            {batchProjectAction === "cancel" ? <Loader2 className="spin" size={15} /> : <Pause size={15} strokeWidth={1.9} />}
                            <span>{project.status === "running" ? "安全停止" : "取消队列"}</span>
                          </button>
                        ) : (
                          <button type="button" className="pathPickButton" disabled={Boolean(batchProjectAction)} onClick={() => void onRunExistingBatchProject(project)}>
                            {batchProjectAction === "run" ? <Loader2 className="spin" size={15} /> : <Play size={15} strokeWidth={1.9} />}
                            <span>运行</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        </div>

        {(batchProjectError || batchProjectMessage) && (
          <div role={batchProjectError ? "alert" : "status"} aria-live={batchProjectError ? "assertive" : "polite"} className={batchProjectError ? "settingsFeedback error" : "settingsFeedback"}>
            {batchProjectError ? <AlertCircle size={16} strokeWidth={1.9} /> : <CheckCircle2 size={16} strokeWidth={1.9} />}
            <span>{batchProjectError ?? batchProjectMessage}</span>
          </div>
        )}

        <footer className="batchWorkspaceFooter">
          {batchProjectCanStop && editingBatchProject && (
            <button type="button" className="secondaryAction settingsAction runtimeStopButton" disabled={Boolean(batchProjectAction)} onClick={() => void onCancelBatchProject(editingBatchProject)}>
              {batchProjectAction === "cancel" ? <Loader2 className="spin" size={16} /> : <Pause size={16} strokeWidth={1.9} />}
              <span>{editingBatchProject.status === "running" ? "当前段后停止" : "取消队列"}</span>
            </button>
          )}
          {batchProjectCanResume && editingBatchProject && (
            <button type="button" className="secondaryAction settingsAction" disabled={Boolean(batchProjectAction)} onClick={() => void onResumeBatchProject(editingBatchProject)}>
              {batchProjectAction === "resume" ? <Loader2 className="spin" size={16} /> : <Play size={16} strokeWidth={1.9} />}
              <span>继续生成</span>
            </button>
          )}
          <span className="batchWorkspaceFooterSpacer" />
            <button type="button" className="secondaryAction settingsAction" disabled={projectLocked} onClick={() => void saveBatchProject(false)}>
            {batchProjectAction === "save" ? <Loader2 className="spin" size={16} /> : <Save size={16} strokeWidth={1.9} />}
            <span>保存草稿</span>
          </button>
            <button type="button" className="primaryAction settingsAction" disabled={projectLocked} onClick={() => void saveBatchProject(true)}>
            {batchProjectAction === "run" ? <Loader2 className="spin" size={16} /> : <Play size={16} strokeWidth={1.9} />}
            <span>保存并生成</span>
          </button>
        </footer>
      </section>
    );
  }

  function renderAssetCenterWorkspace() {
    const selected = selectedTaskResult;
    const selectedIsAudio = selected ? ["audio", "enhancement", "separation"].includes(selected.kind) : false;
    const selectedIsVideo = selected?.kind === "video";
    const assetFiltersActive = Boolean(taskCenterSearch || taskCenterResultFilter !== "all" || taskCenterSourceFilter !== "all");
    const typeFilters = [
      { id: "all", label: "全部成果", count: taskCenterResults.length, icon: <Library size={16} strokeWidth={1.9} /> },
      { id: "audio_family", label: "语音音频", count: taskCenterResults.filter((result) => ["audio", "enhancement", "separation"].includes(result.kind)).length, icon: <Volume2 size={16} strokeWidth={1.9} /> },
      { id: "documents", label: "文字与字幕", count: taskCenterResults.filter((result) => ["transcript", "subtitle", "alignment"].includes(result.kind)).length, icon: <FileText size={16} strokeWidth={1.9} /> },
      { id: "video", label: "视频素材", count: taskCenterResults.filter((result) => result.kind === "video").length, icon: <Film size={16} strokeWidth={1.9} /> },
      { id: "ebook", label: "电子书", count: taskCenterResults.filter((result) => result.kind === "ebook").length, icon: <BookOpen size={16} strokeWidth={1.9} /> },
      { id: "orphan", label: "本地输出文件", count: orphanTaskResultCount, icon: <FolderOpen size={16} strokeWidth={1.9} /> }
    ];

    function selectAssetResult(resultId: string) {
      setSelectedTaskResultId(resultId);
      if (window.matchMedia("(max-width: 640px)").matches) {
        window.setTimeout(() => {
          assetInspectorRef.current?.scrollIntoView({
            // The inspector lives below a nested, auto-height workspace on
            // narrow windows.  An immediate scroll is more reliable here
            // than a smooth scroll that can be interrupted by the workspace
            // transition or a second click.
            behavior: "auto",
            block: "start"
          });
        }, 0);
      }
    }

    function returnToAssetList() {
      assetListPanelRef.current?.scrollIntoView({
        behavior: "auto",
        block: "start"
      });
    }

    return (
      <section className="assetCenterWorkspace" aria-label="成果中心">
        <header className="assetCenterHeader">
          <div className="assetCenterHeading">
            <span className="assetCenterHeadingIcon"><Library size={21} strokeWidth={1.9} /></span>
            <div>
              <h1>成果中心</h1>
              <p>清理任务记录不会影响此处文件</p>
            </div>
          </div>
          <div className="assetCenterHeaderActions">
            <button type="button" className="pathPickButton" disabled={taskCenterAction !== null || taskCenterRefreshing || audioLibraryLoading} onClick={() => void refreshTaskCenter()}>
              <RefreshCw className={taskCenterRefreshing ? "spin" : undefined} size={16} strokeWidth={1.9} />
              <span>刷新</span>
            </button>
            <button type="button" className={failedTaskCount > 0 ? "assetCenterQueueButton attention" : "assetCenterQueueButton"} title={activeTaskCount + failedTaskCount > 0 ? `${activeTaskCount} 项进行中，${failedTaskCount} 项失败` : "打开任务中心"} onClick={() => {
              setTaskCenterError(null);
              setTaskCenterMessage(null);
              setTaskHistoryClearConfirmOpen(false);
              void refreshTaskCenter();
              setTaskCenterOpen(true);
            }}>
              <Gauge size={16} strokeWidth={1.9} />
              <span>任务中心</span>
              {activeTaskCount + failedTaskCount > 0 && <em>{activeTaskCount + failedTaskCount}</em>}
            </button>
            <button type="button" className="assetCenterReturnButton" onClick={() => selectWorkspace("creation")}>
              <ChevronLeft size={16} strokeWidth={1.9} />
              <span>返回合成</span>
            </button>
          </div>
        </header>

        {(taskCenterError || taskCenterMessage) && (
          <div role={taskCenterError ? "alert" : "status"} aria-live={taskCenterError ? "assertive" : "polite"} className={taskCenterError ? "assetCenterFeedback error" : "assetCenterFeedback"}>
            {taskCenterError ? <AlertCircle size={15} strokeWidth={1.9} /> : <CheckCircle2 size={15} strokeWidth={1.9} />}
            <span>{taskCenterError ?? taskCenterMessage}</span>
          </div>
        )}

        <div className="assetCenterSummary" aria-label="成果概览">
          <button type="button" className={taskCenterResultFilter === "all" ? "active" : ""} aria-pressed={taskCenterResultFilter === "all"} onClick={() => setTaskCenterResultFilter("all")}>
            <span>全部成果</span><strong>{taskCenterResults.length}</strong>
          </button>
          <button type="button" className={taskCenterResultFilter === "audio_family" ? "active" : ""} aria-pressed={taskCenterResultFilter === "audio_family"} onClick={() => setTaskCenterResultFilter("audio_family")}>
            <span>语音音频</span><strong>{taskCenterResults.filter((result) => ["audio", "enhancement", "separation"].includes(result.kind)).length}</strong>
          </button>
          <button type="button" className={taskCenterResultFilter === "documents" ? "active" : ""} aria-pressed={taskCenterResultFilter === "documents"} onClick={() => setTaskCenterResultFilter("documents")}>
            <span>文字与字幕</span><strong>{taskCenterResults.filter((result) => ["transcript", "subtitle", "alignment"].includes(result.kind)).length}</strong>
          </button>
          <button type="button" className={taskCenterResultFilter === "media_ebooks" ? "active" : ""} aria-pressed={taskCenterResultFilter === "media_ebooks"} onClick={() => setTaskCenterResultFilter("media_ebooks")}>
            <span>视频与电子书</span><strong>{taskCenterResults.filter((result) => ["video", "ebook"].includes(result.kind)).length}</strong>
          </button>
        </div>

        <div className="assetCenterLayout">
          <aside className={assetFiltersOpen ? "assetCenterFilters isOpen" : "assetCenterFilters"} aria-label="成果筛选">
            <div className="assetFilterHeading">
              <strong>筛选成果</strong>
              <div className="assetFilterHeadingActions">
                {assetFiltersActive && <span className="assetFilterActiveHint">已启用</span>}
                <button className="assetFilterToggle" type="button" aria-expanded={assetFiltersOpen} onClick={() => setAssetFiltersOpen((open) => !open)}>
                  <SlidersHorizontal size={14} strokeWidth={1.9} />
                  <span>{assetFiltersOpen ? "收起筛选" : "展开筛选"}</span>
                </button>
                {assetFiltersActive && (
                  <button type="button" onClick={() => {
                    setTaskCenterSearch("");
                    setTaskCenterResultFilter("all");
                    setTaskCenterSourceFilter("all");
                  }}>重置</button>
                )}
              </div>
            </div>
            <div className="assetCenterSearch">
              <Search size={16} strokeWidth={1.9} />
              <input value={taskCenterSearch} placeholder="搜索文件、原文或模型" aria-label="搜索成果" onChange={(event) => setTaskCenterSearch(event.target.value)} />
              {taskCenterSearch && (
                <button type="button" className="assetCenterSearchClear" aria-label="清除成果搜索" title="清除搜索" onClick={() => setTaskCenterSearch("")}>
                  <X size={14} strokeWidth={2} />
                </button>
              )}
            </div>
            <div className="assetFilterGroup" role="group" aria-label="成果类型">
              <span>内容类型</span>
              {typeFilters.map((filter) => (
                <button key={filter.id} type="button" className={taskCenterResultFilter === filter.id ? "active" : ""} aria-pressed={taskCenterResultFilter === filter.id} onClick={() => setTaskCenterResultFilter(filter.id)}>
                  {filter.icon}<strong>{filter.label}</strong><em>{filter.count}</em>
                </button>
              ))}
            </div>
            <div className="assetFilterGroup" role="group" aria-label="成果来源">
              <span>来源</span>
              <button type="button" className={taskCenterSourceFilter === "all" ? "active" : ""} aria-pressed={taskCenterSourceFilter === "all"} onClick={() => setTaskCenterSourceFilter("all")}>
                <Library size={16} strokeWidth={1.9} /><strong>全部来源</strong><em>{taskCenterResults.length}</em>
              </button>
              {taskResultSources.map(({ source, count }) => (
                <button key={source} type="button" className={taskCenterSourceFilter === source ? "active" : ""} aria-pressed={taskCenterSourceFilter === source} onClick={() => setTaskCenterSourceFilter(source)}>
                  <span className={`assetSourceDot source-${source}`} aria-hidden="true" /><strong>{taskSourceLabel(source)}</strong><em>{count}</em>
                </button>
              ))}
            </div>
          </aside>

          <section ref={assetListPanelRef} className="assetCenterListPanel" aria-label="成果列表">
            <header className="assetCenterListHeader">
              <div><strong>{taskCenterSearch || taskCenterResultFilter !== "all" || taskCenterSourceFilter !== "all" ? "筛选结果" : "最近成果"}</strong><span>{visibleTaskCenterResults.length} 项文件</span></div>
              <label className="assetListSelectAll"><input type="checkbox" aria-label="全选当前成果" checked={allVisibleTaskResultsSelected} onChange={toggleAllVisibleTaskResults} /><span>全选</span></label>
            </header>
            {selectedTaskResults.length > 0 && (
              <div className="assetCenterBatchBar">
                <span>已选择 {selectedTaskResults.length} 项</span>
                <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void onBatchDownloadTaskResults()}><Download size={15} strokeWidth={1.9} /><span>导出</span></button>
                <button type="button" className="pathPickButton audioAssetDeleteButton" disabled={taskCenterAction !== null} onClick={() => void onBatchDeleteTaskResults()}><Trash2 size={15} strokeWidth={1.9} /><span>清理</span></button>
                <button type="button" className="assetCenterTextButton" disabled={taskCenterAction !== null} onClick={() => setSelectedTaskResultIds([])}>取消</button>
              </div>
            )}
            <div className="assetCenterRows">
              {audioLibraryLoading && taskCenterResults.length === 0 ? (
                <div className="assetCenterLoading" aria-label="正在读取成果"><span /><span /><span /></div>
              ) : visibleTaskCenterResults.length === 0 ? (
                <div className="assetCenterEmpty"><Library size={26} strokeWidth={1.7} /><strong>{taskCenterResults.length === 0 ? "暂无成果" : "无匹配结果"}</strong><span>{taskCenterResults.length === 0 ? "生成、转写或取样后的文件会保存在此" : "可调整筛选条件或关键词"}</span></div>
              ) : visibleTaskCenterResultGroups.map((group) => {
                const collapsed = collapsedResultDateGroups.has(group.key);
                return (
                  <section key={group.key} className={`assetDateGroup ${collapsed ? "collapsed" : ""}`}>
                    <button className="assetDateGroupHeader" type="button" onClick={() => setCollapsedResultDateGroups((current) => {
                      const next = new Set(current);
                      if (next.has(group.key)) next.delete(group.key); else next.add(group.key);
                      return next;
                    })} aria-expanded={!collapsed}>
                      <ChevronDown size={16} strokeWidth={2} />
                      <strong>{group.label}</strong>
                      <span>{group.results.length} 项成果</span>
                    </button>
                    {!collapsed && group.results.map((result) => {
                      const selectedForBatch = selectedTaskResultIds.includes(result.id);
                      const current = selected?.id === result.id;
                      const opening = taskCenterAction === `open-result-${result.id}`;
                      const downloading = taskCenterAction === `download-result-${result.id}`;
                      const rowIsAudio = ["audio", "enhancement", "separation"].includes(result.kind) && Boolean(result.url) && result.exists;
                      const rowPlaying = rowIsAudio && assetCenterPlayingId === result.id;
                      const canOpen = Boolean(result.summary_only || result.file_path || result.url || result.bilibili_history_id);
                      return (
                        <article key={result.id} className={`assetCenterRow ${current ? "current" : ""} ${rowPlaying ? "playing" : ""} ${result.exists ? "" : "missing"} ${result.summary_only ? "summary" : ""}`}>
                          <label className="assetRowCheckbox" title={result.summary_only ? "电子书章节汇总不可批量处理" : `选择 ${result.file_name}`}><input type="checkbox" disabled={result.summary_only} checked={selectedForBatch} onChange={() => toggleTaskResultSelection(result.id)} /><span className="srOnly">选择 {result.file_name}</span></label>
                          <button className="assetCenterRowMain" type="button" onClick={() => selectAssetResult(result.id)}>
                            <span className={`assetResultKindIcon kind-${result.kind}`}>{taskResultIcon(result.kind)}</span>
                            <span><strong title={result.file_name}>{result.file_name}</strong><small>{taskResultContextLabel(result)}</small></span>
                          </button>
                          <div className="assetCenterRowTags"><span className={`taskSourceTag source-${result.source}`}>{taskSourceLabel(result.source)}</span><span className={`taskResultKindTag kind-${result.kind}`}>{taskResultKindLabel(result.kind)}</span>{result.relation === "orphan" && <span className={`taskResultRelationTag relation-${result.relation}`}>{taskResultRelationLabel(result.relation)}</span>}</div>
                          <div className="assetCenterRowMeta"><span>{modelIdentifierLabel(result.model)}</span><time>{formatHistoryTime(result.created_at)}</time></div>
                          <div className="assetRowActions">
                            {rowIsAudio && (
                              <button
                                type="button"
                                className={rowPlaying ? "assetRowPlayButton playing" : "assetRowPlayButton"}
                                title={rowPlaying ? "暂停试听" : "软件内直接试听"}
                                aria-label={rowPlaying ? `暂停 ${result.file_name}` : `试听 ${result.file_name}`}
                                onClick={() => void onToggleAssetResultPlayback(result)}
                              >
                                {rowPlaying ? <Pause size={14} fill="currentColor" strokeWidth={1.9} /> : <Play size={14} fill="currentColor" strokeWidth={1.9} />}
                              </button>
                            )}
                            <button type="button" className="assetRowOpenButton" title={result.summary_only ? "查看章节成果" : result.bilibili_history_id ? "打开媒体采样" : result.file_path ? "所在目录" : "导出文件"} aria-label={result.summary_only ? "查看章节成果" : result.bilibili_history_id ? "打开媒体采样" : result.file_path ? "所在目录" : "导出文件"} disabled={taskCenterAction !== null || !result.exists || !canOpen} onClick={() => void (result.file_path && rowIsAudio ? onRevealTaskResult(result) : onOpenTaskResult(result))}>
                              {opening || downloading ? <Loader2 className="spin" size={15} /> : result.file_path || result.bilibili_history_id ? <FolderOpen size={15} strokeWidth={1.9} /> : <Download size={15} strokeWidth={1.9} />}<span className="srOnly">定位或导出成果</span>
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </section>
                );
              })}
            </div>
          </section>

          <aside ref={assetInspectorRef} className="assetCenterInspector" aria-label="成果详情">
            {selected ? (
              <>
                <header className="assetInspectorHeader"><div><span className={`assetResultKindIcon kind-${selected.kind}`}>{taskResultIcon(selected.kind)}</span><div><span>{taskResultKindLabel(selected.kind)} · {taskSourceLabel(selected.source)}</span><strong title={selected.file_name}>{selected.file_name}</strong></div></div><div className="assetInspectorHeaderActions"><button type="button" className="assetInspectorBackButton" onClick={returnToAssetList}><ChevronLeft size={14} strokeWidth={1.9} /><span>返回列表</span></button>{selected.summary_only ? <em>章节汇总</em> : !selected.exists && <em>文件缺失</em>}</div></header>
                <div className="assetInspectorPreview">
                  {selected.summary_only ? (
                    <div className="ebookInspectorPreview">
                      {ebookInspectorLoading ? <div className="assetInspectorPreviewEmpty"><Loader2 className="spin" size={24} /><span>正在读取章节成果…</span></div> : ebookInspectorError ? <div className="assetInspectorPreviewEmpty"><AlertCircle size={24} /><span>{ebookInspectorError}</span></div> : ebookInspectorSummary ? <>
                        <div className="ebookInspectorBook"><BookOpen size={22} strokeWidth={1.8} /><div><strong>{ebookInspectorSummary.bookName}</strong><span>{ebookInspectorSummary.chapters.length} 个章节 · 已生成 {ebookInspectorSummary.chapters.reduce((total, chapter) => total + chapter.segments.filter((segment) => segment.exists).length, 0)} 段音频</span></div></div>
                        <div className="ebookInspectorChapterList" aria-label="电子书章节">
                          {ebookInspectorSummary.chapters.map((chapter) => <button type="button" key={chapter.chapterId} className={chapter.chapterId === selectedEbookChapter?.chapterId ? "active" : ""} onClick={() => setEbookInspectorChapterId(chapter.chapterId)}><span>第 {chapter.chapterIndex + 1} 章</span><strong title={chapter.chapterTitle}>{chapter.chapterTitle}</strong><em>{chapter.segments.filter((segment) => segment.exists).length}/{chapter.segments.length || chapter.totalSegments || 0}</em></button>)}
                        </div>
                        {selectedEbookChapter ? <div className="ebookInspectorChapterDetail"><header><div><strong>{selectedEbookChapter.chapterTitle}</strong><span>{ebookChapterStatusLabel(selectedEbookChapter.status)} · {selectedEbookChapter.segments.length} 段</span></div><button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void onOpenEbookDirectory(selectedEbookChapter?.directoryPath, "本章")}><FolderOpen size={14} strokeWidth={1.9} />本章目录</button></header>{selectedEbookChapter.segments.length ? <div ref={ebookInspectorSegmentsRef} className="ebookInspectorSegments">{selectedEbookChapter.segments.map((segment, index) => <article key={segment.segmentId || index}><div><span>段落 {index + 1}</span><p>{segment.text || "（无文本）"}</p></div>{segment.exists && segment.audioUrl ? <audio controls preload="none" src={resolveTaskResultUrl(segment.audioUrl)} /> : <small>{segment.error || "音频尚未生成"}</small>}</article>)}</div> : <div className="assetInspectorPreviewEmpty"><FileText size={21} /><span>这个章节还没有可预览的分段成果。</span></div>}</div> : null}
                      </> : null}
                    </div>
                  ) : selectedIsAudio && selected.url && selected.exists ? (
                    <div className="assetInspectorAudioPlayer">
                      <div className="assetInspectorAudioHead">
                        <button
                          type="button"
                          className={assetCenterPlayingId === selected.id ? "assetInspectorPlayToggle playing" : "assetInspectorPlayToggle"}
                          onClick={() => void onToggleAssetResultPlayback(selected)}
                        >
                          {assetCenterPlayingId === selected.id ? <Pause size={14} fill="currentColor" strokeWidth={1.9} /> : <Play size={14} fill="currentColor" strokeWidth={1.9} />}
                          <span>{assetCenterPlayingId === selected.id ? "暂停试听" : "软件内试听"}</span>
                        </button>
                        <span className="assetInspectorAudioHint">
                          {selected.duration_seconds ? formatDuration(selected.duration_seconds) : selected.size_bytes ? formatAssetSize(selected.size_bytes) : ""}
                        </span>
                      </div>
                      <audio
                        key={selected.id}
                        ref={assetCenterAudioRef}
                        controls
                        preload="metadata"
                        src={resolveTaskResultUrl(selected.url)}
                        onPlay={() => {
                          setAssetCenterAudioError(null);
                          setAssetCenterPlayingId(selected.id);
                        }}
                        onPause={() => setAssetCenterPlayingId((current) => (current === selected.id ? null : current))}
                        onEnded={() => setAssetCenterPlayingId((current) => (current === selected.id ? null : current))}
                        onError={() => {
                          setAssetCenterPlayingId((current) => (current === selected.id ? null : current));
                          setAssetCenterAudioError("音频加载失败，文件可能已被移动、删除或格式不受支持。");
                        }}
                      />
                      {assetCenterAudioError && (
                        <div className="assetInspectorAudioError" role="alert">
                          <AlertCircle size={14} strokeWidth={1.9} />
                          <span>{assetCenterAudioError}</span>
                        </div>
                      )}
                    </div>
                  ) : selectedIsVideo && selected.url && selected.exists ? (
                    <video key={selected.id} controls preload="metadata" src={resolveTaskResultUrl(selected.url)} />
                  ) : (
                    <div className="assetInspectorPreviewEmpty">{taskResultIcon(selected.kind)}<span>{selected.exists ? "文本结果见下方" : "原始文件已不存在"}</span></div>
                  )}
                </div>
                {selected.text && <p className="assetInspectorText">{selected.text}</p>}
                <dl className="assetInspectorMeta">
                  <div><dt>来源</dt><dd>{taskSourceLabel(selected.source)}</dd></div>
                  <div><dt>存储关系</dt><dd>{selected.summary_only ? (ebookInspectorSummary ? `已读取 ${ebookInspectorSummary.chapters.length} 个章节` : "按章节任务管理") : !selected.exists ? "文件缺失" : taskResultRelationLabel(selected.relation)}</dd></div>
                  <div><dt>关联任务</dt><dd title={selected.task_title}>{selected.relation === "orphan" ? "独立文件（任务记录已清理）" : displayTaskTitle(selected.task_title)}</dd></div>
                  <div><dt>模型</dt><dd>{modelIdentifierLabel(selected.model)}</dd></div>
                  <div><dt>文件信息</dt><dd>{selected.summary_only ? `${ebookInspectorSummary?.chapters.length ?? "-"} 个章节音频集合` : selected.duration_seconds ? formatDuration(selected.duration_seconds) : selected.size_bytes !== null && selected.size_bytes !== undefined ? formatAssetSize(selected.size_bytes) : "可导出结果"}</dd></div>
                  <div><dt>创建时间</dt><dd>{formatHistoryTime(selected.created_at)}</dd></div>
                </dl>
                <div className="assetInspectorActions">
                  {selected.summary_only ? <>
                    <button type="button" className="primaryAction" disabled={taskCenterAction !== null || !ebookInspectorSummary?.bookDirectoryPath} onClick={() => void onOpenEbookDirectory(ebookInspectorSummary?.bookDirectoryPath, "整本电子书")}><FolderOpen size={16} strokeWidth={1.9} /><span>打开整本目录</span></button>
                    <button type="button" className="secondaryAction" disabled={taskCenterAction !== null || !selectedEbookChapter?.directoryPath} onClick={() => void onOpenEbookDirectory(selectedEbookChapter?.directoryPath, "本章")}><FolderOpen size={16} strokeWidth={1.9} /><span>打开本章目录</span></button>
                    <button type="button" className="secondaryAction" disabled={taskCenterAction !== null} onClick={() => setTaskCenterOpen(true)}><BookOpen size={16} strokeWidth={1.9} /><span>前往任务中心</span></button>
                  </> : selectedIsAudio && selected.url && selected.exists ? <>
                    <button type="button" className="primaryAction" onClick={() => void onToggleAssetResultPlayback(selected)}>{assetCenterPlayingId === selected.id ? <Pause size={16} strokeWidth={1.9} /> : <Play size={16} strokeWidth={1.9} />}<span>{assetCenterPlayingId === selected.id ? "暂停试听" : "软件内试听"}</span></button>
                    {selected.file_path && <button type="button" className="secondaryAction" disabled={taskCenterAction !== null} onClick={() => void onRevealTaskResult(selected)}><FolderOpen size={16} strokeWidth={1.9} /><span>所在目录</span></button>}
                    {selected.file_path && <button type="button" className="secondaryAction" disabled={taskCenterAction !== null} onClick={() => void onOpenTaskResult(selected)}><FolderOpen size={16} strokeWidth={1.9} /><span>外部程序打开</span></button>}
                  </> : <>
                    <button type="button" className="primaryAction" disabled={taskCenterAction !== null || !selected.exists || !Boolean(selected.file_path || selected.url || selected.bilibili_history_id)} onClick={() => void onOpenTaskResult(selected)}>{selected.bilibili_history_id ? <Film size={16} strokeWidth={1.9} /> : <Download size={16} strokeWidth={1.9} />}<span>{selected.bilibili_history_id ? "进入媒体采样" : selected.file_path ? "打开文件" : "导出文件"}</span></button>
                    {selected.text && !selectedIsVideo && <button type="button" className="secondaryAction" onClick={() => void onCopyTaskResultText(selected)}><Copy size={16} strokeWidth={1.9} /><span>复制文本</span></button>}
                    {selected.file_path && <button type="button" className="secondaryAction" disabled={taskCenterAction !== null || !selected.exists} onClick={() => void onRevealTaskResult(selected)}><FolderOpen size={16} strokeWidth={1.9} /><span>所在目录</span></button>}
                  </>}
                  {selected.asset && <button type="button" className="secondaryAction" disabled={taskCenterAction !== null} onClick={() => onAddAudioAssetToVoiceLibrary(selected.asset!)}><Save size={16} strokeWidth={1.9} /><span>加入音色库</span></button>}
                  {(!selected.summary_only && (selected.asset || selected.bilibili_history_id || ["transcript", "subtitle", "alignment"].includes(selected.kind))) && <button type="button" className="secondaryAction assetInspectorDelete" disabled={taskCenterAction !== null} onClick={() => void onDeleteTaskResult(selected)}><Trash2 size={16} strokeWidth={1.9} /><span>{selected.asset ? "删除文件" : "移除记录"}</span></button>}
                </div>
              </>
            ) : <div className="assetInspectorEmpty"><Library size={28} strokeWidth={1.7} /><strong>未选择文件</strong></div>}
          </aside>
        </div>
      </section>
    );
  }

  function toggleTheme(event: ReactMouseEvent<HTMLButtonElement>) {
    if (themeTransitioning) {
      return;
    }

    const nextTheme: AppTheme = theme === "dark" ? "light" : "dark";
    const root = document.documentElement;
    const buttonBounds = event.currentTarget.getBoundingClientRect();
    const originX = buttonBounds.left + buttonBounds.width / 2;
    const originY = buttonBounds.top + buttonBounds.height / 2;
    const revealRadius = Math.hypot(
      Math.max(originX, window.innerWidth - originX),
      Math.max(originY, window.innerHeight - originY)
    );
    const applyTheme = () => {
      flushSync(() => {
        setTheme(nextTheme);
        setThemeTransitioning(true);
      });
      root.dataset.theme = nextTheme;
      if (themeTransitionTimerRef.current !== null) {
        window.clearTimeout(themeTransitionTimerRef.current);
      }
      themeTransitionTimerRef.current = window.setTimeout(() => {
        setThemeTransitioning(false);
        themeTransitionTimerRef.current = null;
      }, 560);
    };

    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const transitionDocument = document as ThemeTransitionDocument;
    // Electron 31 exposes View Transitions, but its renderer can hold the old
    // snapshot for a noticeable moment while capturing a large workstation
    // surface. The theme state has already changed by then, so the control
    // looks unresponsive. Keep the richer circular reveal for regular browser
    // previews and use the immediate, lightweight icon motion in the desktop
    // shell where responsiveness matters more.
    const canUseViewTransition = typeof navigator === "undefined" || !/\bElectron\//.test(navigator.userAgent);
    if (!prefersReducedMotion && canUseViewTransition && transitionDocument.startViewTransition) {
      try {
        const transition = transitionDocument.startViewTransition(applyTheme);
        void transition.ready.then(() => {
          root.animate(
            {
              clipPath: [
                `circle(0px at ${originX}px ${originY}px)`,
                `circle(${revealRadius}px at ${originX}px ${originY}px)`
              ]
            },
            {
              duration: 520,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              pseudoElement: "::view-transition-new(root)"
            } as KeyframeAnimationOptions
          );
        }).catch(() => {
          // The immediate theme update is still valid when the host declines a view transition.
        });
        return;
      } catch {
        // Older Electron builds can expose the API but reject a transition at runtime.
      }
    }

    applyTheme();
  }



  return (
    <main className={`studioShell theme-${theme}${themeTransitioning ? " isThemeTransitioning" : ""}${isWindowMaximized ? " isWindowMaximized" : ""}`}>
      <header className="desktopTopbar">
        <div className="brandMark" title={online ? `OpenTTS Studio · 引擎在线 (${apiBaseLabel})` : "OpenTTS Studio · 等待本地后端"}>
          <div className="brandGlyph" aria-hidden="true">
            <img className="brandGlyphImg" src={appIconUrl} alt="" draggable={false} />
            <span className={online ? "chassisPowerLed online" : "chassisPowerLed"} />
          </div>
          <div className="brandCopy">
            <strong className="brandName" title="OpenTTS Studio"><span className="brandNameFull">OpenTTS</span><span className="brandStudioBadge">STUDIO</span><span className="brandNameCompact" aria-hidden="true">OpenTTS</span></strong>
            <span className="brandSubline">Vinyl Voice Workstation</span>
          </div>
        </div>

        <nav className="workbenchNavWrap" aria-label="工作台导航">
          <button className="workbenchNavScroll" type="button" disabled={!workbenchNavScrollState.canScrollBackward} title={workbenchNavScrollState.canScrollBackward ? "显示前面的工作台" : "已到最前面的工作台"} aria-label={workbenchNavScrollState.canScrollBackward ? "显示前面的工作台" : "已到最前面的工作台"} onClick={() => scrollWorkbenchNavigation(-1)}>
            <ChevronLeft size={16} strokeWidth={2} />
          </button>
          <div
            className="workbenchNav"
            ref={workbenchNavRef}
            role="group"
            aria-label="功能工作台"
            onKeyDown={handleWorkbenchNavigationKeyDown}
            data-can-scroll-backward={workbenchNavScrollState.canScrollBackward ? "true" : "false"}
            data-can-scroll-forward={workbenchNavScrollState.canScrollForward ? "true" : "false"}
            style={{ "--workbench-indicator-x": `${workbenchIndicator.left}px`, "--workbench-indicator-width": `${workbenchIndicator.width}px`, "--workbench-indicator-opacity": workbenchIndicator.ready ? 1 : 0 } as CSSProperties}
          >
            <span className="workbenchNavIndicator" aria-hidden="true" />
            <button data-workbench-id="creation" className={activeWorkspace === "creation" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="本地 TTS" aria-current={activeWorkspace === "creation" ? "page" : undefined} onClick={() => selectWorkspace("creation")}>
              <Sparkles size={16} strokeWidth={1.9} />
              <span>本地 TTS</span>
            </button>
            <button data-workbench-id="doubao" className={activeWorkspace === "doubao" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="云端 TTS" aria-current={activeWorkspace === "doubao" ? "page" : undefined} onClick={() => { setDoubaoInitialTab("synthesis"); selectWorkspace("doubao"); }}>
              <Cloud size={16} strokeWidth={1.9} />
              <span>云端 TTS</span>
            </button>
            <button data-workbench-id="batch" className={activeWorkspace === "batch" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="批量配音（本地与云端统一工作台）" aria-current={activeWorkspace === "batch" ? "page" : undefined} onClick={() => openBatchWorkspace()}>
              <Layers size={16} strokeWidth={1.9} />
              <span>批量配音</span>
            </button>
            <button data-workbench-id="realtime" className={activeWorkspace === "realtime" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="实时语音对话（本地流式 / 云端豆包）" aria-current={activeWorkspace === "realtime" ? "page" : undefined} onClick={() => selectWorkspace("realtime")}>
              <Radio size={16} strokeWidth={1.9} />
              <span>实时对话</span>
            </button>
            <button data-workbench-id="transcription" className={activeWorkspace === "transcription" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="转写文字" aria-current={activeWorkspace === "transcription" ? "page" : undefined} onClick={() => selectWorkspace("transcription")}>
              <FileText size={16} strokeWidth={1.9} />
              <span>转写文字</span>
            </button>
            <button data-workbench-id="sampler" className={activeWorkspace === "sampler" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="媒体采样" aria-current={activeWorkspace === "sampler" ? "page" : undefined} onClick={() => selectWorkspace("sampler")}>
              <Film size={16} strokeWidth={1.9} />
              <span>媒体采样</span>
            </button>
            <button data-workbench-id="enhancement" className={activeWorkspace === "enhancement" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="语音增强" aria-current={activeWorkspace === "enhancement" ? "page" : undefined} onClick={() => selectWorkspace("enhancement")}>
              <Wand2 size={16} strokeWidth={1.9} />
              <span>语音增强</span>
            </button>
            <button data-workbench-id="separation" className={activeWorkspace === "separation" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="音频分轨" aria-current={activeWorkspace === "separation" ? "page" : undefined} onClick={() => selectWorkspace("separation")}>
              <Waves size={16} strokeWidth={1.9} />
              <span>音频分轨</span>
            </button>
            <button data-workbench-id="assets" className={activeWorkspace === "assets" ? "workbenchNavButton active" : "workbenchNavButton"} type="button" title="成果中心" aria-current={activeWorkspace === "assets" ? "page" : undefined} onClick={() => openAudioLibrary()}>
              <Library size={16} strokeWidth={1.9} />
              <span>成果中心</span>
            </button>
          </div>
          <button className="workbenchNavScroll" type="button" disabled={!workbenchNavScrollState.canScrollForward} title={workbenchNavScrollState.canScrollForward ? "显示后面的工作台" : "已到最后面的工作台"} aria-label={workbenchNavScrollState.canScrollForward ? "显示后面的工作台" : "已到最后面的工作台"} onClick={() => scrollWorkbenchNavigation(1)}>
            <ChevronRight size={16} strokeWidth={2} />
          </button>
        </nav>

        <div className="topStatus" title={`${online ? "本地后端在线" : "等待后端"} · ${apiBaseLabel}`}>
          <span className={online ? "statusDot online" : "statusDot"} />
          <span>{online ? "本地后端在线" : "等待后端"}</span>
          <code>{apiBaseLabel}</code>
        </div>

        <div className="windowTools">
          <div className="toolGroup globalToolGroup" role="group" aria-label="全局工具">
            <button className="toolButton" type="button" title="刷新状态" aria-label="刷新状态" disabled={globalRefreshing} onClick={() => void refreshWorkspaceState()}>
              <RefreshCw className={globalRefreshing ? "spin" : undefined} size={17} strokeWidth={1.9} />
            </button>
            <button className="toolButton taskQueueToolButton" type="button" title="任务中心" aria-label="任务中心" onClick={() => {
              setTaskCenterError(null);
              setTaskCenterMessage(null);
              setTaskHistoryClearConfirmOpen(false);
              void loadTaskSummaries();
              setTaskCenterOpen(true);
            }}>
              <Gauge size={17} strokeWidth={1.9} />
              {(activeTaskCount > 0 || failedTaskCount > 0) && <span className={failedTaskCount > 0 ? "taskQueueToolBadge attention" : "taskQueueToolBadge"}>{activeTaskCount + failedTaskCount}</span>}
            </button>
            <button
              type="button"
              className={`toolButton themeToggleButton ${theme === "dark" ? "isDark" : "isLight"}${themeTransitioning ? " isTransitioning" : ""}`}
              title={theme === "dark" ? "切换为日间模式" : "切换为夜晚模式"}
              aria-label={theme === "dark" ? "切换为日间模式" : "切换为夜晚模式"}
              aria-pressed={theme === "dark"}
              onClick={toggleTheme}
            >
              <span className="themeToggleIcon" aria-hidden="true">
                <Moon className="themeToggleMoon" size={17} strokeWidth={1.9} />
                <Sun className="themeToggleSun" size={17} strokeWidth={1.9} />
              </span>
            </button>
            <button className="toolButton" type="button" title="设置" aria-label="设置" onClick={() => openSettings()}>
              <Settings size={17} strokeWidth={1.9} />
            </button>
            <button className="toolButton monitorToolButton" type="button" title="系统监控" aria-label="系统监控" onClick={() => setMonitorPanelOpen(true)}>
              <Cpu size={17} strokeWidth={1.9} />
              <span className={online ? "toolStatusDot online" : "toolStatusDot"} aria-hidden="true" />
            </button>
          </div>
          <div className="toolGroup windowControlGroup" role="group" aria-label="窗口控制">
            <button className="toolButton" type="button" title="最小化" aria-label="最小化" onClick={() => window.desktopWindow?.minimize()}>
              <Minus size={18} strokeWidth={2} />
            </button>
            <button className="toolButton" type="button" title={isWindowMaximized ? "还原窗口" : "最大化"} aria-label={isWindowMaximized ? "还原窗口" : "最大化"} onClick={() => window.desktopWindow?.maximize()}>
              {isWindowMaximized ? <Minimize2 size={15} strokeWidth={1.9} /> : <Maximize2 size={15} strokeWidth={1.9} />}
            </button>
            <button className="toolButton close" type="button" title="关闭" aria-label="关闭" onClick={() => window.desktopWindow?.close()}>
              <X size={18} strokeWidth={2} />
            </button>
          </div>
        </div>
      </header>

      {backendError && window.desktopBackend && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            padding: "8px 16px",
            fontSize: "13px",
            background: "rgba(220, 38, 38, 0.12)",
            borderBottom: "1px solid rgba(220, 38, 38, 0.28)",
            color: "var(--text, inherit)"
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <AlertCircle size={15} />
            <span>{backendError}</span>
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
            {window.desktopBackend.restart && (
              <button
                type="button"
                className="secondary compact"
                onClick={async () => {
                  setBackendError("正在手动重启本地后端…");
                  const res = await window.desktopBackend?.restart?.();
                  if (res?.ready) {
                    setBackendError(null);
                    void loadModels();
                    void loadVoices();
                  } else {
                    setBackendError(res?.message || "重启本地后端失败，请打开日志目录排查。");
                  }
                }}
              >
                <RefreshCw size={13} /> 一键重启后端
              </button>
            )}
            {window.desktopSystem?.openLogsDir && (
              <button
                type="button"
                className="secondary compact"
                onClick={() => void window.desktopSystem?.openLogsDir?.()}
              >
                <FolderOpen size={13} /> 打开日志目录
              </button>
            )}
          </span>
        </div>
      )}

      <section className={activeWorkspace === "creation" ? "workbench" : "workbench workspaceWorkbench"}>
        <aside className={activeWorkspace === "creation" ? "leftRail leftRailTabbed" : "leftRail leftRailTabbed workspaceRailHidden"}>
          <section className="softPanel voicePanel leftRailVoicePane">
            <div className="panelTitle voicePanelTitle">
              <span className="panelTitleGroup">
                {isDoubao ? <Cloud size={16} strokeWidth={1.9} /> : <Library size={16} strokeWidth={1.9} />}
                <span>
                  {isDoubao ? "豆包预设音色" : "音色库"}
                </span>
                {!isDoubao && <small className="voiceCountBadge">{visibleManagedVoices.length}</small>}
              </span>
              <div className="voicePanelActions">
                {isDoubao ? (
                  <button type="button" className="voiceImportButton cloudManageButton" onClick={() => selectWorkspace("doubao")}>
                    <LogIn size={14} strokeWidth={1.9} />
                    <span>账号管理</span>
                  </button>
                ) : (
                  <>
                    <div className="voiceImportMenu">
                      <button
                        type="button"
                        className="voiceImportButton"
                        aria-expanded={voiceImportMenuOpen}
                        aria-haspopup="menu"
                        onClick={() => setVoiceImportMenuOpen((open) => !open)}
                        title="导入本地音频或从 B 站取样"
                      >
                        {voiceImporting ? <Loader2 className="spin" size={14} /> : <Upload size={14} strokeWidth={1.9} />}
                        <span>导入</span>
                        <ChevronDown size={13} strokeWidth={2} />
                      </button>
                      {voiceImportMenuOpen && (
                        <div className="voiceImportDropdown" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            disabled={voiceImporting || modelWarmupBusy}
                            onClick={() => {
                              setVoiceImportMenuOpen(false);
                              void onImportVoice();
                            }}
                          >
                            <Upload size={14} strokeWidth={1.9} />
                            <span>本地音频</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setVoiceImportMenuOpen(false);
                              openSampler();
                            }}
                          >
                            <Download size={14} strokeWidth={1.9} />
                            <span>B 站取样</span>
                          </button>
                        </div>
                      )}
                    </div>
                    <button type="button" className="voiceImportButton voiceManageButton" onClick={() => {
                      setVoiceImportMenuOpen(false);
                      openVoiceManager();
                    }}>
                      <Settings size={14} strokeWidth={1.9} />
                      <span>管理</span>
                    </button>
                  </>
                )}
              </div>
            </div>
            {!isDoubao && !needsReferenceAudio && (
              <div className="leftModeBanner">
                <Sparkles size={14} strokeWidth={2} />
                <span>当前为「{cloneMode}」，点击角色可切换克隆</span>
              </div>
            )}
            {isDoubao ? (
              <>
                <div className="doubaoVoiceToolbar">
                  <label>
                    <Search size={14} strokeWidth={1.9} />
                    <input
                      value={doubaoVoiceSearch}
                      onChange={(event) => setDoubaoVoiceSearch(event.target.value)}
                      placeholder="搜索音色、性别或标签"
                      aria-label="搜索豆包预设音色"
                    />
                  </label>
                  <span className={doubaoUsable ? "doubaoCloudStatus ready" : "doubaoCloudStatus warning"}>
                    {doubaoUsable ? `${doubaoStatus?.cookies.valid ?? 0} 个账号可用` : "需要登录"}
                  </span>
                </div>
                {visibleDoubaoVoices.length > 0 ? (
                  <div className="doubaoVoiceGrid" aria-label="豆包预设音色">
                    {visibleDoubaoVoices.map((voice) => (
                      <button
                        key={voice.id}
                        type="button"
                        className={voice.style_id === selectedDoubaoVoice?.style_id ? "doubaoVoiceCard active" : "doubaoVoiceCard"}
                        aria-pressed={voice.style_id === selectedDoubaoVoice?.style_id}
                        onClick={() => setSelectedDoubaoVoiceId(voice.style_id)}
                        title={`${voice.name} · ${[voice.gender, voice.age, ...voice.tags].filter(Boolean).join(" · ")}`}
                      >
                        <span className="voiceAvatar doubaoVoiceAvatar" style={{ "--avatar-bg": voiceColorFromId(voice.id) } as CSSProperties} aria-hidden="true">
                          {voice.name.slice(0, 1)}
                        </span>
                        <span className="doubaoVoiceCopy">
                          <strong>{voice.name}</strong>
                          <small>{[voice.gender, voice.age, voice.tags[0]].filter(Boolean).join(" · ") || voice.language}</small>
                        </span>
                        {voice.style_id === selectedDoubaoVoice?.style_id && <CheckCircle2 size={15} strokeWidth={2} />}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="voiceEmptyState compactDoubaoEmpty">
                    {doubaoStateError ? <AlertCircle size={20} strokeWidth={1.9} /> : <Search size={20} strokeWidth={1.9} />}
                    <strong>{doubaoStateError ? "豆包服务状态读取失败" : "没有匹配的预设音色"}</strong>
                    <span>{doubaoStateError ?? "换一个关键词，或清空搜索条件。"}</span>
                  </div>
                )}
              </>
            ) : showVoiceLibrary && availableVoices.length > 0 ? (
              <div className="voiceGrid vinylVoiceShelf">
                {availableVoices.map((voice) => (
                  <button
                    key={voice.id}
                    type="button"
                    className={voice.id === selectedVoice && needsReferenceAudio ? "voiceCard active" : "voiceCard"}
                    data-speaking={voice.id === selectedVoice && needsReferenceAudio && (loading || isPlaying) ? "true" : "false"}
                    style={{ "--voice-aura": voiceAvatarAuraFor(voice, voiceAvatars) } as CSSProperties}
                    aria-pressed={voice.id === selectedVoice && needsReferenceAudio}
                    onClick={() => selectVoiceForClone(voice)}
                    title={voiceQualityById[voice.id]?.warnings[0] ?? `${voice.name} · ${voice.subtitle}`}
                  >
                    <span className="voiceAvatar hasImage" style={{ "--avatar-bg": voice.background, ...voiceAvatarStyle(voice, voiceAvatars) } as CSSProperties} aria-hidden="true" />
                    <span
                      className={`voiceQualityDot ${voiceQualityById[voice.id]?.status ?? "unknown"}`}
                      aria-label={voiceQualityById[voice.id] ? voiceQualityLabel(voiceQualityById[voice.id]) : "尚未检查参考音频"}
                    />
                    <span className="voiceName">{voice.name}</span>
                    <small className="voiceCardSub">{voice.subtitle}</small>
                    {voice.modelBinding && <span className="voiceModelWeightBadge">专属权重</span>}
                  </button>
                ))}
              </div>
            ) : (
              <div className="voiceEmptyState compactVoiceEmpty">
                <Mic2 size={20} strokeWidth={1.9} />
                <strong>暂无音色</strong>
                <span>点击上方「导入」添加音频</span>
              </div>
            )}
            <div className="leftVoiceFooter">
              <button type="button" className="secondaryAction" disabled={!result} onClick={() => void openOutputDirectory()}>
                <FolderOpen size={15} strokeWidth={1.9} />
                <span>查看成品</span>
              </button>
            </div>
          </section>
        </aside>

        <section data-workspace={activeWorkspace} className={`mainStage${activeWorkspace === "creation" ? "" : " workspaceMainStage"} workspaceTransition-${workspaceTransition}`}>
          {activeWorkspace === "creation" ? (
            <>
          <section className={`softPanel canvasPanel singleCanvasPanel${isEditorExpanded ? " editorExpanded" : ""}`}>
            <div className="engineStrip engineStripLocalOnly">
              <div className="engineHeader">
                <Cpu size={18} strokeWidth={1.9} />
                <div>
                  <span>模型引擎</span>
                  {modelSwitchLocked && (
                    <small className="modelSwitchLock" title={modelSwitchLockMessage}>
                      <Lock size={12} strokeWidth={2} />
                      {loading || hasActiveBatchGeneration ? "当前任务结束后可切换" : "当前模型准备完成后可切换"}
                    </small>
                  )}
                  {modelWarmupState?.modelId === selectedModel && (
                    <small className={`modelWarmupStatus ${modelWarmupState.status}`} title={modelWarmupState.message}>
                      {(modelWarmupState.status === "waiting" || modelWarmupState.status === "warming") && <Loader2 className="spin" size={12} />}
                      {modelWarmupState.message}
                    </small>
                  )}
                </div>
              </div>
              <div className="modelScroller">
                {localModels.map((model) => (
                  <button
                    type="button"
                    key={model.id}
                    className={model.id === selectedModel ? "modelPill active" : "modelPill"}
                    aria-pressed={model.id === selectedModel}
                    onClick={() => requestModelSwitch(model.id)}
                    title={modelSwitchLocked && model.id !== selectedModel ? modelSwitchLockMessage : model.display_name}
                    disabled={modelSwitchLocked && model.id !== selectedModel}
                  >
                    <span className="modelPillTitle">
                      <span className="modelPillLabel">{model.display_name}</span>
                      {model.id === selectedModel && <CheckCircle2 size={14} strokeWidth={2.1} aria-hidden="true" />}
                    </span>
                    <small>{modelBadge(model)}</small>
                  </button>
                ))}
              </div>
            </div>

            <div
              className="taskCanvas"
              onMouseDown={(event) => {
                if (
                  isEditorExpanded
                  && event.target instanceof HTMLElement
                  && !event.target.closest("button, input, textarea, select, [role='dialog']")
                ) {
                  setEditorExpanded(false);
                  targetTextRef.current?.blur();
                }
              }}
            >
              <VinylStageHero
                theme={theme}
                accentTheme={accentTheme}
                loading={loading}
                isPlaying={isPlaying}
                isDoubao={isDoubao}
                modelId={selectedModel}
                modelDisplayName={selectedModelInfo?.display_name ?? selectedModel}
                nativeSampleRate={selectedModelInfo?.native_sample_rate}
                isModelLoaded={Boolean(workerStatus?.loaded)}
                modelWarmupState={modelWarmupState}
                cloneMode={cloneMode}
                supportedCloneModes={supportedCloneModes}
                onSelectCloneMode={selectCloneMode}
                selectedVoice={!isDoubao && needsReferenceAudio && hasSelectedVoice ? selectedVoiceInfo : undefined}
                quickVoices={!isDoubao ? availableVoices : []}
                onSelectVoice={selectVoiceForClone}
                voiceAvatars={voiceAvatars}
                currentVoiceName={currentVoiceName}
                inputLength={input.trim().length}
                canGenerate={canGenerate}
                compactStage={isEditorExpanded}
                needsReferenceText={needsExtremeReferenceText}
                referenceText={referenceText}
                onRecognizeReference={() => void onRecognizeSelectedVoiceReference()}
                recognizingReference={recognizingVoiceIds.includes(selectedVoiceRecognitionKey)}
                canRecognizeReference={Boolean(hasSelectedVoice && selectedVoiceReference?.referenceAudio)}
                canPlayVoiceSample={canPlayStageVoiceSample}
                voiceSamplePlaying={stageSamplePlaying}
                voiceSampleLoading={stageSampleLoading}
                voiceSampleError={stageSampleError}
                voiceSampleLabel={selectedVoiceReference && selectedVoiceInfo.references.length > 1 ? selectedVoiceReference.name : undefined}
                onToggleVoiceSamplePlayback={() => void toggleStageSamplePlayback()}
                showControlPrompt={showControlPrompt}
                controlPrompt={controlPrompt}
                controlPromptPlaceholder={controlPromptPlaceholder(selectedModelInfo, cloneMode)}
                controlPromptPresets={controlPromptPresets}
                onChangeControlPrompt={setControlPrompt}
                onPolishControlPrompt={() => void onPolishControlPrompt()}
                promptPolishBusy={promptPolishBusy}
                promptPolishResult={promptPolishResult}
                promptPolishError={promptPolishError}
                onApplyPolishedPrompt={(polished) => {
                  setControlPrompt(polished);
                  setPromptPolishResult(null);
                  setPromptPolishError(null);
                }}
                onDismissPolishedPrompt={() => {
                  setPromptPolishResult(null);
                  setPromptPolishError(null);
                }}
                paramsSummaryLabel={
                  showCfgSteps
                    ? `CFG ${cfg} · ${steps}步`
                    : showBreezeCfg
                      ? (breezeCfgEnabled ? `CFG ${breezeCfg.toFixed(1)}` : "CFG 1.0")
                      : showIndexSampling
                        ? `温度 ${indexTemperature.toFixed(1)}`
                        : isDoubao || showSpeedControl
                          ? `语速 ${speed.toFixed(2)}`
                          : undefined
                }
                hasParameterControls={hasParameterControls || isDoubao}
                paramsPopoverContent={(
                  <>
                    {showCfgSteps && (
                      <>
                        <label className="sliderField parameterHint" data-tooltip={voxcpm2ParameterHints.cfg}>
                          <span className="parameterName">CFG <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="1" max="3" step="0.1" value={cfg} onChange={(event) => setCfg(Number(event.target.value))} />
                          <strong>{cfg}</strong>
                        </label>
                        <label className="sliderField parameterHint" data-tooltip={voxcpm2ParameterHints.steps}>
                          <span className="parameterName">步数 <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="5" max="30" step="1" value={steps} onChange={(event) => setSteps(Number(event.target.value))} />
                          <strong>{steps}</strong>
                        </label>
                      </>
                    )}
                    {showBreezeCfg && (
                      <label className="sliderField parameterHint" data-tooltip={breezeTts2ParameterHints.cfg}>
                        <span className="parameterName">CFG <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                        <input
                          type="range"
                          min="1"
                          max="6"
                          step="0.1"
                          value={breezeCfgEnabled ? breezeCfg : 1}
                          disabled={!breezeCfgEnabled}
                          onChange={(event) => setBreezeCfg(Number(event.target.value))}
                        />
                        <strong>{breezeCfgEnabled ? breezeCfg.toFixed(1) : "1.0"}</strong>
                      </label>
                    )}
                    {showIndexSampling && (
                      <div className="indexAdvancedParameterList">
                        <label className="sliderField parameterHint" data-tooltip={indexTts2ParameterHints.temperature}>
                          <span className="parameterName">温度 <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="0.1" max="2" step="0.1" value={indexTemperature} onChange={(event) => setIndexTemperature(Number(event.target.value))} />
                          <strong>{indexTemperature.toFixed(1)}</strong>
                        </label>
                        <label className="sliderField parameterHint" data-tooltip={indexTts2ParameterHints.topP}>
                          <span className="parameterName">Top-P <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="0" max="1" step="0.01" value={indexTopP} onChange={(event) => setIndexTopP(Number(event.target.value))} />
                          <strong>{indexTopP.toFixed(2)}</strong>
                        </label>
                        <label className="sliderField parameterHint" data-tooltip={indexTts2ParameterHints.topK}>
                          <span className="parameterName">Top-K <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="0" max="100" step="1" value={indexTopK} onChange={(event) => setIndexTopK(Number(event.target.value))} />
                          <strong>{indexTopK}</strong>
                        </label>
                        <label className="sliderField parameterHint" data-tooltip={indexTts2ParameterHints.numBeams}>
                          <span className="parameterName">束数 <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="1" max="10" step="1" value={indexNumBeams} onChange={(event) => setIndexNumBeams(Number(event.target.value))} />
                          <strong>{indexNumBeams}</strong>
                        </label>
                        <label className="sliderField parameterHint" data-tooltip={indexTts2ParameterHints.repetitionPenalty}>
                          <span className="parameterName">重复 <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="0.1" max="20" step="0.1" value={indexRepetitionPenalty} onChange={(event) => setIndexRepetitionPenalty(Number(event.target.value))} />
                          <strong>{indexRepetitionPenalty.toFixed(1)}</strong>
                        </label>
                        <label className="sliderField parameterHint" data-tooltip={indexTts2ParameterHints.maxMelTokens}>
                          <span className="parameterName">长度 <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="50" max="1815" step="5" value={indexMaxMelTokens} onChange={(event) => setIndexMaxMelTokens(Number(event.target.value))} />
                          <strong>{indexMaxMelTokens}</strong>
                        </label>
                      </div>
                    )}
                    {showSpeedControl && (
                      <label className={isDoubao ? "sliderField parameterHint" : "sliderField"} data-tooltip={isDoubao ? "豆包语速倍率，推荐 1.00；低于 1 更慢，高于 1 更快。" : undefined}>
                        <span className={isDoubao ? "parameterName" : undefined}>语速 {isDoubao && <Info size={14} strokeWidth={2} aria-hidden="true" />}</span>
                        <input type="range" min={isDoubao ? "0.5" : "0.75"} max={isDoubao ? "2" : "1.5"} step="0.05" value={speed} onChange={(event) => setSpeed(Number(event.target.value))} />
                        <strong>{speed.toFixed(2)}</strong>
                      </label>
                    )}
                    {isDoubao && (
                      <>
                        <label className="sliderField parameterHint" data-tooltip="调整豆包音高，范围 -12 到 12；推荐 0，数值过大可能显得不自然。">
                          <span className="parameterName">音调 <Info size={14} strokeWidth={2} aria-hidden="true" /></span>
                          <input type="range" min="-12" max="12" step="1" value={doubaoPitch} onChange={(event) => setDoubaoPitch(Number(event.target.value))} />
                          <strong>{doubaoPitch > 0 ? `+${doubaoPitch}` : doubaoPitch}</strong>
                        </label>
                        <div className="doubaoFormatRow">
                          <span>格式</span>
                          <div className="doubaoFormatToggle" role="group" aria-label="豆包输出格式">
                            {(["mp3", "wav"] as const).map((format) => (
                              <button type="button" key={format} className={doubaoFormat === format ? "active" : ""} aria-pressed={doubaoFormat === format} onClick={() => setDoubaoFormat(format)}>
                                {format.toUpperCase()}
                              </button>
                            ))}
                          </div>
                          <small>{doubaoFormat === "mp3" ? "体积小" : "无损 PCM"}</small>
                        </div>
                      </>
                    )}
                    {(showNormalizeToggle || showDenoiseToggle) && (
                      <div className="toggleRow">
                        {showNormalizeToggle && (
                          <button
                            type="button"
                            className={normalizeText ? "toggle active parameterHint" : "toggle parameterHint"}
                            aria-pressed={normalizeText}
                            data-tooltip={voxcpm2ParameterHints.normalize}
                            onClick={() => setNormalizeText((value) => !value)}
                          >
                            <CheckCircle2 size={15} strokeWidth={1.9} />
                            <span>文本正则化</span>
                          </button>
                        )}
                        {showDenoiseToggle && (
                          <button
                            type="button"
                            className={denoise ? "toggle active parameterHint tooltipEnd" : "toggle parameterHint tooltipEnd"}
                            aria-pressed={denoise}
                            data-tooltip={voxcpm2ParameterHints.denoise}
                            onClick={() => setDenoise((value) => !value)}
                          >
                            <ShieldCheck size={15} strokeWidth={1.9} />
                            <span>语音降噪</span>
                          </button>
                        )}
                      </div>
                    )}
                  </>
                )}
                onTogglePlayback={() => void togglePlayback()}
                result={result}
                resultVoiceName={resultVoiceName}
                resultModelName={resultModelName}
                drawSession={drawSession}
                drawCandidates={drawCandidates}
                selectedDrawCandidateId={selectedDrawCandidateId}
                generationProgress={generationProgress}
                activeGenerationPhases={activeGenerationPhases}
                elapsedSeconds={elapsedSeconds}
                formatDuration={formatDuration}
                onSelectDrawCandidate={selectDrawCandidate}
                onForceStop={() => void onForceStopActiveGeneration()}
              />
            </div>

            <div className={isEditorExpanded ? "editorDock expanded" : "editorDock"}>
              <div className="editorTools">
                <button
                  type="button"
                  className={isEditorExpanded ? "dockButton editorExpandBtn active" : "dockButton editorExpandBtn"}
                  aria-pressed={isEditorExpanded}
                  disabled={loading || drawCandidates.length > 0}
                  title={isEditorExpanded ? "收起输入框，恢复完整主舞台（Esc）" : "扩大文字输入区，上方主舞台自动精简"}
                  onClick={() => {
                    if (isEditorExpanded) {
                      setEditorExpanded(false);
                      targetTextRef.current?.blur();
                    } else {
                      setEditorExpanded(true);
                      window.requestAnimationFrame(() => targetTextRef.current?.focus());
                    }
                  }}
                >
                  {isEditorExpanded ? <Minimize2 size={15} strokeWidth={2} /> : <Maximize2 size={15} strokeWidth={2} />}
                  <span>{isEditorExpanded ? "收起" : "展开"}<em className="dockLabelTail">输入</em></span>
                </button>
                <button className="dockButton" type="button" title="导入本地 TXT 文案" onClick={() => fileInputRef.current?.click()}>
                  <FileText size={16} strokeWidth={1.9} />
                  <span>导入<em className="dockLabelTail"> TXT</em></span>
                </button>
                <button className="dockButton compactDockButton" type="button" title="清空文本" aria-label="清空文本" onClick={() => setInput("")}>
                  <Trash2 size={16} strokeWidth={1.9} />
                  <span>清空文本</span>
                </button>
                <button className="dockButton" type="button" title="AI 改写配音稿" onClick={() => void onRewriteScript()} disabled={scriptRewriteBusy || loading || !input.trim()}>
                  {scriptRewriteBusy ? <Loader2 className="spin" size={16} /> : <Sparkles size={16} strokeWidth={1.9} />}
                  <span>{scriptRewriteBusy ? "改写中" : <>AI 改写<em className="dockLabelTail">配音稿</em></>}</span>
                </button>
                {showVocalEventTags && (
                  <div className="editorVocalAnchor" ref={vocalMenuRef}>
                    <button
                      type="button"
                      className={vocalMenuOpen ? "dockButton editorVocalTrigger active" : "dockButton editorVocalTrigger"}
                      aria-expanded={vocalMenuOpen}
                      aria-haspopup="dialog"
                      title="插入 Breeze TTS 2 原生语气词/副语言标签"
                      onClick={() => setVocalMenuOpen((open) => !open)}
                    >
                      <Smile size={15} strokeWidth={1.9} />
                      <span>语气词</span>
                      <ChevronDown size={13} strokeWidth={2} className={vocalMenuOpen ? "editorVocalChevron open" : "editorVocalChevron"} />
                    </button>
                    {vocalMenuOpen && (
                      <div className="editorVocalPopover" role="dialog" aria-label="插入副语言语气词">
                        <div className="editorVocalHeader">
                          <strong>插入语气词</strong>
                          <span>Breeze 原生支持 · 插入光标处</span>
                        </div>
                        <div className="editorVocalGroup">
                          <small>中文</small>
                          <div className="editorVocalChips">
                            {["[笑]", "[叹气]", "[咳嗽]", "[清嗓子]"].map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                className="editorStickerChip"
                                onClick={() => insertVocalEventTag(tag)}
                              >
                                {tag}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="editorVocalGroup">
                          <small>English</small>
                          <div className="editorVocalChips">
                            {["(laugh)", "(sigh)", "(cough)", "(clears throat)"].map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                className="editorStickerChip"
                                onClick={() => insertVocalEventTag(tag)}
                              >
                                {tag}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <div
                  className="generateSplitAction"
                  ref={drawMenuRef}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setDrawMenuOpen(false);
                    }
                  }}
                >
                  <button className={loading ? "primaryAction editorGenerateButton isLoading" : "primaryAction editorGenerateButton"} type="button" disabled={!canGenerate} onClick={onGenerate}>
                    {loading || (modelWarmupBusy && !isDoubao) ? <Loader2 className="spin" size={17} /> : <Wand2 size={17} strokeWidth={1.9} />}
                    <span>{loading ? "生成中" : modelWarmupBusy && !isDoubao ? "预热中…" : "开始生成"}</span>
                  </button>
                  <button
                    type="button"
                    className="primaryAction generateMenuTrigger"
                    aria-label="选择抽卡生成条数"
                    aria-haspopup="menu"
                    aria-expanded={drawMenuOpen}
                    disabled={!canGenerate || loading}
                    title="抽卡生成"
                    onClick={() => setDrawMenuOpen((open) => !open)}
                  >
                    <ChevronDown size={17} strokeWidth={2} />
                  </button>
                  {drawMenuOpen && (
                    <div className="drawGenerateMenu" role="menu" aria-label="抽卡生成">
                      <div className="drawGenerateMenuHeader">
                        <Sparkles size={16} strokeWidth={1.9} />
                        <div>
                          <strong>抽卡生成</strong>
                          <span>同一参数串行生成，不会并发占用显存。</span>
                        </div>
                      </div>
                      {([2, 3, 4] as const).map((count) => (
                        <button
                          key={count}
                          type="button"
                          role="menuitem"
                          disabled={!canGenerate}
                          onClick={() => {
                            setDrawMenuOpen(false);
                            void onDrawGenerate(count);
                          }}
                        >
                          <span>抽 {count} 条</span>
                          <small>{count} 条候选</small>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <input ref={fileInputRef} className="hiddenFile" type="file" accept=".txt,text/plain" aria-label="选择文本文件" onChange={onImportText} />
              </div>
              <textarea
                ref={targetTextRef}
                className="targetText"
                value={input}
                onFocus={() => {
                  if (!loading && drawCandidates.length === 0) {
                    setEditorExpanded(true);
                  }
                }}
                onClick={() => {
                  if (!loading && drawCandidates.length === 0) {
                    setEditorExpanded(true);
                  }
                }}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                    event.preventDefault();
                    if (canGenerate && !loading) {
                      void onGenerate();
                    }
                  } else if (event.key === "Escape" && !vocalMenuOpen && !drawMenuOpen && isEditorExpanded) {
                    event.preventDefault();
                    setEditorExpanded(false);
                    event.currentTarget.blur();
                  }
                }}
                placeholder="输入配音文案（Ctrl+Enter 生成）"
                aria-label="目标文本"
                aria-keyshortcuts="Control+Enter"
              />
              {scriptRewriteError && <div className="scriptRewriteFeedback error"><AlertCircle size={14} /><span>{scriptRewriteError}</span></div>}
              {scriptRewriteResult && (
                <div className="scriptRewritePreview">
                  <div className="scriptRewriteHeader">
                    <div><strong>AI 配音稿建议</strong><span>{scriptRewriteResult.model}</span></div>
                    <div className="scriptRewriteActions">
                      <button type="button" className="secondaryAction" onClick={() => void onRewriteScript()} disabled={scriptRewriteBusy}>重新生成</button>
                      <button type="button" className="primaryAction" onClick={() => { setInput(scriptRewriteResult.text); setScriptRewriteResult(null); setScriptRewriteError(null); }}>采用结果</button>
                    </div>
                  </div>
                  <p>{scriptRewriteResult.text}</p>
                </div>
              )}
              <div className="editorFoot">
                <span>{input.trim().length} 字</span>
                {showNormalizeToggle && <span>{normalizeText ? "文本正则化开" : "文本正则化关"}</span>}
                {showDenoiseToggle && <span>{denoise ? "降噪开" : "降噪关"}</span>}
                <span className="editorShortcutHint">Ctrl+Enter 生成</span>
              </div>
            </div>
          </section>

          <section className={`softPanel playerPanel${result ? " hasResult" : ""}${isPlaying ? " isPlaying" : ""}`}>
            <button
              type="button"
              className={isPlaying ? "playButton isPlaying" : "playButton"}
              aria-label={isPlaying ? "暂停生成音频" : result ? "播放生成音频" : "暂无生成音频"}
              title={isPlaying ? "暂停生成音频" : result ? "播放生成音频" : "暂无生成音频"}
              disabled={!result}
              onClick={togglePlayback}
            >
              {isPlaying ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
            </button>
            <div className="timeReadout">
              <span>{formatDuration(playbackTime)}</span>
              <span>/</span>
              <span>{formatDuration(playbackDuration || result?.duration_seconds)}</span>
            </div>
            <AudioWaveform
              className="playerWaveform"
              peaks={resultWaveformPeaks}
              status={resultWaveformStatus}
              theme={theme}
              progressRatio={progress / 100}
              onSeekRatio={seekGeneratedAudio}
              ariaLabel="生成音频播放波形，点击可跳转试听位置"
            />
            <div className="playerInfo">
              {result ? (
                <>
                  <strong>{resultModelName || selectedModelInfo?.display_name || result.model}</strong>
                  <span>{result.file_path}</span>
                </>
              ) : (
                <>
                  <strong>暂无音频</strong>
                </>
              )}
            </div>
            <div className="playerActionsGroup">
              <button
                type="button"
                className={activeBgmTrack && bgmMixSettings.enabled ? "playerBgmButton active" : "playerBgmButton"}
                title={activeBgmTrack ? `配乐试听台：${activeBgmTrack.name}（${bgmMixSettings.enabled ? "同步配乐已开" : "同步配乐已关"}）` : "导入背景音乐（BGM），试听音色加配乐效果"}
                onClick={openBgmAuditionModal}
              >
                <Music size={15} strokeWidth={1.9} />
                <span>配乐</span>
                {activeBgmTrack && bgmMixSettings.enabled && <i className="playerBgmLed" aria-hidden="true" />}
              </button>
              <button
                type="button"
                className={resultSavedToVoiceLibrary ? "voiceSaveButton saved" : "voiceSaveButton"}
                disabled={!result || voiceSaving || resultSavedToVoiceLibrary}
                onClick={openResultVoiceSaveDialog}
              >
                {voiceSaving ? <Loader2 className="spin" size={16} /> : resultSavedToVoiceLibrary ? <CheckCircle2 size={16} strokeWidth={1.9} /> : <Save size={16} strokeWidth={1.9} />}
                <span>{voiceSaving ? "加入中" : resultSavedToVoiceLibrary ? "已加入" : "加入音色库"}</span>
              </button>
            </div>
            <audio
              ref={audioRef}
              src={audioUrl}
              onLoadedMetadata={(event) => setPlaybackDuration(event.currentTarget.duration || result?.duration_seconds || 0)}
              onTimeUpdate={(event) => setPlaybackTime(event.currentTarget.currentTime)}
              onPause={() => stopCompanionBgm(0.12)}
              onEnded={() => {
                setIsPlaying(false);
                stopCompanionBgm(0.18);
              }}
            />
          </section>
            </>
          ) : (
            <section
              className="workspaceScreen"
              role="region"
              aria-label={
                activeWorkspace === "doubao"
                  ? "云端 TTS 工作台"
                  : activeWorkspace === "batch"
                    ? "批量配音工作台"
                    : activeWorkspace === "realtime"
                      ? "实时对话工作台"
                      : activeWorkspace === "transcription"
                        ? "音视频转写工作台"
                        : activeWorkspace === "sampler"
                          ? "媒体采样工作台"
                          : activeWorkspace === "enhancement"
                            ? "语音增强工作台"
                            : activeWorkspace === "assets"
                              ? "成果中心"
                              : "音频分轨工作台"
              }
            >
              <ErrorBoundary
                resetKey={activeWorkspace}
                scopeLabel={
                  activeWorkspace === "doubao"
                    ? "云端 TTS 工作台"
                    : activeWorkspace === "batch"
                      ? "批量配音工作台"
                      : activeWorkspace === "realtime"
                        ? "实时对话工作台"
                        : activeWorkspace === "transcription"
                          ? "音视频转写工作台"
                          : activeWorkspace === "sampler"
                            ? "媒体采样工作台"
                            : activeWorkspace === "enhancement"
                              ? "语音增强工作台"
                              : activeWorkspace === "assets"
                                ? "成果中心"
                                : "音频分轨工作台"
                }
              >
              {activeWorkspace === "doubao" ? (
                <DoubaoWorkspace
                  key={`doubao-${doubaoInitialTab}`}
                  initialTab={doubaoInitialTab}
                  onOpenLlmSettings={() => {
                    openSettings();
                    navigateSettingsSection("common", "#settings-global-llm");
                  }}
                  onClose={() => {
                    setDoubaoInitialTab("synthesis");
                    selectWorkspace("creation");
                    void loadDoubaoState();
                  }}
                  requestConfirmation={requestConfirmation}
                />
              ) : activeWorkspace === "batch" ? (
                <div className="batchDedicatedScreen">
                  <BatchDubbingWorkspace
                    models={models}
                    customVoices={customVoices}
                    doubaoVoices={doubaoVoices}
                    doubaoUsableCookies={doubaoStatus?.cookies.valid ?? 0}
                    projects={batchProjects}
                    globalLlmSettings={globalLlmSettings}
                    preferredModelId={batchLaunchState.modelId}
                    preferredVoiceId={batchLaunchState.voiceId}
                    initialPasteText={batchLaunchState.pasteText}
                    initialNonce={batchLaunchState.nonce}
                    onRefreshProjects={async () => {
                      await Promise.all([loadBatchProjects(), loadTaskSummaries()]);
                    }}
                    onOpenCloudAccounts={() => {
                      setDoubaoInitialTab("accounts");
                      selectWorkspace("doubao");
                    }}
                    onOpenLlmSettings={() => {
                      openSettings();
                      navigateSettingsSection("common", "#settings-global-llm");
                    }}
                    onOpenOutputDirectory={() => void openBatchOutputDirectory()}
                    requestConfirmation={requestConfirmation}
                  />
                </div>
              ) : activeWorkspace === "realtime" ? (
                <div className="realtimeDedicatedScreen">
                  <header className={realtimeProviderTab === "local" ? "realtimeUnifiedHeader compact" : "realtimeUnifiedHeader"}>
                    <div className="realtimeUnifiedTitle">
                      {realtimeProviderTab === "cloud" && (
                        <span className="realtimeUnifiedIcon">
                          <Radio size={18} strokeWidth={1.9} />
                        </span>
                      )}
                      <div>
                        <strong>实时语音对话</strong>
                        {realtimeProviderTab === "cloud" && (
                          <span>云端免显存对话 · 全局 LLM + 豆包语音合成</span>
                        )}
                      </div>
                    </div>

                    <div className="realtimeEngineSwitch" role="tablist" aria-label="实时对话通道">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={realtimeProviderTab === "local"}
                        className={realtimeProviderTab === "local" ? "active" : ""}
                        onClick={() => selectRealtimeProviderTab("local")}
                      >
                        <Cpu size={15} strokeWidth={1.9} />
                        <span>本地流式</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={realtimeProviderTab === "cloud"}
                        className={realtimeProviderTab === "cloud" ? "active" : ""}
                        onClick={() => selectRealtimeProviderTab("cloud")}
                      >
                        <Cloud size={15} strokeWidth={1.9} />
                        <span>云端对话</span>
                      </button>
                    </div>

                    <div className="realtimeUnifiedActions">
                      {realtimeProviderTab === "local" ? (
                        <>
                          {realtimeRuntimeState !== "idle" && (
                            <span className={`realtimeEngineState ${realtimeRuntimeState}`}>
                              {realtimeRuntimeState === "ready"
                                ? `${realtimeResolvedEngine === "breeze_tts2" ? "Breeze" : "VoxCPM2"} · 就绪`
                                : realtimeRuntimeState === "reserving"
                                  ? `预热中 ${realtimePrewarmStatus?.percent ?? 10}%`
                                  : "预热失败"}
                            </span>
                          )}
                          {(realtimeRuntimeState === "ready" || realtimeRuntimeState === "reserving") && (
                            <button
                              type="button"
                              className="secondaryAction realtimeHeaderAction"
                              onClick={() => releaseRealtimeRuntimeReservation(true)}
                            >
                              <Pause size={13} strokeWidth={1.9} />
                              <span>释放显存</span>
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          <span className={doubaoUsable ? "realtimeEngineState ready" : "realtimeEngineState error"}>
                            {doubaoUsable ? `${doubaoStatus?.cookies.valid ?? 0} 个豆包账号可用` : "需登录豆包账号"}
                          </span>
                          {!doubaoUsable && (
                            <button
                              type="button"
                              className="secondaryAction realtimeHeaderAction"
                              onClick={() => {
                                setDoubaoInitialTab("accounts");
                                selectWorkspace("doubao");
                              }}
                            >
                              <LogIn size={14} strokeWidth={1.9} />
                              <span>登录豆包</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="secondaryAction realtimeHeaderAction"
                            onClick={() => {
                              openSettings();
                              navigateSettingsSection("common", "#settings-global-llm");
                            }}
                          >
                            <Settings size={14} strokeWidth={1.9} />
                            <span>LLM 设置</span>
                          </button>
                        </>
                      )}
                    </div>
                  </header>

                  <div className="realtimeUnifiedBody">
                    {realtimeProviderTab === "cloud" ? (
                      <DoubaoRealtimeWorkspace
                        onOpenLlmSettings={() => {
                          openSettings();
                          navigateSettingsSection("common", "#settings-global-llm");
                        }}
                      />
                    ) : (
                      <RealtimeWorkspace
                        runtimeState={realtimeRuntimeState}
                        runtimeMessage={realtimeRuntimeMessage}
                        prewarmStatus={realtimePrewarmStatus}
                        preferredEngine={realtimeEngine}
                        resolvedEngine={realtimeResolvedEngine}
                        onSelectEngine={selectRealtimeEngine}
                        onStartPrewarm={confirmRealtimeWorkspace}
                        onReleaseRuntime={() => releaseRealtimeRuntimeReservation(true)}
                        onSwitchToCloud={() => selectRealtimeProviderTab("cloud")}
                      />
                    )}
                  </div>
                </div>
              ) : activeWorkspace === "transcription" ? (
                <TranscriptionWorkspace
                  onClose={() => selectWorkspace("creation")}
                  onOpenToolSettings={() => openSettings("tools")}
                />
              ) : activeWorkspace === "sampler" ? (
                <MediaSamplerWorkspace
                  onClose={() => selectWorkspace("creation")}
                  onOpenToolSettings={() => openSettings("tools")}
                  existingVoices={visibleManagedVoices
                    .filter((voice) => !voice.modelBinding)
                    .map((voice) => ({ id: voice.id, name: voice.name, referenceCount: voice.references.length }))}
                  onCreateVoiceFromSample={onMediaSamplerCreateVoice}
                />
              ) : activeWorkspace === "enhancement" ? (
                <EnhancementWorkspace
                  onClose={() => selectWorkspace("creation")}
                  onOpenToolSettings={() => openSettings("tools")}
                />
              ) : activeWorkspace === "assets" ? (
                renderAssetCenterWorkspace()
              ) : (
                <SeparationWorkspace
                  onClose={() => selectWorkspace("creation")}
                  onOpenToolSettings={() => openSettings("tools")}
                />
              )}
              </ErrorBoundary>
            </section>
          )}
        </section>

        <aside className={activeWorkspace === "creation" ? "rightRail" : "rightRail workspaceRailHidden"} aria-label="运行与系统监控">
          {renderSystemMonitorPanels()}
        </aside>
      </section>

      {monitorPanelOpen && (
        <div
          className="monitorDrawerOverlay"
          role="dialog"
          aria-modal="true"
          aria-label="运行与系统监控"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setMonitorPanelOpen(false);
            }
          }}
        >
          <aside className="monitorDrawer">
            <header className="monitorDrawerHeader">
              <div>
                <strong>运行与系统监控</strong>
              </div>
          <button type="button" className="modalClose" title="关闭系统监控" aria-label="关闭系统监控" onClick={() => setMonitorPanelOpen(false)}>
                <X size={18} strokeWidth={2} />
              </button>
            </header>
            <div className="monitorDrawerBody">
              {renderSystemMonitorPanels()}
            </div>
          </aside>
        </div>
      )}

      {resultVoiceSaveOpen && voiceLibrarySaveSource && (
        <div
          className="settingsOverlay"
          role="dialog"
          aria-modal="true"
          aria-label="保存音频到角色音色库"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !voiceSaving) {
              closeVoiceLibrarySaveDialog();
            }
          }}
        >
          <section className="settingsDialog resultVoiceSaveDialog">
            <header className="settingsHeader">
              <div>
                <strong>保存到角色音色库</strong>
              </div>
          <button type="button" className="modalClose" title="取消保存" aria-label="取消保存" disabled={voiceSaving} onClick={closeVoiceLibrarySaveDialog}>
                <X size={18} strokeWidth={2} />
              </button>
            </header>

            <div className="settingsBody resultVoiceSaveBody">
              <section className="resultVoiceSaveSource">
                <span className="resultVoiceSaveSourceIcon"><Waves size={18} strokeWidth={1.9} /></span>
                <div>
                  <strong>{voiceLibrarySaveSource.modelName}</strong>
                  <span title={voiceLibrarySaveSource.filePath}>{voiceLibrarySaveSource.displayName}</span>
                </div>
                <small>{voiceLibrarySaveSource.durationSeconds ? formatDuration(voiceLibrarySaveSource.durationSeconds) : "参考音频"}</small>
              </section>

              <section className="settingsGroup resultVoiceSaveModeGroup">
                <div>
                  <strong>保存方式</strong>
                  <span>加入已有角色只会新增片段，不会替换或切换当前参考。</span>
                </div>
                <div className="segmented" style={{ "--segment-count": 2 } as CSSProperties}>
                  <button
                    type="button"
                    className={resultVoiceSaveMode === "append" ? "segment active" : "segment"}
                    disabled={voiceSaving || appendableVoiceRoles.length === 0}
                    aria-pressed={resultVoiceSaveMode === "append"}
                    onClick={() => selectResultVoiceSaveMode("append")}
                  >
                    加入已有角色
                  </button>
                  <button
                    type="button"
                    className={resultVoiceSaveMode === "create" ? "segment active" : "segment"}
                    disabled={voiceSaving}
                    aria-pressed={resultVoiceSaveMode === "create"}
                    onClick={() => selectResultVoiceSaveMode("create")}
                  >
                    新建角色
                  </button>
                </div>
              </section>

              {resultVoiceSaveMode === "append" ? (
                <section className="settingsGroup resultVoiceSaveFields">
                  <label className="settingsField">
                    <span>加入到角色</span>
                    <select
                      value={resultVoiceSaveTargetId}
                      disabled={voiceSaving}
                      onChange={(event) => {
                        setResultVoiceSaveTargetId(event.target.value);
                        setResultVoiceSaveError(null);
                      }}
                    >
                      <option value="" disabled>选择一个角色</option>
                      {appendableVoiceRoles.map((voice) => (
                        <option key={voice.id} value={voice.id}>{voice.name} · {voice.references.length} 条片段</option>
                      ))}
                    </select>
                  </label>
                  <label className="settingsField">
                    <span>新参考片段名称</span>
                    <input
                      value={resultVoiceSaveName}
                      disabled={voiceSaving}
                      onChange={(event) => setResultVoiceSaveName(event.target.value)}
                    />
                  </label>
                </section>
              ) : (
                <section className="settingsGroup resultVoiceSaveFields">
                  <label className="settingsField">
                    <span>新角色名称</span>
                    <input
                      value={resultVoiceSaveName}
                      disabled={voiceSaving}
                      onChange={(event) => setResultVoiceSaveName(event.target.value)}
                    />
                  </label>
                </section>
              )}

              {resultVoiceSaveError && (
                <div role="alert" className="settingsFeedback error">
                  <AlertCircle size={16} strokeWidth={1.9} />
                  <span>{resultVoiceSaveError}</span>
                </div>
              )}
            </div>

            <footer className="settingsFooter">
              <button className="secondaryAction settingsAction" type="button" disabled={voiceSaving} onClick={closeVoiceLibrarySaveDialog}>
                <span>取消</span>
              </button>
              <span className="settingsFooterSpacer" />
              <button
                className="primaryAction settingsAction"
                type="button"
                disabled={voiceSaving || (resultVoiceSaveMode === "append" && !resultVoiceSaveTargetId)}
                onClick={() => void onSaveResultToVoiceLibrary()}
              >
                {voiceSaving ? <Loader2 className="spin" size={16} /> : <Save size={16} strokeWidth={1.9} />}
                <span>{voiceSaving ? "正在保存" : resultVoiceSaveMode === "append" ? "加入角色" : "创建角色"}</span>
              </button>
            </footer>
          </section>
        </div>
      )}

      {voiceManagerOpen && (
        <div className="settingsOverlay voiceManagerOverlay" role="dialog" aria-modal="true" aria-label="角色音色库">
          <section className="settingsDialog voiceManagerDialog">
            <header className="settingsHeader voiceManagerHeader">
              <div className="voiceManagerHeaderTitle">
                <strong>角色音色库</strong>
                <span className="voiceCountBadge">{visibleManagedVoices.length}</span>
              </div>
              <button type="button" className="modalClose" title="关闭角色音色库" aria-label="关闭角色音色库" onClick={closeVoiceManager}>
                <X size={18} strokeWidth={2} />
              </button>
            </header>
            <div className="settingsBody voiceManagerBody">
              {visibleManagedVoices.length === 0 ? (
                <div className="voiceManagerEmpty">
                  <Library size={24} strokeWidth={1.7} />
                  <strong>还没有已保存的角色</strong>
                  <span>可从左侧导入参考音频、B 站取样，或将生成结果加入音色库。</span>
                </div>
              ) : (
                <div className="voiceManagerLayout">
                  <aside className="voiceManagerList" aria-label="角色列表">
                    <div className="voiceManagerSearch">
                      <Search size={15} strokeWidth={1.9} />
                      <input value={voiceManagerQuery} onChange={(event) => setVoiceManagerQuery(event.target.value)} placeholder="搜索角色或片段" aria-label="搜索角色或片段" />
                      {voiceManagerQuery && (
                        <button
                          type="button"
                          className="voiceManagerSearchClear"
                          aria-label="清除角色搜索"
                          title="清除搜索"
                          onClick={() => setVoiceManagerQuery("")}
                        >
                          <X size={14} strokeWidth={2} />
                        </button>
                      )}
                    </div>
                    <div className="voiceManagerQuickFilters" role="group" aria-label="角色筛选">
                      <button type="button" className={voiceManagerFilter === "all" ? "active" : ""} aria-pressed={voiceManagerFilter === "all"} onClick={() => setVoiceManagerFilter("all")}>
                        <Library size={13} strokeWidth={1.9} />
                        <span>全部</span>
                        <em>{visibleManagedVoices.length}</em>
                      </button>
                      <button type="button" className={voiceManagerFilter === "favorites" ? "active" : ""} aria-pressed={voiceManagerFilter === "favorites"} onClick={() => setVoiceManagerFilter("favorites")}>
                        <Star size={13} strokeWidth={1.9} />
                        <span>收藏</span>
                        <em>{visibleFavoriteVoiceCount}</em>
                      </button>
                    </div>
                    <div className="voiceManagerListItems">
                      {filteredManagedVoices.map((voice) => (
                        <button
                          key={voice.id}
                          type="button"
                          className={voice.id === managedVoice?.id ? "voiceManagerListItem active" : "voiceManagerListItem"}
                          aria-current={voice.id === managedVoice?.id ? "true" : undefined}
                          onClick={() => void selectManagedVoice(voice)}
                        >
                          <span className="voiceAvatar hasImage" style={{ "--avatar-bg": voice.background, ...voiceAvatarStyle(voice, voiceAvatars) } as CSSProperties} aria-hidden="true" />
                          <span className="voiceManagerListCopy">
                            <strong>{voice.name}</strong>
                            <small>{voice.modelBinding ? "专属权重" : `${voice.references.length} 片段`}</small>
                          </span>
                          {voice.id === managedVoice?.id && <CheckCircle2 className="voiceManagerListCheck" size={15} strokeWidth={2.1} />}
                        </button>
                      ))}
                      {filteredManagedVoices.length === 0 && (
                        <div className="voiceManagerListNoResults">
                          <Search size={18} strokeWidth={1.7} />
                          <span>{voiceManagerFilter === "favorites" ? "还没有收藏的角色" : "没有匹配的角色"}</span>
                        </div>
                      )}
                    </div>
                  </aside>

                  {managedVoice && (() => {
                    const roleNameDirty = voiceManagerDraft.name.trim() !== managedVoice.name && voiceManagerDraft.name.trim().length > 0;
                    const toggleAvatarPicker = () => {
                      setAvatarPickerOpen((open) => {
                        if (!open && managedVoice) {
                          const saved = voiceAvatars[managedVoice.id];
                          setAvatarPickerPackId(saved?.kind === "pack" ? (saved.packId ?? "studio") : "studio");
                        }
                        return !open;
                      });
                    };
                    const inspectorFileName = formatReadableReferenceFileName(managedReference?.referenceAudio);
                    return (
                    <section className="voiceManagerDetail">
                      <div className="voiceManagerRoleHeading">
                        <div className="voiceManagerRoleIdentity">
                          <button
                            type="button"
                            className={avatarPickerOpen ? "voiceAvatarTrigger active" : "voiceAvatarTrigger"}
                            title={avatarPickerOpen ? "收起头像选择" : "点击更换角色头像"}
                            aria-label={avatarPickerOpen ? "收起头像选择" : "更换角色头像"}
                            aria-expanded={avatarPickerOpen}
                            onClick={toggleAvatarPicker}
                          >
                            <span className="voiceAvatar voiceAvatarRole hasImage" style={{ "--avatar-bg": managedVoice.background, ...voiceAvatarStyle(managedVoice, voiceAvatars) } as CSSProperties} aria-hidden="true" />
                            <span className="voiceAvatarTriggerBadge" aria-hidden="true">
                              <Palette size={11} strokeWidth={2.2} />
                            </span>
                          </button>

                          <div className="voiceManagerRoleNameBlock">
                            <div className="voiceRoleNameRow">
                              <div className={roleNameDirty ? "voiceRoleNameInputWrap dirty" : "voiceRoleNameInputWrap"}>
                                <input
                                  type="text"
                                  className="voiceRoleNameInput"
                                  value={voiceManagerDraft.name}
                                  disabled={voiceManagerAction !== null}
                                  placeholder="输入角色名称"
                                  aria-label="角色名称"
                                  title="点击直接修改角色名称，按 Enter 保存"
                                  onChange={(event) => setVoiceManagerDraft((draft) => ({ ...draft, name: event.target.value }))}
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter" && voiceManagerDraft.name.trim() && voiceManagerDirty) {
                                      event.preventDefault();
                                      void onSaveVoiceManagerDetails();
                                    } else if (event.key === "Escape") {
                                      event.preventDefault();
                                      setVoiceManagerDraft((draft) => ({ ...draft, name: managedVoice.name }));
                                      event.currentTarget.blur();
                                    }
                                  }}
                                />
                                <Pencil className="voiceRoleNamePencil" size={13} strokeWidth={2} aria-hidden="true" />
                              </div>
                              {roleNameDirty && (
                                <button
                                  type="button"
                                  className="primaryAction voiceRoleRenameConfirm"
                                  disabled={voiceManagerAction !== null}
                                  onClick={() => void onSaveVoiceManagerDetails()}
                                >
                                  {voiceManagerAction === "save" ? <Loader2 className="spin" size={13} /> : <CheckCircle2 size={13} strokeWidth={2.2} />}
                                  <span>保存改名</span>
                                </button>
                              )}
                            </div>
                            <div className="voiceRoleSubMeta">
                              <span className={managedVoice.activeReferenceId ? "voiceRoleStatusPill ready" : "voiceRoleStatusPill"}>
                                <i aria-hidden="true" />
                                {managedVoice.modelBinding ? "模型专属权重" : managedVoice.activeReferenceId ? "就绪" : "待添加片段"}
                              </span>
                              {!managedVoice.modelBinding && (
                                <span className="voiceManagerRoleMeta">{managedVoice.references.length} 个参考片段</span>
                              )}
                              <button
                                type="button"
                                className="voiceInlineAvatarLink"
                                onClick={toggleAvatarPicker}
                              >
                                <Palette size={12} strokeWidth={2} />
                                <span>{avatarPickerOpen ? "收起头像" : "更换头像"}</span>
                              </button>
                            </div>
                          </div>
                        </div>

                        <div className="voiceManagerRoleActions">
                          <button
                            className="secondaryAction voiceUseNowButton"
                            type="button"
                            disabled={voiceManagerAction !== null}
                            onClick={() => void onUseManagedVoiceAndClose()}
                            title="选用此角色并返回创作台"
                          >
                            <CheckCircle2 size={15} strokeWidth={1.9} />
                            <span>选用</span>
                          </button>
                          <button
                            className={voiceFavoriteIds.includes(managedVoice.id) ? "pathPickButton voiceFavoriteButton active" : "pathPickButton voiceFavoriteButton"}
                            type="button"
                            aria-pressed={voiceFavoriteIds.includes(managedVoice.id)}
                            title={voiceFavoriteIds.includes(managedVoice.id) ? "取消收藏" : "收藏角色"}
                            onClick={() => toggleVoiceFavorite(managedVoice.id)}
                          >
                            <Star size={15} strokeWidth={1.9} fill={voiceFavoriteIds.includes(managedVoice.id) ? "currentColor" : "none"} />
                            <span>{voiceFavoriteIds.includes(managedVoice.id) ? "已收藏" : "收藏"}</span>
                          </button>
                          {!managedVoice.modelBinding && (
                            <button className="pathPickButton" type="button" disabled={voiceManagerAction !== null} onClick={() => void onAddVoiceReference()} title="为该角色追加一条参考片段">
                              {voiceManagerAction === "add-reference" ? <Loader2 className="spin" size={15} /> : <Plus size={15} strokeWidth={1.9} />}
                              <span>添加片段</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {avatarPickerOpen && (() => {
                        const activeAvatarPack = resolveVoiceAvatarPack(avatarPickerPackId);
                        const currentAvatar = voiceAvatarFor(managedVoice, voiceAvatars);
                        return (
                          <section className="voiceAvatarPickerDrawer" aria-label="选择角色头像">
                            <div className="voiceAvatarPickerTop">
                              <div className="voiceAvatarPackTabs" role="tablist" aria-label="内置头像包">
                                {VOICE_AVATAR_PACKS.map((pack) => {
                                  const active = pack.id === activeAvatarPack.id;
                                  return (
                                    <button
                                      key={pack.id}
                                      type="button"
                                      role="tab"
                                      aria-selected={active}
                                      className={active ? "voiceAvatarPackTab active" : "voiceAvatarPackTab"}
                                      onClick={() => setAvatarPickerPackId(pack.id)}
                                    >
                                      <span>{pack.label}</span>
                                      <small>{pack.count}</small>
                                      {pack.badge && <em className="voiceAvatarPackBadge">{pack.badge}</em>}
                                    </button>
                                  );
                                })}
                              </div>
                              <div className="voiceAvatarPickerTopActions">
                                <button className="secondaryAction voiceAvatarUploadBtn" type="button" onClick={() => avatarFileInputRef.current?.click()}>
                                  <Upload size={14} strokeWidth={1.9} />
                                  <span>自定义图片</span>
                                </button>
                                <input ref={avatarFileInputRef} type="file" accept="image/*" aria-label="上传自定义头像" hidden onChange={onCustomAvatarSelected} />
                              </div>
                            </div>
                            <div
                              className={activeAvatarPack.id === "studio" ? "voiceAvatarPickerGrid studioPack" : "voiceAvatarPickerGrid"}
                              role="list"
                              aria-label={activeAvatarPack.label}
                            >
                              {Array.from({ length: activeAvatarPack.count }, (_, index) => {
                                const currentPackId = currentAvatar.kind === "pack" ? (currentAvatar.packId ?? "classic") : null;
                                const selected = currentPackId === activeAvatarPack.id && currentAvatar.kind === "pack" && currentAvatar.index === index;
                                const optionLabel = activeAvatarPack.names?.[index] ?? `${activeAvatarPack.label} ${index + 1}`;
                                return (
                                  <button
                                    key={`${activeAvatarPack.id}-${index}`}
                                    className={selected ? "voiceAvatarOption selected" : "voiceAvatarOption"}
                                    type="button"
                                    title={optionLabel}
                                    aria-label={optionLabel}
                                    aria-pressed={selected}
                                    onClick={() => selectVoiceAvatar(index, activeAvatarPack.id)}
                                    style={voiceAvatarPackStyle(activeAvatarPack.id, index)}
                                  >
                                    {selected && <CheckCircle2 size={16} strokeWidth={2.4} />}
                                  </button>
                                );
                              })}
                            </div>
                          </section>
                        );
                      })()}

                      <div className="voiceManagerWorkspaceGrid">
                        {managedVoice.references.length > 0 ? (
                          <section className="voiceReferenceSection" aria-label="参考片段">
                            <div className="voiceReferenceHeading">
                              <strong>参考片段</strong>
                              <small>{managedVoice.references.length} / 24</small>
                            </div>
                            <div className="voiceReferenceList">
                              {managedVoice.references.map((reference) => {
                                const isSelected = reference.id === managedReference?.id;
                                const isActive = reference.id === managedVoice.activeReferenceId;
                                const isPreviewing = reference.id === voiceManagerPreviewId;
                                const readableFileName = formatReadableReferenceFileName(reference.referenceAudio);
                                return (
                                  <article
                                    key={reference.id}
                                    className={isSelected ? "voiceReferenceCard selected" : "voiceReferenceCard"}
                                    role="group"
                                    tabIndex={0}
                                    aria-label={`参考片段：${reference.name}${isSelected ? "，当前选中" : ""}`}
                                    onClick={() => void selectManagedReference(reference.id)}
                                    onKeyDown={(event) => {
                                      if (event.target !== event.currentTarget) {
                                        return;
                                      }
                                      if (event.key === "Enter" || event.key === " ") {
                                        event.preventDefault();
                                        void selectManagedReference(reference.id);
                                      }
                                    }}
                                  >
                                    <div className="voiceReferenceCardTopline">
                                      <div className="voiceReferenceCardIdentity">
                                        <button
                                          className={isPreviewing && voiceManagerPreviewPlaying ? "voiceReferencePlay isPlaying" : "voiceReferencePlay"}
                                          type="button"
                                          disabled={voiceManagerAction !== null || voiceManagerPreviewLoading}
                                          title={isPreviewing && voiceManagerPreviewPlaying ? "暂停试听" : "试听片段"}
                                          aria-label={isPreviewing && voiceManagerPreviewPlaying ? `暂停试听 ${reference.name}` : `试听 ${reference.name}`}
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            void toggleVoiceManagerPreview(reference);
                                          }}
                                        >
                                          {isPreviewing && voiceManagerPreviewPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
                                        </button>
                                        <div className="voiceReferenceCardTitle">
                                          <strong>{reference.name}</strong>
                                          {readableFileName && (
                                            <span className="voiceReferenceFile" title={reference.referenceAudio}>{readableFileName}</span>
                                          )}
                                        </div>
                                      </div>
                                      {isActive && <span className="voiceReferenceBadge">当前</span>}
                                    </div>
                                    <div className="voiceReferenceWaveformWrap">
                                      {isSelected ? (
                                        <AudioWaveform
                                          className="voiceReferenceWaveform"
                                          peaks={voiceManagerPreviewPeaks}
                                          status={voiceManagerPreviewWaveformStatus}
                                          theme={theme}
                                          progressRatio={voiceManagerPreviewDuration > 0 ? voiceManagerPreviewTime / voiceManagerPreviewDuration : 0}
                                          ariaLabel="试听参考片段波形"
                                        />
                                      ) : (
                                        <div className="voiceReferenceWaveformPlaceholder"><Waves size={13} strokeWidth={1.8} /><span>点击选中查看波形</span></div>
                                      )}
                                    </div>
                                    {(!isActive || managedVoice.references.length > 1) && (
                                      <div className="voiceReferenceCardActions">
                                        {!isActive && (
                                          <button
                                            className="secondaryAction voiceReferenceCardAction"
                                            type="button"
                                            disabled={voiceManagerAction !== null}
                                            onClick={(event) => {
                                              event.stopPropagation();
                                              void onActivateManagedReference(reference.id);
                                            }}
                                          >
                                            <span>设为当前</span>
                                          </button>
                                        )}
                                        {managedVoice.references.length > 1 && (
                                          <button
                                            className="voiceReferenceDelete"
                                            type="button"
                                            title={`删除参考片段 ${reference.name}`}
                                            disabled={voiceManagerAction !== null}
                                            onClick={(event) => {
                                              event.stopPropagation();
                                              void onDeleteManagedReference(reference.id);
                                            }}
                                          >
                                            <Trash2 size={14} strokeWidth={1.9} />
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </article>
                                );
                              })}
                            </div>
                          </section>
                        ) : (
                          <section className="voiceReferenceSection voiceReferenceEmptySection">
                            <div className="voiceReferenceEmptyIcon"><Waves size={20} strokeWidth={1.7} /></div>
                            <strong>暂无参考片段</strong>
                            <span>点击上方“添加片段”导入音频后即可试听。</span>
                          </section>
                        )}

                        <aside className="voiceManagerInspector" aria-label="片段详情">
                          <div className="voiceInspectorHeading">
                            <div className="voiceInspectorTitle">
                              <strong>{managedReference?.name ?? "模型权重角色"}</strong>
                              {inspectorFileName && <span title={managedReference?.referenceAudio}>{inspectorFileName}</span>}
                            </div>
                            {managedReference && managedVoice.activeReferenceId === managedReference.id && (
                              <span className="voiceInspectorActiveBadge"><CheckCircle2 size={13} strokeWidth={2} />当前生成</span>
                            )}
                          </div>

                          {managedReference ? (
                            <>
                              <div className="voiceInspectorPlayer">
                                <button className="voiceInspectorPlay" type="button" disabled={voiceManagerAction !== null || voiceManagerPreviewLoading} onClick={() => void toggleVoiceManagerPreview(managedReference)} title={voiceManagerPreviewPlaying ? "暂停试听" : "播放试听"}>
                                  {voiceManagerPreviewLoading ? <Loader2 className="spin" size={16} /> : voiceManagerPreviewPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                                </button>
                                <div>
                                  <strong>{voiceManagerPreviewPlaying ? "正在试听" : "试听当前片段"}</strong>
                                  <span>
                                    {voiceManagerPreviewId === managedReference.id && voiceManagerPreviewDuration > 0
                                      ? `${formatDuration(voiceManagerPreviewTime)} / ${formatDuration(voiceManagerPreviewDuration)}`
                                      : managedReferenceQuality?.duration_seconds
                                        ? formatDuration(managedReferenceQuality.duration_seconds)
                                        : "点击播放"}
                                  </span>
                                </div>
                              </div>
                              <div className={`voiceInspectorQualityCard status-${managedReferenceQuality?.status ?? "unknown"}`}>
                                <div className="voiceInspectorQualityHeader">
                                  <strong>
                                    <Gauge size={14} strokeWidth={2} />质量体检
                                  </strong>
                                  <span className={`voiceInspectorQualityBadge status-${managedReferenceQuality?.status ?? "unknown"}`}>
                                    {managedReferenceQualityLoading
                                      ? "检查中…"
                                      : managedReferenceQuality
                                        ? voiceQualityLabel(managedReferenceQuality)
                                        : "未检测"}
                                  </span>
                                </div>
                                {managedReferenceQuality && managedReferenceQuality.exists && (
                                  <div className="voiceInspectorQualityStats">
                                    {managedReferenceQuality.duration_seconds !== null && managedReferenceQuality.duration_seconds !== undefined && (
                                      <span>{managedReferenceQuality.duration_seconds.toFixed(1)}s</span>
                                    )}
                                    {managedReferenceQuality.sample_rate ? (
                                      <span>{(managedReferenceQuality.sample_rate / 1000).toFixed(1).replace(/\.0$/, "")} kHz</span>
                                    ) : null}
                                    {managedReferenceQuality.channels ? (
                                      <span>{managedReferenceQuality.channels === 1 ? "单声道" : `${managedReferenceQuality.channels} 声道`}</span>
                                    ) : null}
                                    {managedReferenceQuality.silence_ratio !== null && managedReferenceQuality.silence_ratio !== undefined && (
                                      <span>静音 {Math.round(managedReferenceQuality.silence_ratio * 100)}%</span>
                                    )}
                                  </div>
                                )}
                                {managedReferenceQuality && managedReferenceQuality.warnings.length > 0 && (
                                  <ul className="voiceInspectorQualityWarnings">
                                    {managedReferenceQuality.warnings.map((warning) => (
                                      <li key={warning}>{warning}</li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                              <div className="voiceInspectorActionRow">
                                <button className="pathPickButton" type="button" disabled={voiceManagerAction !== null || recognizingVoiceIds.includes(managedReferenceRecognitionKey)} onClick={() => void onReplaceVoiceReference()}>
                                  {voiceManagerAction === "replace-audio" ? <Loader2 className="spin" size={14} /> : <Upload size={14} strokeWidth={1.9} />}
                                  <span>替换片段</span>
                                </button>
                                <button
                                  className="secondaryAction voiceReferenceTrimButton"
                                  type="button"
                                  title={managedReference.referenceAudioManaged ? "在应用内试听并重新裁切此片段" : "外部路径请先替换或重新导入后再裁切"}
                                  disabled={voiceManagerAction !== null || !managedReference.referenceAudioManaged || recognizingVoiceIds.includes(managedReferenceRecognitionKey)}
                                  onClick={() => void onTrimManagedVoiceReference()}
                                >
                                  {voiceManagerAction === "trim-reference" ? <Loader2 className="spin" size={14} /> : <Waves size={14} strokeWidth={1.9} />}
                                  <span>裁切片段</span>
                                </button>
                              </div>
                              <div className="voiceInspectorActionRow">
                                <button
                                  className={voiceCleanPanelOpen ? "pathPickButton active" : "pathPickButton"}
                                  type="button"
                                  disabled={voiceManagerAction !== null || !managedReference.referenceAudio}
                                  onClick={() => setVoiceCleanPanelOpen((open) => !open)}
                                >
                                  {voiceManagerAction === "clean-vocal" ? <Loader2 className="spin" size={14} /> : <Sparkles size={14} strokeWidth={1.9} />}
                                  <span>{voiceManagerAction === "clean-vocal" ? "正在净化" : "提取干净人声"}</span>
                                </button>
                                <button
                                  className="secondaryAction voiceReferenceTrimButton"
                                  type="button"
                                  title="在资源管理器中显示音频文件"
                                  disabled={voiceManagerAction !== null || !managedReference.referenceAudio || !window.desktopFiles?.revealInFolder}
                                  onClick={() => void onRevealManagedReferenceFolder()}
                                >
                                  <FolderOpen size={14} strokeWidth={1.9} />
                                  <span>打开位置</span>
                                </button>
                              </div>
                              {voiceCleanPanelOpen && (
                                <div className="voiceInspectorCleanPanel">
                                  <label className="settingsField">
                                    <span>净化模式</span>
                                    <select
                                      disabled={voiceManagerAction !== null}
                                      value={voiceCleanMode}
                                      onChange={(event) => setVoiceCleanMode(event.target.value as VocalCleanMode)}
                                    >
                                      <option value="separate_and_denoise" disabled={!voiceCleanCapabilities?.separation_ready}>
                                        去 BGM + 降噪（推荐）{!voiceCleanCapabilities?.separation_ready ? " [未装分轨模型]" : ""}
                                      </option>
                                      <option value="separate_vocals" disabled={!voiceCleanCapabilities?.separation_ready}>
                                        仅去 BGM（MDX-Net）{!voiceCleanCapabilities?.separation_ready ? " [未装分轨模型]" : ""}
                                      </option>
                                      <option value="denoise">
                                        仅轻量降噪（{voiceCleanCapabilities?.native_deepfilter_ready ? "DeepFilterNet3 极速" : voiceCleanCapabilities?.enhancement_ready ? "本地降噪" : "FFmpeg 回退"}）
                                      </option>
                                      <option value="ffmpeg_basic">基础语音滤镜（FFmpeg）</option>
                                    </select>
                                  </label>
                                  <label className="settingsField">
                                    <span>保存方式</span>
                                    <select
                                      disabled={voiceManagerAction !== null}
                                      value={voiceCleanApplyMode}
                                      onChange={(event) => setVoiceCleanApplyMode(event.target.value as "append" | "replace")}
                                    >
                                      <option value="append">另存为新片段并设为当前（保留原音频）</option>
                                      <option value="replace">直接替换当前参考片段</option>
                                    </select>
                                  </label>
                                  <label className="voiceInspectorCleanCheck">
                                    <input
                                      type="checkbox"
                                      checked={voiceCleanTrimSilence}
                                      disabled={voiceManagerAction !== null}
                                      onChange={(event) => setVoiceCleanTrimSilence(event.target.checked)}
                                    />
                                    <span>同时裁剪首尾静音空白</span>
                                  </label>
                                  {!voiceCleanCapabilities?.separation_ready && (
                                    <button
                                      type="button"
                                      className="voiceInlineRecognizeBtn"
                                      onClick={() => openSettings("tools")}
                                    >
                                      <Download size={12} strokeWidth={2} />
                                      <span>前往语音工具安装分轨模型（解锁去 BGM）</span>
                                    </button>
                                  )}
                                  <button
                                    className="primaryAction voiceInspectorCleanRun"
                                    type="button"
                                    disabled={voiceManagerAction !== null}
                                    onClick={() => void onCleanManagedVoiceReference()}
                                  >
                                    {voiceManagerAction === "clean-vocal" ? <Loader2 className="spin" size={14} /> : <Wand2 size={14} />}
                                    <span>{voiceManagerAction === "clean-vocal" ? "正在提取干净人声…" : "开始提取干净人声"}</span>
                                  </button>
                                </div>
                              )}
                              <div className="voiceInspectorDivider" />
                              <label className="settingsField">
                                <span>片段名称</span>
                                <input disabled={voiceManagerAction !== null} value={voiceManagerDraft.referenceName} onChange={(event) => setVoiceManagerDraft((draft) => ({ ...draft, referenceName: event.target.value }))} />
                              </label>
                              <label className="settingsField voiceManagerPromptField">
                                <div className="voicePromptLabelRow">
                                  <span>参考原文</span>
                                  <button className="voiceInlineRecognizeBtn" type="button" disabled={voiceManagerAction !== null || !managedReference.referenceAudio || recognizingVoiceIds.includes(managedReferenceRecognitionKey)} onClick={() => void onRecognizeManagedVoiceReference()}>
                                    {voiceManagerAction === "recognize" || recognizingVoiceIds.includes(managedReferenceRecognitionKey) ? <Loader2 className="spin" size={12} /> : <Wand2 size={12} strokeWidth={2} />}
                                    <span>{recognizingVoiceIds.includes(managedReferenceRecognitionKey) ? "识别中…" : "自动识别"}</span>
                                  </button>
                                </div>
                                <textarea
                                  value={voiceManagerDraft.referenceText}
                                  placeholder="填写这条参考音频实际说的内容"
                                  disabled={voiceManagerAction !== null || recognizingVoiceIds.includes(managedReferenceRecognitionKey)}
                                  onChange={(event) => setVoiceManagerDraft((draft) => ({ ...draft, referenceText: event.target.value }))}
                                />
                              </label>
                              <button
                                className="voiceRepairButton"
                                type="button"
                                title="将当前托管参考音频转换为单声道 PCM 16-bit WAV，不会改动原始生成文件"
                                disabled={voiceManagerAction !== null || !managedReference.referenceAudioManaged || !managedReference.referenceAudio}
                                onClick={() => void onRepairManagedVoiceAudio()}
                              >
                                {voiceManagerAction === "repair-audio" ? <Loader2 className="spin" size={14} /> : <Gauge size={14} strokeWidth={1.9} />}
                                <span>{voiceManagerAction === "repair-audio" ? "正在修复" : "修复音频格式"}</span>
                              </button>
                            </>
                          ) : (
                            <div className="voiceInspectorModelCard"><Cpu size={18} strokeWidth={1.7} /><div><strong>模型专属权重</strong><span>此角色由模型权重直接驱动。</span></div></div>
                          )}

                          <div className="voiceManagerMetadata">
                            <span>{voiceSourceLabel(managedVoice.sourceType)}</span>
                            {managedVoice.modelBinding && <span>{modelIdentifierLabel(managedVoice.modelBinding.modelId)}</span>}
                            <span>{voiceAuthorizationLabel(managedVoice.authorizationStatus)}</span>
                          </div>
                        </aside>
                      </div>
                    </section>
                    );
                  })()}
                </div>
              )}

              {(voiceManagerError || voiceManagerMessage) && (
                <div role={voiceManagerError ? "alert" : "status"} aria-live={voiceManagerError ? "assertive" : "polite"} className={voiceManagerError ? "settingsFeedback error" : "settingsFeedback"}>
                  {voiceManagerError ? <AlertCircle size={16} strokeWidth={1.9} /> : <CheckCircle2 size={16} strokeWidth={1.9} />}
                  <span>{voiceManagerError ?? voiceManagerMessage}</span>
                </div>
              )}
            </div>

            <footer className="settingsFooter voiceManagerFooter">
              {managedVoice && (
                <button className="secondaryAction voiceManagerDelete" type="button" disabled={voiceManagerAction !== null} onClick={() => void onDeleteManagedVoice()}>
                  {voiceManagerAction === "delete" ? <Loader2 className="spin" size={16} /> : <Trash2 size={16} strokeWidth={1.9} />}
                  <span>删除档案</span>
                </button>
              )}
              <div className={voiceManagerDirty ? "voiceManagerSaveState dirty" : "voiceManagerSaveState"}>
                <span className="voiceManagerSaveDot" />
                <span>{voiceManagerDirty ? "有未保存修改" : "已保存"}</span>
              </div>
              <span className="settingsFooterSpacer" />
              <button className="secondaryAction settingsAction" type="button" disabled={voiceManagerAction !== null || voiceImporting} onClick={() => void onImportVoice()}>
                {voiceImporting ? <Loader2 className="spin" size={16} /> : <Plus size={16} strokeWidth={1.9} />}
                <span>导入本地音频</span>
              </button>
              <button className="secondaryAction settingsAction" type="button" disabled={voiceManagerAction !== null} onClick={() => void onImportVoicePackage()}>
                {voiceManagerAction === "import" ? <Loader2 className="spin" size={16} /> : <Download size={16} strokeWidth={1.9} />}
                <span>导入音色包</span>
              </button>
              {managedVoice && (
                <button className="secondaryAction settingsAction" type="button" title={managedVoice.modelBinding ? "模型专属权重不能导出为普通音色包" : undefined} disabled={voiceManagerAction !== null || Boolean(managedVoice.modelBinding)} onClick={() => void onExportVoicePackage()}>
                  {voiceManagerAction === "export" ? <Loader2 className="spin" size={16} /> : <Upload size={16} strokeWidth={1.9} />}
                  <span>导出音色包</span>
                </button>
              )}
              <button className="primaryAction settingsAction" type="button" disabled={!managedVoice || voiceManagerAction !== null || !voiceManagerDirty} onClick={() => void onSaveVoiceManagerDetails()}>
                {voiceManagerAction === "save" ? <Loader2 className="spin" size={16} /> : <Save size={16} strokeWidth={1.9} />}
                <span>{voiceManagerAction === "save" ? "正在保存" : voiceManagerDirty ? "保存修改" : "已保存"}</span>
              </button>
            </footer>
          </section>
        </div>
      )}

      {referenceAudioEditor && (
        <div
          className="settingsOverlay referenceAudioEditorOverlay"
          role="dialog"
          aria-modal="true"
          aria-label="裁切参考音频"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !referenceAudioEditorSaving) {
              closeReferenceAudioEditor();
            }
          }}
        >
          <section className="settingsDialog referenceAudioEditorDialog">
            <header className="settingsHeader">
              <div>
                <strong>参考音频裁切</strong>
              </div>
              <button type="button" className="modalClose" title="取消导入" aria-label="取消导入" disabled={referenceAudioEditorSaving} onClick={closeReferenceAudioEditor}>
                <X size={18} strokeWidth={2} />
              </button>
            </header>

            <div className="settingsBody referenceAudioEditorBody">
              <section className="referenceAudioFileCard">
                <div>
                  <strong>{getFileBaseName(referenceAudioEditor.sourcePath)}</strong>
                  <span title={referenceAudioEditor.sourcePath}>{referenceAudioEditor.sourcePath}</span>
                </div>
                <span className="referenceAudioDuration">
                  {referenceAudioEditor.durationSeconds > 0 ? `原始时长 ${formatDuration(referenceAudioEditor.durationSeconds)}` : "正在读取时长"}
                </span>
              </section>

              <section className="referenceAudioPlayer" aria-label="参考音频预览">
                <button
                  className="playButton referenceAudioPlayButton"
                  type="button"
                  disabled={referenceAudioEditor.durationSeconds <= 0}
                  title={referenceAudioPreviewPlaying ? "暂停试听" : "播放试听"}
                  onClick={() => void toggleReferenceAudioPreview()}
                >
                  {referenceAudioPreviewPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                </button>
                <div className="referenceAudioPlayerInfo">
                  <strong>{referenceAudioPreviewPlaying ? "正在试听" : "试听参考音频"}</strong>
                  <span>{formatDuration(referenceAudioPreviewTime)} / {formatDuration(referenceAudioEditor.durationSeconds)}</span>
                </div>
                <audio
                  ref={referenceAudioPreviewRef}
                  src={referenceAudioEditor.previewUrl}
                  preload="metadata"
                  onLoadedMetadata={(event) => onReferenceAudioMetadataLoaded(event.currentTarget.duration)}
                  onTimeUpdate={(event) => onReferenceAudioPreviewTimeUpdate(event.currentTarget.currentTime)}
                  onPlay={() => setReferenceAudioPreviewPlaying(true)}
                  onPause={() => setReferenceAudioPreviewPlaying(false)}
                  onEnded={() => setReferenceAudioPreviewPlaying(false)}
                  onError={() => setReferenceAudioEditorError("这条音频无法在应用内播放，请检查编码或换一个文件。")}
                />
              </section>

              <section className="referenceAudioTrimCard">
                <div className="referenceAudioTrimHeading">
                  <div>
                    <strong>保留片段</strong>
                    <span>当前选区 {referenceAudioSelectionDuration.toFixed(1)} 秒</span>
                  </div>
                  <button
                    className="secondaryAction referenceAudioResetButton"
                    type="button"
                    disabled={referenceAudioEditor.durationSeconds <= 0 || referenceAudioEditorSaving}
                    onClick={() => setReferenceAudioEditor((editor) => editor ? { ...editor, trimStartSeconds: 0, trimEndSeconds: editor.durationSeconds } : editor)}
                  >
                    <span>保留完整音频</span>
                  </button>
                </div>
                <AudioWaveform
                  className="referenceAudioWaveform"
                  peaks={referenceAudioWaveformPeaks}
                  status={referenceAudioWaveformStatus}
                  theme={theme}
                  durationSeconds={referenceAudioEditor.durationSeconds}
                  progressRatio={referenceAudioEditor.durationSeconds > 0 ? referenceAudioPreviewTime / referenceAudioEditor.durationSeconds : 0}
                  selectionStartRatio={referenceAudioEditor.durationSeconds > 0 ? referenceAudioEditor.trimStartSeconds / referenceAudioEditor.durationSeconds : 0}
                  selectionEndRatio={referenceAudioEditor.durationSeconds > 0 ? referenceAudioEditor.trimEndSeconds / referenceAudioEditor.durationSeconds : 1}
                  editableSelection
                  onSeekRatio={seekReferenceAudioPreview}
                  onSelectionChange={updateReferenceAudioTrimRatio}
                  onSelectionMove={updateReferenceAudioTrimRange}
                  onSelectionRangeChange={updateReferenceAudioTrimRange}
                  ariaLabel="参考音频真实波形，直接鼠标拖拽框选范围，滚轮缩放，点击定位试听"
                />
                <div className="referenceAudioTrimControls">
                  <label className="settingsField">
                    <span>起点（秒）</span>
                    <input
                      type="number"
                      min="0"
                      max={Math.max(0, referenceAudioEditor.trimEndSeconds - 0.1)}
                      step="0.1"
                      disabled={referenceAudioEditor.durationSeconds <= 0 || referenceAudioEditorSaving}
                      value={Number(referenceAudioEditor.trimStartSeconds.toFixed(1))}
                      onChange={(event) => updateReferenceAudioTrim("start", event.target.value)}
                    />
                  </label>
                  <label className="settingsField">
                    <span>终点（秒）</span>
                    <input
                      type="number"
                      min={Math.min(referenceAudioEditor.durationSeconds, referenceAudioEditor.trimStartSeconds + 0.1)}
                      max={referenceAudioEditor.durationSeconds || undefined}
                      step="0.1"
                      disabled={referenceAudioEditor.durationSeconds <= 0 || referenceAudioEditorSaving}
                      value={Number(referenceAudioEditor.trimEndSeconds.toFixed(1))}
                      onChange={(event) => updateReferenceAudioTrim("end", event.target.value)}
                    />
                  </label>
                </div>
                <div className="referenceAudioSliders" aria-label="裁切选区滑块">
                  <label>
                    <span>起点</span>
                    <input
                      type="range"
                      min="0"
                      max={Math.max(0, referenceAudioEditor.trimEndSeconds - 0.1)}
                      step="0.1"
                      disabled={referenceAudioEditor.durationSeconds <= 0 || referenceAudioEditorSaving}
                      value={referenceAudioEditor.trimStartSeconds}
                      onChange={(event) => updateReferenceAudioTrim("start", event.target.value)}
                    />
                  </label>
                  <label>
                    <span>终点</span>
                    <input
                      type="range"
                      min={Math.min(referenceAudioEditor.durationSeconds, referenceAudioEditor.trimStartSeconds + 0.1)}
                      max={referenceAudioEditor.durationSeconds || undefined}
                      step="0.1"
                      disabled={referenceAudioEditor.durationSeconds <= 0 || referenceAudioEditorSaving}
                      value={referenceAudioEditor.trimEndSeconds}
                      onChange={(event) => updateReferenceAudioTrim("end", event.target.value)}
                    />
                  </label>
                </div>
              </section>

              <section className="referenceAudioAdvice">
                <Info size={17} strokeWidth={1.9} />
                <div>
                  <strong>推荐选择干净的单人语音</strong>
                  <span>{referenceAudioRecommendation(selectedModel)}</span>
                  <span>尽量避开背景音乐、多人对话、长停顿与明显混响；裁切后的片段会以 WAV 托管，不会改动原文件。</span>
                </div>
              </section>

              <label className="settingsField referenceAudioNameField">
                <span>{referenceAudioEditor.target.kind === "create" ? "角色名称" : "参考片段名称"}</span>
                <input
                  value={referenceAudioEditor.name}
                  disabled={referenceAudioEditorSaving}
                  onChange={(event) => setReferenceAudioEditor((editor) => editor ? { ...editor, name: event.target.value } : editor)}
                />
              </label>

              <label className="referenceAudioAsrOption">
                <input
                  type="checkbox"
                  checked={referenceAudioEditor.autoRecognize}
                  disabled={referenceAudioEditorSaving}
                  onChange={(event) => setReferenceAudioEditor((editor) => editor ? { ...editor, autoRecognize: event.target.checked } : editor)}
                />
                <span>
                  <strong>保存后识别参考文字（ASR）</strong>
                  <small>按当前本地 ASR 识别选中片段，后续可在音色库校对。</small>
                </span>
              </label>

              {referenceAudioEditorError && (
                <div role="alert" className="settingsFeedback error">
                  <AlertCircle size={16} strokeWidth={1.9} />
                  <span>{referenceAudioEditorError}</span>
                </div>
              )}
            </div>

            <footer className="settingsFooter">
              <button className="secondaryAction settingsAction" type="button" disabled={referenceAudioEditorSaving} onClick={closeReferenceAudioEditor}>
                <span>取消</span>
              </button>
              <span className="settingsFooterSpacer" />
              <button
                className="primaryAction settingsAction"
                type="button"
                disabled={referenceAudioEditorSaving || referenceAudioEditor.durationSeconds <= 0}
                onClick={() => void saveReferenceAudioEditor()}
              >
                {referenceAudioEditorSaving ? <Loader2 className="spin" size={16} /> : <Save size={16} strokeWidth={1.9} />}
                <span>{referenceAudioEditorSaving ? "正在保存" : referenceAudioEditor.target.kind === "create" ? "创建角色" : referenceAudioEditor.target.kind === "append" ? "添加参考片段" : referenceAudioEditor.target.kind === "trim" ? "保存裁切" : "保存替换"}</span>
              </button>
            </footer>
          </section>
        </div>
      )}

      {audioLibraryOpen && (
        <div className="settingsOverlay" role="dialog" aria-modal="true" aria-label="音频资产库">
          <section className="settingsDialog audioLibraryDialog">
            <header className="settingsHeader">
              <div>
                <strong>音频资产库</strong>
                <span>受监控输出目录</span>
              </div>
              <button type="button" className="modalClose" title="关闭" aria-label="关闭音频资产库" onClick={() => setAudioLibraryOpen(false)}>
                <X size={18} strokeWidth={2} />
              </button>
            </header>

            <div className="settingsBody audioLibraryBody">
              <div className="audioLibraryControls">
                <label className="audioLibraryField audioLibrarySearchField">
                  <span>搜索音频</span>
                    <input
                      aria-label="搜索音频资产"
                      value={audioLibrarySearch}
                    placeholder="文件名、模型、文本或项目名称"
                    onChange={(event) => setAudioLibrarySearch(event.target.value)}
                  />
                </label>
                <label className="audioLibraryField">
                  <span>来源</span>
                    <select aria-label="按来源筛选音频资产" value={audioLibrarySource} onChange={(event) => setAudioLibrarySource(event.target.value)}>
                    <option value="all">全部来源</option>
                    <option value="local">本地语音合成</option>
                    <option value="cloud">云端语音合成</option>
                    <option value="monitored">监控目录文件</option>
                  </select>
                </label>
                <button type="button" className="pathPickButton audioLibraryRefresh" disabled={audioLibraryLoading || audioLibraryAction !== null} onClick={() => void loadAudioAssets()}>
                  {audioLibraryLoading ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} strokeWidth={1.9} />}
                  <span>刷新</span>
                </button>
              </div>

              <div className="audioLibraryCount">
                <span>显示 {visibleAudioAssets.length} / {audioAssets.length} 个音频资产</span>
                <span>每 5 秒同步受监控目录；删除会移除实体文件</span>
              </div>

              {audioLibraryLoading && audioAssets.length === 0 ? (
                <div className="audioLibrarySkeleton" aria-label="正在读取音频资产">
                  <span />
                  <span />
                  <span />
                </div>
              ) : visibleAudioAssets.length === 0 ? (
                <div className="audioLibraryEmpty">
                  <Library size={22} strokeWidth={1.7} />
                  <strong>{audioAssets.length === 0 ? "暂无音频" : "无匹配音频"}</strong>
                  {audioAssets.length > 0 && <span>可调整搜索词或来源筛选</span>}
                </div>
              ) : (
                <div className="audioLibraryLayout">
                  <div className="audioAssetList" aria-label="音频资产列表">
                    {visibleAudioAssets.map((asset) => (
                      <button
                        key={asset.file_path}
                        type="button"
                        className={asset.file_path === selectedAudioAsset?.file_path ? "audioAssetRow active" : "audioAssetRow"}
                        aria-pressed={asset.file_path === selectedAudioAsset?.file_path}
                        onClick={() => setSelectedAudioAssetPath(asset.file_path)}
                      >
                        <div>
                          <strong>{asset.file_name}</strong>
                          <span>{modelIdentifierLabel(asset.model)} · {formatAssetSize(asset.file_size_bytes)} · {formatHistoryTime(asset.modified_at)}</span>
                        </div>
                        <em className={`origin-${asset.origin}`}>{audioAssetOriginLabel(asset.origin)}</em>
                      </button>
                    ))}
                  </div>

                  {selectedAudioAsset && (
                    <aside className="audioAssetPreview">
                      <div className="audioAssetPreviewHeader">
                        <div>
                          <strong>{selectedAudioAsset.file_name}</strong>
                          <span>{audioAssetOriginLabel(selectedAudioAsset.origin)} · {audioAssetSourceLabel(selectedAudioAsset.source)}</span>
                        </div>
                        <span>{selectedAudioAsset.duration_seconds ? formatDuration(selectedAudioAsset.duration_seconds) : formatAssetSize(selectedAudioAsset.file_size_bytes)}</span>
                      </div>
                      <div className="audioAssetPlayer" aria-label="软件内试听">
                        <button className="audioAssetPlayButton" type="button" title={audioAssetPlaying ? "暂停试听" : "软件内试听"} onClick={() => void onToggleAudioAssetPlayback()}>
                          {audioAssetPlaying ? <Pause size={17} fill="currentColor" strokeWidth={1.9} /> : <Play size={17} fill="currentColor" strokeWidth={1.9} />}
                          <span>{audioAssetPlaying ? "暂停" : "试听"}</span>
                        </button>
                        <audio
                          ref={audioAssetRef}
                          controls
                          preload="metadata"
                          src={toAudioUrl(selectedAudioAsset.audio_url)}
                          onPlay={() => setAudioAssetPlaying(true)}
                          onPause={() => setAudioAssetPlaying(false)}
                          onEnded={() => setAudioAssetPlaying(false)}
                          onError={() => setAudioLibraryError("该音频无法在软件内播放，可能文件已被移动或损坏。")}
                        />
                      </div>
                      <div className="audioAssetMeta">
                        <span>模型</span><strong>{modelIdentifierLabel(selectedAudioAsset.model)}</strong>
                        <span>生成时间</span><strong>{formatHistoryTime(selectedAudioAsset.modified_at)}</strong>
                        <span>产出来源</span><strong>{audioAssetOriginLabel(selectedAudioAsset.origin)}</strong>
                        <span>任务类型</span><strong>{selectedAudioAsset.project_title ?? audioAssetSourceLabel(selectedAudioAsset.source)}</strong>
                      </div>
                      <p className="audioAssetText">{selectedAudioAsset.text || "该文件不带任务文本记录。"}</p>
                      <div className="audioAssetActions">
                        <button type="button" className="pathPickButton" disabled={audioLibraryAction !== null} onClick={() => void onOpenAudioAsset(selectedAudioAsset)}>
                          {audioLibraryAction === `open-${selectedAudioAsset.file_path}` ? <Loader2 className="spin" size={15} /> : <FolderOpen size={15} strokeWidth={1.9} />}
                          <span>打开音频</span>
                        </button>
                        <button type="button" className="pathPickButton" disabled={audioLibraryAction !== null} onClick={() => void onRevealAudioAsset(selectedAudioAsset)}>
                          {audioLibraryAction === `reveal-${selectedAudioAsset.file_path}` ? <Loader2 className="spin" size={15} /> : <FolderOpen size={15} strokeWidth={1.9} />}
                          <span>所在目录</span>
                        </button>
                        <button type="button" className="pathPickButton" disabled={audioLibraryAction !== null} onClick={() => void onAddAudioAssetToVoiceLibrary(selectedAudioAsset)}>
                          {audioLibraryAction === `voice-${selectedAudioAsset.file_path}` ? <Loader2 className="spin" size={15} /> : <Save size={15} strokeWidth={1.9} />}
                          <span>加入音色库</span>
                        </button>
                        <button type="button" className="pathPickButton audioAssetDeleteButton" disabled={audioLibraryAction !== null} onClick={() => void onDeleteAudioAsset(selectedAudioAsset)}>
                          {audioLibraryAction === `delete-${selectedAudioAsset.file_path}` ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} strokeWidth={1.9} />}
                          <span>删除文件</span>
                        </button>
                      </div>
                    </aside>
                  )}
                </div>
              )}
            </div>

            {(audioLibraryError || audioLibraryMessage) && (
              <div role={audioLibraryError ? "alert" : "status"} aria-live={audioLibraryError ? "assertive" : "polite"} className={audioLibraryError ? "settingsFeedback error" : "settingsFeedback"}>
                {audioLibraryError ? <AlertCircle size={16} strokeWidth={1.9} /> : <CheckCircle2 size={16} strokeWidth={1.9} />}
                <span>{audioLibraryError ?? audioLibraryMessage}</span>
              </div>
            )}

            <footer className="settingsFooter">
              <button type="button" className="secondaryAction settingsAction" onClick={() => setAudioLibraryOpen(false)}>
                <X size={16} strokeWidth={1.9} />
                <span>关闭</span>
              </button>
            </footer>
          </section>
        </div>
      )}

      {taskCenterOpen && (
        <div className="taskQueueOverlay" role="dialog" aria-modal="true" aria-label="任务队列" onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            closeTaskCenter();
          }
        }}>
          <aside className="taskQueueDrawer taskCenterDrawer">
            <header className="taskQueueHeader">
              <div>
                <strong>任务中心</strong>
                <span>{taskCenterTasks.length > 0 ? `共 ${taskCenterTasks.length} 条记录 · 清理记录不影响已生成文件` : "清理记录不影响已生成文件"}</span>
              </div>
              <button type="button" className="modalClose" title="关闭任务中心" aria-label="关闭任务中心" onClick={closeTaskCenter}><X size={18} strokeWidth={2} /></button>
            </header>
            <div className="taskCenterDashboardSummary" aria-label="任务统计">
              <button type="button" className={taskCenterStatusFilter === "all" ? "active" : ""} aria-pressed={taskCenterStatusFilter === "all"} onClick={() => setTaskCenterStatusFilter("all")}><span>全部</span><strong>{taskCenterTasks.length}</strong></button>
              <button type="button" className={taskCenterStatusFilter === "active" ? "active" : ""} aria-pressed={taskCenterStatusFilter === "active"} onClick={() => setTaskCenterStatusFilter("active")}><span>进行中</span><strong>{activeTaskCount}</strong></button>
              <button type="button" className={taskCenterStatusFilter === "completed" ? "active" : ""} aria-pressed={taskCenterStatusFilter === "completed"} onClick={() => setTaskCenterStatusFilter("completed")}><span>已完成</span><strong>{completedTaskCount}</strong></button>
              <button type="button" className={taskCenterStatusFilter === "failed" ? "attention active" : failedTaskCount > 0 ? "attention" : ""} aria-pressed={taskCenterStatusFilter === "failed"} onClick={() => setTaskCenterStatusFilter("failed")}><span>失败</span><strong>{failedTaskCount}</strong></button>
              <button type="button" className={taskCenterStatusFilter === "cancelled" ? "active" : ""} aria-pressed={taskCenterStatusFilter === "cancelled"} onClick={() => setTaskCenterStatusFilter("cancelled")}><span>已取消</span><strong>{cancelledTaskCount}</strong></button>
              <button type="button" className={taskCenterStatusFilter === "attention" ? "attention active" : retryableTaskCount > 0 ? "attention" : ""} aria-pressed={taskCenterStatusFilter === "attention"} onClick={() => setTaskCenterStatusFilter("attention")}><span>可重试</span><strong>{retryableTaskCount}</strong></button>
              <button type="button" className="taskCenterSummaryLink" onClick={() => { closeTaskCenter(); openAudioLibrary(); }}>打开成果中心<ChevronRight size={15} strokeWidth={1.9} /></button>
            </div>
            <div className="taskCenterFilterBar" aria-label="任务筛选">
              <div className="taskCenterTaskSearch"><Search size={15} strokeWidth={1.9} /><input value={taskCenterTaskSearch} aria-label="搜索任务、错误或最近事件" placeholder="搜索任务、错误或最近事件" onChange={(event) => setTaskCenterTaskSearch(event.target.value)} />{taskCenterTaskSearch && <button type="button" className="taskCenterSearchClear" aria-label="清除任务搜索" title="清除搜索" onClick={() => setTaskCenterTaskSearch("")}><X size={14} strokeWidth={2} /></button>}</div>
              <select value={taskCenterStatusFilter} onChange={(event) => setTaskCenterStatusFilter(event.target.value)} aria-label="任务状态">
                <option value="all">全部状态</option>
                <option value="active">进行中</option>
                <option value="completed">已完成</option>
                <option value="failed">失败</option>
                <option value="attention">待处理 / 可重试</option>
                <option value="cancelled">已取消</option>
                <option value="missing">文件缺失</option>
              </select>
              <select value={taskCenterTaskSourceFilter} onChange={(event) => setTaskCenterTaskSourceFilter(event.target.value)} aria-label="任务类型">
                <option value="all">全部功能</option>
                <option value="batch">批量任务（旁白 / 电子书）</option>
                {taskCenterSources.map(({ source, count }) => <option key={source} value={source}>{taskSourceLabel(source)}（{count}）</option>)}
              </select>
               <button type="button" className="pathPickButton" aria-label={taskCenterRefreshing ? "正在刷新任务" : "刷新任务"} disabled={taskCenterAction !== null || taskCenterRefreshing} onClick={() => void refreshTaskCenter()}><RefreshCw className={taskCenterRefreshing ? "spin" : undefined} size={15} strokeWidth={1.9} /><span>{taskCenterRefreshing ? "刷新中" : "刷新"}</span></button>
            </div>
            <div className="taskCenterFilterMeta"><span>显示 {visibleTaskCenterTasks.length} / {taskCenterTasks.length} 项任务</span>{taskCenterFiltersActive && <button className="taskQueueLink taskCenterClearFilters" type="button" onClick={() => { setTaskCenterTaskSearch(""); setTaskCenterStatusFilter("all"); setTaskCenterTaskSourceFilter("all"); }}>清除筛选</button>}</div>
            <div className="taskQueueBody">
              {taskHistoryClearConfirmOpen && (
                <div className="taskHistoryClearConfirm taskCenterInlineConfirm" role="alertdialog" aria-label="确认清理生成历史">
                  <Trash2 size={19} strokeWidth={1.8} />
                  <div><strong>清理{taskHistoryClearTargetLabel} {taskHistoryClearTargetIds.length} 条已结束任务记录？</strong><span>覆盖全部已结束任务类型（配音、转写、对齐、增强、分轨、批量与电子书）；只删除任务流水与日志，成果中心里的音频与文件会完整保留。</span></div>
                   <span className="taskHistoryClearActions"><button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={closeTaskHistoryClearConfirm}>取消</button><button type="button" className="pathPickButton runtimeStopButton" disabled={taskCenterAction !== null} onClick={() => void onClearSpeechHistory()}>{taskCenterAction === "clear-history" ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} strokeWidth={1.9} />}<span>确认清理</span></button></span>
                </div>
              )}
              {(taskCenterError || taskCenterMessage) && <div role={taskCenterError ? "alert" : "status"} aria-live={taskCenterError ? "assertive" : "polite"} className={taskCenterError ? "settingsFeedback error" : "settingsFeedback"}>{taskCenterError ? <AlertCircle size={15} strokeWidth={1.9} /> : <CheckCircle2 size={15} strokeWidth={1.9} />}<span>{taskCenterError ?? taskCenterMessage}</span></div>}
              {taskSummariesLoading && taskCenterTasks.length === 0 ? (
                <div className="taskQueueEmpty"><Loader2 className="spin" size={25} strokeWidth={1.8} /><strong>正在读取任务记录</strong></div>
              ) : visibleTaskCenterTasks.length === 0 ? (
                <div className="taskQueueEmpty"><CheckCircle2 size={25} strokeWidth={1.8} /><strong>{taskCenterTasks.length === 0 ? (taskCenterError ? "任务记录读取失败" : "暂无任务记录") : "无匹配任务"}</strong>{taskCenterTasks.length === 0 && taskCenterError ? <span>原有记录未受影响，请点击刷新重试。</span> : taskCenterTasks.length > 0 ? <span>可调整筛选条件或关键词</span> : null}{taskCenterFiltersActive && <button className="taskQueueLink" type="button" onClick={() => { setTaskCenterTaskSearch(""); setTaskCenterStatusFilter("all"); setTaskCenterTaskSourceFilter("all"); }}>清除筛选</button>}</div>
              ) : (
                visibleTaskCenterTasks.map((task) => {
                  const latestEvent = task.events[task.events.length - 1];
                  const isCancelling = taskCenterAction === `cancel-${task.id}`;
                  const isRetrying = taskCenterAction === `retry-${task.id}`;
                  const missingResultCount = (task.results ?? []).filter((result) => !result.exists).length;
                  const existingResults = (task.results ?? []).filter((result) => result.exists);
                  const firstExistingResult = existingResults[0] ?? null;
                  const firstIsAudio = firstExistingResult ? ["audio", "enhancement", "separation"].includes(firstExistingResult.kind) : false;
                  const canClearMissing = missingResultCount > 0 && task.source === "batch_project" && task.id.startsWith("project:") && (task.results ?? []).some((result) => !result.exists && result.id.includes(":segment:"));
                  const isClearingMissing = taskCenterAction === `clear-missing-${task.id}`;
                  const taskIsActive = ["queued", "running", "cancelling", "processing", "pending"].includes(task.status);
                  const canDeleteHistory = isTaskDeletable(task);
                  const isDeletingHistory = taskCenterAction === `delete-history-${task.id}`;
                  const retryLabel = task.source === "batch_project" && task.status === "cancelled" ? "继续" : "重试";
                  return (
                    <article key={task.id} className={`taskQueueItem source-${task.source} ${task.status}`}>
                      <header><div><span className={`taskSourceTag source-${task.source}`}>{taskSourceLabel(task.source)}</span><strong title={task.title}>{displayTaskTitle(task.title)}</strong></div><em className={task.status}>{taskStatusLabel(task.status)}</em></header>
                      {taskIsActive ? <div className="taskQueueProgress"><span style={{ width: `${task.progress_percent}%` }} /></div> : <div className={`taskQueueStateLine ${task.status}`}><span>{task.status === "failed" || task.status === "partial" ? "任务没有全部完成" : task.status === "cancelled" ? "任务已停止，可按需继续" : task.status === "paused" ? "任务已暂停，可继续预制" : firstExistingResult ? "产物已归入成果中心" : missingResultCount > 0 ? "输出文件已从成果中心删除" : "任务已完成"}</span><strong>{task.status === "succeeded" || task.status === "completed" ? "100%" : task.status === "failed" || task.status === "partial" ? "待处理" : task.status === "paused" ? "暂停" : "已取消"}</strong></div>}
                      <div className="taskQueueMeta"><span>{task.error ?? latestEvent?.message ?? "等待任务事件"}</span><strong>{taskIsActive ? `${task.progress_percent}%` : formatHistoryTime(task.updated_at)}</strong></div>
                      {task.error && <div className="taskQueueError"><AlertCircle size={14} strokeWidth={1.9} /><span>{task.error}</span></div>}
                      {task.events.length > 0 && (
                        <details className="taskQueueEventDisclosure" open={taskIsActive || task.status === "failed" || task.status === "partial"}>
                          <summary><span>最近事件</span><em>{Math.min(task.events.length, 3)} 条</em><ChevronDown size={14} strokeWidth={1.9} /></summary>
                          <div className="taskQueueEvents">{task.events.slice(-3).reverse().map((event, index) => <div key={`${event.occurred_at}-${index}`} className={event.level === "error" ? "error" : ""}><time>{formatHistoryTime(event.occurred_at)}</time><strong>{taskEventStageLabel(event.stage)}</strong><span>{event.message}</span></div>)}</div>
                        </details>
                      )}
                      <div className="taskQueueActions">
                        {firstExistingResult && <button type="button" className="taskQueueLink" onClick={() => { closeTaskCenter(); openAudioLibrary(firstExistingResult.id, firstIsAudio); }}>{firstIsAudio ? "去成果中心试听" : "去成果中心查看"} <ChevronRight size={14} strokeWidth={1.9} /></button>}
                        <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void copyTaskDiagnostics(task)}><Copy size={15} strokeWidth={1.9} /><span>复制诊断</span></button>
                        {task.log_file && <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void openTaskLog(task)}><FileText size={15} strokeWidth={1.9} /><span>打开日志</span></button>}
                        {task.cancelable && <button type="button" className="pathPickButton runtimeStopButton" disabled={taskCenterAction !== null} onClick={() => void onCancelTask(task)}>{isCancelling ? <Loader2 className="spin" size={15} /> : <Pause size={15} strokeWidth={1.9} />}<span>{isCancelling ? "取消中" : "取消"}</span></button>}
                        {task.retryable && <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void onRetryTask(task)}>{isRetrying ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} strokeWidth={1.9} />}<span>{isRetrying ? `${retryLabel}中` : retryLabel}</span></button>}
                        {canClearMissing && <button type="button" className="pathPickButton taskQueueMissingAction" title={`清理 ${missingResultCount} 条已删分段记录`} disabled={taskCenterAction !== null} onClick={() => void onClearMissingTaskRecords(task)}>{isClearingMissing ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} strokeWidth={1.9} />}<span>{isClearingMissing ? "清理中" : "清理缺失分段"}</span></button>}
                        {canDeleteHistory && <button type="button" className="pathPickButton taskQueueDeleteAction" title="仅删除任务记录，保留成果中心的音频与文件" disabled={taskCenterAction !== null} onClick={() => void onDeleteTaskHistoryRecord(task)}>{isDeletingHistory ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} strokeWidth={1.9} />}<span>{isDeletingHistory ? "删除中" : "删除记录"}</span></button>}
                      </div>
                    </article>
                  );
                })
              )}
            </div>
            <footer className="taskCenterDrawerFooter"><button type="button" className="secondaryAction settingsAction" disabled={taskCenterAction !== null || taskHistoryClearCandidates.length === 0} onClick={openTaskHistoryClearConfirm}><Trash2 size={15} strokeWidth={1.9} /><span>{`清理${taskHistoryClearScopeLabel} ${taskHistoryClearCandidates.length} 项`}</span></button><button type="button" className="secondaryAction settingsAction" disabled={taskCenterAction !== null || retryableManageTaskCount === 0} onClick={() => void onRetryAllManageableTasks()}>{taskCenterAction === "retry-all" ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} strokeWidth={1.9} />}<span>{retryableManageTaskCount > 0 ? `批量重试 ${retryableManageTaskCount} 项` : "批量重试"}</span></button><span /><button type="button" className="secondaryAction settingsAction" onClick={() => { closeTaskCenter(); openAudioLibrary(); }}><Library size={15} strokeWidth={1.9} /><span>成果中心</span></button><button type="button" className="primaryAction settingsAction" onClick={closeTaskCenter}><X size={15} strokeWidth={1.9} /><span>关闭</span></button></footer>
          </aside>
        </div>
      )}

      {realtimeEntryConfirmOpen && (
        <div className="settingsOverlay" role="dialog" aria-modal="true" aria-label="进入实时语音模式">
          <section className="settingsDialog modelSwitchDialog realtimeEntryDialog">
            <header className="settingsHeader">
              <div>
                <strong>进入实时语音模式</strong>
                <span>需要接管本机 GPU 运行时</span>
              </div>
              <button type="button" className="modalClose" title="暂不进入" aria-label="暂不进入" onClick={() => setRealtimeEntryConfirmOpen(false)}>
                <X size={18} strokeWidth={2} />
              </button>
            </header>
            <div className="settingsBody modelSwitchBody">
              <div className="modelSwitchWarning">
                <AlertCircle size={20} strokeWidth={1.9} />
                <div>
                  <strong>实时对话将接管本地实时链路</strong>
                  <span>确认后会复用已托管的 Breeze TTS 2.0（单音色纯克隆首选，0.18s 首音）或 VoxCPM2（6 步极速流式），并在 CPU 侧启动零显存实时 ASR，与显卡互不争抢。</span>
                </div>
              </div>
              <p className="modelSwitchNote">离开实时页面后会自动释放独占锁与 CPU 识别进程，同时保留已热驻留的语音模型，切回单次配音可 0 秒继续生成。</p>
            </div>
            <footer className="settingsFooter">
              <button type="button" className="secondaryAction settingsAction" onClick={() => setRealtimeEntryConfirmOpen(false)}>
                <span>暂不进入</span>
              </button>
              <button type="button" className="primaryAction settingsAction" onClick={confirmRealtimeWorkspace}>
                <Radio size={16} strokeWidth={1.9} />
                <span>确认并预热</span>
              </button>
            </footer>
          </section>
        </div>
      )}

      {pendingModelSwitch && (
        <div className="settingsOverlay" role="dialog" aria-modal="true" aria-label="确认切换模型">
          <section className="settingsDialog modelSwitchDialog">
            <header className="settingsHeader">
              <div>
                <strong>确认切换模型</strong>
                <span>显存与模型加载管理</span>
              </div>
              <button type="button" className="modalClose" title="取消" aria-label="取消模型切换" onClick={() => setPendingModelSwitch(null)}>
                <X size={18} strokeWidth={2} />
              </button>
            </header>
            <div className="settingsBody modelSwitchBody">
              <div className={pendingSwitchLoadedModels.length > 0 ? "modelSwitchWarning" : "modelSwitchWarning neutral"}>
                {pendingSwitchLoadedModels.length > 0 ? <AlertCircle size={20} strokeWidth={1.9} /> : <Info size={20} strokeWidth={1.9} />}
                <div>
                  <strong>
                    {pendingSwitchIsCloud
                      ? `切换到 ${pendingSwitchTarget?.display_name ?? "豆包 Web TTS"}`
                      : pendingSwitchLoadedModels.length > 0
                        ? `${pendingSwitchLoadedModels.join("、")} 仍在显存中`
                        : `准备切换到 ${pendingSwitchTarget?.display_name ?? pendingModelSwitch.targetModelId}`}
                  </strong>
                  <span>
                    {pendingSwitchIsCloud
                      ? "云端模型不会加载或释放本地 TTS 显存；本机模型会按当前空闲策略继续保留或自动释放。"
                      : !pendingSwitchTargetUsable
                        ? `${pendingSwitchTarget?.display_name ?? pendingModelSwitch.targetModelId} 尚未安装或目录校验未通过，确认后仅切换视图，不会预热或释放当前显存。`
                        : pendingSwitchTargetLoaded && pendingSwitchLoadedModels.length === 0
                          ? `${pendingSwitchTarget?.display_name ?? pendingModelSwitch.targetModelId} 已在显存中热驻留，确认切换后无需重新加载即可直接生成。`
                          : pendingSwitchLoadedModels.length > 0
                            ? `确认后会先等待释放 ${pendingSwitchLoadedModels.join("、")} 的显存，再预热 ${pendingSwitchTarget?.display_name ?? pendingModelSwitch.targetModelId}。`
                            : `确认后会预热 ${pendingSwitchTarget?.display_name ?? pendingModelSwitch.targetModelId}；若后台检测到其他本软件托管模型，仍会先安全释放。`}
                  </span>
                </div>
              </div>
              {!pendingSwitchIsCloud && pendingSwitchTargetUsable && !(pendingSwitchTargetLoaded && pendingSwitchLoadedModels.length === 0) && (
                <p className="modelSwitchNote">预热期间无法再次切换，完成后即可直接生成。</p>
              )}
            </div>
            <footer className="settingsFooter">
              <button type="button" className="secondaryAction settingsAction" onClick={() => setPendingModelSwitch(null)}>
                <span>保留当前模型</span>
              </button>
              <button type="button" className="primaryAction settingsAction" onClick={confirmModelSwitch}>
                <Cpu size={16} strokeWidth={1.9} />
                <span>确认切换</span>
              </button>
            </footer>
          </section>
        </div>
      )}

      {samplerOpen && (
        <div className="settingsOverlay" role="dialog" aria-modal="true" aria-label="B 站取样">
          <section className="settingsDialog samplerDialog">
            <header className="settingsHeader">
              <div>
                <strong>B 站取样</strong>
                <span>{samplerBridgeAvailable ? samplerStageLabel(samplerState.taskStage) : "桌面桥接未接入"}</span>
              </div>
              <button
                type="button"
                className="modalClose"
                title={samplerExtracting ? "取消取样" : "关闭"}
                aria-label={samplerExtracting ? "取消取样" : "关闭"}
                disabled={samplerBusy && !samplerExtracting}
                onClick={() => void onSamplerCancel()}
              >
                <X size={18} strokeWidth={2} />
              </button>
            </header>

            <div className="settingsBody samplerBody">
              <div className="settingsGroup">
                <div className="settingsGroupTitle">
                  <LogIn size={16} strokeWidth={1.9} />
                  <span>B 站登录</span>
                </div>
                <div className="samplerLoginRow">
                  <div className="samplerAccount">
                    <span className="samplerAccountAvatar">
                      {samplerState.loginSession.avatarUrl ? (
                        <img src={samplerState.loginSession.avatarUrl} alt="" referrerPolicy="no-referrer" />
                      ) : (
                        <LogIn size={17} strokeWidth={1.9} />
                      )}
                    </span>
                    <div>
                      <strong>{samplerState.loginSession.isLoggedIn ? samplerState.loginSession.nickname ?? "已登录" : "未登录"}</strong>
                      <span>
                        {samplerState.loginSession.expiresAt
                          ? `有效期：${new Date(samplerState.loginSession.expiresAt).toLocaleString()}`
                          : "公开视频可直接解析，受限内容请先登录"}
                      </span>
                    </div>
                  </div>
                  <div className="samplerLoginActions">
                    {samplerState.loginSession.isLoggedIn ? (
                      <button type="button" className="pathPickButton" disabled={samplerBusy} onClick={() => void onSamplerLogout()}>
                        {samplerPendingAction === "logout" ? <Loader2 className="spin" size={15} /> : <LogOut size={15} strokeWidth={1.9} />}
                        <span>退出</span>
                      </button>
                    ) : (
                      <button type="button" className="pathPickButton" disabled={samplerBusy} onClick={() => void onSamplerStartLogin()}>
                        {samplerPendingAction === "login" ? <Loader2 className="spin" size={15} /> : samplerQrPayload ? <RefreshCw size={15} strokeWidth={1.9} /> : <LogIn size={15} strokeWidth={1.9} />}
                        <span>{samplerQrPayload ? "刷新二维码" : "扫码登录"}</span>
                      </button>
                    )}
                  </div>
                </div>
                {samplerQrPayload && !samplerState.loginSession.isLoggedIn && (
                  <div className="samplerQrPanel">
                    <div className="samplerQrBox">
                      {samplerQrCodeUrl ? <img src={samplerQrCodeUrl} alt="B 站登录二维码" /> : <Loader2 className="spin" size={20} />}
                    </div>
                    <span>扫码并在手机确认，软件会自动完成登录。</span>
                  </div>
                )}
              </div>

              <div className="settingsGroup">
                <div className="settingsGroupTitle">
                  <Link2 size={16} strokeWidth={1.9} />
                  <span>视频链接</span>
                </div>
                <div className="samplerLinkRow">
                  <input
                    value={samplerLink}
                    placeholder="https://www.bilibili.com/video/BV..."
                    onChange={(event) => setSamplerLink(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        void onSamplerParseLink();
                      }
                    }}
                  />
                  <button type="button" className="pathPickButton" disabled={samplerBusy || !samplerLink.trim()} onClick={() => void onSamplerParseLink()}>
                    {samplerPendingAction === "parse" || samplerState.taskStage === "parsing" ? <Loader2 className="spin" size={15} /> : <Link2 size={15} strokeWidth={1.9} />}
                    <span>解析</span>
                  </button>
                </div>
              </div>

              {samplerState.parsedLink && (
                <div className="settingsGroup samplerPreview">
                  <div className="samplerPreviewHeader">
                    {samplerState.parsedLink.coverUrl ? (
                      <img className="samplerCover" src={samplerState.parsedLink.coverUrl} alt="" referrerPolicy="no-referrer" />
                    ) : (
                      <div className="samplerCover samplerCoverPlaceholder">
                        <Link2 size={22} strokeWidth={1.8} />
                      </div>
                    )}
                    <div className="samplerMeta">
                      <strong>{samplerState.parsedLink.title ?? "B 站视频"}</strong>
                      <span>{samplerKindLabel(samplerState.parsedLink.kind)} · {formatSamplerItemMeta(samplerSelectedItem)}</span>
                      <span>{samplerSelectedItem?.title ?? "请选择条目"}</span>
                    </div>
                  </div>

                  <label className="settingsField samplerField">
                    <span>条目</span>
                    <select
                      value={samplerState.selection.itemId ?? samplerState.parsedLink.selectedItemId}
                      disabled={samplerBusy}
                      onChange={(event) => void onSamplerSelectItem(event.target.value)}
                    >
                      {samplerState.parsedLink.items.map((item) => (
                        <option key={item.id} value={item.id}>
                          {formatSamplerItemMeta(item)} · {item.title}
                        </option>
                      ))}
                    </select>
                  </label>

                  {samplerMediaOptions?.selectedVideo && samplerMediaOptions.qnOptions.length > 0 && (
                    <label className="settingsField samplerField">
                      <span>视频清晰度</span>
                      <select
                        value={samplerMediaOptions.selectedVideo.qn}
                        disabled={samplerBusy}
                        onChange={(event) => void onSamplerSelectVideoQuality(Number(event.target.value))}
                      >
                        {samplerMediaOptions.qnOptions.map((option) => (
                          <option key={option.qn} value={option.qn}>
                            {option.label}{option.selected ? "（当前）" : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {samplerState.audioOptionSummary && (
                    <div className={samplerState.audioOptionSummary.hasAudio ? "samplerAudioStatus ready" : "samplerAudioStatus warning"}>
                      {samplerState.audioOptionSummary.hasAudio ? <CheckCircle2 size={16} strokeWidth={1.9} /> : <AlertCircle size={16} strokeWidth={1.9} />}
                      <span>{samplerState.audioOptionSummary.hasAudio ? "音频流可用" : samplerState.audioOptionSummary.disabledReason ?? "没有可用音频流"}</span>
                    </div>
                  )}

                  {samplerState.audioOptionSummary && (
                    <div className={samplerState.audioOptionSummary.hasVideo ? "samplerAudioStatus ready" : "samplerAudioStatus warning"}>
                      {samplerState.audioOptionSummary.hasVideo ? <CheckCircle2 size={16} strokeWidth={1.9} /> : <AlertCircle size={16} strokeWidth={1.9} />}
                      <span>
                        {samplerState.audioOptionSummary.hasVideo
                          ? `视频流可用：${samplerMediaOptions?.selectedVideo ? formatSamplerVideoQuality(samplerMediaOptions.selectedVideo) : "可下载 MP4"}${samplerMediaOptions?.selectedVideo?.fellBack ? "（已按可用清晰度回退）" : ""}`
                          : samplerState.audioOptionSummary.videoDisabledReason ?? "没有可用视频流"}
                      </span>
                    </div>
                  )}

                  {samplerExtracting && (
                    <section className={`samplerDownloadProgress${samplerState.downloadProgress?.percent === null ? " indeterminate" : ""}`} aria-live="polite">
                      <div className="samplerDownloadProgressHeading">
                        <span>
                          <strong>{samplerStageLabel(samplerState.taskStage)}</strong>
                          <small>{samplerState.downloadProgress?.totalBytes ? `${formatSamplerTransferBytes(samplerState.downloadProgress.receivedBytes)} / ${formatSamplerTransferBytes(samplerState.downloadProgress.totalBytes)}` : "CDN 未提供总大小，仍在持续下载"}</small>
                        </span>
                        <strong>{samplerState.downloadProgress?.percent === null || samplerState.downloadProgress?.percent === undefined ? "进行中" : `${samplerState.downloadProgress.percent}%`}</strong>
                      </div>
                      <div className="samplerDownloadProgressTrack" role="progressbar" aria-label="B 站下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={samplerState.downloadProgress?.percent ?? undefined}>
                        <span style={{ width: `${samplerState.downloadProgress?.percent ?? 100}%` }} />
                      </div>
                      <small className="samplerDownloadProgressMeta">{formatSamplerTransferRate(samplerState.downloadProgress?.bytesPerSecond)}{samplerState.taskStage === "merging" ? " · 正在封装音视频" : ""}</small>
                    </section>
                  )}

                  {samplerVideoPreview && (
                    <section ref={samplerVideoPreviewPanelRef} className="samplerVideoPreview" aria-label="已下载视频预览">
                      <div className="samplerVideoPreviewHeading">
                        <div>
                          <strong>已下载视频</strong>
                          <span>{samplerVideoPreview.videoQuality ? formatSamplerVideoQuality(samplerVideoPreview.videoQuality) : "MP4"}</span>
                        </div>
                        <span className="samplerVideoPreviewTag">本地预览</span>
                      </div>
                      <div className="samplerVideoStage">
                        {samplerVideoPreview.previewUrl ? (
                          <video
                            ref={samplerVideoPreviewRef}
                            controls
                            preload="metadata"
                            src={samplerVideoPreview.previewUrl}
                            onLoadedMetadata={(event) => onSamplerVideoMetadataLoaded(event.currentTarget.duration)}
                            onTimeUpdate={(event) => setSamplerVideoCurrentTime(event.currentTarget.currentTime)}
                            onError={() => setSamplerVideoPreviewError("视频无法在软件内解码；文件已保存，可用“打开文件”交给系统播放器。")}
                          />
                        ) : (
                          <div className="samplerVideoUnavailable">当前运行时未提供本地视频预览。</div>
                        )}
                      </div>
                      <section className="samplerClipEditor" aria-label="音频波形选区">
                        <div className="samplerClipEditorHeading">
                          <div>
                            <strong>音频波形选区</strong>
                            <span>鼠标直接框选范围，滚轮缩放，拖动顶条平移，点击定位试听</span>
                          </div>
                          <span className="samplerClipSelectionLength">
                            {samplerVideoDuration > 0 ? `选中 ${formatSamplerClipSeconds(samplerSelectionEndSeconds - samplerSelectionStartSeconds)} 秒` : "读取时长中"}
                          </span>
                        </div>
                        <AudioWaveform
                          className="samplerClipWaveform"
                          peaks={samplerVideoWaveformPeaks}
                          status={samplerVideoWaveformStatus}
                          theme={theme}
                          durationSeconds={samplerVideoDuration}
                          progressRatio={samplerVideoDuration > 0 ? samplerVideoCurrentTime / samplerVideoDuration : 0}
                          selectionStartRatio={samplerVideoDuration > 0 ? samplerSelectionStartSeconds / samplerVideoDuration : 0}
                          selectionEndRatio={samplerVideoDuration > 0 ? samplerSelectionEndSeconds / samplerVideoDuration : 1}
                          editableSelection={samplerVideoDuration > 0}
                          onSeekRatio={seekSamplerVideoPreview}
                          onSelectionChange={updateSamplerVideoSelection}
                          onSelectionMove={moveSamplerVideoSelection}
                          onSelectionRangeChange={moveSamplerVideoSelection}
                          ariaLabel="B 站视频真实音频波形；鼠标直接拖拽框选范围，滚轮缩放，点击波形定位并试听"
                        />
                        {samplerVideoDuration > 0 && (
                          <div className="samplerClipRangeReadout" aria-live="polite">
                            <span>{formatSamplerClipSeconds(samplerSelectionStartSeconds)} 秒</span>
                            <span>至</span>
                            <span>{formatSamplerClipSeconds(samplerSelectionEndSeconds)} 秒</span>
                            <span>／视频总长 {formatSamplerClipSeconds(samplerVideoDuration)} 秒</span>
                          </div>
                        )}
                      </section>
                      <div className="samplerVideoPreviewFooter">
                        <span title={samplerVideoPreview.videoPath}>{samplerVideoPreview.itemTitle ?? samplerVideoPreview.title ?? "B 站视频"}</span>
                        <div>
                          <button className="samplerVideoPreviewAction" type="button" onClick={() => void onSamplerOpenDownloadedVideo()}>
                            <Play size={14} strokeWidth={1.9} />
                            <span>打开文件</span>
                          </button>
                          <button className="samplerVideoPreviewAction" type="button" onClick={() => void onSamplerRevealDownloadedVideo()}>
                            <FolderOpen size={14} strokeWidth={1.9} />
                            <span>文件位置</span>
                          </button>
                        </div>
                      </div>
                      {samplerVideoPreviewError && <p className="samplerVideoPreviewError">{samplerVideoPreviewError}</p>}
                    </section>
                  )}

                  <div className="samplerClipFineTune">
                    {samplerVideoPreview && <p>精确微调（秒）</p>}
                    <div className="samplerClipGrid">
                      <label className="settingsField samplerField">
                        <span>开始秒</span>
                        <input
                          type="number"
                          min={0}
                          max={samplerVideoDuration > 0 ? Math.max(0, samplerSelectionEndSeconds - SAMPLER_MIN_CLIP_SECONDS) : undefined}
                          step="0.1"
                          value={samplerStartSeconds}
                          placeholder="留空"
                          onChange={(event) => setSamplerStartSeconds(event.target.value)}
                        />
                      </label>
                      <label className="settingsField samplerField">
                        <span>结束秒</span>
                        <input
                          type="number"
                          min={samplerVideoDuration > 0 ? Math.min(samplerVideoDuration, samplerSelectionStartSeconds + SAMPLER_MIN_CLIP_SECONDS) : 0}
                          max={samplerVideoDuration > 0 ? samplerVideoDuration : undefined}
                          step="0.1"
                          value={samplerEndSeconds}
                          placeholder="留空"
                          onChange={(event) => setSamplerEndSeconds(event.target.value)}
                        />
                      </label>
                    </div>
                  </div>

                  <label className="settingsField samplerField">
                    <span>音色名称</span>
                    <input value={samplerName} maxLength={120} onChange={(event) => setSamplerName(event.target.value)} />
                  </label>

                  <label className="modelProfileField samplerTextField">
                    <span>参考文本</span>
                    <textarea
                      value={samplerReferenceText}
                      maxLength={1000}
                      rows={3}
                      placeholder="可选，用于极致克隆或后续标注"
                      onChange={(event) => setSamplerReferenceText(event.target.value)}
                    />
                  </label>
                </div>
              )}
            </div>

            {samplerFeedback && (
              <div role={samplerFeedbackIsError ? "alert" : "status"} aria-live={samplerFeedbackIsError ? "assertive" : "polite"} className={samplerFeedbackIsError ? "settingsFeedback error" : "settingsFeedback"}>
                {samplerFeedbackIsError ? <AlertCircle size={16} strokeWidth={1.9} /> : <CheckCircle2 size={16} strokeWidth={1.9} />}
                <span>{samplerFeedback}</span>
              </div>
            )}

            <footer className="settingsFooter">
              <button
                type="button"
                className="secondaryAction settingsAction"
                disabled={samplerBusy && !samplerExtracting}
                onClick={() => void onSamplerCancel()}
              >
                {samplerPendingAction === "cancel-extract" ? <Loader2 className="spin" size={16} /> : <X size={16} strokeWidth={1.9} />}
                <span>{samplerExtracting ? "取消任务" : "关闭"}</span>
              </button>
              <button type="button" className="secondaryAction settingsAction" disabled={!samplerCanDownloadVideo} onClick={() => void onSamplerDownloadVideo()}>
                {samplerPendingAction === "download-video" ? <Loader2 className="spin" size={16} /> : <Download size={16} strokeWidth={1.9} />}
                <span>{samplerPendingAction === "download-video" ? "下载中" : "下载 MP4"}</span>
              </button>
              <button type="button" className="primaryAction settingsAction" disabled={!samplerCanExtract} onClick={() => void onSamplerExtractAndSave()}>
                {samplerPendingAction === "extract" ? <Loader2 className="spin" size={16} /> : <Download size={16} strokeWidth={1.9} />}
                <span>{samplerPendingAction === "extract" ? "取样中" : "取样入库"}</span>
              </button>
            </footer>
          </section>
        </div>
      )}

      {bgmModalOpen && (
        <BgmAuditionModal
          open={bgmModalOpen}
          theme={theme}
          tracks={bgmTracks}
          activeTrackId={activeBgmTrack?.id ?? null}
          savedClips={savedBgmClips}
          loadingSavedClipId={loadingSavedBgmClipId}
          mixSettings={bgmMixSettings}
          hasGeneratedAudio={Boolean(result && audioUrl)}
          generatedAudioLabel={result ? `${resultModelName || selectedModelInfo?.display_name || result.model}（${formatDuration(playbackDuration || result.duration_seconds)}）` : ""}
          hasVoiceSample={Boolean(hasSelectedVoice && selectedVoiceReference?.referenceAudio)}
          voiceSampleLabel={hasSelectedVoice ? selectedVoiceInfo.name : ""}
          loadVoiceBuffer={loadBgmVoiceBuffer}
          onAddTrack={(track) => {
            setBgmTracks((prev) => [track, ...prev]);
            setActiveBgmTrackId(track.id);
          }}
          onSelectTrack={(trackId) => setActiveBgmTrackId(trackId)}
          onRemoveTrack={(trackId) => {
            setBgmTracks((prev) => {
              const next = prev.filter((item) => item.id !== trackId);
              if (activeBgmTrackId === trackId) {
                setActiveBgmTrackId(next[0]?.id ?? null);
              }
              return next;
            });
          }}
          onUpdateTrackTrim={(trackId, startSeconds, endSeconds) => {
            setBgmTracks((prev) => prev.map((item) => (
              item.id === trackId
                ? { ...item, trimStartSeconds: startSeconds, trimEndSeconds: endSeconds }
                : item
            )));
          }}
          onSaveClipToLibrary={onSaveBgmClipToLibrary}
          onRegisterSavedClip={(saved) => {
            setSavedBgmClips((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
          }}
          onLoadSavedClip={onLoadSavedBgmClip}
          onUpdateSavedClip={onUpdateSavedBgmClip}
          onDeleteSavedClip={onDeleteSavedBgmClip}
          onBatchDeleteSavedClips={onBatchDeleteSavedBgmClips}
          onRefreshSavedClips={loadSavedBgmClips}
          requestConfirmation={requestConfirmation}
          onChangeMixSettings={setBgmMixSettings}
          onClose={() => setBgmModalOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsCenterModal
          settingsBodyRef={settingsBodyRef}
          settingsSection={settingsSection}
          navigateSettingsSection={navigateSettingsSection}
          closeSettings={closeSettings}
          online={online}
          apiBaseLabel={apiBaseLabel}
          theme={theme}
          setTheme={setTheme}
          accentTheme={accentTheme}
          setAccentTheme={setAccentTheme}
          storageInfo={storageInfo}
          storageActionPending={storageActionPending}
          storageMessage={storageMessage}
          storageError={storageError}
          onChooseUnifiedStorageRoot={onChooseUnifiedStorageRoot}
          onResetUnifiedStorageRoot={onResetUnifiedStorageRoot}
          onRelaunchAppForStorage={onRelaunchAppForStorage}
          appSettings={appSettings}
          appSettingsLoading={appSettingsLoading}
          settingsDraft={settingsDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={settingsDirty}
          settingsSaving={settingsSaving}
          settingsError={settingsError}
          settingsMessage={settingsMessage}
          restoreSettingsDraft={restoreSettingsDraft}
          onSaveSettings={onSaveSettings}
          globalLlmSettings={globalLlmSettings}
          setGlobalLlmSettings={setGlobalLlmSettings}
          globalLlmDirty={globalLlmDirty}
          globalLlmLoading={globalLlmLoading}
          globalLlmTesting={globalLlmTesting}
          globalLlmSaving={globalLlmSaving}
          globalLlmError={globalLlmError}
          globalLlmMessage={globalLlmMessage}
          onTestGlobalLlm={onTestGlobalLlm}
          startupModelOptions={startupModelOptions}
          models={models}
          modelInstances={modelInstances}
          modelHealthResults={modelHealthResults}
          systemStatus={systemStatus}
          checkingModelId={checkingModelId}
          runtimeActionModelId={runtimeActionModelId}
          onCheckModelInstance={onCheckModelInstance}
          onStartModelRuntime={onStartModelRuntime}
          onStopModelRuntime={onStopModelRuntime}
          onToggleModelInstance={onToggleModelInstance}
          onProvisionCompleted={() => {
            void Promise.all([
              loadModelInstances(),
              loadSystemStatus(),
              loadAppSettings(),
              fetchVocalCleanCapabilities()
                .then((caps) => {
                  setVoiceCleanCapabilities(caps);
                  setVoiceCleanMode((current) => {
                    if (current === "separate_and_denoise" || current === "separate_vocals") {
                      return caps.separation_ready ? current : caps.recommended_mode;
                    }
                    return caps.recommended_mode;
                  });
                })
                .catch(() => undefined)
            ]);
            window.dispatchEvent(new Event("opentts:tools-changed"));
          }}
          openModelDirectory={openModelDirectory}
          appUpdate={appUpdate}
          onCheckAppUpdate={onCheckAppUpdate}
          onDownloadAppUpdate={onDownloadAppUpdate}
          onInstallAppUpdate={onInstallAppUpdate}
          settingsMigrationAction={settingsMigrationAction}
          onExportSettingsBackup={onExportSettingsBackup}
          onImportSettingsBackup={onImportSettingsBackup}
        />
      )}
      {appConfirmation && (
        <ConfirmationDialog
          request={appConfirmation}
          onCancel={() => settleConfirmation(false)}
          onConfirm={() => settleConfirmation(true)}
        />
      )}
      {globalRefreshMessage && (
        <div className={`globalToast ${globalRefreshMessage.tone === "error" ? "error" : ""}`} role={globalRefreshMessage.tone === "error" ? "alert" : "status"} aria-live={globalRefreshMessage.tone === "error" ? "assertive" : "polite"}>
          {globalRefreshMessage.tone === "error" ? <AlertCircle size={16} strokeWidth={1.9} /> : <CheckCircle2 size={16} strokeWidth={1.9} />}
          <span>{globalRefreshMessage.text}</span>
        </div>
      )}
      {voiceMessage && (
        <div className="voiceToast" role="status" aria-live="polite">
          <CheckCircle2 size={16} strokeWidth={1.9} />
          <span>{voiceMessage}</span>
        </div>
      )}
    </main>
  );
}
