import {
  AlertCircle,
  ArrowUpDown,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Copy,
  Download,
  FileText,
  Film,
  FolderOpen,
  Gauge,
  Layers,
  Library,
  Loader2,
  Music,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  Wand2,
  Waves,
  X
} from "lucide-react";
import { type Dispatch, type RefObject, type SetStateAction, useEffect, useMemo, useState } from "react";

import { renameAudioAsset } from "../api";
import type {
  AppTheme,
  GlobalBgmMixTarget,
  PrimaryWorkspace,
  TaskCenterResult,
  WaveformStatus,
  WorkspaceAudioHandoff
} from "../app-types";
import type { AudioAsset, DoubaoPrefetchTaskSummary } from "../types";
import {
  displayTaskTitle,
  ebookChapterStatusLabel,
  formatAssetSize,
  formatDuration,
  formatHistoryTime,
  modelIdentifierLabel,
  resolveTaskResultUrl,
  taskResultContextLabel,
  taskResultIcon,
  taskResultKindLabel,
  taskResultRelationLabel,
  taskSourceLabel
} from "../utils/app-helpers";
import { AudioWaveform, decodeWaveformPeaks } from "./AudioWaveform";

export type AssetResultDateGroup = {
  key: string;
  label: string;
  results: TaskCenterResult[];
};

export type AssetSortMode = "newest" | "oldest" | "size_desc" | "duration_desc" | "name_asc";

export type AssetCenterWorkspaceProps = {
  theme: AppTheme;
  selectedTaskResult: TaskCenterResult | null;
  setSelectedTaskResultId: (id: string | null) => void;
  taskCenterResults: TaskCenterResult[];
  visibleTaskCenterResults: TaskCenterResult[];
  visibleTaskCenterResultGroups: AssetResultDateGroup[];
  orphanTaskResultCount: number;
  taskResultSources: Array<{ source: string; count: number }>;

  taskCenterSearch: string;
  setTaskCenterSearch: (value: string) => void;
  taskCenterResultFilter: string;
  setTaskCenterResultFilter: (value: string) => void;
  taskCenterSourceFilter: string;
  setTaskCenterSourceFilter: (value: string) => void;
  assetFiltersOpen: boolean;
  setAssetFiltersOpen: Dispatch<SetStateAction<boolean>>;

  selectedTaskResultIds: string[];
  setSelectedTaskResultIds: Dispatch<SetStateAction<string[]>>;
  selectedTaskResults: TaskCenterResult[];
  allVisibleTaskResultsSelected: boolean;
  toggleAllVisibleTaskResults: () => void;
  toggleTaskResultSelection: (id: string) => void;
  collapsedResultDateGroups: Set<string>;
  setCollapsedResultDateGroups: Dispatch<SetStateAction<Set<string>>>;

  taskCenterAction: string | null;
  taskCenterRefreshing: boolean;
  audioLibraryLoading: boolean;
  taskCenterError: string | null;
  taskCenterMessage: string | null;
  activeTaskCount: number;
  failedTaskCount: number;

  assetCenterPlayingId: string | null;
  setAssetCenterPlayingId: Dispatch<SetStateAction<string | null>>;
  assetCenterAudioError: string | null;
  setAssetCenterAudioError: (error: string | null) => void;
  assetCenterAudioRef: RefObject<HTMLAudioElement>;
  assetListPanelRef: RefObject<HTMLElement>;
  assetInspectorRef: RefObject<HTMLElement>;
  ebookInspectorSegmentsRef: RefObject<HTMLDivElement>;

  ebookInspectorLoading: boolean;
  ebookInspectorError: string | null;
  ebookInspectorSummary: DoubaoPrefetchTaskSummary | null;
  selectedEbookChapter: DoubaoPrefetchTaskSummary["chapters"][number] | null;
  setEbookInspectorChapterId: (id: string) => void;

  refreshTaskCenter: () => Promise<void>;
  openTaskCenterDrawer: () => void;
  selectWorkspace: (workspace: PrimaryWorkspace) => void;
  onBatchDownloadTaskResults: () => Promise<void>;
  onBatchDeleteTaskResults: () => Promise<void>;
  onToggleAssetResultPlayback: (result: TaskCenterResult) => Promise<void>;
  onRevealTaskResult: (result: TaskCenterResult) => Promise<void>;
  onOpenTaskResult: (result: TaskCenterResult) => Promise<void>;
  onOpenEbookDirectory: (path: string | undefined, label: string) => Promise<void>;
  onCopyTaskResultText: (result: TaskCenterResult) => Promise<void>;
  onAddAudioAssetToVoiceLibrary: (asset: AudioAsset) => void;
  onDeleteTaskResult: (result: TaskCenterResult) => Promise<void>;
  openGlobalBgmMix: (target: GlobalBgmMixTarget) => void;
  handoffToWorkspace: (
    workspace: "enhancement" | "separation" | "transcription",
    payload: Omit<WorkspaceAudioHandoff, "nonce">
  ) => void;
  handoffTextToWorkspace: (workspace: "creation" | "doubao" | "batch", text: string) => void;
};

const ASSET_WAVEFORM_MAX_BYTES = 40 * 1024 * 1024;

export function AssetCenterWorkspace(props: AssetCenterWorkspaceProps) {
  const {
    theme,
    selectedTaskResult,
    setSelectedTaskResultId,
    taskCenterResults,
    visibleTaskCenterResults,
    visibleTaskCenterResultGroups,
    orphanTaskResultCount,
    taskResultSources,
    taskCenterSearch,
    setTaskCenterSearch,
    taskCenterResultFilter,
    setTaskCenterResultFilter,
    taskCenterSourceFilter,
    setTaskCenterSourceFilter,
    assetFiltersOpen,
    setAssetFiltersOpen,
    selectedTaskResultIds,
    setSelectedTaskResultIds,
    selectedTaskResults,
    allVisibleTaskResultsSelected,
    toggleAllVisibleTaskResults,
    toggleTaskResultSelection,
    collapsedResultDateGroups,
    setCollapsedResultDateGroups,
    taskCenterAction,
    taskCenterRefreshing,
    audioLibraryLoading,
    taskCenterError,
    taskCenterMessage,
    activeTaskCount,
    failedTaskCount,
    assetCenterPlayingId,
    setAssetCenterPlayingId,
    assetCenterAudioError,
    setAssetCenterAudioError,
    assetCenterAudioRef,
    assetListPanelRef,
    assetInspectorRef,
    ebookInspectorSegmentsRef,
    ebookInspectorLoading,
    ebookInspectorError,
    ebookInspectorSummary,
    selectedEbookChapter,
    setEbookInspectorChapterId,
    refreshTaskCenter,
    openTaskCenterDrawer,
    selectWorkspace,
    onBatchDownloadTaskResults,
    onBatchDeleteTaskResults,
    onToggleAssetResultPlayback,
    onRevealTaskResult,
    onOpenTaskResult,
    onOpenEbookDirectory,
    onCopyTaskResultText,
    onAddAudioAssetToVoiceLibrary,
    onDeleteTaskResult,
    openGlobalBgmMix,
    handoffToWorkspace,
    handoffTextToWorkspace
  } = props;

  const [sortMode, setSortMode] = useState<AssetSortMode>("newest");
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([]);
  const [waveformStatus, setWaveformStatus] = useState<WaveformStatus>("idle");
  const [audioProgressRatio, setAudioProgressRatio] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);

  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [localFeedback, setLocalFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const selected = selectedTaskResult;
  const selectedIsAudio = selected ? ["audio", "enhancement", "separation"].includes(selected.kind) : false;
  const selectedIsVideo = selected?.kind === "video";
  const assetFiltersActive = Boolean(
    taskCenterSearch || taskCenterResultFilter !== "all" || taskCenterSourceFilter !== "all"
  );

  // Reset rename editor & local feedback when selection changes
  useEffect(() => {
    setRenaming(false);
    setRenameDraft(selected?.file_name ?? "");
    setLocalFeedback(null);
    setAudioProgressRatio(0);
    setAudioDuration(selected?.duration_seconds ?? 0);
  }, [selected?.id, selected?.file_name, selected?.duration_seconds]);

  // Decode real waveform peaks for the selected audio asset
  useEffect(() => {
    if (!selected || !selectedIsAudio || !selected.url || !selected.exists) {
      setWaveformPeaks([]);
      setWaveformStatus("idle");
      return;
    }
    if (selected.size_bytes && selected.size_bytes > ASSET_WAVEFORM_MAX_BYTES) {
      setWaveformPeaks([]);
      setWaveformStatus("unavailable");
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setWaveformStatus("loading");
    setWaveformPeaks([]);

    void (async () => {
      try {
        const resolvedUrl = resolveTaskResultUrl(selected.url!);
        const response = await fetch(resolvedUrl, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const contentLen = Number(response.headers.get("content-length") || "0");
        if (contentLen > ASSET_WAVEFORM_MAX_BYTES) {
          if (!cancelled) setWaveformStatus("unavailable");
          return;
        }
        const buffer = await response.arrayBuffer();
        if (cancelled) return;
        const peaks = await decodeWaveformPeaks(buffer, ASSET_WAVEFORM_MAX_BYTES);
        if (cancelled) return;
        setWaveformPeaks(peaks);
        setWaveformStatus(peaks.length > 0 ? "ready" : "unavailable");
      } catch {
        if (!cancelled) {
          setWaveformPeaks([]);
          setWaveformStatus("unavailable");
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selected?.id, selected?.url, selected?.exists, selected?.size_bytes, selectedIsAudio]);

  const sortedFlatResults = useMemo(() => {
    if (sortMode === "newest") return null;
    const items = [...visibleTaskCenterResults];
    if (sortMode === "oldest") {
      items.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    } else if (sortMode === "size_desc") {
      items.sort((a, b) => (b.size_bytes ?? 0) - (a.size_bytes ?? 0));
    } else if (sortMode === "duration_desc") {
      items.sort((a, b) => (b.duration_seconds ?? 0) - (a.duration_seconds ?? 0));
    } else if (sortMode === "name_asc") {
      items.sort((a, b) => a.file_name.localeCompare(b.file_name, "zh-CN"));
    }
    return items;
  }, [sortMode, visibleTaskCenterResults]);

  const typeFilters = [
    { id: "all", label: "全部成果", count: taskCenterResults.length, icon: <Library size={16} strokeWidth={1.9} /> },
    {
      id: "audio_family",
      label: "语音音频",
      count: taskCenterResults.filter((result) => ["audio", "enhancement", "separation"].includes(result.kind)).length,
      icon: <Volume2 size={16} strokeWidth={1.9} />
    },
    {
      id: "documents",
      label: "文字与字幕",
      count: taskCenterResults.filter((result) => ["transcript", "subtitle", "alignment"].includes(result.kind)).length,
      icon: <FileText size={16} strokeWidth={1.9} />
    },
    {
      id: "video",
      label: "视频素材",
      count: taskCenterResults.filter((result) => result.kind === "video").length,
      icon: <Film size={16} strokeWidth={1.9} />
    },
    {
      id: "ebook",
      label: "电子书",
      count: taskCenterResults.filter((result) => result.kind === "ebook").length,
      icon: <BookOpen size={16} strokeWidth={1.9} />
    },
    { id: "orphan", label: "本地输出文件", count: orphanTaskResultCount, icon: <FolderOpen size={16} strokeWidth={1.9} /> }
  ];

  function selectAssetResult(resultId: string) {
    setSelectedTaskResultId(resultId);
    if (window.matchMedia("(max-width: 640px)").matches) {
      window.setTimeout(() => {
        assetInspectorRef.current?.scrollIntoView({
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

  function handleSeekWaveform(ratio: number) {
    const audio = assetCenterAudioRef.current;
    if (!audio) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : audioDuration;
    if (dur <= 0) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    audio.currentTime = clamped * dur;
    setAudioProgressRatio(clamped);
  }

  async function handleConfirmRename() {
    if (!selected?.asset) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === selected.file_name) {
      setRenaming(false);
      return;
    }
    setRenameBusy(true);
    setLocalFeedback(null);
    try {
      const updated = await renameAudioAsset(selected.asset.asset_id, trimmed);
      setRenaming(false);
      setLocalFeedback({ tone: "ok", text: `已重命名为 ${updated.file_name}` });
      await refreshTaskCenter();
    } catch (err) {
      setLocalFeedback({ tone: "error", text: err instanceof Error ? err.message : "重命名失败。" });
    } finally {
      setRenameBusy(false);
    }
  }

  function renderResultRow(result: TaskCenterResult) {
    const selectedForBatch = selectedTaskResultIds.includes(result.id);
    const current = selected?.id === result.id;
    const opening = taskCenterAction === `open-result-${result.id}`;
    const downloading = taskCenterAction === `download-result-${result.id}`;
    const rowIsAudio = ["audio", "enhancement", "separation"].includes(result.kind) && Boolean(result.url) && result.exists;
    const rowPlaying = rowIsAudio && assetCenterPlayingId === result.id;
    const canOpen = Boolean(result.summary_only || result.file_path || result.url || result.bilibili_history_id);
    return (
      <article key={result.id} className={`assetCenterRow ${current ? "current" : ""} ${rowPlaying ? "playing" : ""} ${result.exists ? "" : "missing"} ${result.summary_only ? "summary" : ""}`}>
        <label className="assetRowCheckbox" title={result.summary_only ? "电子书章节汇总不可批量处理" : `选择 ${result.file_name}`}>
          <input
            type="checkbox"
            disabled={result.summary_only}
            checked={selectedForBatch}
            onChange={() => toggleTaskResultSelection(result.id)}
          />
          <span className="srOnly">选择 {result.file_name}</span>
        </label>
        <button className="assetCenterRowMain" type="button" onClick={() => selectAssetResult(result.id)}>
          <span className={`assetResultKindIcon kind-${result.kind}`}>{taskResultIcon(result.kind)}</span>
          <span>
            <strong title={result.file_name}>{result.file_name}</strong>
            <small>{taskResultContextLabel(result)}</small>
          </span>
        </button>
        <div className="assetCenterRowTags">
          <span className={`taskSourceTag source-${result.source}`}>{taskSourceLabel(result.source)}</span>
          <span className={`taskResultKindTag kind-${result.kind}`}>{taskResultKindLabel(result.kind)}</span>
          {result.relation === "orphan" && (
            <span className={`taskResultRelationTag relation-${result.relation}`}>{taskResultRelationLabel(result.relation)}</span>
          )}
        </div>
        <div className="assetCenterRowMeta">
          <span>{modelIdentifierLabel(result.model)}</span>
          <time>{formatHistoryTime(result.created_at)}</time>
        </div>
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
          <button
            type="button"
            className="assetRowOpenButton"
            title={result.summary_only ? "查看章节成果" : result.bilibili_history_id ? "打开媒体采样" : result.file_path ? "所在目录" : "导出文件"}
            aria-label={result.summary_only ? "查看章节成果" : result.bilibili_history_id ? "打开媒体采样" : result.file_path ? "所在目录" : "导出文件"}
            disabled={taskCenterAction !== null || !result.exists || !canOpen}
            onClick={() => void (result.file_path && rowIsAudio ? onRevealTaskResult(result) : onOpenTaskResult(result))}
          >
            {opening || downloading ? <Loader2 className="spin" size={15} /> : result.file_path || result.bilibili_history_id ? <FolderOpen size={15} strokeWidth={1.9} /> : <Download size={15} strokeWidth={1.9} />}
            <span className="srOnly">定位或导出成果</span>
          </button>
        </div>
      </article>
    );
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
          <button
            type="button"
            className={failedTaskCount > 0 ? "assetCenterQueueButton attention" : "assetCenterQueueButton"}
            title={activeTaskCount + failedTaskCount > 0 ? `${activeTaskCount} 项进行中，${failedTaskCount} 项失败` : "打开任务中心"}
            onClick={openTaskCenterDrawer}
          >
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

      {(taskCenterError || taskCenterMessage || localFeedback) && (
        <div
          role={taskCenterError || localFeedback?.tone === "error" ? "alert" : "status"}
          aria-live={taskCenterError || localFeedback?.tone === "error" ? "assertive" : "polite"}
          className={taskCenterError || localFeedback?.tone === "error" ? "assetCenterFeedback error" : "assetCenterFeedback"}
        >
          {taskCenterError || localFeedback?.tone === "error" ? <AlertCircle size={15} strokeWidth={1.9} /> : <CheckCircle2 size={15} strokeWidth={1.9} />}
          <span>{localFeedback?.text ?? taskCenterError ?? taskCenterMessage}</span>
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
                <button
                  type="button"
                  onClick={() => {
                    setTaskCenterSearch("");
                    setTaskCenterResultFilter("all");
                    setTaskCenterSourceFilter("all");
                  }}
                >
                  重置
                </button>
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
            <div>
              <strong>{assetFiltersActive ? "筛选结果" : "最近成果"}</strong>
              <span>{visibleTaskCenterResults.length} 项文件</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "12px", color: "var(--muted)" }}>
                <ArrowUpDown size={13} strokeWidth={1.9} />
                <select
                  aria-label="成果排序方式"
                  value={sortMode}
                  onChange={(event) => setSortMode(event.target.value as AssetSortMode)}
                  style={{
                    height: "26px",
                    borderRadius: "7px",
                    border: "1px solid var(--line)",
                    background: "var(--surface-control)",
                    color: "var(--text)",
                    fontSize: "12px",
                    padding: "0 6px"
                  }}
                >
                  <option value="newest">最新优先</option>
                  <option value="oldest">最早优先</option>
                  <option value="size_desc">体积最大</option>
                  <option value="duration_desc">时长最长</option>
                  <option value="name_asc">名称 A-Z</option>
                </select>
              </label>
              <label className="assetListSelectAll">
                <input type="checkbox" aria-label="全选当前成果" checked={allVisibleTaskResultsSelected} onChange={toggleAllVisibleTaskResults} />
                <span>全选</span>
              </label>
            </div>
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
              <div className="assetCenterEmpty">
                <Library size={26} strokeWidth={1.7} />
                <strong>{taskCenterResults.length === 0 ? "暂无成果" : "无匹配结果"}</strong>
                <span>{taskCenterResults.length === 0 ? "生成、转写或取样后的文件会保存在此" : "可调整筛选条件或关键词"}</span>
              </div>
            ) : sortedFlatResults ? (
              <section className="assetDateGroup">
                {sortedFlatResults.map((result) => renderResultRow(result))}
              </section>
            ) : (
              visibleTaskCenterResultGroups.map((group) => {
                const collapsed = collapsedResultDateGroups.has(group.key);
                return (
                  <section key={group.key} className={`assetDateGroup ${collapsed ? "collapsed" : ""}`}>
                    <button
                      className="assetDateGroupHeader"
                      type="button"
                      onClick={() =>
                        setCollapsedResultDateGroups((current) => {
                          const next = new Set(current);
                          if (next.has(group.key)) next.delete(group.key);
                          else next.add(group.key);
                          return next;
                        })
                      }
                      aria-expanded={!collapsed}
                    >
                      <ChevronDown size={16} strokeWidth={2} />
                      <strong>{group.label}</strong>
                      <span>{group.results.length} 项成果</span>
                    </button>
                    {!collapsed && group.results.map((result) => renderResultRow(result))}
                  </section>
                );
              })
            )}
          </div>
        </section>

        <aside ref={assetInspectorRef} className="assetCenterInspector" aria-label="成果详情">
          {selected ? (
            <>
              <header className="assetInspectorHeader">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <span className={`assetResultKindIcon kind-${selected.kind}`}>{taskResultIcon(selected.kind)}</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <span>{taskResultKindLabel(selected.kind)} · {taskSourceLabel(selected.source)}</span>
                    {renaming && selected.asset ? (
                      <div style={{ display: "flex", alignItems: "center", gap: "4px", marginTop: "3px" }}>
                        <input
                          type="text"
                          value={renameDraft}
                          disabled={renameBusy}
                          aria-label="新文件名"
                          autoFocus
                          onChange={(event) => setRenameDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              void handleConfirmRename();
                            } else if (event.key === "Escape") {
                              event.preventDefault();
                              setRenaming(false);
                              setRenameDraft(selected.file_name);
                            }
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            height: "26px",
                            fontSize: "12.5px",
                            padding: "0 7px",
                            borderRadius: "6px",
                            border: "1px solid var(--accent-border)",
                            background: "var(--surface-control)",
                            color: "var(--text)"
                          }}
                        />
                        <button
                          type="button"
                          className="pathPickButton"
                          style={{ height: "26px", padding: "0 7px" }}
                          disabled={renameBusy || !renameDraft.trim()}
                          onClick={() => void handleConfirmRename()}
                          title="保存重命名"
                        >
                          {renameBusy ? <Loader2 className="spin" size={13} /> : <Check size={13} />}
                        </button>
                        <button
                          type="button"
                          className="pathPickButton"
                          style={{ height: "26px", padding: "0 7px" }}
                          disabled={renameBusy}
                          onClick={() => {
                            setRenaming(false);
                            setRenameDraft(selected.file_name);
                          }}
                          title="取消重命名"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ) : (
                      <strong title={selected.file_name}>{selected.file_name}</strong>
                    )}
                  </div>
                </div>
                <div className="assetInspectorHeaderActions">
                  {selected.asset && selected.exists && !renaming && (
                    <button
                      type="button"
                      className="pathPickButton"
                      style={{ height: "28px", padding: "0 8px", fontSize: "12px" }}
                      title="重命名本地音频文件"
                      onClick={() => {
                        setRenameDraft(selected.file_name);
                        setRenaming(true);
                      }}
                    >
                      <Pencil size={13} strokeWidth={1.9} />
                      <span>重命名</span>
                    </button>
                  )}
                  <button type="button" className="assetInspectorBackButton" onClick={returnToAssetList}>
                    <ChevronLeft size={14} strokeWidth={1.9} />
                    <span>返回列表</span>
                  </button>
                  {selected.summary_only ? <em>章节汇总</em> : !selected.exists && <em>文件缺失</em>}
                </div>
              </header>
              <div className="assetInspectorPreview">
                {selected.summary_only ? (
                  <div className="ebookInspectorPreview">
                    {ebookInspectorLoading ? (
                      <div className="assetInspectorPreviewEmpty"><Loader2 className="spin" size={24} /><span>正在读取章节成果…</span></div>
                    ) : ebookInspectorError ? (
                      <div className="assetInspectorPreviewEmpty"><AlertCircle size={24} /><span>{ebookInspectorError}</span></div>
                    ) : ebookInspectorSummary ? (
                      <>
                        <div className="ebookInspectorBook">
                          <BookOpen size={22} strokeWidth={1.8} />
                          <div>
                            <strong>{ebookInspectorSummary.bookName}</strong>
                            <span>
                              {ebookInspectorSummary.chapters.length} 个章节 · 已生成{" "}
                              {ebookInspectorSummary.chapters.reduce((total, chapter) => total + chapter.segments.filter((segment) => segment.exists).length, 0)} 段音频
                            </span>
                          </div>
                        </div>
                        <div className="ebookInspectorChapterList" aria-label="电子书章节">
                          {ebookInspectorSummary.chapters.map((chapter) => (
                            <button
                              type="button"
                              key={chapter.chapterId}
                              className={chapter.chapterId === selectedEbookChapter?.chapterId ? "active" : ""}
                              onClick={() => setEbookInspectorChapterId(chapter.chapterId)}
                            >
                              <span>第 {chapter.chapterIndex + 1} 章</span>
                              <strong title={chapter.chapterTitle}>{chapter.chapterTitle}</strong>
                              <em>{chapter.segments.filter((segment) => segment.exists).length}/{chapter.segments.length || chapter.totalSegments || 0}</em>
                            </button>
                          ))}
                        </div>
                        {selectedEbookChapter ? (
                          <div className="ebookInspectorChapterDetail">
                            <header>
                              <div>
                                <strong>{selectedEbookChapter.chapterTitle}</strong>
                                <span>{ebookChapterStatusLabel(selectedEbookChapter.status)} · {selectedEbookChapter.segments.length} 段</span>
                              </div>
                              <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void onOpenEbookDirectory(selectedEbookChapter?.directoryPath ?? undefined, "本章")}>
                                <FolderOpen size={14} strokeWidth={1.9} />本章目录
                              </button>
                            </header>
                            {selectedEbookChapter.segments.length ? (
                              <div ref={ebookInspectorSegmentsRef} className="ebookInspectorSegments">
                                {selectedEbookChapter.segments.map((segment, index) => (
                                  <article key={segment.segmentId || index}>
                                    <div>
                                      <span>段落 {index + 1}</span>
                                      <p>{segment.text || "（无文本）"}</p>
                                    </div>
                                    {segment.exists && segment.audioUrl ? (
                                      <audio controls preload="none" src={resolveTaskResultUrl(segment.audioUrl)} />
                                    ) : (
                                      <small>{segment.error || "音频尚未生成"}</small>
                                    )}
                                  </article>
                                ))}
                              </div>
                            ) : (
                              <div className="assetInspectorPreviewEmpty"><FileText size={21} /><span>这个章节还没有可预览的分段成果。</span></div>
                            )}
                          </div>
                        ) : null}
                      </>
                    ) : null}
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
                        {selected.duration_seconds ? formatDuration(selected.duration_seconds) : audioDuration > 0 ? formatDuration(audioDuration) : selected.size_bytes ? formatAssetSize(selected.size_bytes) : ""}
                      </span>
                    </div>
                    <AudioWaveform
                      peaks={waveformPeaks}
                      status={waveformStatus}
                      theme={theme}
                      durationSeconds={audioDuration || selected.duration_seconds || undefined}
                      progressRatio={audioProgressRatio}
                      onSeekRatio={handleSeekWaveform}
                      ariaLabel="成果音频真实波形，点击定位试听"
                    />
                    <audio
                      key={selected.id}
                      ref={assetCenterAudioRef}
                      controls
                      preload="metadata"
                      src={resolveTaskResultUrl(selected.url)}
                      onLoadedMetadata={(event) => {
                        if (Number.isFinite(event.currentTarget.duration) && event.currentTarget.duration > 0) {
                          setAudioDuration(event.currentTarget.duration);
                        }
                      }}
                      onTimeUpdate={(event) => {
                        const dur = event.currentTarget.duration;
                        if (Number.isFinite(dur) && dur > 0) {
                          setAudioProgressRatio(event.currentTarget.currentTime / dur);
                        }
                      }}
                      onPlay={() => {
                        setAssetCenterAudioError(null);
                        setAssetCenterPlayingId(selected.id);
                      }}
                      onPause={() => setAssetCenterPlayingId((current) => (current === selected.id ? null : current))}
                      onEnded={() => {
                        setAssetCenterPlayingId((current) => (current === selected.id ? null : current));
                        setAudioProgressRatio(0);
                      }}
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
                {selected.summary_only ? (
                  <>
                    <button type="button" className="primaryAction" disabled={taskCenterAction !== null || !ebookInspectorSummary?.bookDirectoryPath} onClick={() => void onOpenEbookDirectory(ebookInspectorSummary?.bookDirectoryPath ?? undefined, "整本电子书")}><FolderOpen size={16} strokeWidth={1.9} /><span>打开整本目录</span></button>
                    <button type="button" className="secondaryAction" disabled={taskCenterAction !== null || !selectedEbookChapter?.directoryPath} onClick={() => void onOpenEbookDirectory(selectedEbookChapter?.directoryPath ?? undefined, "本章")}><FolderOpen size={16} strokeWidth={1.9} /><span>打开本章目录</span></button>
                    <button type="button" className="secondaryAction" disabled={taskCenterAction !== null} onClick={openTaskCenterDrawer}><BookOpen size={16} strokeWidth={1.9} /><span>前往任务中心</span></button>
                  </>
                ) : selectedIsAudio && selected.url && selected.exists ? (
                  <>
                    <button type="button" className="primaryAction" onClick={() => void onToggleAssetResultPlayback(selected)}>{assetCenterPlayingId === selected.id ? <Pause size={16} strokeWidth={1.9} /> : <Play size={16} strokeWidth={1.9} />}<span>{assetCenterPlayingId === selected.id ? "暂停试听" : "软件内试听"}</span></button>
                    <button type="button" className="secondaryAction" onClick={() => openGlobalBgmMix({ title: selected.file_name, audioUrl: selected.url!, filePath: selected.file_path ?? undefined })}><Music size={15} strokeWidth={1.9} /><span>配乐混音</span></button>
                    <button type="button" className="secondaryAction" onClick={() => handoffToWorkspace("enhancement", { fileName: selected.file_name, audioUrl: selected.url!, filePath: selected.file_path ?? undefined })}><Sparkles size={15} strokeWidth={1.9} /><span>送去增强</span></button>
                    <button type="button" className="secondaryAction" onClick={() => handoffToWorkspace("separation", { fileName: selected.file_name, audioUrl: selected.url!, filePath: selected.file_path ?? undefined })}><Waves size={15} strokeWidth={1.9} /><span>送去分轨</span></button>
                    <button type="button" className="secondaryAction" onClick={() => handoffToWorkspace("transcription", { fileName: selected.file_name, audioUrl: selected.url!, filePath: selected.file_path ?? undefined })}><FileText size={15} strokeWidth={1.9} /><span>送去转写</span></button>
                    {selected.text && <button type="button" className="secondaryAction" onClick={() => handoffTextToWorkspace("creation", selected.text!)}><Wand2 size={15} strokeWidth={1.9} /><span>复用文案重合成</span></button>}
                    {selected.file_path && <button type="button" className="secondaryAction" disabled={taskCenterAction !== null} onClick={() => void onRevealTaskResult(selected)}><FolderOpen size={16} strokeWidth={1.9} /><span>所在目录</span></button>}
                    {selected.file_path && <button type="button" className="secondaryAction" disabled={taskCenterAction !== null} onClick={() => void onOpenTaskResult(selected)}><FolderOpen size={16} strokeWidth={1.9} /><span>外部程序打开</span></button>}
                  </>
                ) : (
                  <>
                    <button type="button" className="primaryAction" disabled={taskCenterAction !== null || !selected.exists || !Boolean(selected.file_path || selected.url || selected.bilibili_history_id)} onClick={() => void onOpenTaskResult(selected)}>{selected.bilibili_history_id ? <Film size={16} strokeWidth={1.9} /> : <Download size={16} strokeWidth={1.9} />}<span>{selected.bilibili_history_id ? "进入媒体采样" : selected.file_path ? "打开文件" : "导出文件"}</span></button>
                    {selected.text && !selectedIsVideo && <button type="button" className="secondaryAction" onClick={() => void onCopyTaskResultText(selected)}><Copy size={16} strokeWidth={1.9} /><span>复制文本</span></button>}
                    {selected.text && !selectedIsVideo && <button type="button" className="secondaryAction" onClick={() => handoffTextToWorkspace("creation", selected.text!)}><Wand2 size={15} strokeWidth={1.9} /><span>送到本地 TTS</span></button>}
                    {selected.text && !selectedIsVideo && <button type="button" className="secondaryAction" onClick={() => handoffTextToWorkspace("batch", selected.text!)}><Layers size={15} strokeWidth={1.9} /><span>送到批量配音</span></button>}
                    {selected.file_path && <button type="button" className="secondaryAction" disabled={taskCenterAction !== null || !selected.exists} onClick={() => void onRevealTaskResult(selected)}><FolderOpen size={16} strokeWidth={1.9} /><span>所在目录</span></button>}
                  </>
                )}
                {selected.asset && (
                  <button type="button" className="secondaryAction" disabled={taskCenterAction !== null} onClick={() => onAddAudioAssetToVoiceLibrary(selected.asset!)}>
                    <Save size={16} strokeWidth={1.9} /><span>加入音色库</span>
                  </button>
                )}
                {(!selected.summary_only && (selected.asset || selected.bilibili_history_id || ["transcript", "subtitle", "alignment"].includes(selected.kind))) && (
                  <button type="button" className="secondaryAction assetInspectorDelete" disabled={taskCenterAction !== null} onClick={() => void onDeleteTaskResult(selected)}>
                    <Trash2 size={16} strokeWidth={1.9} /><span>{selected.asset ? "删除文件" : "移除记录"}</span>
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="assetInspectorEmpty"><Library size={28} strokeWidth={1.7} /><strong>未选择文件</strong></div>
          )}
        </aside>
      </div>
    </section>
  );
}
