import type {
  AudioEnhancementInputInfo,
  AudioEnhancementJob,
  AudioEnhancementJobRequest,
  AudioSeparationInputInfo,
  AudioSeparationJob,
  AudioSeparationJobRequest,
  AudioAsset,
  AudioAssetRenameResult,
  AppSettings,
  AppSettingsUpdate,
  BatchProject,
  BatchProjectCreate,
  BatchProjectExport,
  BatchProjectExportChaptersResult,
  BatchProjectExportFolderResult,
  BatchProjectImportFileResult,
  BatchProjectMergeResult,
  BatchProjectRunOptions,
  BatchProjectSummary,
  BatchProjectUpdate,
  BatchSegment,
  BatchSegmentPageResponse,
  CleanSampleRequest,
  CleanSampleResult,
  CleanVoiceReferenceRequest,
  CleanVoiceReferenceResult,
  CreateVoiceReferenceRequest,
  CreateVoiceRequest,
  DoubaoApiEnvelope,
  DoubaoCacheStats,
  DoubaoCachedBook,
  DoubaoCachedChapter,
  DoubaoCookieRecord,
  DoubaoCookieStats,
  DoubaoDeviceId,
  DoubaoDocument,
  DoubaoImportedBook,
  DoubaoLegacySettings,
  DoubaoPrefetchTask,
  DoubaoPrefetchCacheDetail,
  DoubaoPrefetchTaskSummary,
  DoubaoQrSession,
  DoubaoQrStatus,
  DoubaoStatus,
  DoubaoVoice,
  DoubaoRealtimeTurn,
  LegadoBook,
  LegadoChapter,
  ModelHealthResult,
  ModelDirectoriesResponse,
  ModelDirectory,
  ModelInfo,
  ModelInstanceProfile,
  ModelInstancesResponse,
  ModelInstanceUpdate,
  ModelPackageActivation,
  ModelPackageCreate,
  ModelPackageRecord,
  ModelPackageUpdate,
  ModelRuntimeActionResult,
  SettingsBackup,
  SpeechJob,
  SpeechResult,
  SystemStatus,
  TaskSummary,
  TempCacheCleanupResult,
  TempCacheSummary,
  TranscriptionInputInfo,
  TranscriptionJob,
  TranscriptionJobRequest,
  UpdateVoiceRequest,
  UpdateVoiceReferenceRequest,
  VocalCleanCapabilities,
  VoiceAudioRepair,
  VoicePackageExport,
  VoiceQualityReport,
  VoiceInfo,
  GlobalLlmSettings,
  LlmDramaScriptResult,
  LlmPolishResult,
  LlmTextTransformOperation,
  LlmTextTransformResult,
  ProvisionCatalogItem,
  ProvisionCategory,
  ProvisionCleanCacheResult,
  ProvisionEnvironment,
  ProvisionJob,
  ProvisionJobRequest,
  BgmBackupDuplicateStrategy,
  BgmBackupExportResult,
  BgmBackupImportResult,
  BgmClipUpdatePayload,
  BgmImportResult,
  BgmLibraryInfo,
  BgmMixRequest,
  BgmMixResponse,
  BgmOnlineSource,
  BgmOutputFormat,
  BgmSearchResponse,
  BgmSearchScope,
  BgmSourceType,
  NeteaseAccountStatus,
  NeteaseQrPollResult,
  NeteaseQrStartResult,
  SavedBgmClip
} from "./types";

declare global {
  interface Window {
    desktopConfig?: {
      apiBase: string;
    };
  }
}

const FALLBACK_API_BASE = "http://127.0.0.1:8765";

async function fetchWithTimeout(url: string, init: RequestInit | undefined, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      if (timedOut) {
        throw new Error(`本地后端在 ${Math.ceil(timeoutMs / 1000)} 秒内未响应`);
      }
      throw error;
    }
    throw error;
  } finally {
    globalThis.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export function getApiBase(): string {
  return window.desktopConfig?.apiBase ?? FALLBACK_API_BASE;
}

export function normalizeLegadoServiceBase(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (!(["http:", "https:"] as string[]).includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.pathname !== "/") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export type GenerateSpeechOptions = {
  voice?: string;
  voicePrompt?: string;
  referenceAudio?: string;
  referenceText?: string;
  emotion?: string;
  speed?: number;
  pitch?: number;
  responseFormat?: "wav" | "mp3";
  cfg?: number;
  inferenceSteps?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  numBeams?: number;
  repetitionPenalty?: number;
  maxMelTokens?: number;
  normalize?: boolean;
  denoise?: boolean;
};

function buildSpeechPayload(model: string, input: string, options: GenerateSpeechOptions = {}) {
  return {
    model,
    input,
    voice: options.voice,
    voice_prompt: options.voicePrompt,
    reference_audio: options.referenceAudio,
    reference_text: options.referenceText,
    emotion: options.emotion,
    response_format: options.responseFormat ?? "wav",
    speed: options.speed ?? 1,
    pitch: options.pitch,
    cfg: options.cfg,
    inference_steps: options.inferenceSteps,
    temperature: options.temperature,
    top_p: options.topP,
    top_k: options.topK,
    num_beams: options.numBeams,
    repetition_penalty: options.repetitionPenalty,
    max_mel_tokens: options.maxMelTokens,
    normalize: options.normalize,
    denoise: options.denoise
  };
}

export async function fetchModels(): Promise<ModelInfo[]> {
  const response = await fetchWithTimeout(`${getApiBase()}/v1/tts/models`, undefined, 8_000);
  if (!response.ok) {
    throw new Error(`Failed to load models: ${response.status}`);
  }
  return response.json();
}

export async function fetchVoices(): Promise<VoiceInfo[]> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices`);
  if (!response.ok) {
    throw new Error(`Failed to load voices: ${response.status}`);
  }
  return response.json();
}

export async function createVoice(request: CreateVoiceRequest): Promise<VoiceInfo> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request)
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to create voice: ${response.status}`);
  }
  return response.json();
}

export async function deleteVoice(voiceId: string): Promise<void> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${voiceId}`, {
    method: "DELETE"
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to delete voice: ${response.status}`);
  }
}

export async function updateVoice(voiceId: string, request: UpdateVoiceRequest): Promise<VoiceInfo> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${voiceId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request)
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to update voice: ${response.status}`);
  }
  return response.json();
}

export async function createVoiceReference(voiceId: string, request: CreateVoiceReferenceRequest): Promise<VoiceInfo> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${voiceId}/references`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request)
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to add voice reference: ${response.status}`);
  }
  return response.json();
}

export async function updateVoiceReference(voiceId: string, referenceId: string, request: UpdateVoiceReferenceRequest): Promise<VoiceInfo> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${voiceId}/references/${referenceId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request)
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to update voice reference: ${response.status}`);
  }
  return response.json();
}

export async function activateVoiceReference(voiceId: string, referenceId: string): Promise<VoiceInfo> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${voiceId}/references/${referenceId}/activate`, {
    method: "POST"
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to activate voice reference: ${response.status}`);
  }
  return response.json();
}

export async function deleteVoiceReference(voiceId: string, referenceId: string): Promise<VoiceInfo> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${voiceId}/references/${referenceId}`, {
    method: "DELETE"
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to delete voice reference: ${response.status}`);
  }
  return response.json();
}

export async function exportVoicePackage(voiceId: string): Promise<VoicePackageExport> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${voiceId}/export`, {
    method: "POST",
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to export voice package: ${response.status}`);
  }
  return response.json();
}

export async function importVoicePackage(packagePath: string): Promise<VoiceInfo> {
  const response = await fetch(`${getApiBase()}/v1/tts/voices/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ package_path: packagePath })
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to import voice package: ${response.status}`);
  }
  return response.json();
}

export async function fetchVoiceQuality(voiceId: string, referenceId?: string | null): Promise<VoiceQualityReport> {
  const query = referenceId ? `?reference_id=${encodeURIComponent(referenceId)}` : "";
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${encodeURIComponent(voiceId)}/quality${query}`);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to inspect voice quality: ${response.status}`);
  }
  return response.json();
}

export async function repairVoiceAudio(voiceId: string, referenceId?: string | null): Promise<VoiceAudioRepair> {
  const query = referenceId ? `?reference_id=${encodeURIComponent(referenceId)}` : "";
  const response = await fetch(`${getApiBase()}/v1/tts/voices/${encodeURIComponent(voiceId)}/repair-audio${query}`, {
    method: "POST"
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to repair voice audio: ${response.status}`);
  }
  return response.json();
}

export async function fetchVocalCleanCapabilities(): Promise<VocalCleanCapabilities> {
  const response = await fetchWithTimeout(`${getApiBase()}/v1/tts/voices/clean-capabilities`, undefined, 10_000);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `无法读取人声净化能力状态：${response.status}`);
  }
  return response.json();
}

export async function cleanVocalSample(request: CleanSampleRequest): Promise<CleanSampleResult> {
  const response = await fetchWithTimeout(
    `${getApiBase()}/v1/tts/voices/clean-sample`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request)
    },
    360_000
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `提取干净人声失败：${response.status}`);
  }
  return response.json();
}

export async function cleanVoiceReference(
  voiceId: string,
  referenceId: string,
  request: CleanVoiceReferenceRequest
): Promise<CleanVoiceReferenceResult> {
  const response = await fetchWithTimeout(
    `${getApiBase()}/v1/tts/voices/${encodeURIComponent(voiceId)}/references/${encodeURIComponent(referenceId)}/clean`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request)
    },
    360_000
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `提取干净人声失败：${response.status}`);
  }
  return response.json();
}

export function toVoiceReferenceAudioUrl(voiceId: string, referenceId: string, cacheKey?: string | number): string {
  const base = `${getApiBase()}/v1/tts/voices/${encodeURIComponent(voiceId)}/references/${encodeURIComponent(referenceId)}/audio`;
  return cacheKey !== undefined ? `${base}?v=${encodeURIComponent(String(cacheKey))}` : base;
}

export async function recognizeVoiceReference(voiceId: string): Promise<{ voice_id: string; text: string }> {
  const response = await fetchWithTimeout(
    `${getApiBase()}/v1/tts/voices/${voiceId}/recognize`,
    { method: "POST" },
    360_000
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to recognize voice reference: ${response.status}`);
  }
  return response.json();
}

export async function recognizeVoiceReferenceClip(voiceId: string, referenceId: string): Promise<{ voice_id: string; reference_id: string; text: string }> {
  const response = await fetchWithTimeout(
    `${getApiBase()}/v1/tts/voices/${voiceId}/references/${referenceId}/recognize`,
    { method: "POST" },
    360_000
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to recognize voice reference: ${response.status}`);
  }
  return response.json();
}

export async function generateSpeech(
  model: string,
  input: string,
  options: GenerateSpeechOptions = {}
): Promise<SpeechResult> {
  const response = await fetch(`${getApiBase()}/v1/audio/speech`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildSpeechPayload(model, input, options))
  });
  if (!response.ok) {
    throw new Error(`Failed to generate speech: ${response.status}`);
  }
  return response.json();
}

async function jobRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${getApiBase()}${path}`, init);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Task request failed: ${response.status}`);
  }
  return response.json();
}

export function createSpeechJob(model: string, input: string, options: GenerateSpeechOptions = {}): Promise<SpeechJob> {
  return jobRequest<SpeechJob>("/v1/tts/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildSpeechPayload(model, input, options))
  });
}

export function fetchSpeechJob(jobId: string): Promise<SpeechJob> {
  return jobRequest<SpeechJob>(`/v1/tts/jobs/${jobId}`);
}

export function cancelSpeechJob(jobId: string, force = false): Promise<SpeechJob> {
  const suffix = force ? "?force=true" : "";
  return jobRequest<SpeechJob>(`/v1/tts/jobs/${jobId}/cancel${suffix}`, { method: "POST" });
}

export function retrySpeechJob(jobId: string): Promise<SpeechJob> {
  return jobRequest<SpeechJob>(`/v1/tts/jobs/${jobId}/retry`, { method: "POST" });
}

export async function uploadTranscriptionInput(file: File): Promise<TranscriptionInputInfo> {
  const formData = new FormData();
  formData.set("file", file, file.name);
  const response = await fetchWithTimeout(`${getApiBase()}/v1/transcriptions/uploads`, { method: "POST", body: formData }, 15 * 60_000);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `媒体导入失败：${response.status}`);
  }
  return response.json();
}

export function createTranscriptionJob(request: TranscriptionJobRequest): Promise<TranscriptionJob> {
  return jobRequest<TranscriptionJob>("/v1/transcriptions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request)
  });
}

export function fetchTranscriptionJobs(): Promise<TranscriptionJob[]> {
  return jobRequest<TranscriptionJob[]>("/v1/transcriptions");
}

export function fetchTranscriptionJob(jobId: string): Promise<TranscriptionJob> {
  return jobRequest<TranscriptionJob>(`/v1/transcriptions/${jobId}`);
}

export function cancelTranscriptionJob(jobId: string, force = false): Promise<TranscriptionJob> {
  const suffix = force ? "?force=true" : "";
  return jobRequest<TranscriptionJob>(`/v1/transcriptions/${jobId}/cancel${suffix}`, { method: "POST" });
}

export function retryTranscriptionJob(jobId: string): Promise<TranscriptionJob> {
  return jobRequest<TranscriptionJob>(`/v1/transcriptions/${jobId}/retry`, { method: "POST" });
}

export async function fetchTranscriptionExport(jobId: string, format: "txt" | "srt"): Promise<string> {
  const response = await fetchWithTimeout(`${getApiBase()}/v1/transcriptions/${encodeURIComponent(jobId)}/export.${format}`, undefined, 30_000);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `导出失败：${response.status}`);
  }
  return response.text();
}

export async function uploadAudioEnhancementInput(file: File): Promise<AudioEnhancementInputInfo> {
  const formData = new FormData();
  formData.set("file", file, file.name);
  const response = await fetchWithTimeout(`${getApiBase()}/v1/audio-enhancements/uploads`, { method: "POST", body: formData }, 15 * 60_000);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `媒体导入失败：${response.status}`);
  }
  return response.json();
}

export function createAudioEnhancementJob(request: AudioEnhancementJobRequest): Promise<AudioEnhancementJob> {
  return jobRequest<AudioEnhancementJob>("/v1/audio-enhancements", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request)
  });
}

export function fetchAudioEnhancementJobs(): Promise<AudioEnhancementJob[]> {
  return jobRequest<AudioEnhancementJob[]>("/v1/audio-enhancements");
}

export function cancelAudioEnhancementJob(jobId: string, force = false): Promise<AudioEnhancementJob> {
  const suffix = force ? "?force=true" : "";
  return jobRequest<AudioEnhancementJob>(`/v1/audio-enhancements/${jobId}/cancel${suffix}`, { method: "POST" });
}

export function retryAudioEnhancementJob(jobId: string): Promise<AudioEnhancementJob> {
  return jobRequest<AudioEnhancementJob>(`/v1/audio-enhancements/${jobId}/retry`, { method: "POST" });
}

export async function uploadAudioSeparationInput(file: File): Promise<AudioSeparationInputInfo> {
  const formData = new FormData();
  formData.set("file", file, file.name);
  const response = await fetchWithTimeout(`${getApiBase()}/v1/audio-separations/uploads`, { method: "POST", body: formData }, 15 * 60_000);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `媒体导入失败：${response.status}`);
  }
  return response.json();
}

export function createAudioSeparationJob(request: AudioSeparationJobRequest): Promise<AudioSeparationJob> {
  return jobRequest<AudioSeparationJob>("/v1/audio-separations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request)
  });
}

export function fetchAudioSeparationJobs(): Promise<AudioSeparationJob[]> {
  return jobRequest<AudioSeparationJob[]>("/v1/audio-separations");
}

export function cancelAudioSeparationJob(jobId: string, force = false): Promise<AudioSeparationJob> {
  const suffix = force ? "?force=true" : "";
  return jobRequest<AudioSeparationJob>(`/v1/audio-separations/${jobId}/cancel${suffix}`, { method: "POST" });
}

export function retryAudioSeparationJob(jobId: string): Promise<AudioSeparationJob> {
  return jobRequest<AudioSeparationJob>(`/v1/audio-separations/${jobId}/retry`, { method: "POST" });
}

export function clearSpeechJobHistory(): Promise<{
  removed_jobs: number;
  removed_logs: number;
  retained_active_jobs: number;
}> {
  return jobRequest("/v1/tts/jobs/history", { method: "DELETE" });
}

export function deleteSpeechJobHistoryRecord(jobId: string): Promise<{ job_id: string; removed_logs: number }> {
  return jobRequest(`/v1/tts/jobs/${encodeURIComponent(jobId)}/history`, { method: "DELETE" });
}

export function deleteTaskRecord(taskId: string): Promise<{ task_id: string; removed_logs: number }> {
  const encoded = taskId.split("/").map((part) => encodeURIComponent(part)).join("/");
  return jobRequest(`/v1/tasks/${encoded}`, { method: "DELETE" });
}

export function clearTaskRecords(taskIds?: string[]): Promise<{
  removed_tasks: number;
  removed_logs: number;
  skipped_tasks: number;
  removed_ids: string[];
}> {
  return jobRequest("/v1/tasks/clear", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(taskIds ? { task_ids: taskIds } : {})
  });
}

export async function fetchTaskSummaries(): Promise<TaskSummary[]> {
  const payload = await jobRequest<{ tasks: TaskSummary[] }>("/v1/tasks");
  return payload.tasks;
}

export async function fetchAudioAssets(): Promise<AudioAsset[]> {
  const payload = await jobRequest<{ assets: AudioAsset[] }>("/v1/audio-assets");
  return payload.assets;
}

export async function deleteAudioAsset(assetId: string): Promise<void> {
  const response = await fetch(`${getApiBase()}/v1/audio-assets?asset_id=${encodeURIComponent(assetId)}`, {
    method: "DELETE"
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `删除本地音频文件失败：${response.status}`);
  }
}

export async function renameAudioAsset(assetId: string, newName: string): Promise<AudioAssetRenameResult> {
  const response = await fetch(`${getApiBase()}/v1/audio-assets/rename`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ asset_id: assetId, new_name: newName })
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `重命名音频文件失败：${response.status}`);
  }
  return (await response.json()) as AudioAssetRenameResult;
}

async function projectRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${getApiBase()}${path}`, init);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Project request failed: ${response.status}`);
  }
  return response.json();
}

export function fetchBatchProjects(): Promise<BatchProject[]> {
  return projectRequest<BatchProject[]>("/v1/projects");
}

export function deleteBatchProjectSegmentHistory(projectId: string, segmentId: string): Promise<{ project_id: string; segment_id: string }> {
  return projectRequest(`/v1/projects/${encodeURIComponent(projectId)}/segments/${encodeURIComponent(segmentId)}/history`, { method: "DELETE" });
}

export function createBatchProject(payload: BatchProjectCreate): Promise<BatchProject> {
  return projectRequest<BatchProject>("/v1/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function updateBatchProject(projectId: string, payload: BatchProjectUpdate): Promise<BatchProject> {
  return projectRequest<BatchProject>(`/v1/projects/${projectId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function runBatchProject(projectId: string, options?: BatchProjectRunOptions): Promise<BatchProject> {
  const hasBody = Boolean(options && ((options.chapter_indices?.length ?? 0) > 0 || (options.segment_ids?.length ?? 0) > 0));
  return projectRequest<BatchProject>(`/v1/projects/${projectId}/run`, {
    method: "POST",
    ...(hasBody
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options)
        }
      : {})
  });
}

export function retryBatchProject(projectId: string): Promise<BatchProject> {
  return projectRequest<BatchProject>(`/v1/projects/${projectId}/retry`, { method: "POST" });
}

export function cancelBatchProject(projectId: string): Promise<BatchProject> {
  return projectRequest<BatchProject>(`/v1/projects/${projectId}/cancel`, { method: "POST" });
}

export function resumeBatchProject(projectId: string): Promise<BatchProject> {
  return projectRequest<BatchProject>(`/v1/projects/${projectId}/resume`, { method: "POST" });
}

export function fetchBatchProjectExport(projectId: string): Promise<BatchProjectExport> {
  return projectRequest<BatchProjectExport>(`/v1/projects/${projectId}/export`);
}

export function deleteBatchProject(
  projectId: string,
  deleteFiles = false
): Promise<{ project_id: string; deleted_files?: number }> {
  const query = deleteFiles ? "?delete_files=true" : "";
  return projectRequest<{ project_id: string; deleted_files?: number }>(`/v1/projects/${projectId}${query}`, {
    method: "DELETE"
  });
}

export function regenerateBatchSegment(projectId: string, segmentId: string): Promise<BatchProject> {
  return projectRequest<BatchProject>(`/v1/projects/${projectId}/segments/${segmentId}/regenerate`, {
    method: "POST"
  });
}

export function regenerateFlaggedBatchSegments(
  projectId: string,
  includeWarnings = false
): Promise<BatchProject> {
  return projectRequest<BatchProject>(`/v1/projects/${projectId}/regenerate-flagged`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ include_warnings: includeWarnings })
  });
}

export function checkBatchProjectConsistency(projectId: string): Promise<BatchProject> {
  return projectRequest<BatchProject>(`/v1/projects/${projectId}/check-consistency`, {
    method: "POST"
  });
}

export function mergeBatchProjectAudio(
  projectId: string,
  options?: {
    pauseMs?: number;
    normalizeLoudness?: boolean;
    trimSilence?: boolean;
    outputFormat?: "wav" | "mp3";
    generateSrt?: boolean;
    includeSpeakerInSrt?: boolean;
    chapterIndex?: number | null;
    bgmClipId?: string | null;
    bgmVolumeDb?: number;
    bgmDuckingEnabled?: boolean;
    bgmDuckingDb?: number;
    bgmFadeInMs?: number;
    bgmFadeOutMs?: number;
  }
): Promise<BatchProjectMergeResult> {
  return projectRequest<BatchProjectMergeResult>(`/v1/projects/${projectId}/merge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pause_ms: options?.pauseMs ?? 350,
      normalize_loudness: options?.normalizeLoudness ?? true,
      trim_silence: options?.trimSilence ?? true,
      output_format: options?.outputFormat ?? "wav",
      generate_srt: options?.generateSrt ?? true,
      include_speaker_in_srt: options?.includeSpeakerInSrt ?? false,
      chapter_index: options?.chapterIndex ?? null,
      bgm_clip_id: options?.bgmClipId || null,
      bgm_volume_db: options?.bgmVolumeDb ?? -12,
      bgm_ducking_enabled: options?.bgmDuckingEnabled ?? true,
      bgm_ducking_db: options?.bgmDuckingDb ?? 10,
      bgm_fade_in_ms: options?.bgmFadeInMs ?? 600,
      bgm_fade_out_ms: options?.bgmFadeOutMs ?? 1000
    })
  });
}

export function exportBatchProjectFolder(
  projectId: string,
  options?: {
    includeMerged?: boolean;
    pauseMs?: number;
    normalizeLoudness?: boolean;
    trimSilence?: boolean;
    outputFormat?: "wav" | "mp3";
    generateSrt?: boolean;
    includeSpeakerInSrt?: boolean;
  }
): Promise<BatchProjectExportFolderResult> {
  return projectRequest<BatchProjectExportFolderResult>(`/v1/projects/${projectId}/export-folder`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      include_merged: options?.includeMerged ?? true,
      pause_ms: options?.pauseMs ?? 350,
      normalize_loudness: options?.normalizeLoudness ?? true,
      trim_silence: options?.trimSilence ?? true,
      output_format: options?.outputFormat ?? "wav",
      generate_srt: options?.generateSrt ?? true,
      include_speaker_in_srt: options?.includeSpeakerInSrt ?? false
    })
  });
}

export async function fetchModelDirectories(): Promise<ModelDirectory[]> {
  const response = await fetch(`${getApiBase()}/v1/model-directories`);
  if (!response.ok) {
    throw new Error(`Failed to load model directories: ${response.status}`);
  }
  const payload = (await response.json()) as ModelDirectoriesResponse;
  return payload.directories;
}

export async function fetchModelInstances(): Promise<ModelInstanceProfile[]> {
  const response = await fetch(`${getApiBase()}/v1/model-instances`);
  if (!response.ok) {
    throw new Error(`Failed to load model instances: ${response.status}`);
  }
  const payload = (await response.json()) as ModelInstancesResponse;
  return payload.instances;
}

export async function updateModelInstance(
  modelId: string,
  update: ModelInstanceUpdate
): Promise<ModelInstanceProfile> {
  const response = await fetch(`${getApiBase()}/v1/model-instances/${modelId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update)
  });
  if (!response.ok) {
    throw new Error(`Failed to update model instance: ${response.status}`);
  }
  return response.json();
}

export async function checkModelInstance(modelId: string): Promise<ModelHealthResult> {
  const response = await fetch(`${getApiBase()}/v1/model-instances/${modelId}/check`, {
    method: "POST"
  });
  if (!response.ok) {
    throw new Error(`Failed to check model instance: ${response.status}`);
  }
  return response.json();
}

async function modelPackageRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${getApiBase()}${path}`, init);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Model package request failed: ${response.status}`);
  }
  return response.json();
}

export async function fetchModelPackages(): Promise<ModelPackageRecord[]> {
  const payload = await modelPackageRequest<{ packages: ModelPackageRecord[] }>("/v1/model-packages");
  return payload.packages;
}

export function registerModelPackage(payload: ModelPackageCreate): Promise<ModelPackageRecord> {
  return modelPackageRequest<ModelPackageRecord>("/v1/model-packages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function updateModelPackage(packageId: string, payload: ModelPackageUpdate): Promise<ModelPackageRecord> {
  return modelPackageRequest<ModelPackageRecord>(`/v1/model-packages/${packageId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function inspectModelPackage(packageId: string): Promise<ModelPackageRecord> {
  return modelPackageRequest<ModelPackageRecord>(`/v1/model-packages/${packageId}/inspect`, { method: "POST" });
}

export function activateModelPackage(packageId: string): Promise<ModelPackageActivation> {
  return modelPackageRequest<ModelPackageActivation>(`/v1/model-packages/${packageId}/activate`, { method: "POST" });
}

export async function startModelRuntime(modelId: string): Promise<ModelRuntimeActionResult> {
  const response = await fetch(`${getApiBase()}/v1/runtime/models/${modelId}/start`, {
    method: "POST"
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to start model runtime: ${response.status}`);
  }
  return response.json();
}

export async function stopModelRuntime(modelId: string): Promise<ModelRuntimeActionResult> {
  const response = await fetch(`${getApiBase()}/v1/runtime/models/${modelId}/stop`, {
    method: "POST"
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to stop model runtime: ${response.status}`);
  }
  return response.json();
}

export type RealtimeEngineId = "auto" | "breeze_tts2" | "voxcpm2";

export type RealtimeCapabilities = {
  recommended_engine: "breeze_tts2" | "voxcpm2";
  engines: Record<
    "breeze_tts2" | "voxcpm2",
    {
      ready: boolean;
      hint?: string | null;
      label: string;
      requires_reference_text: boolean;
      supports_vocal_events: boolean;
      sample_rate: number;
    }
  >;
  smart_turn: {
    available: boolean;
    model?: string | null;
  };
  asr: {
    recommended: "sherpa_onnx" | "sensevoice_cpu";
    sherpa_available: boolean;
    sherpa_model?: string | null;
    sensevoice_available: boolean;
  };
  vad: {
    available: boolean;
    error?: string | null;
  };
};

export type RealtimeRuntimeReservation = {
  reserved: boolean;
  engine?: string;
  released_models?: string[];
  released_worker?: boolean;
  released_asr?: boolean;
};

export type RealtimeRuntimePrewarm = {
  ready: boolean;
  engine?: string;
  compile_enabled?: boolean;
  compile_warmed?: boolean;
  compile_seconds?: number | null;
  smart_turn?: {
    available?: boolean;
    model?: string | null;
  };
  worker?: {
    loaded?: boolean;
    state?: string;
    managed?: boolean;
    external?: boolean;
  };
  asr?: {
    ready?: boolean;
    backend?: string;
    device?: "auto" | "cuda" | "cpu";
    cpu_fallback?: boolean;
    streaming_partial?: boolean;
    worker?: {
      loaded?: boolean;
      state?: string;
      managed?: boolean;
      device?: string;
    };
  };
};

export type RealtimePrewarmStep = {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "error";
  detail?: string;
};

export type RealtimePrewarmStatus = {
  active: boolean;
  stage: "idle" | "releasing" | "loading_models" | "warming_voice" | "ready" | "error";
  percent: number;
  label: string;
  detail: string;
  engine: string;
  elapsed_seconds: number;
  steps: RealtimePrewarmStep[];
  error?: string | null;
};

export async function fetchRealtimeCapabilities(): Promise<RealtimeCapabilities> {
  const response = await fetchWithTimeout(`${getApiBase()}/v1/realtime/capabilities`, undefined, 5_000);
  if (!response.ok) {
    throw new Error(`无法读取实时语音能力信息（HTTP ${response.status}）`);
  }
  return response.json();
}

export async function fetchRealtimePrewarmStatus(): Promise<RealtimePrewarmStatus> {
  const response = await fetchWithTimeout(`${getApiBase()}/v1/realtime/runtime/prewarm-status`, undefined, 3_000);
  if (!response.ok) {
    throw new Error(`无法读取实时预热进度（HTTP ${response.status}）`);
  }
  return response.json();
}

export async function reserveRealtimeRuntime(engine?: RealtimeEngineId): Promise<RealtimeRuntimeReservation> {
  const response = await fetch(`${getApiBase()}/v1/realtime/runtime/reserve`, {
    method: "POST",
    headers: engine ? { "Content-Type": "application/json" } : undefined,
    body: engine ? JSON.stringify({ engine }) : undefined
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to reserve realtime runtime: ${response.status}`);
  }
  return response.json();
}

export type RealtimeVoiceWarmupResult = {
  warmed: boolean;
  cached?: boolean;
  engine?: string;
  voice_id?: string | null;
  elapsed_ms?: number;
  reason?: string;
};

export type RealtimeSmartTurnDownloadResult = {
  available: boolean;
  downloaded: boolean;
  model?: string | null;
  size_bytes?: number;
};

export type RealtimeLlmTestResult = {
  ok: boolean;
  model: string;
  ttft_ms: number;
  elapsed_ms: number;
};

export async function prewarmRealtimeRuntime(options?: {
  engine?: RealtimeEngineId;
  asrDevice?: "cpu" | "gpu";
  voiceId?: string | null;
  voxcpmSteps?: number;
}): Promise<RealtimeRuntimePrewarm> {
  const hasOptions = Boolean(options?.engine || options?.asrDevice || options?.voiceId || options?.voxcpmSteps);
  const response = await fetch(`${getApiBase()}/v1/realtime/runtime/prewarm`, {
    method: "POST",
    headers: hasOptions ? { "Content-Type": "application/json" } : undefined,
    body: hasOptions
      ? JSON.stringify({
        engine: options?.engine,
        asr_device: options?.asrDevice ?? "cpu",
        voice_id: options?.voiceId ?? null,
        voxcpm_steps: options?.voxcpmSteps
      })
      : undefined
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to prewarm realtime runtime: ${response.status}`);
  }
  return response.json();
}

export async function warmupRealtimeVoice(options: {
  engine?: RealtimeEngineId;
  voiceId?: string | null;
  voxcpmSteps?: number;
}): Promise<RealtimeVoiceWarmupResult> {
  const response = await fetchWithTimeout(
    `${getApiBase()}/v1/realtime/runtime/warmup-voice`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        engine: options.engine,
        voice_id: options.voiceId ?? null,
        voxcpm_steps: options.voxcpmSteps
      })
    },
    65_000
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `音色预热失败（HTTP ${response.status}）`);
  }
  return response.json();
}

export async function downloadRealtimeSmartTurn(): Promise<RealtimeSmartTurnDownloadResult> {
  const response = await fetchWithTimeout(
    `${getApiBase()}/v1/realtime/smart-turn/download`,
    { method: "POST" },
    120_000
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `下载 Smart Turn v3 失败（HTTP ${response.status}）`);
  }
  return response.json();
}

export async function testRealtimeLlm(payload: {
  llmBaseUrl: string;
  llmModel: string;
  llmApiKey: string;
}): Promise<RealtimeLlmTestResult> {
  const response = await fetchWithTimeout(
    `${getApiBase()}/v1/realtime/llm/test`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        llm_base_url: payload.llmBaseUrl.trim(),
        llm_model: payload.llmModel.trim(),
        llm_api_key: payload.llmApiKey
      })
    },
    30_000
  );
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(data?.detail ?? `LLM 测速失败（HTTP ${response.status}）`);
  }
  return response.json();
}

export async function releaseRealtimeRuntime(options?: { keepTtsWarm?: boolean }): Promise<RealtimeRuntimeReservation> {
  const hasOptions = typeof options?.keepTtsWarm === "boolean";
  const response = await fetch(`${getApiBase()}/v1/realtime/runtime/release`, {
    method: "POST",
    headers: hasOptions ? { "Content-Type": "application/json" } : undefined,
    body: hasOptions ? JSON.stringify({ keep_tts_warm: options?.keepTtsWarm }) : undefined
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to release realtime runtime: ${response.status}`);
  }
  return response.json();
}

export async function fetchSystemStatus(): Promise<SystemStatus> {
  const response = await fetchWithTimeout(`${getApiBase()}/v1/system/status`, undefined, 3_000);
  if (!response.ok) {
    throw new Error(`Failed to load system status: ${response.status}`);
  }
  return response.json();
}

export async function fetchAppSettings(): Promise<AppSettings> {
  const response = await fetch(`${getApiBase()}/v1/settings`);
  if (!response.ok) {
    throw new Error(`Failed to load settings: ${response.status}`);
  }
  return response.json();
}

export async function saveAppSettings(update: AppSettingsUpdate): Promise<AppSettings> {
  const response = await fetch(`${getApiBase()}/v1/settings`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update)
  });
  if (!response.ok) {
    throw new Error(`Failed to save settings: ${response.status}`);
  }
  return response.json();
}

export type LlmRequestOptions = {
  modelName?: string;
  mode?: string;
};

async function llmRequest<T>(path: string, body: Record<string, unknown>, timeoutMs = 90_000): Promise<T> {
  const response = await fetchWithTimeout(`${getApiBase()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }, timeoutMs);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `LLM 请求失败：${response.status}`);
  }
  return response.json() as Promise<T>;
}

export async function testLlmConnection(settings: GlobalLlmSettings): Promise<{
  ok: boolean;
  model: string;
  reply: string;
  ttft_ms?: number;
  slow_for_realtime?: boolean;
}> {
  return llmRequest("/v1/llm/test", {
    base_url: settings.baseUrl.trim(),
    model: settings.model.trim(),
    api_key: settings.apiKey,
    temperature: settings.temperature,
    max_tokens: 64
  }, 40_000);
}

export async function polishVoicePrompt(settings: GlobalLlmSettings, keywords: string, options: LlmRequestOptions = {}): Promise<LlmPolishResult> {
  return llmRequest("/v1/llm/polish-prompt", {
    base_url: settings.baseUrl.trim(),
    model: settings.model.trim(),
    api_key: settings.apiKey,
    temperature: settings.temperature,
    max_tokens: Math.max(settings.maxTokens, 256),
    keywords,
    model_name: options.modelName ?? "VoxCPM2",
    mode: options.mode ?? "音色设计"
  });
}

export async function transformLlmText(
  settings: GlobalLlmSettings,
  text: string,
  operation: LlmTextTransformOperation,
  options: { targetLanguage?: string; style?: string } = {}
): Promise<LlmTextTransformResult> {
  return llmRequest("/v1/llm/transform-text", {
    base_url: settings.baseUrl.trim(),
    model: settings.model.trim(),
    api_key: settings.apiKey,
    temperature: settings.temperature,
    max_tokens: settings.maxTokens,
    operation,
    text,
    target_language: options.targetLanguage ?? "中文",
    style: options.style ?? "自然、适合直接朗读"
  }, 130_000);
}

export async function exportSettingsBackup(): Promise<SettingsBackup> {
  const response = await fetch(`${getApiBase()}/v1/settings/export`);
  if (!response.ok) {
    throw new Error(`Failed to export settings: ${response.status}`);
  }
  return response.json();
}

export async function importSettingsBackup(backup: SettingsBackup): Promise<AppSettings> {
  const response = await fetch(`${getApiBase()}/v1/settings/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(backup)
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(payload?.detail ?? `Failed to import settings: ${response.status}`);
  }
  return response.json();
}

export function toAudioUrl(audioUrl: string): string {
  if (!audioUrl) {
    return "";
  }
  if (/^(?:https?:|blob:|data:|file:)/i.test(audioUrl)) {
    return audioUrl;
  }
  const [rawPath, ...queryParts] = audioUrl.split("?");
  const encodedPath = rawPath
    .split("/")
    .map((segment) => {
      if (!segment) return "";
      try {
        return encodeURIComponent(decodeURIComponent(segment));
      } catch {
        return encodeURIComponent(segment);
      }
    })
    .join("/");
  const query = queryParts.length > 0 ? `?${queryParts.join("?")}` : "";
  return `${getApiBase()}${encodedPath}${query}`;
}

async function doubaoRequest<T>(path: string, init?: RequestInit, timeoutMs = 30_000): Promise<T> {
  const response = await fetchWithTimeout(`${getApiBase()}${path}`, init, timeoutMs);
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as
      | { detail?: string | Array<{ msg?: string }>; message?: string }
      | null;
    const detail = Array.isArray(payload?.detail)
      ? payload?.detail.map((item) => item.msg).filter(Boolean).join("；")
      : payload?.detail;
    throw new Error(detail || payload?.message || `豆包服务请求失败：${response.status}`);
  }
  return response.json() as Promise<T>;
}

async function doubaoData<T>(path: string, init?: RequestInit, timeoutMs = 30_000): Promise<T> {
  const payload = await doubaoRequest<DoubaoApiEnvelope<T>>(path, init, timeoutMs);
  if (!payload.success) {
    throw new Error(payload.message || "豆包服务返回失败");
  }
  return payload.data;
}

function jsonRequest(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  };
}

export function fetchDoubaoStatus(): Promise<DoubaoStatus> {
  return doubaoData<DoubaoStatus>("/v1/doubao/status");
}

export async function fetchDoubaoVoices(query = "", gender = ""): Promise<DoubaoVoice[]> {
  const parameters = new URLSearchParams();
  if (query.trim()) parameters.set("query", query.trim());
  if (gender) parameters.set("gender", gender);
  const suffix = parameters.size ? `?${parameters}` : "";
  return doubaoData<DoubaoVoice[]>(`/v1/doubao/voices${suffix}`);
}

export async function generateDoubaoSpeech(options: {
  input: string;
  voice: string;
  speed: number;
  pitch: number;
  responseFormat: "mp3" | "wav";
}): Promise<SpeechResult> {
  return doubaoRequest<SpeechResult>(
    "/v1/audio/speech",
    jsonRequest("POST", {
      model: "doubao-web",
      input: options.input,
      voice: options.voice,
      speed: options.speed,
      pitch: options.pitch,
      response_format: options.responseFormat
    }),
    120_000
  );
}

export async function importDoubaoEbook(file: File): Promise<DoubaoImportedBook> {
  const body = new FormData();
  body.append("file", file, file.name);
  return doubaoData<DoubaoImportedBook>("/v1/doubao/books/import", { method: "POST", body }, 120_000);
}

export async function generateDoubaoRealtimeTurn(
  settings: GlobalLlmSettings,
  options: {
    messages: Array<{ role: "user" | "assistant"; text: string }>;
    voiceId: string;
    speechRate: number;
    pitch: number;
    responseFormat: "mp3" | "wav";
  },
  signal?: AbortSignal
): Promise<DoubaoRealtimeTurn> {
  return doubaoRequest<DoubaoRealtimeTurn>(
    "/v1/doubao/realtime/turn",
    {
      ...jsonRequest("POST", {
        base_url: settings.baseUrl.trim(),
        model: settings.model.trim(),
        api_key: settings.apiKey,
        system_prompt: settings.systemPrompt,
        temperature: settings.temperature,
        max_tokens: settings.maxTokens,
        messages: options.messages,
        voice_id: options.voiceId,
        speech_rate: options.speechRate,
        pitch: options.pitch,
        response_format: options.responseFormat
      }),
      signal
    },
    180_000
  );
}

export async function fetchDoubaoCookies(): Promise<{ cookies: DoubaoCookieRecord[]; stats: DoubaoCookieStats }> {
  const payload = await doubaoRequest<DoubaoApiEnvelope<DoubaoCookieRecord[]> & { stats: DoubaoCookieStats }>(
    "/v1/doubao/cookies"
  );
  return { cookies: payload.data, stats: payload.stats };
}

export function fetchDoubaoCookie(cookieId: string, reveal = true): Promise<DoubaoCookieRecord> {
  return doubaoData<DoubaoCookieRecord>(`/v1/doubao/cookies/${encodeURIComponent(cookieId)}?reveal=${reveal}`);
}

export function createDoubaoCookie(payload: { name: string; value: string; description?: string }): Promise<DoubaoCookieRecord> {
  return doubaoData<DoubaoCookieRecord>("/v1/doubao/cookies", jsonRequest("POST", payload));
}

export function updateDoubaoCookie(
  cookieId: string,
  payload: { name?: string; value?: string; description?: string }
): Promise<DoubaoCookieRecord> {
  return doubaoData<DoubaoCookieRecord>(
    `/v1/doubao/cookies/${encodeURIComponent(cookieId)}`,
    jsonRequest("PUT", payload)
  );
}

export function deleteDoubaoCookie(cookieId: string): Promise<unknown> {
  return doubaoRequest(`/v1/doubao/cookies/${encodeURIComponent(cookieId)}`, { method: "DELETE" });
}

export function clearDoubaoCookies(): Promise<{ deleted: number }> {
  return doubaoData<{ deleted: number }>("/v1/doubao/cookies", { method: "DELETE" });
}

export function testDoubaoCookie(cookieId: string): Promise<DoubaoCookieRecord & { isValid: boolean; validationMessage: string }> {
  return doubaoData(`/v1/doubao/cookies/${encodeURIComponent(cookieId)}/test`, { method: "POST" }, 60_000);
}

export function testAllDoubaoCookies(indexes: number[]): Promise<{
  successCount: number;
  failCount: number;
  total: number;
  results: Array<{
    index: number;
    cookieId?: string;
    name?: string;
    success: boolean;
    error?: string;
    result?: { isValid: boolean; message: string; checkedAt: string | null; duration: number | null };
  }>;
}> {
  return doubaoData("/v1/doubao/cookies/batch/test", jsonRequest("POST", { indexes }), 120_000);
}

export function toggleDoubaoCookie(cookieId: string): Promise<DoubaoCookieRecord> {
  return doubaoData(`/v1/doubao/cookies/${encodeURIComponent(cookieId)}/toggle`, { method: "POST" });
}

export function rotateDoubaoCookie(cookieId?: string): Promise<DoubaoCookieRecord> {
  return doubaoData("/v1/doubao/cookies/rotate", jsonRequest("POST", { cookieId: cookieId || null }));
}

export function configureDoubaoCookieRotation(payload: {
  usageLimitEnabled: boolean;
  usageCountPerCookie: number;
}): Promise<DoubaoCookieStats["rotation"]> {
  return doubaoData("/v1/doubao/cookies/rotation-config", jsonRequest("POST", payload));
}

export function setDoubaoCookieUsageLimit(cookieId: string, limit: number): Promise<{ id: string; name: string; limit: number }> {
  return doubaoData(
    `/v1/doubao/cookies/${encodeURIComponent(cookieId)}/usage-limit`,
    jsonRequest("PUT", { limit })
  );
}

export function startDoubaoQrLogin(): Promise<DoubaoQrSession> {
  return doubaoData("/v1/doubao/auth/qr-code", { method: "POST" }, 45_000);
}

export function pollDoubaoQrLogin(sessionId: string): Promise<DoubaoQrStatus> {
  return doubaoData("/v1/doubao/auth/qr-status", jsonRequest("POST", { sessionId }), 45_000);
}

export function confirmDoubaoQrLogin(sessionId: string, cookieName: string): Promise<{ id: string; name: string }> {
  return doubaoData("/v1/doubao/auth/qr-confirm", jsonRequest("POST", { sessionId, cookieName }));
}

export function fetchLegadoBooks(serverIp: string, serverPort: number): Promise<LegadoBook[]> {
  return doubaoData("/api/legado/proxy/bookshelf", jsonRequest("POST", { serverIp, serverPort }), 60_000);
}

export function fetchLegadoChapters(serverIp: string, serverPort: number, bookUrl: string): Promise<LegadoChapter[]> {
  return doubaoData(
    "/api/legado/proxy/chapters",
    jsonRequest("POST", { serverIp, serverPort, bookUrl }),
    60_000
  );
}

export function fetchLegadoChapterContent(
  serverIp: string,
  serverPort: number,
  bookUrl: string,
  chapterIndex: number
): Promise<unknown> {
  return doubaoData(
    "/api/legado/proxy/content",
    jsonRequest("POST", { serverIp, serverPort, bookUrl, chapterIndex }),
    60_000
  );
}

export function generateLegadoBookId(bookUrl: string): Promise<{ bookId: string; bookUrl: string }> {
  return doubaoData(`/api/legado/book-id/generate?bookUrl=${encodeURIComponent(bookUrl)}`);
}

export function startDoubaoPrefetch(payload: {
  bookInfo: { bookId: string; bookName: string; bookUrl: string };
  chaptersInfo: Array<{
    chapterId: string;
    chapterTitle: string;
    chapterUrl?: string;
    chapterIndex: number;
    content?: string;
  }>;
  options: Record<string, unknown>;
}): Promise<{ taskId: string; status: string; progress: { total: number; completed: number; failed: number } }> {
  return doubaoData("/api/legado/prefetch/batch-start", jsonRequest("POST", payload));
}

export function fetchDoubaoPrefetchTasks(): Promise<DoubaoPrefetchTask[]> {
  return doubaoData("/api/legado/prefetch/tasks");
}

export function pauseDoubaoPrefetch(taskId: string): Promise<unknown> {
  return doubaoRequest(`/api/legado/prefetch/pause/${encodeURIComponent(taskId)}`, { method: "POST" });
}

export function resumeDoubaoPrefetch(taskId: string): Promise<unknown> {
  return doubaoRequest(`/api/legado/prefetch/resume/${encodeURIComponent(taskId)}`, { method: "POST" });
}

export function cancelDoubaoPrefetch(taskId: string): Promise<unknown> {
  return doubaoRequest(`/api/legado/prefetch/cancel/${encodeURIComponent(taskId)}`, { method: "POST" });
}

export function retryDoubaoPrefetch(taskId: string, chapterId?: string): Promise<unknown> {
  return doubaoRequest(
    `/api/legado/prefetch/retry/${encodeURIComponent(taskId)}`,
    jsonRequest("POST", chapterId ? { chapterId } : {})
  );
}

export function deleteDoubaoPrefetchTask(taskId: string): Promise<unknown> {
  return doubaoRequest(`/api/legado/prefetch/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
}

export function deleteDoubaoPrefetchFiles(taskId: string): Promise<unknown> {
  return doubaoRequest(`/api/legado/prefetch/files/${encodeURIComponent(taskId)}`, { method: "DELETE" });
}

export function fetchDoubaoPrefetchCacheDetail(bookId: string, chapterId: string): Promise<DoubaoPrefetchCacheDetail> {
  return doubaoData(
    `/api/legado/prefetch/cache/${encodeURIComponent(bookId)}/${encodeURIComponent(chapterId)}`
  );
}

export function fetchDoubaoPrefetchTaskSummary(taskId: string): Promise<DoubaoPrefetchTaskSummary> {
  return doubaoData(`/api/legado/prefetch/tasks/${encodeURIComponent(taskId)}/summary`);
}

export function deleteDoubaoPrefetchChapter(bookId: string, chapterId: string): Promise<unknown> {
  return doubaoRequest(
    `/api/legado/prefetch/chapter/${encodeURIComponent(bookId)}/${encodeURIComponent(chapterId)}`,
    { method: "DELETE" }
  );
}

export function startLegadoBookCache(
  bookInfo: LegadoBook,
  serverIp: string,
  serverPort: number
): Promise<Record<string, unknown>> {
  return doubaoData(
    "/api/legado/book-cache/start",
    jsonRequest("POST", { bookInfo, serverIp, serverPort }),
    30 * 60_000
  );
}

export function cancelLegadoBookCache(bookUrl: string): Promise<unknown> {
  return doubaoRequest("/api/legado/book-cache/cancel", jsonRequest("POST", { bookUrl }));
}

export function fetchDoubaoCachedBooks(source?: "cache" | "prefetch"): Promise<DoubaoCachedBook[]> {
  const suffix = source ? `?source=${source}` : "";
  return doubaoData(`/api/legado/book-cache/list${suffix}`);
}

export function fetchDoubaoCacheStats(): Promise<DoubaoCacheStats> {
  return doubaoData("/api/legado/book-cache/stats");
}

export function fetchDoubaoCachedChapters(
  bookUrl: string,
  source?: "cache" | "prefetch" | string
): Promise<DoubaoCachedChapter[]> {
  const parameters = new URLSearchParams({ bookUrl });
  if (source) parameters.set("source", source);
  return doubaoData(`/api/legado/book-cache/chapters?${parameters}`);
}

export function fetchDoubaoCachedChapter(bookUrl: string, chapterIndex: number): Promise<Record<string, unknown>> {
  const parameters = new URLSearchParams({ bookUrl, chapterIndex: String(chapterIndex) });
  return doubaoData(`/api/legado/book-cache/chapter?${parameters}`);
}

export function deleteDoubaoCachedBook(bookUrl: string): Promise<unknown> {
  return doubaoRequest(`/api/legado/book-cache/delete?bookUrl=${encodeURIComponent(bookUrl)}`, { method: "DELETE" });
}

export function clearDoubaoBookCache(type: "cache" | "prefetch" | "all"): Promise<{
  cacheDeletedCount: number;
  prefetchDeletedCount: number;
  totalDeletedCount: number;
}> {
  return doubaoData(`/api/legado/book-cache/clear?type=${type}`, { method: "DELETE" });
}

export function fetchDoubaoLegacySettings(): Promise<DoubaoLegacySettings> {
  return doubaoData("/api/settings");
}

export function saveDoubaoLegacySettings(settings: Partial<DoubaoLegacySettings>): Promise<DoubaoLegacySettings> {
  return doubaoData("/api/settings", jsonRequest("POST", settings));
}

export function resetDoubaoLegacySettings(): Promise<DoubaoLegacySettings> {
  return doubaoData("/api/settings/reset", { method: "POST" });
}

export function fetchDoubaoDeviceId(): Promise<DoubaoDeviceId> {
  return doubaoData("/api/settings/device-id");
}

export function regenerateDoubaoDeviceId(): Promise<DoubaoDeviceId> {
  return doubaoData("/api/settings/device-id/regenerate", { method: "POST" });
}

export function setDoubaoDeviceIdAutoGenerate(enabled: boolean): Promise<DoubaoDeviceId> {
  return doubaoData("/api/settings/device-id/auto-generate", jsonRequest("POST", { enabled }));
}

export function fetchDoubaoDocuments(query = ""): Promise<DoubaoDocument[]> {
  return query.trim()
    ? doubaoData(`/api/docs/search?q=${encodeURIComponent(query.trim())}`)
    : doubaoData("/api/docs");
}

export function fetchDoubaoDocument(documentId: string): Promise<DoubaoDocument> {
  return doubaoData(`/api/docs/${encodeURIComponent(documentId)}`);
}

export function cleanDoubaoLogCache(): Promise<{ deletedCount: number; totalSize: number }> {
  return doubaoData("/api/console/clean-cache");
}

export function deleteDoubaoAudio(filename: string): Promise<{ deleted: boolean }> {
  return doubaoData(`/api/audio/${encodeURIComponent(filename)}`, { method: "DELETE" });
}

export function getLegadoRealtimeConfigUrl(voiceId: string, delay: number, serviceBase = getApiBase()): string {
  const base = normalizeLegadoServiceBase(serviceBase);
  if (!base) return "";
  const parameters = new URLSearchParams({ voiceId, delay: String(delay) });
  return `${base}/api/legado/tts-config?${parameters}`;
}

export function getLegadoPrefabConfigUrl(serviceBase = getApiBase()): string {
  const base = normalizeLegadoServiceBase(serviceBase);
  return base ? `${base}/api/legado/tts-config-prefab` : "";
}

export function getLegadoImportUrl(configUrl: string): string {
  const trimmed = configUrl.trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return "";
  return `legado://import/httpTTS?src=${encodeURIComponent(parsed.toString())}`;
}

export async function testLegadoTtsConfig(configUrl: string): Promise<{ name: string; streamUrl: string }> {
  const response = await fetchWithTimeout(configUrl, { headers: { Accept: "application/json" } }, 12_000);
  if (!response.ok) {
    throw new Error(`阅读配置地址返回 ${response.status}`);
  }
  const payload = (await response.json().catch(() => null)) as { name?: unknown; url?: unknown } | null;
  if (!payload || typeof payload.name !== "string" || !payload.name.trim() || typeof payload.url !== "string" || !payload.url.trim()) {
    throw new Error("配置响应缺少有效的 name 或 url 字段");
  }
  return { name: payload.name, streamUrl: payload.url };
}


async function provisionJson<T>(path: string, init?: RequestInit, timeoutMs = 15_000): Promise<T> {
  const response = await fetchWithTimeout(`${getApiBase()}${path}`, init, timeoutMs);
  if (!response.ok) {
    let detail = `请求失败 (${response.status})`;
    try {
      const payload = (await response.json()) as { detail?: unknown };
      if (typeof payload.detail === "string" && payload.detail.trim()) {
        detail = payload.detail;
      }
    } catch {
      // ignore invalid JSON error payload
    }
    throw new Error(detail);
  }
  return (await response.json()) as T;
}

export function fetchProvisionEnvironment(): Promise<ProvisionEnvironment> {
  return provisionJson("/v1/model-provisioning/environment");
}

export function fetchProvisionCatalog(category?: ProvisionCategory): Promise<ProvisionCatalogItem[]> {
  const query = category ? `?category=${encodeURIComponent(category)}` : "";
  return provisionJson(`/v1/model-provisioning/catalog${query}`);
}

export function fetchProvisionJobs(): Promise<ProvisionJob[]> {
  return provisionJson("/v1/model-provisioning/jobs");
}

export function startModelProvision(payload: ProvisionJobRequest): Promise<ProvisionJob> {
  return provisionJson("/v1/model-provisioning/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function cancelModelProvision(jobId: string): Promise<ProvisionJob> {
  return provisionJson(`/v1/model-provisioning/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST"
  });
}

export function retryModelProvision(jobId: string): Promise<ProvisionJob> {
  return provisionJson(`/v1/model-provisioning/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: "POST"
  });
}

export function cleanProvisionModelCache(modelId: string): Promise<ProvisionCleanCacheResult> {
  return provisionJson(`/v1/model-provisioning/models/${encodeURIComponent(modelId)}/clean-cache`, {
    method: "POST"
  });
}

export function fetchTempCacheSummary(orphansOnly = false): Promise<TempCacheSummary> {
  return provisionJson(`/v1/system/temp-cache?orphans_only=${orphansOnly ? "true" : "false"}`);
}

export function cleanupTempCache(orphansOnly = false): Promise<TempCacheCleanupResult> {
  return provisionJson(`/v1/system/temp-cache/cleanup?orphans_only=${orphansOnly ? "true" : "false"}`, {
    method: "POST"
  });
}

export function toBgmAudioUrl(clipId: string): string {
  return `${getApiBase()}/v1/bgm/${encodeURIComponent(clipId)}/audio`;
}

export function resolveBgmAssetUrl(audioUrl: string): string {
  if (/^https?:\/\//i.test(audioUrl)) {
    return audioUrl;
  }
  const suffix = audioUrl.startsWith("/") ? audioUrl : `/${audioUrl}`;
  return `${getApiBase()}${suffix}`;
}

export function toBgmPreviewUrl(source: BgmOnlineSource, trackId: string): string {
  const params = new URLSearchParams({ source, track_id: trackId });
  return `${getApiBase()}/v1/bgm/preview?${params.toString()}`;
}

export function toDouyinBgmPreviewUrl(mediaUrl: string): string {
  const params = new URLSearchParams({ url: mediaUrl });
  return `${getApiBase()}/v1/bgm/douyin/preview?${params.toString()}`;
}

export function searchOnlineBgm(options: {
  query: string;
  source?: BgmSearchScope;
  limit?: number;
  shortOnly?: boolean;
}): Promise<BgmSearchResponse> {
  const params = new URLSearchParams({
    q: options.query.trim(),
    source: options.source ?? "all",
    limit: String(options.limit ?? 14),
    short_only: String(options.shortOnly ?? true)
  });
  return provisionJson<BgmSearchResponse>(`/v1/bgm/search?${params.toString()}`, {}, 20_000);
}

export function downloadOnlineBgm(payload: {
  source: BgmOnlineSource;
  trackId: string;
  title?: string;
  artist?: string;
  outputFormat?: BgmOutputFormat;
  saveToLibrary?: boolean;
}): Promise<BgmImportResult> {
  return provisionJson<BgmImportResult>(
    "/v1/bgm/download",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: payload.source,
        track_id: payload.trackId,
        title: payload.title ?? "",
        artist: payload.artist ?? "",
        output_format: payload.outputFormat ?? "mp3",
        save_to_library: Boolean(payload.saveToLibrary)
      })
    },
    180_000
  );
}

export function convertNcmFile(payload: {
  file: File;
  outputFormat?: BgmOutputFormat;
  saveToLibrary?: boolean;
  name?: string;
}): Promise<BgmImportResult> {
  const form = new FormData();
  form.set("file", payload.file, payload.file.name);
  form.set("output_format", payload.outputFormat ?? "mp3");
  form.set("save_to_library", payload.saveToLibrary ? "true" : "false");
  if (payload.name?.trim()) {
    form.set("name", payload.name.trim());
  }
  return provisionJson<BgmImportResult>("/v1/bgm/convert-ncm", { method: "POST", body: form }, 180_000);
}

export function fetchNeteaseAuthStatus(refresh = false): Promise<NeteaseAccountStatus> {
  return provisionJson<NeteaseAccountStatus>(`/v1/bgm/netease/auth/status?refresh=${refresh ? "true" : "false"}`);
}

export function startNeteaseQrLogin(): Promise<NeteaseQrStartResult> {
  return provisionJson<NeteaseQrStartResult>("/v1/bgm/netease/auth/qr/start", { method: "POST" }, 15_000);
}

export function pollNeteaseQrLogin(sessionId: string): Promise<NeteaseQrPollResult> {
  const params = new URLSearchParams({ session_id: sessionId });
  return provisionJson<NeteaseQrPollResult>(`/v1/bgm/netease/auth/qr/poll?${params.toString()}`, {}, 15_000);
}

export function logoutNeteaseAccount(): Promise<{ logged_out: boolean }> {
  return provisionJson<{ logged_out: boolean }>("/v1/bgm/netease/auth/logout", { method: "POST" });
}

export async function fetchSavedBgmClips(): Promise<SavedBgmClip[]> {
  const payload = await provisionJson<{ clips: SavedBgmClip[] }>("/v1/bgm");
  return Array.isArray(payload?.clips) ? payload.clips : [];
}

export async function saveBgmClip(payload: {
  blob: Blob;
  name: string;
  fileName?: string;
  sourceName?: string;
  sourceType?: BgmSourceType | string;
  favorite?: boolean;
  tags?: string[];
  note?: string;
  durationSeconds?: number;
  sourceTrimStartSeconds?: number;
  sourceTrimEndSeconds?: number;
}): Promise<SavedBgmClip> {
  const form = new FormData();
  const safeFileName = payload.fileName?.trim()
    || `${payload.name.replace(/[<>:"/\\|?*]/g, "_").slice(0, 48) || "bgm-clip"}.wav`;
  form.set("file", payload.blob, safeFileName);
  form.set("name", payload.name.trim());
  if (payload.sourceName) form.set("source_name", payload.sourceName);
  if (payload.sourceType) form.set("source_type", payload.sourceType);
  if (payload.favorite !== undefined) form.set("favorite", payload.favorite ? "true" : "false");
  if (payload.tags && payload.tags.length > 0) form.set("tags", JSON.stringify(payload.tags));
  if (payload.note) form.set("note", payload.note);
  if (payload.durationSeconds !== undefined) form.set("duration_seconds", String(payload.durationSeconds));
  if (payload.sourceTrimStartSeconds !== undefined) {
    form.set("source_trim_start_seconds", String(payload.sourceTrimStartSeconds));
  }
  if (payload.sourceTrimEndSeconds !== undefined) {
    form.set("source_trim_end_seconds", String(payload.sourceTrimEndSeconds));
  }
  return provisionJson<SavedBgmClip>("/v1/bgm", { method: "POST", body: form }, 60_000);
}

export function updateSavedBgmClip(clipId: string, payload: BgmClipUpdatePayload): Promise<SavedBgmClip> {
  return provisionJson<SavedBgmClip>(`/v1/bgm/${encodeURIComponent(clipId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function renameSavedBgmClip(clipId: string, name: string): Promise<SavedBgmClip> {
  return updateSavedBgmClip(clipId, { name: name.trim() });
}

export function deleteSavedBgmClip(clipId: string): Promise<{ deleted: boolean; id: string }> {
  return provisionJson<{ deleted: boolean; id: string }>(`/v1/bgm/${encodeURIComponent(clipId)}`, {
    method: "DELETE"
  });
}

export function batchDeleteSavedBgmClips(clipIds: string[]): Promise<{ deleted_ids: string[]; deleted_count: number }> {
  return provisionJson<{ deleted_ids: string[]; deleted_count: number }>("/v1/bgm/batch-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clip_ids: clipIds })
  });
}

export function fetchBgmLibraryInfo(): Promise<BgmLibraryInfo> {
  return provisionJson<BgmLibraryInfo>("/v1/bgm/library/info");
}

export function exportBgmBackup(options?: {
  clipIds?: string[];
  archiveName?: string;
}): Promise<BgmBackupExportResult> {
  return provisionJson<BgmBackupExportResult>(
    "/v1/bgm/backup/export",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clip_ids: options?.clipIds && options.clipIds.length > 0 ? options.clipIds : null,
        archive_name: options?.archiveName ?? ""
      })
    },
    180_000
  );
}

export function importBgmBackupFromPath(
  packagePath: string,
  duplicateStrategy: BgmBackupDuplicateStrategy = "skip"
): Promise<BgmBackupImportResult> {
  return provisionJson<BgmBackupImportResult>(
    "/v1/bgm/backup/import",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        package_path: packagePath,
        duplicate_strategy: duplicateStrategy
      })
    },
    180_000
  );
}

export function importBgmBackupFile(
  file: File,
  duplicateStrategy: BgmBackupDuplicateStrategy = "skip"
): Promise<BgmBackupImportResult> {
  const form = new FormData();
  form.set("file", file, file.name || "bgm-backup.zip");
  form.set("duplicate_strategy", duplicateStrategy);
  return provisionJson<BgmBackupImportResult>("/v1/bgm/backup/import-upload", { method: "POST", body: form }, 180_000);
}


export async function mixAudioWithBgm(payload: BgmMixRequest): Promise<BgmMixResponse> {
  return provisionJson<BgmMixResponse>(
    "/v1/bgm/mix",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    },
    300_000
  );
}

export function exportBatchProjectChapters(
  projectId: string,
  options?: {
    pauseMs?: number;
    normalizeLoudness?: boolean;
    trimSilence?: boolean;
    outputFormat?: "wav" | "mp3";
    generateSrt?: boolean;
    bgmClipId?: string | null;
    bgmVolumeDb?: number;
    bgmDuckingEnabled?: boolean;
    bgmDuckingDb?: number;
    bgmFadeInMs?: number;
    bgmFadeOutMs?: number;
  }
): Promise<BatchProjectExportChaptersResult> {
  return provisionJson<BatchProjectExportChaptersResult>(
    `/v1/projects/${encodeURIComponent(projectId)}/export-chapters`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pause_ms: options?.pauseMs ?? 350,
        normalize_loudness: options?.normalizeLoudness ?? true,
        trim_silence: options?.trimSilence ?? true,
        output_format: options?.outputFormat ?? "mp3",
        generate_srt: options?.generateSrt ?? true,
        bgm_clip_id: options?.bgmClipId || null,
        bgm_volume_db: options?.bgmVolumeDb ?? -12,
        bgm_ducking_enabled: options?.bgmDuckingEnabled ?? true,
        bgm_ducking_db: options?.bgmDuckingDb ?? 10,
        bgm_fade_in_ms: options?.bgmFadeInMs ?? 600,
        bgm_fade_out_ms: options?.bgmFadeOutMs ?? 1000
      })
    },
    600_000
  );
}

export function fetchBatchProjectSummaries(): Promise<BatchProjectSummary[]> {
  return projectRequest<BatchProjectSummary[]>("/v1/projects/summaries");
}

export function fetchBatchProjectSegments(
  projectId: string,
  options?: {
    chapterIndex?: number | null;
    status?: string | null;
    consistency?: string | null;
    q?: string | null;
    offset?: number;
    limit?: number;
  }
): Promise<BatchSegmentPageResponse> {
  const params = new URLSearchParams();
  if (options?.chapterIndex !== undefined && options.chapterIndex !== null) {
    params.set("chapter_index", String(options.chapterIndex));
  }
  if (options?.status && options.status !== "all") {
    params.set("status", options.status);
  }
  if (options?.consistency && options.consistency !== "all") {
    params.set("consistency", options.consistency);
  }
  if (options?.q?.trim()) {
    params.set("q", options.q.trim());
  }
  if (options?.offset !== undefined) {
    params.set("offset", String(Math.max(0, options.offset)));
  }
  if (options?.limit !== undefined) {
    params.set("limit", String(Math.max(1, Math.min(100, options.limit))));
  }
  const qs = params.toString();
  return projectRequest<BatchSegmentPageResponse>(
    `/v1/projects/${encodeURIComponent(projectId)}/segments${qs ? `?${qs}` : ""}`
  );
}

export function patchBatchSegmentText(
  projectId: string,
  segmentId: string,
  text: string,
  speakerName?: string | null
): Promise<BatchSegment> {
  return projectRequest<BatchSegment>(
    `/v1/projects/${encodeURIComponent(projectId)}/segments/${encodeURIComponent(segmentId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: text.trim(),
        speaker_name: speakerName ?? undefined
      })
    }
  );
}

export function importBatchBookFile(payload: {
  file: File;
  title?: string;
  model: string;
  splitPreset?: "paragraph_balanced" | "paragraph_long" | "paragraph_strict" | "subtitle_lines";
  voice?: string;
  referenceAudio?: string;
  referenceText?: string;
  emotion?: string;
  speed?: number;
  pitch?: number;
  responseFormat?: "wav" | "mp3";
  cfg?: number;
  inferenceSteps?: number;
  normalize?: boolean;
  denoise?: boolean;
  autoRerollDrift?: boolean;
  maxDriftRerolls?: number;
  maxRetries?: number;
  includeChapterHeading?: boolean;
  autoRun?: boolean;
}): Promise<BatchProjectImportFileResult> {
  const form = new FormData();
  form.set("file", payload.file, payload.file.name || "novel.txt");
  if (payload.title?.trim()) form.set("title", payload.title.trim());
  form.set("model", payload.model);
  form.set("split_preset", payload.splitPreset ?? "paragraph_balanced");
  if (payload.voice) form.set("voice", payload.voice);
  if (payload.referenceAudio) form.set("reference_audio", payload.referenceAudio);
  if (payload.referenceText) form.set("reference_text", payload.referenceText);
  if (payload.emotion) form.set("emotion", payload.emotion);
  if (payload.speed !== undefined) form.set("speed", String(payload.speed));
  if (payload.pitch !== undefined) form.set("pitch", String(payload.pitch));
  if (payload.responseFormat) form.set("response_format", payload.responseFormat);
  if (payload.cfg !== undefined) form.set("cfg", String(payload.cfg));
  if (payload.inferenceSteps !== undefined) form.set("inference_steps", String(payload.inferenceSteps));
  if (payload.normalize !== undefined) form.set("normalize", payload.normalize ? "true" : "false");
  if (payload.denoise !== undefined) form.set("denoise", payload.denoise ? "true" : "false");
  form.set("auto_reroll_drift", payload.autoRerollDrift === false ? "false" : "true");
  form.set("max_drift_rerolls", String(payload.maxDriftRerolls ?? 2));
  form.set("max_retries", String(payload.maxRetries ?? 2));
  form.set("include_chapter_heading", payload.includeChapterHeading === false ? "false" : "true");
  form.set("auto_run", payload.autoRun ? "true" : "false");
  return provisionJson<BatchProjectImportFileResult>(
    "/v1/projects/import-file",
    { method: "POST", body: form },
    180_000
  );
}


export function generateLlmDramaScript(
  settings: GlobalLlmSettings,
  options: {
    topic: string;
    genre?: string;
    roles?: string[];
    lineCount?: number;
    includeNarrator?: boolean;
  }
): Promise<LlmDramaScriptResult> {
  return llmRequest<LlmDramaScriptResult>(
    "/v1/llm/generate-drama",
    {
      base_url: settings.baseUrl,
      model: settings.model,
      api_key: settings.apiKey,
      system_prompt: settings.systemPrompt,
      temperature: Math.max(0.5, Math.min(1.2, settings.temperature || 0.8)),
      max_tokens: Math.max(2048, settings.maxTokens || 2048),
      topic: options.topic.trim(),
      genre: options.genre?.trim() || "现代情感对话",
      roles: options.roles ?? [],
      line_count: options.lineCount ?? 10,
      include_narrator: options.includeNarrator !== false
    },
    120_000
  );
}

export async function deleteAudioEnhancementJob(jobId: string): Promise<{ deleted: boolean; id: string }> {
  return provisionJson(`/v1/audio-enhancements/${encodeURIComponent(jobId)}`, { method: "DELETE" });
}

export function toAudioEnhancementSourceUrl(jobId: string): string {
  return `${getApiBase()}/v1/audio-enhancements/${encodeURIComponent(jobId)}/source`;
}

export async function deleteAudioSeparationJob(jobId: string): Promise<{ deleted: boolean; id: string }> {
  return provisionJson(`/v1/audio-separations/${encodeURIComponent(jobId)}`, { method: "DELETE" });
}

export async function deleteTranscriptionJob(jobId: string): Promise<{ deleted: boolean; id: string }> {
  return provisionJson(`/v1/transcriptions/${encodeURIComponent(jobId)}`, { method: "DELETE" });
}

export function toTranscriptionSourceUrl(jobId: string): string {
  return `${getApiBase()}/v1/transcriptions/${encodeURIComponent(jobId)}/source`;
}

export async function fetchLexiconRules(projectId?: string): Promise<import("./types").LexiconRule[]> {
  const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  return provisionJson(`/v1/lexicon${query}`);
}

export async function createLexiconRule(payload: import("./types").LexiconRuleCreate): Promise<import("./types").LexiconRule> {
  return provisionJson("/v1/lexicon", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function updateLexiconRule(
  ruleId: string,
  payload: import("./types").LexiconRuleUpdate
): Promise<import("./types").LexiconRule> {
  return provisionJson(`/v1/lexicon/${encodeURIComponent(ruleId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function deleteLexiconRule(ruleId: string): Promise<{ deleted: boolean; id: string }> {
  return provisionJson(`/v1/lexicon/${encodeURIComponent(ruleId)}`, { method: "DELETE" });
}

export async function previewLexicon(payload: {
  text: string;
  engine?: string;
  project_id?: string | null;
}): Promise<import("./types").LexiconPreviewResponse> {
  return provisionJson("/v1/lexicon/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function fetchRealtimeSessions(mode?: "local" | "cloud"): Promise<import("./types").RealtimeSessionRecord[]> {
  const query = mode ? `?mode=${encodeURIComponent(mode)}` : "";
  return provisionJson(`/v1/realtime/sessions${query}`);
}

export async function saveRealtimeSession(
  payload: import("./types").RealtimeSessionSaveRequest
): Promise<import("./types").RealtimeSessionRecord> {
  return provisionJson("/v1/realtime/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function deleteRealtimeSession(sessionId: string): Promise<{ deleted: boolean; id: string }> {
  return provisionJson(`/v1/realtime/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
}

export function toRealtimeSessionExportUrl(sessionId: string, format: "md" | "txt" = "md"): string {
  return `${getApiBase()}/v1/realtime/sessions/${encodeURIComponent(sessionId)}/export?format=${format}`;
}
