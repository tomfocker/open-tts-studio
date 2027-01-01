import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Download,
  FileAudio,
  FileText,
  FolderOpen,
  Library,
  Loader2,
  Pause,
  Play,
  RotateCw,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Waves
} from "lucide-react";
import { type ChangeEvent, type DragEvent, useEffect, useMemo, useRef, useState } from "react";

import {
  cancelAudioEnhancementJob,
  createAudioEnhancementJob,
  deleteAudioEnhancementJob,
  fetchAppSettings,
  fetchAudioEnhancementJobs,
  retryAudioEnhancementJob,
  toAudioEnhancementSourceUrl,
  toAudioUrl,
  uploadAudioEnhancementInput
} from "./api";
import { AudioWaveform, decodeWaveformPeaks } from "./components/AudioWaveform";
import type {
  AudioEnhancementBackend,
  AudioEnhancementInputInfo,
  AudioEnhancementJob,
  AudioEnhancementPreset,
  AppSettings
} from "./types";
import type { AppTheme, WorkspaceAudioHandoff } from "./app-types";

import "./enhancement-workspace.css";

type EnhancementWorkspaceProps = {
  onClose: () => void;
  onOpenToolSettings?: () => void;
  initialHandoff?: WorkspaceAudioHandoff | null;
  onSaveToVoiceLibrary?: (filePath: string, suggestedName: string) => void;
  onSendToTranscription?: (payload: Omit<WorkspaceAudioHandoff, "nonce">) => void;
  onSendToSeparation?: (payload: Omit<WorkspaceAudioHandoff, "nonce">) => void;
};

type ManagedDesktopInput = {
  id: string;
  fileName: string;
  fileSizeBytes: number;
};

const MODEL_OPTIONS: Array<{ id: AudioEnhancementBackend; name: string; detail: string }> = [
  { id: "deepfilternet3", name: "DeepFilterNet3", detail: "快速、保守，适合轻度降噪与试听。" },
  { id: "mossformer2-se-48k", name: "MossFormer2_SE_48K", detail: "48 kHz 高质量增强，适合离线对比。" }
];

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** exponent).toFixed(exponent ? 1 : 0)} ${units[exponent]}`;
}

function formatTime(value?: number | null): string {
  const total = Math.max(0, Number(value || 0));
  const minutes = Math.floor(total / 60);
  const seconds = (total % 60).toFixed(2).padStart(5, "0");
  return `${minutes}:${seconds}`;
}

function statusLabel(status: AudioEnhancementJob["status"]): string {
  return { queued: "排队中", running: "处理中", completed: "已完成", failed: "失败", cancelled: "已取消" }[status];
}

function stageLabel(stage: string): string {
  return {
    preparing_audio: "准备音频",
    waiting_for_gpu: "等待 GPU",
    running_deepfilternet3: "运行 DeepFilterNet3",
    running_mossformer2_se_48k: "运行 MossFormer2_SE_48K",
    publishing_outputs: "写入结果",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消",
    interrupted: "服务重启中断"
  }[stage] ?? "处理中";
}

function backendLabel(backend: AudioEnhancementBackend): string {
  return MODEL_OPTIONS.find((option) => option.id === backend)?.name ?? "增强模型";
}

function isActive(job: AudioEnhancementJob | null): boolean {
  return Boolean(job && (job.status === "queued" || job.status === "running"));
}

function outputFileName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || "未命名音频";
}

export function EnhancementWorkspace({
  onClose: _onClose,
  onOpenToolSettings,
  initialHandoff,
  onSaveToVoiceLibrary,
  onSendToTranscription,
  onSendToSeparation
}: EnhancementWorkspaceProps) {
  const [media, setMedia] = useState<ManagedDesktopInput | null>(null);
  const [backends, setBackends] = useState<AudioEnhancementBackend[]>(["deepfilternet3", "mossformer2-se-48k"]);
  const [preset, setPreset] = useState<AudioEnhancementPreset>("standard");
  const [jobs, setJobs] = useState<AudioEnhancementJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState("");
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<Pick<AppSettings,
    "audio_enhancement_runtime_installed"
    | "deepfilternet3_model_installed"
    | "deepfilternet3_native_ready"
    | "deepfilternet3_bundled"
    | "deepfilternet3_ready"
    | "mossformer2_se_model_installed"
    | "mossformer2_ready"
  > | null>(null);
  const userTouchedBackendsRef = useRef(false);
  const browserFileRef = useRef<HTMLInputElement | null>(null);
  const abAudioRef = useRef<HTMLAudioElement | null>(null);
  const abPendingTimeRef = useRef<number | null>(null);
  const abResumeAfterSwapRef = useRef(false);
  const [abChannel, setAbChannel] = useState<string>("source");
  const [abPlaying, setAbPlaying] = useState(false);
  const [abCurrentTime, setAbCurrentTime] = useState(0);
  const [abDuration, setAbDuration] = useState(0);
  const [abPeaks, setAbPeaks] = useState<number[]>([]);
  const [abWaveStatus, setAbWaveStatus] = useState<"idle" | "loading" | "ready" | "unavailable">("idle");
  const [abSourceMissing, setAbSourceMissing] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const selectedJob = useMemo(() => jobs.find((job) => job.id === selectedJobId) ?? jobs[0] ?? null, [jobs, selectedJobId]);
  const actionBusy = pendingAction !== null;

  const abTheme: AppTheme = typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "light";

  const activeAbUrl = useMemo(() => {
    if (!selectedJob || !selectedJob.outputs.length) return "";
    if (abChannel === "source") {
      return toAudioEnhancementSourceUrl(selectedJob.id);
    }
    const found = selectedJob.outputs.find((item) => item.backend === abChannel) ?? selectedJob.outputs[0];
    return found ? toAudioUrl(found.audio_url) : "";
  }, [abChannel, selectedJob]);

  useEffect(() => {
    setAbChannel(selectedJob?.outputs[0]?.backend ?? "source");
    setAbPlaying(false);
    setAbCurrentTime(0);
    setAbDuration(0);
    setAbSourceMissing(false);
  }, [selectedJob?.id]);

  useEffect(() => {
    if (!activeAbUrl) {
      setAbPeaks([]);
      setAbWaveStatus("idle");
      return;
    }
    let cancelled = false;
    setAbWaveStatus("loading");
    void fetch(activeAbUrl)
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.arrayBuffer();
      })
      .then((buf) => decodeWaveformPeaks(buf))
      .then((peaks) => {
        if (!cancelled) {
          setAbPeaks(peaks);
          setAbWaveStatus(peaks.length ? "ready" : "unavailable");
          if (abChannel === "source") setAbSourceMissing(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAbPeaks([]);
          setAbWaveStatus("unavailable");
          if (abChannel === "source") setAbSourceMissing(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [abChannel, activeAbUrl]);

  const switchAbChannel = (nextChannel: string) => {
    if (nextChannel === abChannel) return;
    const audio = abAudioRef.current;
    if (audio) {
      abPendingTimeRef.current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      abResumeAfterSwapRef.current = !audio.paused;
    }
    setAbChannel(nextChannel);
  };

  const toggleAbPlay = () => {
    const audio = abAudioRef.current;
    if (!audio || !activeAbUrl) return;
    if (audio.paused) {
      void audio.play().catch(() => setAbPlaying(false));
    } else {
      audio.pause();
    }
  };

  const handleFileUpload = async (file: File) => {
    setPendingAction("select");
    setError(null);
    try {
      const imported: AudioEnhancementInputInfo = await uploadAudioEnhancementInput(file);
      setMedia({ id: imported.id, fileName: imported.file_name, fileSizeBytes: imported.file_size_bytes });
      setMessage("媒体已载入，可开始处理。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法导入本地媒体。");
    } finally {
      setPendingAction(null);
    }
  };

  const onDropMedia = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleFileUpload(file);
    }
  };

  const deleteHistoryJob = async (jobId: string) => {
    setPendingAction(`delete-${jobId}`);
    setError(null);
    try {
      await deleteAudioEnhancementJob(jobId);
      setJobs((cur) => {
        const next = cur.filter((item) => item.id !== jobId);
        if (selectedJobId === jobId) setSelectedJobId(next[0]?.id || "");
        return next;
      });
      setMessage("已删除增强任务记录（已导出的输出音频不受影响）。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "删除任务记录失败。");
    } finally {
      setPendingAction(null);
    }
  };

  const refreshJobs = async (quiet = false) => {
    try {
      const nextJobs = await fetchAudioEnhancementJobs();
      setJobs(nextJobs);
      setSelectedJobId((current) => current && nextJobs.some((job) => job.id === current) ? current : nextJobs[0]?.id || "");
      if (!quiet) setError(null);
    } catch (reason) {
      if (!quiet) setError(reason instanceof Error ? reason.message : "读取语音增强任务失败。");
    }
  };

  const refreshReadiness = () => {
    void fetchAppSettings().then((settings) => {
      const next = {
        audio_enhancement_runtime_installed: settings.audio_enhancement_runtime_installed,
        deepfilternet3_model_installed: settings.deepfilternet3_model_installed,
        deepfilternet3_native_ready: settings.deepfilternet3_native_ready,
        deepfilternet3_bundled: settings.deepfilternet3_bundled,
        deepfilternet3_ready: settings.deepfilternet3_ready,
        mossformer2_se_model_installed: settings.mossformer2_se_model_installed,
        mossformer2_ready: settings.mossformer2_ready
      };
      setReadiness(next);
      if (!userTouchedBackendsRef.current) {
        const dfReady = Boolean(next.deepfilternet3_ready || next.deepfilternet3_native_ready || (next.audio_enhancement_runtime_installed && next.deepfilternet3_model_installed));
        const mfReady = Boolean(next.mossformer2_ready || (next.audio_enhancement_runtime_installed && next.mossformer2_se_model_installed));
        const available: AudioEnhancementBackend[] = [];
        if (dfReady) available.push("deepfilternet3");
        if (mfReady) available.push("mossformer2-se-48k");
        if (available.length > 0) {
          setBackends(available);
        }
      }
    }).catch(() => setReadiness(null));
  };

  const lastHandoffNonceRef = useRef<number>(0);

  useEffect(() => {
    if (!initialHandoff || initialHandoff.nonce === lastHandoffNonceRef.current || !initialHandoff.audioUrl) {
      return;
    }
    lastHandoffNonceRef.current = initialHandoff.nonce;
    let cancelled = false;
    setPendingAction("select");
    setError(null);
    setMessage(`正在从其他工作台载入「${initialHandoff.fileName}」…`);
    void fetch(toAudioUrl(initialHandoff.audioUrl))
      .then((resp) => {
        if (!resp.ok) throw new Error(`无法读取源音频（HTTP ${resp.status}）`);
        return resp.blob();
      })
      .then((blob) => {
        const file = new File([blob], initialHandoff.fileName || "handoff.wav", { type: blob.type || "audio/wav" });
        return uploadAudioEnhancementInput(file);
      })
      .then((uploaded) => {
        if (cancelled) return;
        setMedia({ id: uploaded.id, fileName: uploaded.file_name, fileSizeBytes: uploaded.file_size_bytes });
        setMessage(`已载入「${uploaded.file_name}」，可直接开始降噪增强。`);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "无法载入转入的音频文件。");
      })
      .finally(() => {
        if (!cancelled) setPendingAction(null);
      });
    return () => {
      cancelled = true;
    };
  }, [initialHandoff]);

  useEffect(() => {
    void refreshJobs();
    refreshReadiness();
    const onToolsChanged = () => refreshReadiness();
    window.addEventListener("opentts:tools-changed", onToolsChanged);
    return () => {
      window.removeEventListener("opentts:tools-changed", onToolsChanged);
    };
  }, []);

  const hasActiveJobs = useMemo(
    () => jobs.some((job) => job.status === "queued" || job.status === "running"),
    [jobs]
  );

  useEffect(() => {
    if (!hasActiveJobs) return undefined;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void refreshJobs(true);
    }, 1600);
    return () => window.clearInterval(timer);
  }, [hasActiveJobs]);

  const selectMedia = async () => {
    setError(null);
    setMessage(null);
    if (window.desktopFiles?.selectAudioEnhancementMedia) {
      try {
        setPendingAction("select");
        const picked = await window.desktopFiles.selectAudioEnhancementMedia();
        if (picked) {
          setMedia(picked);
          setMessage("媒体已载入，可开始处理。");
        }
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "无法导入本地媒体。");
      } finally {
        setPendingAction(null);
      }
      return;
    }
    browserFileRef.current?.click();
  };

  const onBrowserMediaPicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPendingAction("select");
    setError(null);
    try {
      const imported: AudioEnhancementInputInfo = await uploadAudioEnhancementInput(file);
      setMedia({ id: imported.id, fileName: imported.file_name, fileSizeBytes: imported.file_size_bytes });
      setMessage("媒体已载入，可开始处理。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法导入本地媒体。");
    } finally {
      setPendingAction(null);
    }
  };

  const backendReady = (backend: AudioEnhancementBackend): boolean | undefined => {
    if (readiness === null) return undefined;
    if (backend === "deepfilternet3") {
      return Boolean(
        readiness.deepfilternet3_ready
        || readiness.deepfilternet3_native_ready
        || (readiness.audio_enhancement_runtime_installed && readiness.deepfilternet3_model_installed)
      );
    }
    return Boolean(
      readiness.mossformer2_ready
      || (readiness.audio_enhancement_runtime_installed && readiness.mossformer2_se_model_installed)
    );
  };

  const toggleBackend = (backend: AudioEnhancementBackend) => {
    userTouchedBackendsRef.current = true;
    const ready = backendReady(backend) !== false;
    setBackends((current) => {
      if (current.includes(backend)) return current.filter((item) => item !== backend);
      return ready ? [...current, backend] : current;
    });
  };
  const selectedBackendsReady = backends.every((backend) => backendReady(backend) !== false);
  const hasMissingBackend = backendReady("deepfilternet3") === false || backendReady("mossformer2-se-48k") === false;

  const updateJob = (job: AudioEnhancementJob) => {
    setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)]);
    setSelectedJobId(job.id);
  };

  const start = async () => {
    if (!media) {
      setError("请先选择一个本地音频或视频文件。 ");
      return;
    }
    if (!backends.length) {
      setError("请至少选择一个增强模型。 ");
      return;
    }
    if (!selectedBackendsReady) {
      setError("所选增强模型或专用运行时尚未就绪，请在设置中检查模型目录。 ");
      return;
    }
    setPendingAction("start");
    setError(null);
    setMessage(null);
    try {
      const job = await createAudioEnhancementJob({
        input_id: media.id,
        source_file_name: media.fileName,
        backends,
        preset
      });
      updateJob(job);
      setMessage(backends.length === 2 ? "双模型对比任务已进入本地队列。" : "本地语音增强任务已进入队列。 ");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法创建语音增强任务。 ");
    } finally {
      setPendingAction(null);
    }
  };

  const cancel = async () => {
    if (!selectedJob || !isActive(selectedJob)) return;
    setPendingAction("cancel");
    setError(null);
    try {
      const cancelled = await cancelAudioEnhancementJob(selectedJob.id, selectedJob.status === "running");
      updateJob(cancelled);
      setMessage("任务已取消。已经写出的结果会保留在输出目录。 ");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "取消语音增强任务失败。 ");
    } finally {
      setPendingAction(null);
    }
  };

  const retry = async () => {
    if (!selectedJob) return;
    setPendingAction("retry");
    setError(null);
    try {
      updateJob(await retryAudioEnhancementJob(selectedJob.id));
      setMessage("语音增强任务已重新加入本地队列。 ");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "重试语音增强任务失败。 ");
    } finally {
      setPendingAction(null);
    }
  };

  const revealOutput = async (filePath: string) => {
    if (!window.desktopFiles?.revealInFolder) {
      setError("请在桌面软件中定位生成文件。 ");
      return;
    }
    setError(null);
    try {
      await window.desktopFiles.revealInFolder(filePath);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法定位生成文件。");
    }
  };

  return (
    <div className="enhancementOverlay" role="presentation">
      <section className="enhancementWorkspace" role="region" aria-label="语音增强对比">
        <header className="enhancementHeader">
          <div className="enhancementHeading"><span className="enhancementHeadingIcon"><Sparkles size={20} /></span><span><strong>语音增强</strong><small>本地处理，不修改原文件</small></span></div>
        </header>

        <div className="enhancementBody">
          <section className="enhancementSetup">
            <div className="enhancementSectionHeading"><FileAudio size={17} /><span><strong>输入媒体</strong></span></div>
            <button
              className={dragOver ? "enhancementPicker active" : "enhancementPicker"}
              type="button"
              onClick={() => void selectMedia()}
              onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDropMedia}
              disabled={actionBusy}
            >
              {pendingAction === "select" ? <Loader2 className="spin" size={22} /> : <Upload size={22} />}
              <span>{media?.fileName || "点击选择或拖入音频 / 视频"}</span>
              <small>{media ? formatBytes(media.fileSizeBytes) : "支持拖放 WAV、MP3、M4A、FLAC、MP4 等"}</small>
            </button>
            <input ref={browserFileRef} className="enhancementHiddenInput" type="file" accept="audio/*,video/*" aria-label="选择语音增强素材" onChange={(event) => void onBrowserMediaPicked(event)} />

            <fieldset className="enhancementModels" disabled={actionBusy}>
              <legend>对比模型</legend>
              {MODEL_OPTIONS.map((model) => {
                const isReady = backendReady(model.id);
                const isBundled = model.id === "deepfilternet3" && Boolean(readiness?.deepfilternet3_bundled);
                const detailText = isReady === false
                  ? (model.id === "deepfilternet3"
                    ? "未检测到 DeepFilterNet3，可在语音工具中一键安装。"
                    : (readiness?.audio_enhancement_runtime_installed
                      ? "缺少 MossFormer2_SE_48K 权重，可在语音工具中一键安装。"
                      : "需安装增强运行时与权重，可在语音工具中一键安装。"))
                  : isBundled
                    ? "随软件自带，无需 Python 或显存，适合快速轻度降噪。"
                    : model.detail;
                return (
                  <label key={model.id} className={backends.includes(model.id) ? "active" : ""}>
                    <input type="checkbox" checked={backends.includes(model.id)} disabled={isReady === false && !backends.includes(model.id)} onChange={() => toggleBackend(model.id)} />
                    <span>
                      <strong>
                        {model.name}
                        {isBundled && <em className="enhancementBundledBadge">随软件自带</em>}
                      </strong>
                      <small>{detailText}</small>
                    </span>
                  </label>
                );
              })}
            </fieldset>

            {hasMissingBackend && onOpenToolSettings && (
              <button className="enhancementInstallLink" type="button" onClick={onOpenToolSettings}>
                <Download size={14} />前往设置 → 语音工具一键安装
              </button>
            )}

            <label className="enhancementPreset"><span>处理预设</span><select value={preset} disabled={actionBusy} onChange={(event) => setPreset(event.target.value as AudioEnhancementPreset)}><option value="light">轻度：保留更多原始音色</option><option value="standard">标准：降噪与清晰度平衡</option><option value="strong">强力：更积极地压低噪声</option></select></label>
            <button className="enhancementPrimaryButton" type="button" onClick={() => void start()} disabled={actionBusy || !media || !backends.length || !selectedBackendsReady}>{pendingAction === "start" ? <Loader2 className="spin" size={16} /> : <Sparkles size={16} />}{backends.length === 2 ? "生成对比结果" : "开始语音增强"}</button>
            <p className="enhancementNote">纯本地处理，不上传音频。</p>
          </section>

          <section className="enhancementResult">
            {selectedJob ? <>
              <div className="enhancementStatus"><span className={`enhancementStatusPill ${selectedJob.status}`}>{statusLabel(selectedJob.status)}</span><span>{stageLabel(selectedJob.stage)}</span><span>{selectedJob.progress_percent}%</span></div>
              <div className="enhancementProgress" role="progressbar" aria-label="语音增强进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, Math.min(100, selectedJob.progress_percent))}><span style={{ width: `${selectedJob.progress_percent}%` }} /></div>
              {selectedJob.error && <div className="enhancementFeedback error"><AlertCircle size={16} /><span>{selectedJob.error}</span></div>}
              {selectedJob.warnings.map((warning) => <div key={warning} className="enhancementFeedback warning"><AlertCircle size={16} /><span>{warning}</span></div>)}
              {selectedJob.outputs.length ? <>
                <div
                  className="enhancementAbDeck"
                  style={{
                    padding: "12px",
                    borderRadius: "12px",
                    border: "1px solid var(--line)",
                    background: "var(--surface-well)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    marginBottom: "10px"
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <strong style={{ fontSize: "12.5px" }}>同步时间轴 A/B 对比</strong>
                      <button
                        type="button"
                        className="enhancementRevealButton"
                        style={abChannel === "source" ? { borderColor: "var(--accent)", background: "var(--accent-soft)", fontWeight: 700 } : undefined}
                        disabled={abSourceMissing}
                        title={abSourceMissing ? "原始暂存文件已清理" : "切换到原声对比"}
                        onClick={() => switchAbChannel("source")}
                      >
                        A · 原声{abSourceMissing ? "（已清理）" : ""}
                      </button>
                      {selectedJob.outputs.map((out, idx) => (
                        <button
                          key={out.backend}
                          type="button"
                          className="enhancementRevealButton"
                          style={abChannel === out.backend ? { borderColor: "var(--accent)", background: "var(--accent-soft)", fontWeight: 700 } : undefined}
                          onClick={() => switchAbChannel(out.backend)}
                        >
                          {idx === 0 ? "B" : "C"} · {out.model}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" }}>
                      <button type="button" className="enhancementRevealButton" onClick={toggleAbPlay}>
                        {abPlaying ? <Pause size={13} /> : <Play size={13} />}
                        {abPlaying ? "暂停" : "播放对比"}
                      </button>
                      <span>{formatTime(abCurrentTime)} / {formatTime(abDuration)}</span>
                    </div>
                  </div>
                  <AudioWaveform
                    peaks={abPeaks}
                    status={abWaveStatus}
                    theme={abTheme}
                    durationSeconds={abDuration}
                    progressRatio={abDuration > 0 ? abCurrentTime / abDuration : 0}
                    compact
                    onSeekRatio={(r) => {
                      const audio = abAudioRef.current;
                      if (audio && abDuration > 0) {
                        audio.currentTime = Math.max(0, Math.min(abDuration, r * abDuration));
                        setAbCurrentTime(audio.currentTime);
                      }
                    }}
                    ariaLabel="语音增强 A/B 对比波形，点击跳转试听位置"
                  />
                  <audio
                    ref={abAudioRef}
                    src={activeAbUrl}
                    preload="metadata"
                    onLoadedMetadata={(event) => {
                      const el = event.currentTarget;
                      setAbDuration(Number.isFinite(el.duration) ? el.duration : 0);
                      if (abPendingTimeRef.current !== null) {
                        const target = Math.min(abPendingTimeRef.current, Number.isFinite(el.duration) ? el.duration : abPendingTimeRef.current);
                        el.currentTime = Math.max(0, target);
                        setAbCurrentTime(el.currentTime);
                        abPendingTimeRef.current = null;
                      }
                      if (abResumeAfterSwapRef.current) {
                        abResumeAfterSwapRef.current = false;
                        void el.play().catch(() => setAbPlaying(false));
                      }
                    }}
                    onTimeUpdate={(event) => setAbCurrentTime(event.currentTarget.currentTime)}
                    onPlay={() => setAbPlaying(true)}
                    onPause={() => setAbPlaying(false)}
                    onEnded={() => setAbPlaying(false)}
                  />
                </div>
                <div className="enhancementOutputs">{selectedJob.outputs.map((output) => {
                const baseName = outputFileName(output.file_path).replace(/\.[^/.]+$/, "");
                return (
                  <article key={output.backend}>
                    <div className="enhancementOutputHeader">
                      <div>
                        <strong>{output.model}</strong>
                        <small>{outputFileName(output.file_path)}</small>
                        <small>{output.sample_rate / 1000} kHz · {formatTime(output.duration_seconds)}</small>
                      </div>
                      <button type="button" className="enhancementRevealButton" onClick={() => void revealOutput(output.file_path)} title={output.file_path}><FolderOpen size={14} />定位文件</button>
                    </div>
                    <audio controls preload="metadata" src={toAudioUrl(output.audio_url)} />
                    <div className="enhancementHandoffRow" style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "8px" }}>
                      {onSaveToVoiceLibrary && (
                        <button type="button" className="enhancementRevealButton" onClick={() => onSaveToVoiceLibrary(output.file_path, `${baseName}-增强`)}>
                          <Library size={13} />存入音色库
                        </button>
                      )}
                      {onSendToTranscription && (
                        <button type="button" className="enhancementRevealButton" onClick={() => onSendToTranscription({ fileName: outputFileName(output.file_path), audioUrl: output.audio_url, filePath: output.file_path })}>
                          <FileText size={13} />送去转写文字
                        </button>
                      )}
                      {onSendToSeparation && (
                        <button type="button" className="enhancementRevealButton" onClick={() => onSendToSeparation({ fileName: outputFileName(output.file_path), audioUrl: output.audio_url, filePath: output.file_path })}>
                          <Waves size={13} />送去音频分轨
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}</div></> : isActive(selectedJob) ? <div className="enhancementEmptyState"><Loader2 className="spin" size={30} /><strong>{selectedJob.status === "queued" ? "正在等待本地 GPU 槽位" : "正在生成语音增强结果"}</strong><span>模型会依次运行，避免与 TTS、ASR 争抢显存。</span></div> : <div className="enhancementEmptyState"><FileAudio size={31} /><strong>{selectedJob.status === "cancelled" ? "任务已取消" : "本次处理未完成"}</strong><span>检查模型目录和增强运行时后可重试。</span></div>}
              <div className="enhancementActions">{isActive(selectedJob) && <button className="danger" type="button" onClick={() => void cancel()} disabled={actionBusy}>{pendingAction === "cancel" ? <Loader2 className="spin" size={15} /> : <Square size={14} />}取消</button>}{(selectedJob.status === "failed" || selectedJob.status === "cancelled") && <button type="button" onClick={() => void retry()} disabled={actionBusy}>{pendingAction === "retry" ? <Loader2 className="spin" size={15} /> : <RotateCw size={15} />}重试</button>}</div>
            </> : <div className="enhancementEmptyState"><Sparkles size={32} /><strong>暂无增强任务</strong><span>选择音频或视频并启用模型开始处理</span><div className="enhancementEmptySteps" aria-label="开始语音增强的步骤"><span className={media ? "ready" : ""}><Upload size={14} /><b>素材</b><em>{media ? "已选择" : "未选择"}</em></span><span className={backends.length && selectedBackendsReady ? "ready" : ""}><CheckCircle2 size={14} /><b>模型</b><em>{backends.length && selectedBackendsReady ? "已就绪" : "待检查"}</em></span><span className={media && backends.length && selectedBackendsReady ? "ready" : ""}><Sparkles size={14} /><b>生成</b><em>{media && backends.length && selectedBackendsReady ? "可开始" : "待开始"}</em></span></div></div>}
          </section>

          <aside className="enhancementHistory"><div className="enhancementSectionHeading"><Clock3 size={17} /><span><strong>最近任务</strong><small>{jobs.length} 条记录</small></span></div><div>{jobs.map((job) => (
            <div key={job.id} style={{ display: "flex", alignItems: "center", gap: "4px" }}>
              <button type="button" style={{ flex: 1, minWidth: 0 }} className={job.id === selectedJob?.id ? "active" : ""} aria-pressed={job.id === selectedJob?.id} disabled={actionBusy} onClick={() => setSelectedJobId(job.id)}>
                <span className={`enhancementHistoryDot ${job.status}`} />
                <span><strong title={job.source_file_name}>{job.source_file_name}</strong><small>{job.backends.length === 2 ? "双模型对比" : backendLabel(job.backends[0])} · {statusLabel(job.status)}</small></span>
              </button>
              {!isActive(job) && (
                <button
                  type="button"
                  className="enhancementRevealButton"
                  style={{ padding: "4px 6px", flexShrink: 0 }}
                  title="删除任务记录"
                  aria-label={`删除 ${job.source_file_name}`}
                  disabled={actionBusy}
                  onClick={() => void deleteHistoryJob(job.id)}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}{!jobs.length && <p>暂无记录</p>}</div></aside>
        </div>

        {(message || error) && <footer role={error ? "alert" : "status"} aria-live={error ? "assertive" : "polite"} className={`enhancementFooter ${error ? "error" : ""}`}>{error ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}<span>{error || message}</span></footer>}
      </section>
    </div>
  );
}
