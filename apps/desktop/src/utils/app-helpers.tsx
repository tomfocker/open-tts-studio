import { BookOpen, FileText, Film, Volume2 } from "lucide-react";

import { toAudioUrl } from "../api";
import type {
  CloneMode,
  ControlPromptPreset,
  GenerationProgress,
  ModelProfileDraft,
  SettingsDraft,
  TaskCenterResult,
  VoiceManagerDraft,
  VoicePreset
} from "../app-types";
import type {
  AppSettings,
  AudioAsset,
  BatchProject,
  BilibiliParsedItem,
  BilibiliParsedLink,
  BilibiliPollLoginPayload,
  BilibiliSamplerState,
  BilibiliVideoQuality,
  DoubaoPrefetchTask,
  ModelInfo,
  ModelInstanceProfile,
  ModelPackageRecord,
  QwenRuntimeResolution,
  SpeechJob,
  SystemStatus,
  TaskSummary,
  VoiceInfo,
  VoiceQualityReport,
  WorkerStatus
} from "../types";
import {
  BREEZE_TTS2_DIRECTION_PRESETS,
  BREEZE_TTS2_VOICE_DESIGN_PRESETS,
  INDEXTTS2_EMOTION_PRESETS,
  VOXCPM2_CLONE_STYLE_PRESETS,
  VOXCPM2_VOICE_DESIGN_PRESETS,
  featureLabels
} from "./app-presets";

export function createDefaultBilibiliSamplerState(): BilibiliSamplerState {
  return {
    loginSession: {
      isLoggedIn: false,
      nickname: null,
      avatarUrl: null,
      expiresAt: null
    },
    parsedLink: null,
    selection: {
      itemId: null,
      qn: null
    },
    audioOptionSummary: null,
    downloadProgress: {
      receivedBytes: 0,
      totalBytes: null,
      percent: null,
      bytesPerSecond: null
    },
    taskStage: "idle",
    error: null
  };
}

export function samplerStageLabel(stage: BilibiliSamplerState["taskStage"]) {
  switch (stage) {
    case "parsing":
      return "正在解析";
    case "loading-audio-options":
      return "加载音频流";
    case "downloading-video":
      return "下载视频";
    case "downloading-audio":
      return "下载音频";
    case "converting":
      return "转码切分";
    case "merging":
      return "封装 MP4";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    case "cancelled":
      return "已取消";
    default:
      return "等待操作";
  }
}

export function formatSamplerItemMeta(item: BilibiliParsedItem | null) {
  if (!item) {
    return "未选择条目";
  }
  if (item.kind === "page") {
    return `分 P ${item.page}`;
  }
  if (item.kind === "episode") {
    return item.epId;
  }
  return item.seasonId;
}

export function formatSamplerVideoQuality(quality: BilibiliVideoQuality) {
  const resolution = quality.width && quality.height ? `${quality.width}×${quality.height}` : null;
  return [quality.label, resolution, quality.codec].filter(Boolean).join(" · ");
}

export function formatSamplerTransferBytes(value: number | null | undefined) {
  if (!Number.isFinite(value) || !value || value <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

export function formatSamplerTransferRate(value: number | null | undefined) {
  return value && value > 0 ? `${formatSamplerTransferBytes(value)}/s` : "速度计算中";
}

export function samplerKindLabel(kind: BilibiliParsedLink["kind"] | null | undefined) {
  if (kind === "episode") {
    return "番剧单集";
  }
  if (kind === "season") {
    return "番剧季";
  }
  return "视频";
}

export function samplerPollStatusLabel(status: BilibiliPollLoginPayload["status"]) {
  if (status === "pending") {
    return "等待扫码";
  }
  if (status === "scanned") {
    return "已扫码，等待确认";
  }
  if (status === "confirmed") {
    return "登录成功";
  }
  if (status === "expired") {
    return "二维码已过期";
  }
  return "登录状态无效";
}

export function getSamplerDefaultName(parsedLink: BilibiliParsedLink | null, item: BilibiliParsedItem | null) {
  const parts = [parsedLink?.title, item?.title].filter(Boolean);
  return parts.length > 0 ? parts.join(" - ") : "B站取样音色";
}

export function parseOptionalSeconds(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function parseBatchSegments(source: string, fileName = "") {
  const normalized = source.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return [];
  }
  const looksLikeSubtitle = /\.(srt|vtt)$/i.test(fileName) || /\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s+-->/.test(normalized);
  const blocks = looksLikeSubtitle ? normalized.split(/\n\s*\n+/) : normalized.split(/\n\s*\n+|\n+/);
  return blocks
    .map((block) =>
      block
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !/^\d+$/.test(line) && !/-->/.test(line) && !/^WEBVTT/i.test(line))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean)
    .slice(0, 500);
}

export function batchProjectStatusLabel(status: BatchProject["status"]) {
  switch (status) {
    case "queued":
      return "队列中";
    case "running":
      return "生成中";
    case "cancelling":
      return "停止中";
    case "cancelled":
      return "已停止";
    case "completed":
      return "已完成";
    case "failed":
      return "有失败项";
    default:
      return "草稿";
  }
}

export function batchProjectProgress(project: BatchProject) {
  const completed = project.segments.filter((segment) => segment.status === "succeeded").length;
  const failed = project.segments.filter((segment) => segment.status === "failed").length;
  return { completed, failed, total: project.segments.length };
}

export function batchSegmentStatusLabel(status: BatchProject["segments"][number]["status"]) {
  switch (status) {
    case "running":
      return "生成中";
    case "succeeded":
      return "完成";
    case "failed":
      return "失败";
    default:
      return "待生成";
  }
}

export function voiceQualityLabel(report: VoiceQualityReport) {
  if (report.status === "ready") {
    return "参考音频合格";
  }
  if (report.status === "warning") {
    return "建议处理后使用";
  }
  if (report.status === "error") {
    return "参考音频不可用";
  }
  return "尚未检查";
}

export function voiceSourceLabel(sourceType: string | undefined) {
  if (sourceType === "gptsovits_model_weights") {
    return "模型专属权重";
  }
  if (sourceType === "bilibili") {
    return "B 站取样";
  }
  if (sourceType === "generated") {
    return "本地生成";
  }
  if (sourceType === "built_in") {
    return "内置样例";
  }
  return "本地导入";
}

export function createSettingsDraft(settings: AppSettings | null): SettingsDraft {
  const modelStoreRoot = settings?.model_store_root ?? "models";
  // IndexTTS2 is a worker while Vox/GPT-SoVITS are API services, hence the
  // two legacy backend fields. The desktop exposes one user policy and keeps
  // both values in sync; prefer the longer existing value on migration so an
  // update never releases a previously long-lived model sooner than expected.
  const idleTimeoutSeconds = Math.max(
    settings?.indextts2_idle_timeout_seconds ?? 600,
    settings?.local_api_idle_timeout_seconds ?? 600
  );
  return {
    api_host: settings?.api_host ?? "127.0.0.1",
    api_port: settings?.api_port ?? 8765,
    indextts2_root: settings?.indextts2_root ?? `${modelStoreRoot}\\IndexTTS2`,
    indextts2_idle_timeout_seconds: idleTimeoutSeconds,
    local_api_idle_timeout_seconds: idleTimeoutSeconds,
    asr_backend: settings?.asr_backend ?? "sensevoice",
    audio_enhancement_python: settings?.audio_enhancement_python ?? "",
    audio_enhancement_device: settings?.audio_enhancement_device ?? "auto",
    deepfilternet3_root: settings?.deepfilternet3_root ?? `${modelStoreRoot}\\DeepFilterNet3`,
    mossformer2_se_root: settings?.mossformer2_se_root ?? `${modelStoreRoot}\\MossFormer2-SE-48K`,
    audio_separation_python: settings?.audio_separation_python ?? "",
    audio_separation_root: settings?.audio_separation_root ?? `${modelStoreRoot}\\MDX_Net_Models`,
    audio_separation_device: settings?.audio_separation_device ?? "auto",
    voxcpm2_root: settings?.voxcpm2_root ?? `${modelStoreRoot}\\VoxCPM2`,
    voxcpm2_api_host: settings?.voxcpm2_api_host ?? "127.0.0.1",
    voxcpm2_api_port: settings?.voxcpm2_api_port ?? 8000,
    gptsovits_root: settings?.gptsovits_root ?? `${modelStoreRoot}\\GPT-SoVITS`,
    gptsovits_api_host: settings?.gptsovits_api_host ?? "127.0.0.1",
    gptsovits_api_port: settings?.gptsovits_api_port ?? 9880,
    breeze_tts2_root: settings?.breeze_tts2_root ?? `${modelStoreRoot}\\Breeze-TTS-2`,
    breeze_tts2_api_host: settings?.breeze_tts2_api_host ?? "127.0.0.1",
    breeze_tts2_api_port: settings?.breeze_tts2_api_port ?? 8006,
    default_model_id: localDefaultModelId(settings?.default_model_id),
    prewarm_default_model_on_startup: settings?.prewarm_default_model_on_startup ?? false
  };
}

export function formatSamplerClipSeconds(value: number) {
  return Math.max(0, value).toFixed(1);
}

export function qwenRuntimeLabel(resolution: QwenRuntimeResolution | undefined) {
  if (!resolution) {
    return "正在读取本地运行时";
  }
  if (resolution.error) {
    return `不可用：${resolution.error}`;
  }
  return `${resolution.label}（${resolution.requested_device === "auto" ? "自动选择" : `已指定 ${resolution.requested_device.toUpperCase()}`}）`;
}

export function getFileBaseName(filePath: string) {
  const fileName = filePath.split(/[\\/]/).pop() ?? "本地音色";
  return fileName.replace(/\.[^.]+$/, "") || "本地音色";
}

export function getAudioMimeType(filePath: string) {
  const suffix = filePath.split(".").pop()?.toLowerCase();
  const mimeTypes: Record<string, string> = {
    wav: "audio/wav",
    mp3: "audio/mpeg",
    flac: "audio/flac",
    m4a: "audio/mp4",
    aac: "audio/aac",
    ogg: "audio/ogg",
    opus: "audio/ogg; codecs=opus",
    webm: "audio/webm"
  };
  return (suffix && mimeTypes[suffix]) || "application/octet-stream";
}

export function referenceAudioRecommendation(modelId: string) {
  if (modelId === "gptsovits") {
    return "GPT-SoVITS 建议 3～10 秒（推荐 5～8 秒）：单人、干净、自然说话即可。";
  }
  if (modelId === "voxcpm2") {
    return "VoxCPM2 建议 5～15 秒：极致克隆时，参考文字必须与该片段逐字一致。";
  }
  if (modelId === "breeze_tts2") {
    return "Breeze TTS 2 建议 5～15 秒清晰单人语音，且必须配合准确逐字参考文本（克隆与可控克隆均需要）。";
  }
  return "IndexTTS2 建议 5～15 秒：保留清晰、无背景音乐的单人语音，效果更稳定。";
}

export function voiceColorFromId(id: string) {
  const palettes = [
    "linear-gradient(135deg, #47646b 0%, #a8ced0 100%)",
    "linear-gradient(135deg, #6b5d4e 0%, #d8c7aa 100%)",
    "linear-gradient(135deg, #4f6175 0%, #b8c7d9 100%)",
    "linear-gradient(135deg, #706070 0%, #d7c1d0 100%)",
    "linear-gradient(135deg, #4e6a59 0%, #b9d7c4 100%)"
  ];
  const total = Array.from(id).reduce((sum, character) => sum + character.charCodeAt(0), 0);
  return palettes[total % palettes.length];
}

export function createImportedVoicePreset(voice: VoiceInfo): VoicePreset | null {
  if (!voice.reference_audio && !voice.model_binding) {
    return null;
  }
  const modelBinding = voice.model_binding
    ? { modelId: voice.model_binding.model_id, weights: voice.model_binding.weights }
    : undefined;
  const serverReferences = Array.isArray(voice.references) && voice.references.length > 0
    ? voice.references
    : voice.reference_audio
      ? [{
          id: voice.active_reference_id ?? "legacy-main",
          name: "主参考",
          reference_audio: voice.reference_audio,
          reference_text: voice.reference_text ?? null,
          source_type: voice.source_type,
          source_url: voice.source_url ?? null,
          original_reference_audio: voice.original_reference_audio ?? null,
          reference_audio_sha256: voice.reference_audio_sha256 ?? null,
          reference_audio_managed: voice.reference_audio_managed,
          created_at: voice.created_at,
          updated_at: voice.updated_at
        }]
      : [];
  const references = serverReferences.map((reference) => ({
    id: reference.id,
    name: reference.name,
    referenceAudio: reference.reference_audio ?? undefined,
    referenceText: reference.reference_text ?? undefined,
    sourceType: reference.source_type,
    sourceUrl: reference.source_url ?? undefined,
    referenceAudioManaged: reference.reference_audio_managed,
    originalReferenceAudio: reference.original_reference_audio ?? undefined
  }));
  return {
    id: voice.id,
    name: voice.name,
    subtitle: modelBinding
      ? `${modelBinding.modelId === "gptsovits" ? "GPT-SoVITS" : modelBinding.modelId} · 专属权重`
      : voiceSourceLabel(voice.source_type),
    initials: voice.name.trim().slice(0, 1) || "音",
    background: voiceColorFromId(voice.id),
    referenceAudio: voice.reference_audio ?? undefined,
    referenceText: voice.reference_text ?? undefined,
    authorizationStatus: voice.authorization_status,
    sourceType: voice.source_type,
    sourceUrl: voice.source_url ?? undefined,
    referenceAudioManaged: voice.reference_audio_managed,
    originalReferenceAudio: voice.original_reference_audio ?? undefined,
    references,
    activeReferenceId: voice.active_reference_id ?? references[0]?.id,
    modelBinding
  };
}

export function createVoiceManagerDraft(voice: VoicePreset | null, referenceId?: string | null): VoiceManagerDraft {
  const reference = voice?.references.find((item) => item.id === referenceId)
    ?? voice?.references.find((item) => item.id === voice?.activeReferenceId)
    ?? voice?.references[0];
  return {
    name: voice?.name ?? "",
    referenceName: reference?.name ?? "",
    referenceText: reference?.referenceText ?? ""
  };
}

export function createGeneratedVoiceName(modelName: string, sourceVoiceName: string) {
  const now = new Date();
  const time = `${now.getHours().toString().padStart(2, "0")}${now.getMinutes().toString().padStart(2, "0")}`;
  return `${modelName}-${sourceVoiceName}-${time}`;
}

export function createGeneratedReferenceName(modelName: string) {
  const now = new Date();
  const time = `${now.getHours().toString().padStart(2, "0")}${now.getMinutes().toString().padStart(2, "0")}`;
  return `${modelName} 生成片段 ${time}`;
}

export function formatDuration(value: number | undefined) {
  if (!value || Number.isNaN(value)) {
    return "0:00";
  }
  const roundedValue = Math.max(1, Math.round(value));
  const minutes = Math.floor(roundedValue / 60);
  const seconds = Math.floor(roundedValue % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export function clampPercent(value: number | null | undefined) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

export function formatPercent(value: number | null | undefined) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return "-";
  }
  return `${Math.round(value)}%`;
}

export function formatMemory(used: number | null | undefined, total: number | null | undefined) {
  if (typeof used !== "number" || typeof total !== "number" || total <= 0) {
    return "-";
  }
  const unit = total >= 1024 ? "GB" : "MB";
  const divisor = total >= 1024 ? 1024 : 1;
  return `${(used / divisor).toFixed(unit === "GB" ? 1 : 0)} / ${(total / divisor).toFixed(unit === "GB" ? 1 : 0)} ${unit}`;
}

export function formatUptime(seconds: number | null | undefined) {
  if (typeof seconds !== "number" || seconds < 1) {
    return "刚刚启动";
  }
  if (seconds < 60) {
    return `${Math.floor(seconds)} 秒`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} 分钟`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分钟`;
}

export function isLocalApiModel(modelId: string) {
  return modelId === "voxcpm2" || modelId === "gptsovits" || modelId === "breeze_tts2";
}

export function isLocalSynthesisModel(model: ModelInfo) {
  return model.id !== "doubao-web" && model.adapter !== "doubao_web";
}

export function localDefaultModelId(modelId: AppSettings["default_model_id"] | undefined): SettingsDraft["default_model_id"] {
  return modelId === "doubao-web" || !modelId ? "indextts2" : modelId;
}

export function isRuntimeControllable(modelId: string) {
  return modelId === "indextts2" || isLocalApiModel(modelId);
}

export function isRealtimeExclusiveTtsModel(modelId: string) {
  return modelId === "indextts2" || modelId === "voxcpm2" || modelId === "gptsovits" || modelId === "breeze_tts2";
}

export function getWorkerStatusForModel(systemStatus: SystemStatus | null, modelId: string) {
  if (modelId === "voxcpm2") {
    return systemStatus?.workers.voxcpm2;
  }
  if (modelId === "gptsovits") {
    return systemStatus?.workers.gptsovits;
  }
  if (modelId === "breeze_tts2") {
    return systemStatus?.workers.breeze_tts2;
  }
  if (modelId === "indextts2") {
    return systemStatus?.workers.indextts2;
  }
  return undefined;
}

export function workerReleaseText(worker: WorkerStatus | undefined, modelId: string) {
  if (modelId === "doubao-web") {
    return "无需显存";
  }
  if (!worker) {
    return "等待状态";
  }
  if (worker.state === "starting") {
    return "服务正在启动";
  }
  if (worker.state === "external") {
    return "外部服务运行中";
  }
  if (!worker.loaded) {
    return isLocalApiModel(modelId) ? "服务未启动" : "显存已释放";
  }
  if ((worker.active_requests ?? 0) > 0) {
    return "正在生成，结束后开始计时";
  }
  if (typeof worker.release_in_seconds === "number") {
    return `${formatDuration(worker.release_in_seconds)} 后释放`;
  }
  return "模型驻留中";
}

export function workerBadgeText(worker: WorkerStatus | undefined, modelId: string) {
  if (modelId === "doubao-web") {
    return "云端服务";
  }
  if (worker?.state === "starting") {
    return "启动中";
  }
  if (worker?.state === "external") {
    return "外部服务";
  }
  if (isLocalApiModel(modelId)) {
    return worker?.loaded ? "服务运行" : "未启动";
  }
  return worker?.loaded ? "模型驻留" : "已释放";
}

export function workerDetailText(worker: WorkerStatus | undefined, modelId: string) {
  if (modelId === "doubao-web") {
    return "豆包通过云端服务生成，切换到它不会卸载或占用本地 GPU 模型。";
  }
  if (worker?.state === "external") {
    return "服务由外部进程启动。本软件只读取状态，不会尝试结束它。";
  }
  if (worker?.state === "starting") {
    return "已创建本地运行时，正在等待服务就绪；此过程不会自动发起语音生成。";
  }
  if (modelId === "voxcpm2") {
    return worker?.loaded
      ? "VoxCPM2 由本软件管理，空闲后会自动停止并释放显存。"
      : "VoxCPM2 会在第一次生成时自动启动本地 API。";
  }
  if (modelId === "gptsovits") {
    return worker?.loaded
      ? "GPT-SoVITS 由本软件管理，空闲后会自动停止并释放显存。"
      : "GPT-SoVITS 会在第一次生成时自动启动本地 API。";
  }
  if (modelId === "breeze_tts2") {
    return worker?.loaded
      ? "Breeze TTS 2 由本软件管理（eager 模式，约占 7.7 GB 显存），空闲后会自动停止并释放显存。"
      : "Breeze TTS 2 会在第一次生成时自动启动本地 API。";
  }
  return worker?.loaded
    ? "IndexTTS2 运行在本软件托管的 worker 中，空闲后会自动退出。"
    : "下一次生成会重新加载模型。";
}

export function modelBadge(model: ModelInfo | undefined) {
  if (!model) {
    return "等待模型";
  }
  if (model.id === "indextts2" || model.id === "voxcpm2" || model.id === "gptsovits" || model.id === "breeze_tts2") {
    return "已接入";
  }
  if (model.id === "doubao-web") {
    return "云端";
  }
  if (model.adapter === "mock") {
    return "演示";
  }
  return "预留";
}

export function modelIdentifierLabel(modelId: string | null | undefined) {
  switch (String(modelId || "").trim().toLowerCase()) {
    case "doubao-web":
      return "豆包 Web TTS";
    case "indextts2":
      return "IndexTTS2";
    case "voxcpm2":
      return "VoxCPM2";
    case "gptsovits":
      return "GPT-SoVITS";
    case "breeze_tts2":
      return "Breeze TTS 2";
    case "sensevoice-small":
      return "SenseVoice Small";
    case "qwen3-asr":
    case "qwen3_asr":
      return "Qwen3 ASR";
    default:
      return String(modelId || "未关联模型").trim() || "未关联模型";
  }
}

export function voiceAuthorizationLabel(status: string | null | undefined) {
  switch (String(status || "").trim().toLowerCase()) {
    case "authorized":
      return "已授权";
    case "source_bilibili_authorized":
      return "B 站来源已授权";
    case "generated_local":
      return "本地生成";
    case "generated_cloud":
      return "云端生成";
    case "user_managed_output":
      return "用户管理";
    case "pending":
      return "待确认";
    default:
      return status ? "已标注" : "未标注";
  }
}

export function hasFeature(model: ModelInfo | undefined, feature: string) {
  return Boolean(model?.features.includes(feature));
}

export function supportsRequestCapability(model: ModelInfo | undefined, capability: string) {
  return Boolean(model?.request_capabilities?.includes(capability));
}

export function featureLabel(feature: string) {
  return featureLabels[feature] ?? feature;
}

export function commercialUseLabel(model: ModelInfo | undefined) {
  if (!model) {
    return "授权未知";
  }
  if (model.commercial_use === "allowed") {
    return "可商用";
  }
  if (model.commercial_use === "restricted") {
    return "商用受限";
  }
  return "授权未知";
}

export function createModelProfileDraft(instance: ModelInstanceProfile): ModelProfileDraft {
  return {
    package_label: instance.package_label ?? "",
    user_note: instance.user_note ?? ""
  };
}

export function modelProfileDraftChanged(instance: ModelInstanceProfile, draft: ModelProfileDraft | undefined) {
  if (!draft) {
    return false;
  }
  return draft.package_label !== (instance.package_label ?? "") || draft.user_note !== (instance.user_note ?? "");
}

export function formatHistoryTime(value: string) {
  return new Date(value).toLocaleString([], {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function modelInstanceStatusLabel(status: string | undefined) {
  if (status === "ready") {
    return "可用";
  }
  if (status === "untested") {
    return "未测试";
  }
  if (status === "missing") {
    return "缺失";
  }
  if (status === "broken") {
    return "需修复";
  }
  if (status === "disabled") {
    return "已禁用";
  }
  return "未知";
}

export function runtimeTypeLabel(runtimeType: string) {
  if (runtimeType === "worker_lazy_pack") {
    return "懒人包 Worker";
  }
  if (runtimeType === "lazy_pack_api") {
    return "本地 API";
  }
  return "预留";
}

export function modelPackageStateLabel(state: ModelPackageRecord["state"]) {
  if (state === "stable") {
    return "当前稳定包";
  }
  if (state === "archived") {
    return "已归档";
  }
  return "候选包";
}

export function modelPackageSourceLabel(sourceKind: ModelPackageRecord["source_kind"]) {
  return sourceKind === "archive" ? "压缩包" : "目录包";
}

export function modelPackageAdapterLabel(status: ModelPackageRecord["inspection"]["adapter_status"]) {
  if (status === "ready") {
    return "适配就绪";
  }
  if (status === "reserved") {
    return "适配器预留";
  }
  if (status === "archive") {
    return "等待解压";
  }
  return "结构待修复";
}

export function taskStatusLabel(status: string) {
  if (status === "queued") {
    return "排队中";
  }
  if (status === "running") {
    return "执行中";
  }
  if (status === "cancelling") {
    return "停止中";
  }
  if (status === "succeeded" || status === "completed") {
    return "已完成";
  }
  if (status === "failed") {
    return "失败";
  }
  if (status === "cancelled") {
    return "已取消";
  }
  if (status === "paused") {
    return "已暂停";
  }
  if (status === "partial") {
    return "部分完成";
  }
  return "未知状态";
}

export function ebookChapterStatusLabel(status: string | null | undefined) {
  switch (status) {
    case "queued":
    case "pending":
      return "等待中";
    case "running":
    case "processing":
      return "生成中";
    case "succeeded":
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    case "cancelled":
      return "已取消";
    case "partial":
      return "部分完成";
    default:
      return "未知状态";
  }
}

export function taskHasMissingResult(task: Pick<TaskSummary, "source" | "stage" | "results">) {
  return (task.results ?? []).some((result) => !result.exists)
    || (task.source === "bilibili" && task.stage === "file_missing");
}

export function taskEventStageLabel(stage: string) {
  const labels: Record<string, string> = {
    queued: "等待调度",
    validating: "校验请求",
    waiting_generation_slot: "等待本地 GPU",
    waiting_cloud_request: "准备云端请求",
    preparing_memory: "整理本地显存",
    preparing_cloud: "校验云端账号",
    starting_adapter: "开始合成",
    finalizing: "整理音频",
    ebook_prefetching: "预制章节",
    ebook_completed: "电子书完成",
    ebook_paused: "电子书暂停",
    ebook_cancelled: "电子书已取消",
    ebook_failed: "电子书待处理",
    downloaded: "已下载",
    file_missing: "文件缺失",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消"
  };
  return labels[stage] ?? stage;
}

export function taskSourceLabel(source: TaskSummary["source"]) {
  if (source === "speech") {
    return "单句生成";
  }
  if (source === "batch_project") {
    return "批量旁白";
  }
  if (source === "bilibili") {
    return "B 站取样";
  }
  if (source === "transcription") {
    return "音视频转写";
  }
  if (source === "audio_enhancement") {
    return "语音增强";
  }
  if (source === "audio_separation") {
    return "人声/伴奏分轨";
  }
  if (source === "alignment") {
    return "强制对齐";
  }
  if (source === "realtime") {
    return "实时对话";
  }
  if (source === "ebook") {
    return "电子书";
  }
  return "监控目录";
}

export function taskResultKindLabel(kind: string) {
  if (kind === "video") {
    return "视频";
  }
  if (kind === "audio") {
    return "音频";
  }
  if (kind === "transcript") {
    return "TXT 转写";
  }
  if (kind === "subtitle") {
    return "SRT 字幕";
  }
  if (kind === "alignment") {
    return "时间轴";
  }
  if (kind === "enhancement") {
    return "增强音频";
  }
  if (kind === "separation") {
    return "分轨音频";
  }
  if (kind === "ebook") {
    return "电子书章节";
  }
  return "文件";
}

export function taskResultIcon(kind: string) {
  if (kind === "ebook") {
    return <BookOpen size={15} strokeWidth={1.9} />;
  }
  if (kind === "video") {
    return <Film size={15} strokeWidth={1.9} />;
  }
  if (kind === "audio" || kind === "enhancement" || kind === "separation") {
    return <Volume2 size={15} strokeWidth={1.9} />;
  }
  if (kind === "subtitle" || kind === "transcript" || kind === "alignment") {
    return <FileText size={15} strokeWidth={1.9} />;
  }
  return <FileText size={15} strokeWidth={1.9} />;
}

export function ebookPrefetchProgress(task: DoubaoPrefetchTask) {
  const chapters = task.chapters ?? [];
  const total = chapters.length || Number(task.progress?.total || 0);
  const completed = chapters.length
    ? chapters.filter((chapter) => chapter.status === "completed").length
    : Number(task.progress?.completed?.length || 0);
  const failed = chapters.length
    ? chapters.filter((chapter) => chapter.status === "failed").length
    : Number(task.progress?.failed?.length || 0);
  return { total, completed, failed, percent: total > 0 ? Math.round((completed / total) * 100) : 0 };
}

export function asEbookTaskSummary(task: DoubaoPrefetchTask): TaskSummary {
  const progress = ebookPrefetchProgress(task);
  const status = task.status === "processing" ? "running" : task.status;
  const bookName = String(task.bookInfo.bookName || "未命名电子书");
  const hasFailure = progress.failed > 0;
  const error = task.chapters?.find((chapter) => chapter.error)?.error
    || task.progress?.failed?.[0]?.error
    || null;
  const stage = status === "running"
    ? "ebook_prefetching"
    : status === "completed"
      ? "ebook_completed"
      : status === "paused"
        ? "ebook_paused"
        : status === "cancelled"
          ? "ebook_cancelled"
          : hasFailure ? "ebook_failed" : "ebook_pending";
  const message = status === "running"
    ? `正在预制第 ${Math.min(progress.completed + 1, Math.max(progress.total, 1))}/${progress.total || "?"} 章。`
    : status === "completed"
      ? `已完成 ${progress.completed}/${progress.total} 章电子书音频。`
      : status === "paused"
        ? `已暂停，已完成 ${progress.completed}/${progress.total} 章。`
        : status === "cancelled"
          ? `已取消，已保留 ${progress.completed}/${progress.total} 章成果。`
          : error || `已完成 ${progress.completed}/${progress.total} 章，${progress.failed} 章需要处理。`;
  return {
    id: `ebook:${task.taskId}`,
    source: "ebook",
    title: `《${bookName}》 · ${progress.total || "?"} 章音频`,
    status,
    stage,
    progress_percent: status === "completed" ? 100 : progress.percent,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
    completed_at: ["completed", "partial", "failed", "cancelled"].includes(status) ? task.updatedAt : null,
    error,
    retryable: ["paused", "cancelled", "partial", "failed"].includes(status),
    cancelable: status === "running",
    events: [{ occurred_at: task.updatedAt, stage, message, level: error ? "error" : "info" }],
    results: [{
      id: `ebook:${task.taskId}:summary`,
      kind: "ebook",
      label: "电子书章节汇总",
      file_name: `《${bookName}》 · ${progress.completed}/${progress.total || "?"} 章音频`,
      model: "doubao-web",
      text: message,
      exists: true,
      downloadable: false
    }]
  };
}

export function settingsDraftHasChanges(draft: SettingsDraft, settings: AppSettings | null) {
  const baseline = createSettingsDraft(settings);
  return (Object.keys(baseline) as Array<keyof SettingsDraft>).some((key) => draft[key] !== baseline[key]);
}

export function displayTaskTitle(value: string | null | undefined) {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    return "未命名任务";
  }
  // A few legacy records were persisted with a broken code page. Keep the
  // raw value in the title/diagnostic paths, but give the visible UI a stable
  // label instead of letting a run of question marks dominate the card.
  return normalized.includes("\uFFFD") || /\?{3,}/.test(normalized)
    ? "历史任务（文本编码异常）"
    : normalized;
}

export function taskResultContextLabel(result: Pick<TaskCenterResult, "file_name" | "label" | "task_title">) {
  const label = result.label?.trim();
  const rawTaskTitle = result.task_title?.trim();
  const taskTitle = rawTaskTitle ? displayTaskTitle(rawTaskTitle) : "";
  const context = taskTitle && taskTitle !== result.file_name && taskTitle !== label
    ? `任务：${taskTitle}`
    : null;
  return [label, context].filter(Boolean).join(" · ") || "成果文件";
}

export function taskResultRelationLabel(relation: TaskCenterResult["relation"]) {
  if (relation === "orphan") {
    return "未关联任务";
  }
  if (relation === "history") {
    return "历史记录";
  }
  return "已关联任务";
}

export function resultDateGroup(value: string): { key: string; label: string } {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { key: "unknown", label: "未标记日期" };
  const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const label = date.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "short" });
  return { key, label };
}

export function resolveTaskResultUrl(url: string) {
  if (/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(url) || /^(?:blob|data|file):/i.test(url)) {
    return url;
  }
  return toAudioUrl(url);
}

export function buildTaskDiagnosticText(task: TaskSummary) {
  const lines = [
    "OpenTTS Studio 任务诊断",
    `任务：${task.title}`,
    `来源：${taskSourceLabel(task.source)}`,
    `状态：${taskStatusLabel(task.status)}`,
    `阶段：${task.stage}`,
    `进度：${task.progress_percent}%`,
    `创建：${task.created_at}`,
    `更新：${task.updated_at}`
  ];
  if (task.error) {
    lines.push(`错误：${task.error}`);
  }
  if (task.log_file) {
    lines.push(`日志：${task.log_file}`);
  }
  if (task.events.length > 0) {
    lines.push("最近事件：");
    lines.push(...task.events.slice(-12).map((event) => `[${event.occurred_at}] ${event.level}/${event.stage}: ${event.message}`));
  }
  return lines.join("\n");
}

export function isTerminalTaskStatus(status: string) {
  return ["succeeded", "completed", "failed", "cancelled"].includes(status);
}

export function getSpeechJobProgress(job: SpeechJob): GenerationProgress {
  const latestEvent = job.events[job.events.length - 1];
  const isCloudJob = job.request.model === "doubao-web";
  const stageMap: Record<string, Omit<GenerationProgress, "percent" | "detail">> = {
    queued: { phaseIndex: 0, phaseTitle: isCloudJob ? "任务已进入云端合成队列" : "任务已进入本地队列", estimate: isCloudJob ? "不会等待本地 GPU 任务" : "等待前序任务完成" },
    validating: { phaseIndex: 0, phaseTitle: isCloudJob ? "校验豆包账号与请求" : "校验本地模型与请求", estimate: "正在读取真实后端状态" },
    waiting_generation_slot: { phaseIndex: 0, phaseTitle: "等待串行生成槽位", estimate: "避免多个本地模型争抢显存" },
    waiting_cloud_request: { phaseIndex: 0, phaseTitle: "准备豆包云端请求", estimate: "仅按 Cookie 限流，不占用本地 GPU" },
    preparing_memory: { phaseIndex: 1, phaseTitle: "整理模型显存", estimate: "避免模型之间争抢显存" },
    preparing_cloud: { phaseIndex: 1, phaseTitle: "校验豆包账号与音色", estimate: "本地 GPU 模型保持原有状态" },
    starting_adapter: { phaseIndex: isCloudJob ? 2 : 1, phaseTitle: isCloudJob ? "豆包云端正在合成" : "适配器已启动", estimate: "模型正在处理请求" },
    finalizing: { phaseIndex: 3, phaseTitle: "整理音频与结果", estimate: isCloudJob ? "即将保存云端音频" : "即将返回本地 WAV 文件" },
    completed: { phaseIndex: 3, phaseTitle: "生成完成", estimate: "音频已写入输出目录" },
    failed: { phaseIndex: 3, phaseTitle: "生成失败", estimate: "可在任务中心查看诊断日志" },
    cancelled: { phaseIndex: 0, phaseTitle: "任务已取消", estimate: "排队任务不会继续启动模型" }
  };
  const fallback = { phaseIndex: 1, phaseTitle: "本地模型正在处理", estimate: "等待后端返回真实阶段" };
  const meta = stageMap[job.stage] ?? fallback;
  return {
    percent: Math.max(3, job.progress_percent),
    phaseIndex: meta.phaseIndex,
    phaseTitle: meta.phaseTitle,
    detail: latestEvent?.message ?? "正在等待后端任务事件。",
    estimate: meta.estimate
  };
}

export function samplerTaskProgress(stage: BilibiliSamplerState["taskStage"]) {
  if (stage === "parsing") {
    return 18;
  }
  if (stage === "loading-audio-options") {
    return 34;
  }
  if (stage === "downloading-video") {
    return 42;
  }
  if (stage === "downloading-audio") {
    return 64;
  }
  if (stage === "converting") {
    return 82;
  }
  if (stage === "merging") {
    return 88;
  }
  if (stage === "completed") {
    return 100;
  }
  return 0;
}

export function formatPackageSize(sizeBytes: number | null | undefined, scanComplete: boolean) {
  if (sizeBytes === null || sizeBytes === undefined) {
    return "体积未统计";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = sizeBytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rendered = `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
  return scanComplete ? rendered : `至少 ${rendered}`;
}

export function formatAssetSize(sizeBytes: number) {
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }
  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isBackendConnectionError(error: unknown) {
  if (error instanceof TypeError) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /failed to fetch|network(?:error| request)|load failed|未响应|连接(?:中断|被拒绝|失败)/i.test(message);
}

export function audioAssetSourceLabel(source: AudioAsset["source"]) {
  if (source === "speech") {
    return "单句生成";
  }
  if (source === "realtime") {
    return "实时对话";
  }
  if (source === "batch_project") {
    return "批量旁白";
  }
  if (source === "audio_enhancement") {
    return "语音增强";
  }
  if (source === "audio_separation") {
    return "人声/伴奏分轨";
  }
  return "输出目录文件";
}

export function audioAssetOriginLabel(origin: AudioAsset["origin"]) {
  if (origin === "local") {
    return "本地合成";
  }
  if (origin === "cloud") {
    return "云端合成";
  }
  return "监控目录";
}

export function isModelInstanceUsable(instance: ModelInstanceProfile | undefined) {
  return Boolean(instance?.enabled) && instance?.status === "ready";
}

export function getSupportedCloneModes(model: ModelInfo | undefined): CloneMode[] {
  if (!model) {
    return ["可控克隆"];
  }
  if (model.id === "breeze_tts2") {
    return ["文本生成", "音色设计", "可控克隆", "极致克隆"];
  }
  const modes: CloneMode[] = [];
  if (hasFeature(model, "voice_design")) {
    modes.push("音色设计");
  }
  if (hasFeature(model, "controllable_clone") || hasFeature(model, "voice_clone") || hasFeature(model, "emotion_control")) {
    modes.push("可控克隆");
  }
  if (hasFeature(model, "extreme_clone")) {
    modes.push("极致克隆");
  }
  return modes.length > 0 ? modes : ["文本生成"];
}

export function cloneModeNeedsVoice(mode: CloneMode) {
  return mode === "可控克隆" || mode === "极致克隆";
}

export function cloneModeNeedsReferenceText(mode: CloneMode, model?: ModelInfo) {
  if (mode === "极致克隆") {
    return true;
  }
  if (model?.id === "breeze_tts2" && mode === "可控克隆") {
    return true;
  }
  return false;
}

export function supportsControlPrompt(model: ModelInfo | undefined, mode: CloneMode) {
  if (mode === "音色设计") {
    return hasFeature(model, "voice_design");
  }
  if (mode === "可控克隆") {
    return hasFeature(model, "controllable_clone") || hasFeature(model, "emotion_control");
  }
  // VoxCPM2 的极致克隆是“参考音频 + 原文”的续写模式。上游 WebUI
  // 也会关闭音色设计指令，避免它被拼进待合成文本。
  if (mode === "极致克隆") {
    return false;
  }
  return false;
}

export function capabilityHint(model: ModelInfo | undefined, mode: CloneMode) {
  if (!model) {
    return "等待模型能力信息";
  }
  if (model.id === "gptsovits" && mode === "可控克隆") {
    return "GPT-SoVITS 会使用参考音频生成目标文本，参考文本可在极致克隆中补充。";
  }
  if (model.id === "gptsovits" && mode === "极致克隆") {
    return "GPT-SoVITS 会同时使用参考音频和参考文本，适合更稳定的音色复刻。";
  }
  if (model.id === "indextts2" && mode === "可控克隆") {
    return "IndexTTS2 会保留所选参考音色，并调用上游情感文本控制；留空时按参考音频完整克隆。";
  }
  if (model.id === "voxcpm2" && mode === "可控克隆") {
    return "VoxCPM2 会优先克隆参考音频的说话人特征；控制文字只能调表达，不能可靠地把男声改成女声。";
  }
  if (model.id === "voxcpm2" && mode === "极致克隆") {
    return "极致克隆使用参考音频及其原文进行无缝续写，音色设计文字会自动关闭。可在音色库中一键识别并校对参考原文。";
  }
  if (model.id === "breeze_tts2" && mode === "文本生成") {
    return "Breeze TTS 2 纯文本模式（tts_plain），无需参考音色，支持正文内联 [笑]、[叹气]、(laugh) 等副语言标签，CFG 固定 1.0。";
  }
  if (model.id === "breeze_tts2" && mode === "音色设计") {
    return "Breeze TTS 2 音色设计（Voice Design），用自然语言描述目标音色与风格（推荐 CFG 4.0），正文支持 [笑]/(laugh) 标签。";
  }
  if (model.id === "breeze_tts2" && mode === "可控克隆") {
    return "Breeze TTS 2 可控克隆（Voice Direction），需同时提供参考音频与逐字原文，并用风格指令引导语气和节奏（带指令推荐 CFG 4.0）。";
  }
  if (model.id === "breeze_tts2" && mode === "极致克隆") {
    return "Breeze TTS 2 极致克隆（Voice Clone），需同时提供参考音频与准确逐字原文，CFG 固定 1.0。";
  }
  if (model.id === "doubao-web") {
    return "从豆包预设音色中选择一个声音后，直接在主工作台生成；账号、阅读预制与缓存仍在豆包管理中心维护。";
  }
  if (mode === "文本生成") {
    return "当前模型只使用目标文本，不需要参考音色。";
  }
  if (mode === "音色设计") {
    return "当前模型支持用控制指令直接设计声音。";
  }
  if (mode === "可控克隆") {
    return "当前模型会使用参考音频进行克隆。";
  }
  return "当前模型会使用参考音频和对应文本进行高相似度克隆。";
}

export function controlPromptPlaceholder(model: ModelInfo | undefined, mode: CloneMode) {
  if (model?.id === "indextts2") {
    return "情绪描述：如惊讶、愤怒、悲伤、恐惧或平静（保持参考音色不变）";
  }
  if (model?.id === "voxcpm2" && mode === "音色设计") {
    return "音色设计：如成熟御姐、低沉男声、清亮少女音";
  }
  if (model?.id === "breeze_tts2" && mode === "音色设计") {
    return "音色设计：用自然语言描述性别、年龄、音色与语气（中英文皆可）";
  }
  if (model?.id === "breeze_tts2" && mode === "可控克隆") {
    return "Voice Direction 风格引导：如“放慢语速、带自然笑意”（留空则退回纯克隆 CFG 1.0）";
  }
  return "控制指令";
}

export function getControlPromptPresets(model: ModelInfo | undefined, mode: CloneMode): ControlPromptPreset[] {
  if (model?.id === "indextts2" && mode === "可控克隆") {
    return INDEXTTS2_EMOTION_PRESETS;
  }
  if (model?.id === "voxcpm2" && mode === "音色设计") {
    return VOXCPM2_VOICE_DESIGN_PRESETS;
  }
  if (model?.id === "voxcpm2" && mode === "可控克隆") {
    return VOXCPM2_CLONE_STYLE_PRESETS;
  }
  if (model?.id === "breeze_tts2" && mode === "音色设计") {
    return BREEZE_TTS2_VOICE_DESIGN_PRESETS;
  }
  if (model?.id === "breeze_tts2" && mode === "可控克隆") {
    return BREEZE_TTS2_DIRECTION_PRESETS;
  }
  return [];
}

export function controlPromptGuide(model: ModelInfo | undefined, mode: CloneMode) {
  if (model?.id === "indextts2") {
    return "IndexTTS2 的情绪文本控制来自上游实验能力。建议只写一种明确情绪，例如惊讶、愤怒、悲伤、恐惧或平静；留空会跟随参考音频的原始表达。";
  }
  if (model?.id === "voxcpm2" && mode === "音色设计") {
    return "推荐结构：年龄与性别 + 音色 + 情绪 + 语速 + 使用场景。";
  }
  if (model?.id === "breeze_tts2" && mode === "音色设计") {
    return "用自然语言描述音色、情绪和节奏（中英文均可）；正文可直接插入 [笑]、[叹气]、(laugh) 等内联事件标签。";
  }
  if (model?.id === "breeze_tts2" && mode === "可控克隆") {
    return "参考音频决定说话人音色，风格指令引导语气、语速与情绪；填写指令后 CFG（推荐 4.0）生效，留空则按纯克隆 CFG 1.0 生成。";
  }
  return "推荐结构：情绪 + 强度 + 语速或停顿；参考音频仍决定说话人音色。";
}

export function getGenerationProgress(modelId: string, elapsedSeconds: number): GenerationProgress {
  if (modelId === "doubao-web") {
    if (elapsedSeconds < 1) {
      return {
        percent: 16,
        phaseIndex: 0,
        phaseTitle: "校验豆包账号与音色",
        detail: "正在检查 Cookie、预设音色与输出格式。",
        estimate: "通常几秒内完成"
      };
    }
    if (elapsedSeconds < 4) {
      return {
        percent: 34 + elapsedSeconds * 8,
        phaseIndex: 2,
        phaseTitle: "豆包云端正在合成",
        detail: "请求已发送到豆包服务，本地 GPU 模型会继续保持原有状态。",
        estimate: "网络繁忙时可能稍慢"
      };
    }
    return {
      percent: Math.min(94, 66 + elapsedSeconds * 3),
      phaseIndex: 3,
      phaseTitle: "转换并保存音频",
      detail: "正在整理云端音频并写入本地输出目录。",
      estimate: "长文本需要更多时间"
    };
  }
  const isIndexTts2 = modelId === "indextts2";
  const isVoxCpm2 = modelId === "voxcpm2";
  const isGptSoVits = modelId === "gptsovits";
  const isBreezeTts2 = modelId === "breeze_tts2";
  if (isBreezeTts2) {
    if (elapsedSeconds < 6) {
      return {
        percent: Math.max(8, 12 + elapsedSeconds * 3),
        phaseIndex: 0,
        phaseTitle: "启动 Breeze TTS 2 本地 API",
        detail: "正在检查独立 .venv、CUDA/BF16 环境与本地服务端口。",
        estimate: "首次冷启动会加载 2 个分片权重"
      };
    }
    if (elapsedSeconds < 32) {
      return {
        percent: 30 + (elapsedSeconds - 6) * 1.8,
        phaseIndex: 1,
        phaseTitle: "加载 Breeze TTS 2 模型",
        detail: "首次调用会以 eager 模式加载模型权重与 12Hz 音频编解码器（约 7.7 GB 显存）。",
        estimate: "通常 25-70 秒"
      };
    }
    if (elapsedSeconds < 68) {
      return {
        percent: 62 + (elapsedSeconds - 32) * 0.75,
        phaseIndex: 2,
        phaseTitle: "合成 24kHz 语音",
        detail: "正在根据文本、内联事件标签与参考音色/风格指令生成音频。",
        estimate: "长文本会更慢"
      };
    }
    return {
      percent: Math.min(94, 88 + (elapsedSeconds - 68) * 0.2),
      phaseIndex: 3,
      phaseTitle: "写入并返回音频",
      detail: "正在等待 Breeze TTS 2 本地服务返回 WAV 文件。",
      estimate: "超过 2 分钟建议查看模型日志"
    };
  }
  if (isGptSoVits) {
    if (elapsedSeconds < 6) {
      return {
        percent: Math.max(8, 12 + elapsedSeconds * 3),
        phaseIndex: 0,
        phaseTitle: "启动 GPT-SoVITS 本地 API",
        detail: "正在检查本地懒人包、运行环境和接口端口。",
        estimate: "首次启动会更慢"
      };
    }
    if (elapsedSeconds < 30) {
      return {
        percent: 30 + (elapsedSeconds - 6) * 1.8,
        phaseIndex: 1,
        phaseTitle: "加载 GPT-SoVITS 权重",
        detail: "首次调用会加载 GPT、SoVITS、声码器和参考音频。",
        estimate: "通常 20-90 秒"
      };
    }
    if (elapsedSeconds < 70) {
      return {
        percent: 58 + (elapsedSeconds - 30) * 0.75,
        phaseIndex: 2,
        phaseTitle: "克隆并合成语音",
        detail: "正在根据目标文本、参考音频和参考文本生成语音。",
        estimate: "长文本或首次冷启动会更慢"
      };
    }
    return {
      percent: Math.min(94, 88 + (elapsedSeconds - 70) * 0.2),
      phaseIndex: 3,
      phaseTitle: "写入并返回音频",
      detail: "正在等待 GPT-SoVITS 返回 WAV 文件。",
      estimate: "超过 2 分钟建议查看服务状态"
    };
  }
  if (isVoxCpm2) {
    if (elapsedSeconds < 6) {
      return {
        percent: Math.max(8, 12 + elapsedSeconds * 3),
        phaseIndex: 0,
        phaseTitle: "启动 VoxCPM2 本地 API",
        detail: "正在检查本地服务和懒人包运行环境。",
        estimate: "首次启动会更慢"
      };
    }
    if (elapsedSeconds < 26) {
      return {
        percent: 30 + (elapsedSeconds - 6) * 2,
        phaseIndex: 1,
        phaseTitle: "加载 VoxCPM2 模型",
        detail: "首次调用会加载权重、声码器和依赖库，显存会开始上升。",
        estimate: "通常 20-60 秒"
      };
    }
    if (elapsedSeconds < 58) {
      return {
        percent: 62 + (elapsedSeconds - 26) * 0.8,
        phaseIndex: 2,
        phaseTitle: "合成语音",
        detail: "正在根据文本、参考音频和控制指令生成音频。",
        estimate: "长文本会更慢"
      };
    }
    return {
      percent: Math.min(94, 88 + (elapsedSeconds - 58) * 0.25),
      phaseIndex: 3,
      phaseTitle: "写入并返回音频",
      detail: "正在等待本地 API 返回 WAV 文件。",
      estimate: "超过 2 分钟建议查看服务日志"
    };
  }
  if (!isIndexTts2) {
    const percent = Math.min(92, 24 + elapsedSeconds * 24);
    return {
      percent,
      phaseIndex: elapsedSeconds < 1 ? 0 : elapsedSeconds < 2 ? 2 : 3,
      phaseTitle: elapsedSeconds < 1 ? "连接本地服务" : elapsedSeconds < 2 ? "合成演示音频" : "写入音频文件",
      detail: "轻量模型通常会很快完成。",
      estimate: "通常 1-3 秒"
    };
  }

  if (elapsedSeconds < 4) {
    return {
      percent: Math.max(8, 10 + elapsedSeconds * 4),
      phaseIndex: 0,
      phaseTitle: "连接后端并创建任务",
      detail: "正在把文本、音色和控制指令送入本地 API。",
      estimate: "首次生成约 20-40 秒"
    };
  }
  if (elapsedSeconds < 14) {
    return {
      percent: 26 + (elapsedSeconds - 4) * 3.2,
      phaseIndex: 1,
      phaseTitle: "加载 IndexTTS2 权重",
      detail: "首次调用会加载模型、声码器和参考音频，后续可通过常驻进程加速。",
      estimate: "显卡和磁盘会影响耗时"
    };
  }
  if (elapsedSeconds < 32) {
    return {
      percent: 58 + (elapsedSeconds - 14) * 1.45,
      phaseIndex: 2,
      phaseTitle: "GPU 推理生成语音",
      detail: "正在根据文本和参考音色生成波形。",
      estimate: "请稍等，长文本会更慢"
    };
  }
  return {
    percent: Math.min(94, 84 + (elapsedSeconds - 32) * 0.35),
    phaseIndex: 3,
    phaseTitle: "整理音频并等待返回",
    detail: "模型可能正在保存 WAV 文件或等待进程返回。",
    estimate: "超过 90 秒建议查看日志"
  };
}
