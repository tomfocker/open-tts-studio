import type { GenerateSpeechOptions } from "./api";
import type {
  AppUpdateState,
  AudioAsset,
  BgmImportResult,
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
  BilibiliParsedLink,
  BilibiliPollLoginPayload,
  BilibiliSamplerState,
  DouyinBgmState,
  DouyinBgmSyncSettings,
  GlobalLlmSettings,
  IpcResponse,
  SavedBgmClip,
  SpeechResult,
  TaskResult
} from "./types";

export type PrimaryWorkspace = "creation" | "doubao" | "batch" | "realtime" | "transcription" | "sampler" | "enhancement" | "separation" | "assets";

export type WorkspaceAudioHandoff = {
  nonce: number;
  fileName: string;
  audioUrl?: string;
  filePath?: string;
  label?: string;
  text?: string;
};

export type GlobalBgmMixTarget = {
  title: string;
  audioUrl: string;
  filePath?: string;
};

export type TaskCenterResult = TaskResult & {
  task_id: string;
  task_title: string;
  source: string;
  status: string;
  created_at: string;
  asset: AudioAsset | null;
  bilibili_history_id?: string;
  relation: "task" | "orphan" | "history";
  summary_only?: boolean;
};

export type DesktopStorageInfo = {
  currentRoot: string;
  configuredRoot: string | null;
  defaultRoot: string;
  pendingRestartRoot: string | null;
  envOverridden: boolean;
  modelStoreRoot: string;
  dataRoot: string;
  outputsRoot: string;
};

declare global {
  interface Window {
    desktopWindow?: {
      minimize: () => void;
      maximize: () => void;
      close: () => void;
      isMaximized?: () => Promise<boolean>;
      setTheme?: (theme: AppTheme) => void;
      onMaximizedChanged?: (listener: (maximized: boolean) => void) => () => void;
    };
    desktopBackend?: {
      ensureOnline: () => Promise<{ ready: boolean; status: string; message?: string | null }>;
      restart?: () => Promise<{ ready: boolean; status: string; message?: string | null }>;
      onStatusChanged?: (
        listener: (payload: { ready: boolean; status: string; error?: string | null; retries?: number }) => void
      ) => () => void;
    };
    desktopSystem?: {
      setKeepAwake: (active: boolean, reason?: string) => Promise<{ active: boolean; reasons: string[] }>;
      setActiveTasks?: (reason: string, active: boolean, label?: string) => Promise<{ hasActive: boolean; reasons: string[]; labels: string[] }>;
      openLogsDir?: () => Promise<string>;
    };
    desktopStorage?: {
      getInfo: () => Promise<DesktopStorageInfo>;
      chooseRoot: () => Promise<{ success: boolean; cancelled?: boolean; error?: string; data: DesktopStorageInfo }>;
      resetDefault: () => Promise<{ success: boolean; error?: string; data: DesktopStorageInfo }>;
      relaunch: () => Promise<{ success: boolean }>;
    };
    desktopLlmSettings?: {
      load: () => Promise<GlobalLlmSettings>;
      save: (settings: GlobalLlmSettings) => Promise<unknown>;
    };
    desktopFiles?: {
      openPath: (targetPath: string) => Promise<string>;
      revealInFolder: (targetPath: string) => Promise<void>;
      selectDirectory: () => Promise<string | null>;
      selectPythonExecutable: () => Promise<string | null>;
      selectModelArchive: () => Promise<string | null>;
      selectReferenceAudio: () => Promise<string | null>;
      selectTranscriptionMedia: () => Promise<{ id: string; fileName: string; fileSizeBytes: number } | null>;
      selectAudioEnhancementMedia: () => Promise<{ id: string; fileName: string; fileSizeBytes: number } | null>;
      selectAudioSeparationMedia: () => Promise<{ id: string; fileName: string; fileSizeBytes: number } | null>;
      saveTranscriptionExport: (content: string, defaultName: string, extension: "txt" | "srt") => Promise<string | null>;
      readSelectedAudio: (targetPath: string) => Promise<Uint8Array>;
      readManagedReferenceAudio: (targetPath: string) => Promise<Uint8Array>;
      selectVoicePackage: () => Promise<string | null>;
      saveVoicePackage: (sourcePath: string, defaultName: string) => Promise<string | null>;
      selectBgmBackup: () => Promise<string | null>;
      saveBgmBackup: (sourcePath: string, defaultName: string) => Promise<string | null>;
      saveBgmAudioFile: (sourcePath: string, defaultName: string) => Promise<string | null>;
      saveSettingsBackup: (content: string) => Promise<string | null>;
      selectSettingsBackup: () => Promise<{ path: string; content: string } | null>;
    };
    desktopClipboard?: {
      writeText: (content: string) => Promise<void>;
    };
    desktopExternal?: {
      openLegadoImport: (targetUrl: string) => Promise<string>;
    };
    desktopDoubao?: {
      openWebLogin: (options?: { cookieName?: string }) => Promise<
        | { status: "confirmed"; id: string; name: string; cookieNames: string[] }
        | { status: "cancelled" }
        | { status: "timeout" }
        | { status: "error"; message: string }
      >;
    };
    desktopNetease?: {
      openWebLogin: () => Promise<
        | {
            status: "confirmed";
            account: {
              logged_in: boolean;
              user_id?: number | null;
              nickname: string;
              avatar_url: string;
              vip_type: number;
              is_vip: boolean;
              updated_at: string;
            };
          }
        | { status: "cancelled" }
        | { status: "timeout" }
        | { status: "error"; message: string }
      >;
    };
    desktopDouyinBgm?: {
      getState: () => Promise<DouyinBgmState>;
      openLogin: (options?: { verifyOnly?: boolean }) => Promise<{
        status: "confirmed" | "verified" | "cancelled" | "timeout" | "error";
        message?: string;
        state: DouyinBgmState;
      }>;
      logout: () => Promise<DouyinBgmState>;
      updateSettings: (patch: Partial<DouyinBgmSyncSettings>) => Promise<DouyinBgmState>;
      syncNow: (options?: { autoDownload?: boolean }) => Promise<{
        ok: boolean;
        skipped?: boolean;
        error?: string;
        addedClips?: SavedBgmClip[];
        state: DouyinBgmState;
      }>;
      downloadTrack: (
        trackKey: string,
        options?: { saveToLibrary?: boolean; outputFormat?: "mp3" | "wav" }
      ) => Promise<{
        imported: BgmImportResult;
        state: DouyinBgmState;
      }>;
      downloadAllNew: (options?: { outputFormat?: "mp3" | "wav" }) => Promise<{
        downloaded: SavedBgmClip[];
        failed: Array<{ key: string; title: string; error: string }>;
        state: DouyinBgmState;
      }>;
      onStateChanged: (
        listener: (payload: { state: DouyinBgmState; addedClips: SavedBgmClip[] }) => void
      ) => () => void;
    };
    desktopUpdater?: {
      getState: () => Promise<AppUpdateState>;
      check: () => Promise<AppUpdateState>;
      download: () => Promise<AppUpdateState>;
      install: () => Promise<AppUpdateState>;
      onStateChanged: (listener: (state: AppUpdateState) => void) => () => void;
    };
    desktopBilibiliSampler?: {
      getSession: () => Promise<IpcResponse<BilibiliLoginSession>>;
      startLogin: () => Promise<IpcResponse<BilibiliLoginQrPayload>>;
      pollLogin: () => Promise<IpcResponse<BilibiliPollLoginPayload>>;
      logout: () => Promise<IpcResponse>;
      parseLink: (link: string) => Promise<IpcResponse<BilibiliParsedLink>>;
      loadAudioOptions: (kind: BilibiliParsedLink["kind"], itemId: string, qn?: number) => Promise<IpcResponse<BilibiliAudioOptionsResult>>;
      extractSample: (request: BilibiliExtractSampleRequest) => Promise<IpcResponse<BilibiliExtractSampleResult>>;
      downloadVideo: (request: BilibiliDownloadVideoRequest) => Promise<IpcResponse<BilibiliDownloadVideoResult>>;
      listHistory: () => Promise<IpcResponse<BilibiliMediaHistoryEntry[]>>;
      getHistoryItem: (historyId: string) => Promise<IpcResponse<BilibiliMediaHistoryItem>>;
      extractHistorySample: (historyId: string, request: BilibiliExtractSampleRequest) => Promise<IpcResponse<BilibiliExtractLocalSampleResult>>;
      importLocalMedia?: () => Promise<IpcResponse<BilibiliMediaHistoryItem | null>>;
      revealHistoryItem?: (historyId: string) => Promise<IpcResponse>;
      stageTranscription: (historyId: string) => Promise<IpcResponse<{ id: string; fileName: string; fileSizeBytes: number }>>;
      removeHistory: (historyId: string) => Promise<IpcResponse>;
      cancelExtract: () => Promise<IpcResponse>;
      onStateChanged: (listener: (state: BilibiliSamplerState) => void) => () => void;
    };
  }
}

export type VoiceReferencePreset = {
  id: string;
  name: string;
  referenceAudio?: string;
  referenceText?: string;
  sourceType?: string;
  sourceUrl?: string;
  referenceAudioManaged?: boolean;
  originalReferenceAudio?: string;
};

export type VoicePreset = {
  id: string;
  name: string;
  subtitle: string;
  initials: string;
  background: string;
  referenceAudio?: string;
  referenceText?: string;
  authorizationStatus?: string;
  sourceType?: string;
  sourceUrl?: string;
  referenceAudioManaged?: boolean;
  originalReferenceAudio?: string;
  references: VoiceReferencePreset[];
  activeReferenceId?: string;
  modelBinding?: {
    modelId: string;
    weights: Record<string, string>;
  };
};

export type VoiceAvatarPackId = "studio" | "classic";

export type VoiceAvatar =
  | { kind: "pack"; packId?: VoiceAvatarPackId; index: number }
  | { kind: "custom"; dataUrl: string };

export type VoiceManagerDraft = {
  name: string;
  referenceName: string;
  referenceText: string;
};

export type ResultVoiceSaveMode = "create" | "append";

export type VoiceLibrarySaveSource = {
  kind: "result" | "asset";
  filePath: string;
  referenceText?: string;
  modelName: string;
  sourceVoiceName: string;
  displayName: string;
  durationSeconds?: number;
  authorizationStatus: string;
  sourceType: string;
};

export type ReferenceAudioEditorTarget =
  | { kind: "create" }
  | { kind: "append"; voiceId: string }
  | { kind: "replace"; voiceId: string; referenceId: string }
  | { kind: "trim"; voiceId: string; referenceId: string };

export type ReferenceAudioEditorState = {
  sourcePath: string;
  previewUrl: string;
  name: string;
  durationSeconds: number;
  trimStartSeconds: number;
  trimEndSeconds: number;
  autoRecognize: boolean;
  target: ReferenceAudioEditorTarget;
};

export type WaveformStatus = "idle" | "loading" | "ready" | "unavailable";

export type AppTheme = "light" | "dark";
export type AccentTheme = "emerald" | "azure" | "violet" | "amber" | "rose";

export type ThemeTransitionDocument = Document & {
  startViewTransition?: (updateCallback: () => void) => { ready: Promise<void> };
};

export type DrawCandidate = {
  id: string;
  index: number;
  result: SpeechResult;
  modelName: string;
  voiceName: string;
  input: string;
};

export type DrawSession = {
  id: string;
  total: number;
  currentIndex: number;
  successful: number;
  failed: number;
  status: "running" | "stopping" | "completed" | "cancelled";
  activeJobId: string | null;
  cancelRequested: boolean;
  model: string;
  input: string;
  options: GenerateSpeechOptions;
  modelName: string;
  voiceName: string;
  handlingTerminalJob: boolean;
};

export type GenerationProgress = {
  percent: number;
  phaseIndex: number;
  phaseTitle: string;
  detail: string;
  estimate: string;
};

export type SettingsDraft = {
  api_host: string;
  api_port: number;
  indextts2_root: string;
  indextts2_idle_timeout_seconds: number;
  local_api_idle_timeout_seconds: number;
  asr_backend: "sensevoice" | "qwen3";
  audio_enhancement_python: string;
  audio_enhancement_device: "auto" | "cuda" | "cpu";
  deepfilternet3_root: string;
  mossformer2_se_root: string;
  audio_separation_python: string;
  audio_separation_root: string;
  audio_separation_device: "auto" | "cuda" | "cpu";
  voxcpm2_root: string;
  voxcpm2_api_host: string;
  voxcpm2_api_port: number;
  breeze_tts2_root: string;
  breeze_tts2_api_host: string;
  breeze_tts2_api_port: number;
  default_model_id: "indextts2" | "voxcpm2" | "breeze_tts2";
  prewarm_default_model_on_startup: boolean;
};

export type SettingsSection = "common" | "engines" | "tools" | "system";

export type ModelProfileDraft = {
  package_label: string;
  user_note: string;
};

export type PendingModelSwitch = {
  targetModelId: string;
  loadedModelIds: string[];
};

export type ModelWarmupState = {
  modelId: string;
  status: "waiting" | "warming" | "ready" | "failed";
  message: string;
};

export const cloneModeLabels = ["文本生成", "音色设计", "可控克隆", "极致克隆"] as const;
export type CloneMode = (typeof cloneModeLabels)[number];

export type ControlPromptPreset = {
  label: string;
  prompt: string;
};
