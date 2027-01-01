import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Info,
  Keyboard,
  Loader2,
  Mic2,
  Moon,
  Palette,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Wand2,
  Waves,
  Wifi,
  Wrench,
  X
} from "lucide-react";
import { type CSSProperties, type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useState } from "react";

import { cleanupTempCache, fetchTempCacheSummary } from "../api";
import type { TempCacheSummary } from "../types";

import type {
  AccentTheme,
  AppTheme,
  DesktopStorageInfo,
  SettingsDraft,
  SettingsSection
} from "../app-types";
import type {
  AppSettings,
  AppUpdateState,
  GlobalLlmSettings,
  ModelDirectory,
  ModelHealthResult,
  ModelInfo,
  ModelInstanceProfile,
  SystemStatus
} from "../types";
import {
  commercialUseLabel,
  getWorkerStatusForModel,
  isRuntimeControllable,
  modelInstanceStatusLabel,
  qwenRuntimeLabel,
  workerBadgeText,
  workerReleaseText
} from "../utils/app-helpers";
import { accentThemeOptions } from "../utils/app-presets";
import { ModelProvisionPanel } from "./ModelProvisionPanel";
import { PronunciationLexiconPanel } from "./PronunciationLexiconPanel";
import "./settings-center.css";

const IDLE_PRESETS = [
  { label: "3 分钟", seconds: 180 },
  { label: "10 分钟", seconds: 600 },
  { label: "30 分钟", seconds: 1800 },
  { label: "1 小时", seconds: 3600 }
] as const;

export type SettingsCenterModalProps = {
  settingsBodyRef: RefObject<HTMLDivElement>;
  settingsSection: SettingsSection;
  navigateSettingsSection: (section: SettingsSection, targetSelector?: string) => void;
  closeSettings: () => Promise<boolean>;

  online: boolean;
  apiBaseLabel: string;
  theme: AppTheme;
  setTheme: (theme: AppTheme) => void;
  accentTheme: AccentTheme;
  setAccentTheme: (accent: AccentTheme) => void;

  storageInfo: DesktopStorageInfo | null;
  storageActionPending: boolean;
  storageMessage: string | null;
  storageError: string | null;
  onChooseUnifiedStorageRoot: () => Promise<void>;
  onResetUnifiedStorageRoot: () => Promise<void>;
  onRelaunchAppForStorage: () => Promise<void>;

  appSettings: AppSettings | null;
  appSettingsLoading: boolean;
  settingsDraft: SettingsDraft;
  setSettingsDraft: Dispatch<SetStateAction<SettingsDraft>>;
  settingsDirty: boolean;
  settingsSaving: boolean;
  settingsError: string | null;
  settingsMessage: string | null;
  restoreSettingsDraft: () => void;
  onSaveSettings: () => Promise<void>;

  globalLlmSettings: GlobalLlmSettings;
  setGlobalLlmSettings: Dispatch<SetStateAction<GlobalLlmSettings>>;
  globalLlmDirty: boolean;
  globalLlmLoading: boolean;
  globalLlmTesting: boolean;
  globalLlmSaving: boolean;
  globalLlmError: string | null;
  globalLlmMessage: string | null;
  onTestGlobalLlm: () => Promise<void>;

  startupModelOptions: ModelInfo[];
  models: ModelInfo[];
  modelInstances: ModelInstanceProfile[];
  modelHealthResults: Record<string, ModelHealthResult>;
  systemStatus: SystemStatus | null;
  checkingModelId: string | null;
  runtimeActionModelId: string | null;
  onCheckModelInstance: (instance: ModelInstanceProfile) => Promise<void>;
  onStartModelRuntime: (instance: ModelInstanceProfile) => Promise<void>;
  onStopModelRuntime: (instance: ModelInstanceProfile) => Promise<void>;
  onToggleModelInstance: (instance: ModelInstanceProfile) => Promise<void>;
  onProvisionCompleted: () => void;

  openModelDirectory: (directory: ModelDirectory) => Promise<void>;

  appUpdate: AppUpdateState | null;
  onCheckAppUpdate: () => Promise<void>;
  onDownloadAppUpdate: () => Promise<void>;
  onInstallAppUpdate: () => Promise<void>;

  settingsMigrationAction: "export" | "import" | null;
  onExportSettingsBackup: () => Promise<void>;
  onImportSettingsBackup: () => Promise<void>;
};

export function SettingsCenterModal(props: SettingsCenterModalProps) {
  const {
    settingsBodyRef,
    settingsSection,
    navigateSettingsSection,
    closeSettings,
    online,
    apiBaseLabel,
    theme,
    setTheme,
    accentTheme,
    setAccentTheme,
    storageInfo,
    storageActionPending,
    storageMessage,
    storageError,
    onChooseUnifiedStorageRoot,
    onResetUnifiedStorageRoot,
    onRelaunchAppForStorage,
    appSettings,
    appSettingsLoading,
    settingsDraft,
    setSettingsDraft,
    settingsDirty,
    settingsSaving,
    settingsError,
    settingsMessage,
    restoreSettingsDraft,
    onSaveSettings,
    globalLlmSettings,
    setGlobalLlmSettings,
    globalLlmDirty,
    globalLlmLoading,
    globalLlmTesting,
    globalLlmSaving,
    globalLlmError,
    globalLlmMessage,
    onTestGlobalLlm,
    startupModelOptions,
    models,
    modelInstances,
    modelHealthResults,
    systemStatus,
    checkingModelId,
    runtimeActionModelId,
    onCheckModelInstance,
    onStartModelRuntime,
    onStopModelRuntime,
    onToggleModelInstance,
    onProvisionCompleted,
    openModelDirectory,
    appUpdate,
    onCheckAppUpdate,
    onDownloadAppUpdate,
    onInstallAppUpdate,
    settingsMigrationAction,
    onExportSettingsBackup,
    onImportSettingsBackup
  } = props;

  const settingsDefaultModelName =
    startupModelOptions.find((model) => model.id === settingsDraft.default_model_id)?.display_name
    ?? settingsDraft.default_model_id;
  const settingsLlmConfigured = Boolean(globalLlmSettings.baseUrl.trim() && globalLlmSettings.model.trim());
  const readyEngineCount = modelInstances.filter((item) => item.status === "ready").length;
  const anyDirty = settingsDirty || globalLlmDirty;
  const settingsHydrating = appSettingsLoading && !appSettings;
  const hasDesktopStorage = Boolean(window.desktopStorage);

  const [tempCache, setTempCache] = useState<TempCacheSummary | null>(null);
  const [tempCacheLoading, setTempCacheLoading] = useState(false);
  const [tempCacheCleaning, setTempCacheCleaning] = useState(false);
  const [opsFeedback, setOpsFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [backendRestarting, setBackendRestarting] = useState(false);

  const refreshTempCache = useCallback(async () => {
    setTempCacheLoading(true);
    try {
      const summary = await fetchTempCacheSummary(false);
      setTempCache(summary);
    } catch {
      // ignore if offline
    } finally {
      setTempCacheLoading(false);
    }
  }, []);

  useEffect(() => {
    if (settingsSection === "system" && online) {
      void refreshTempCache();
    }
  }, [online, refreshTempCache, settingsSection]);

  const formatCacheBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const handleCleanupTempCache = async (orphansOnly: boolean) => {
    setTempCacheCleaning(true);
    setOpsFeedback(null);
    try {
      const result = await cleanupTempCache(orphansOnly);
      setOpsFeedback({
        tone: "ok",
        text: `已清理 ${result.deleted_files} 个临时缓存文件，释放 ${formatCacheBytes(result.freed_bytes)}。`
      });
      await refreshTempCache();
    } catch (err) {
      setOpsFeedback({ tone: "error", text: err instanceof Error ? err.message : "清理临时缓存失败。" });
    } finally {
      setTempCacheCleaning(false);
    }
  };

  const handleOpenLogsDir = async () => {
    setOpsFeedback(null);
    try {
      if (window.desktopSystem?.openLogsDir) {
        const opened = await window.desktopSystem.openLogsDir();
        setOpsFeedback({ tone: "ok", text: `已打开日志目录：${opened}` });
      } else {
        setOpsFeedback({ tone: "error", text: "浏览器预览模式不支持打开本机日志目录，请在桌面客户端操作。" });
      }
    } catch (err) {
      setOpsFeedback({ tone: "error", text: err instanceof Error ? err.message : "打开日志目录失败。" });
    }
  };

  const handleRestartBackend = async () => {
    setBackendRestarting(true);
    setOpsFeedback(null);
    try {
      if (window.desktopBackend?.restart) {
        const res = await window.desktopBackend.restart();
        setOpsFeedback({
          tone: res.ready ? "ok" : "error",
          text: res.ready ? "本地后端已重启并恢复在线。" : res.message ?? "后端重启未就绪，请查看日志。"
        });
      } else {
        setOpsFeedback({ tone: "error", text: "当前未运行在 Electron 托管后端模式下，无法一键重启。" });
      }
    } catch (err) {
      setOpsFeedback({ tone: "error", text: err instanceof Error ? err.message : "重启后端失败。" });
    } finally {
      setBackendRestarting(false);
    }
  };

  const handleCopyDiagnosticSummary = async () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      appVersion: appUpdate?.currentVersion ?? "dev",
      online,
      apiBase: apiBaseLabel,
      storageRoot: currentStorageRoot,
      modelStoreRoot: currentModelStoreRoot,
      defaultModel: settingsDraft.default_model_id,
      models: modelInstances.map((item) => ({
        id: item.model_id,
        status: item.status,
        enabled: item.enabled,
        lastError: item.last_error ?? null
      })),
      tempCache: tempCache
        ? { fileCount: tempCache.file_count, totalBytes: tempCache.total_bytes }
        : null,
      gpu: systemStatus?.gpu ?? null
    };
    const text = JSON.stringify(payload, null, 2);
    try {
      if (window.desktopClipboard?.writeText) {
        await window.desktopClipboard.writeText(text);
      } else {
        await navigator.clipboard.writeText(text);
      }
      setOpsFeedback({ tone: "ok", text: "已复制系统诊断摘要（不含 API Key 与 Cookie）到剪贴板。" });
    } catch {
      setOpsFeedback({ tone: "error", text: "复制诊断摘要失败，请检查剪贴板权限。" });
    }
  };

  const currentStorageRoot = storageInfo?.currentRoot ?? appSettings?.storage_root ?? "";
  const currentModelStoreRoot =
    storageInfo?.modelStoreRoot
    ?? appSettings?.model_store_root
    ?? (currentStorageRoot ? `${currentStorageRoot}\\models` : "");
  const currentOutputsRoot =
    storageInfo?.outputsRoot
    ?? appSettings?.output_dir
    ?? (currentStorageRoot ? `${currentStorageRoot}\\data\\outputs` : "");
  const pendingRestartRoot = storageInfo?.pendingRestartRoot ?? null;

  const storageBadge = pendingRestartRoot
    ? { cls: "warn", text: "待重启生效" }
    : storageInfo?.envOverridden
      ? { cls: "", text: "环境变量托管" }
      : storageInfo?.configuredRoot
        ? { cls: "ready", text: "自定义目录" }
        : { cls: "ready", text: "统一托管" };

  // Voice tools readiness badges
  const asrReady = settingsDraft.asr_backend === "qwen3"
    ? Boolean(appSettings?.qwen_asr_model_installed)
    : Boolean(appSettings?.sensevoice_ready);
  const dfReady = Boolean(appSettings?.deepfilternet3_ready ?? (appSettings?.deepfilternet3_native_ready || (appSettings?.deepfilternet3_model_installed && appSettings?.audio_enhancement_runtime_installed)));
  const mfReady = Boolean(appSettings?.mossformer2_ready ?? (appSettings?.mossformer2_se_model_installed && appSettings?.audio_enhancement_runtime_installed));
  const enhBothReady = dfReady && mfReady;
  const enhAnyReady = dfReady || mfReady || Boolean(appSettings?.audio_enhancement_ready);
  const sepReady = Boolean(appSettings?.audio_separation_ready);

  const settingsOffline = !appSettings && !settingsHydrating;
  const enhancementBadge = settingsHydrating
    ? { cls: "loading", text: "正在检测…" }
    : settingsOffline
      ? { cls: "", text: "等待连接" }
      : enhBothReady
        ? { cls: "ready", text: "双模型已就绪" }
        : dfReady && appSettings?.deepfilternet3_bundled
          ? { cls: "ready", text: "DeepFilterNet3 随包就绪" }
          : enhAnyReady
            ? { cls: "ready", text: "部分模型就绪" }
            : { cls: "warn", text: "未安装" };

  const separationBadge = settingsHydrating
    ? { cls: "loading", text: "正在检测…" }
    : settingsOffline
      ? { cls: "", text: "等待连接" }
      : sepReady
        ? { cls: "ready", text: "已就绪" }
        : { cls: "warn", text: "未安装" };

  const asrBadge = settingsHydrating
    ? { cls: "loading", text: "正在检测…" }
    : settingsOffline
      ? { cls: "", text: "等待连接" }
      : asrReady
        ? { cls: "ready", text: "已就绪" }
        : { cls: "warn", text: "未安装" };

  return (
    <div
      className="settingsOverlay"
      role="dialog"
      aria-modal="true"
      aria-label="设置中心"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          void closeSettings();
        }
      }}
    >
      <section className="settingsDialog settingsCenterDialog">
        <header className="scHeader">
          <div className="scHeaderCopy">
            <strong>设置中心</strong>
          </div>
          <button type="button" className="modalClose" title="关闭设置中心" aria-label="关闭设置中心" onClick={() => void closeSettings()}>
            <X size={18} strokeWidth={2} />
          </button>
        </header>

        <section className="scOverview" aria-label="状态概览">
          <button
            type="button"
            className={pendingRestartRoot ? "scOverviewCard" : "scOverviewCard ready"}
            onClick={() => navigateSettingsSection("common", "#settings-unified-storage")}
          >
            <span className="scOverviewIcon"><HardDrive size={15} strokeWidth={2} /></span>
            <span className="scOverviewCopy">
              <small>统一存储目录</small>
              <strong>{currentStorageRoot || (settingsHydrating ? "正在读取…" : "D:\\open-tts")}</strong>
              <em>{pendingRestartRoot ? "已选新目录 · 待重启" : "模型、运行时与成品"}</em>
            </span>
            <ChevronRight className="scOverviewArrow" size={14} />
          </button>

          <button
            type="button"
            className="scOverviewCard ready"
            onClick={() => navigateSettingsSection("common", "#settings-generation-preferences")}
          >
            <span className="scOverviewIcon"><Cpu size={15} strokeWidth={2} /></span>
            <span className="scOverviewCopy">
              <small>默认语音引擎</small>
              <strong>{settingsDefaultModelName}</strong>
              <em>{settingsDraft.prewarm_default_model_on_startup ? "启动时自动预热" : "使用时按需加载"}</em>
            </span>
            <ChevronRight className="scOverviewArrow" size={14} />
          </button>

          <button
            type="button"
            className={settingsLlmConfigured ? "scOverviewCard ready" : "scOverviewCard"}
            onClick={() => navigateSettingsSection("common", "#settings-global-llm")}
          >
            <span className="scOverviewIcon"><Sparkles size={15} strokeWidth={2} /></span>
            <span className="scOverviewCopy">
              <small>AI 文本助手</small>
              <strong>{settingsLlmConfigured ? "已连接配置" : "未配置"}</strong>
              <em>{globalLlmSettings.model || "润色提示词 / 实时对话"}</em>
            </span>
            <ChevronRight className="scOverviewArrow" size={14} />
          </button>

          <button
            type="button"
            className={online ? "scOverviewCard ready" : "scOverviewCard"}
            onClick={() => navigateSettingsSection("system", "#settings-api-service")}
          >
            <span className="scOverviewIcon"><Server size={15} strokeWidth={2} /></span>
            <span className="scOverviewCopy">
              <small>本地服务</small>
              <strong>{online ? "运行正常" : "等待重连"}</strong>
              <em>{apiBaseLabel}</em>
            </span>
            <ChevronRight className="scOverviewArrow" size={14} />
          </button>
        </section>

        <nav className="scTabs" aria-label="设置分组">
          {([
            ["common", "常规偏好", SlidersHorizontal],
            ["engines", "语音引擎", Cpu],
            ["tools", "语音工具", Wand2],
            ["system", "外观与系统", Palette]
          ] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              className={settingsSection === id ? "scTab active" : "scTab"}
              aria-current={settingsSection === id ? "page" : undefined}
              onClick={() => navigateSettingsSection(id)}
            >
              <Icon size={15} strokeWidth={2} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div ref={settingsBodyRef} className="scBody" data-section={settingsSection}>
          {/* ==================== Tab 1: 常规偏好 ==================== */}
          {settingsSection === "common" && (
            <>
              <section id="settings-unified-storage" className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><HardDrive size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>统一存储目录</strong>
                      <span>模型、运行时、音色库与输出文件统一存放于此，换盘只需修改此目录</span>
                    </div>
                  </div>
                  <span className={`scBadge ${storageBadge.cls}`}>{storageBadge.text}</span>
                </div>

                <div className="scStorageRootBox">
                  <div className="scStoragePathMain">
                    <small>当前目录（升级不覆盖）</small>
                    <code>{currentStorageRoot || (settingsHydrating ? "正在同步目录…" : "D:\\open-tts")}</code>
                  </div>
                  <div className="scStorageActions">
                    <button
                      type="button"
                      className="primaryAction settingsAction"
                      disabled={!hasDesktopStorage || storageActionPending || Boolean(storageInfo?.envOverridden)}
                      title={
                        !hasDesktopStorage
                          ? "浏览器预览模式不支持修改本机目录，请在桌面软件中操作"
                          : storageInfo?.envOverridden
                            ? "当前由环境变量 OPEN_TTS_STORAGE_ROOT 接管"
                            : "选择任意磁盘文件夹，作为所有模型与数据的统一存放目录"
                      }
                      onClick={() => void onChooseUnifiedStorageRoot()}
                    >
                      {storageActionPending ? <Loader2 className="spin" size={14} /> : <FolderOpen size={14} strokeWidth={1.9} />}
                      <span>更换存储目录</span>
                    </button>
                    <button
                      type="button"
                      className="secondaryAction settingsAction"
                      disabled={!currentStorageRoot}
                      onClick={() =>
                        void openModelDirectory({
                          id: "storage-root",
                          display_name: "统一存储目录",
                          path: currentStorageRoot,
                          exists: Boolean(currentStorageRoot),
                          kind: "storage_root"
                        })
                      }
                    >
                      <FolderOpen size={14} strokeWidth={1.9} />
                      <span>打开目录</span>
                    </button>
                    {storageInfo?.configuredRoot && !storageInfo.envOverridden && (
                      <button
                        type="button"
                        className="secondaryAction settingsAction"
                        disabled={storageActionPending}
                        onClick={() => void onResetUnifiedStorageRoot()}
                      >
                        <RotateCcw size={14} strokeWidth={1.9} />
                        <span>恢复默认</span>
                      </button>
                    )}
                  </div>
                </div>

                {pendingRestartRoot && (
                  <div className="scPendingRestartBox" role="status" aria-live="polite">
                    <div className="scPendingRestartCopy">
                      <strong>
                        <RefreshCw size={14} />
                        <span>已切换目标目录，重启软件后生效</span>
                      </strong>
                      <span>
                        新目录：<code>{pendingRestartRoot}</code>。如需保留已下载的模型和音色，可先关闭软件，把原目录的 <code>models</code> 和 <code>data</code> 文件夹整体复制到新目录后再启动（旧路径会自动修正）。
                      </span>
                    </div>
                    <button
                      type="button"
                      className="primaryAction settingsAction"
                      disabled={storageActionPending}
                      onClick={() => void onRelaunchAppForStorage()}
                    >
                      <RefreshCw size={14} />
                      <span>立即重启生效</span>
                    </button>
                  </div>
                )}

                {(storageError || storageMessage) && !pendingRestartRoot && (
                  <div
                    role={storageError ? "alert" : "status"}
                    aria-live={storageError ? "assertive" : "polite"}
                    className={storageError ? "settingsFeedback error" : "settingsFeedback"}
                  >
                    {storageError ? <AlertCircle size={15} /> : <CheckCircle2 size={15} />}
                    <span>{storageError ?? storageMessage}</span>
                  </div>
                )}

                <div className="scStorageSubGrid">
                  <div className="scStorageSubItem">
                    <div className="scStorageSubCopy">
                      <strong>模型与运行时（自动探测）</strong>
                      <span title={currentModelStoreRoot}>{currentModelStoreRoot || "—"}</span>
                      <em>包含 TTS 引擎、ASR、降噪、去 BGM</em>
                    </div>
                    <button
                      type="button"
                      className="pathPickButton scStorageSubBtn"
                      disabled={!currentModelStoreRoot}
                      onClick={() =>
                        void openModelDirectory({
                          id: "model-store",
                          display_name: "模型与运行时目录",
                          path: currentModelStoreRoot,
                          exists: Boolean(currentModelStoreRoot),
                          kind: "model_store"
                        })
                      }
                    >
                      <FolderOpen size={13} />
                      <span>打开</span>
                    </button>
                  </div>

                  <div className="scStorageSubItem">
                    <div className="scStorageSubCopy">
                      <strong>音色库与配音成品</strong>
                      <span title={currentOutputsRoot}>{currentOutputsRoot || "—"}</span>
                      <em>包含参考音频、配置与导出音频</em>
                    </div>
                    <button
                      type="button"
                      className="pathPickButton scStorageSubBtn"
                      disabled={!currentOutputsRoot}
                      onClick={() =>
                        void openModelDirectory({
                          id: "outputs",
                          display_name: "配音成品输出目录",
                          path: currentOutputsRoot,
                          exists: Boolean(currentOutputsRoot),
                          kind: "output"
                        })
                      }
                    >
                      <FolderOpen size={13} />
                      <span>打开</span>
                    </button>
                  </div>
                </div>

                {!hasDesktopStorage && (
                  <div className="scHintNote">
                    <Info size={14} />
                    <span>当前为浏览器预览模式；更换统一存储目录请在桌面软件中操作。</span>
                  </div>
                )}

                {storageInfo?.envOverridden && (
                  <div className="scHintNote">
                    <Info size={14} />
                    <span>当前由系统环境变量 OPEN_TTS_STORAGE_ROOT 接管；如需改由界面切换，请先移除该环境变量。</span>
                  </div>
                )}
              </section>

              <section id="settings-generation-preferences" className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Cpu size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>语音生成与显存管理</strong>
                    </div>
                  </div>
                </div>

                <label className="scField">
                  <span>启动默认语音引擎</span>
                  <select
                    value={settingsDraft.default_model_id}
                    onChange={(event) => {
                      const modelId = event.target.value as SettingsDraft["default_model_id"];
                      setSettingsDraft((draft) => ({ ...draft, default_model_id: modelId }));
                    }}
                  >
                    {startupModelOptions.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.display_name}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="scSwitchRow">
                  <div>
                    <strong>打开软件时自动预热默认引擎</strong>
                    <span>启动时提前加载默认引擎，约占用 6–8 GB 显存</span>
                  </div>
                  <button
                    type="button"
                    className={settingsDraft.prewarm_default_model_on_startup ? "scToggleBtn active" : "scToggleBtn"}
                    aria-pressed={settingsDraft.prewarm_default_model_on_startup}
                    onClick={() =>
                      setSettingsDraft((draft) => ({
                        ...draft,
                        prewarm_default_model_on_startup: !draft.prewarm_default_model_on_startup
                      }))
                    }
                  >
                    <span>{settingsDraft.prewarm_default_model_on_startup ? "已开启" : "已关闭"}</span>
                  </button>
                </div>

                <div className="scField">
                  <span>闲置自动释放显存</span>
                  <div className="scIdleRow">
                    <div className="scNumberBox">
                      <input
                        type="number"
                        min={30}
                        max={86400}
                        step={30}
                        value={settingsDraft.indextts2_idle_timeout_seconds}
                        onChange={(event) => {
                          const seconds = Number(event.target.value);
                          setSettingsDraft((draft) => ({
                            ...draft,
                            indextts2_idle_timeout_seconds: seconds,
                            local_api_idle_timeout_seconds: seconds
                          }));
                        }}
                      />
                      <span>秒</span>
                    </div>
                    <div className="scPresetChips" role="group" aria-label="快捷时长">
                      {IDLE_PRESETS.map((preset) => (
                        <button
                          key={preset.seconds}
                          type="button"
                          className={settingsDraft.indextts2_idle_timeout_seconds === preset.seconds ? "scChip active" : "scChip"}
                          onClick={() =>
                            setSettingsDraft((draft) => ({
                              ...draft,
                              indextts2_idle_timeout_seconds: preset.seconds,
                              local_api_idle_timeout_seconds: preset.seconds
                            }))
                          }
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <small>空闲超过该时长后自动卸载本地 TTS 引擎并释放显存。</small>
                </div>
              </section>

              <section id="settings-global-llm" className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Sparkles size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>AI 文本助手（全局 LLM）</strong>
                      <span>供提示词润色、文案改写与实时对话共用，兼容 Ollama 与 OpenAI 接口</span>
                    </div>
                  </div>
                  <span className={settingsLlmConfigured ? "scBadge ready" : "scBadge"}>
                    {settingsLlmConfigured ? "已配置" : "未配置"}
                  </span>
                </div>

                <div className="scRowGrid">
                  <label className="scField">
                    <span>接口地址（OpenAI 兼容）</span>
                    <input
                      value={globalLlmSettings.baseUrl}
                      onChange={(event) => setGlobalLlmSettings((current) => ({ ...current, baseUrl: event.target.value }))}
                      placeholder="例如 http://127.0.0.1:11434/v1"
                    />
                  </label>
                  <label className="scField">
                    <span>模型名称</span>
                    <input
                      value={globalLlmSettings.model}
                      onChange={(event) => setGlobalLlmSettings((current) => ({ ...current, model: event.target.value }))}
                      placeholder="例如 qwen3:4b 或 gpt-4o-mini"
                    />
                  </label>
                </div>

                <label className="scField">
                  <span>API Key（可选，仅加密保存在本机）</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={globalLlmSettings.apiKey}
                    onChange={(event) => setGlobalLlmSettings((current) => ({ ...current, apiKey: event.target.value }))}
                    placeholder="本地 Ollama 可留空"
                  />
                </label>

                <div className="scActionRow">
                  <button
                    type="button"
                    className="secondaryAction settingsAction"
                    onClick={() => void onTestGlobalLlm()}
                    disabled={globalLlmTesting || globalLlmLoading}
                  >
                    {globalLlmTesting ? <Loader2 className="spin" size={15} /> : <Wifi size={15} strokeWidth={1.9} />}
                    <span>{globalLlmTesting ? "测试中…" : "测试连接"}</span>
                  </button>
                </div>

                {(globalLlmError || globalLlmMessage) && (
                  <div
                    role={globalLlmError ? "alert" : "status"}
                    aria-live={globalLlmError ? "assertive" : "polite"}
                    className={globalLlmError ? "settingsFeedback error" : "settingsFeedback"}
                  >
                    {globalLlmError ? <AlertCircle size={15} /> : <CheckCircle2 size={15} />}
                    <span>{globalLlmError ?? globalLlmMessage}</span>
                  </div>
                )}
              </section>

              <section className="scCard">
                <PronunciationLexiconPanel />
              </section>
            </>
          )}

          {/* ==================== Tab 2: 语音引擎 ==================== */}
          {settingsSection === "engines" && (
            <>
              <ModelProvisionPanel categories={["tts"]} onProvisionCompleted={onProvisionCompleted} />

              <section className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Settings size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>已配置语音引擎</strong>
                      <span>托管于 models 目录自动探测</span>
                    </div>
                  </div>
                  <span className="scBadge ready">{readyEngineCount}/{modelInstances.length} 就绪</span>
                </div>

                <div className="scEngineGrid">
                  {modelInstances.map((instance) => {
                    const healthResult = modelHealthResults[instance.model_id];
                    const modelInfo = models.find((model) => model.id === instance.model_id);
                    const runtimeWorker = getWorkerStatusForModel(systemStatus, instance.model_id);
                    const runtimeControllable = isRuntimeControllable(instance.model_id);
                    const runtimeActionPending = runtimeActionModelId === instance.model_id;
                    const statusCls = instance.status === "ready" ? "ready" : "warn";

                    return (
                      <article key={instance.model_id} className="scEngineCard">
                        <div className="scEngineTop">
                          <div className="scEngineTitle">
                            <strong>{instance.display_name}</strong>
                            <span className={`scBadge ${statusCls}`}>{modelInstanceStatusLabel(instance.status)}</span>
                            {!instance.enabled && <span className="scBadge">已停用</span>}
                          </div>
                          <div className="scEngineSpecs">
                            {modelInfo && <span>推荐 {modelInfo.recommended_vram_gb} GB 显存</span>}
                            {modelInfo && <span>{(modelInfo.native_sample_rate / 1000).toFixed(1).replace(/\.0$/, "")} kHz</span>}
                            <span>{commercialUseLabel(modelInfo)}</span>
                          </div>
                        </div>

                        {runtimeControllable && (
                          <div className="scEngineRuntimeBar">
                            <span>
                              当前状态：
                              <strong className={runtimeWorker?.loaded ? "live" : ""}>
                                {workerBadgeText(runtimeWorker, instance.model_id)}
                              </strong>
                              {" · "}
                              {workerReleaseText(runtimeWorker, instance.model_id)}
                            </span>
                            {instance.last_success_at && (
                              <span>最近成功：{new Date(instance.last_success_at).toLocaleString()}</span>
                            )}
                          </div>
                        )}

                        {(healthResult?.repair_hint || instance.last_error) && (
                          <div className="modelRepairHint">{healthResult?.repair_hint ?? instance.last_error}</div>
                        )}

                        {healthResult && healthResult.checks.length > 0 && (
                          <div className="modelCheckList">
                            {healthResult.checks.map((check) => (
                              <span key={check.id} className={check.passed ? "checkItem passed" : "checkItem failed"}>
                                {check.label}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="scEngineActions">
                          <button
                            type="button"
                            className="pathPickButton"
                            onClick={() => void onCheckModelInstance(instance)}
                            disabled={checkingModelId === instance.model_id}
                          >
                            {checkingModelId === instance.model_id ? <Loader2 className="spin" size={14} /> : <CheckCircle2 size={14} strokeWidth={1.9} />}
                            <span>健康检查</span>
                          </button>

                          {runtimeControllable && (
                            <button
                              type="button"
                              className="pathPickButton"
                              title="提前加载该引擎到显存（会先释放其他托管引擎以避免显存叠加）"
                              onClick={() => void onStartModelRuntime(instance)}
                              disabled={!instance.enabled || runtimeActionPending || Boolean(runtimeWorker?.loaded) || runtimeWorker?.state === "starting"}
                            >
                              {runtimeActionPending ? <Loader2 className="spin" size={14} /> : <Play size={14} strokeWidth={1.9} />}
                              <span>{instance.model_id === "indextts2" ? "预热加载" : "启动服务"}</span>
                            </button>
                          )}

                          {runtimeControllable && (
                            <button
                              type="button"
                              className="pathPickButton runtimeStopButton"
                              title={runtimeWorker?.managed ? "停止该引擎并立即释放显存" : "外部独立启动的服务不会被本软件关闭"}
                              onClick={() => void onStopModelRuntime(instance)}
                              disabled={runtimeActionPending || !runtimeWorker?.can_stop}
                            >
                              {runtimeActionPending ? <Loader2 className="spin" size={14} /> : <Pause size={14} strokeWidth={1.9} />}
                              <span>释放显存</span>
                            </button>
                          )}

                          <button type="button" className="pathPickButton" onClick={() => void onToggleModelInstance(instance)}>
                            <ShieldCheck size={14} strokeWidth={1.9} />
                            <span>{instance.enabled ? "停用" : "启用"}</span>
                          </button>

                          <button
                            type="button"
                            className="pathPickButton"
                            disabled={!instance.root_path}
                            onClick={() =>
                              void openModelDirectory({
                                id: instance.model_id,
                                display_name: instance.display_name,
                                path: instance.root_path ?? "",
                                exists: Boolean(instance.root_path),
                                kind: "model_root"
                              })
                            }
                          >
                            <FolderOpen size={14} strokeWidth={1.9} />
                            <span>打开目录</span>
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            </>
          )}

          {/* ==================== Tab 3: 语音工具 ==================== */}
          {settingsSection === "tools" && (
            <>
              <ModelProvisionPanel
                categories={["asr", "enhancement", "separation"]}
                onProvisionCompleted={onProvisionCompleted}
              />

              <div className="scIntroBanner">
                <div className="scIntroBannerMain">
                  <Info size={15} />
                  <span>工具模型自动探测自 models 目录，按需占用显存。</span>
                </div>
                {currentModelStoreRoot && (
                  <button
                    type="button"
                    className="pathPickButton scIntroBannerBtn"
                    onClick={() =>
                      void openModelDirectory({
                        id: "model-store",
                        display_name: "模型与运行时目录",
                        path: currentModelStoreRoot,
                        exists: true,
                        kind: "model_store"
                      })
                    }
                  >
                    <FolderOpen size={13} />
                    <span>打开 models 目录</span>
                  </button>
                )}
              </div>

              {/* 1. 语音识别 ASR */}
              <section className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Mic2 size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>语音识别（ASR）</strong>
                      <span>用于参考音频台词识别与音视频转写</span>
                    </div>
                  </div>
                  <span className={`scBadge ${asrBadge.cls}`}>{asrBadge.text}</span>
                </div>

                <label className="scField">
                  <span>默认识别引擎</span>
                  <select
                    value={settingsDraft.asr_backend}
                    onChange={(event) =>
                      setSettingsDraft((draft) => ({
                        ...draft,
                        asr_backend: event.target.value as SettingsDraft["asr_backend"]
                      }))
                    }
                  >
                    <option value="sensevoice">SenseVoiceSmall（推荐 · 轻量快速）</option>
                    <option value="qwen3">Qwen3-ASR 1.7B（精度更高 · 显存占用更大）</option>
                  </select>
                  <small>
                    {settingsHydrating
                      ? "正在同步本地语音识别组件状态…"
                      : settingsDraft.asr_backend === "qwen3"
                        ? appSettings?.qwen_asr_model_installed
                          ? "Qwen3-ASR 1.7B 已就绪，将用于音视频转写与参考音频台词识别。"
                          : "未在统一存储目录中检测到 Qwen3-ASR 1.7B，建议先使用 SenseVoiceSmall。"
                        : appSettings?.sensevoice_ready
                          ? "SenseVoiceSmall 已就绪，体积小、识别快，适合日常自动识别参考文本。"
                          : "未在统一存储目录的 models 下检测到 SenseVoiceSmall 模型文件。"}
                  </small>
                </label>

                {appSettings && (
                  <div className="scStatusPills">
                    <span className={appSettings.sensevoice_ready ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />SenseVoiceSmall {appSettings.sensevoice_ready ? "已就绪" : "未安装"}
                    </span>
                    <span className={appSettings.qwen_asr_model_installed ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />Qwen3-ASR {appSettings.qwen_asr_model_installed ? "已就绪" : "未安装"}
                    </span>
                    {appSettings.qwen_runtime?.asr && (
                      <span className="scStatusPill">转写设备：{qwenRuntimeLabel(appSettings.qwen_runtime.asr)}</span>
                    )}
                    {appSettings.qwen_runtime?.alignment && (
                      <span className="scStatusPill">字幕对齐：{qwenRuntimeLabel(appSettings.qwen_runtime.alignment)}</span>
                    )}
                  </div>
                )}
              </section>

              {/* 2. 语音降噪与增强 */}
              <section className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Wand2 size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>语音降噪与增强</strong>
                      <span>用于语音增强与采样人声降噪</span>
                    </div>
                  </div>
                  <span className={`scBadge ${enhancementBadge.cls}`}>{enhancementBadge.text}</span>
                </div>

                {appSettings && (
                  <div className="scStatusPills">
                    <span className={dfReady ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />
                      DeepFilterNet3（{appSettings.deepfilternet3_bundled ? "随软件自带 · 开箱即用" : appSettings.deepfilternet3_native_ready ? "原生免 Python 就绪" : dfReady ? "已就绪" : "未安装"}）
                    </span>
                    <span className={mfReady ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />MossFormer2_SE_48K（{mfReady ? "已就绪" : "可选安装"}）
                    </span>
                    <span className={appSettings.audio_enhancement_runtime_installed ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />Python 运行时 {appSettings.audio_enhancement_runtime_installed ? "已就绪" : "仅 MossFormer2 需要"}
                    </span>
                  </div>
                )}

                <div className="scInlineControlRow">
                  <div className="scInlineControlCopy">
                    <strong>运行设备</strong>
                    <small>默认自动优先使用 NVIDIA 显卡加速</small>
                  </div>
                  <select
                    className="scInlineSelect"
                    aria-label="语音降噪运行设备"
                    value={settingsDraft.audio_enhancement_device}
                    onChange={(event) =>
                      setSettingsDraft((draft) => ({
                        ...draft,
                        audio_enhancement_device: event.target.value as SettingsDraft["audio_enhancement_device"]
                      }))
                    }
                  >
                    <option value="auto">自动选择（推荐）</option>
                    <option value="cuda">NVIDIA CUDA（显卡）</option>
                    <option value="cpu">CPU（兼容模式）</option>
                  </select>
                </div>
              </section>

              {/* 3. 人声与伴奏分离 */}
              <section className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Waves size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>人声与伴奏分离（去 BGM）</strong>
                      <span>用于人声伴奏分轨与采样去 BGM</span>
                    </div>
                  </div>
                  <span className={`scBadge ${separationBadge.cls}`}>{separationBadge.text}</span>
                </div>

                {appSettings && (
                  <div className="scStatusPills">
                    <span className={appSettings.audio_separation_mdx_vocals_installed ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />Vocals FT（快速提取干声）
                    </span>
                    <span className={appSettings.audio_separation_mdx23c_installed ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />MDX23C HQ（复杂混音高清）
                    </span>
                    <span className={appSettings.audio_separation_mdx_karaoke_installed ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />Karaoke 2（伴奏提取）
                    </span>
                    <span className={appSettings.audio_separation_runtime_installed ? "scStatusPill ready" : "scStatusPill"}>
                      <span className="scDot" />专用运行时 {appSettings.audio_separation_runtime_installed ? "已就绪" : "未安装"}
                    </span>
                  </div>
                )}

                <div className="scInlineControlRow">
                  <div className="scInlineControlCopy">
                    <strong>运行设备</strong>
                    <small>分轨时会自动独占推理资源，避免显存溢出</small>
                  </div>
                  <select
                    className="scInlineSelect"
                    aria-label="人声分离运行设备"
                    value={settingsDraft.audio_separation_device}
                    onChange={(event) =>
                      setSettingsDraft((draft) => ({
                        ...draft,
                        audio_separation_device: event.target.value as SettingsDraft["audio_separation_device"]
                      }))
                    }
                  >
                    <option value="auto">自动选择（推荐）</option>
                    <option value="cuda">NVIDIA CUDA（显卡）</option>
                    <option value="cpu">CPU（兼容模式）</option>
                  </select>
                </div>
              </section>
            </>
          )}

          {/* ==================== Tab 4: 外观与系统 ==================== */}
          {settingsSection === "system" && (
            <>
              <section className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Palette size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>界面外观</strong>
                    </div>
                  </div>
                </div>

                <div className="scThemeModes" role="group" aria-label="明暗主题">
                  <button
                    type="button"
                    className={theme === "light" ? "scThemeModeBtn active" : "scThemeModeBtn"}
                    aria-pressed={theme === "light"}
                    onClick={() => setTheme("light")}
                  >
                    <Sun size={16} />
                    <span>日光云瓷</span>
                  </button>
                  <button
                    type="button"
                    className={theme === "dark" ? "scThemeModeBtn active" : "scThemeModeBtn"}
                    aria-pressed={theme === "dark"}
                    onClick={() => setTheme("dark")}
                  >
                    <Moon size={16} />
                    <span>暗夜星云</span>
                  </button>
                </div>

                <div className="accentThemeOptions" role="radiogroup" aria-label="选择强调色">
                  {accentThemeOptions.map((option) => {
                    const selected = option.id === accentTheme;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        className={selected ? "accentThemeOption active" : "accentThemeOption"}
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setAccentTheme(option.id)}
                      >
                        <span className="accentThemeSwatch" style={{ "--accent-option": option.preview } as CSSProperties} aria-hidden="true" />
                        <span className="accentThemeOptionCopy">
                          <strong>{option.label}</strong>
                          <small>{option.description}</small>
                        </span>
                        <CheckCircle2 className="accentThemeCheck" size={16} strokeWidth={2} aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><RefreshCw size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>软件更新</strong>
                      <span>当前版本 {appUpdate?.currentVersion ?? "开发预览版"} · {appUpdate?.message ?? "正式版可从 GitHub Releases 在线检查更新"}</span>
                    </div>
                  </div>
                  {appUpdate?.availableVersion && <span className="scBadge ready">新版本 v{appUpdate.availableVersion}</span>}
                </div>

                {appUpdate?.status === "downloading" && (
                  <div className="appUpdateProgress" aria-label="更新下载进度">
                    <span style={{ width: `${appUpdate.progressPercent ?? 0}%` }} />
                  </div>
                )}
                {appUpdate?.releaseNotes && <p className="appUpdateNotes">{appUpdate.releaseNotes}</p>}

                <div className="scActionRow">
                  <button
                    className="secondaryAction settingsAction"
                    type="button"
                    disabled={!window.desktopUpdater || appUpdate?.status === "checking" || appUpdate?.status === "downloading" || appUpdate?.status === "installing"}
                    onClick={() => void onCheckAppUpdate()}
                  >
                    {appUpdate?.status === "checking" ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
                    <span>检查更新</span>
                  </button>
                  {appUpdate?.status === "available" && (
                    <button className="primaryAction settingsAction" type="button" onClick={() => void onDownloadAppUpdate()}>
                      <Download size={15} /><span>下载更新</span>
                    </button>
                  )}
                  {appUpdate?.status === "downloading" && (
                    <button className="primaryAction settingsAction" type="button" disabled>
                      <Loader2 className="spin" size={15} /><span>下载 {appUpdate.progressPercent ?? 0}%</span>
                    </button>
                  )}
                  {appUpdate?.status === "downloaded" && (
                    <button className="primaryAction settingsAction" type="button" onClick={() => void onInstallAppUpdate()}>
                      <RefreshCw size={15} /><span>重启并安装</span>
                    </button>
                  )}
                </div>
              </section>

              <section className="scCard">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Save size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>配置备份与换机迁移</strong>
                      <span>仅导出常规偏好，不含 API Key、音色与音频文件</span>
                    </div>
                  </div>
                </div>
                <div className="scActionRow">
                  <button
                    type="button"
                    className="secondaryAction settingsAction"
                    disabled={settingsMigrationAction !== null}
                    onClick={() => void onExportSettingsBackup()}
                  >
                    {settingsMigrationAction === "export" ? <Loader2 className="spin" size={15} /> : <Download size={15} />}
                    <span>{settingsMigrationAction === "export" ? "导出中…" : "导出配置备份"}</span>
                  </button>
                  <button
                    type="button"
                    className="secondaryAction settingsAction"
                    disabled={settingsMigrationAction !== null}
                    onClick={() => void onImportSettingsBackup()}
                  >
                    {settingsMigrationAction === "import" ? <Loader2 className="spin" size={15} /> : <Upload size={15} />}
                    <span>{settingsMigrationAction === "import" ? "导入中…" : "导入配置备份"}</span>
                  </button>
                </div>
              </section>

              <section className="scCard" id="settings-ops-diagnostics">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Wrench size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>运维诊断与临时缓存清理</strong>
                      <span>快速定位日志、重启本地服务与清理转写/分轨/听书临时媒体缓存（不删除成果中心成品）</span>
                    </div>
                  </div>
                  <span className={online ? "scBadge ready" : "scBadge warn"}>
                    {online ? "后端在线" : "后端离线"}
                  </span>
                </div>

                <div className="scActionRow" style={{ flexWrap: "wrap", gap: "8px" }}>
                  <button
                    type="button"
                    className="secondaryAction settingsAction"
                    disabled={!window.desktopSystem?.openLogsDir}
                    title={window.desktopSystem?.openLogsDir ? "在资源管理器打开桌面端与 API 日志目录" : "仅桌面客户端支持"}
                    onClick={() => void handleOpenLogsDir()}
                  >
                    <FolderOpen size={15} />
                    <span>打开日志目录</span>
                  </button>
                  <button
                    type="button"
                    className="secondaryAction settingsAction"
                    onClick={() => void handleCopyDiagnosticSummary()}
                  >
                    <Copy size={15} />
                    <span>复制诊断摘要</span>
                  </button>
                  <button
                    type="button"
                    className="secondaryAction settingsAction"
                    disabled={!window.desktopBackend?.restart || backendRestarting}
                    title={window.desktopBackend?.restart ? "安全重启本地托管 Python API 后端" : "仅 Electron 托管模式支持"}
                    onClick={() => void handleRestartBackend()}
                  >
                    {backendRestarting ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
                    <span>{backendRestarting ? "重启中…" : "重启本地后端"}</span>
                  </button>
                </div>

                <div
                  style={{
                    marginTop: "10px",
                    padding: "10px 12px",
                    borderRadius: "10px",
                    border: "1px solid var(--line)",
                    background: "var(--surface-well)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    flexWrap: "wrap"
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                    <strong style={{ fontSize: "13px" }}>
                      临时媒体缓存：{tempCacheLoading ? "扫描中…" : tempCache ? `${formatCacheBytes(tempCache.total_bytes)}（${tempCache.file_count} 个文件）` : "—"}
                    </strong>
                    <small style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      包含旧任务上传的临时音视频副本与听书切片；清理不影响音色库与成果中心。
                    </small>
                  </div>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="pathPickButton"
                      disabled={tempCacheLoading || tempCacheCleaning || !online}
                      onClick={() => void refreshTempCache()}
                    >
                      <RefreshCw className={tempCacheLoading ? "spin" : undefined} size={13} />
                      <span>刷新统计</span>
                    </button>
                    <button
                      type="button"
                      className="pathPickButton"
                      disabled={tempCacheCleaning || !online || !tempCache || tempCache.file_count === 0}
                      onClick={() => void handleCleanupTempCache(true)}
                    >
                      <Trash2 size={13} />
                      <span>仅清孤立缓存</span>
                    </button>
                    <button
                      type="button"
                      className="secondaryAction settingsAction"
                      disabled={tempCacheCleaning || !online || !tempCache || tempCache.file_count === 0}
                      onClick={() => void handleCleanupTempCache(false)}
                    >
                      {tempCacheCleaning ? <Loader2 className="spin" size={14} /> : <Trash2 size={14} />}
                      <span>一键清理缓存</span>
                    </button>
                  </div>
                </div>

                {opsFeedback && (
                  <div
                    role={opsFeedback.tone === "error" ? "alert" : "status"}
                    className={opsFeedback.tone === "error" ? "settingsFeedback error" : "settingsFeedback"}
                    style={{ marginTop: "8px" }}
                  >
                    {opsFeedback.tone === "error" ? <AlertCircle size={15} /> : <CheckCircle2 size={15} />}
                    <span>{opsFeedback.text}</span>
                  </div>
                )}
              </section>

              <section className="scCard" id="settings-shortcuts-cheatsheet">
                <div className="scCardHeader">
                  <div className="scCardTitleWrap">
                    <span className="scCardIcon"><Keyboard size={16} strokeWidth={2} /></span>
                    <div>
                      <strong>快捷键速查表</strong>
                      <span>输入框聚焦时自动避让字母键与空格，不会误触</span>
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                    gap: "8px",
                    fontSize: "12.5px"
                  }}
                >
                  {[
                    ["Ctrl + 1 ~ 9", "快速切换 9 大工作台"],
                    ["Ctrl + ,", "打开 / 关闭设置中心"],
                    ["Ctrl + Enter", "创作台立即开始生成语音"],
                    ["Space", "播放 / 暂停当前试听（非输入态）"],
                    ["I / O / L", "媒体采样：设起点 / 设终点 / 循环选区"],
                    ["Esc", "仅关闭当前弹窗或抽屉（不误退工作台）"]
                  ].map(([keys, desc]) => (
                    <div
                      key={keys}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                        padding: "7px 10px",
                        borderRadius: "8px",
                        border: "1px solid var(--line)",
                        background: "var(--surface-well)"
                      }}
                    >
                      <kbd
                        style={{
                          fontFamily: "JetBrains Mono, Consolas, monospace",
                          fontSize: "11.5px",
                          padding: "2px 6px",
                          borderRadius: "5px",
                          border: "1px solid var(--line)",
                          background: "var(--surface-card)",
                          whiteSpace: "nowrap"
                        }}
                      >
                        {keys}
                      </kbd>
                      <span style={{ color: "var(--muted)", textAlign: "right" }}>{desc}</span>
                    </div>
                  ))}
                </div>
              </section>

              <details id="settings-api-service" className="scFold">
                <summary>
                  <span className="scFoldSummaryLeft">
                    <Server size={15} />
                    <div>
                      <strong>高级：本地 API 服务地址与端口</strong>
                      <small>当前 {settingsDraft.api_host}:{settingsDraft.api_port} · 仅在端口冲突时修改（重启后生效）</small>
                    </div>
                  </span>
                  <ChevronDown className="scFoldChevron" size={16} />
                </summary>
                <div className="scFoldBody">
                  <div className="scRowGrid">
                    <label className="scField">
                      <span>监听地址</span>
                      <input
                        value={settingsDraft.api_host}
                        onChange={(event) => setSettingsDraft((draft) => ({ ...draft, api_host: event.target.value }))}
                      />
                    </label>
                    <label className="scField">
                      <span>端口号（1024–65535）</span>
                      <input
                        type="number"
                        min={1024}
                        max={65535}
                        value={settingsDraft.api_port}
                        onChange={(event) => setSettingsDraft((draft) => ({ ...draft, api_port: Number(event.target.value) }))}
                      />
                    </label>
                  </div>
                  <div className="scHintNote">
                    <RefreshCw size={14} />
                    <span>修改监听地址或端口后，需要重启桌面软件才会生效。</span>
                  </div>
                </div>
              </details>
            </>
          )}
        </div>

        {(settingsError || settingsMessage) && (
          <div
            role={settingsError ? "alert" : "status"}
            aria-live={settingsError ? "assertive" : "polite"}
            className={settingsError ? "settingsFeedback error" : "settingsFeedback"}
          >
            {settingsError ? <AlertCircle size={16} strokeWidth={1.9} /> : <CheckCircle2 size={16} strokeWidth={1.9} />}
            <span>{settingsError ?? settingsMessage}</span>
          </div>
        )}

        <footer className="scFooter">
          <div className={anyDirty ? "scFooterState dirty" : "scFooterState"}>
            <span className="scFooterDot" />
            <span>{anyDirty ? "有未保存修改" : "所有设置已保存"}</span>
          </div>
          <div className="scFooterButtons">
            <button
              type="button"
              className="secondaryAction settingsAction"
              disabled={!anyDirty || settingsSaving || globalLlmSaving}
              onClick={restoreSettingsDraft}
            >
              <RefreshCw size={15} />
              <span>还原</span>
            </button>
            <button
              type="button"
              className="primaryAction settingsAction"
              onClick={() => void onSaveSettings()}
              disabled={settingsSaving || globalLlmSaving || !anyDirty}
            >
              {settingsSaving || globalLlmSaving ? <Loader2 className="spin" size={15} /> : <Save size={15} />}
              <span>{settingsSaving || globalLlmSaving ? "保存中…" : "保存设置"}</span>
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
