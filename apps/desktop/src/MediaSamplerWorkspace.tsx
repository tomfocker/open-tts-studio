import {
  CheckCircle2,
  Clock3,
  Download,
  FileAudio,
  FileText,
  Film,
  FolderOpen,
  History,
  Loader2,
  Music,
  Pause,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  Wand2,
  Waves,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";

import { AudioWaveform, VIDEO_WAVEFORM_MAX_ANALYSIS_BYTES, decodeWaveformPeaks } from "./components/AudioWaveform";
import type { AppTheme, WorkspaceAudioHandoff } from "./app-types";

import {
  cleanVocalSample,
  createTranscriptionJob,
  fetchTranscriptionExport,
  fetchTranscriptionJobs,
  fetchVocalCleanCapabilities,
  getApiBase
} from "./api";
import type {
  BilibiliAudioOptionsResult,
  BilibiliLoginQrPayload,
  BilibiliLoginSession,
  BilibiliMediaHistoryEntry,
  BilibiliMediaHistoryItem,
  BilibiliParsedLink,
  BilibiliSamplerState,
  CleanSampleResult,
  TranscriptionJob,
  VocalCleanCapabilities,
  VocalCleanMode
} from "./types";
import "./media-sampler-workspace.css";

export type MediaSamplerVoiceSample = {
  audioPath: string;
  name: string;
  durationSeconds: number;
  targetVoiceId?: string | null;
  referenceName?: string;
  sourceType?: "bilibili" | "local_import";
  cleanedMode?: VocalCleanMode | null;
};

export type MediaSamplerExistingVoice = {
  id: string;
  name: string;
  referenceCount: number;
};

type Props = {
  onClose: () => void;
  onOpenToolSettings?: () => void;
  initialHistoryId?: string | null;
  existingVoices?: MediaSamplerExistingVoice[];
  onCreateVoiceFromSample: (sample: MediaSamplerVoiceSample) => Promise<string>;
  onSaveSelectionToBgmLibrary?: (blob: Blob, name: string, durationSeconds: number) => Promise<void>;
  onSendToSeparation?: (payload: Omit<WorkspaceAudioHandoff, "nonce">) => void;
  onSendToEnhancement?: (payload: Omit<WorkspaceAudioHandoff, "nonce">) => void;
  onSendToTranscription?: (payload: Omit<WorkspaceAudioHandoff, "nonce">) => void;
};

type PreparedCleanPreview = {
  signature: string;
  rawAudioPath: string;
  rawPreviewUrl: string | null;
  clean: CleanSampleResult;
};

function clamp(value: number, minimum = 0, maximum = 1) {
  return Math.max(minimum, Math.min(maximum, value));
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  return `${mins}:${secs.toFixed(1).padStart(4, "0")}`;
}

function parseTimeInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":").map((part) => Number(part.trim()));
    if (parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function resolveApiUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${getApiBase()}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

function cleanModeLabel(mode: VocalCleanMode): string {
  return {
    separate_and_denoise: "去 BGM + 降噪",
    separate_vocals: "仅去 BGM（分离人声）",
    denoise: "仅轻量降噪",
    ffmpeg_basic: "基础语音滤镜（FFmpeg）"
  }[mode];
}

function cleanModeHint(mode: VocalCleanMode, capabilities: VocalCleanCapabilities | null): string {
  if (mode === "separate_and_denoise") {
    return capabilities?.separation_ready
      ? "先用 MDX-Net 剥离背景音乐，再用本地降噪清理残留底噪，最适合带 BGM 的 B 站视频。"
      : "需要安装本地 MDX-Net 分轨模型才可去 BGM。";
  }
  if (mode === "separate_vocals") {
    return capabilities?.separation_ready
      ? "使用 MDX-Net 仅提取人声干声轨，保留最自然的人声动态与质感。"
      : "需要安装本地 MDX-Net 分轨模型。";
  }
  if (mode === "denoise") {
    return capabilities?.native_deepfilter_ready
      ? "使用原生 DeepFilterNet3 轻度去底噪（轻量且不占显存），适合无 BGM 但有环境噪音的口播。"
      : capabilities?.enhancement_ready
        ? "使用本地语音增强模型轻度去噪，保留人声细节。"
        : "未检测到本地降噪模型，将自动回退至 FFmpeg 频谱降噪。";
  }
  return "零额外模型依赖，执行高通去低频嗡嗡声、轻度频谱降噪与防削波限幅。";
}

function WaveformEditor({
  source,
  duration,
  start,
  end,
  current,
  onSeek,
  onChange
}: {
  source: string;
  duration: number;
  start: number;
  end: number;
  current: number;
  onSeek: (value: number) => void;
  onChange: (start: number, end: number) => void;
}) {
  const [peaks, setPeaks] = useState<number[]>([]);
  const [waveformState, setWaveformState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [theme, setTheme] = useState<AppTheme>(() =>
    typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "light"
  );

  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const syncTheme = () => {
      setTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    };
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setWaveformState("loading");
    setPeaks([]);
    void fetch(source)
      .then(async (response) => {
        if (!response.ok) throw new Error("media response failed");
        const contentLength = Number(response.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > VIDEO_WAVEFORM_MAX_ANALYSIS_BYTES) {
          throw new Error("media too large for browser waveform decode");
        }
        const bytes = await response.arrayBuffer();
        const decodedPeaks = await decodeWaveformPeaks(bytes, VIDEO_WAVEFORM_MAX_ANALYSIS_BYTES);
        if (!cancelled) {
          setPeaks(decodedPeaks);
          setWaveformState(decodedPeaks.length > 0 ? "ready" : "unavailable");
        }
      })
      .catch(() => {
        if (!cancelled) setWaveformState("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [source]);

  return (
    <AudioWaveform
      className="mediaSamplerWaveform"
      peaks={peaks}
      status={waveformState}
      theme={theme}
      durationSeconds={duration}
      progressRatio={duration > 0 ? current / duration : 0}
      selectionStartRatio={duration > 0 ? start / duration : 0}
      selectionEndRatio={duration > 0 ? end / duration : 1}
      editableSelection={duration > 0}
      compact
      onSeekRatio={(r) => duration > 0 && onSeek(clamp(r) * duration)}
      onSelectionRangeChange={(s, e) => {
        if (duration <= 0) return;
        onChange(clamp(s) * duration, clamp(e) * duration);
      }}
      onSelectionMove={(s, e) => {
        if (duration <= 0) return;
        onChange(clamp(s) * duration, clamp(e) * duration);
      }}
      ariaLabel="真实音频波形，支持鼠标拖拽框选、滚轮放大缩小与点击定位试听"
    />
  );
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知时间" : date.toLocaleString();
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  return value > 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(value / 1024)} KB`;
}

function formatTransferRate(value: number | null | undefined) {
  if (!value || value <= 0) return "速度计算中";
  return `${formatBytes(value)}/s`;
}

function safeSampleName(value: string | null | undefined) {
  const cleaned = (value ?? "B站片段").replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || "B站片段";
}

function publishedExportName(title: string | null | undefined, extension: "txt" | "srt", now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${timestamp}-${safeSampleName(title).slice(0, 48)}.${extension}`;
}

function parsedLinkItems(parsed: BilibiliParsedLink | null): BilibiliParsedLink["items"] {
  return Array.isArray(parsed?.items) ? parsed.items : [];
}

function videoQualityOptions(options: BilibiliAudioOptionsResult | null) {
  return Array.isArray(options?.qnOptions) ? options.qnOptions : [];
}

function BilibiliDownloadPanel({ onClose, onDownloaded }: { onClose: () => void; onDownloaded: () => Promise<void> }) {
  const [link, setLink] = useState("");
  const [session, setSession] = useState<BilibiliLoginSession | null>(null);
  const [qrPayload, setQrPayload] = useState<BilibiliLoginQrPayload | null>(null);
  const [qrCodeUrl, setQrCodeUrl] = useState<string | null>(null);
  const [parsed, setParsed] = useState<BilibiliParsedLink | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [mediaOptions, setMediaOptions] = useState<BilibiliAudioOptionsResult | null>(null);
  const [pending, setPending] = useState<"login" | "parse" | "load" | "download" | null>(null);
  const [audioOnlyMode, setAudioOnlyMode] = useState(false);
  const [samplerState, setSamplerState] = useState<BilibiliSamplerState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = useMemo(() => parsedLinkItems(parsed), [parsed]);
  const qualityOptions = useMemo(() => videoQualityOptions(mediaOptions), [mediaOptions]);
  const selectedItem = useMemo(() => items.find((item) => item.id === selectedItemId) ?? items[0] ?? null, [items, selectedItemId]);
  const downloadProgress = samplerState?.downloadProgress;
  const downloadStage = samplerState?.taskStage;

  const refreshSession = async () => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge) return;
    const response = await bridge.getSession();
    if (!response.success || !response.data) throw new Error(response.error ?? "无法读取 B 站登录状态");
    setSession(response.data);
  };
  const loadOptions = async (source: BilibiliParsedLink, itemId: string, qn?: number) => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge) return;
    setPending("load");
    try {
      const response = await bridge.loadAudioOptions(source.kind, itemId, qn);
      if (!response.success || !response.data) throw new Error(response.error ?? "无法读取该视频的音视频流");
      if (!response.data.summary || typeof response.data.summary.hasAudio !== "boolean" || typeof response.data.summary.hasVideo !== "boolean") {
        throw new Error("B 站返回的音视频信息不完整，请重新解析链接。");
      }
      setMediaOptions(response.data);
      setSelectedItemId(response.data.itemId);
      if (response.data.selectedVideo?.fellBack) {
        setNotice(`B 站只返回 ${response.data.selectedVideo.label}（请求 ${response.data.selectedVideo.requestedQn} 未获授权或当前视频不提供）；可在登录后重试更高清晰度。`);
      } else {
        setNotice(response.data.summary.hasVideo ? "音视频流已就绪，可下载为本地 MP4。" : response.data.summary.videoDisabledReason ?? "当前条目没有可用视频流。");
      }
    } finally {
      setPending(null);
    }
  };
  const parse = async () => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge || !link.trim()) return;
    setPending("parse");
    setError(null);
    setNotice(null);
    try {
      const response = await bridge.parseLink(link.trim());
      if (!response.success || !response.data) throw new Error(response.error ?? "解析 B 站链接失败");
      const source = response.data;
      const sourceItems = parsedLinkItems(source);
      const itemId = source.selectedItemId && sourceItems.some((item) => item.id === source.selectedItemId)
        ? source.selectedItemId
        : sourceItems[0]?.id;
      if (!itemId) throw new Error("这个链接没有可下载的条目");
      setParsed(source);
      setSelectedItemId(itemId);
      setMediaOptions(null);
      await loadOptions(source, itemId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "解析 B 站链接失败");
    } finally {
      setPending(null);
    }
  };
  const startLogin = async () => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge) return;
    setPending("login");
    setError(null);
    try {
      const response = await bridge.startLogin();
      if (!response.success || !response.data) throw new Error(response.error ?? "无法生成登录二维码");
      setQrPayload(response.data);
      setNotice("请使用 B 站 App 扫码确认，登录信息仅保留在本机。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法启动扫码登录");
    } finally {
      setPending(null);
    }
  };
  const download = async () => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge || !parsed || !selectedItem) return;
    if (!audioOnlyMode && !mediaOptions?.summary.hasVideo) return;
    if (audioOnlyMode && !mediaOptions?.summary.hasAudio) return;
    setPending("download");
    setError(null);
    try {
      const baseName = safeSampleName(`${parsed.title ?? "B站视频"} ${selectedItem.title}`);
      if (audioOnlyMode) {
        const response = await bridge.extractSample({ sampleName: baseName, preserveStereo: true, sampleRate: 44100 });
        if (!response.success) throw new Error(response.error ?? "仅提取音频失败");
        await onDownloaded();
        setNotice(`已仅提取纯音频（省流高速）：${response.data?.audioPath || baseName}`);
      } else {
        const response = await bridge.downloadVideo({ fileName: baseName });
        if (!response.success) throw new Error(response.error ?? "下载 MP4 失败");
        await onDownloaded();
        setNotice("MP4 已保存到本地下载历史，并已在工作台中可用。");
      }
      setParsed(null);
      setMediaOptions(null);
      setLink("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "下载失败");
    } finally {
      setPending(null);
    }
  };

  const cancelDownload = async () => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge?.cancelExtract) return;
    try {
      await bridge.cancelExtract();
      setNotice("已请求取消当前 B 站下载任务。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "取消下载失败");
    }
  };

  useEffect(() => {
    void refreshSession().catch((reason) => setError(reason instanceof Error ? reason.message : "无法读取登录状态"));
  }, []);
  useEffect(() => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge?.onStateChanged) return undefined;
    return bridge.onStateChanged((state) => setSamplerState(state));
  }, []);
  useEffect(() => {
    let disposed = false;
    if (!qrPayload?.qrUrl) {
      setQrCodeUrl(null);
      return undefined;
    }
    void QRCode.toDataURL(qrPayload.qrUrl, { margin: 1, width: 128, color: { dark: "#263441", light: "#f7fbff" } })
      .then((value) => {
        if (!disposed) setQrCodeUrl(value);
      })
      .catch(() => {
        if (!disposed) setQrCodeUrl(null);
      });
    return () => {
      disposed = true;
    };
  }, [qrPayload?.qrUrl]);
  useEffect(() => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge || !qrPayload?.authCode || session?.isLoggedIn) return undefined;
    let disposed = false;
    let timer: number | null = null;
    const poll = async () => {
      try {
        const response = await bridge.pollLogin();
        if (disposed) return;
        if (!response.success || !response.data) throw new Error(response.error ?? "登录二维码失效，请重新生成");
        if (response.data.loginSession) setSession(response.data.loginSession);
        if (response.data.status === "confirmed") {
          setQrPayload(null);
          setNotice("B 站登录成功。");
          return;
        }
        if (response.data.status === "expired" || response.data.status === "invalid") {
          setQrPayload(null);
          setNotice("二维码已失效，请重新生成。");
          return;
        }
        timer = window.setTimeout(() => void poll(), 1400);
      } catch (reason) {
        if (!disposed) {
          setQrPayload(null);
          setError(reason instanceof Error ? reason.message : "扫码登录失败");
        }
      }
    };
    timer = window.setTimeout(() => void poll(), 500);
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [qrPayload?.authCode, session?.isLoggedIn]);

  return (
    <section className="mediaSamplerDownloader" aria-label="B站视频下载">
      <div className="mediaSamplerDownloaderHeading">
        <div>
          <strong>添加 B 站视频</strong>
          <span>{session?.isLoggedIn ? `已登录：${session.nickname ?? "B站账号"}` : "公开视频可直接解析；受限内容请扫码登录"}</span>
        </div>
        <button className="icon" type="button" onClick={onClose} aria-label="收起下载面板">
          <X size={16} />
        </button>
      </div>
      <div className="mediaSamplerDownloadControls">
        <label>
          <span>B 站链接</span>
          <input
            value={link}
            placeholder="粘贴 bilibili.com 链接、b23.tv 短链、分享文案或 BV 号"
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void parse();
            }}
          />
        </label>
        <button type="button" disabled={Boolean(pending) || !link.trim()} onClick={() => void parse()}>
          {pending === "parse" ? <Loader2 className="spin" size={15} /> : <Sparkles size={15} />}解析
        </button>
        <button type="button" className="quiet" disabled={Boolean(pending)} onClick={() => void startLogin()}>
          {pending === "login" ? <Loader2 className="spin" size={15} /> : <History size={15} />}
          {qrPayload ? "刷新二维码" : session?.isLoggedIn ? "重新登录" : "扫码登录"}
        </button>
      </div>
      {qrPayload && (
        <div className="mediaSamplerQr">
          <div>{qrCodeUrl ? <img src={qrCodeUrl} alt="B站登录二维码" /> : <Loader2 className="spin" size={18} />}</div>
          <span>扫码后请在手机确认；Cookie 不会传出本机。</span>
        </div>
      )}
      {parsed && (
        <div className="mediaSamplerDownloadResult">
          <div>
            <strong>{parsed.title ?? "B站视频"}</strong>
            <small>{selectedItem?.title ?? "正在选择条目"}</small>
          </div>
          <label>
            条目
            <select
              value={selectedItemId ?? ""}
              disabled={Boolean(pending)}
              onChange={(event) => {
                const id = event.target.value;
                setSelectedItemId(id);
                setError(null);
                void loadOptions(parsed, id).catch((reason) => setError(reason instanceof Error ? reason.message : "无法读取视频流"));
              }}
            >
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </label>
          {qualityOptions.length ? (
            <label>
              清晰度
              <select
                value={mediaOptions?.selectedVideo?.qn ?? ""}
                disabled={Boolean(pending)}
                onChange={(event) => {
                  const qn = Number(event.target.value);
                  if (selectedItemId) {
                    void loadOptions(parsed, selectedItemId, qn).catch((reason) => setError(reason instanceof Error ? reason.message : "无法切换清晰度"));
                  }
                }}
              >
                {qualityOptions.map((option) => (
                  <option key={option.qn} value={option.qn}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "12px", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={audioOnlyMode}
              disabled={Boolean(pending)}
              onChange={(event) => setAudioOnlyMode(event.target.checked)}
            />
            <span>仅提取音频（免下视频流）</span>
          </label>
          <button
            className="primary"
            type="button"
            disabled={Boolean(pending) || (audioOnlyMode ? !mediaOptions?.summary.hasAudio : !mediaOptions?.summary.hasVideo)}
            onClick={() => void download()}
          >
            {pending === "download" ? <Loader2 className="spin" size={15} /> : <Download size={15} />}
            {audioOnlyMode ? "提取纯音频" : "下载 MP4"}
          </button>
        </div>
      )}
      {pending === "download" && (
        <div className={`mediaSamplerDownloadProgress${downloadProgress?.percent === null || downloadStage === "merging" ? " indeterminate" : ""}`} aria-live="polite">
          <div className="mediaSamplerDownloadProgressHeading">
            <span>
              <strong>{downloadStage === "downloading-audio" ? "正在下载音频流" : downloadStage === "merging" ? "正在封装 MP4" : "正在下载视频流"}</strong>
              <small>{downloadProgress?.totalBytes ? `${formatBytes(downloadProgress.receivedBytes)} / ${formatBytes(downloadProgress.totalBytes)}` : "CDN 未提供总大小，仍在持续下载"}</small>
            </span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
              <strong>{downloadStage === "merging" ? "处理中" : downloadProgress?.percent === null || downloadProgress?.percent === undefined ? "进行中" : `${downloadProgress.percent}%`}</strong>
              <button type="button" className="quiet" style={{ height: "24px", padding: "0 8px", fontSize: "11.5px" }} onClick={() => void cancelDownload()}>
                取消下载
              </button>
            </div>
          </div>
          <div className="mediaSamplerDownloadProgressTrack" role="progressbar" aria-label="B站下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={downloadStage === "merging" ? undefined : downloadProgress?.percent ?? undefined}>
            <span style={{ width: `${downloadStage === "merging" ? 100 : downloadProgress?.percent ?? 100}%` }} />
          </div>
          <small className="mediaSamplerDownloadProgressMeta">
            {formatTransferRate(downloadProgress?.bytesPerSecond)}
            {downloadStage === "merging" ? " · 正在合并视频和音频" : ""}
          </small>
        </div>
      )}
      {(notice || error) && (
        <p role={error ? "alert" : "status"} aria-live={error ? "assertive" : "polite"} className={error ? "error" : ""}>
          {error ?? notice}
        </p>
      )}
    </section>
  );
}

export function MediaSamplerWorkspace({
  onClose: _onClose,
  onOpenToolSettings,
  initialHistoryId = null,
  existingVoices = [],
  onCreateVoiceFromSample,
  onSaveSelectionToBgmLibrary,
  onSendToSeparation,
  onSendToEnhancement,
  onSendToTranscription
}: Props) {
  const [history, setHistory] = useState<BilibiliMediaHistoryEntry[]>([]);
  const [selected, setSelected] = useState<BilibiliMediaHistoryItem | null>(null);
  const [jobs, setJobs] = useState<TranscriptionJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [pendingDetail, setPendingDetail] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const previewEndRef = useRef<number | null>(null);
  const compareAudioRef = useRef<HTMLAudioElement | null>(null);

  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const [startDraft, setStartDraft] = useState("0.0");
  const [endDraft, setEndDraft] = useState("0.0");
  const [sampleName, setSampleName] = useState("");
  const [saveTargetMode, setSaveTargetMode] = useState<"create" | "append">("create");
  const [targetVoiceId, setTargetVoiceId] = useState<string>("");
  const [referenceClipName, setReferenceClipName] = useState("采样片段");
  const [downloaderOpen, setDownloaderOpen] = useState(false);

  // Clean vocal extraction options & A/B preview state
  const [cleanCaps, setCleanCaps] = useState<VocalCleanCapabilities | null>(null);
  const [cleanEnabled, setCleanEnabled] = useState(false);
  const [cleanMode, setCleanMode] = useState<VocalCleanMode>("separate_and_denoise");
  const [separationQuality, setSeparationQuality] = useState<"mdx-vocals" | "mdx23c-instvoc-hq">("mdx-vocals");
  const [trimSilence, setTrimSilence] = useState(false);
  const [cleanPreview, setCleanPreview] = useState<PreparedCleanPreview | null>(null);
  const [comparePlaying, setComparePlaying] = useState<"raw" | "clean" | null>(null);

  const selectedJob = useMemo(() => (selectedJobId ? jobs.find((job) => job.id === selectedJobId) ?? null : null), [jobs, selectedJobId]);
  const selectedDuration = Math.max(0, range[1] - range[0]);
  const isAudioOnly = selected?.mediaKind === "audio";

  const selectionSignature = useMemo(() => {
    if (!selected) return "";
    return [
      selected.id,
      range[0].toFixed(2),
      range[1].toFixed(2),
      cleanMode,
      separationQuality,
      trimSilence ? "trim" : "raw"
    ].join("|");
  }, [selected, range, cleanMode, separationQuality, trimSilence]);

  const activeCleanPreview = cleanPreview && cleanPreview.signature === selectionSignature ? cleanPreview : null;

  const durationRecommendation = useMemo(() => {
    if (selectedDuration <= 0) return null;
    if (selectedDuration < 3) return { tone: "warn", text: "片段偏短（建议 ≥ 3 秒以稳定音色）" };
    if (selectedDuration <= 25) return { tone: "good", text: "理想克隆时长（推荐 6–20 秒干净单人语音）" };
    if (selectedDuration <= 45) return { tone: "neutral", text: "偏长，可适当裁短至 10–25 秒提升克隆一致性" };
    return { tone: "warn", text: "超过 45 秒，建议缩短选区以免模型截断或耗时过长" };
  }, [selectedDuration]);

  const stopComparePlayback = () => {
    if (compareAudioRef.current) {
      compareAudioRef.current.pause();
      compareAudioRef.current.onended = null;
      compareAudioRef.current.onpause = null;
      compareAudioRef.current = null;
    }
    setComparePlaying(null);
  };

  useEffect(() => {
    return () => stopComparePlayback();
  }, []);

  useEffect(() => {
    if (!targetVoiceId && existingVoices.length > 0) {
      setTargetVoiceId(existingVoices[0].id);
    } else if (targetVoiceId && !existingVoices.some((voice) => voice.id === targetVoiceId)) {
      setTargetVoiceId(existingVoices[0]?.id ?? "");
      if (existingVoices.length === 0) {
        setSaveTargetMode("create");
      }
    }
  }, [existingVoices, targetVoiceId]);

  useEffect(() => {
    let active = true;
    const loadCaps = () => {
      void fetchVocalCleanCapabilities()
        .then((caps) => {
          if (!active) return;
          setCleanCaps(caps);
          setCleanMode((current) => {
            if (current === "separate_and_denoise" || current === "separate_vocals") {
              return caps.separation_ready ? current : caps.recommended_mode;
            }
            return caps.recommended_mode;
          });
          if (caps.separation_models.includes("mdx-vocals")) {
            setSeparationQuality("mdx-vocals");
          } else if (caps.separation_models.includes("mdx23c-instvoc-hq")) {
            setSeparationQuality("mdx23c-instvoc-hq");
          }
        })
        .catch(() => {
          if (!active) return;
          setCleanCaps(null);
        });
    };
    loadCaps();
    window.addEventListener("opentts:tools-changed", loadCaps);
    return () => {
      active = false;
      window.removeEventListener("opentts:tools-changed", loadCaps);
    };
  }, []);

  useEffect(() => {
    setStartDraft(range[0].toFixed(1));
    setEndDraft(range[1].toFixed(1));
  }, [range]);

  const lastInitialHistoryIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!initialHistoryId || initialHistoryId === lastInitialHistoryIdRef.current || !history.length) {
      return;
    }
    const target = history.find((entry) => entry.id === initialHistoryId && entry.exists);
    if (target) {
      lastInitialHistoryIdRef.current = initialHistoryId;
      void openHistory(target);
    }
  }, [history, initialHistoryId]);

  const saveSelectionToBgmLibrary = async () => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge || !selected || !onSaveSelectionToBgmLibrary || selectedDuration < 0.1) return;
    setPending("save-bgm");
    setError(null);
    try {
      const extracted = await bridge.extractHistorySample(selected.id, {
        startSeconds: range[0],
        endSeconds: range[1],
        sampleName: (sampleName.trim() || selected.title || "bgm_sample").slice(0, 60),
        preserveStereo: true,
        sampleRate: 44100
      });
      if (!extracted.success || !extracted.data?.audioPath) {
        throw new Error(extracted.error ?? "选区音频提取失败");
      }
      let blob: Blob;
      if (extracted.data.previewUrl) {
        const res = await fetch(extracted.data.previewUrl);
        if (!res.ok) throw new Error(`读取提取音频失败（HTTP ${res.status}）`);
        blob = await res.blob();
      } else if (window.desktopFiles?.readSelectedAudio) {
        const rawBytes = await window.desktopFiles.readSelectedAudio(extracted.data.audioPath);
        blob = new Blob([new Uint8Array(rawBytes)], { type: "audio/wav" });
      } else {
        throw new Error("当前桌面端不支持读取提取音频");
      }
      const clipName = (sampleName.trim() || selected.title || "媒体采样选区").slice(0, 80);
      await onSaveSelectionToBgmLibrary(blob, clipName, extracted.data.durationSeconds || selectedDuration);
      setMessage(`已将「${clipName}」选区存入配乐库。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "存入配乐库失败");
    } finally {
      setPending(null);
    }
  };

  const refresh = async (includeTranscriptions = true) => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge) return;
    const entries = await bridge.listHistory();
    if (!entries.success) throw new Error(entries.error ?? "读取下载历史失败");
    setHistory(entries.data ?? []);
    if (includeTranscriptions) {
      try {
        const transcriptionJobs = await fetchTranscriptionJobs();
        setJobs(transcriptionJobs);
      } catch {
        // Keep media history usable even if transcription polling momentarily fails.
      }
    }
  };

  const openHistory = async (entry: BilibiliMediaHistoryEntry) => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge || !entry.exists) return;
    stopComparePlayback();
    setPending(`open:${entry.id}`);
    setPendingDetail(null);
    setError(null);
    try {
      const result = await bridge.getHistoryItem(entry.id);
      if (!result.success || !result.data) throw new Error(result.error ?? "无法打开本地媒体");
      setSelected(result.data);
      setSelectedJobId(null);
      setCleanPreview(null);
      setDuration(0);
      setCurrent(0);
      setRange([0, 0]);
      const baseName = safeSampleName(result.data.title ?? result.data.itemTitle);
      setSampleName(baseName);
      setReferenceClipName(baseName.slice(0, 24));
      setMessage(`已载入：${result.data.title ?? "本地媒体"}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法打开本地媒体");
    } finally {
      setPending(null);
    }
  };

  const importLocalMedia = async () => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge?.importLocalMedia) {
      setError("当前版本暂不支持导入本地媒体，请更新桌面软件后重试。");
      return;
    }
    setPending("import-local");
    setError(null);
    try {
      const result = await bridge.importLocalMedia();
      if (!result.success) throw new Error(result.error ?? "无法导入本地媒体");
      if (!result.data) return;
      stopComparePlayback();
      await refresh(false);
      setSelected(result.data);
      setSelectedJobId(null);
      setCleanPreview(null);
      setDuration(0);
      setCurrent(0);
      setRange([0, 0]);
      const baseName = safeSampleName(result.data.title ?? result.data.itemTitle);
      setSampleName(baseName);
      setReferenceClipName(baseName.slice(0, 24));
      setMessage(`已载入本地媒体：${result.data.title ?? "本地文件"}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法导入本地媒体");
    } finally {
      setPending(null);
    }
  };

  const revealHistory = async (entry: BilibiliMediaHistoryEntry) => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge?.revealHistoryItem) return;
    const response = await bridge.revealHistoryItem(entry.id);
    if (!response.success) {
      setError(response.error ?? "无法在资源管理器中显示文件");
    }
  };

  const updateRange = (nextStart: number, nextEnd: number) => {
    if (duration <= 0) return;
    const minimum = Math.min(0.1, duration);
    const start = clamp(nextStart, 0, Math.max(0, duration - minimum));
    const end = clamp(nextEnd, Math.min(duration, start + minimum), duration);
    setRange([start, end]);
  };

  const commitStartDraft = () => {
    const parsed = parseTimeInput(startDraft);
    if (parsed === null) {
      setStartDraft(range[0].toFixed(1));
      return;
    }
    updateRange(parsed, Math.max(range[1], parsed + Math.min(0.1, duration)));
  };

  const commitEndDraft = () => {
    const parsed = parseTimeInput(endDraft);
    if (parsed === null) {
      setEndDraft(range[1].toFixed(1));
      return;
    }
    updateRange(Math.min(range[0], Math.max(0, parsed - Math.min(0.1, duration))), parsed);
  };

  const markStartAtCurrent = () => {
    if (duration <= 0) return;
    const nextEnd = range[1] > current + 0.1 ? range[1] : Math.min(duration, current + 12);
    updateRange(current, nextEnd);
  };

  const markEndAtCurrent = () => {
    if (duration <= 0) return;
    const nextStart = range[0] < current - 0.1 ? range[0] : Math.max(0, current - 12);
    updateRange(nextStart, current);
  };

  const [loopSelection, setLoopSelection] = useState(false);

  useEffect(() => {
    if (!selected || duration <= 0) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (event.code === "Space") {
        const el = mediaRef.current;
        if (!el) return;
        event.preventDefault();
        if (el.paused) {
          void el.play().catch(() => undefined);
        } else {
          el.pause();
        }
      } else if (key === "i") {
        event.preventDefault();
        markStartAtCurrent();
      } else if (key === "o") {
        event.preventDefault();
        markEndAtCurrent();
      } else if (key === "l") {
        event.preventDefault();
        setLoopSelection((cur) => {
          const next = !cur;
          const el = mediaRef.current;
          if (next && el) {
            el.currentTime = range[0];
            previewEndRef.current = range[1];
            void el.play().catch(() => undefined);
          } else {
            previewEndRef.current = null;
          }
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [current, duration, range, selected]);

  const pickClipFromCurrent = (lengthSeconds: number) => {
    if (duration <= 0) return;
    const start = clamp(current, 0, Math.max(0, duration - 0.1));
    const end = clamp(start + lengthSeconds, Math.min(duration, start + 0.1), duration);
    updateRange(start, end);
  };

  const seekAndPlay = (value: number) => {
    stopComparePlayback();
    previewEndRef.current = null;
    if (mediaRef.current) {
      mediaRef.current.currentTime = clamp(value, 0, duration);
      void mediaRef.current.play().catch(() => undefined);
    }
  };

  const previewSelection = () => {
    stopComparePlayback();
    if (!mediaRef.current || selectedDuration <= 0) return;
    previewEndRef.current = range[1];
    mediaRef.current.currentTime = range[0];
    void mediaRef.current.play().catch(() => undefined);
  };

  const toggleCompareAudio = async (which: "raw" | "clean") => {
    if (!activeCleanPreview) return;
    if (comparePlaying === which && compareAudioRef.current) {
      stopComparePlayback();
      return;
    }
    stopComparePlayback();
    mediaRef.current?.pause();
    const url = which === "clean"
      ? resolveApiUrl(activeCleanPreview.clean.audio_url)
      : activeCleanPreview.rawPreviewUrl;
    if (!url) {
      setError("无法获取试听音频流，请重新提取预览。");
      return;
    }
    try {
      const player = new Audio(url);
      compareAudioRef.current = player;
      player.onended = () => setComparePlaying(null);
      player.onpause = () => {
        if (compareAudioRef.current === player) {
          setComparePlaying(null);
        }
      };
      setComparePlaying(which);
      await player.play();
    } catch (reason) {
      stopComparePlayback();
      setError(reason instanceof Error ? reason.message : "试听失败");
    }
  };

  const startAsr = async (format: "txt" | "srt") => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge || !selected) return;
    setPending(`asr:${format}`);
    setPendingDetail(null);
    setError(null);
    try {
      const staged = await bridge.stageTranscription(selected.id);
      if (!staged.success || !staged.data) throw new Error(staged.error ?? "无法准备本地转写媒体");
      const job = await createTranscriptionJob({
        input_id: staged.data.id,
        source_file_name: staged.data.fileName,
        backend: format === "srt" ? "qwen3" : "sensevoice",
        output_format: format,
        language: "zh"
      });
      setSelectedJobId(job.id);
      setJobs((items) => [job, ...items.filter((item) => item.id !== job.id)]);
      setMessage(format === "srt" ? "真实字幕时间轴已加入本地队列。" : "本地 ASR 文本识别已加入队列。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法创建识别任务");
    } finally {
      setPending(null);
    }
  };

  const exportTranscript = async (format: "txt" | "srt") => {
    if (!selectedJob || selectedJob.status !== "completed") return;
    setPending(`export:${format}`);
    setPendingDetail(null);
    setError(null);
    try {
      const content = await fetchTranscriptionExport(selectedJob.id, format);
      const defaultName = publishedExportName(selected?.title ?? selected?.itemTitle, format);
      const target = await window.desktopFiles?.saveTranscriptionExport(content, defaultName, format);
      setMessage(target ? `已导出 ${format.toUpperCase()} 文件。` : "已取消导出。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "导出失败");
    } finally {
      setPending(null);
    }
  };

  const extractAndMaybeClean = async (requireClean: boolean) => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge || !selected || selectedDuration < 0.1) {
      throw new Error("请先选择一个至少 0.1 秒的有效片段。");
    }
    const needsStereoForSeparation = requireClean && (cleanMode === "separate_vocals" || cleanMode === "separate_and_denoise");
    setPendingDetail("1/2 正在裁切所选片段…");
    const extracted = await bridge.extractHistorySample(selected.id, {
      startSeconds: range[0],
      endSeconds: range[1],
      sampleName: safeSampleName(saveTargetMode === "append" ? referenceClipName : sampleName),
      preserveStereo: needsStereoForSeparation,
      sampleRate: needsStereoForSeparation ? 44100 : 48000
    });
    if (!extracted.success || !extracted.data) {
      throw new Error(extracted.error ?? "无法提取本地片段");
    }
    if (!requireClean) {
      return {
        audioPath: extracted.data.audioPath,
        durationSeconds: extracted.data.durationSeconds,
        cleanResult: null as CleanSampleResult | null,
        rawPreviewUrl: extracted.data.previewUrl ?? null
      };
    }

    setPendingDetail(
      cleanMode === "separate_and_denoise"
        ? "2/2 正在分离背景音乐并降噪（首次加载模型可能需数秒）…"
        : cleanMode === "separate_vocals"
          ? "2/2 正在运行 MDX-Net 人声分离…"
          : "2/2 正在执行本地语音降噪…"
    );
    const cleaned = await cleanVocalSample({
      source_path: extracted.data.audioPath,
      mode: cleanMode,
      separation_model: needsStereoForSeparation ? separationQuality : null,
      enhancement_preset: "light",
      trim_silence: trimSilence
    });
    const prepared: PreparedCleanPreview = {
      signature: selectionSignature,
      rawAudioPath: extracted.data.audioPath,
      rawPreviewUrl: extracted.data.previewUrl ?? null,
      clean: cleaned
    };
    setCleanPreview(prepared);
    return {
      audioPath: cleaned.audio_path,
      durationSeconds: cleaned.duration_seconds,
      cleanResult: cleaned,
      rawPreviewUrl: extracted.data.previewUrl ?? null
    };
  };

  const previewCleanVocal = async () => {
    if (!selected || selectedDuration < 0.1) return;
    stopComparePlayback();
    setPending("clean-preview");
    setError(null);
    try {
      const outcome = await extractAndMaybeClean(true);
      const steps = outcome.cleanResult?.steps_applied.join(" · ") || cleanModeLabel(cleanMode);
      const warningText = outcome.cleanResult?.warnings.length ? `（提示：${outcome.cleanResult.warnings[0]}）` : "";
      setMessage(`干净人声已提取（${outcome.durationSeconds.toFixed(1)} 秒，${steps}），试听确认后可入库${warningText}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "提取干净人声失败");
    } finally {
      setPending(null);
      setPendingDetail(null);
    }
  };

  const createVoiceFromSelection = async () => {
    if (!selected || selectedDuration < 0.1) return;
    if (saveTargetMode === "append" && !targetVoiceId) {
      setError("请选择要追加参考片段的目标角色，或切换为「新建角色」。");
      return;
    }
    stopComparePlayback();
    setPending("extract-voice");
    setError(null);
    try {
      let finalAudioPath: string;
      let finalDurationSeconds: number;
      let usedCleanSteps: string[] = [];

      if (cleanEnabled && activeCleanPreview) {
        finalAudioPath = activeCleanPreview.clean.audio_path;
        finalDurationSeconds = activeCleanPreview.clean.duration_seconds;
        usedCleanSteps = activeCleanPreview.clean.steps_applied;
      } else {
        const outcome = await extractAndMaybeClean(cleanEnabled);
        finalAudioPath = outcome.audioPath;
        finalDurationSeconds = outcome.durationSeconds;
        usedCleanSteps = outcome.cleanResult?.steps_applied ?? [];
      }

      setPendingDetail("正在写入音色库并启动参考文本识别…");
      const finalRoleName = safeSampleName(sampleName);
      const finalClipName = safeSampleName(referenceClipName || `${finalRoleName} 片段`);
      const voiceName = await onCreateVoiceFromSample({
        audioPath: finalAudioPath,
        name: finalRoleName,
        durationSeconds: finalDurationSeconds,
        targetVoiceId: saveTargetMode === "append" ? targetVoiceId : null,
        referenceName: saveTargetMode === "append"
          ? (cleanEnabled ? `${finalClipName}（干净人声）` : finalClipName)
          : (cleanEnabled ? "主参考（干净人声）" : "主参考"),
        sourceType: selected.source === "local" ? "local_import" : "bilibili",
        cleanedMode: cleanEnabled ? cleanMode : null
      });
      const cleanNote = cleanEnabled
        ? `（已净化：${usedCleanSteps.join(" / ") || cleanModeLabel(cleanMode)}）`
        : "";
      setMessage(
        saveTargetMode === "append"
          ? `已将 ${finalDurationSeconds.toFixed(1)} 秒片段追加到角色「${voiceName}」${cleanNote}，后台正在自动识别参考文本。`
          : `已将 ${finalDurationSeconds.toFixed(1)} 秒片段入库为新角色「${voiceName}」${cleanNote}，后台正在自动识别参考文本。`
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法创建音色参考");
    } finally {
      setPending(null);
      setPendingDetail(null);
    }
  };

  const removeHistory = async (entry: BilibiliMediaHistoryEntry) => {
    const bridge = window.desktopBilibiliSampler;
    if (!bridge) return;
    setPending(`remove:${entry.id}`);
    setError(null);
    try {
      const result = await bridge.removeHistory(entry.id);
      if (!result.success) throw new Error(result.error ?? "无法移除下载记录");
      setHistory((items) => items.filter((item) => item.id !== entry.id));
      if (entry.id === selected?.id) {
        stopComparePlayback();
        setSelected(null);
        setSelectedJobId(null);
        setCleanPreview(null);
      }
      setMessage("已移除媒体记录；本机原始文件保持不变。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法移除媒体记录");
    } finally {
      setPending(null);
    }
  };

  useEffect(() => {
    void refresh(true).catch((reason) => setError(reason instanceof Error ? reason.message : "读取媒体记录失败"));
  }, []);

  useEffect(() => {
    const hasRunningJob = jobs.some((job) => job.status === "queued" || job.status === "running");
    if (!hasRunningJob) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void refresh(true).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [jobs]);

  useEffect(() => {
    setSelected((currentSelected) => (currentSelected && history.some((entry) => entry.id === currentSelected.id && entry.exists) ? currentSelected : null));
    setSelectedJobId((currentId) => (currentId && jobs.some((job) => job.id === currentId) ? currentId : null));
  }, [history, jobs]);

  useEffect(() => {
    if (!selected && history[0]?.exists) {
      void openHistory(history[0]);
    }
  }, [history, selected]);

  const separationAvailable = Boolean(cleanCaps?.separation_ready);
  const hasMdx23c = Boolean(cleanCaps?.separation_models.includes("mdx23c-instvoc-hq"));
  const hasMdxVocals = Boolean(cleanCaps?.separation_models.includes("mdx-vocals"));

  return (
    <div className="mediaSamplerOverlay" role="region" aria-label="媒体取样工作台">
      <section className={downloaderOpen ? "mediaSamplerWorkspace withDownloader" : "mediaSamplerWorkspace"}>
        <header className="mediaSamplerHeader">
          <div className="mediaSamplerHeading">
            <span className="mediaSamplerHeadingIcon">
              <Film size={20} strokeWidth={1.9} />
            </span>
            <span>
              <strong>媒体取样</strong>
              <small>B 站 / 本地媒体采样与人声提取</small>
            </span>
          </div>
          <div>
            <button type="button" disabled={Boolean(pending)} onClick={() => void importLocalMedia()}>
              {pending === "import-local" ? <Loader2 className="spin" size={15} /> : <Upload size={15} />}导入本地媒体
            </button>
            <button type="button" onClick={() => setDownloaderOpen((open) => !open)}>
              <Sparkles size={16} />从 B 站下载
            </button>
          </div>
        </header>

        {downloaderOpen && (
          <BilibiliDownloadPanel
            onClose={() => setDownloaderOpen(false)}
            onDownloaded={async () => {
              await refresh(false);
              const entries = await window.desktopBilibiliSampler?.listHistory();
              if (entries?.success && entries.data?.[0]) await openHistory(entries.data[0]);
              setDownloaderOpen(false);
            }}
          />
        )}

        <main className="mediaSamplerGrid">
          <section className="mediaSamplerPreview">
            <div className="mediaSamplerSectionTitle">
              <span>
                {isAudioOnly ? <FileAudio size={16} /> : <Play size={16} />}当前媒体
              </span>
              {selected && <small>{selected.title ?? selected.itemTitle ?? "本地媒体"}</small>}
            </div>
            {selected ? (
              <>
                {isAudioOnly ? (
                  <div className="mediaSamplerAudioStage">
                    <div className="mediaSamplerAudioBadge">
                      <Volume2 size={28} strokeWidth={1.8} />
                    </div>
                    <strong>{selected.title ?? "本地音频"}</strong>
                    <span>{formatClock(current)} / {formatClock(duration)}</span>
                    <audio
                      ref={(node) => { mediaRef.current = node; }}
                      controls
                      preload="metadata"
                      src={selected.previewUrl}
                      onLoadedMetadata={(event) => {
                        const value = event.currentTarget.duration;
                        setDuration(value);
                        setRange([0, Math.min(value, value > 25 ? 15 : value)]);
                      }}
                      onTimeUpdate={(event) => {
                        const next = event.currentTarget.currentTime;
                        setCurrent(next);
                        if (loopSelection && range[1] > range[0] && next >= range[1]) {
                          event.currentTarget.currentTime = range[0];
                          return;
                        }
                        if (previewEndRef.current !== null && next >= previewEndRef.current) {
                          event.currentTarget.pause();
                          previewEndRef.current = null;
                        }
                      }}
                    />
                  </div>
                ) : (
                  <video
                    ref={(node) => { mediaRef.current = node; }}
                    controls
                    preload="metadata"
                    src={selected.previewUrl}
                    onLoadedMetadata={(event) => {
                      const value = event.currentTarget.duration;
                      setDuration(value);
                      setRange([0, Math.min(value, value > 25 ? 15 : value)]);
                    }}
                    onTimeUpdate={(event) => {
                      const next = event.currentTarget.currentTime;
                      setCurrent(next);
                      if (previewEndRef.current !== null && next >= previewEndRef.current) {
                        event.currentTarget.pause();
                        previewEndRef.current = null;
                      }
                    }}
                  />
                )}
                <WaveformEditor
                  source={selected.previewUrl}
                  duration={duration}
                  start={range[0]}
                  end={range[1]}
                  current={current}
                  onSeek={seekAndPlay}
                  onChange={updateRange}
                />
                <div className="mediaSamplerQuickMarks">
                  <div className="mediaSamplerQuickMarkButtons">
                    <button type="button" disabled={duration <= 0 || Boolean(pending)} onClick={markStartAtCurrent} title="把当前播放位置设为选区起点（快捷键 I）">
                      设为起点 [I] ({formatClock(current)})
                    </button>
                    <button type="button" disabled={duration <= 0 || Boolean(pending)} onClick={markEndAtCurrent} title="把当前播放位置设为选区终点（快捷键 O）">
                      设为终点 [O]
                    </button>
                    <button
                      type="button"
                      className={loopSelection ? "primary" : undefined}
                      disabled={duration <= 0 || Boolean(pending)}
                      onClick={() => {
                        const next = !loopSelection;
                        setLoopSelection(next);
                        const el = mediaRef.current;
                        if (next && el) {
                          el.currentTime = range[0];
                          void el.play().catch(() => undefined);
                        }
                      }}
                      title="循环试听当前选区（快捷键 L；空格播停）"
                    >
                      {loopSelection ? "循环中 [L]" : "循环选区 [L]"}
                    </button>
                    <button type="button" disabled={duration <= 0 || Boolean(pending)} onClick={() => pickClipFromCurrent(10)} title="从当前播放位置起截取 10 秒">
                      取 10 秒
                    </button>
                    <button type="button" disabled={duration <= 0 || Boolean(pending)} onClick={() => pickClipFromCurrent(15)} title="从当前播放位置起截取 15 秒">
                      取 15 秒
                    </button>
                  </div>
                  <span className="mediaSamplerSelectionClock">
                    {formatClock(range[0])} – {formatClock(range[1])}（{selectedDuration.toFixed(1)}s）
                  </span>
                </div>
                <div className={`mediaSamplerWaveformNote${durationRecommendation ? ` tone-${durationRecommendation.tone}` : ""}`}>
                  <Sparkles size={15} />
                  <span>
                    {durationRecommendation
                      ? durationRecommendation.text
                      : `选区 ${range[0].toFixed(1)}–${range[1].toFixed(1)} 秒（${selectedDuration.toFixed(1)} 秒）`}
                  </span>
                </div>
              </>
            ) : (
              <div className="mediaSamplerEmpty">
                <History size={32} />
                <strong>暂无载入媒体</strong>
                <span>从 B 站下载或导入本地音视频开始采样</span>
                <div className="mediaSamplerEmptyActions">
                  <button type="button" className="primary" onClick={() => setDownloaderOpen(true)}>
                    <Download size={15} />从 B 站下载
                  </button>
                  <button type="button" onClick={() => void importLocalMedia()}>
                    <Upload size={15} />导入本地媒体
                  </button>
                </div>
              </div>
            )}
          </section>

          <aside className="mediaSamplerSide">
            <section className="mediaSamplerClip">
              <div className="mediaSamplerSectionTitle">
                <span>
                  <Scissors size={16} />已选片段入库
                </span>
                {selected && <small>{selectedDuration.toFixed(1)} 秒</small>}
              </div>
              {selected ? (
                <>
                  <div className="mediaSamplerRangeFields">
                    <label>
                      开始（秒或 mm:ss）
                      <input
                        disabled={Boolean(pending)}
                        value={startDraft}
                        onChange={(event) => setStartDraft(event.target.value)}
                        onBlur={commitStartDraft}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitStartDraft();
                        }}
                      />
                    </label>
                    <label>
                      结束（秒或 mm:ss）
                      <input
                        disabled={Boolean(pending)}
                        value={endDraft}
                        onChange={(event) => setEndDraft(event.target.value)}
                        onBlur={commitEndDraft}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitEndDraft();
                        }}
                      />
                    </label>
                  </div>

                  {existingVoices.length > 0 && (
                    <div className="mediaSamplerSaveModeTabs" role="tablist" aria-label="入库方式">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={saveTargetMode === "create"}
                        className={saveTargetMode === "create" ? "active" : ""}
                        disabled={Boolean(pending)}
                        onClick={() => setSaveTargetMode("create")}
                      >
                        新建角色
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={saveTargetMode === "append"}
                        className={saveTargetMode === "append" ? "active" : ""}
                        disabled={Boolean(pending)}
                        onClick={() => setSaveTargetMode("append")}
                      >
                        追加到已有角色
                      </button>
                    </div>
                  )}

                  {saveTargetMode === "create" ? (
                    <label className="mediaSamplerSampleName">
                      音色角色名称
                      <input disabled={Boolean(pending)} value={sampleName} maxLength={80} onChange={(event) => setSampleName(event.target.value)} />
                    </label>
                  ) : (
                    <div className="mediaSamplerAppendFields">
                      <label className="mediaSamplerSampleName">
                        目标角色
                        <select disabled={Boolean(pending)} value={targetVoiceId} onChange={(event) => setTargetVoiceId(event.target.value)}>
                          {existingVoices.map((voice) => (
                            <option key={voice.id} value={voice.id}>
                              {voice.name}（{voice.referenceCount} 条片段）
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="mediaSamplerSampleName">
                        新片段名称
                        <input disabled={Boolean(pending)} value={referenceClipName} maxLength={80} onChange={(event) => setReferenceClipName(event.target.value)} />
                      </label>
                    </div>
                  )}

                  {/* 可选的干净人声提取模块 */}
                  <div className={cleanEnabled ? "mediaSamplerVocalCleanCard active" : "mediaSamplerVocalCleanCard"}>
                    <label className="mediaSamplerCleanToggle">
                      <input
                        type="checkbox"
                        checked={cleanEnabled}
                        disabled={Boolean(pending)}
                        onChange={(event) => {
                          setCleanEnabled(event.target.checked);
                          if (!event.target.checked) stopComparePlayback();
                        }}
                      />
                      <span className="mediaSamplerCleanToggleCopy">
                        <strong>
                          <Wand2 size={14} />提取干净人声
                        </strong>
                        <small>去除背景音乐或环境底噪</small>
                      </span>
                    </label>

                    {cleanEnabled && (
                      <div className="mediaSamplerCleanOptions">
                        <label className="mediaSamplerSampleName">
                          净化模式
                          <select
                            disabled={Boolean(pending)}
                            value={cleanMode}
                            onChange={(event) => {
                              stopComparePlayback();
                              setCleanMode(event.target.value as VocalCleanMode);
                            }}
                          >
                            <option value="separate_and_denoise" disabled={!separationAvailable}>
                              去 BGM + 降噪（推荐）{!separationAvailable ? " [未装分轨模型]" : ""}
                            </option>
                            <option value="separate_vocals" disabled={!separationAvailable}>
                              仅去 BGM（MDX-Net 分离人声）{!separationAvailable ? " [未装分轨模型]" : ""}
                            </option>
                            <option value="denoise">
                              仅轻量降噪（{cleanCaps?.native_deepfilter_ready ? "DeepFilterNet3" : cleanCaps?.enhancement_ready ? "本地降噪" : "FFmpeg 回退"}）
                            </option>
                            <option value="ffmpeg_basic">基础语音滤镜（FFmpeg 离线）</option>
                          </select>
                        </label>

                        {(cleanMode === "separate_vocals" || cleanMode === "separate_and_denoise") && hasMdxVocals && hasMdx23c && (
                          <label className="mediaSamplerSampleName">
                            人声分离引擎
                            <select
                              disabled={Boolean(pending)}
                              value={separationQuality}
                              onChange={(event) => {
                                stopComparePlayback();
                                setSeparationQuality(event.target.value as "mdx-vocals" | "mdx23c-instvoc-hq");
                              }}
                            >
                              <option value="mdx-vocals">UVR-MDX-NET Vocals FT（快速干声）</option>
                              <option value="mdx23c-instvoc-hq">MDX23C-InstVoc HQ（复杂混音更干净）</option>
                            </select>
                          </label>
                        )}

                        <label className="mediaSamplerSubCheckbox">
                          <input
                            type="checkbox"
                            checked={trimSilence}
                            disabled={Boolean(pending)}
                            onChange={(event) => {
                              stopComparePlayback();
                              setTrimSilence(event.target.checked);
                            }}
                          />
                          <span>自动裁剪首尾静音空白</span>
                        </label>

                        <p className="mediaSamplerCleanHint">{cleanModeHint(cleanMode, cleanCaps)}</p>
                        {!separationAvailable && onOpenToolSettings && (
                          <button type="button" className="mediaSamplerInstallToolLink" onClick={onOpenToolSettings}>
                            <Download size={13} />去语音工具一键安装人声分轨模型（解锁去 BGM）
                          </button>
                        )}

                        <button
                          type="button"
                          className="mediaSamplerPreviewCleanBtn"
                          disabled={Boolean(pending) || selectedDuration < 0.1}
                          onClick={() => void previewCleanVocal()}
                        >
                          {pending === "clean-preview" ? <Loader2 className="spin" size={14} /> : <Wand2 size={14} />}
                          <span>{activeCleanPreview ? "重新提取预览" : "提取并试听对比"}</span>
                        </button>

                        {activeCleanPreview && (
                          <div className="mediaSamplerCompareBox">
                            <div className="mediaSamplerCompareHeading">
                              <span>
                                <CheckCircle2 size={14} />干净人声就绪（{activeCleanPreview.clean.duration_seconds.toFixed(1)}s）
                              </span>
                              <small>{activeCleanPreview.clean.steps_applied.join(" · ")}</small>
                            </div>
                            <div className="mediaSamplerCompareActions">
                              <button
                                type="button"
                                className={comparePlaying === "raw" ? "active" : ""}
                                disabled={!activeCleanPreview.rawPreviewUrl}
                                onClick={() => void toggleCompareAudio("raw")}
                              >
                                {comparePlaying === "raw" ? <Pause size={13} /> : <Play size={13} />}试听原声
                              </button>
                              <button
                                type="button"
                                className={comparePlaying === "clean" ? "active" : ""}
                                onClick={() => void toggleCompareAudio("clean")}
                              >
                                {comparePlaying === "clean" ? <Pause size={13} /> : <Play size={13} />}试听干净人声
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {pendingDetail && (
                    <div className="mediaSamplerPendingNote" role="status" aria-live="polite">
                      <Loader2 className="spin" size={14} />
                      <span>{pendingDetail}</span>
                    </div>
                  )}

                  <div className="mediaSamplerActions">
                    <button type="button" disabled={Boolean(pending) || selectedDuration < 0.1} onClick={previewSelection}>
                      <Play size={15} />试听选区
                    </button>
                    {onSaveSelectionToBgmLibrary && (
                      <button type="button" disabled={Boolean(pending) || selectedDuration < 0.1} onClick={() => void saveSelectionToBgmLibrary()}>
                        {pending === "save-bgm" ? <Loader2 className="spin" size={15} /> : <Music size={15} />}存入配乐库
                      </button>
                    )}
                    <button
                      className="primary"
                      type="button"
                      disabled={Boolean(pending) || selectedDuration < 0.1 || (saveTargetMode === "append" && !targetVoiceId)}
                      onClick={() => void createVoiceFromSelection()}
                    >
                      {pending === "extract-voice" ? <Loader2 className="spin" size={15} /> : cleanEnabled ? <Wand2 size={15} /> : <Scissors size={15} />}
                      {cleanEnabled
                        ? (activeCleanPreview ? "入库干净人声" : "净化并入库")
                        : "提取并入库"}
                    </button>
                  </div>
                  {(onSendToSeparation || onSendToEnhancement || onSendToTranscription) && selected?.previewUrl && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "8px" }}>
                      {onSendToSeparation && (
                        <button
                          type="button"
                          disabled={Boolean(pending)}
                          onClick={() => onSendToSeparation({ fileName: `${safeSampleName(selected.title)}.wav`, audioUrl: selected.previewUrl })}
                        >
                          <Waves size={14} />送去音频分轨
                        </button>
                      )}
                      {onSendToEnhancement && (
                        <button
                          type="button"
                          disabled={Boolean(pending)}
                          onClick={() => onSendToEnhancement({ fileName: `${safeSampleName(selected.title)}.wav`, audioUrl: selected.previewUrl })}
                        >
                          <Sparkles size={14} />送去语音增强
                        </button>
                      )}
                      {onSendToTranscription && (
                        <button
                          type="button"
                          disabled={Boolean(pending)}
                          onClick={() => onSendToTranscription({ fileName: `${safeSampleName(selected.title)}.wav`, audioUrl: selected.previewUrl })}
                        >
                          <FileText size={14} />在转写工作台打开
                        </button>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <p>请先载入媒体</p>
              )}
            </section>

            <section className="mediaSamplerHistorySection">
              <div className="mediaSamplerSectionTitle">
                <span>
                  <History size={16} />媒体历史
                </span>
                <button className="icon" type="button" title="刷新历史" aria-label="刷新媒体历史" disabled={Boolean(pending)} onClick={() => void refresh(true)}>
                  <RefreshCw size={15} />
                </button>
              </div>
              <div className="mediaSamplerHistory">
                {history.map((entry) => (
                  <article key={entry.id} className={entry.id === selected?.id ? "active" : ""}>
                    <button
                      type="button"
                      className="mediaSamplerHistoryOpen"
                      aria-pressed={entry.id === selected?.id}
                      disabled={Boolean(pending) || !entry.exists}
                      onClick={() => void openHistory(entry)}
                    >
                      <span>
                        <strong title={entry.title ?? entry.itemTitle ?? "B 站视频"}>{entry.title ?? entry.itemTitle ?? "B 站视频"}</strong>
                        <small>
                          {entry.source === "local" ? (entry.itemTitle || "本地媒体") : entry.videoQuality?.label ?? "MP4"} · {formatBytes(entry.fileSizeBytes)} · {formatDate(entry.downloadedAt)}
                        </small>
                      </span>
                      {pending === `open:${entry.id}` && <Loader2 className="spin" size={14} />}
                    </button>
                    <div className="mediaSamplerHistoryBtns">
                      {entry.exists && (
                        <button
                          className="mediaSamplerHistoryAction"
                          type="button"
                          title="在资源管理器中显示文件"
                          aria-label={`定位文件 ${entry.title ?? entry.itemTitle ?? "媒体"}`}
                          disabled={Boolean(pending)}
                          onClick={() => void revealHistory(entry)}
                        >
                          <FolderOpen size={14} />
                        </button>
                      )}
                      <button
                        className="mediaSamplerHistoryDelete"
                        type="button"
                        title="移除记录（不删除本机文件）"
                        aria-label={`移除记录 ${entry.title ?? entry.itemTitle ?? "媒体"}`}
                        disabled={Boolean(pending)}
                        onClick={() => void removeHistory(entry)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </article>
                ))}
                {!history.length && <p>暂无记录</p>}
              </div>
            </section>

            <section className="mediaSamplerAsr">
              <div className="mediaSamplerSectionTitle">
                <span>
                  <FileText size={16} />识别与字幕
                </span>
              </div>
              {selected ? (
                <>
                  <div className="mediaSamplerActions">
                    <button type="button" disabled={Boolean(pending)} onClick={() => void startAsr("txt")}>
                      {pending === "asr:txt" ? <Loader2 className="spin" size={15} /> : <FileText size={15} />}识别文字
                    </button>
                    <button className="primary" type="button" disabled={Boolean(pending)} onClick={() => void startAsr("srt")}>
                      {pending === "asr:srt" ? <Loader2 className="spin" size={15} /> : <Clock3 size={15} />}生成 SRT
                    </button>
                  </div>
                  {selectedJob && (
                    <article className="mediaSamplerTranscript" role={selectedJob.status === "failed" ? "alert" : "status"} aria-live={selectedJob.status === "failed" ? "assertive" : "polite"}>
                      <small>{selectedJob.status === "running" ? "本地识别中…" : selectedJob.status === "completed" ? "识别完成" : selectedJob.status === "failed" ? "识别失败" : "等待识别"}</small>
                      <p>{selectedJob.error ?? selectedJob.text ?? "暂无识别文本"}</p>
                      {selectedJob.status === "completed" && (
                        <div className="mediaSamplerExports">
                          <button type="button" onClick={() => void exportTranscript("txt")} disabled={Boolean(pending)}>
                            <Download size={13} />TXT
                          </button>
                          {selectedJob.output_format === "srt" && (
                            <button type="button" onClick={() => void exportTranscript("srt")} disabled={Boolean(pending)}>
                              <Download size={13} />SRT
                            </button>
                          )}
                        </div>
                      )}
                    </article>
                  )}
                </>
              ) : (
                <p>请先载入媒体</p>
              )}
            </section>
          </aside>
        </main>

        {(message || error) && (
          <footer role={error ? "alert" : "status"} aria-live={error ? "assertive" : "polite"} className={error ? "error" : ""}>
            {error ?? message}
          </footer>
        )}
      </section>
    </div>
  );
}
