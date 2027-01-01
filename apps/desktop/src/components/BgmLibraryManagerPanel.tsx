import {
  AlertCircle,
  Archive,
  CheckCircle2,
  CheckSquare,
  Download,
  FileAudio2,
  FolderOpen,
  Library,
  Loader2,
  Music,
  Pause,
  Pencil,
  Play,
  Plus,
  Save,
  Search,
  Square,
  Star,
  Tag,
  Trash2,
  Upload,
  Waves,
  X
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";

import {
  convertNcmFile,
  exportBgmBackup,
  fetchBgmLibraryInfo,
  importBgmBackupFile,
  importBgmBackupFromPath,
  resolveBgmAssetUrl,
  saveBgmClip,
  toBgmAudioUrl
} from "../api";
import type { ConfirmationRequest } from "../ConfirmationDialog";
import type {
  BgmBackupDuplicateStrategy,
  BgmClipUpdatePayload,
  BgmLibraryInfo,
  BgmOutputFormat,
  SavedBgmClip
} from "../types";
import { formatWaveformClock } from "./AudioWaveform";

const PRESET_BGM_TAGS = [
  "口播铺底",
  "治愈",
  "轻快",
  "燃向",
  "古风",
  "电影氛围",
  "卡点",
  "纯音乐"
];

type BgmSortMode = "newest" | "name" | "duration" | "size";
type BgmSourceFilter = "all" | "douyin" | "netease" | "bilibili" | "ncm" | "trim" | "local" | "backup";

export type BgmLibraryManagerPanelProps = {
  savedClips: SavedBgmClip[];
  activeClipId: string | null;
  loadingSavedClipId: string | null;
  outputFormat: BgmOutputFormat;
  stopSignal: number;
  onStopExternalAudio: () => void;
  onSelectAndLoadToWaveform: (clip: SavedBgmClip) => Promise<void>;
  onUpdateClip: (clipId: string, payload: BgmClipUpdatePayload) => Promise<SavedBgmClip>;
  onDeleteClip: (clipId: string) => Promise<void>;
  onBatchDeleteClips: (clipIds: string[]) => Promise<void>;
  onRefreshLibrary: () => Promise<void>;
  onRegisterSavedClip?: (clip: SavedBgmClip) => void;
  onSendClipToSeparation?: (clip: SavedBgmClip) => void;
  requestConfirmation?: (request: ConfirmationRequest) => Promise<boolean>;
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDateTime(iso?: string): string {
  if (!iso) return "未知时间";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function sourceTypeLabel(sourceType?: string): string {
  switch ((sourceType || "").toLowerCase()) {
    case "douyin":
      return "抖音收藏";
    case "netease":
      return "网易云";
    case "bilibili":
      return "B站";
    case "ncm":
      return "NCM 转换";
    case "trim":
      return "波形裁切";
    case "backup":
      return "备份恢复";
    default:
      return "本地导入";
  }
}

function sourceTypeBadgeClass(sourceType?: string): string {
  switch ((sourceType || "").toLowerCase()) {
    case "douyin":
      return "bgmSourceTag douyin";
    case "netease":
      return "bgmSourceTag netease";
    case "bilibili":
      return "bgmSourceTag bilibili";
    case "trim":
      return "bgmSourceTag synced";
    default:
      return "bgmSourceTag";
  }
}

function inferFormat(clip: SavedBgmClip): string {
  if (clip.audio_format) return clip.audio_format.toUpperCase();
  const match = /\.([a-zA-Z0-9]+)$/.exec(clip.file_path || "");
  return (match?.[1] || "WAV").toUpperCase();
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, idx) => item === b[idx]);
}

function sanitizeDownloadName(name: string, ext: string): string {
  const stem = name.replace(/[<>:"/\\|?*]/g, "_").trim().slice(0, 64) || "bgm";
  const cleanExt = ext.replace(/^\./, "").toLowerCase() || "mp3";
  return stem.toLowerCase().endsWith(`.${cleanExt}`) ? stem : `${stem}.${cleanExt}`;
}

export function BgmLibraryManagerPanel({
  savedClips,
  activeClipId,
  loadingSavedClipId,
  outputFormat,
  stopSignal,
  onStopExternalAudio,
  onSelectAndLoadToWaveform,
  onUpdateClip,
  onDeleteClip,
  onBatchDeleteClips,
  onRefreshLibrary,
  onRegisterSavedClip,
  onSendClipToSeparation,
  requestConfirmation
}: BgmLibraryManagerPanelProps) {
  const importAudioInputRef = useRef<HTMLInputElement | null>(null);
  const importBackupInputRef = useRef<HTMLInputElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const [libraryInfo, setLibraryInfo] = useState<BgmLibraryInfo | null>(null);
  const [query, setQuery] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<BgmSourceFilter>("all");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [sortMode, setSortMode] = useState<BgmSortMode>("newest");

  const [selectedId, setSelectedId] = useState<string | null>(() => activeClipId ?? savedClips[0]?.id ?? null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [batchTagInput, setBatchTagInput] = useState("");
  const [duplicateStrategy, setDuplicateStrategy] = useState<BgmBackupDuplicateStrategy>("skip");

  // Draft editor state for currently selected clip
  const [draftName, setDraftName] = useState("");
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [draftNote, setDraftNote] = useState("");
  const [customTagInput, setCustomTagInput] = useState("");

  // Preview audio player state
  const [previewClipId, setPreviewClipId] = useState<string | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewTime, setPreviewTime] = useState(0);
  const [previewDuration, setPreviewDuration] = useState(0);

  // Busy & feedback state
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshLibraryInfo = async () => {
    try {
      const info = await fetchBgmLibraryInfo();
      setLibraryInfo(info);
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    void refreshLibraryInfo();
  }, [savedClips.length]);

  // Stop local preview when parent emits stopSignal or component unmounts
  useEffect(() => {
    const audio = previewAudioRef.current;
    if (audio) {
      audio.pause();
    }
    setPreviewPlaying(false);
  }, [stopSignal]);

  useEffect(() => {
    return () => {
      const audio = previewAudioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
    };
  }, []);

  // Keep selectedId valid when clips list changes
  const selectedClip = useMemo(
    () => savedClips.find((clip) => clip.id === selectedId) ?? savedClips[0] ?? null,
    [savedClips, selectedId]
  );

  useEffect(() => {
    if (selectedClip && selectedClip.id !== selectedId) {
      setSelectedId(selectedClip.id);
    } else if (!selectedClip && selectedId !== null) {
      setSelectedId(null);
    }
  }, [selectedClip, selectedId]);

  // Prune stale checkedIds when clips are deleted
  useEffect(() => {
    const validIds = new Set(savedClips.map((c) => c.id));
    setCheckedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [savedClips]);

  // Sync draft editor whenever selectedClip changes
  useEffect(() => {
    if (!selectedClip) {
      setDraftName("");
      setDraftTags([]);
      setDraftNote("");
      setCustomTagInput("");
      return;
    }
    setDraftName(selectedClip.name);
    setDraftTags(selectedClip.tags ?? []);
    setDraftNote(selectedClip.note ?? "");
    setCustomTagInput("");
  }, [selectedClip?.id, selectedClip?.name, selectedClip?.note, JSON.stringify(selectedClip?.tags ?? [])]);

  const allTags = useMemo(() => {
    const map = new Map<string, string>();
    for (const clip of savedClips) {
      for (const tag of clip.tags ?? []) {
        const key = tag.toLowerCase();
        if (!map.has(key)) map.set(key, tag);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [savedClips]);

  const favoriteCount = useMemo(
    () => savedClips.filter((clip) => Boolean(clip.favorite)).length,
    [savedClips]
  );

  const totalSizeBytes = useMemo(
    () => savedClips.reduce((sum, clip) => sum + Math.max(0, clip.file_size_bytes || 0), 0),
    [savedClips]
  );

  const filteredClips = useMemo(() => {
    const kw = query.trim().toLowerCase();
    const list = savedClips.filter((clip) => {
      if (favoriteOnly && !clip.favorite) return false;
      if (sourceFilter !== "all" && (clip.source_type || "local") !== sourceFilter) return false;
      if (tagFilter && !(clip.tags ?? []).some((t) => t.toLowerCase() === tagFilter.toLowerCase())) {
        return false;
      }
      if (!kw) return true;
      return (
        clip.name.toLowerCase().includes(kw) ||
        (clip.note || "").toLowerCase().includes(kw) ||
        (clip.source_name || "").toLowerCase().includes(kw) ||
        sourceTypeLabel(clip.source_type).toLowerCase().includes(kw) ||
        (clip.tags ?? []).some((t) => t.toLowerCase().includes(kw))
      );
    });
    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortMode === "name") return a.name.localeCompare(b.name, "zh-CN");
      if (sortMode === "duration") return (b.duration_seconds || 0) - (a.duration_seconds || 0);
      if (sortMode === "size") return (b.file_size_bytes || 0) - (a.file_size_bytes || 0);
      return (b.created_at || "").localeCompare(a.created_at || "");
    });
    return sorted;
  }, [savedClips, query, favoriteOnly, sourceFilter, tagFilter, sortMode]);

  const draftDirty = useMemo(() => {
    if (!selectedClip) return false;
    const cleanName = draftName.trim();
    const cleanNote = draftNote.trim();
    return (
      (cleanName.length > 0 && cleanName !== selectedClip.name) ||
      cleanNote !== (selectedClip.note || "").trim() ||
      !arraysEqual(draftTags, selectedClip.tags ?? [])
    );
  }, [selectedClip, draftName, draftNote, draftTags]);

  const nameDirty = Boolean(
    selectedClip && draftName.trim().length > 0 && draftName.trim() !== selectedClip.name
  );

  const askConfirm = async (request: ConfirmationRequest): Promise<boolean> => {
    if (requestConfirmation) {
      return requestConfirmation(request);
    }
    return window.confirm(`${request.title}\n\n${request.message}`);
  };

  const stopPreview = () => {
    const audio = previewAudioRef.current;
    if (audio) {
      audio.pause();
    }
    setPreviewPlaying(false);
  };

  const handleSelectClip = async (clip: SavedBgmClip) => {
    if (clip.id === selectedClip?.id) return;
    if (draftDirty) {
      const ok = await askConfirm({
        title: "放弃未保存的配乐修改？",
        message: `「${selectedClip?.name}」还有未保存的名称、标签或备注修改，切换后将不会保存。`,
        confirmLabel: "放弃修改"
      });
      if (!ok) return;
    }
    setSelectedId(clip.id);
    setError(null);
  };

  const handleTogglePreview = async (clip: SavedBgmClip) => {
    const audio = previewAudioRef.current;
    if (!audio) return;
    if (previewClipId === clip.id && previewPlaying) {
      audio.pause();
      setPreviewPlaying(false);
      return;
    }
    onStopExternalAudio();
    setError(null);
    const targetUrl = toBgmAudioUrl(clip.id);
    if (previewClipId !== clip.id || audio.src !== targetUrl) {
      audio.src = targetUrl;
      setPreviewClipId(clip.id);
      setPreviewTime(0);
      setPreviewDuration(clip.duration_seconds || 0);
    }
    try {
      await audio.play();
      setPreviewPlaying(true);
    } catch (err) {
      setPreviewPlaying(false);
      setError(err instanceof Error ? err.message : "无法播放该配乐文件。");
    }
  };

  const handleSeekPreview = (seconds: number) => {
    const audio = previewAudioRef.current;
    if (!audio || !Number.isFinite(seconds)) return;
    audio.currentTime = Math.max(0, seconds);
    setPreviewTime(audio.currentTime);
  };

  const handleSaveDetails = async () => {
    if (!selectedClip) return;
    const cleanName = draftName.trim();
    if (!cleanName) {
      setError("配乐名称不能为空。");
      return;
    }
    setBusyAction("save");
    setError(null);
    setFeedback(null);
    try {
      const updated = await onUpdateClip(selectedClip.id, {
        name: cleanName,
        tags: draftTags,
        note: draftNote.trim()
      });
      setDraftName(updated.name);
      setDraftTags(updated.tags ?? []);
      setDraftNote(updated.note ?? "");
      setFeedback(`已保存「${updated.name}」的配乐信息。`);
      void refreshLibraryInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存配乐信息失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleFavorite = async (clip: SavedBgmClip) => {
    setBusyAction(`fav:${clip.id}`);
    setError(null);
    try {
      const nextFav = !clip.favorite;
      await onUpdateClip(clip.id, { favorite: nextFav });
      setFeedback(nextFav ? `已收藏「${clip.name}」。` : `已取消收藏「${clip.name}」。`);
      void refreshLibraryInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新收藏状态失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const toggleDraftTag = (tag: string) => {
    const clean = tag.trim().slice(0, 24);
    if (!clean) return;
    setDraftTags((prev) => {
      const exists = prev.some((t) => t.toLowerCase() === clean.toLowerCase());
      if (exists) {
        return prev.filter((t) => t.toLowerCase() !== clean.toLowerCase());
      }
      if (prev.length >= 12) {
        setError("单首配乐最多添加 12 个分类标签。");
        return prev;
      }
      return [...prev, clean];
    });
  };

  const handleAddCustomTag = () => {
    const clean = customTagInput.trim().slice(0, 24);
    if (!clean) return;
    setError(null);
    if (!draftTags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      if (draftTags.length >= 12) {
        setError("单首配乐最多添加 12 个分类标签。");
        return;
      }
      setDraftTags((prev) => [...prev, clean]);
    }
    setCustomTagInput("");
  };

  const handleDeleteSingle = async (clip: SavedBgmClip) => {
    const confirmed = await askConfirm({
      title: "删除配乐？",
      message: `将从本地配乐库永久删除「${clip.name}」及其托管音频文件，此操作不可撤销。建议重要配乐先打包备份。`,
      confirmLabel: "删除",
      tone: "danger"
    });
    if (!confirmed) return;
    if (previewClipId === clip.id) stopPreview();
    setBusyAction(`delete:${clip.id}`);
    setError(null);
    setFeedback(null);
    try {
      await onDeleteClip(clip.id);
      setFeedback(`已删除配乐「${clip.name}」。`);
      void refreshLibraryInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除配乐失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    const confirmed = await askConfirm({
      title: `批量删除 ${ids.length} 首配乐？`,
      message: `将永久删除已选中的 ${ids.length} 首配乐及其本地音频文件，此操作不可撤销。`,
      confirmLabel: `删除 ${ids.length} 首`,
      tone: "danger"
    });
    if (!confirmed) return;
    if (previewClipId && checkedIds.has(previewClipId)) stopPreview();
    setBusyAction("batch-delete");
    setError(null);
    setFeedback(null);
    try {
      await onBatchDeleteClips(ids);
      setCheckedIds(new Set());
      setMultiSelectMode(false);
      setFeedback(`已批量删除 ${ids.length} 首配乐。`);
      void refreshLibraryInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : "批量删除配乐失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportBackup = async (clipIds?: string[], label?: string) => {
    if (savedClips.length === 0) {
      setError("配乐库为空，暂无可备份的内容。");
      return;
    }
    setBusyAction("export-backup");
    setError(null);
    setFeedback(null);
    try {
      const exported = await exportBgmBackup({
        clipIds: clipIds && clipIds.length > 0 ? clipIds : undefined,
        archiveName: label || ""
      });
      if (window.desktopFiles?.saveBgmBackup) {
        const savedPath = await window.desktopFiles.saveBgmBackup(exported.export_path, exported.file_name);
        if (savedPath) {
          setFeedback(`配乐备份包已保存（共 ${exported.clip_count} 首，${formatBytes(exported.total_bytes)}）：${savedPath}`);
        } else {
          setFeedback("已取消保存配乐备份包。");
        }
      } else {
        const anchor = document.createElement("a");
        anchor.href = resolveBgmAssetUrl(exported.download_url);
        anchor.download = exported.file_name;
        anchor.click();
        setFeedback(`已开始下载配乐备份包（共 ${exported.clip_count} 首）：${exported.file_name}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出配乐备份包失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportBackupClick = async () => {
    setError(null);
    setFeedback(null);
    if (window.desktopFiles?.selectBgmBackup) {
      setBusyAction("import-backup");
      try {
        const packagePath = await window.desktopFiles.selectBgmBackup();
        if (!packagePath) return;
        const result = await importBgmBackupFromPath(packagePath, duplicateStrategy);
        await onRefreshLibrary();
        void refreshLibraryInfo();
        const parts: string[] = [];
        if (result.imported_count > 0) parts.push(`新增 ${result.imported_count} 首`);
        if (result.updated_count > 0) parts.push(`覆盖更新 ${result.updated_count} 首`);
        if (result.skipped_count > 0) parts.push(`智能跳过重复 ${result.skipped_count} 首`);
        setFeedback(`备份恢复完成：${parts.join("，") || "无变更"}。`);
        if (result.imported[0]) {
          setSelectedId(result.imported[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "恢复配乐备份包失败。");
      } finally {
        setBusyAction(null);
      }
      return;
    }
    importBackupInputRef.current?.click();
  };

  const handleImportBackupFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusyAction("import-backup");
    setError(null);
    setFeedback(null);
    try {
      const result = await importBgmBackupFile(file, duplicateStrategy);
      await onRefreshLibrary();
      void refreshLibraryInfo();
      const parts: string[] = [];
      if (result.imported_count > 0) parts.push(`新增 ${result.imported_count} 首`);
      if (result.updated_count > 0) parts.push(`覆盖更新 ${result.updated_count} 首`);
      if (result.skipped_count > 0) parts.push(`智能跳过重复 ${result.skipped_count} 首`);
      setFeedback(`备份恢复完成：${parts.join("，") || "无变更"}。`);
      if (result.imported[0]) {
        setSelectedId(result.imported[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "恢复配乐备份包失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportLocalFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    setBusyAction("import-audio");
    setError(null);
    setFeedback(null);
    let added = 0;
    const errors: string[] = [];
    let lastAdded: SavedBgmClip | null = null;
    try {
      for (const file of files) {
        try {
          if (file.name.toLowerCase().endsWith(".ncm")) {
            const converted = await convertNcmFile({
              file,
              outputFormat,
              saveToLibrary: true
            });
            if (converted.saved_clip) {
              onRegisterSavedClip?.(converted.saved_clip);
              lastAdded = converted.saved_clip;
              added += 1;
            }
          } else {
            const stem = file.name.replace(/\.[^.]+$/, "").trim() || "本地配乐";
            const saved = await saveBgmClip({
              blob: file,
              name: stem,
              fileName: file.name,
              sourceName: file.name,
              sourceType: "local"
            });
            onRegisterSavedClip?.(saved);
            lastAdded = saved;
            added += 1;
          }
        } catch (err) {
          errors.push(`${file.name}：${err instanceof Error ? err.message : "导入失败"}`);
        }
      }
      await onRefreshLibrary();
      void refreshLibraryInfo();
      if (lastAdded) setSelectedId(lastAdded.id);
      if (added > 0) {
        setFeedback(`已导入 ${added} 首配乐到本地配乐库。${errors.length ? `（${errors.length} 首失败）` : ""}`);
      }
      if (errors.length > 0) {
        setError(errors.slice(0, 2).join("；"));
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportSingleAudio = async (clip: SavedBgmClip) => {
    setBusyAction("export-audio");
    setError(null);
    setFeedback(null);
    const ext = inferFormat(clip).toLowerCase();
    const defaultFileName = sanitizeDownloadName(clip.name, ext);
    try {
      if (window.desktopFiles?.saveBgmAudioFile) {
        const savedPath = await window.desktopFiles.saveBgmAudioFile(clip.file_path, defaultFileName);
        setFeedback(savedPath ? `配乐已导出：${savedPath}` : "已取消导出音频。");
      } else {
        const anchor = document.createElement("a");
        anchor.href = toBgmAudioUrl(clip.id);
        anchor.download = defaultFileName;
        anchor.click();
        setFeedback(`已开始下载：${defaultFileName}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出音频失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenBgmDirectory = async () => {
    if (!window.desktopFiles?.openPath) return;
    const dir = libraryInfo?.bgm_dir;
    if (!dir) return;
    try {
      const errMsg = await window.desktopFiles.openPath(dir);
      if (errMsg) setError(errMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法打开配乐目录。");
    }
  };

  const toggleChecked = (clipId: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(clipId)) next.delete(clipId);
      else next.add(clipId);
      return next;
    });
  };

  const allFilteredChecked =
    filteredClips.length > 0 && filteredClips.every((clip) => checkedIds.has(clip.id));

  const toggleSelectAllFiltered = () => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredChecked) {
        for (const clip of filteredClips) next.delete(clip.id);
      } else {
        for (const clip of filteredClips) next.add(clip.id);
      }
      return next;
    });
  };

  const isSelectedPreviewActive = Boolean(selectedClip && previewClipId === selectedClip.id);
  const effectivePreviewDuration =
    isSelectedPreviewActive && previewDuration > 0
      ? previewDuration
      : selectedClip?.duration_seconds || 0;
  const effectivePreviewTime = isSelectedPreviewActive ? previewTime : 0;

  return (
    <div className="bgmMgrPanel" aria-label="配乐库统一管理">
      <audio
        ref={previewAudioRef}
        preload="metadata"
        onLoadedMetadata={(event) => {
          const dur = event.currentTarget.duration;
          if (Number.isFinite(dur) && dur > 0) setPreviewDuration(dur);
        }}
        onTimeUpdate={(event) => {
          setPreviewTime(event.currentTarget.currentTime);
        }}
        onEnded={() => {
          setPreviewPlaying(false);
          setPreviewTime(0);
        }}
        onError={() => {
          setPreviewPlaying(false);
          setError("音频试听加载失败，本地文件可能已移动或损坏。");
        }}
      />
      <input
        ref={importAudioInputRef}
        className="hiddenFile"
        type="file"
        multiple
        accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg,.aac,.opus,.ncm"
        aria-label="批量导入本地配乐音频或 NCM"
        onChange={(event) => void handleImportLocalFiles(event)}
      />
      <input
        ref={importBackupInputRef}
        className="hiddenFile"
        type="file"
        accept=".zip,application/zip"
        aria-label="选择配乐库 ZIP 备份包"
        onChange={(event) => void handleImportBackupFileChange(event)}
      />

      {/* 顶部统计与全库管理操作条 */}
      <div className="bgmMgrToolbar">
        <div className="bgmMgrStats">
          <Library size={15} />
          <strong>本地配乐库</strong>
          <span>{savedClips.length} 首</span>
          <em>★ {favoriteCount} 收藏</em>
          <span>{formatBytes(totalSizeBytes)}</span>
        </div>

        <div className="bgmMgrToolbarActions">
          <button
            type="button"
            className="bgmSmallBtn"
            disabled={busyAction !== null}
            onClick={() => importAudioInputRef.current?.click()}
            title="导入本地音频或网易云 NCM 文件并直接入库"
          >
            {busyAction === "import-audio" ? <Loader2 className="spin" size={13} /> : <Plus size={13} />}
            <span>导入音频 / NCM</span>
          </button>

          <button
            type="button"
            className="bgmSmallBtn primary"
            disabled={busyAction !== null || savedClips.length === 0}
            onClick={() =>
              void handleExportBackup(
                multiSelectMode && checkedIds.size > 0 ? Array.from(checkedIds) : undefined
              )
            }
            title="将全部配乐及名称、收藏、标签、备注打包为便携 ZIP 备份包"
          >
            {busyAction === "export-backup" ? <Loader2 className="spin" size={13} /> : <Archive size={13} />}
            <span>
              {multiSelectMode && checkedIds.size > 0
                ? `备份选中 (${checkedIds.size})`
                : "备份全库 (ZIP)"}
            </span>
          </button>

          <div className="bgmMgrRestoreGroup" title="恢复备份包时的重复条目处理策略">
            <select
              className="bgmMgrCompactSelect"
              aria-label="恢复备份重复处理策略"
              value={duplicateStrategy}
              disabled={busyAction !== null}
              onChange={(event) => setDuplicateStrategy(event.target.value as BgmBackupDuplicateStrategy)}
            >
              <option value="skip">去重跳过</option>
              <option value="overwrite">覆盖更新</option>
              <option value="keep_both">保留双份</option>
            </select>
            <button
              type="button"
              className="bgmSmallBtn"
              disabled={busyAction !== null}
              onClick={() => void handleImportBackupClick()}
              title="从 OpenTTS 配乐备份包（ZIP）恢复音频与标签备注"
            >
              {busyAction === "import-backup" ? <Loader2 className="spin" size={13} /> : <Upload size={13} />}
              <span>恢复备份</span>
            </button>
          </div>

          {window.desktopFiles?.openPath && libraryInfo?.bgm_dir && (
            <button
              type="button"
              className="bgmSmallBtn"
              disabled={busyAction !== null}
              onClick={() => void handleOpenBgmDirectory()}
              title={`打开配乐存储目录：${libraryInfo.bgm_dir}`}
            >
              <FolderOpen size={13} />
              <span>打开目录</span>
            </button>
          )}
        </div>
      </div>

      {savedClips.length === 0 ? (
        <div className="bgmMgrEmpty">
          <Library size={26} strokeWidth={1.7} />
          <strong>本地配乐库还是空的</strong>
          <span>点击上方「导入音频 / NCM」或「恢复备份」，也可以在「在线搜索」「抖音收藏」页一键入库。</span>
        </div>
      ) : (
        <div className="bgmMgrLayout">
          {/* 左侧：筛选与配乐清单 */}
          <aside className="bgmMgrSidebar" aria-label="配乐清单">
            <div className="bgmMgrSearchBox">
              <Search size={14} />
              <input
                type="text"
                value={query}
                placeholder="搜索曲名、标签或备注…"
                aria-label="搜索配乐库"
                onChange={(event) => setQuery(event.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="bgmMgrSearchClear"
                  aria-label="清除搜索"
                  onClick={() => setQuery("")}
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <div className="bgmMgrFilterRow">
              <div className="bgmMgrQuickTabs" role="group" aria-label="收藏筛选">
                <button
                  type="button"
                  className={!favoriteOnly ? "active" : ""}
                  aria-pressed={!favoriteOnly}
                  onClick={() => setFavoriteOnly(false)}
                >
                  全部 <em>{savedClips.length}</em>
                </button>
                <button
                  type="button"
                  className={favoriteOnly ? "active" : ""}
                  aria-pressed={favoriteOnly}
                  onClick={() => setFavoriteOnly(true)}
                >
                  <Star size={11} fill={favoriteOnly ? "currentColor" : "none"} />
                  收藏 <em>{favoriteCount}</em>
                </button>
              </div>

              <select
                className="bgmMgrCompactSelect"
                aria-label="按来源筛选"
                value={sourceFilter}
                onChange={(event) => setSourceFilter(event.target.value as BgmSourceFilter)}
              >
                <option value="all">全部来源</option>
                <option value="douyin">抖音收藏</option>
                <option value="netease">网易云</option>
                <option value="bilibili">B站</option>
                <option value="ncm">NCM 转换</option>
                <option value="trim">波形裁切</option>
                <option value="local">本地导入</option>
              </select>
            </div>

            {allTags.length > 0 && (
              <div className="bgmMgrTagFilterBar" role="group" aria-label="按标签筛选">
                <button
                  type="button"
                  className={!tagFilter ? "bgmMgrTagPill active" : "bgmMgrTagPill"}
                  onClick={() => setTagFilter("")}
                >
                  全部标签
                </button>
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={tagFilter === tag ? "bgmMgrTagPill active" : "bgmMgrTagPill"}
                    onClick={() => setTagFilter((curr) => (curr === tag ? "" : tag))}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}

            <div className="bgmMgrListControls">
              <select
                className="bgmMgrCompactSelect"
                aria-label="排序方式"
                value={sortMode}
                onChange={(event) => setSortMode(event.target.value as BgmSortMode)}
              >
                <option value="newest">最新入库</option>
                <option value="name">名称排序</option>
                <option value="duration">时长降序</option>
                <option value="size">体积降序</option>
              </select>

              <button
                type="button"
                className={multiSelectMode ? "bgmSmallBtn active" : "bgmSmallBtn"}
                onClick={() => {
                  setMultiSelectMode((prev) => {
                    if (prev) setCheckedIds(new Set());
                    return !prev;
                  });
                }}
              >
                <CheckSquare size={12} />
                <span>{multiSelectMode ? "退出多选" : "批量管理"}</span>
              </button>
            </div>

            {multiSelectMode && (
              <div className="bgmMgrBatchBar" style={{ flexWrap: "wrap", gap: "6px" }}>
                <button type="button" className="bgmSmallBtn" onClick={toggleSelectAllFiltered}>
                  {allFilteredChecked ? <CheckSquare size={12} /> : <Square size={12} />}
                  <span>{allFilteredChecked ? "取消全选" : "全选当前"}</span>
                </button>
                <span className="bgmMgrBatchCount">已选 {checkedIds.size} 首</span>
                <input
                  type="text"
                  value={batchTagInput}
                  onChange={(event) => setBatchTagInput(event.target.value)}
                  placeholder="输入标签名"
                  style={{ width: "92px", padding: "3px 6px", fontSize: "12px", borderRadius: "6px", border: "1px solid var(--border)" }}
                />
                <button
                  type="button"
                  className="bgmSmallBtn"
                  disabled={checkedIds.size === 0 || !batchTagInput.trim() || busyAction !== null}
                  onClick={async () => {
                    const nextTag = batchTagInput.trim();
                    if (!nextTag || checkedIds.size === 0) return;
                    setBusyAction("batch-tag");
                    try {
                      for (const id of Array.from(checkedIds)) {
                        const target = savedClips.find((c) => c.id === id);
                        if (!target) continue;
                        const merged = Array.from(new Set([...(target.tags || []), nextTag])).slice(0, 12);
                        await onUpdateClip(id, { tags: merged });
                      }
                      setBatchTagInput("");
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                >
                  <Tag size={12} />
                  <span>批量打标</span>
                </button>
                <button
                  type="button"
                  className="bgmSmallBtn danger"
                  disabled={checkedIds.size === 0 || busyAction !== null}
                  onClick={() => void handleBatchDelete()}
                >
                  <Trash2 size={12} />
                  <span>批量删除</span>
                </button>
              </div>
            )}

            <div className="bgmMgrList">
              {filteredClips.length === 0 ? (
                <div className="bgmMgrListEmpty">
                  <Search size={18} />
                  <span>没有符合筛选条件的配乐</span>
                </div>
              ) : (
                filteredClips.map((clip) => {
                  const isSelected = clip.id === selectedClip?.id;
                  const isPlayingThis = previewClipId === clip.id && previewPlaying;
                  const isLoadedInWaveform = activeClipId === clip.id;
                  const isChecked = checkedIds.has(clip.id);
                  return (
                    <div
                      key={clip.id}
                      className={`bgmMgrListItem${isSelected ? " active" : ""}${isChecked ? " checked" : ""}`}
                      onClick={() => {
                        if (multiSelectMode) {
                          toggleChecked(clip.id);
                        } else {
                          void handleSelectClip(clip);
                        }
                      }}
                    >
                      {multiSelectMode && (
                        <input
                          type="checkbox"
                          className="bgmMgrItemCheck"
                          checked={isChecked}
                          aria-label={`选择 ${clip.name}`}
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => toggleChecked(clip.id)}
                        />
                      )}
                      <button
                        type="button"
                        className={isPlayingThis ? "bgmMgrItemPlay active" : "bgmMgrItemPlay"}
                        title={isPlayingThis ? "暂停试听" : `试听 ${clip.name}`}
                        aria-label={isPlayingThis ? `暂停试听 ${clip.name}` : `试听 ${clip.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleTogglePreview(clip);
                        }}
                      >
                        {isPlayingThis ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
                      </button>

                      <div className="bgmMgrItemCopy">
                        <div className="bgmMgrItemTitleRow">
                          <strong title={clip.name}>{clip.name}</strong>
                          {clip.favorite && (
                            <Star size={12} className="bgmMgrStarMark" fill="currentColor" aria-label="已收藏" />
                          )}
                        </div>
                        <div className="bgmMgrItemMetaRow">
                          <span className={sourceTypeBadgeClass(clip.source_type)}>
                            {sourceTypeLabel(clip.source_type)}
                          </span>
                          <span>{inferFormat(clip)}</span>
                          <span>{formatWaveformClock(clip.duration_seconds, true)}</span>
                          {isLoadedInWaveform && <em className="bgmMgrLoadedTag">在波形中</em>}
                        </div>
                        {(clip.tags ?? []).length > 0 && (
                          <div className="bgmMgrItemTags">
                            {(clip.tags ?? []).slice(0, 3).map((tag) => (
                              <span key={tag}>#{tag}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* 右侧：配乐详情、重命名、标签、备注与单曲操作 */}
          {selectedClip && (
            <section className="bgmMgrDetail" aria-label="配乐详情与编辑">
              <div className="bgmMgrDetailHead">
                <div className="bgmMgrRenameRow">
                  <div className={nameDirty ? "bgmMgrNameInputWrap dirty" : "bgmMgrNameInputWrap"}>
                    <input
                      type="text"
                      className="bgmMgrNameInput"
                      value={draftName}
                      maxLength={120}
                      disabled={busyAction !== null}
                      placeholder="输入配乐名称"
                      aria-label="配乐名称"
                      title="直接编辑配乐名称，按 Enter 保存，Esc 取消"
                      onChange={(event) => setDraftName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && draftDirty && draftName.trim()) {
                          event.preventDefault();
                          void handleSaveDetails();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          setDraftName(selectedClip.name);
                          event.currentTarget.blur();
                        }
                      }}
                    />
                    <Pencil size={13} className="bgmMgrNamePencil" aria-hidden="true" />
                  </div>
                  {nameDirty && (
                    <button
                      type="button"
                      className="bgmSmallBtn primary"
                      disabled={busyAction !== null}
                      onClick={() => void handleSaveDetails()}
                    >
                      {busyAction === "save" ? <Loader2 className="spin" size={12} /> : <CheckCircle2 size={12} />}
                      <span>保存改名</span>
                    </button>
                  )}
                </div>

                <div className="bgmMgrDetailHeadActions">
                  <button
                    type="button"
                    className="bgmSmallBtn primary"
                    disabled={loadingSavedClipId === selectedClip.id || busyAction !== null}
                    onClick={() => {
                      stopPreview();
                      void onSelectAndLoadToWaveform(selectedClip);
                    }}
                    title="载入配乐选区波形进行裁切和人声混音试听"
                  >
                    {loadingSavedClipId === selectedClip.id ? (
                      <Loader2 className="spin" size={13} />
                    ) : (
                      <Waves size={13} />
                    )}
                    <span>载入波形</span>
                  </button>
                  <button
                    type="button"
                    className={selectedClip.favorite ? "bgmSmallBtn active" : "bgmSmallBtn"}
                    disabled={busyAction !== null}
                    aria-pressed={Boolean(selectedClip.favorite)}
                    onClick={() => void handleToggleFavorite(selectedClip)}
                  >
                    <Star size={13} fill={selectedClip.favorite ? "currentColor" : "none"} />
                    <span>{selectedClip.favorite ? "已收藏" : "收藏"}</span>
                  </button>
                </div>
              </div>

              {/* 详情内嵌试听条 + 文件级操作 */}
              <div className="bgmMgrPlayerCard">
                <button
                  type="button"
                  className={isSelectedPreviewActive && previewPlaying ? "bgmMgrPlayerBtn playing" : "bgmMgrPlayerBtn"}
                  onClick={() => void handleTogglePreview(selectedClip)}
                  title={isSelectedPreviewActive && previewPlaying ? "暂停试听" : "播放试听"}
                >
                  {isSelectedPreviewActive && previewPlaying ? (
                    <Pause size={16} fill="currentColor" />
                  ) : (
                    <Play size={16} fill="currentColor" />
                  )}
                </button>
                <div className="bgmMgrPlayerTimeline">
                  <div className="bgmMgrPlayerTop">
                    <strong>{isSelectedPreviewActive && previewPlaying ? "正在试听" : "本地托管音频试听"}</strong>
                    <span>
                      {formatWaveformClock(effectivePreviewTime, true)} /{" "}
                      {formatWaveformClock(effectivePreviewDuration, true)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(effectivePreviewDuration, 0.1)}
                    step={0.1}
                    value={Math.min(effectivePreviewTime, Math.max(effectivePreviewDuration, 0.1))}
                    disabled={!isSelectedPreviewActive}
                    aria-label="配乐试听进度"
                    onChange={(event) => handleSeekPreview(Number(event.target.value))}
                  />
                </div>
                <div className="bgmMgrPlayerBtns">
                  {window.desktopFiles?.revealInFolder && (
                    <button
                      type="button"
                      className="bgmSmallBtn"
                      title={`打开文件位置：${selectedClip.file_path}`}
                      onClick={() => void window.desktopFiles?.revealInFolder(selectedClip.file_path)}
                    >
                      <FolderOpen size={12} />
                      <span>打开位置</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="bgmSmallBtn"
                    disabled={busyAction !== null}
                    title="另存为独立音频文件"
                    onClick={() => void handleExportSingleAudio(selectedClip)}
                  >
                    <Download size={12} />
                    <span>导出音频</span>
                  </button>
                  {onSendClipToSeparation && (
                    <button
                      type="button"
                      className="bgmSmallBtn"
                      title="送去音频分轨去除原唱人声，提取纯伴奏 BGM"
                      onClick={() => onSendClipToSeparation(selectedClip)}
                    >
                      <Waves size={12} />
                      <span>去人声分轨</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="bgmSmallBtn"
                    disabled={busyAction !== null}
                    title="将当前单曲及标签备注打包为 ZIP 备份"
                    onClick={() => void handleExportBackup([selectedClip.id], selectedClip.name)}
                  >
                    <Archive size={12} />
                    <span>备份单曲</span>
                  </button>
                </div>
              </div>

              {/* 元信息概览 */}
              <div className="bgmMgrMetaGrid">
                <div className="bgmMgrMetaCell">
                  <span>来源</span>
                  <strong className="bgmMgrMetaBadgeWrap">
                    <span className={sourceTypeBadgeClass(selectedClip.source_type)}>
                      {sourceTypeLabel(selectedClip.source_type)}
                    </span>
                  </strong>
                </div>
                <div className="bgmMgrMetaCell">
                  <span>格式 / 体积</span>
                  <strong>
                    <FileAudio2 size={12} /> {inferFormat(selectedClip)} · {formatBytes(selectedClip.file_size_bytes)}
                  </strong>
                </div>
                <div className="bgmMgrMetaCell">
                  <span>时长</span>
                  <strong>{formatWaveformClock(selectedClip.duration_seconds, true)}</strong>
                </div>
                <div className="bgmMgrMetaCell">
                  <span>入库时间</span>
                  <strong>{formatDateTime(selectedClip.created_at)}</strong>
                </div>
                {selectedClip.source_trim_start_seconds !== null &&
                  selectedClip.source_trim_start_seconds !== undefined &&
                  selectedClip.source_trim_end_seconds !== null &&
                  selectedClip.source_trim_end_seconds !== undefined && (
                    <div className="bgmMgrMetaCell wide">
                      <span>原始裁切区间</span>
                      <strong>
                        {formatWaveformClock(selectedClip.source_trim_start_seconds, true)} →{" "}
                        {formatWaveformClock(selectedClip.source_trim_end_seconds, true)}
                      </strong>
                    </div>
                  )}
              </div>

              {/* 分类标签编辑 */}
              <div className="bgmMgrFieldBlock">
                <div className="bgmMgrFieldHead">
                  <span>
                    <Tag size={13} />
                    <strong>分类标签</strong>
                  </span>
                  <small>{draftTags.length} / 12</small>
                </div>
                <div className="bgmMgrActiveTags">
                  {draftTags.length > 0 ? (
                    draftTags.map((tag) => (
                      <span key={tag} className="bgmMgrTagChip">
                        <span>#{tag}</span>
                        <button
                          type="button"
                          aria-label={`移除标签 ${tag}`}
                          onClick={() => toggleDraftTag(tag)}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))
                  ) : (
                    <span className="bgmMgrEmptyTagHint">未打标签，点击下方快捷场景或自定义输入添加</span>
                  )}
                </div>
                <div className="bgmMgrPresetTags">
                  {PRESET_BGM_TAGS.map((preset) => {
                    const active = draftTags.some((t) => t.toLowerCase() === preset.toLowerCase());
                    return (
                      <button
                        key={preset}
                        type="button"
                        className={active ? "bgmPresetChip active" : "bgmPresetChip"}
                        onClick={() => toggleDraftTag(preset)}
                      >
                        {active ? `✓ ${preset}` : `+ ${preset}`}
                      </button>
                    );
                  })}
                </div>
                <div className="bgmMgrCustomTagRow">
                  <input
                    type="text"
                    value={customTagInput}
                    maxLength={24}
                    placeholder="输入自定义标签后按 Enter 添加…"
                    aria-label="自定义配乐标签"
                    onChange={(event) => setCustomTagInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        handleAddCustomTag();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="bgmSmallBtn"
                    disabled={!customTagInput.trim()}
                    onClick={handleAddCustomTag}
                  >
                    <Plus size={12} />
                    <span>添加</span>
                  </button>
                </div>
              </div>

              {/* 备注说明 */}
              <label className="bgmMgrFieldBlock">
                <div className="bgmMgrFieldHead">
                  <span>
                    <Music size={13} />
                    <strong>配乐备注</strong>
                  </span>
                  <small>{draftNote.length} / 400</small>
                </div>
                <textarea
                  className="bgmMgrNoteTextarea"
                  rows={3}
                  maxLength={400}
                  value={draftNote}
                  disabled={busyAction !== null}
                  placeholder="记录适用视频主题、副歌高潮秒数、版权或使用提醒…"
                  onChange={(event) => setDraftNote(event.target.value)}
                />
              </label>

              {/* 详情底栏：删除 / 保存状态 / 保存修改 */}
              <div className="bgmMgrDetailFooter">
                <button
                  type="button"
                  className="bgmSmallBtn danger"
                  disabled={busyAction !== null}
                  onClick={() => void handleDeleteSingle(selectedClip)}
                >
                  {busyAction === `delete:${selectedClip.id}` ? (
                    <Loader2 className="spin" size={13} />
                  ) : (
                    <Trash2 size={13} />
                  )}
                  <span>删除配乐</span>
                </button>

                <div className={draftDirty ? "bgmMgrSaveState dirty" : "bgmMgrSaveState"}>
                  <i aria-hidden="true" />
                  <span>{draftDirty ? "有未保存修改" : "已保存"}</span>
                </div>

                <button
                  type="button"
                  className="bgmSmallBtn primary"
                  disabled={!draftDirty || busyAction !== null || !draftName.trim()}
                  onClick={() => void handleSaveDetails()}
                >
                  {busyAction === "save" ? <Loader2 className="spin" size={13} /> : <Save size={13} />}
                  <span>{busyAction === "save" ? "正在保存" : draftDirty ? "保存修改" : "已保存"}</span>
                </button>
              </div>
            </section>
          )}
        </div>
      )}

      {(error || feedback) && (
        <div className={error ? "bgmFeedback error" : "bgmFeedback"} role={error ? "alert" : "status"}>
          {error ? <AlertCircle size={15} /> : <CheckCircle2 size={15} />}
          <span className="bgmFeedbackText">{error || feedback}</span>
        </div>
      )}
    </div>
  );
}
