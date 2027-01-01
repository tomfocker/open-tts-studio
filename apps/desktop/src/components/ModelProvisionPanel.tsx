import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  cancelModelProvision,
  cleanProvisionModelCache,
  fetchProvisionCatalog,
  fetchProvisionEnvironment,
  fetchProvisionJobs,
  retryModelProvision,
  startModelProvision,
  toAudioUrl
} from "../api";
import type {
  ProvisionCatalogItem,
  ProvisionCategory,
  ProvisionDevice,
  ProvisionEnvironment,
  ProvisionJob,
  ProvisionMirror
} from "../types";
import "./model-provision-panel.css";

type ModelProvisionPanelProps = {
  categories?: ProvisionCategory[];
  title?: string;
  subtitle?: string;
  onProvisionCompleted?: () => void;
};

const CATEGORY_LABELS: Record<ProvisionCategory, string> = {
  tts: "本地 TTS",
  asr: "语音转写",
  enhancement: "语音降噪",
  separation: "人声分轨"
};

const STAGE_LABELS: Record<string, string> = {
  queued: "等待执行",
  probing_environment: "探测显卡与环境",
  creating_venv: "创建隔离 Python 环境",
  downloading_source: "拉取官方模型源码",
  installing_pytorch: "安装 PyTorch 加速运行时",
  installing_dependencies: "安装模型与本地服务依赖",
  downloading_weights: "下载模型权重（断点续传）",
  writing_manifest: "写入自管清单",
  activating_model: "校验并激活模型",
  smoke_testing: "首次合成冒烟验证",
  completed: "已完成",
  failed: "安装失败",
  cancelled: "已取消",
  interrupted: "服务重启中断"
};

function layoutBadge(item: ProvisionCatalogItem): { label: string; tone: string } {
  if (item.bundled && (item.ready || item.instance_status === "ready")) {
    return { label: "随软件自带 · 开箱即用", tone: "bundled" };
  }
  if (item.current_layout_mode === "managed" && (item.ready || item.instance_status === "ready")) {
    return { label: "已就绪（自管）", tone: "ready" };
  }
  if (item.current_layout_mode === "legacy_lazy_pack" && (item.ready || item.instance_status === "ready")) {
    return { label: "已就绪（旧懒人包）", tone: "legacy" };
  }
  if (item.ready || item.instance_status === "ready") {
    return { label: "已就绪", tone: "ready" };
  }
  if (!item.installable) {
    return { label: "暂需手动登记", tone: "planned" };
  }
  return { label: "未安装", tone: "missing" };
}

function formatEstimatedDisk(gb: number): string {
  if (gb < 0.1) {
    return `${Math.max(1, Math.round(gb * 1024))} MB`;
  }
  return `${gb} GB`;
}

function formatBytesSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function ModelProvisionPanel({
  categories,
  title,
  subtitle,
  onProvisionCompleted
}: ModelProvisionPanelProps) {
  const isToolsMode = Boolean(categories && categories.length > 0 && !categories.includes("tts"));
  const [env, setEnv] = useState<ProvisionEnvironment | null>(null);
  const [catalog, setCatalog] = useState<ProvisionCatalogItem[]>([]);
  const [jobs, setJobs] = useState<ProvisionJob[]>([]);
  const [activeCategoryFilter, setActiveCategoryFilter] = useState<"all" | ProvisionCategory>("all");
  const [mirror, setMirror] = useState<ProvisionMirror>("auto");
  const [device, setDevice] = useState<ProvisionDevice>("auto");
  const [runSmokeTest, setRunSmokeTest] = useState(true);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const notifiedCompletedRef = useRef<Set<string>>(new Set());

  const categoriesKey = categories?.join(",") ?? "";

  const loadAll = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const allowedSet = categoriesKey ? new Set(categoriesKey.split(",")) : null;
      const singleCategory = allowedSet && allowedSet.size === 1
        ? (Array.from(allowedSet)[0] as ProvisionCategory)
        : undefined;
      const [nextEnv, nextCatalog, nextJobs] = await Promise.all([
        fetchProvisionEnvironment(),
        fetchProvisionCatalog(singleCategory),
        fetchProvisionJobs()
      ]);
      const filteredCatalog = allowedSet
        ? nextCatalog.filter((item) => allowedSet.has(item.category ?? "tts"))
        : nextCatalog;
      const catalogIds = new Set(filteredCatalog.map((item) => item.model_id));
      const filteredJobs = allowedSet
        ? nextJobs.filter((job) => catalogIds.has(job.model_id))
        : nextJobs;

      setEnv(nextEnv);
      setCatalog(filteredCatalog);
      setJobs(filteredJobs);
      if (!quiet) setError(null);

      let newlyCompleted = false;
      for (const job of filteredJobs) {
        if (job.status === "completed" && !notifiedCompletedRef.current.has(job.id)) {
          notifiedCompletedRef.current.add(job.id);
          if (quiet) newlyCompleted = true;
        }
      }
      if (newlyCompleted) {
        onProvisionCompleted?.();
      }
    } catch (reason) {
      if (!quiet) {
        setError(reason instanceof Error ? reason.message : "读取模型安装环境失败。");
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [categoriesKey, onProvisionCompleted]);

  const visibleCatalog = useMemo(() => {
    if (activeCategoryFilter === "all") return catalog;
    return catalog.filter((item) => (item.category ?? "tts") === activeCategoryFilter);
  }, [activeCategoryFilter, catalog]);

  const availableCategories = useMemo(() => {
    const found: ProvisionCategory[] = [];
    for (const item of catalog) {
      const cat = item.category ?? "tts";
      if (!found.includes(cat)) found.push(cat);
    }
    return found;
  }, [catalog]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const hasActiveJob = useMemo(
    () => jobs.some((job) => job.status === "queued" || job.status === "running"),
    [jobs]
  );

  useEffect(() => {
    if (!hasActiveJob) return;
    const timer = window.setInterval(() => {
      void loadAll(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasActiveJob, loadAll]);

  const latestJobByModel = useMemo(() => {
    const map = new Map<string, ProvisionJob>();
    for (const job of jobs) {
      if (!map.has(job.model_id)) {
        map.set(job.model_id, job);
      }
    }
    return map;
  }, [jobs]);

  const handleInstall = async (item: ProvisionCatalogItem) => {
    setBusyAction(`install-${item.model_id}`);
    setError(null);
    try {
      await startModelProvision({
        model_id: item.model_id,
        mirror,
        device: item.requires_cuda && device === "cpu" ? "cuda" : device,
        activate: true,
        run_smoke_test: runSmokeTest
      });
      await loadAll(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "启动自动安装失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async (job: ProvisionJob) => {
    setBusyAction(`cancel-${job.id}`);
    setError(null);
    try {
      await cancelModelProvision(job.id);
      await loadAll(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "取消安装失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetry = async (job: ProvisionJob) => {
    setBusyAction(`retry-${job.id}`);
    setError(null);
    try {
      await retryModelProvision(job.id);
      await loadAll(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "重试安装失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCleanModelCache = async (item: ProvisionCatalogItem) => {
    setBusyAction(`clean-${item.model_id}`);
    setError(null);
    setNotice(null);
    try {
      const result = await cleanProvisionModelCache(item.model_id);
      setNotice(
        result.removed_count > 0
          ? `已清理 ${item.display_name} 的 ${result.removed_count} 项下载缓存，释放 ${formatBytesSize(result.freed_bytes)}。`
          : `${item.display_name} 当前没有可清理的临时缓存。`
      );
      await loadAll(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "清理模型缓存失败。");
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="provisionPanel" data-settings-section="assets">
      <div className="provisionPanelHeader">
        <div>
          <strong className="provisionPanelTitle">
            <Sparkles size={16} strokeWidth={1.9} />
            <span>{title ?? (isToolsMode ? "语音工具一键安装" : "模型下载与环境配置")}</span>
          </strong>
          <p className="provisionPanelSubtitle">
            {subtitle ?? (
              isToolsMode
                ? "DeepFilterNet3 随软件自带开箱即用；其余转写、降噪与分轨工具可按需一键下载安装。"
                : "自动创建隔离 .venv、匹配 CUDA 与下载权重；已有旧版懒人包会自动避让不覆盖。"
            )}
          </p>
        </div>
        <button type="button" className="pathPickButton" onClick={() => void loadAll(false)} disabled={loading}>
          {loading ? <Loader2 className="spin" size={14} /> : <RefreshCw size={14} strokeWidth={1.9} />}
          <span>刷新探测</span>
        </button>
      </div>

      {env && (
        <div className="provisionEnvGrid">
          <div className="provisionEnvPill">
            <Cpu size={14} strokeWidth={1.9} />
            <span>
              {env.nvidia_gpu_detected
                ? `${env.gpu_name} · ${env.gpu_vram_mb ? `${(env.gpu_vram_mb / 1024).toFixed(1)} GB` : "VRAM 未知"} · CUDA ${env.cuda_version ?? "?"}`
                : "未检测到 NVIDIA GPU（仅 CPU 模式）"}
            </span>
          </div>
          <div className="provisionEnvPill">
            <ShieldCheck size={14} strokeWidth={1.9} />
            <span>
              加速档位：{env.recommended_torch_index.toUpperCase()} · {env.uv_available ? "uv 就绪" : "Python venv 回退"}
            </span>
          </div>
          <div className="provisionEnvPill">
            <HardDrive size={14} strokeWidth={1.9} />
            <span>
              模型库剩余空间：{env.free_disk_gb != null ? `${env.free_disk_gb.toFixed(1)} GB` : "未知"}
            </span>
          </div>
        </div>
      )}

      {env && env.warnings.length > 0 && (
        <div className="provisionWarnings">
          {env.warnings.map((warning) => (
            <div key={warning} className="provisionWarningRow">
              <AlertCircle size={14} strokeWidth={1.9} />
              <span>{warning}</span>
            </div>
          ))}
        </div>
      )}

      <div className="provisionOptionsRow">
        <label className="settingsField">
          <span>下载镜像源</span>
          <select value={mirror} onChange={(event) => setMirror(event.target.value as ProvisionMirror)} disabled={hasActiveJob}>
            <option value="auto">自动（ModelScope 优先）</option>
            <option value="modelscope">ModelScope（国内直连）</option>
            <option value="hf_mirror">HF-Mirror（hf-mirror.com）</option>
            <option value="huggingface">HuggingFace 官方</option>
          </select>
        </label>
        <label className="settingsField">
          <span>计算设备</span>
          <select value={device} onChange={(event) => setDevice(event.target.value as ProvisionDevice)} disabled={hasActiveJob}>
            <option value="auto">自动匹配（推荐）</option>
            <option value="cuda">强制 NVIDIA CUDA</option>
            <option value="cpu">仅 CPU（低速兼容）</option>
          </select>
        </label>
        <label className="provisionCheckbox">
          <input
            type="checkbox"
            checked={runSmokeTest}
            onChange={(event) => setRunSmokeTest(event.target.checked)}
            disabled={hasActiveJob}
          />
          <span>{isToolsMode ? "安装后自动执行可用性自检" : "安装后自动运行首次合成验证"}</span>
        </label>
      </div>

      {availableCategories.length > 1 && (
        <div className="provisionCategoryTabs" role="tablist" aria-label="工具分类筛选">
          <button
            type="button"
            role="tab"
            aria-selected={activeCategoryFilter === "all"}
            className={activeCategoryFilter === "all" ? "provisionCategoryTab active" : "provisionCategoryTab"}
            onClick={() => setActiveCategoryFilter("all")}
          >
            全部 ({catalog.length})
          </button>
          {availableCategories.map((cat) => {
            const count = catalog.filter((item) => (item.category ?? "tts") === cat).length;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={activeCategoryFilter === cat}
                className={activeCategoryFilter === cat ? "provisionCategoryTab active" : "provisionCategoryTab"}
                onClick={() => setActiveCategoryFilter(cat)}
              >
                {CATEGORY_LABELS[cat]} ({count})
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <div className="provisionErrorBanner">
          <AlertCircle size={15} strokeWidth={1.9} />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="settingsFeedback" role="status" style={{ marginBottom: "8px" }}>
          <CheckCircle2 size={15} strokeWidth={1.9} />
          <span>{notice}</span>
        </div>
      )}

      <div className="provisionCatalogList">
        {visibleCatalog.map((item) => {
          const badge = layoutBadge(item);
          const job = latestJobByModel.get(item.model_id) ?? null;
          const jobRunning = job?.status === "queued" || job?.status === "running";
          const actionBusy = busyAction !== null;
          const isReady = Boolean(item.ready || item.instance_status === "ready");
          const targetDirDisplay = item.target_dir || item.default_target_dir;
          return (
            <div key={item.model_id} className={`provisionCard ${item.installable ? "installable" : "planned"}${item.bundled ? " bundled" : ""}`}>
              <div className="provisionCardHeader">
                <div>
                  <div className="provisionCardTitleRow">
                    <strong>{item.display_name}</strong>
                    {availableCategories.length > 1 && item.category && (
                      <span className="provisionCategoryChip">{CATEGORY_LABELS[item.category]}</span>
                    )}
                  </div>
                  <span className="provisionCardMeta">
                    预计体积 {formatEstimatedDisk(item.estimated_disk_gb)}
                    {item.installed_size_bytes != null && item.installed_size_bytes > 0
                      ? ` · 实占 ${formatBytesSize(item.installed_size_bytes)}`
                      : ""}
                    {item.recommended_vram_gb > 0 ? ` · 建议显存 ${item.recommended_vram_gb} GB` : " · 零显存 / CPU 直跑"}
                    {item.python_version ? ` · Python ${item.python_version}` : " · 免 Python 运行时"}
                    {item.requires_cuda ? " · 仅 NVIDIA CUDA" : ""}
                  </span>
                </div>
                <span className={`provisionBadge ${badge.tone}`}>{badge.label}</span>
              </div>
              <p className="provisionCardDesc">{item.description}</p>
              {targetDirDisplay && item.installable && (
                <div className="provisionTargetPath">
                  <span>{item.bundled ? "内置目录：" : "目标目录："}{targetDirDisplay}</span>
                  {item.legacy_pack_protected && <em>已自动避让旧版懒人包</em>}
                </div>
              )}
              {!isReady && item.missing_items && item.missing_items.length > 0 && (
                <div className="provisionMissingList">
                  缺少：{item.missing_items.join("、")}
                </div>
              )}
              {item.note && <small className="provisionCardNote">{item.note}</small>}

              {job && (
                <div className={`provisionJobBox ${job.status}`}>
                  <div className="provisionJobTop">
                    <strong>
                      {jobRunning && <Loader2 className="spin" size={14} />}
                      {job.status === "completed" && <CheckCircle2 size={14} />}
                      {(job.status === "failed" || job.status === "cancelled") && <AlertCircle size={14} />}
                      <span>{STAGE_LABELS[job.stage] ?? job.stage}</span>
                    </strong>
                    <span>{job.progress_percent}%</span>
                  </div>
                  <div className="provisionProgressTrack">
                    <span style={{ width: `${job.progress_percent}%` }} />
                  </div>
                  {job.events.length > 0 && (
                    <p className="provisionJobMessage">{job.events[job.events.length - 1]?.message}</p>
                  )}
                  {job.error && <p className="provisionJobError">{job.error}</p>}
                  {job.smoke_test_audio_url && (
                    <div className="provisionSmokeAudio">
                      <span>冒烟验证试听（{job.smoke_test_duration_seconds?.toFixed(2) ?? "?"}s）：</span>
                      <audio controls preload="metadata" src={toAudioUrl(job.smoke_test_audio_url)} />
                    </div>
                  )}
                  {job.recent_logs.length > 0 && (
                    <details className="provisionLogDetails">
                      <summary>查看最近安装日志（{job.recent_logs.length} 行）</summary>
                      <pre>{job.recent_logs.slice(-18).join("\n")}</pre>
                    </details>
                  )}
                </div>
              )}

              <div className="provisionCardActions">
                {item.installable && !jobRunning && (
                  <button
                    type="button"
                    className={item.bundled || isReady ? "pathPickButton settingsAction" : "primaryAction settingsAction"}
                    disabled={actionBusy}
                    onClick={() => void handleInstall(item)}
                  >
                    {busyAction === `install-${item.model_id}` ? <Loader2 className="spin" size={15} /> : <Download size={15} strokeWidth={1.9} />}
                    <span>
                      {item.bundled
                        ? "独立安装到 models"
                        : isReady || item.current_layout_mode === "managed"
                          ? "校验 / 补全"
                          : "下载并安装"}
                    </span>
                  </button>
                )}
                {jobRunning && job && (
                  <button
                    type="button"
                    className="pathPickButton runtimeStopButton"
                    disabled={actionBusy}
                    onClick={() => void handleCancel(job)}
                  >
                    <Square size={14} strokeWidth={1.9} />
                    <span>取消安装</span>
                  </button>
                )}
                {job && (job.status === "failed" || job.status === "cancelled") && (
                  <button
                    type="button"
                    className="pathPickButton"
                    disabled={actionBusy}
                    onClick={() => void handleRetry(job)}
                  >
                    <RotateCw size={14} strokeWidth={1.9} />
                    <span>断点重试</span>
                  </button>
                )}
                {item.installed && !item.legacy_pack_protected && !item.bundled && (item.cache_size_bytes ?? 0) > 0 && !jobRunning && (
                  <button
                    type="button"
                    className="pathPickButton"
                    disabled={actionBusy}
                    title="安全清理下载临时文件与 .cache 缓存，不会删除模型权重"
                    onClick={() => void handleCleanModelCache(item)}
                  >
                    {busyAction === `clean-${item.model_id}` ? <Loader2 className="spin" size={14} /> : <Trash2 size={14} strokeWidth={1.9} />}
                    <span>清理缓存（{formatBytesSize(item.cache_size_bytes ?? 0)}）</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
