import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Copy,
  Cpu,
  Download,
  FileAudio2,
  FileText,
  FolderOpen,
  KeyRound,
  Library,
  Loader2,
  Merge,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Scissors,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Volume2,
  Wand2,
  X
} from "lucide-react";
import { type ChangeEvent, type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  cancelBatchProject,
  checkBatchProjectConsistency,
  createBatchProject,
  deleteBatchProject,
  exportBatchProjectChapters,
  exportBatchProjectFolder,
  fetchBatchProjectSegments,
  generateLlmDramaScript,
  importBatchBookFile,
  mergeBatchProjectAudio,
  patchBatchSegmentText,
  regenerateBatchSegment,
  regenerateFlaggedBatchSegments,
  resumeBatchProject,
  retryBatchProject,
  runBatchProject,
  toAudioUrl,
  toVoiceReferenceAudioUrl,
  updateBatchProject
} from "../api";
import type { GlobalBgmMixTarget, VoicePreset } from "../app-types";
import type { ConfirmationRequest } from "../ConfirmationDialog";
import type {
  BatchChapterSummary,
  BatchProject,
  BatchProjectCreate,
  BatchProjectExportChaptersResult,
  BatchProjectExportFolderResult,
  BatchProjectMergeResult,
  BatchProjectMode,
  BatchProjectUpdate,
  BatchRoleVoiceConfig,
  BatchSegment,
  BatchSegmentConsistency,
  BatchSegmentPageResponse,
  DoubaoVoice,
  GlobalLlmSettings,
  ModelInfo,
  SavedBgmClip
} from "../types";
import {
  batchProjectProgress,
  batchProjectStatusLabel,
  batchSegmentStatusLabel,
  formatDuration,
  hasFeature,
  supportsRequestCapability
} from "../utils/app-helpers";
import {
  type BatchSplitPreset,
  assessParagraphLength,
  estimateParagraphSeconds,
  splitParagraphAtBestBoundary,
  splitTextIntoContinuousParagraphs
} from "../utils/batchChunking";
import {
  DRAMA_GENRE_PRESETS,
  DRAMA_ROLE_PALETTE,
  parseDramaScriptText,
  pickRoleColor
} from "../utils/dramaScript";
import "./batch-dubbing-workspace.css";

type EditableParagraph = {
  draftKey: string;
  segmentId?: string;
  text: string;
  speakerName?: string;
  emotion?: string;
  pauseAfterMs?: number;
};

type EditableDramaRole = {
  roleKey: string;
  roleName: string;
  color: string;
  localVoiceId: string;
  doubaoVoiceId: string;
  emotion: string;
  speed: number;
  pitch: number;
  persona?: string;
};

export type BatchDubbingWorkspaceProps = {
  models: ModelInfo[];
  customVoices: VoicePreset[];
  doubaoVoices: DoubaoVoice[];
  doubaoUsableCookies: number;
  projects: BatchProject[];
  savedBgmClips?: SavedBgmClip[];
  globalLlmSettings: GlobalLlmSettings;
  preferredModelId?: string;
  preferredVoiceId?: string;
  initialPasteText?: string;
  initialNonce?: number;
  onRefreshProjects: () => Promise<void>;
  onOpenCloudAccounts: () => void;
  onOpenLlmSettings: () => void;
  onOpenOutputDirectory: () => void;
  onOpenBgmMix?: (target: GlobalBgmMixTarget) => void;
  onOpenAssetCenter?: () => void;
  requestConfirmation: (request: ConfirmationRequest) => Promise<boolean>;
};

const LARGE_PROJECT_THRESHOLD = 30;
const SEGMENT_PAGE_SIZE = 20;

let draftKeySeq = 1;
function nextDraftKey(): string {
  draftKeySeq += 1;
  return `para-${draftKeySeq}`;
}

let roleKeySeq = 1;
function nextRoleKey(): string {
  roleKeySeq += 1;
  return `role-${roleKeySeq}`;
}

function formatBytesCompact(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function speedToDoubaoRate(speed: number): number {
  return Math.max(-50, Math.min(100, Math.round((speed - 1.0) * 50)));
}

function doubaoRateToSpeed(rate: number): number {
  return Math.max(0.25, Math.min(4.0, Number((1.0 + rate / 50).toFixed(2))));
}

function consistencyStatusLabel(c: BatchSegmentConsistency): string {
  if (c.status === "consistent") return `${Math.round(c.score)}分 一致`;
  if (c.status === "warning") return `${Math.round(c.score)}分 略偏`;
  return `${Math.round(c.score)}分 漂移`;
}

function consistencyTooltip(c: BatchSegmentConsistency): string {
  const parts: string[] = [`音色一致度 ${c.score.toFixed(1)} 分`];
  if (c.vs_project_similarity !== null && c.vs_project_similarity !== undefined) {
    parts.push(`整批基准 ${c.vs_project_similarity.toFixed(0)}`);
  }
  if (c.vs_prev_similarity !== null && c.vs_prev_similarity !== undefined) {
    parts.push(`上段衔接 ${c.vs_prev_similarity.toFixed(0)}`);
  }
  if (c.vs_reference_similarity !== null && c.vs_reference_similarity !== undefined) {
    parts.push(`参考音色 ${c.vs_reference_similarity.toFixed(0)}`);
  }
  if (c.pitch_hz) {
    parts.push(`基频 ${c.pitch_hz.toFixed(0)}Hz`);
  }
  if (c.rms_dbfs !== null && c.rms_dbfs !== undefined) {
    parts.push(`响度 ${c.rms_dbfs.toFixed(1)}dB`);
  }
  if (c.speaking_rate) {
    parts.push(`语速 ${c.speaking_rate.toFixed(1)}字/秒`);
  }
  return parts.join(" · ");
}

export function BatchDubbingWorkspace({
  models,
  customVoices,
  doubaoVoices,
  doubaoUsableCookies,
  projects,
  savedBgmClips = [],
  globalLlmSettings,
  preferredModelId,
  preferredVoiceId,
  initialPasteText,
  initialNonce = 0,
  onRefreshProjects,
  onOpenCloudAccounts,
  onOpenLlmSettings,
  onOpenOutputDirectory,
  onOpenBgmMix,
  onOpenAssetCenter,
  requestConfirmation
}: BatchDubbingWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bookFileInputRef = useRef<HTMLInputElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const localModels = useMemo(() => models.filter((m) => m.id !== "doubao-web"), [models]);
  const cloudModel = useMemo(() => models.find((m) => m.id === "doubao-web") ?? null, [models]);

  const defaultModelId = useMemo(() => {
    if (preferredModelId && (preferredModelId === "doubao-web" || localModels.some((m) => m.id === preferredModelId))) {
      return preferredModelId;
    }
    return localModels[0]?.id ?? cloudModel?.id ?? "voxcpm2";
  }, [preferredModelId, localModels, cloudModel]);

  // Active project & explicit synthesis parameters (decoupled from single-mode state)
  const [projectMode, setProjectMode] = useState<BatchProjectMode>("narration");
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [title, setTitle] = useState(() => `批量配音 ${new Date().toLocaleDateString("zh-CN")}`);
  const [modelId, setModelId] = useState<string>(defaultModelId);
  const [localVoiceId, setLocalVoiceId] = useState<string>(preferredVoiceId || customVoices[0]?.id || "");
  const [doubaoVoiceId, setDoubaoVoiceId] = useState<string>(doubaoVoices[0]?.style_id || "");
  const [doubaoVoiceQuery, setDoubaoVoiceQuery] = useState("");
  const [emotion, setEmotion] = useState("");
  const [speed, setSpeed] = useState<number>(1.0);
  const [doubaoRate, setDoubaoRate] = useState<number>(0);
  const [doubaoPitch, setDoubaoPitch] = useState<number>(0);
  const [responseFormat, setResponseFormat] = useState<"wav" | "mp3">("wav");
  const [cfg, setCfg] = useState<number>(2.0);
  const [breezeCfg, setBreezeCfg] = useState<number>(4.0);
  const [inferenceSteps, setInferenceSteps] = useState<number>(10);
  const [normalizeText, setNormalizeText] = useState<boolean>(true);
  const [denoise, setDenoise] = useState<boolean>(false);
  const [autoRerollDrift, setAutoRerollDrift] = useState<boolean>(true);
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);

  // Paragraph segments & smart chunking drawer (small projects / draft mode)
  const [paragraphs, setParagraphs] = useState<EditableParagraph[]>([]);
  const [splitPreset, setSplitPreset] = useState<BatchSplitPreset>("paragraph_balanced");
  const [pasteDrawerOpen, setPasteDrawerOpen] = useState<boolean>(false);
  const [pasteSourceText, setPasteSourceText] = useState<string>("");

  // Background novel/book import drawer (TXT / EPUB / GB18030 -> backend direct parse)
  const [bookImportOpen, setBookImportOpen] = useState<boolean>(false);
  const [pendingBookFile, setPendingBookFile] = useState<File | null>(null);
  const [bookIncludeChapterHeading, setBookIncludeChapterHeading] = useState<boolean>(true);

  // Paginated large-project view state (prevents thousands of DOM nodes for novels)
  const [pageData, setPageData] = useState<BatchSegmentPageResponse | null>(null);
  const [pageLoading, setPageLoading] = useState<boolean>(false);
  const [selectedChapterIndex, setSelectedChapterIndex] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "succeeded" | "failed">("all");
  const [consistencyFilter, setConsistencyFilter] = useState<"all" | "flagged">("all");
  const [segmentQuery, setSegmentQuery] = useState<string>("");
  const [pageOffset, setPageOffset] = useState<number>(0);
  const [editedPageTexts, setEditedPageTexts] = useState<Record<string, string>>({});

  // Multi-role mini drama studio state (manual cast + AI script generation)
  const [dramaRoles, setDramaRoles] = useState<EditableDramaRole[]>([]);
  const [dramaAiOpen, setDramaAiOpen] = useState<boolean>(false);
  const [dramaAiGenre, setDramaAiGenre] = useState<string>(DRAMA_GENRE_PRESETS[0]);
  const [dramaAiTopic, setDramaAiTopic] = useState<string>("");
  const [dramaAiLineCount, setDramaAiLineCount] = useState<number>(10);
  const [dramaAiIncludeNarrator, setDramaAiIncludeNarrator] = useState<boolean>(true);
  const [dramaAiKeepCast, setDramaAiKeepCast] = useState<boolean>(false);
  const [dramaPasteOpen, setDramaPasteOpen] = useState<boolean>(false);
  const [dramaPasteText, setDramaPasteText] = useState<string>("");

  // Continuous merge & export controls
  const [mergeOpen, setMergeOpen] = useState<boolean>(false);
  const [mergePauseMs, setMergePauseMs] = useState<number>(350);
  const [mergeNormalizeLoudness, setMergeNormalizeLoudness] = useState<boolean>(true);
  const [mergeTrimSilence, setMergeTrimSilence] = useState<boolean>(true);
  const [mergeGenerateSrt, setMergeGenerateSrt] = useState<boolean>(true);
  const [mergeIncludeSpeakerInSrt, setMergeIncludeSpeakerInSrt] = useState<boolean>(false);
  const [mergeFormat, setMergeFormat] = useState<"wav" | "mp3">("mp3");
  const [mergeChapterOnly, setMergeChapterOnly] = useState<boolean>(false);
  const [mergeResult, setMergeResult] = useState<BatchProjectMergeResult | null>(null);
  const [folderExportResult, setFolderExportResult] = useState<BatchProjectExportFolderResult | null>(null);
  const [chapterExportResult, setChapterExportResult] = useState<BatchProjectExportChaptersResult | null>(null);
  const [mergeBgmClipId, setMergeBgmClipId] = useState<string>("");
  const [mergeBgmVolumeDb, setMergeBgmVolumeDb] = useState<number>(-14);
  const [mergeBgmDucking, setMergeBgmDucking] = useState<boolean>(true);

  // Inline audio playback state (segment or merged master)
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [audioPlaying, setAudioPlaying] = useState<boolean>(false);
  const [continuousPlayActive, setContinuousPlayActive] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [audioCurrentTime, setAudioCurrentTime] = useState<number>(0);
  const [audioDuration, setAudioDuration] = useState<number>(0);

  // Right project queue filters
  const [queueSearch, setQueueSearch] = useState<string>("");
  const [queueStatusFilter, setQueueStatusFilter] = useState<"all" | "active" | "completed" | "failed">("all");
  const [queueModeFilter, setQueueModeFilter] = useState<"all" | "narration" | "drama">("all");
  const [dragImportOver, setDragImportOver] = useState<boolean>(false);
  const draftRestoredRef = useRef<boolean>(false);

  // Action & feedback state
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isCloud = modelId === "doubao-web";
  const isDrama = projectMode === "drama";
  const modelInfo = useMemo(() => models.find((m) => m.id === modelId) ?? null, [models, modelId]);
  const llmConfigured = Boolean(globalLlmSettings.baseUrl?.trim() && globalLlmSettings.model?.trim());

  const compatibleLocalVoices = useMemo(
    () => customVoices.filter((v) => !v.modelBinding || v.modelBinding.modelId === modelId),
    [customVoices, modelId]
  );
  const selectedLocalVoice = useMemo(
    () => compatibleLocalVoices.find((v) => v.id === localVoiceId) ?? compatibleLocalVoices[0] ?? null,
    [compatibleLocalVoices, localVoiceId]
  );

  const filteredDoubaoVoices = useMemo(() => {
    const kw = doubaoVoiceQuery.trim().toLowerCase();
    if (!kw) return doubaoVoices;
    return doubaoVoices.filter(
      (v) =>
        v.name.toLowerCase().includes(kw) ||
        v.style_id.toLowerCase().includes(kw) ||
        v.tags.some((t) => t.toLowerCase().includes(kw))
    );
  }, [doubaoVoices, doubaoVoiceQuery]);

  const selectedDoubaoVoice = useMemo(
    () => doubaoVoices.find((v) => v.style_id === doubaoVoiceId) ?? doubaoVoices[0] ?? null,
    [doubaoVoices, doubaoVoiceId]
  );

  // Ensure default voice selections stay valid when catalogs arrive
  useEffect(() => {
    if (!localVoiceId && compatibleLocalVoices[0]) {
      setLocalVoiceId(compatibleLocalVoices[0].id);
    }
  }, [compatibleLocalVoices, localVoiceId]);

  useEffect(() => {
    if (!doubaoVoiceId && doubaoVoices[0]) {
      setDoubaoVoiceId(doubaoVoices[0].style_id);
    }
  }, [doubaoVoices, doubaoVoiceId]);

  // React to explicit incoming jump (e.g. from Cloud Workspace "批量配音" or Single tab carry-over)
  const lastHandledNonceRef = useRef<number>(-1);
  useEffect(() => {
    if (initialNonce <= 0 || initialNonce === lastHandledNonceRef.current) return;
    lastHandledNonceRef.current = initialNonce;
    if (preferredModelId) {
      setEditingProjectId(null);
      setModelId(preferredModelId);
      setResponseFormat(preferredModelId === "doubao-web" ? "mp3" : "wav");
      setMergeResult(null);
      setFolderExportResult(null);
      setTitle(
        `${preferredModelId === "doubao-web" ? "云端批量配音" : "批量配音"} ${new Date().toLocaleDateString("zh-CN")}`
      );
    }
    if (preferredVoiceId) {
      setLocalVoiceId(preferredVoiceId);
    }
    if (initialPasteText && initialPasteText.trim() && paragraphs.length === 0) {
      const split = splitTextIntoContinuousParagraphs(initialPasteText, {
        preset: "paragraph_balanced",
        isCloud: preferredModelId === "doubao-web"
      });
      if (split.length > 0) {
        setParagraphs(split.map((text) => ({ draftKey: nextDraftKey(), text })));
        setMessage(`已按自然段连续切分带入 ${split.length} 个段落，可直接检查或开始生成。`);
      }
    }
  }, [initialNonce, preferredModelId, preferredVoiceId, initialPasteText]);

  // Cleanup inline audio on unmount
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

  const editingProject = useMemo(
    () => projects.find((p) => p.id === editingProjectId) ?? null,
    [projects, editingProjectId]
  );

  const projectChapterCount = useMemo(() => {
    if (pageData?.chapters && pageData.chapters.length > 0) {
      return pageData.chapters.length;
    }
    if (!editingProject) return 1;
    const indices = new Set<number>();
    for (const seg of editingProject.segments) {
      indices.add(seg.chapter_index ?? 0);
    }
    return Math.max(1, indices.size);
  }, [editingProject, pageData]);

  const isLargeProject = useMemo(() => {
    if (!editingProject || projectMode === "drama") return false;
    return (
      editingProject.segments.length > LARGE_PROJECT_THRESHOLD ||
      projectChapterCount > 1 ||
      Boolean(editingProject.source_file_name)
    );
  }, [editingProject, projectMode, projectChapterCount]);

  const refreshSegmentPage = useCallback(
    async (projectId: string, opts?: { offset?: number; chapterIndex?: number | null; status?: string; consistency?: string; q?: string }) => {
      setPageLoading(true);
      try {
        const res = await fetchBatchProjectSegments(projectId, {
          chapterIndex: opts?.chapterIndex !== undefined ? opts.chapterIndex : selectedChapterIndex,
          status: opts?.status !== undefined ? opts.status : statusFilter,
          consistency: opts?.consistency !== undefined ? opts.consistency : consistencyFilter,
          q: opts?.q !== undefined ? opts.q : segmentQuery,
          offset: opts?.offset !== undefined ? opts.offset : pageOffset,
          limit: SEGMENT_PAGE_SIZE
        });
        setPageData(res);
      } catch {
        // Silent fallback on transient poll error
      } finally {
        setPageLoading(false);
      }
    },
    [selectedChapterIndex, statusFilter, consistencyFilter, segmentQuery, pageOffset]
  );

  // Auto-load & live-refresh current page whenever a large/book project is open or updates
  useEffect(() => {
    if (!editingProject || !isLargeProject) {
      setPageData(null);
      return;
    }
    void refreshSegmentPage(editingProject.id);
  }, [editingProject?.id, editingProject?.updated_at, isLargeProject, refreshSegmentPage]);

  const chaptersList: BatchChapterSummary[] = pageData?.chapters ?? [];

  // Build quick lookup from saved project segments by ID (for small-project inline mode)
  const savedSegmentsById = useMemo(() => {
    const map = new Map<string, BatchSegment>();
    if (!editingProject || isLargeProject) return map;
    for (const seg of editingProject.segments) {
      map.set(seg.id, seg);
    }
    return map;
  }, [editingProject, isLargeProject]);

  const projectLocked = Boolean(
    busyAction ||
      editingProject?.status === "queued" ||
      editingProject?.status === "running" ||
      editingProject?.status === "cancelling"
  );
  const canStop = editingProject?.status === "queued" || editingProject?.status === "running";
  const canResume = editingProject?.status === "cancelled";

  const validParagraphs = useMemo(
    () => paragraphs.filter((p) => p.text.trim().length > 0),
    [paragraphs]
  );
  const totalChars = useMemo(() => {
    if (isLargeProject && editingProject) {
      return editingProject.segments.reduce((sum, s) => sum + s.text.length, 0);
    }
    return validParagraphs.reduce((sum, p) => sum + p.text.trim().length, 0);
  }, [isLargeProject, editingProject, validParagraphs]);
  const totalEstimatedSeconds = useMemo(() => {
    if (isLargeProject && editingProject) {
      return Math.round(totalChars / 4.2);
    }
    return validParagraphs.reduce((sum, p) => sum + estimateParagraphSeconds(p.text), 0);
  }, [isLargeProject, editingProject, totalChars, validParagraphs]);

  const succeededCount = useMemo(
    () => (editingProject ? editingProject.segments.filter((s) => s.status === "succeeded").length : 0),
    [editingProject]
  );
  const failedCount = useMemo(
    () => (editingProject ? editingProject.segments.filter((s) => s.status === "failed").length : 0),
    [editingProject]
  );
  const consistencySummary = editingProject?.consistency_summary ?? null;

  const pastePreviewParagraphs = useMemo(
    () =>
      pasteSourceText.trim()
        ? splitTextIntoContinuousParagraphs(pasteSourceText, { preset: splitPreset, isCloud })
        : [],
    [pasteSourceText, splitPreset, isCloud]
  );

  const dramaPastePreview = useMemo(
    () => (dramaPasteText.trim() ? parseDramaScriptText(dramaPasteText) : { roles: [], lines: [] }),
    [dramaPasteText]
  );

  const roleColorByName = useMemo(() => {
    const map = new Map<string, string>();
    dramaRoles.forEach((r, idx) => {
      const name = r.roleName.trim();
      if (name) map.set(name, r.color || pickRoleColor(idx));
    });
    return map;
  }, [dramaRoles]);

  const lineCountByRole = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of paragraphs) {
      const sp = (p.speakerName || "").trim();
      if (sp) map.set(sp, (map.get(sp) ?? 0) + 1);
    }
    return map;
  }, [paragraphs]);

  const makeRoleDraft = useCallback(
    (
      roleName: string,
      index: number,
      opts?: { emotion?: string; persona?: string; color?: string; localVoiceId?: string; doubaoVoiceId?: string; speed?: number; pitch?: number }
    ): EditableDramaRole => {
      const fallbackLocal =
        compatibleLocalVoices[index % Math.max(1, compatibleLocalVoices.length)]?.id ??
        compatibleLocalVoices[0]?.id ??
        "";
      const fallbackCloud =
        doubaoVoices[index % Math.max(1, doubaoVoices.length)]?.style_id ??
        doubaoVoices[0]?.style_id ??
        "";
      return {
        roleKey: nextRoleKey(),
        roleName,
        color: opts?.color || pickRoleColor(index),
        localVoiceId: opts?.localVoiceId ?? fallbackLocal,
        doubaoVoiceId: opts?.doubaoVoiceId ?? fallbackCloud,
        emotion: opts?.emotion ?? "",
        speed: opts?.speed ?? 1.0,
        pitch: opts?.pitch ?? 0,
        persona: opts?.persona
      };
    },
    [compatibleLocalVoices, doubaoVoices]
  );

  const ensureDefaultDramaCast = useCallback(() => {
    setDramaRoles((prev) => {
      if (prev.length > 0) return prev;
      return [
        makeRoleDraft("旁白", 0, { emotion: "沉稳自然" }),
        makeRoleDraft("主角", 1, { emotion: "" }),
        makeRoleDraft("搭档", 2, { emotion: "" })
      ];
    });
  }, [makeRoleDraft]);

  const handleSwitchProjectMode = (nextMode: BatchProjectMode) => {
    if (nextMode === projectMode) return;
    if (projectLocked) return;
    setProjectMode(nextMode);
    setBookImportOpen(false);
    setPasteDrawerOpen(false);
    setDramaAiOpen(false);
    setDramaPasteOpen(false);
    setError(null);
    if (nextMode === "drama") {
      setMergeIncludeSpeakerInSrt(true);
      if (dramaRoles.length === 0) {
        ensureDefaultDramaCast();
      }
      if (!editingProjectId && (title.startsWith("批量配音") || title.startsWith("云端批量配音"))) {
        setTitle(`多角色剧情 ${new Date().toLocaleDateString("zh-CN")}`);
      }
      setParagraphs((prev) =>
        prev.map((p, i) => ({
          ...p,
          speakerName: p.speakerName || (dramaRoles[i % Math.max(1, dramaRoles.length)]?.roleName ?? "旁白"),
          pauseAfterMs: p.pauseAfterMs ?? 280
        }))
      );
    } else {
      setMergeIncludeSpeakerInSrt(false);
      if (!editingProjectId && title.startsWith("多角色剧情")) {
        setTitle(`${isCloud ? "云端批量配音" : "批量配音"} ${new Date().toLocaleDateString("zh-CN")}`);
      }
    }
  };

  const handleAddDramaRole = () => {
    const idx = dramaRoles.length;
    const baseName = idx === 0 ? "旁白" : `角色${idx}`;
    let candidate = baseName;
    let suffix = 2;
    while (dramaRoles.some((r) => r.roleName.trim() === candidate)) {
      candidate = `${baseName}_${suffix++}`;
    }
    setDramaRoles((prev) => [...prev, makeRoleDraft(candidate, idx)]);
  };

  const handleRenameDramaRole = (roleKey: string, nextName: string) => {
    const current = dramaRoles.find((r) => r.roleKey === roleKey);
    const oldName = current?.roleName ?? "";
    setDramaRoles((prev) => prev.map((r) => (r.roleKey === roleKey ? { ...r, roleName: nextName } : r)));
    if (oldName && oldName !== nextName) {
      setParagraphs((prev) =>
        prev.map((p) => (p.speakerName === oldName ? { ...p, speakerName: nextName } : p))
      );
    }
  };

  const handleRemoveDramaRole = (roleKey: string) => {
    if (dramaRoles.length <= 1) return;
    const target = dramaRoles.find((r) => r.roleKey === roleKey);
    const remaining = dramaRoles.filter((r) => r.roleKey !== roleKey);
    const fallbackName = remaining[0]?.roleName ?? "旁白";
    setDramaRoles(remaining);
    if (target) {
      setParagraphs((prev) =>
        prev.map((p) => (p.speakerName === target.roleName ? { ...p, speakerName: fallbackName } : p))
      );
    }
  };

  const handleAddDramaLine = (afterIndex?: number) => {
    const castNames = dramaRoles.map((r) => r.roleName.trim()).filter(Boolean);
    const fallbackNames = castNames.length > 0 ? castNames : ["旁白"];
    const refLine =
      afterIndex !== undefined ? paragraphs[afterIndex] : paragraphs[paragraphs.length - 1];
    let nextSpeaker = fallbackNames[0];
    if (refLine?.speakerName && fallbackNames.length > 1) {
      const currIdx = fallbackNames.indexOf(refLine.speakerName);
      nextSpeaker = fallbackNames[(currIdx + 1) % fallbackNames.length];
    }
    const newItem: EditableParagraph = {
      draftKey: nextDraftKey(),
      text: "",
      speakerName: nextSpeaker,
      emotion: "",
      pauseAfterMs: nextSpeaker === "旁白" ? 360 : 260
    };
    setParagraphs((prev) => {
      if (afterIndex === undefined) return [...prev, newItem];
      const copy = [...prev];
      copy.splice(afterIndex + 1, 0, newItem);
      return copy;
    });
  };

  const handleGenerateDramaWithLlm = async () => {
    if (!llmConfigured) {
      setError("请先在设置中心配置全局 LLM 接口地址与模型名，或先使用「粘贴剧本直解」/ 手动编排。");
      return;
    }
    if (!dramaAiTopic.trim()) {
      setError("请先输入剧情灵感、场景或对话梗概。");
      return;
    }
    setBusyAction("llm-drama");
    setError(null);
    setMessage(null);
    try {
      const existingRoleNames = dramaAiKeepCast
        ? dramaRoles.map((r) => r.roleName.trim()).filter(Boolean)
        : [];
      const generated = await generateLlmDramaScript(globalLlmSettings, {
        topic: dramaAiTopic.trim(),
        genre: dramaAiGenre,
        roles: existingRoleNames,
        lineCount: dramaAiLineCount,
        includeNarrator: dramaAiIncludeNarrator
      });
      const existingByName = new Map(dramaRoles.map((r) => [r.roleName.trim(), r]));
      const nextRoles: EditableDramaRole[] = generated.roles.map((r, idx) => {
        const reused = existingByName.get(r.name.trim());
        if (reused) {
          return {
            ...reused,
            emotion: reused.emotion || r.suggested_emotion || "",
            persona: r.persona || reused.persona
          };
        }
        return makeRoleDraft(r.name, idx, {
          emotion: r.suggested_emotion || "",
          persona: r.persona || ""
        });
      });
      setProjectMode("drama");
      setMergeIncludeSpeakerInSrt(true);
      setDramaRoles(nextRoles);
      setParagraphs(
        generated.lines.map((ln) => ({
          draftKey: nextDraftKey(),
          speakerName: ln.speaker,
          emotion: ln.emotion || "",
          pauseAfterMs: ln.pause_after_ms ?? 280,
          text: ln.text
        }))
      );
      if (!editingProjectId || title.startsWith("多角色剧情") || title.startsWith("批量配音") || title.startsWith("云端批量配音")) {
        setTitle(generated.title);
      }
      setDramaAiOpen(false);
      setMessage(
        `大模型（${generated.model}）已创作短剧《${generated.title}》：${nextRoles.length} 位角色 · ${generated.lines.length} 句台词，可调整各角色音色后一键生成。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "大模型生成剧情脚本失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyDramaPaste = (mode: "replace" | "append") => {
    if (dramaPastePreview.lines.length === 0) {
      setError("请按「角色：台词」或「[角色](情绪)：台词」格式粘贴剧本。");
      return;
    }
    const existingByName = new Map(dramaRoles.map((r) => [r.roleName.trim(), r]));
    const mergedRoles = mode === "append" ? [...dramaRoles] : [];
    const seen = new Set(mergedRoles.map((r) => r.roleName.trim()));
    dramaPastePreview.roles.forEach((parsedRole, idx) => {
      if (seen.has(parsedRole.name)) return;
      seen.add(parsedRole.name);
      const reused = existingByName.get(parsedRole.name);
      mergedRoles.push(
        reused ??
          makeRoleDraft(parsedRole.name, mergedRoles.length + idx, {
            emotion: parsedRole.suggestedEmotion
          })
      );
    });
    const nextLines: EditableParagraph[] = dramaPastePreview.lines.map((ln) => ({
      draftKey: nextDraftKey(),
      speakerName: ln.speaker,
      emotion: ln.emotion,
      pauseAfterMs: ln.pauseAfterMs,
      text: ln.text
    }));
    setProjectMode("drama");
    setMergeIncludeSpeakerInSrt(true);
    setDramaRoles(mergedRoles);
    setParagraphs((prev) => (mode === "append" ? [...prev, ...nextLines] : nextLines));
    setDramaPasteOpen(false);
    setDramaPasteText("");
    setError(null);
    setMessage(`已解析剧本：${mergedRoles.length} 位角色 · ${nextLines.length} 句台词。`);
  };

  const stopPreviewAudio = () => {
    const audio = previewAudioRef.current;
    if (audio) audio.pause();
    setAudioPlaying(false);
    setPlayingKey(null);
  };

  const togglePlayAudioUrl = async (key: string, audioUrl: string) => {
    const audio = previewAudioRef.current;
    if (!audio) return;
    if (playingKey === key && audioPlaying) {
      audio.pause();
      setAudioPlaying(false);
      return;
    }
    const resolved = toAudioUrl(audioUrl);
    if (playingKey !== key || audio.src !== resolved) {
      audio.src = resolved;
      setPlayingKey(key);
    }
    audio.playbackRate = playbackSpeed;
    try {
      await audio.play();
      setAudioPlaying(true);
    } catch (err) {
      setAudioPlaying(false);
      setError(err instanceof Error ? err.message : "无法播放该段落音频，文件可能已被移除。");
    }
  };

  useEffect(() => {
    if (previewAudioRef.current) {
      previewAudioRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed]);

  // Unsaved draft snapshot auto-restore & debounced persistence
  useEffect(() => {
    if (draftRestoredRef.current) return;
    draftRestoredRef.current = true;
    if (initialPasteText?.trim() || editingProjectId) return;
    try {
      const raw = window.localStorage.getItem("opentts-batch-unsaved-draft");
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        title?: string;
        projectMode?: BatchProjectMode;
        paragraphs?: EditableParagraph[];
      };
      if (Array.isArray(saved.paragraphs) && saved.paragraphs.some((p) => p.text?.trim())) {
        if (saved.title) setTitle(saved.title);
        if (saved.projectMode === "drama" || saved.projectMode === "narration") {
          setProjectMode(saved.projectMode);
        }
        setParagraphs(saved.paragraphs.map((p) => ({ ...p, draftKey: p.draftKey || nextDraftKey() })));
      }
    } catch {
      // ignore corrupted draft
    }
  }, [editingProjectId, initialPasteText]);

  useEffect(() => {
    if (editingProjectId) return;
    const hasContent = paragraphs.some((p) => p.text.trim().length > 0);
    const timer = window.setTimeout(() => {
      try {
        if (!hasContent) {
          window.localStorage.removeItem("opentts-batch-unsaved-draft");
        } else {
          window.localStorage.setItem(
            "opentts-batch-unsaved-draft",
            JSON.stringify({ title, projectMode, paragraphs: paragraphs.slice(0, 120) })
          );
        }
      } catch {
        // ignore quota errors
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [editingProjectId, paragraphs, projectMode, title]);

  const startContinuousFromSegment = async (segmentId: string, audioUrl: string) => {
    setContinuousPlayActive(true);
    await togglePlayAudioUrl(`seg:${segmentId}`, audioUrl);
  };

  const handleAudioEndedAdvance = () => {
    if (continuousPlayActive && playingKey?.startsWith("seg:") && editingProject) {
      const currentSegId = playingKey.slice(4);
      const playable = editingProject.segments.filter((s) => s.status === "succeeded" && s.result?.audio_url);
      const curIdx = playable.findIndex((s) => s.id === currentSegId);
      const nextSeg = curIdx >= 0 ? playable[curIdx + 1] : null;
      if (nextSeg?.result?.audio_url) {
        void togglePlayAudioUrl(`seg:${nextSeg.id}`, nextSeg.result.audio_url);
        return;
      }
    }
    setContinuousPlayActive(false);
    setAudioPlaying(false);
    setPlayingKey(null);
  };

  const handleExportDramaScript = () => {
    const lines = paragraphs
      .filter((p) => p.text.trim())
      .map((p) => {
        const speaker = (p.speakerName || "旁白").trim();
        const emo = p.emotion?.trim() ? `（${p.emotion.trim()}）` : "";
        return `${speaker}${emo}：${p.text.trim()}`;
      });
    if (!lines.length) return;
    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(title.trim() || "广播剧剧本").replace(/[\\/:*?"<>|]/g, "_")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    setMessage(`已导出 ${lines.length} 句广播剧剧本 TXT。`);
  };

  const handleDropImportFile = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragImportOver(false);
    if (projectLocked) return;
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".epub") || lower.endsWith(".docx")) {
      setPendingBookFile(file);
      setBookImportOpen(true);
      setMessage(`已拖入电子书/文档「${file.name}」，可点击「开始导入」解析章节。`);
      return;
    }
    if (lower.endsWith(".txt") || lower.endsWith(".srt") || lower.endsWith(".vtt") || lower.endsWith(".md")) {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = String(reader.result ?? "");
        const chunks = splitTextIntoContinuousParagraphs(raw, { preset: splitPreset, isCloud });
        if (chunks.length) {
          setParagraphs(chunks.map((text) => ({ draftKey: nextDraftKey(), text })));
          if (!title.trim() || title.startsWith("批量配音")) {
            setTitle(file.name.replace(/\.[^.]+$/, ""));
          }
          setMessage(`已拖入「${file.name}」并自动拆分为 ${chunks.length} 个连续段落。`);
        }
      };
      reader.readAsText(file, "utf-8");
    }
  };

  const filteredQueueProjects = useMemo(() => {
    const q = queueSearch.trim().toLowerCase();
    return projects.filter((project) => {
      if (queueModeFilter === "drama" && project.project_mode !== "drama") return false;
      if (queueModeFilter === "narration" && project.project_mode === "drama") return false;
      if (queueStatusFilter === "active" && !["queued", "running", "cancelling"].includes(project.status)) return false;
      if (queueStatusFilter === "completed" && project.status !== "completed") return false;
      if (queueStatusFilter === "failed" && !["failed", "cancelled"].includes(project.status)) return false;
      if (q && !project.title.toLowerCase().includes(q) && !project.model.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [projects, queueModeFilter, queueSearch, queueStatusFilter]);

  const handleSelectProject = (project: BatchProject) => {
    stopPreviewAudio();
    const nextMode: BatchProjectMode = project.project_mode === "drama" ? "drama" : "narration";
    setProjectMode(nextMode);
    setEditingProjectId(project.id);
    setTitle(project.title);
    setModelId(project.model);
    setAutoRerollDrift(Boolean(project.auto_reroll_drift));
    setSelectedChapterIndex(null);
    setStatusFilter("all");
    setConsistencyFilter("all");
    setSegmentQuery("");
    setPageOffset(0);
    setEditedPageTexts({});
    setBookImportOpen(false);
    setDramaAiOpen(false);
    setDramaPasteOpen(false);
    setMergeIncludeSpeakerInSrt(nextMode === "drama");

    if (nextMode === "drama") {
      const restoredRoles: EditableDramaRole[] = (project.roles ?? []).map((role, idx) => {
        const matchedLocal = customVoices.find((v) => v.referenceAudio === role.reference_audio);
        return {
          roleKey: nextRoleKey(),
          roleName: role.role_name,
          color: role.color || pickRoleColor(idx),
          localVoiceId: matchedLocal?.id ?? customVoices[idx % Math.max(1, customVoices.length)]?.id ?? "",
          doubaoVoiceId: role.voice ?? doubaoVoices[idx % Math.max(1, doubaoVoices.length)]?.style_id ?? "",
          emotion: role.emotion ?? "",
          speed: role.speed ?? 1.0,
          pitch: role.pitch ?? 0
        };
      });
      setDramaRoles(restoredRoles);
    } else {
      setDramaRoles([]);
    }

    const hasMultiCh = project.segments.some((s) => (s.chapter_index ?? 0) > 0);
    const large =
      nextMode !== "drama" &&
      (project.segments.length > LARGE_PROJECT_THRESHOLD || hasMultiCh || Boolean(project.source_file_name));
    if (large) {
      // Do not dump hundreds/thousands of novel segments into React editable state
      setParagraphs([]);
    } else {
      setParagraphs(
        project.segments.map((seg) => ({
          draftKey: nextDraftKey(),
          segmentId: seg.id,
          text: seg.text,
          speakerName: seg.speaker_name ?? undefined,
          emotion: seg.emotion ?? undefined,
          pauseAfterMs: seg.pause_after_ms ?? undefined
        }))
      );
    }
    if (project.model === "doubao-web") {
      if (project.voice) setDoubaoVoiceId(project.voice);
      setDoubaoRate(speedToDoubaoRate(project.speed || 1.0));
      setDoubaoPitch(project.pitch || 0);
      setResponseFormat(project.response_format === "wav" ? "wav" : "mp3");
    } else {
      const matchedVoice = customVoices.find((v) => v.referenceAudio === project.reference_audio);
      if (matchedVoice) setLocalVoiceId(matchedVoice.id);
      setEmotion(project.emotion ?? "");
      setSpeed(project.speed || 1.0);
      setResponseFormat("wav");
      if (project.model === "voxcpm2") {
        setCfg(project.cfg ?? 2.0);
        setInferenceSteps(project.inference_steps ?? 10);
        setNormalizeText(project.normalize ?? true);
        setDenoise(project.denoise ?? false);
      } else if (project.model === "breeze_tts2") {
        setBreezeCfg(project.cfg ?? 4.0);
      }
    }
    setMergeResult(null);
    setFolderExportResult(null);
    setChapterExportResult(null);
    setMergeChapterOnly(false);
    setError(null);
    setMessage(
      large
        ? `已载入大型后台项目「${project.title}」（共 ${project.segments.length} 段，已自动启用分章分页视图）`
        : `已载入项目「${project.title}」`
    );
  };

  const handleNewProject = () => {
    stopPreviewAudio();
    setEditingProjectId(null);
    setTitle(
      isDrama
        ? `多角色剧情 ${new Date().toLocaleDateString("zh-CN")}`
        : `${isCloud ? "云端批量配音" : "批量配音"} ${new Date().toLocaleDateString("zh-CN")}`
    );
    setParagraphs([]);
    if (isDrama) {
      setDramaRoles([
        makeRoleDraft("旁白", 0, { emotion: "沉稳自然" }),
        makeRoleDraft("主角", 1, { emotion: "" }),
        makeRoleDraft("搭档", 2, { emotion: "" })
      ]);
    }
    setPageData(null);
    setSelectedChapterIndex(null);
    setStatusFilter("all");
    setConsistencyFilter("all");
    setSegmentQuery("");
    setPageOffset(0);
    setEditedPageTexts({});
    setMergeResult(null);
    setFolderExportResult(null);
    setChapterExportResult(null);
    setMergeChapterOnly(false);
    setError(null);
    setMessage(null);
  };

  const handleDuplicateProject = (project: BatchProject) => {
    handleSelectProject(project);
    setEditingProjectId(null);
    setTitle(`${project.title} 副本`);
    if (project.segments.length <= LARGE_PROJECT_THRESHOLD || project.project_mode === "drama") {
      setParagraphs(
        project.segments.map((seg) => ({
          draftKey: nextDraftKey(),
          text: seg.text,
          speakerName: seg.speaker_name ?? undefined,
          emotion: seg.emotion ?? undefined,
          pauseAfterMs: seg.pause_after_ms ?? undefined
        }))
      );
      setMessage(`已复制「${project.title}」为新草稿，可直接修改并生成。`);
    } else {
      setParagraphs(project.segments.slice(0, LARGE_PROJECT_THRESHOLD).map((seg) => ({ draftKey: nextDraftKey(), text: seg.text })));
      setMessage(`原项目共 ${project.segments.length} 段，超长小说请使用「后台导入小说」重新建项。`);
    }
  };

  const handleImportFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    // Automatically steer EPUB or large (>24KB) TXT novels into backend direct parsing so the UI never freezes
    if (/\.epub$/i.test(file.name) || file.size > 24 * 1024) {
      setPendingBookFile(file);
      setBookImportOpen(true);
      setError(null);
      setMessage(`检测到长文本或电子书「${file.name}」（${formatBytesCompact(file.size)}），已切换至后台直接解析模式，无需塞入界面。`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      const chunks = splitTextIntoContinuousParagraphs(text, {
        preset: splitPreset,
        isCloud,
        fileName: file.name
      });
      if (chunks.length === 0) {
        setError("未从文件中识别到有效文本内容。");
        return;
      }
      setParagraphs(chunks.map((chunk) => ({ draftKey: nextDraftKey(), text: chunk })));
      if (!editingProjectId) {
        const stem = file.name.replace(/\.[^.]+$/, "").trim();
        if (stem) setTitle(stem.slice(0, 60));
      }
      setError(null);
      setMessage(`已按「${splitPreset === "subtitle_lines" ? "逐条字幕" : "自然段落连续切分"}」导入 ${chunks.length} 段：${file.name}`);
    };
    reader.onerror = () => setError("读取文本文件失败。");
    reader.readAsText(file, "utf-8");
  };

  const handlePickBookFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPendingBookFile(file);
    setBookImportOpen(true);
    setError(null);
  };

  const applyPasteSplit = (mode: "replace" | "append") => {
    if (pastePreviewParagraphs.length === 0) {
      setError("请先粘贴需要分段的文案内容。");
      return;
    }
    const items = pastePreviewParagraphs.map((text) => ({ draftKey: nextDraftKey(), text }));
    setParagraphs((prev) => (mode === "append" ? [...prev, ...items] : items));
    setPasteDrawerOpen(false);
    setPasteSourceText("");
    setError(null);
    setMessage(
      mode === "append"
        ? `已追加 ${items.length} 个连续段落。`
        : `已按自然段连续切分为 ${items.length} 个段落。`
    );
  };

  const handleRechunkExisting = () => {
    if (validParagraphs.length === 0) return;
    const combined = validParagraphs.map((p) => p.text.trim()).join("\n\n");
    const next = splitTextIntoContinuousParagraphs(combined, { preset: splitPreset, isCloud });
    if (next.length === 0) return;
    setParagraphs(next.map((text) => ({ draftKey: nextDraftKey(), text })));
    setMessage(`已按当前连续切分策略重新整理为 ${next.length} 个段落。`);
  };

  const moveParagraph = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= paragraphs.length) return;
    setParagraphs((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const mergeParagraphWithNext = (index: number) => {
    if (index < 0 || index >= paragraphs.length - 1) return;
    setParagraphs((prev) => {
      const left = prev[index].text.trim();
      const right = prev[index + 1].text.trim();
      const joined = left && right ? `${left}${/[。！？!?；;，,]$/.test(left) ? "" : "，"}${right}` : left || right;
      const next = [...prev];
      next.splice(index, 2, { draftKey: nextDraftKey(), text: joined });
      return next;
    });
  };

  const splitParagraphAtIndex = (index: number) => {
    const item = paragraphs[index];
    if (!item) return;
    const parts = splitParagraphAtBestBoundary(item.text);
    if (!parts) {
      setError("该段落较短，无需拆分。");
      return;
    }
    setParagraphs((prev) => {
      const next = [...prev];
      next.splice(
        index,
        1,
        { draftKey: nextDraftKey(), text: parts[0] },
        { draftKey: nextDraftKey(), text: parts[1] }
      );
      return next;
    });
  };

  const buildSynthesisParams = (): Omit<BatchProjectCreate, "title" | "segments"> | null => {
    if (isCloud) {
      if (!selectedDoubaoVoice?.style_id) {
        setError("请先选择一个云端豆包音色。");
        return null;
      }
      if (doubaoUsableCookies <= 0) {
        setError("当前没有可用的豆包云端账号，请先点击「登录豆包账号」。");
        return null;
      }
      return {
        model: "doubao-web",
        voice: selectedDoubaoVoice.style_id,
        speed: doubaoRateToSpeed(doubaoRate),
        pitch: doubaoPitch,
        response_format: responseFormat,
        auto_reroll_drift: autoRerollDrift,
        max_drift_rerolls: 2,
        max_retries: 2
      };
    }

    if (!selectedLocalVoice?.referenceAudio) {
      setError("请选择带参考音频的本地角色音色。");
      return null;
    }
    const refText = selectedLocalVoice.referenceText?.trim() || "";
    if (modelId === "breeze_tts2" && !refText) {
      setError("Breeze TTS 2 使用参考音色时必须先在音色库补齐参考文本。");
      return null;
    }
    const cleanEmotion =
      supportsRequestCapability(modelInfo ?? undefined, "control_prompt") && emotion.trim()
        ? emotion.trim()
        : undefined;

    return {
      model: modelId,
      response_format: "wav",
      reference_audio: selectedLocalVoice.referenceAudio,
      reference_text: supportsRequestCapability(modelInfo ?? undefined, "reference_text")
        ? refText || undefined
        : undefined,
      emotion: cleanEmotion,
      speed: hasFeature(modelInfo ?? undefined, "duration_control") ? speed : 1.0,
      cfg: modelId === "voxcpm2" ? cfg : modelId === "breeze_tts2" && cleanEmotion ? breezeCfg : undefined,
      inference_steps: modelId === "voxcpm2" ? inferenceSteps : undefined,
      normalize: modelId === "voxcpm2" ? normalizeText : undefined,
      denoise: modelId === "voxcpm2" ? denoise : undefined,
      auto_reroll_drift: autoRerollDrift,
      max_drift_rerolls: 2,
      max_retries: 2
    };
  };

  const buildDramaRoleConfigs = (): BatchRoleVoiceConfig[] | null => {
    const cleaned = dramaRoles.filter((r) => r.roleName.trim().length > 0);
    if (cleaned.length === 0) {
      setError("多角色剧情模式至少需要 1 位角色，请先点击「新增角色」或使用 AI 生成剧本。");
      return null;
    }
    const seenNames = new Set<string>();
    const configs: BatchRoleVoiceConfig[] = [];
    for (const role of cleaned) {
      const name = role.roleName.trim();
      if (seenNames.has(name)) {
        setError(`角色名称「${name}」重复，请区分不同角色名称。`);
        return null;
      }
      seenNames.add(name);
      if (isCloud) {
        const chosenVoice = doubaoVoices.find((v) => v.style_id === role.doubaoVoiceId) ?? doubaoVoices[0];
        if (!chosenVoice?.style_id) {
          setError(`请为角色「${name}」选择一个豆包云端音色。`);
          return null;
        }
        configs.push({
          role_name: name,
          color: role.color,
          voice: chosenVoice.style_id,
          speed: role.speed || 1.0,
          pitch: role.pitch || 0
        });
      } else {
        const chosenLocal = compatibleLocalVoices.find((v) => v.id === role.localVoiceId) ?? compatibleLocalVoices[0];
        if (!chosenLocal?.referenceAudio) {
          setError(`请为角色「${name}」选择一个带参考音频的本地音色。`);
          return null;
        }
        const refText = chosenLocal.referenceText?.trim() || "";
        if (modelId === "breeze_tts2" && !refText) {
          setError(`Breeze TTS 2 要求角色「${name}」所选音色先补齐参考文本。`);
          return null;
        }
        configs.push({
          role_name: name,
          color: role.color,
          reference_audio: chosenLocal.referenceAudio,
          reference_text: supportsRequestCapability(modelInfo ?? undefined, "reference_text")
            ? refText || undefined
            : undefined,
          emotion:
            supportsRequestCapability(modelInfo ?? undefined, "control_prompt") && role.emotion.trim()
              ? role.emotion.trim()
              : undefined,
          speed: hasFeature(modelInfo ?? undefined, "duration_control") ? role.speed || 1.0 : 1.0,
          pitch: 0
        });
      }
    }
    return configs;
  };

  const buildProjectPayload = (): BatchProjectCreate | null => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("请填写项目名称。");
      return null;
    }
    if (validParagraphs.length === 0) {
      setError(
        isDrama
          ? "请至少保留一句台词，可手动添加、粘贴剧本或点击「AI 生成剧本」。"
          : "请至少保留一个非空段落，可使用「后台导入小说」或「粘贴长文分段」。"
      );
      return null;
    }
    const synthParams = buildSynthesisParams();
    if (!synthParams) return null;

    if (isDrama) {
      const roleConfigs = buildDramaRoleConfigs();
      if (!roleConfigs) return null;
      const defaultRoleName = roleConfigs[0].role_name;
      return {
        title: cleanTitle,
        ...synthParams,
        project_mode: "drama",
        roles: roleConfigs,
        segments: validParagraphs.map((p) => ({
          id: p.segmentId,
          text: p.text.trim(),
          speaker_name: (p.speakerName || "").trim() || defaultRoleName,
          emotion:
            !isCloud && supportsRequestCapability(modelInfo ?? undefined, "control_prompt") && p.emotion?.trim()
              ? p.emotion.trim()
              : undefined,
          pause_after_ms: p.pauseAfterMs !== undefined ? Math.max(0, Math.min(3000, p.pauseAfterMs)) : undefined
        }))
      };
    }

    return {
      title: cleanTitle,
      ...synthParams,
      project_mode: "narration",
      roles: [],
      segments: validParagraphs.map((p) => ({ id: p.segmentId, text: p.text.trim() }))
    };
  };

  const handleBackendBookImport = async (autoRun: boolean) => {
    if (!pendingBookFile) {
      setError("请先选择一个本地 TXT 或 EPUB 小说文件。");
      return;
    }
    const synthParams = buildSynthesisParams();
    if (!synthParams) return;

    setBusyAction(autoRun ? "import-book-run" : "import-book");
    setError(null);
    setMessage(null);
    try {
      const stem = pendingBookFile.name.replace(/\.[^.]+$/, "").trim();
      const customTitle =
        title.trim() && !title.startsWith("批量配音") && !title.startsWith("云端批量配音")
          ? title.trim()
          : stem || "长篇小说配音";
      const imported = await importBatchBookFile({
        file: pendingBookFile,
        title: customTitle,
        model: synthParams.model,
        splitPreset,
        voice: synthParams.voice,
        referenceAudio: synthParams.reference_audio,
        referenceText: synthParams.reference_text,
        emotion: synthParams.emotion,
        speed: synthParams.speed,
        pitch: synthParams.pitch,
        responseFormat: synthParams.response_format,
        cfg: synthParams.cfg,
        inferenceSteps: synthParams.inference_steps,
        normalize: synthParams.normalize,
        denoise: synthParams.denoise,
        autoRerollDrift,
        maxDriftRerolls: 2,
        maxRetries: 2,
        includeChapterHeading: bookIncludeChapterHeading,
        autoRun
      });
      setBookImportOpen(false);
      setPendingBookFile(null);
      setEditingProjectId(imported.project.id);
      setTitle(imported.project.title);
      setParagraphs([]);
      setSelectedChapterIndex(null);
      setStatusFilter("all");
      setConsistencyFilter("all");
      setSegmentQuery("");
      setPageOffset(0);
      setEditedPageTexts({});
      setMergeResult(null);
      setFolderExportResult(null);
      setChapterExportResult(null);
      await onRefreshProjects();
      const warnSuffix = imported.warnings.length > 0 ? `（提示：${imported.warnings.join("；")}）` : "";
      setMessage(
        `后台已解析《${imported.project.title}》（${imported.encoding.toUpperCase()} · ${imported.chapter_count} 章 · ${imported.segment_count} 段 · ${imported.total_chars.toLocaleString()} 字）${
          autoRun ? "，已立即在后台开始串行配音并实时监测音色。" : "，文字全程后台托管不卡界面，点击下方「开始后台生成」即可开跑。"
        }${warnSuffix}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "后台解析小说文件失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSinglePagedSegment = async (segment: BatchSegment) => {
    if (!editingProject) return;
    const nextText = (editedPageTexts[segment.id] ?? segment.text).trim();
    if (!nextText) {
      setError("段落正文不能为空。");
      return;
    }
    setBusyAction(`patch-seg:${segment.id}`);
    setError(null);
    setMessage(null);
    try {
      await patchBatchSegmentText(editingProject.id, segment.id, nextText);
      setEditedPageTexts((prev) => {
        const copy = { ...prev };
        delete copy[segment.id];
        return copy;
      });
      await Promise.all([onRefreshProjects(), refreshSegmentPage(editingProject.id)]);
      setMessage(`已保存第 ${segment.position} 段修改（仅该段标为待重跑，其余已完成段落不受影响）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存单段文字失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveOrRun = async (shouldRun: boolean) => {
    if (isLargeProject && editingProject) {
      const cleanTitle = title.trim();
      if (!cleanTitle) {
        setError("请填写项目名称。");
        return;
      }
      const synthParams = buildSynthesisParams();
      if (!synthParams) return;
      setBusyAction(shouldRun ? "run" : "save");
      setError(null);
      setMessage(null);
      try {
        const updatePayload: BatchProjectUpdate = {
          title: cleanTitle,
          ...synthParams
        };
        const saved = await updateBatchProject(editingProject.id, updatePayload);
        if (shouldRun) {
          const pendingCount = saved.segments.filter((s) => s.status !== "succeeded").length;
          if (pendingCount === 0) {
            setMessage(`「${saved.title}」全部 ${saved.segments.length} 段均为最新结果，可直接导出有声书。`);
          } else {
            await runBatchProject(saved.id);
            setMessage(
              `「${saved.title}」已开始后台串行配音（剩余 ${pendingCount} 段，自动防休眠 + 实时音色监测）。`
            );
          }
        } else {
          setMessage(`已保存「${saved.title}」合成参数。`);
        }
        await onRefreshProjects();
      } catch (err) {
        setError(err instanceof Error ? err.message : "保存批量项目参数失败。");
      } finally {
        setBusyAction(null);
      }
      return;
    }

    const payload = buildProjectPayload();
    if (!payload) return;
    setBusyAction(shouldRun ? "run" : "save");
    setError(null);
    setMessage(null);
    try {
      const saved = editingProjectId
        ? await updateBatchProject(editingProjectId, payload)
        : await createBatchProject(payload);
      setEditingProjectId(saved.id);
      if (saved.segments.length <= LARGE_PROJECT_THRESHOLD || saved.project_mode === "drama") {
        setParagraphs(
          saved.segments.map((seg) => ({
            draftKey: nextDraftKey(),
            segmentId: seg.id,
            text: seg.text,
            speakerName: seg.speaker_name ?? undefined,
            emotion: seg.emotion ?? undefined,
            pauseAfterMs: seg.pause_after_ms ?? undefined
          }))
        );
      } else {
        setParagraphs([]);
      }
      if (shouldRun) {
        const pendingCount = saved.segments.filter((s) => s.status !== "succeeded").length;
        if (pendingCount === 0) {
          setMessage(`「${saved.title}」所有段落均为最新结果，无需重复生成。`);
        } else {
          await runBatchProject(saved.id);
          setMessage(
            `「${saved.title}」已开始串行生成 ${pendingCount} 个待处理段落（已完成的段落自动复用，结束后自动做段间音色检测）。`
          );
        }
      } else {
        setMessage(`已保存「${saved.title}」（未修改的已生成段落已自动保留）。`);
      }
      await onRefreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存批量项目失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunProjectAction = async (
    project: BatchProject,
    action: "run" | "retry" | "cancel" | "resume" | "delete"
  ) => {
    if (action === "delete") {
      const confirmed = await requestConfirmation({
        title: "删除批量项目记录？",
        message: `将移除项目「${project.title}」的任务记录。已生成的音频文件仍保留在输出目录中。`,
        confirmLabel: "删除记录",
        tone: "danger"
      });
      if (!confirmed) return;
    }
    setBusyAction(`${action}:${project.id}`);
    setError(null);
    setMessage(null);
    try {
      if (action === "run") {
        await runBatchProject(project.id);
        setMessage(`「${project.title}」已加入批量生成队列。`);
      } else if (action === "retry") {
        await retryBatchProject(project.id);
        setMessage(`「${project.title}」的失败段落已重新排队。`);
      } else if (action === "cancel") {
        const updated = await cancelBatchProject(project.id);
        setMessage(
          updated.status === "cancelling"
            ? `「${project.title}」将在当前段落完成后安全停止。`
            : `「${project.title}」已停止。`
        );
      } else if (action === "resume") {
        await resumeBatchProject(project.id);
        setMessage(`「${project.title}」已从断点继续生成。`);
      } else if (action === "delete") {
        await deleteBatchProject(project.id, false);
        if (editingProjectId === project.id) {
          handleNewProject();
        }
        setMessage(`已删除批量项目记录「${project.title}」。`);
      }
      await onRefreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作批量项目失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleTrialRunSelectedChapter = async () => {
    if (!editingProject || selectedChapterIndex === null) return;
    setBusyAction(`trial:${editingProject.id}:${selectedChapterIndex}`);
    setError(null);
    setMessage(null);
    try {
      await runBatchProject(editingProject.id, { chapter_indices: [selectedChapterIndex] });
      const ch = chaptersList.find((c) => c.chapter_index === selectedChapterIndex);
      setMessage(`已提交试跑「${ch?.chapter_title ?? `第 ${selectedChapterIndex + 1} 章`}」，完成后可试听验收再跑全本。`);
      await onRefreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : "按章节试跑失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteProjectWithFiles = async (project: BatchProject) => {
    const confirmed = await requestConfirmation({
      title: "删除项目并清理已生成音频？",
      message: `将永久移除项目「${project.title}」及其在输出目录中已生成的全部音频片段文件，无法恢复。`,
      confirmLabel: "删除记录并清盘",
      tone: "danger"
    });
    if (!confirmed) return;
    setBusyAction(`delete-files:${project.id}`);
    setError(null);
    setMessage(null);
    try {
      const res = await deleteBatchProject(project.id, true);
      if (editingProjectId === project.id) {
        handleNewProject();
      }
      setMessage(`已删除「${project.title}」并清理 ${res.deleted_files ?? 0} 个音频文件。`);
      await onRefreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : "清理批量项目失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRegenerateSingleSegment = async (segment: BatchSegment) => {
    if (!editingProject) return;
    setBusyAction(`regen:${segment.id}`);
    setError(null);
    setMessage(null);
    try {
      await regenerateBatchSegment(editingProject.id, segment.id);
      setMessage(`第 ${segment.position} 段已加入重抽队列（其余段落保持不变，完成后将自动重评音色一致度）。`);
      await onRefreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : "单段重抽失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckConsistency = async () => {
    if (!editingProject) return;
    setBusyAction("consistency");
    setError(null);
    setMessage(null);
    try {
      const updated = await checkBatchProjectConsistency(editingProject.id);
      const summary = updated.consistency_summary;
      await onRefreshProjects();
      if (summary && summary.checked_count > 0) {
        setMessage(
          `段间音色检测完成：综合一致度 ${summary.average_score ?? "-"} 分（${summary.consistent_count} 段一致，${summary.warning_count} 段略偏，${summary.drift_count} 段漂移）。`
        );
      } else {
        setMessage("当前还没有可检测的已生成音频段落。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "段间音色检测失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRegenerateFlagged = async (includeWarnings: boolean) => {
    if (!editingProject) return;
    setBusyAction("regen-flagged");
    setError(null);
    setMessage(null);
    try {
      await regenerateFlaggedBatchSegments(editingProject.id, includeWarnings);
      setMessage(
        includeWarnings
          ? "已将全部漂移与轻微偏移段落加入重抽队列。"
          : "已将全部音色漂移段落加入重抽队列。"
      );
      await onRefreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : "重抽异常段落失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleMergeMaster = async () => {
    if (!editingProject) return;
    setBusyAction("merge");
    setError(null);
    setMessage(null);
    try {
      const targetChapter = mergeChapterOnly && selectedChapterIndex !== null ? selectedChapterIndex : null;
      const res = await mergeBatchProjectAudio(editingProject.id, {
        pauseMs: mergePauseMs,
        normalizeLoudness: mergeNormalizeLoudness,
        trimSilence: mergeTrimSilence,
        outputFormat: mergeFormat,
        generateSrt: mergeGenerateSrt,
        includeSpeakerInSrt: mergeIncludeSpeakerInSrt,
        chapterIndex: targetChapter,
        bgmClipId: mergeBgmClipId || null,
        bgmVolumeDb: mergeBgmVolumeDb,
        bgmDuckingEnabled: mergeBgmDucking,
        bgmDuckingDb: 10
      });
      setMergeResult(res);
      setMessage(
        `${targetChapter !== null ? "单章" : "整轨"}流式合并完成：共 ${res.segment_count} 段，总长 ${formatDuration(res.duration_seconds)}${res.bgm_mixed ? "（已叠自动闪避 BGM）" : ""}${res.srt_path ? "，已同步生成精确 SRT 字幕" : ""}。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "整轨合并导出失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportChapters = async () => {
    if (!editingProject) return;
    setBusyAction("export-chapters");
    setError(null);
    setMessage(null);
    try {
      const res = await exportBatchProjectChapters(editingProject.id, {
        pauseMs: mergePauseMs,
        normalizeLoudness: mergeNormalizeLoudness,
        trimSilence: mergeTrimSilence,
        outputFormat: mergeFormat,
        generateSrt: mergeGenerateSrt,
        bgmClipId: mergeBgmClipId || null,
        bgmVolumeDb: mergeBgmVolumeDb,
        bgmDuckingEnabled: mergeBgmDucking,
        bgmDuckingDb: 10
      });
      setChapterExportResult(res);
      setMessage(
        `按章节有声书导出完成：共 ${res.chapter_count} 章（${mergeFormat.toUpperCase()}${mergeGenerateSrt ? " + SRT" : ""}），已输出至 ${res.export_dir}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "按章节导出有声书失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportFolder = async () => {
    if (!editingProject) return;
    setBusyAction("export-folder");
    setError(null);
    setMessage(null);
    try {
      const res = await exportBatchProjectFolder(editingProject.id, {
        includeMerged: true,
        pauseMs: mergePauseMs,
        normalizeLoudness: mergeNormalizeLoudness,
        trimSilence: mergeTrimSilence,
        outputFormat: mergeFormat,
        generateSrt: mergeGenerateSrt,
        includeSpeakerInSrt: mergeIncludeSpeakerInSrt
      });
      setFolderExportResult(res);
      setMessage(`已导出 ${res.segment_count} 条序号分轨及整轨成品至：${res.export_dir}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出分轨目录失败。");
    } finally {
      setBusyAction(null);
    }
  };

  const editingProgress = editingProject ? batchProjectProgress(editingProject) : null;
  const editingProgressPct =
    editingProgress && editingProgress.total > 0
      ? Math.round((editingProgress.completed / editingProgress.total) * 100)
      : 0;
  const totalPages = pageData ? Math.max(1, Math.ceil(pageData.filtered_total / SEGMENT_PAGE_SIZE)) : 1;
  const currentPage = Math.floor(pageOffset / SEGMENT_PAGE_SIZE) + 1;

  return (
    <section
      className={dragImportOver ? "batchUnifiedPanel dragOver" : "batchUnifiedPanel"}
      aria-label="统一批量配音工作台"
      onDragOver={(event) => { event.preventDefault(); if (!dragImportOver) setDragImportOver(true); }}
      onDragLeave={() => setDragImportOver(false)}
      onDrop={handleDropImportFile}
    >
      <audio
        ref={previewAudioRef}
        preload="metadata"
        onLoadedMetadata={(event) => setAudioDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
        onTimeUpdate={(event) => setAudioCurrentTime(event.currentTarget.currentTime)}
        onEnded={handleAudioEndedAdvance}
        onError={() => {
          setContinuousPlayActive(false);
          setAudioPlaying(false);
          setPlayingKey(null);
          setError("段落音频试听失败，请检查文件是否存在。");
        }}
      />
      <input
        ref={fileInputRef}
        className="hiddenFile"
        type="file"
        accept=".txt,.epub,.docx,.md,.srt,.vtt,text/plain"
        aria-label="选择批量文本或字幕文件"
        onChange={handleImportFile}
      />
      <input
        ref={bookFileInputRef}
        className="hiddenFile"
        type="file"
        accept=".txt,.epub,.docx,.md,.srt,.vtt,text/plain"
        aria-label="选择本地小说文件后台解析"
        onChange={handlePickBookFile}
      />

      {/* 顶部紧凑项目栏 */}
      <header className="batchUnifiedHeader">
        <div className="batchUnifiedTitle">
          <div className="batchUnifiedBadgeRow">
            <span className="batchWorkspaceEyebrow">
              {isCloud ? <Cloud size={13} /> : <Cpu size={13} />}
              {isCloud ? "云端" : "本地"}
            </span>
            <strong>{editingProject?.title ?? (title.trim() || "新建批量配音项目")}</strong>
            {editingProject && (
              <span className={`batchStatusPill ${editingProject.status}`}>
                {batchProjectStatusLabel(editingProject.status)}
              </span>
            )}
            {isLargeProject && (
              <span className="batchBookTag" title={editingProject?.source_file_name || "后台托管长文项目"}>
                <BookOpen size={11} />
                <span>{projectChapterCount > 1 ? `${projectChapterCount} 章` : "后台长文"}</span>
              </span>
            )}
            {editingProgress && (
              <small>
                {editingProgress.completed}/{editingProgress.total} 段
                {editingProgress.failed ? ` · ${editingProgress.failed} 失败` : ""}
              </small>
            )}
          </div>
        </div>

        <div className="batchUnifiedHeaderActions">
          <div className="batchModeSwitch" role="tablist" aria-label="批量创作模式">
            <button
              type="button"
              role="tab"
              aria-selected={!isDrama}
              className={!isDrama ? "active" : ""}
              disabled={projectLocked}
              onClick={() => handleSwitchProjectMode("narration")}
            >
              <FileText size={12} />
              <span>单人批量</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isDrama}
              className={isDrama ? "active" : ""}
              disabled={projectLocked}
              onClick={() => handleSwitchProjectMode("drama")}
            >
              <Users size={12} />
              <span>多角色剧情</span>
            </button>
          </div>
          {isDrama ? (
            <button
              type="button"
              className={dramaAiOpen ? "batchTinyBtn primary active" : "batchTinyBtn primary"}
              disabled={Boolean(busyAction)}
              onClick={() => setDramaAiOpen((v) => !v)}
            >
              <Wand2 size={13} />
              <span>AI 生成剧本</span>
            </button>
          ) : (
            <button
              type="button"
              className={bookImportOpen ? "batchTinyBtn primary active" : "batchTinyBtn primary"}
              disabled={Boolean(busyAction)}
              onClick={() => setBookImportOpen((v) => !v)}
            >
              <BookOpen size={13} />
              <span>后台导入小说</span>
            </button>
          )}
          <button type="button" className="batchTinyBtn" disabled={Boolean(busyAction)} onClick={handleNewProject}>
            <Plus size={13} />
            <span>新建</span>
          </button>
          <button type="button" className="batchTinyBtn" onClick={onOpenOutputDirectory}>
            <FolderOpen size={13} />
            <span>输出</span>
          </button>
        </div>
      </header>

      {editingProgress && editingProgress.total > 0 && (
        <div className="batchProgressStrip" role="progressbar" aria-valuenow={editingProgressPct} aria-valuemin={0} aria-valuemax={100}>
          <div className="batchProgressTrack">
            <span style={{ width: `${editingProgressPct}%` }} />
          </div>
          <small>{editingProgressPct}%（{editingProgress.completed}/{editingProgress.total} 段）</small>
        </div>
      )}

      {editingProject?.pause_reason && (
        <div className="batchPauseReasonBanner" role="alert">
          <AlertTriangle size={15} />
          <span>{editingProject.pause_reason}</span>
          <div className="batchPauseReasonActions">
            {editingProject.model === "doubao-web" && (
              <button type="button" className="batchTinyBtn" onClick={onOpenCloudAccounts}>
                <KeyRound size={12} />
                <span>检查云端账号</span>
              </button>
            )}
            {canResume && (
              <button
                type="button"
                className="batchTinyBtn primary"
                disabled={Boolean(busyAction)}
                onClick={() => void handleRunProjectAction(editingProject, "resume")}
              >
                <Play size={12} />
                <span>从断点继续</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="batchUnifiedLayout">
        {/* 主工作区：AI生剧/后台导书抽屉 + 显性参数/角色选角台 + 音色体检 + 台词/段落卡片 + 整轨合并 */}
        <section className="batchUnifiedMain">
          {isDrama && dramaAiOpen && (
            <div className="batchBookImportDrawer batchDramaAiDrawer">
              <div className="batchBookImportHead">
                <div className="batchBookImportTitle">
                  <Wand2 size={15} />
                  <strong>大模型一键创作多角色剧情脚本</strong>
                  <small>复用设置中心全局 LLM（{llmConfigured ? globalLlmSettings.model : "尚未配置"}）</small>
                </div>
                <button
                  type="button"
                  className="batchFeedbackClose"
                  aria-label="关闭 AI 生成剧本面板"
                  onClick={() => setDramaAiOpen(false)}
                >
                  <X size={14} />
                </button>
              </div>

              {!llmConfigured && (
                <div className="batchInlineWarn">
                  <AlertTriangle size={14} />
                  <span>尚未配置全局 LLM 接口地址与模型名，请先配置后再一键生剧。</span>
                  <button type="button" className="batchTinyBtn" onClick={onOpenLlmSettings}>
                    前往配置全局 LLM
                  </button>
                </div>
              )}

              <div className="batchGenreChips" role="group" aria-label="选择短剧题材">
                {DRAMA_GENRE_PRESETS.map((genre) => (
                  <button
                    key={genre}
                    type="button"
                    className={dramaAiGenre === genre ? "active" : ""}
                    disabled={Boolean(busyAction)}
                    onClick={() => setDramaAiGenre(genre)}
                  >
                    {genre}
                  </button>
                ))}
              </div>

              <textarea
                className="batchDramaTopicInput"
                rows={3}
                disabled={Boolean(busyAction)}
                value={dramaAiTopic}
                placeholder="输入剧情灵感、场景冲突或想讲的故事，例如：深夜便利店里，加班的程序员偶遇自称来自十年前的神秘顾客，两人在关东煮的热气里聊出一个意想不到的秘密…"
                onChange={(event) => setDramaAiTopic(event.target.value)}
              />

              <div className="batchBookOptionsRow">
                <label className="batchCompactNumber">
                  <span>台词轮次</span>
                  <input
                    type="number"
                    min={4}
                    max={26}
                    step={2}
                    disabled={Boolean(busyAction)}
                    value={dramaAiLineCount}
                    onChange={(event) =>
                      setDramaAiLineCount(Math.max(4, Math.min(26, Number(event.target.value) || 10)))
                    }
                  />
                  <span>句</span>
                </label>
                <label className="batchCheckChip">
                  <input
                    type="checkbox"
                    disabled={Boolean(busyAction)}
                    checked={dramaAiIncludeNarrator}
                    onChange={(event) => setDramaAiIncludeNarrator(event.target.checked)}
                  />
                  <span>包含旁白</span>
                </label>
                {dramaRoles.length > 0 && (
                  <label className="batchCheckChip">
                    <input
                      type="checkbox"
                      disabled={Boolean(busyAction)}
                      checked={dramaAiKeepCast}
                      onChange={(event) => setDramaAiKeepCast(event.target.checked)}
                    />
                    <span>沿用当前角色名</span>
                  </label>
                )}
              </div>

              <div className="batchBookFooter">
                <button
                  type="button"
                  className="batchTinyBtn"
                  disabled={Boolean(busyAction)}
                  onClick={() => setDramaAiOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="batchTinyBtn primary"
                  disabled={Boolean(busyAction) || !dramaAiTopic.trim()}
                  onClick={() => void handleGenerateDramaWithLlm()}
                >
                  {busyAction === "llm-drama" ? <Loader2 className="spin" size={13} /> : <Sparkles size={13} />}
                  <span>{busyAction === "llm-drama" ? "大模型创作中…" : "生成多角色剧本"}</span>
                </button>
              </div>
            </div>
          )}

          {!isDrama && bookImportOpen && (
            <div className="batchBookImportDrawer">
              <div className="batchBookImportHead">
                <div className="batchBookImportTitle">
                  <BookOpen size={15} />
                  <strong>后台直接导入长篇小说 / 电子书（TXT / EPUB）</strong>
                </div>
                <button
                  type="button"
                  className="batchFeedbackClose"
                  aria-label="关闭小说导入面板"
                  onClick={() => setBookImportOpen(false)}
                >
                  <X size={14} />
                </button>
              </div>
              <p className="batchBookImportDesc">
                文件直接交给本地后台解析（自动兼容 UTF-8 / UTF-16 / GB18030 编码与 EPUB 章节，最高支持 5,000 段），不会把几十万字塞进界面造成卡顿。使用下方当前选定的引擎与音色建项。
              </p>

              <div className="batchBookFileRow">
                <button
                  type="button"
                  className="batchTinyBtn"
                  disabled={Boolean(busyAction)}
                  onClick={() => bookFileInputRef.current?.click()}
                >
                  <Upload size={13} />
                  <span>{pendingBookFile ? "更换文件" : "选择 TXT / EPUB 小说文件"}</span>
                </button>
                {pendingBookFile ? (
                  <span className="batchBookPickedMeta">
                    <strong>{pendingBookFile.name}</strong>
                    <small>{formatBytesCompact(pendingBookFile.size)}</small>
                  </span>
                ) : (
                  <span className="batchBookPickedHint">支持 .txt / .epub / .md / .srt / .vtt（最大 25 MB）</span>
                )}
              </div>

              <div className="batchBookOptionsRow">
                <select
                  className="batchPresetSelect"
                  aria-label="小说切分策略"
                  disabled={Boolean(busyAction)}
                  value={splitPreset}
                  onChange={(event) => setSplitPreset(event.target.value as BatchSplitPreset)}
                >
                  <option value="paragraph_balanced">
                    自然段连续（推荐 · {isCloud ? "~320" : "~240"} 字/段）
                  </option>
                  <option value="paragraph_long">
                    长段落连读（{isCloud ? "~440" : "~340"} 字/段）
                  </option>
                  <option value="paragraph_strict">严格按空行自然段</option>
                  <option value="subtitle_lines">逐条字幕分段</option>
                </select>
                <label className="batchCheckChip">
                  <input
                    type="checkbox"
                    checked={bookIncludeChapterHeading}
                    disabled={Boolean(busyAction)}
                    onChange={(event) => setBookIncludeChapterHeading(event.target.checked)}
                  />
                  <span>朗读章节标题</span>
                </label>
                <label className="batchCheckChip">
                  <input
                    type="checkbox"
                    checked={autoRerollDrift}
                    disabled={Boolean(busyAction)}
                    onChange={(event) => setAutoRerollDrift(event.target.checked)}
                  />
                  <span>音色漂移自动重抽</span>
                </label>
              </div>

              <div className="batchBookFooter">
                <button
                  type="button"
                  className="batchTinyBtn"
                  disabled={Boolean(busyAction) || !pendingBookFile}
                  onClick={() => void handleBackendBookImport(false)}
                >
                  {busyAction === "import-book" ? <Loader2 className="spin" size={13} /> : <Save size={13} />}
                  <span>仅后台解析建项</span>
                </button>
                <button
                  type="button"
                  className="batchTinyBtn primary"
                  disabled={Boolean(busyAction) || !pendingBookFile}
                  onClick={() => void handleBackendBookImport(true)}
                >
                  {busyAction === "import-book-run" ? <Loader2 className="spin" size={13} /> : <Play size={13} />}
                  <span>后台解析并立即配音</span>
                </button>
              </div>
            </div>
          )}

          {/* 1. 显性合成参数配置卡 */}
          <div className="batchCard">
            <div className="batchCardHead">
              <div className="batchCardTitle">
                <SlidersHorizontal size={15} />
                <strong>引擎与合成参数</strong>
                <small>所有参数显式随项目保存，不受单句创作台残留影响</small>
              </div>
              <div className="batchCardHeadRight">
                <label
                  className="batchCheckChip"
                  title="每段生成后实时做声学音色体检，发现明显漂移时自动重抽并保留最高分版本（最多 2 次）"
                >
                  <input
                    type="checkbox"
                    disabled={projectLocked}
                    checked={autoRerollDrift}
                    onChange={(event) => setAutoRerollDrift(event.target.checked)}
                  />
                  <span>漂移自动重抽</span>
                </label>
                {!isCloud && (
                  <button
                    type="button"
                    className="batchTinyBtn"
                    onClick={() => setAdvancedOpen((v) => !v)}
                  >
                    <span>{advancedOpen ? "收起进阶参数" : "展开进阶参数"}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="batchConfigGrid">
              <label className="batchCompactField">
                <span>项目名称</span>
                <input
                  value={title}
                  maxLength={120}
                  disabled={projectLocked}
                  placeholder="例如：第 12 期口播配音"
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>

              <label className="batchCompactField">
                <span>合成引擎（本地 / 云端）</span>
                <select
                  value={modelId}
                  disabled={projectLocked}
                  onChange={(event) => {
                    const nextModel = event.target.value;
                    setModelId(nextModel);
                    if (nextModel === "doubao-web") {
                      setResponseFormat("mp3");
                    } else {
                      setResponseFormat("wav");
                      const compatible = customVoices.find(
                        (v) => v.id === localVoiceId && (!v.modelBinding || v.modelBinding.modelId === nextModel)
                      ) ?? customVoices.find((v) => !v.modelBinding || v.modelBinding.modelId === nextModel);
                      setLocalVoiceId(compatible?.id ?? "");
                    }
                  }}
                >
                  <optgroup label="本地语音引擎（离线隐私 / 克隆音色）">
                    {localModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        [本地] {m.display_name}
                      </option>
                    ))}
                  </optgroup>
                  {cloudModel && (
                    <optgroup label="云端语音引擎（豆包网页通道）">
                      <option value="doubao-web">[云端] {cloudModel.display_name || "豆包云端 TTS"}</option>
                    </optgroup>
                  )}
                </select>
              </label>

              {!isCloud ? (
                isDrama ? (
                  <div className="batchCompactField">
                    <span>多角色配音阵容</span>
                    <div className="batchCloudStatus ok">
                      <Users size={14} />
                      <span>{dramaRoles.length} 位角色 · 独立检测</span>
                    </div>
                  </div>
                ) : (
                  <label className="batchCompactField">
                    <span>角色音色</span>
                    <select
                      value={selectedLocalVoice?.id ?? ""}
                      disabled={projectLocked || compatibleLocalVoices.length === 0}
                      onChange={(event) => setLocalVoiceId(event.target.value)}
                    >
                      {compatibleLocalVoices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}{v.referenceText ? " · 含参考原文" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                )
              ) : (
                <div className="batchCompactField">
                  <span>云端账号状态</span>
                  <div className={doubaoUsableCookies > 0 ? "batchCloudStatus ok" : "batchCloudStatus warn"}>
                    {doubaoUsableCookies > 0 ? (
                      <>
                        <ShieldCheck size={14} />
                        <span>{doubaoUsableCookies} 个云端账号可用</span>
                      </>
                    ) : (
                      <button type="button" className="batchInlineLinkBtn" onClick={onOpenCloudAccounts}>
                        <KeyRound size={13} />
                        <span>无可用账号 · 去登录</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {!isDrama ? (
              isCloud ? (
                <div className="batchCloudParamBlock">
                  <div className="batchVoiceSelectCombo">
                    <div className="batchVoiceSearchInline">
                      <Search size={13} />
                      <input
                        type="text"
                        value={doubaoVoiceQuery}
                        disabled={projectLocked}
                      placeholder="筛选豆包音色…"
                      onChange={(event) => setDoubaoVoiceQuery(event.target.value)}
                    />
                  </div>
                  <select
                    className="batchCompactSelect"
                    aria-label="选择豆包云端音色"
                    value={selectedDoubaoVoice?.style_id ?? ""}
                    disabled={projectLocked || filteredDoubaoVoices.length === 0}
                    onChange={(event) => setDoubaoVoiceId(event.target.value)}
                  >
                    {filteredDoubaoVoices.map((v) => (
                      <option key={v.style_id} value={v.style_id}>
                        {v.name}（{v.gender} · {v.tags.slice(0, 2).join("/")}）
                      </option>
                    ))}
                  </select>
                </div>

                <div className="batchInlineControlsRow">
                  <label className="batchCompactSlider">
                    <span>语速 <strong>{doubaoRate > 0 ? `+${doubaoRate}` : doubaoRate}</strong></span>
                    <input
                      type="range"
                      min={-50}
                      max={100}
                      step={5}
                      disabled={projectLocked}
                      value={doubaoRate}
                      onChange={(event) => setDoubaoRate(Number(event.target.value))}
                    />
                  </label>
                  <label className="batchCompactSlider">
                    <span>音调 <strong>{doubaoPitch > 0 ? `+${doubaoPitch}` : doubaoPitch}</strong></span>
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={1}
                      disabled={projectLocked}
                      value={doubaoPitch}
                      onChange={(event) => setDoubaoPitch(Number(event.target.value))}
                    />
                  </label>
                  <div className="batchFormatToggleWrap">
                    <span>输出格式</span>
                    <div className="batchSegmentedBtns">
                      {(["mp3", "wav"] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          disabled={projectLocked}
                          className={responseFormat === fmt ? "active" : ""}
                          onClick={() => setResponseFormat(fmt)}
                        >
                          {fmt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="batchLocalParamBlock">
                {!selectedLocalVoice?.referenceAudio && (
                  <div className="batchInlineWarn">
                    <AlertTriangle size={14} />
                    <span>当前角色缺少参考音频，请先在左侧音色库选择或导入带样音的角色。</span>
                  </div>
                )}

                {advancedOpen && (
                  <>
                    {supportsRequestCapability(modelInfo ?? undefined, "control_prompt") && (
                      <label className="batchCompactField">
                        <span>风格 / 情绪指令（可选）</span>
                        <input
                          value={emotion}
                          disabled={projectLocked}
                          placeholder="留空保持自然克隆原声，例如：沉稳温暖、娓娓道来"
                          onChange={(event) => setEmotion(event.target.value)}
                        />
                      </label>
                    )}
                    <div className="batchInlineControlsRow">
                      {modelId === "voxcpm2" && (
                        <>
                          <label className="batchCompactSlider">
                            <span>CFG <strong>{cfg.toFixed(1)}</strong></span>
                            <input
                              type="range"
                              min={1.0}
                              max={3.0}
                              step={0.1}
                              disabled={projectLocked}
                              value={cfg}
                              onChange={(event) => setCfg(Number(event.target.value))}
                            />
                          </label>
                          <label className="batchCompactSlider">
                            <span>推理步数 <strong>{inferenceSteps}</strong></span>
                            <input
                              type="range"
                              min={4}
                              max={30}
                              step={1}
                              disabled={projectLocked}
                              value={inferenceSteps}
                              onChange={(event) => setInferenceSteps(Number(event.target.value))}
                            />
                          </label>
                          <label className="batchCheckChip">
                            <input
                              type="checkbox"
                              disabled={projectLocked}
                              checked={normalizeText}
                              onChange={(event) => setNormalizeText(event.target.checked)}
                            />
                            <span>文本正则化</span>
                          </label>
                          <label className="batchCheckChip">
                            <input
                              type="checkbox"
                              disabled={projectLocked}
                              checked={denoise}
                              onChange={(event) => setDenoise(event.target.checked)}
                            />
                            <span>参考降噪</span>
                          </label>
                        </>
                      )}
                      {modelId === "breeze_tts2" && (
                        <label className="batchCompactSlider">
                          <span>Breeze CFG <strong>{breezeCfg.toFixed(1)}</strong></span>
                          <input
                            type="range"
                            min={1.0}
                            max={6.0}
                            step={0.2}
                            disabled={projectLocked}
                            value={breezeCfg}
                            onChange={(event) => setBreezeCfg(Number(event.target.value))}
                          />
                        </label>
                      )}
                      {hasFeature(modelInfo ?? undefined, "duration_control") && (
                        <label className="batchCompactSlider">
                          <span>语速 <strong>{speed.toFixed(2)}×</strong></span>
                          <input
                            type="range"
                            min={0.6}
                            max={1.6}
                            step={0.05}
                            disabled={projectLocked}
                            value={speed}
                            onChange={(event) => setSpeed(Number(event.target.value))}
                          />
                        </label>
                      )}
                    </div>
                  </>
                )}
              </div>
              )
            ) : (
              <div className="batchDramaCastSection">
                <div className="batchDramaCastHead">
                  <div className="batchDramaCastTitle">
                    <Users size={14} />
                    <strong>角色选角表（{dramaRoles.length} 位）</strong>
                    <small>每个角色独立绑定音色；修改某个角色音色时仅重跑该角色台词</small>
                  </div>
                  <div className="batchDramaCastHeadActions">
                    {isCloud && (
                      <div className="batchSegmentedBtns">
                        {(["mp3", "wav"] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            disabled={projectLocked}
                            className={responseFormat === fmt ? "active" : ""}
                            onClick={() => setResponseFormat(fmt)}
                          >
                            {fmt.toUpperCase()}
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      className="batchTinyBtn"
                      disabled={paragraphs.every((p) => !p.text.trim())}
                      title="将当前剧情台词导出为 角色（情绪）：台词 格式 TXT"
                      onClick={handleExportDramaScript}
                    >
                      <Download size={12} />
                      <span>导出剧本</span>
                    </button>
                    <button
                      type="button"
                      className="batchTinyBtn"
                      disabled={projectLocked || dramaRoles.length >= 16}
                      onClick={handleAddDramaRole}
                    >
                      <Plus size={12} />
                      <span>新增角色</span>
                    </button>
                  </div>
                </div>

                <div className="batchDramaCastList">
                  {dramaRoles.map((role, rIdx) => {
                    const count = lineCountByRole.get(role.roleName.trim()) ?? 0;
                    return (
                      <div key={role.roleKey} className="batchDramaRoleRow">
                        <button
                          type="button"
                          className="batchRoleColorDot"
                          style={{ background: role.color }}
                          disabled={projectLocked}
                          title="点击切换角色标识色"
                          onClick={() => {
                            const currIdx = DRAMA_ROLE_PALETTE.indexOf(
                              role.color as (typeof DRAMA_ROLE_PALETTE)[number]
                            );
                            const nextColor =
                              DRAMA_ROLE_PALETTE[((currIdx >= 0 ? currIdx : rIdx) + 1) % DRAMA_ROLE_PALETTE.length];
                            setDramaRoles((prev) =>
                              prev.map((item) =>
                                item.roleKey === role.roleKey ? { ...item, color: nextColor } : item
                              )
                            );
                          }}
                        />

                        <input
                          className="batchRoleNameInput"
                          aria-label="角色名称"
                          maxLength={24}
                          disabled={projectLocked}
                          value={role.roleName}
                          placeholder="角色名"
                          title={role.persona || "角色名称"}
                          onChange={(event) => handleRenameDramaRole(role.roleKey, event.target.value)}
                        />

                        {isCloud ? (
                          <select
                            className="batchRoleVoiceSelect"
                            aria-label={`${role.roleName}云端音色`}
                            disabled={projectLocked || doubaoVoices.length === 0}
                            value={role.doubaoVoiceId}
                            onChange={(event) => {
                              const nextVoice = event.target.value;
                              setDramaRoles((prev) =>
                                prev.map((item) =>
                                  item.roleKey === role.roleKey ? { ...item, doubaoVoiceId: nextVoice } : item
                                )
                              );
                            }}
                          >
                            {doubaoVoices.map((v) => (
                              <option key={v.style_id} value={v.style_id}>
                                {v.name}（{v.gender} · {v.tags.slice(0, 2).join("/")}）
                              </option>
                            ))}
                          </select>
                        ) : (
                          <select
                            className="batchRoleVoiceSelect"
                            aria-label={`${role.roleName}本地音色`}
                            disabled={projectLocked || compatibleLocalVoices.length === 0}
                            value={role.localVoiceId}
                            onChange={(event) => {
                              const nextVoice = event.target.value;
                              setDramaRoles((prev) =>
                                prev.map((item) =>
                                  item.roleKey === role.roleKey ? { ...item, localVoiceId: nextVoice } : item
                                )
                              );
                            }}
                          >
                            {compatibleLocalVoices.map((v) => (
                              <option key={v.id} value={v.id}>
                                {v.name}{v.referenceText ? " · 含原文" : ""}
                              </option>
                            ))}
                          </select>
                        )}

                        {!isCloud && (() => {
                          const boundVoice = compatibleLocalVoices.find((v) => v.id === role.localVoiceId);
                          const refId = boundVoice?.activeReferenceId ?? boundVoice?.references?.[0]?.id;
                          if (!boundVoice || !refId) return null;
                          const auditionKey = `role:${role.roleKey}`;
                          const isAuditioning = playingKey === auditionKey && audioPlaying;
                          return (
                            <button
                              type="button"
                              className="batchTinyBtn"
                              title={`试听角色「${role.roleName}」绑定的本地音色样音`}
                              onClick={() => {
                                setContinuousPlayActive(false);
                                void togglePlayAudioUrl(auditionKey, toVoiceReferenceAudioUrl(boundVoice.id, refId));
                              }}
                            >
                              {isAuditioning ? <Pause size={12} /> : <Play size={12} />}
                              <span>{isAuditioning ? "停" : "试听"}</span>
                            </button>
                          );
                        })()}

                        {!isCloud && supportsRequestCapability(modelInfo ?? undefined, "control_prompt") && (
                          <input
                            className="batchRoleEmotionInput"
                            aria-label={`${role.roleName}默认情绪`}
                            maxLength={60}
                            disabled={projectLocked}
                            value={role.emotion}
                            placeholder="默认语气（可选）"
                            onChange={(event) => {
                              const nextEmo = event.target.value;
                              setDramaRoles((prev) =>
                                prev.map((item) =>
                                  item.roleKey === role.roleKey ? { ...item, emotion: nextEmo } : item
                                )
                              );
                            }}
                          />
                        )}

                        {isCloud && (
                          <label className="batchRoleMiniNum" title="角色音调 (-12~+12)">
                            <span>调</span>
                            <input
                              type="number"
                              min={-12}
                              max={12}
                              disabled={projectLocked}
                              value={role.pitch}
                              onChange={(event) => {
                                const val = Math.max(-12, Math.min(12, Number(event.target.value) || 0));
                                setDramaRoles((prev) =>
                                  prev.map((item) =>
                                    item.roleKey === role.roleKey ? { ...item, pitch: val } : item
                                  )
                                );
                              }}
                            />
                          </label>
                        )}

                        <span className="batchRoleLineCount">{count} 句</span>

                        <button
                          type="button"
                          className="batchIconMini danger"
                          disabled={projectLocked || dramaRoles.length <= 1}
                          title="移除角色"
                          onClick={() => handleRemoveDramaRole(role.roleKey)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 2. 段间音色一致性检测与成品合并条（有已生成段落即出现） */}
          {editingProject && succeededCount > 0 && (
            <div className="batchCard batchConsistencyCard">
              <div className="batchConsistencyTop">
                <div className="batchConsistencyStats">
                  <Activity size={16} />
                  <strong>段间音色检测</strong>
                  {consistencySummary && consistencySummary.checked_count > 0 ? (
                    <>
                      <span
                        className={`batchScoreBadge ${
                          consistencySummary.drift_count > 0
                            ? "drift"
                            : consistencySummary.warning_count > 0
                              ? "warning"
                              : "consistent"
                        }`}
                      >
                        综合一致度 {consistencySummary.average_score?.toFixed(1) ?? "-"} 分
                      </span>
                      <span className="batchStatPill ok">✓ {consistencySummary.consistent_count} 一致</span>
                      {consistencySummary.warning_count > 0 && (
                        <span className="batchStatPill warn">⚠ {consistencySummary.warning_count} 略偏</span>
                      )}
                      {consistencySummary.drift_count > 0 && (
                        <span className="batchStatPill drift">✕ {consistencySummary.drift_count} 漂移</span>
                      )}
                      {consistencySummary.reference_checked && (
                        <small>已比对参考音色 + 相邻段衔接</small>
                      )}
                    </>
                  ) : (
                    <small>可检测相邻段落音色跳变、音高偏移、音量突变与语速异常</small>
                  )}
                </div>

                <div className="batchConsistencyActions">
                  <button
                    type="button"
                    className="batchTinyBtn"
                    disabled={projectLocked}
                    onClick={() => void handleCheckConsistency()}
                  >
                    {busyAction === "consistency" ? <Loader2 className="spin" size={13} /> : <Activity size={13} />}
                    <span>{consistencySummary?.checked_count ? "重新检测" : "立即检测音色"}</span>
                  </button>
                  {consistencySummary && consistencySummary.drift_count > 0 && (
                    <button
                      type="button"
                      className="batchTinyBtn danger"
                      disabled={projectLocked}
                      onClick={() => void handleRegenerateFlagged(false)}
                    >
                      {busyAction === "regen-flagged" ? <Loader2 className="spin" size={13} /> : <RotateCw size={13} />}
                      <span>重抽 {consistencySummary.drift_count} 个漂移段</span>
                    </button>
                  )}
                  {consistencySummary &&
                    consistencySummary.drift_count === 0 &&
                    consistencySummary.warning_count > 0 && (
                      <button
                        type="button"
                        className="batchTinyBtn"
                        disabled={projectLocked}
                        onClick={() => void handleRegenerateFlagged(true)}
                      >
                        <RotateCw size={13} />
                        <span>重抽 {consistencySummary.warning_count} 个略偏段</span>
                      </button>
                    )}
                  <button
                    type="button"
                    className={mergeOpen ? "batchTinyBtn primary active" : "batchTinyBtn primary"}
                    onClick={() => setMergeOpen((v) => !v)}
                  >
                    <Download size={13} />
                    <span>整轨合并 / 导出</span>
                  </button>
                </div>
              </div>

              {mergeOpen && (
                <div className="batchMergeDrawer">
                  <div className="batchMergeOptions">
                    <label className="batchCompactNumber">
                      <span>段落停顿</span>
                      <input
                        type="number"
                        min={0}
                        max={2500}
                        step={50}
                        value={mergePauseMs}
                        onChange={(event) => setMergePauseMs(Math.max(0, Math.min(2500, Number(event.target.value) || 0)))}
                      />
                      <span>ms</span>
                    </label>
                    <label className="batchCheckChip">
                      <input
                        type="checkbox"
                        checked={mergeNormalizeLoudness}
                        onChange={(event) => setMergeNormalizeLoudness(event.target.checked)}
                      />
                      <span>自动均衡段间响度</span>
                    </label>
                    <label className="batchCheckChip">
                      <input
                        type="checkbox"
                        checked={mergeTrimSilence}
                        onChange={(event) => setMergeTrimSilence(event.target.checked)}
                      />
                      <span>修剪首尾多余静音</span>
                    </label>
                    <label className="batchCheckChip">
                      <input
                        type="checkbox"
                        checked={mergeGenerateSrt}
                        onChange={(event) => setMergeGenerateSrt(event.target.checked)}
                      />
                      <span>同步生成 SRT 字幕</span>
                    </label>
                    {isDrama && mergeGenerateSrt && (
                      <label className="batchCheckChip">
                        <input
                          type="checkbox"
                          checked={mergeIncludeSpeakerInSrt}
                          onChange={(event) => setMergeIncludeSpeakerInSrt(event.target.checked)}
                        />
                        <span>SRT 标注角色名</span>
                      </label>
                    )}
                    <div className="batchSegmentedBtns">
                      {(["wav", "mp3"] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          className={mergeFormat === fmt ? "active" : ""}
                          onClick={() => setMergeFormat(fmt)}
                        >
                          {fmt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                    {savedBgmClips.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", width: "100%", marginTop: "4px" }}>
                        <label className="batchInlineField" style={{ gap: "6px" }}>
                          <Music size={13} />
                          <span>叠加 BGM</span>
                          <select
                            value={mergeBgmClipId}
                            onChange={(event) => setMergeBgmClipId(event.target.value)}
                            style={{ maxWidth: "200px" }}
                          >
                            <option value="">不叠加背景音乐</option>
                            {savedBgmClips.map((clip) => (
                              <option key={clip.id} value={clip.id}>
                                {clip.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        {mergeBgmClipId && (
                          <>
                            <label className="batchInlineField" style={{ gap: "4px" }}>
                              <span>音量</span>
                              <input
                                type="range"
                                min={-28}
                                max={0}
                                step={1}
                                value={mergeBgmVolumeDb}
                                style={{ width: "80px" }}
                                onChange={(event) => setMergeBgmVolumeDb(Number(event.target.value))}
                              />
                              <span>{mergeBgmVolumeDb} dB</span>
                            </label>
                            <label className="batchCheckChip">
                              <input
                                type="checkbox"
                                checked={mergeBgmDucking}
                                onChange={(event) => setMergeBgmDucking(event.target.checked)}
                              />
                              <span>人声自动闪避</span>
                            </label>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="batchMergeActions">
                    {projectChapterCount > 1 && selectedChapterIndex !== null && (
                      <label className="batchCheckChip">
                        <input
                          type="checkbox"
                          checked={mergeChapterOnly}
                          onChange={(event) => setMergeChapterOnly(event.target.checked)}
                        />
                        <span>仅合并当前选中章</span>
                      </label>
                    )}
                    <button
                      type="button"
                      className="primaryAction batchSmallPrimary"
                      disabled={busyAction !== null}
                      onClick={() => void handleMergeMaster()}
                    >
                      {busyAction === "merge" ? <Loader2 className="spin" size={14} /> : <FileAudio2 size={14} />}
                      <span>
                        {mergeChapterOnly && selectedChapterIndex !== null
                          ? "合并当前章节"
                          : `合并导出整轨（${succeededCount} 段）`}
                      </span>
                    </button>
                    {projectChapterCount > 1 && (
                      <button
                        type="button"
                        className="pathPickButton"
                        disabled={busyAction !== null}
                        onClick={() => void handleExportChapters()}
                      >
                        {busyAction === "export-chapters" ? (
                          <Loader2 className="spin" size={14} />
                        ) : (
                          <BookOpen size={14} />
                        )}
                        <span>按章节导出有声书（{projectChapterCount} 章）</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="pathPickButton"
                      disabled={busyAction !== null}
                      onClick={() => void handleExportFolder()}
                    >
                      {busyAction === "export-folder" ? <Loader2 className="spin" size={14} /> : <FolderOpen size={14} />}
                      <span>导出序号分轨目录</span>
                    </button>
                  </div>

                  {mergeResult && (
                    <div className="batchExportReadyBar">
                      <CheckCircle2 size={15} />
                      <span>
                        整轨已就绪：{formatDuration(mergeResult.duration_seconds)} · {mergeResult.output_format.toUpperCase()}
                        {mergeResult.srt_path ? " + SRT 字幕" : ""}
                      </span>
                      <div className="batchExportReadyBtns">
                        <button
                          type="button"
                          className="batchTinyBtn primary"
                          onClick={() => void togglePlayAudioUrl("merged-master", mergeResult.audio_url)}
                        >
                          {playingKey === "merged-master" && audioPlaying ? <Pause size={12} /> : <Play size={12} />}
                          <span>{playingKey === "merged-master" && audioPlaying ? "暂停整轨" : "试听整轨"}</span>
                        </button>
                        {onOpenBgmMix && (
                          <button
                            type="button"
                            className="batchTinyBtn"
                            title="在配乐混音台为整轨微调背景音乐与自动闪避"
                            onClick={() => onOpenBgmMix({
                              title: `批量整轨 · ${editingProject?.title || title}`,
                              audioUrl: mergeResult.audio_url,
                              filePath: mergeResult.file_path
                            })}
                          >
                            <Music size={12} />
                            <span>配乐混音</span>
                          </button>
                        )}
                        {onOpenAssetCenter && (
                          <button
                            type="button"
                            className="batchTinyBtn"
                            onClick={onOpenAssetCenter}
                          >
                            <Library size={12} />
                            <span>成果中心</span>
                          </button>
                        )}
                        {window.desktopFiles?.revealInFolder && (
                          <button
                            type="button"
                            className="batchTinyBtn"
                            onClick={() => void window.desktopFiles?.revealInFolder(mergeResult.file_path)}
                          >
                            <FolderOpen size={12} />
                            <span>定位音频</span>
                          </button>
                        )}
                        {mergeResult.srt_path && window.desktopFiles?.revealInFolder && (
                          <button
                            type="button"
                            className="batchTinyBtn"
                            onClick={() => void window.desktopFiles?.revealInFolder(mergeResult.srt_path!)}
                          >
                            <FileText size={12} />
                            <span>定位 SRT</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {chapterExportResult && (
                    <div className="batchExportReadyBar">
                      <CheckCircle2 size={15} />
                      <span>
                        有声书已按章节导出：共 {chapterExportResult.chapter_count} 章（{mergeFormat.toUpperCase()}
                        {mergeGenerateSrt ? " + SRT" : ""}）
                      </span>
                      {window.desktopFiles?.openPath && (
                        <button
                          type="button"
                          className="batchTinyBtn primary"
                          onClick={() => void window.desktopFiles?.openPath(chapterExportResult.export_dir)}
                        >
                          <FolderOpen size={12} />
                          <span>打开有声书目录</span>
                        </button>
                      )}
                    </div>
                  )}

                  {folderExportResult && (
                    <div className="batchExportReadyBar">
                      <CheckCircle2 size={15} />
                      <span>已导出 {folderExportResult.segment_count} 个序号分轨与整轨文件</span>
                      {window.desktopFiles?.openPath && (
                        <button
                          type="button"
                          className="batchTinyBtn"
                          onClick={() => void window.desktopFiles?.openPath(folderExportResult.export_dir)}
                        >
                          <FolderOpen size={12} />
                          <span>打开目录</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 3. 自然段落连续文本区 / 多角色剧情台词脚本区 / 长篇小说分章分页视图 */}
          <div className="batchCard batchParagraphsCard">
            <div className="batchCardHead">
              <div className="batchCardTitle">
                {isDrama ? <Users size={15} /> : isLargeProject ? <BookOpen size={15} /> : <FileText size={15} />}
                <strong>
                  {isDrama
                    ? "多角色剧情台词"
                    : isLargeProject
                      ? "后台托管小说 / 长文段落"
                      : "连续配音段落"}
                </strong>
                <small>
                  {isLargeProject && editingProject
                    ? `${projectChapterCount > 1 ? `${projectChapterCount} 章 · ` : ""}${editingProject.segments.length} 段 · 共 ${totalChars.toLocaleString()} 字`
                    : `${validParagraphs.length} ${isDrama ? "句" : "段"} · 共 ${totalChars} 字`}
                  {totalEstimatedSeconds > 0 ? ` · 预计约 ${formatDuration(totalEstimatedSeconds)}` : ""}
                </small>
              </div>
              {!isLargeProject && isDrama ? (
                <div className="batchParagraphToolbar">
                  <button
                    type="button"
                    className={dramaAiOpen ? "batchTinyBtn primary active" : "batchTinyBtn primary"}
                    disabled={projectLocked}
                    onClick={() => {
                      setDramaAiOpen((v) => !v);
                      setDramaPasteOpen(false);
                    }}
                  >
                    <Wand2 size={13} />
                    <span>AI 生成剧本</span>
                  </button>
                  <button
                    type="button"
                    className={dramaPasteOpen ? "batchTinyBtn primary active" : "batchTinyBtn"}
                    disabled={projectLocked}
                    onClick={() => {
                      setDramaPasteOpen((v) => !v);
                      setDramaAiOpen(false);
                    }}
                  >
                    <FileText size={13} />
                    <span>粘贴剧本直解</span>
                  </button>
                  <button
                    type="button"
                    className="batchTinyBtn"
                    disabled={projectLocked}
                    onClick={() => handleAddDramaLine()}
                  >
                    <Plus size={13} />
                    <span>新增台词</span>
                  </button>
                </div>
              ) : !isLargeProject ? (
                <div className="batchParagraphToolbar">
                  <select
                    className="batchPresetSelect"
                    aria-label="文本切分连续性策略"
                    disabled={projectLocked}
                    value={splitPreset}
                    onChange={(event) => setSplitPreset(event.target.value as BatchSplitPreset)}
                    title="默认按自然段整段生成，避免碎句拼接破坏语感"
                  >
                    <option value="paragraph_balanced">
                      自然段连续（推荐 · {isCloud ? "~320" : "~240"} 字/段）
                    </option>
                    <option value="paragraph_long">
                      长段落连读（{isCloud ? "~440" : "~340"} 字/段）
                    </option>
                    <option value="paragraph_strict">严格按空行自然段（仅超长拆分）</option>
                    <option value="subtitle_lines">逐条字幕 / 逐行分段</option>
                  </select>
                  <button
                    type="button"
                    className={pasteDrawerOpen ? "batchTinyBtn primary active" : "batchTinyBtn"}
                    disabled={projectLocked}
                    onClick={() => setPasteDrawerOpen((v) => !v)}
                  >
                    <Sparkles size={13} />
                    <span>粘贴长文分段</span>
                  </button>
                  <button
                    type="button"
                    className="batchTinyBtn"
                    disabled={projectLocked}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={13} />
                    <span>导入 TXT/SRT</span>
                  </button>
                  {validParagraphs.length > 1 && (
                    <button
                      type="button"
                      className="batchTinyBtn"
                      disabled={projectLocked}
                      title="按当前自然段策略重新合并过短碎句或平衡过长段落"
                      onClick={handleRechunkExisting}
                    >
                      <Merge size={13} />
                      <span>智能重组</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="batchTinyBtn"
                    disabled={projectLocked}
                    onClick={() => setParagraphs((prev) => [...prev, { draftKey: nextDraftKey(), text: "" }])}
                  >
                    <Plus size={13} />
                    <span>新增段</span>
                  </button>
                </div>
              ) : null}
            </div>

            {isDrama && dramaPasteOpen && (
              <div className="batchPasteDrawer">
                <textarea
                  rows={5}
                  value={dramaPasteText}
                  placeholder={`支持「角色：台词」或「[角色](情绪)：台词」格式，例如：\n[旁白](沉稳)：深夜的便利店还亮着暖黄色的灯。\n林默（怀疑）：你刚才说，十年前就见过我？\n苏晚：先看看你口袋里那枚旧硬币吧。`}
                  onChange={(event) => setDramaPasteText(event.target.value)}
                />
                <div className="batchPasteDrawerFooter">
                  <span>
                    {dramaPastePreview.lines.length > 0
                      ? `识别到 ${dramaPastePreview.roles.length} 位角色（${dramaPastePreview.roles
                          .map((r) => r.name)
                          .join(" / ")}）· ${dramaPastePreview.lines.length} 句台词`
                      : "粘贴带角色前缀的剧本文本后实时解析"}
                  </span>
                  <div className="batchPasteDrawerActions">
                    <button type="button" className="batchTinyBtn" onClick={() => setDramaPasteOpen(false)}>
                      取消
                    </button>
                    {paragraphs.length > 0 && (
                      <button
                        type="button"
                        className="batchTinyBtn"
                        disabled={dramaPastePreview.lines.length === 0}
                        onClick={() => handleApplyDramaPaste("append")}
                      >
                        追加到末尾
                      </button>
                    )}
                    <button
                      type="button"
                      className="batchTinyBtn primary"
                      disabled={dramaPastePreview.lines.length === 0}
                      onClick={() => handleApplyDramaPaste("replace")}
                    >
                      解析并应用（{dramaPastePreview.lines.length} 句）
                    </button>
                  </div>
                </div>
              </div>
            )}

            {!isDrama && !isLargeProject && pasteDrawerOpen && (
              <div className="batchPasteDrawer">
                <textarea
                  rows={5}
                  value={pasteSourceText}
                  placeholder="粘贴完整口播文稿、文章或 SRT 字幕，系统将优先保持自然段完整性（自动合并过短碎行，仅对超长段在句末居中拆分，绝不切碎语感）…"
                  onChange={(event) => setPasteSourceText(event.target.value)}
                />
                <div className="batchPasteDrawerFooter">
                  <span>
                    {pastePreviewParagraphs.length > 0
                      ? `预计切为 ${pastePreviewParagraphs.length} 段 · 平均 ${Math.round(
                          pastePreviewParagraphs.reduce((s, p) => s + p.length, 0) / pastePreviewParagraphs.length
                        )} 字/段`
                      : "粘贴文稿后实时预览自然段数量"}
                  </span>
                  <div className="batchPasteDrawerActions">
                    <button type="button" className="batchTinyBtn" onClick={() => setPasteDrawerOpen(false)}>
                      取消
                    </button>
                    {paragraphs.length > 0 && (
                      <button
                        type="button"
                        className="batchTinyBtn"
                        disabled={pastePreviewParagraphs.length === 0}
                        onClick={() => applyPasteSplit("append")}
                      >
                        追加到末尾
                      </button>
                    )}
                    <button
                      type="button"
                      className="batchTinyBtn primary"
                      disabled={pastePreviewParagraphs.length === 0}
                      onClick={() => applyPasteSplit("replace")}
                    >
                      应用分段（{pastePreviewParagraphs.length} 段）
                    </button>
                  </div>
                </div>
              </div>
            )}

            {isLargeProject && editingProject ? (
              <div className="batchPagedSection">
                {/* 章节筛选与搜索工具条 */}
                <div className="batchChapterNavBar">
                  {chaptersList.length > 1 && (
                    <select
                      className="batchChapterSelect"
                      aria-label="按章节筛选段落"
                      value={selectedChapterIndex === null ? "" : String(selectedChapterIndex)}
                      onChange={(event) => {
                        const val = event.target.value;
                        setSelectedChapterIndex(val === "" ? null : Number(val));
                        setPageOffset(0);
                      }}
                    >
                      <option value="">
                        全部章节（{chaptersList.length} 章 · {editingProject.segments.length} 段）
                      </option>
                      {chaptersList.map((ch) => (
                        <option key={ch.chapter_index} value={String(ch.chapter_index)}>
                          {ch.chapter_title}（{ch.succeeded_segments}/{ch.total_segments}
                          {ch.drift_segments ? ` · ${ch.drift_segments}漂移` : ""}
                          {ch.failed_segments ? ` · ${ch.failed_segments}失败` : ""}）
                        </option>
                      ))}
                    </select>
                  )}

                  {chaptersList.length > 1 && selectedChapterIndex !== null && !["queued", "running", "cancelling"].includes(editingProject.status) && (
                    <button
                      type="button"
                      className="batchMiniBtn primary"
                      disabled={busyAction !== null}
                      title="仅生成当前选中的这一章，方便长篇有声书先试听音色与节奏"
                      onClick={() => void handleTrialRunSelectedChapter()}
                    >
                      <Play size={12} />
                      <span>试跑本章</span>
                    </button>
                  )}

                  <div className="batchFilterPills" role="group" aria-label="按状态筛选段落">
                    {(
                      [
                        { id: "all", label: "全部" },
                        { id: "pending", label: "待生成" },
                        { id: "succeeded", label: "已完成" },
                        { id: "failed", label: "失败" }
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={statusFilter === opt.id && consistencyFilter === "all" ? "active" : ""}
                        onClick={() => {
                          setStatusFilter(opt.id);
                          setConsistencyFilter("all");
                          setPageOffset(0);
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={consistencyFilter === "flagged" ? "active warn" : "warn"}
                      onClick={() => {
                        setStatusFilter("all");
                        setConsistencyFilter((prev) => (prev === "flagged" ? "all" : "flagged"));
                        setPageOffset(0);
                      }}
                    >
                      音色异常
                    </button>
                  </div>

                  <div className="batchSegmentSearchBox">
                    <Search size={12} />
                    <input
                      type="text"
                      value={segmentQuery}
                      placeholder="定位正文关键词…"
                      onChange={(event) => {
                        setSegmentQuery(event.target.value);
                        setPageOffset(0);
                      }}
                    />
                    {segmentQuery && (
                      <button
                        type="button"
                        className="batchFeedbackClose"
                        aria-label="清空搜索"
                        onClick={() => {
                          setSegmentQuery("");
                          setPageOffset(0);
                        }}
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>

                {pageLoading && !pageData ? (
                  <div className="batchEmptyState compact">
                    <Loader2 className="spin" size={20} />
                    <span>正在加载当前页段落…</span>
                  </div>
                ) : !pageData || pageData.segments.length === 0 ? (
                  <div className="batchEmptyState compact">
                    <FileText size={20} />
                    <strong>当前筛选条件下没有匹配段落</strong>
                    <span>切换上方章节或状态筛选查看其他段落</span>
                  </div>
                ) : (
                  <div className="batchParagraphList">
                    {pageData.segments.map((seg) => {
                      const draftVal = editedPageTexts[seg.id] ?? seg.text;
                      const isDirty = draftVal.trim() !== seg.text.trim();
                      const lenInfo = assessParagraphLength(draftVal, isCloud);
                      const consistency = !isDirty ? seg.consistency : null;
                      const isPlayingThis = playingKey === `seg:${seg.id}` && audioPlaying;

                      return (
                        <article
                          key={seg.id}
                          className={`batchParagraphItem${
                            consistency?.status === "drift"
                              ? " hasDrift"
                              : consistency?.status === "warning"
                                ? " hasWarning"
                                : seg.status === "failed"
                                  ? " hasError"
                                  : ""
                          }`}
                        >
                          <div className="batchParagraphHead">
                            <div className="batchParagraphLeft">
                              <span className="batchParagraphIndex">#{seg.position}</span>
                              {seg.chapter_title && projectChapterCount > 1 && (
                                <span className="batchChapterBadge" title={seg.chapter_title}>
                                  {seg.chapter_title}
                                </span>
                              )}
                              <span className={`batchLengthTag ${lenInfo.status}`}>
                                {lenInfo.chars} 字
                              </span>
                              <em className={`batchSegmentState ${isDirty ? "pending" : seg.status}`}>
                                {isDirty
                                  ? "已修改 · 待保存"
                                  : seg.status === "succeeded" && seg.result?.duration_seconds
                                    ? `完成 ${formatDuration(seg.result.duration_seconds)}`
                                    : batchSegmentStatusLabel(seg.status)}
                              </em>
                              {consistency && (
                                <span
                                  className={`batchConsistencyPill ${consistency.status}`}
                                  title={consistencyTooltip(consistency)}
                                >
                                  {consistencyStatusLabel(consistency)}
                                </span>
                              )}
                            </div>

                            <div className="batchParagraphActions">
                              {isDirty && (
                                <button
                                  type="button"
                                  className="batchTinyBtn primary"
                                  disabled={projectLocked}
                                  onClick={() => void handleSaveSinglePagedSegment(seg)}
                                >
                                  {busyAction === `patch-seg:${seg.id}` ? (
                                    <Loader2 className="spin" size={12} />
                                  ) : (
                                    <Save size={12} />
                                  )}
                                  <span>保存本段</span>
                                </button>
                              )}
                              {seg.result?.audio_url && !isDirty && (
                                <button
                                  type="button"
                                  className={isPlayingThis ? "batchIconMini active" : "batchIconMini"}
                                  title={isPlayingThis ? "暂停试听" : `试听第 ${seg.position} 段`}
                                  onClick={() => void togglePlayAudioUrl(`seg:${seg.id}`, seg.result!.audio_url)}
                                >
                                  {isPlayingThis ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
                                  <span>{isPlayingThis ? "暂停" : "试听"}</span>
                                </button>
                              )}
                              {(seg.status === "succeeded" || seg.status === "failed") && !isDirty && (
                                <button
                                  type="button"
                                  className="batchIconMini"
                                  disabled={projectLocked}
                                  title="仅重新生成本段，不影响全书其他段落"
                                  onClick={() => void handleRegenerateSingleSegment(seg)}
                                >
                                  {busyAction === `regen:${seg.id}` ? (
                                    <Loader2 className="spin" size={12} />
                                  ) : (
                                    <RotateCw size={12} />
                                  )}
                                  <span>重抽</span>
                                </button>
                              )}
                              {seg.result?.file_path && window.desktopFiles?.revealInFolder && !isDirty && (
                                <button
                                  type="button"
                                  className="batchIconMini"
                                  title={`定位音频文件：${seg.result.file_path}`}
                                  onClick={() => void window.desktopFiles?.revealInFolder(seg.result!.file_path)}
                                >
                                  <FolderOpen size={12} />
                                </button>
                              )}
                            </div>
                          </div>

                          <textarea
                            rows={Math.min(4, Math.max(2, Math.ceil(draftVal.length / 54)))}
                            value={draftVal}
                            disabled={projectLocked}
                            onChange={(event) => {
                              const val = event.target.value;
                              setEditedPageTexts((prev) => ({ ...prev, [seg.id]: val }));
                            }}
                          />

                          {seg.error && (
                            <div className="batchParagraphDiag error">
                              <AlertCircle size={13} />
                              <span>生成失败：{seg.error}</span>
                            </div>
                          )}

                          {consistency && consistency.issues.length > 0 && (
                            <div className={`batchParagraphDiag ${consistency.status}`}>
                              <AlertTriangle size={13} />
                              <span>{consistency.issues.join(" · ")}</span>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}

                {pageData && pageData.filtered_total > SEGMENT_PAGE_SIZE && (
                  <div className="batchPaginationBar">
                    <small>
                      第 {currentPage} / {totalPages} 页 · 显示 {pageOffset + 1}–
                      {Math.min(pageOffset + SEGMENT_PAGE_SIZE, pageData.filtered_total)} / 匹配{" "}
                      {pageData.filtered_total} 段（全书 {pageData.total_segments} 段）
                    </small>
                    <div className="batchPaginationBtns">
                      <button
                        type="button"
                        className="batchTinyBtn"
                        disabled={pageOffset <= 0}
                        onClick={() => setPageOffset((prev) => Math.max(0, prev - SEGMENT_PAGE_SIZE))}
                      >
                        <ChevronLeft size={13} />
                        <span>上一页</span>
                      </button>
                      <button
                        type="button"
                        className="batchTinyBtn"
                        disabled={pageOffset + SEGMENT_PAGE_SIZE >= pageData.filtered_total}
                        onClick={() => setPageOffset((prev) => prev + SEGMENT_PAGE_SIZE)}
                      >
                        <span>下一页</span>
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : paragraphs.length === 0 ? (
              isDrama ? (
                <div className="batchEmptyState">
                  <Users size={24} strokeWidth={1.7} />
                  <strong>开始编排你的多角色小型广播剧</strong>
                  <span>
                    你可以手动逐句添加角色对话、粘贴「角色：台词」剧本直解，或者给大模型一个灵感一键生成带情绪与停顿的完整短剧脚本。
                  </span>
                  <div className="batchEmptyActions">
                    <button
                      type="button"
                      className="batchTinyBtn primary"
                      disabled={projectLocked}
                      onClick={() => setDramaAiOpen(true)}
                    >
                      <Wand2 size={13} />
                      <span>AI 生成剧情脚本</span>
                    </button>
                    <button
                      type="button"
                      className="batchTinyBtn"
                      disabled={projectLocked}
                      onClick={() => setDramaPasteOpen(true)}
                    >
                      <FileText size={13} />
                      <span>粘贴剧本直解</span>
                    </button>
                    <button
                      type="button"
                      className="batchTinyBtn"
                      disabled={projectLocked}
                      onClick={() => handleAddDramaLine()}
                    >
                      <Plus size={13} />
                      <span>手动加第一句</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="batchEmptyState">
                  <BookOpen size={24} strokeWidth={1.7} />
                  <strong>导入短稿或长篇小说即可开始配音</strong>
                  <span>
                    短视频口播可点击「粘贴长文分段」；几万字 TXT / EPUB 小说推荐点击「后台导入小说」，后台自动识别编码、按章切段不卡界面。
                  </span>
                  <div className="batchEmptyActions">
                    <button
                      type="button"
                      className="batchTinyBtn primary"
                      disabled={projectLocked}
                      onClick={() => setBookImportOpen(true)}
                    >
                      <BookOpen size={13} />
                      <span>后台导入小说 (TXT / EPUB)</span>
                    </button>
                    <button
                      type="button"
                      className="batchTinyBtn"
                      disabled={projectLocked}
                      onClick={() => setPasteDrawerOpen(true)}
                    >
                      <Sparkles size={13} />
                      <span>粘贴长文分段</span>
                    </button>
                  </div>
                </div>
              )
            ) : (
              <div className="batchParagraphList">
                {paragraphs.map((item, idx) => {
                  const savedSeg = item.segmentId ? savedSegmentsById.get(item.segmentId) : undefined;
                  const lenInfo = assessParagraphLength(item.text, isCloud);
                  const isEditedAfterSuccess = Boolean(
                    savedSeg &&
                      savedSeg.status === "succeeded" &&
                      (savedSeg.text.trim() !== item.text.trim() ||
                        (isDrama &&
                          ((savedSeg.speaker_name || "").trim() !== (item.speakerName || "").trim() ||
                            (savedSeg.emotion || "").trim() !== (item.emotion || "").trim())))
                  );
                  const consistency = !isEditedAfterSuccess ? savedSeg?.consistency : null;
                  const isPlayingThis = playingKey === `seg:${savedSeg?.id}` && audioPlaying;
                  const lineRoleColor = isDrama
                    ? roleColorByName.get((item.speakerName || "").trim()) || DRAMA_ROLE_PALETTE[0]
                    : undefined;

                  return (
                    <article
                      key={item.draftKey}
                      style={lineRoleColor ? { borderLeftWidth: "3px", borderLeftColor: lineRoleColor } : undefined}
                      className={`batchParagraphItem${isDrama ? " dramaLine" : ""}${
                        consistency?.status === "drift"
                          ? " hasDrift"
                          : consistency?.status === "warning"
                            ? " hasWarning"
                            : savedSeg?.status === "failed"
                              ? " hasError"
                              : ""
                      }`}
                    >
                      <div className="batchParagraphHead">
                        <div className="batchParagraphLeft">
                          <span className="batchParagraphIndex">#{idx + 1}</span>
                          {isDrama && (
                            <>
                              <span
                                className="batchInlineRoleDot"
                                style={{ background: lineRoleColor }}
                              />
                              <select
                                className="batchLineSpeakerSelect"
                                aria-label={`第 ${idx + 1} 句说话角色`}
                                disabled={projectLocked}
                                value={item.speakerName || dramaRoles[0]?.roleName || "旁白"}
                                onChange={(event) => {
                                  const nextSpeaker = event.target.value;
                                  setParagraphs((prev) =>
                                    prev.map((p, pIdx) => (pIdx === idx ? { ...p, speakerName: nextSpeaker } : p))
                                  );
                                }}
                              >
                                {dramaRoles.map((r) => (
                                  <option key={r.roleKey} value={r.roleName}>
                                    {r.roleName}
                                  </option>
                                ))}
                              </select>
                        {!isCloud && supportsRequestCapability(modelInfo ?? undefined, "control_prompt") && (
                                <input
                                  className="batchLineEmotionInput"
                                  aria-label={`第 ${idx + 1} 句情绪`}
                                  disabled={projectLocked}
                                  maxLength={40}
                                  value={item.emotion ?? ""}
                                  placeholder="本句情绪"
                                  onChange={(event) => {
                                    const nextEmo = event.target.value;
                                    setParagraphs((prev) =>
                                      prev.map((p, pIdx) => (pIdx === idx ? { ...p, emotion: nextEmo } : p))
                                    );
                                  }}
                                />
                              )}
                              <label className="batchLinePauseField" title="该句结束后的停顿毫秒数">
                                <span>停</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={2500}
                                  step={50}
                                  disabled={projectLocked}
                                  value={item.pauseAfterMs ?? 280}
                                  onChange={(event) => {
                                    const val = Math.max(0, Math.min(2500, Number(event.target.value) || 0));
                                    setParagraphs((prev) =>
                                      prev.map((p, pIdx) => (pIdx === idx ? { ...p, pauseAfterMs: val } : p))
                                    );
                                  }}
                                />
                                <span>ms</span>
                              </label>
                            </>
                          )}
                          {!isDrama && (
                            <span className={`batchLengthTag ${lenInfo.status}`}>
                              {lenInfo.chars} 字 · {lenInfo.label}
                            </span>
                          )}
                          {savedSeg && (
                            <em className={`batchSegmentState ${isEditedAfterSuccess ? "pending" : savedSeg.status}`}>
                              {isEditedAfterSuccess
                                ? "已修改 · 仅重跑本句"
                                : savedSeg.status === "succeeded" && savedSeg.result?.duration_seconds
                                  ? `完成 ${formatDuration(savedSeg.result.duration_seconds)}`
                                  : batchSegmentStatusLabel(savedSeg.status)}
                            </em>
                          )}
                          {consistency && (
                            <span
                              className={`batchConsistencyPill ${consistency.status}`}
                              title={consistencyTooltip(consistency)}
                            >
                              {consistencyStatusLabel(consistency)}
                            </span>
                          )}
                        </div>

                        <div className="batchParagraphActions">
                          {savedSeg?.result?.audio_url && !isEditedAfterSuccess && (
                            <>
                              <button
                                type="button"
                                className={isPlayingThis ? "batchIconMini active" : "batchIconMini"}
                                title={isPlayingThis ? "暂停试听" : `试听第 ${idx + 1} 段`}
                                onClick={() => {
                                  setContinuousPlayActive(false);
                                  void togglePlayAudioUrl(`seg:${savedSeg.id}`, savedSeg.result!.audio_url);
                                }}
                              >
                                {isPlayingThis ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
                                <span>{isPlayingThis ? "暂停" : "试听"}</span>
                              </button>
                              <button
                                type="button"
                                className={isPlayingThis && continuousPlayActive ? "batchIconMini active" : "batchIconMini"}
                                title={`从第 ${idx + 1} 段起向后连续试听`}
                                onClick={() => void startContinuousFromSegment(savedSeg.id, savedSeg.result!.audio_url)}
                              >
                                <Volume2 size={12} />
                                <span>{isPlayingThis && continuousPlayActive ? "连播中" : "连播"}</span>
                              </button>
                            </>
                          )}
                          {savedSeg && editingProject && (savedSeg.status === "succeeded" || savedSeg.status === "failed") && !isEditedAfterSuccess && (
                            <button
                              type="button"
                              className="batchIconMini"
                              disabled={projectLocked}
                              title="仅重新生成本段，不影响其他已完成的段落"
                              onClick={() => void handleRegenerateSingleSegment(savedSeg)}
                            >
                              {busyAction === `regen:${savedSeg.id}` ? (
                                <Loader2 className="spin" size={12} />
                              ) : (
                                <RotateCw size={12} />
                              )}
                              <span>重抽</span>
                            </button>
                          )}
                          {savedSeg?.result?.file_path && window.desktopFiles?.revealInFolder && !isEditedAfterSuccess && (
                            <button
                              type="button"
                              className="batchIconMini"
                              title={`定位音频文件：${savedSeg.result.file_path}`}
                              onClick={() => void window.desktopFiles?.revealInFolder(savedSeg.result!.file_path)}
                            >
                              <FolderOpen size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="batchIconMini"
                            disabled={projectLocked || idx === 0}
                            title="上移一段"
                            onClick={() => moveParagraph(idx, -1)}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            className="batchIconMini"
                            disabled={projectLocked || idx === paragraphs.length - 1}
                            title="下移一段"
                            onClick={() => moveParagraph(idx, 1)}
                          >
                            <ArrowDown size={12} />
                          </button>
                          {isDrama ? (
                            <button
                              type="button"
                              className="batchIconMini"
                              disabled={projectLocked}
                              title="在下方插入下一句对话（自动轮换角色）"
                              onClick={() => handleAddDramaLine(idx)}
                            >
                              <Plus size={12} />
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="batchIconMini"
                                disabled={projectLocked || item.text.trim().length < 24}
                                title="在中间句末拆分为两段"
                                onClick={() => splitParagraphAtIndex(idx)}
                              >
                                <Scissors size={12} />
                              </button>
                              <button
                                type="button"
                                className="batchIconMini"
                                disabled={projectLocked || idx === paragraphs.length - 1}
                                title="与下一段合并为一个连续段落"
                                onClick={() => mergeParagraphWithNext(idx)}
                              >
                                <Merge size={12} />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="batchIconMini danger"
                            disabled={projectLocked || paragraphs.length === 1}
                            title={isDrama ? "删除本句" : "删除本段"}
                            onClick={() =>
                              setParagraphs((prev) => prev.filter((_, pIdx) => pIdx !== idx))
                            }
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      <textarea
                        rows={isDrama ? Math.min(4, Math.max(2, Math.ceil(item.text.length / 44))) : Math.min(5, Math.max(2, Math.ceil(item.text.length / 46)))}
                        value={item.text}
                        disabled={projectLocked}
                        placeholder={isDrama ? "输入该角色的直接朗读台词（请勿夹带括号动作说明）…" : "输入一段连续完整的配音文案（建议 120～300 字）…"}
                        onChange={(event) => {
                          const nextVal = event.target.value;
                          setParagraphs((prev) =>
                            prev.map((p, pIdx) => (pIdx === idx ? { ...p, text: nextVal } : p))
                          );
                        }}
                      />

                      {savedSeg?.error && (
                        <div className="batchParagraphDiag error">
                          <AlertCircle size={13} />
                          <span>生成失败：{savedSeg.error}</span>
                        </div>
                      )}

                      {consistency && consistency.issues.length > 0 && (
                        <div className={`batchParagraphDiag ${consistency.status}`}>
                          <AlertTriangle size={13} />
                          <span>{consistency.issues.join(" · ")}</span>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* 右侧：项目队列（本地 + 云端统一） */}
        <aside className="batchUnifiedQueue" aria-label="批量配音项目队列">
          <div className="batchCardHead">
            <div className="batchCardTitle">
              <Library size={15} />
              <strong>项目队列（{filteredQueueProjects.length}/{projects.length}）</strong>
            </div>
            <button
              type="button"
              className="batchTinyBtn"
              title="刷新项目队列"
              onClick={() => void onRefreshProjects()}
            >
              <RefreshCw size={13} />
            </button>
          </div>

          {playingKey && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "5px",
                padding: "8px 10px",
                marginBottom: "8px",
                borderRadius: "10px",
                border: "1px solid var(--accent-border)",
                background: "var(--surface-well)",
                fontSize: "11.5px"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                <strong>{continuousPlayActive ? "连续试听中" : "段落试听"}</strong>
                <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  {[0.75, 1, 1.25, 1.5, 2].map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      className={playbackSpeed === spd ? "batchTinyBtn active" : "batchTinyBtn"}
                      style={{ padding: "1px 5px", fontSize: "10.5px" }}
                      onClick={() => setPlaybackSpeed(spd)}
                    >
                      {spd}x
                    </button>
                  ))}
                  <button
                    type="button"
                    className="batchTinyBtn"
                    onClick={() => {
                      setContinuousPlayActive(false);
                      stopPreviewAudio();
                    }}
                  >
                    <X size={11} />
                  </button>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0.1, audioDuration)}
                  step={0.1}
                  value={Math.min(audioCurrentTime, audioDuration || 0)}
                  style={{ flex: 1 }}
                  onChange={(event) => {
                    const nextT = Number(event.target.value);
                    if (previewAudioRef.current) previewAudioRef.current.currentTime = nextT;
                    setAudioCurrentTime(nextT);
                  }}
                />
                <span>{formatDuration(audioCurrentTime)} / {formatDuration(audioDuration)}</span>
              </div>
            </div>
          )}

          {projects.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginBottom: "8px" }}>
              <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                <Search size={12} style={{ position: "absolute", left: "8px", opacity: 0.6, pointerEvents: "none" }} />
                <input
                  type="text"
                  value={queueSearch}
                  onChange={(event) => setQueueSearch(event.target.value)}
                  placeholder="搜索项目名或引擎…"
                  aria-label="搜索项目队列"
                  style={{
                    width: "100%",
                    height: "28px",
                    padding: "0 8px 0 24px",
                    borderRadius: "8px",
                    border: "1px solid var(--line)",
                    background: "var(--surface-well)",
                    color: "var(--text)",
                    fontSize: "12px"
                  }}
                />
              </div>
              <div style={{ display: "flex", gap: "5px" }}>
                <select
                  value={queueModeFilter}
                  onChange={(event) => setQueueModeFilter(event.target.value as "all" | "narration" | "drama")}
                  aria-label="按类型筛选队列"
                  style={{ flex: 1, height: "26px", fontSize: "11.5px" }}
                >
                  <option value="all">全部类型</option>
                  <option value="narration">单人/有声书</option>
                  <option value="drama">多角色剧情</option>
                </select>
                <select
                  value={queueStatusFilter}
                  onChange={(event) => setQueueStatusFilter(event.target.value as "all" | "active" | "completed" | "failed")}
                  aria-label="按状态筛选队列"
                  style={{ flex: 1, height: "26px", fontSize: "11.5px" }}
                >
                  <option value="all">全部状态</option>
                  <option value="active">进行中</option>
                  <option value="completed">已完成</option>
                  <option value="failed">失败/取消</option>
                </select>
              </div>
            </div>
          )}

          {filteredQueueProjects.length === 0 ? (
            <div className="batchEmptyState compact">
              <Volume2 size={20} />
              <strong>{projects.length === 0 ? "暂无批量项目" : "无匹配项目"}</strong>
              <span>{projects.length === 0 ? "左侧保存或生成后将出现在此处" : "可清空关键词或调整筛选条件"}</span>
            </div>
          ) : (
            <div className="batchQueueList">
              {filteredQueueProjects.map((project) => {
                const prog = batchProjectProgress(project);
                const pct = prog.total > 0 ? Math.round((prog.completed / prog.total) * 100) : 0;
                const isProjCloud = project.model === "doubao-web";
                const modelLabel =
                  models.find((m) => m.id === project.model)?.display_name ??
                  (isProjCloud ? "豆包云端" : project.model);
                const isActive = project.id === editingProjectId;
                const isBusyThis =
                  project.status === "queued" || project.status === "running" || project.status === "cancelling";

                return (
                  <div key={project.id} className={isActive ? "batchQueueCard active" : "batchQueueCard"}>
                    <button
                      type="button"
                      className="batchQueueSelect"
                      onClick={() => handleSelectProject(project)}
                    >
                      <div className="batchQueueTitleRow">
                        <span className={isProjCloud ? "batchEngineTag cloud" : "batchEngineTag local"}>
                          {isProjCloud ? "云端" : "本地"}
                        </span>
                        {project.project_mode === "drama" && (
                          <span className="batchEngineTag drama">
                            剧情·{project.roles?.length || 1}角
                          </span>
                        )}
                        <strong title={project.title}>{project.title}</strong>
                        <em className={`batchStatusPill ${project.status}`}>
                          {batchProjectStatusLabel(project.status)}
                        </em>
                      </div>
                      <div className="batchQueueMeta">
                        <span>{modelLabel}</span>
                        <span>
                          {prog.completed}/{prog.total} 段
                          {prog.failed ? ` · ${prog.failed} 失败` : ""}
                        </span>
                        {project.consistency_summary?.average_score !== null &&
                          project.consistency_summary?.average_score !== undefined && (
                            <span
                              className={`batchQueueScore ${
                                project.consistency_summary.drift_count > 0 ? "drift" : "ok"
                              }`}
                            >
                              音色 {Math.round(project.consistency_summary.average_score)}分
                            </span>
                          )}
                      </div>
                      <div className="batchQueueProgress">
                        <span style={{ width: `${pct}%` }} />
                      </div>
                    </button>

                    <div className="batchQueueActions">
                      {project.status === "failed" ? (
                        <button
                          type="button"
                          className="batchTinyBtn"
                          disabled={Boolean(busyAction)}
                          onClick={() => void handleRunProjectAction(project, "retry")}
                        >
                          <RefreshCw size={12} />
                          <span>重试失败</span>
                        </button>
                      ) : project.status === "cancelled" ? (
                        <button
                          type="button"
                          className="batchTinyBtn"
                          disabled={Boolean(busyAction)}
                          onClick={() => void handleRunProjectAction(project, "resume")}
                        >
                          <Play size={12} />
                          <span>继续</span>
                        </button>
                      ) : isBusyThis ? (
                        <button
                          type="button"
                          className="batchTinyBtn danger"
                          disabled={Boolean(busyAction) || project.status === "cancelling"}
                          onClick={() => void handleRunProjectAction(project, "cancel")}
                        >
                          {project.status === "cancelling" ? (
                            <Loader2 className="spin" size={12} />
                          ) : (
                            <Pause size={12} />
                          )}
                          <span>{project.status === "cancelling" ? "停止中" : "安全停止"}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="batchTinyBtn"
                          disabled={Boolean(busyAction)}
                          onClick={() => void handleRunProjectAction(project, "run")}
                        >
                          <Play size={12} />
                          <span>运行</span>
                        </button>
                      )}

                      <button
                        type="button"
                        className="batchTinyBtn"
                        title="复制为新项目草稿"
                        onClick={() => handleDuplicateProject(project)}
                      >
                        <Copy size={12} />
                      </button>

                      {!isBusyThis && (
                        <>
                          <button
                            type="button"
                            className="batchTinyBtn danger"
                            title="仅删除项目记录（保留已生成音频文件）"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleRunProjectAction(project, "delete")}
                          >
                            <Trash2 size={12} />
                          </button>
                          {project.segments.some((seg) => Boolean(seg.result?.file_path)) && (
                            <button
                              type="button"
                              className="batchTinyBtn danger"
                              title="删除项目记录并同步清理输出目录中的已生成音频文件"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleDeleteProjectWithFiles(project)}
                            >
                              <span>清盘</span>
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      </div>

      {(error || message) && (
        <div
          role={error ? "alert" : "status"}
          aria-live={error ? "assertive" : "polite"}
          className={error ? "settingsFeedback error" : "settingsFeedback"}
        >
          {error ? <AlertCircle size={15} /> : <CheckCircle2 size={15} />}
          <span>{error ?? message}</span>
          <button
            type="button"
            className="batchFeedbackClose"
            aria-label="关闭提示"
            onClick={() => {
              setError(null);
              setMessage(null);
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* 底部主操作栏 */}
      <footer className="batchUnifiedFooter">
        <div className="batchFooterLeft">
          {canStop && editingProject && (
            <button
              type="button"
              className="secondaryAction settingsAction runtimeStopButton"
              disabled={Boolean(busyAction)}
              onClick={() => void handleRunProjectAction(editingProject, "cancel")}
            >
              <Pause size={15} />
              <span>{editingProject.status === "running" ? "当前段后安全停止" : "取消队列"}</span>
            </button>
          )}
          {canResume && editingProject && (
            <button
              type="button"
              className="secondaryAction settingsAction"
              disabled={Boolean(busyAction)}
              onClick={() => void handleRunProjectAction(editingProject, "resume")}
            >
              <Play size={15} />
              <span>从断点继续</span>
            </button>
          )}
          {editingProject && failedCount > 0 && !projectLocked && (
            <button
              type="button"
              className="secondaryAction settingsAction"
              disabled={Boolean(busyAction)}
              onClick={() => void handleRunProjectAction(editingProject, "retry")}
            >
              <RefreshCw size={15} />
              <span>仅重试 {failedCount} 个失败段</span>
            </button>
          )}
        </div>

        <div className="batchFooterRight">
          <button
            type="button"
            className="secondaryAction settingsAction"
            disabled={projectLocked}
            onClick={() => void handleSaveOrRun(false)}
          >
            {busyAction === "save" ? <Loader2 className="spin" size={15} /> : <Save size={15} />}
            <span>{isLargeProject ? "保存参数" : "保存草稿"}</span>
          </button>
          <button
            type="button"
            className="primaryAction settingsAction"
            disabled={projectLocked}
            onClick={() => void handleSaveOrRun(true)}
          >
            {busyAction === "run" ? <Loader2 className="spin" size={15} /> : <Play size={15} />}
            <span>
              {isLargeProject
                ? "保存并后台配音"
                : editingProject
                  ? "增量保存并生成"
                  : "保存并开始批量生成"}
            </span>
          </button>
        </div>
      </footer>
    </section>
  );
}
