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
  Square
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  cancelModelProvision,
  fetchProvisionCatalog,
  fetchProvisionEnvironment,
  fetchProvisionJobs,
  retryModelProvision,
  startModelProvision,
  toAudioUrl
} from "../api";
import type {
  ProvisionCatalogItem,
  ProvisionDevice,
  ProvisionEnvironment,
  ProvisionJob,
  ProvisionMirror
} from "../types";
import "./model-provision-panel.css";

type ModelProvisionPanelProps = {
  onProvisionCompleted?: () => void;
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
  if (item.current_layout_mode === "managed" && item.instance_status === "ready") {
    return { label: "已就绪（自管）", tone: "ready" };
  }
  if (item.current_layout_mode === "legacy_lazy_pack" && item.instance_status === "ready") {
    return { label: "已就绪（旧懒人包）", tone: "legacy" };
  }
  if (item.instance_status === "ready") {
    return { label: "已就绪", tone: "ready" };
  }
  if (!item.installable) {
    return { label: "暂需手动登记", tone: "planned" };
  }
  return { label: "未安装", tone: "missing" };
}

export function ModelProvisionPanel({ onProvisionCompleted }: ModelProvisionPanelProps) {
  const [env, setEnv] = useState<ProvisionEnvironment | null>(null);
  const [catalog, setCatalog] = useState<ProvisionCatalogItem[]>([]);
  const [jobs, setJobs] = useState<ProvisionJob[]>([]);
  const [mirror, setMirror] = useState<ProvisionMirror>("auto");
  const [device, setDevice] = useState<ProvisionDevice>("auto");
  const [runSmokeTest, setRunSmokeTest] = useState(true);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const notifiedCompletedRef = useRef<Set<string>>(new Set());

  const loadAll = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [nextEnv, nextCatalog, nextJobs] = await Promise.all([
        fetchProvisionEnvironment(),
        fetchProvisionCatalog(),
        fetchProvisionJobs()
      ]);
      setEnv(nextEnv);
      setCatalog(nextCatalog);
      setJobs(nextJobs);
      if (!quiet) setError(null);

      let newlyCompleted = false;
      for (const job of nextJobs) {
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
        setError(reason instanceof Error ? reason.message : "读取一键安装环境失败。");
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [onProvisionCompleted]);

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

  return (
    <div className="provisionPanel" data-settings-section="assets">
      <div className="provisionPanelHeader">
        <div>
          <strong className="provisionPanelTitle">
            <Sparkles size={16} strokeWidth={1.9} />
            <span>一键下载与环境适配</span>
          </strong>
          <p className="provisionPanelSubtitle">
            在新工作环境无需手工找懒人包：自动建隔离 .venv、匹配 CUDA PyTorch、从国内镜像下载权重并做合成验证。旧版懒人包会自动避让不覆盖。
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
              加速档位：{env.recommended_torch_index.toUpperCase()} · {env.uv_available ? "uv 就绪（高速）" : "Python venv 回退"}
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
            <option value="auto">自动（ModelScope 优先，自动回退 HF-Mirror）</option>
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
          <span>安装后自动执行首次合成冒烟验证</span>
        </label>
      </div>

      {error && (
        <div className="provisionErrorBanner">
          <AlertCircle size={15} strokeWidth={1.9} />
          <span>{error}</span>
        </div>
      )}

      <div className="provisionCatalogList">
        {catalog.map((item) => {
          const badge = layoutBadge(item);
          const job = latestJobByModel.get(item.model_id) ?? null;
          const jobRunning = job?.status === "queued" || job?.status === "running";
          const actionBusy = busyAction !== null;
          return (
            <div key={item.model_id} className={`provisionCard ${item.installable ? "installable" : "planned"}`}>
              <div className="provisionCardHeader">
                <div>
                  <strong>{item.display_name}</strong>
                  <span className="provisionCardMeta">
                    预计磁盘 {item.estimated_disk_gb} GB · 建议显存 {item.recommended_vram_gb} GB
                    {item.python_version ? ` · Python ${item.python_version}` : ""}
                    {item.requires_cuda ? " · 仅 NVIDIA CUDA" : ""}
                  </span>
                </div>
                <span className={`provisionBadge ${badge.tone}`}>{badge.label}</span>
              </div>
              <p className="provisionCardDesc">{item.description}</p>
              {item.default_target_dir && item.installable && (
                <div className="provisionTargetPath">
                  <span>目标目录：{item.default_target_dir}</span>
                  {item.legacy_pack_protected && <em>已自动避让旧版懒人包</em>}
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
                    className="primaryAction settingsAction"
                    disabled={actionBusy}
                    onClick={() => void handleInstall(item)}
                  >
                    {busyAction === `install-${item.model_id}` ? <Loader2 className="spin" size={15} /> : <Download size={15} strokeWidth={1.9} />}
                    <span>{item.current_layout_mode === "managed" ? "重新校验 / 补全安装" : "一键下载并适配"}</span>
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
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
