const childProcess = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_API_PORT = 8765;
const DEFAULT_DEV_URL = "http://127.0.0.1:5173";
const DEFAULT_API_HOST = "127.0.0.1";
const DEFAULT_WINDOWS_STORAGE_ROOT = "D:\\open-tts";
const STORAGE_POINTER_FILE_NAME = "storage-root.json";
const MAX_TRANSCRIPTION_MEDIA_BYTES = 8 * 1024 * 1024 * 1024;
const TRANSCRIPTION_MEDIA_EXTENSIONS = [
  "wav", "mp3", "flac", "m4a", "aac", "ogg", "opus", "webm",
  "mp4", "mkv", "mov", "avi", "m4v", "ts", "mpeg", "mpg"
];
const LEGACY_MANAGED_MODEL_ASSETS = [
  "SenseVoiceSmall",
  "CapsWriter-Offline",
  "Qwen3-ASR-1.7B",
  "Qwen3-ForcedAligner-0.6B",
  "Qwen3-runtime",
  "Qwen3-runtime-cuda",
  "realtime"
];

function createDesktopPaths(electronDir, workspaceRoot, options = {}) {
  const resolvedWorkspaceRoot = workspaceRoot || path.resolve(electronDir, "..", "..", "..");
  const apiDir = path.join(resolvedWorkspaceRoot, "apps", "api");
  const desktopDir = options.desktopDir || path.join(resolvedWorkspaceRoot, "apps", "desktop");
  const dataRoot = options.dataRoot || path.join(resolvedWorkspaceRoot, "data");
  const modelStoreRoot = options.modelStoreRoot || path.join(resolvedWorkspaceRoot, "models");
  const storageRoot = options.storageRoot || path.dirname(modelStoreRoot);
  const resourcesRoot = options.resourcesRoot || path.join(desktopDir, "resources");
  const isPackagedWorkspace = isPathWithin(resolvedWorkspaceRoot, resourcesRoot);
  const bundledModelsRoot = options.bundledModelsRoot || (
    isPackagedWorkspace
      ? path.join(resolvedWorkspaceRoot, "models", "bundled")
      : path.join(desktopDir, ".runtime", "bundled-models")
  );
  return {
    workspaceRoot: resolvedWorkspaceRoot,
    apiDir,
    apiPython: options.apiPython || path.join(apiDir, ".venv", "Scripts", "python.exe"),
    desktopDir,
    distIndex: options.distIndex || path.join(desktopDir, "dist", "index.html"),
    dataRoot,
    modelStoreRoot,
    bundledModelsRoot,
    storageRoot,
    settingsFile: options.settingsFile || path.join(dataRoot, "config", "user-settings.json"),
    resourcesRoot,
    logsDir: path.join(dataRoot, "logs")
  };
}

function getStoragePointerFile(options = {}) {
  const pathImpl = options.path || path;
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  if (platform === "win32") {
    const localAppData = (typeof env?.LOCALAPPDATA === "string" && env.LOCALAPPDATA.trim())
      ? env.LOCALAPPDATA.trim()
      : pathImpl.join(os.homedir(), "AppData", "Local");
    return pathImpl.join(localAppData, "OpenTTS Studio", STORAGE_POINTER_FILE_NAME);
  }
  const baseDir = (typeof env?.XDG_CONFIG_HOME === "string" && env.XDG_CONFIG_HOME.trim())
    ? env.XDG_CONFIG_HOME.trim()
    : pathImpl.join(os.homedir(), ".config");
  return pathImpl.join(baseDir, "OpenTTS Studio", STORAGE_POINTER_FILE_NAME);
}

function readConfiguredStorageRoot(pointerFile, options = {}) {
  const fsImpl = options.fs || fs;
  const pathImpl = options.path || path;
  if (!pointerFile || !fsImpl.existsSync(pointerFile)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fsImpl.readFileSync(pointerFile, "utf8"));
    const configured = typeof parsed?.storageRoot === "string" ? parsed.storageRoot.trim() : "";
    if (!configured || !pathImpl.isAbsolute(configured)) {
      return null;
    }
    return pathImpl.resolve(configured);
  } catch {
    return null;
  }
}

function validateStorageRootChoice(targetPath, options = {}) {
  const pathImpl = options.path || path;
  const raw = typeof targetPath === "string" ? targetPath.trim() : "";
  if (!raw || !pathImpl.isAbsolute(raw)) {
    throw new Error("请选择一个有效的绝对路径目录作为统一存储位置。");
  }
  const resolved = pathImpl.resolve(raw);
  const platform = options.platform || process.platform;
  if (platform === "win32") {
    const lowered = resolved.toLowerCase();
    for (const blocked of ["c:\\windows", "c:\\program files", "c:\\program files (x86)"]) {
      if (lowered === blocked || lowered.startsWith(`${blocked}\\`)) {
        throw new Error("请不要将统一存储目录设在系统目录或 Program Files 下，建议选择独立数据盘目录（例如 D:\\open-tts 或 E:\\open-tts）。");
      }
    }
  }
  for (const forbidden of options.forbiddenRoots || []) {
    if (typeof forbidden !== "string" || !forbidden.trim()) {
      continue;
    }
    if (isPathWithin(resolved, forbidden, pathImpl)) {
      throw new Error("不能将统一存储目录设在软件安装程序目录内，否则升级软件时可能影响模型与数据。");
    }
  }
  return resolved;
}

function writeConfiguredStorageRoot(pointerFile, storageRoot, options = {}) {
  const fsImpl = options.fs || fs;
  const pathImpl = options.path || path;
  const resolved = validateStorageRootChoice(storageRoot, options);
  fsImpl.mkdirSync(pathImpl.dirname(pointerFile), { recursive: true });
  const payload = JSON.stringify(
    {
      version: 1,
      storageRoot: resolved,
      updatedAt: new Date().toISOString()
    },
    null,
    2
  );
  const temporary = `${pointerFile}.${process.pid}.tmp`;
  fsImpl.writeFileSync(temporary, `${payload}\n`, "utf8");
  fsImpl.renameSync(temporary, pointerFile);
  return resolved;
}

function clearConfiguredStorageRoot(pointerFile, options = {}) {
  const fsImpl = options.fs || fs;
  if (pointerFile && fsImpl.existsSync(pointerFile)) {
    fsImpl.unlinkSync(pointerFile);
  }
}

function resolvePreferredStorageRoot(options = {}) {
  const pathImpl = options.path || path;
  const configured = typeof options.storageRoot === "string" && options.storageRoot.trim()
    ? options.storageRoot.trim()
    : typeof options.env?.OPEN_TTS_STORAGE_ROOT === "string" && options.env.OPEN_TTS_STORAGE_ROOT.trim()
      ? options.env.OPEN_TTS_STORAGE_ROOT.trim()
      : options.pointerFile
        ? readConfiguredStorageRoot(options.pointerFile, options) || ""
        : "";
  if (configured) {
    return pathImpl.resolve(configured);
  }
  const platform = options.platform || process.platform;
  if (platform === "win32") {
    return pathImpl.resolve(DEFAULT_WINDOWS_STORAGE_ROOT);
  }
  return pathImpl.resolve(options.userDataRoot || options.fallbackRoot || pathImpl.join(process.cwd(), "data"));
}

function isPathWithin(candidate, root, pathImpl = path) {
  const relative = pathImpl.relative(pathImpl.resolve(root), pathImpl.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${pathImpl.sep}`) && relative !== ".." && !pathImpl.isAbsolute(relative));
}

function uniqueMigrationTarget(targetPath, fsImpl = fs, pathImpl = path) {
  let attempt = 1;
  let candidate = `${targetPath}.migrated`;
  while (fsImpl.existsSync(candidate)) {
    candidate = `${targetPath}.migrated-${attempt}`;
    attempt += 1;
  }
  return pathImpl.resolve(candidate);
}

function moveManagedPath(sourcePath, targetPath, options = {}) {
  const fsImpl = options.fs || fs;
  const pathImpl = options.path || path;
  const source = pathImpl.resolve(sourcePath);
  const target = pathImpl.resolve(targetPath);
  if (source === target || !fsImpl.existsSync(source)) {
    return [];
  }

  const moveEntry = (from, to) => {
    fsImpl.mkdirSync(pathImpl.dirname(to), { recursive: true });
    try {
      fsImpl.renameSync(from, to);
    } catch (error) {
      if (error?.code !== "EXDEV") {
        throw error;
      }
      // C: -> D: upgrades cannot rename.  Copy first and only remove the
      // source after the complete copy succeeds, so a failed migration never
      // destroys an existing local model or generated file.
      fsImpl.cpSync(from, to, { recursive: true, force: false, errorOnExist: true });
      fsImpl.rmSync(from, { recursive: true, force: false });
    }
  };

  const sourceStat = fsImpl.statSync(source);
  if (!fsImpl.existsSync(target)) {
    moveEntry(source, target);
    return [{ source, target }];
  }
  const targetStat = fsImpl.statSync(target);
  if (!sourceStat.isDirectory() || !targetStat.isDirectory()) {
    const collisionTarget = uniqueMigrationTarget(target, fsImpl, pathImpl);
    moveEntry(source, collisionTarget);
    return [{ source, target: collisionTarget }];
  }

  const moved = [];
  for (const entry of fsImpl.readdirSync(source, { withFileTypes: true })) {
    const childSource = pathImpl.join(source, entry.name);
    const childTarget = pathImpl.join(target, entry.name);
    moved.push(...moveManagedPath(childSource, childTarget, { fs: fsImpl, path: pathImpl }));
  }
  try {
    fsImpl.rmdirSync(source);
  } catch {
    // A newly-created file may arrive while an upgrade is running. Leave the
    // source directory intact rather than deleting a file we did not move.
  }
  return moved;
}

function migrateManagedStorage(sourceRoots, targetRoot, options = {}) {
  const fsImpl = options.fs || fs;
  const pathImpl = options.path || path;
  const target = pathImpl.resolve(targetRoot);
  const excludedModelNames = new Set((options.excludedModelNames || []).map((name) => String(name).toLowerCase()));
  const seen = new Set();
  const moved = [];
  for (const candidate of sourceRoots || []) {
    if (typeof candidate !== "string" || !candidate.trim()) {
      continue;
    }
    const source = pathImpl.resolve(candidate);
    const key = source.toLowerCase();
    if (source === target || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const sourceModels = pathImpl.join(source, "models");
    if (excludedModelNames.size > 0 && fsImpl.existsSync(sourceModels) && fsImpl.statSync(sourceModels).isDirectory()) {
      for (const entry of fsImpl.readdirSync(sourceModels, { withFileTypes: true })) {
        if (excludedModelNames.has(entry.name.toLowerCase())) {
          continue;
        }
        moved.push(...moveManagedPath(pathImpl.join(sourceModels, entry.name), pathImpl.join(target, "models", entry.name), { fs: fsImpl, path: pathImpl }));
      }
      try {
        fsImpl.rmdirSync(sourceModels);
      } catch {
        // Build-time assets intentionally remain in the source checkout.
      }
    } else {
      moved.push(...moveManagedPath(sourceModels, pathImpl.join(target, "models"), { fs: fsImpl, path: pathImpl }));
    }
    moved.push(...moveManagedPath(pathImpl.join(source, "data"), pathImpl.join(target, "data"), { fs: fsImpl, path: pathImpl }));
  }
  return moved;
}

function remapManagedPathValue(value, mappings, pathImpl = path) {
  if (typeof value !== "string" || !value.trim() || !pathImpl.isAbsolute(value.trim())) {
    return value;
  }
  for (const mapping of mappings) {
    if (!mapping?.source || !mapping?.target || !isPathWithin(value, mapping.source, pathImpl)) {
      continue;
    }
    return pathImpl.join(pathImpl.resolve(mapping.target), pathImpl.relative(pathImpl.resolve(mapping.source), pathImpl.resolve(value)));
  }
  return value;
}

function remapManagedJsonValue(value, mappings, pathImpl = path) {
  if (typeof value === "string") {
    return remapManagedPathValue(value, mappings, pathImpl);
  }
  if (Array.isArray(value)) {
    return value.map((item) => remapManagedJsonValue(item, mappings, pathImpl));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapManagedJsonValue(item, mappings, pathImpl)]));
  }
  return value;
}

function remapManagedJsonFiles(rootDirectory, mappings, options = {}) {
  const fsImpl = options.fs || fs;
  const pathImpl = options.path || path;
  const root = pathImpl.resolve(rootDirectory);
  if (!fsImpl.existsSync(root)) {
    return [];
  }
  const changedFiles = [];
  const visit = (directory) => {
    for (const entry of fsImpl.readdirSync(directory, { withFileTypes: true })) {
      const target = pathImpl.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(target);
        continue;
      }
      if (!entry.isFile() || pathImpl.extname(entry.name).toLowerCase() !== ".json") {
        continue;
      }
      let parsed;
      try {
        parsed = JSON.parse(fsImpl.readFileSync(target, "utf8"));
      } catch {
        continue;
      }
      const remapped = remapManagedJsonValue(parsed, mappings, pathImpl);
      if (JSON.stringify(remapped) === JSON.stringify(parsed)) {
        continue;
      }
      const temporary = `${target}.${process.pid}.migration.tmp`;
      fsImpl.writeFileSync(temporary, JSON.stringify(remapped, null, 2), "utf8");
      fsImpl.renameSync(temporary, target);
      changedFiles.push(target);
    }
  };
  visit(root);
  return changedFiles;
}

function synchronizeManagedStorageSettings(settingsFile, storageRoot, options = {}) {
  const fsImpl = options.fs || fs;
  const pathImpl = options.path || path;
  if (!fsImpl.existsSync(settingsFile)) {
    return false;
  }
  let parsed;
  try {
    parsed = JSON.parse(fsImpl.readFileSync(settingsFile, "utf8"));
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const root = pathImpl.resolve(storageRoot);
  parsed.storage_root = root;
  parsed.output_dir = pathImpl.join(root, "data", "outputs");
  const temporary = `${settingsFile}.${process.pid}.migration.tmp`;
  fsImpl.mkdirSync(pathImpl.dirname(settingsFile), { recursive: true });
  fsImpl.writeFileSync(temporary, JSON.stringify(parsed, null, 2), "utf8");
  fsImpl.renameSync(temporary, settingsFile);
  return true;
}

function mergeLoopbackNoProxy(env = process.env) {
  const existing = String(env?.NO_PROXY || env?.no_proxy || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const seen = new Set(existing.map((entry) => entry.toLowerCase()));
  for (const host of ["127.0.0.1", "localhost", "::1"]) {
    if (!seen.has(host)) {
      existing.push(host);
      seen.add(host);
    }
  }
  return existing.join(",");
}

function buildBackendLaunchOptions(paths, port = DEFAULT_API_PORT) {
  const settings = typeof port === "object" ? port : resolveDesktopSettings(paths, { apiPort: port });
  const modelRoot = paths.modelStoreRoot;
  const noProxy = mergeLoopbackNoProxy(process.env);
  return {
    filePath: paths.apiPython,
    args: [
      "-m",
      "uvicorn",
      "tts_api.main:app",
      "--host",
      settings.apiHost,
      "--port",
      String(settings.apiPort)
    ],
    cwd: paths.apiDir,
    env: {
      ...process.env,
      NO_PROXY: noProxy,
      no_proxy: noProxy,
      PYTHONIOENCODING: "utf-8",
      OPEN_TTS_API_HOST: settings.apiHost,
      OPEN_TTS_API_PORT: String(settings.apiPort),
      ...(settings.backendToken ? { OPEN_TTS_BACKEND_TOKEN: settings.backendToken } : {}),
      OPEN_TTS_SETTINGS_FILE: settings.settingsFile,
      OPEN_TTS_STORAGE_ROOT: paths.storageRoot,
      OPEN_TTS_MODEL_STORE_ROOT: paths.modelStoreRoot,
      ...(paths.bundledModelsRoot ? { OPEN_TTS_BUNDLED_MODELS_ROOT: paths.bundledModelsRoot } : {}),
      OPEN_TTS_OUTPUT_DIR: path.join(paths.dataRoot, "outputs"),
      OPEN_TTS_VOICE_LIBRARY_FILE: path.join(paths.dataRoot, "config", "voices.json"),
      OPEN_TTS_VOICE_ASSET_DIR: path.join(paths.dataRoot, "voices"),
      OPEN_TTS_VOICE_EXPORT_DIR: path.join(paths.dataRoot, "outputs"),
      OPEN_TTS_PROJECTS_FILE: path.join(paths.dataRoot, "config", "projects.json"),
      OPEN_TTS_MODEL_PACKAGES_FILE: path.join(paths.dataRoot, "config", "model-packages.json"),
      OPEN_TTS_TASKS_FILE: path.join(paths.dataRoot, "config", "tasks.json"),
      OPEN_TTS_TASK_LOG_DIR: path.join(paths.dataRoot, "logs", "tasks"),
      OPEN_TTS_ALIGNMENT_JOBS_FILE: path.join(paths.dataRoot, "config", "alignments.json"),
      OPEN_TTS_ALIGNMENT_CACHE_DIR: path.join(paths.dataRoot, "alignments", "cache"),
      OPEN_TTS_ALIGNMENT_WORK_DIR: path.join(paths.dataRoot, "alignments", "work"),
      OPEN_TTS_QWEN_ASR_WORK_DIR: path.join(paths.dataRoot, "asr", "qwen3-work"),
      OPEN_TTS_TRANSCRIPTION_JOBS_FILE: path.join(paths.dataRoot, "config", "transcriptions.json"),
      OPEN_TTS_TRANSCRIPTION_INPUT_DIR: path.join(paths.dataRoot, "transcriptions", "inputs"),
      OPEN_TTS_AUDIO_ENHANCEMENT_JOBS_FILE: path.join(paths.dataRoot, "config", "audio-enhancements.json"),
      OPEN_TTS_AUDIO_ENHANCEMENT_INPUT_DIR: path.join(paths.dataRoot, "audio-enhancements", "inputs"),
      OPEN_TTS_AUDIO_ENHANCEMENT_WORK_DIR: path.join(paths.dataRoot, "audio-enhancements", "work"),
      // Separation imports are staged through Electron under the desktop data
      // root.  Do not derive this from output_dir: an upgraded user may retain
      // an older custom output directory, which would make the API look for
      // the opaque input ID in a different folder from the desktop importer.
      OPEN_TTS_AUDIO_SEPARATION_ROOT: path.join(paths.dataRoot, "audio-separations"),
      OPEN_TTS_DOUBAO_COOKIE_FILE: path.join(paths.dataRoot, "config", "doubao-cookies.json"),
      OPEN_TTS_DOUBAO_DATA_DIR: path.join(paths.dataRoot, "doubao"),
      OPEN_TTS_FFMPEG_PATH: resolveFfmpegPath(paths),
      OPEN_TTS_INDEXTTS2_ROOT: path.join(paths.modelStoreRoot, "IndexTTS2"),
      OPEN_TTS_VOXCPM2_ROOT: path.join(paths.modelStoreRoot, "VoxCPM2"),
      OPEN_TTS_BREEZE_TTS2_ROOT: path.join(paths.modelStoreRoot, "Breeze-TTS-2"),
      // Do not let a terminal or an older development preview leak stale
      // OPEN_TTS_* model paths into the installed application. Saved settings
      // still override these managed defaults after startup.
      OPEN_TTS_SENSEVOICE_MODEL_DIR: path.join(modelRoot, "SenseVoiceSmall"),
      OPEN_TTS_SENSEVOICE_PYTHON: path.join(modelRoot, "SenseVoiceSmall", "runtime", "python.exe"),
      OPEN_TTS_QWEN_ASR_CAPSWRITER_ROOT: path.join(modelRoot, "CapsWriter-Offline"),
      OPEN_TTS_QWEN_ASR_MODEL_DIR: path.join(modelRoot, "Qwen3-ASR-1.7B"),
      OPEN_TTS_QWEN_ASR_PYTHON: path.join(modelRoot, "Qwen3-runtime", "python.exe"),
      OPEN_TTS_QWEN_CUDA_PYTHON: path.join(modelRoot, "Qwen3-runtime-cuda", "python.exe"),
      OPEN_TTS_QWEN_CUDA_BACKEND_DIR: path.join(modelRoot, "CapsWriter-Offline", ".open-tts-backends", "cuda"),
      OPEN_TTS_ALIGNMENT_PYTHON: path.join(modelRoot, "Qwen3-runtime", "python.exe"),
      OPEN_TTS_ALIGNMENT_CAPSWRITER_ROOT: path.join(modelRoot, "CapsWriter-Offline"),
      OPEN_TTS_ALIGNMENT_ALIGNER_MODEL_DIR: path.join(modelRoot, "Qwen3-ForcedAligner-0.6B"),
      OPEN_TTS_DEEPFILTERNET3_ROOT: path.join(modelRoot, "DeepFilterNet3"),
      OPEN_TTS_MOSSFORMER2_SE_ROOT: path.join(modelRoot, "MossFormer2-SE-48K"),
      OPEN_TTS_AUDIO_SEPARATION_MODEL_ROOT: path.join(modelRoot, "MDX_Net_Models")
    }
  };
}

function migrateLegacyManagedModelAssets(paths, options = {}) {
  const fsImpl = options.fs || fs;
  const sourceRoot = options.sourceRoot || path.join(paths.workspaceRoot, "models");
  const targetRoot = options.targetRoot || paths.modelStoreRoot;
  if (path.resolve(sourceRoot) === path.resolve(targetRoot)) {
    return [];
  }

  const migrated = [];
  for (const name of LEGACY_MANAGED_MODEL_ASSETS) {
    const source = path.join(sourceRoot, name);
    const target = path.join(targetRoot, name);
    if (!fsImpl.existsSync(source) || fsImpl.existsSync(target)) {
      continue;
    }
    fsImpl.mkdirSync(path.dirname(target), { recursive: true });
    fsImpl.cpSync(source, target, { recursive: true, force: false, errorOnExist: true });
    migrated.push(name);
  }
  return migrated;
}

function normalizeApiPort(value, fallback = DEFAULT_API_PORT) {
  const port = Number(value);
  if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
    return port;
  }
  return fallback;
}

function normalizeApiHost(value) {
  return typeof value === "string" && value.trim() ? value.trim() : DEFAULT_API_HOST;
}

function readStoredDesktopSettings(settingsFile, options = {}) {
  const existsSync = options.existsSync || fs.existsSync;
  const readFileSync = options.readFileSync || fs.readFileSync;
  if (!settingsFile || !existsSync(settingsFile)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(settingsFile, "utf-8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function inferStorageRootFromLegacySettings(stored, pathImpl = path) {
  if (!stored || typeof stored !== "object") {
    return null;
  }
  const explicit = typeof stored.storage_root === "string" ? stored.storage_root.trim() : "";
  if (explicit) {
    return pathImpl.resolve(explicit);
  }

  const modelPaths = [
    stored.indextts2_root,
    stored.voxcpm2_root,
    stored.breeze_tts2_root,
    stored.sensevoice_model_dir,
    stored.qwen_asr_model_dir,
    stored.alignment_aligner_model_dir,
    stored.alignment_capswriter_root,
    stored.qwen_asr_capswriter_root,
    stored.deepfilternet3_root,
    stored.mossformer2_se_root,
    stored.audio_separation_root,
    stored.audio_enhancement_python,
    stored.audio_separation_python,
    stored.qwen_asr_python,
    stored.qwen_cuda_python,
    stored.alignment_python,
    stored.sensevoice_python
  ];
  for (const value of modelPaths) {
    if (typeof value !== "string" || !value.trim()) {
      continue;
    }
    let cursor = pathImpl.resolve(value.trim());
    for (;;) {
      if (pathImpl.basename(cursor).toLowerCase() === "models") {
        return pathImpl.dirname(cursor);
      }
      const parent = pathImpl.dirname(cursor);
      if (parent === cursor) {
        break;
      }
      cursor = parent;
    }
  }

  const outputDirectory = typeof stored.output_dir === "string" ? stored.output_dir.trim() : "";
  if (outputDirectory) {
    const outputRoot = pathImpl.resolve(outputDirectory);
    if (pathImpl.basename(outputRoot).toLowerCase() === "outputs" && pathImpl.basename(pathImpl.dirname(outputRoot)).toLowerCase() === "data") {
      return pathImpl.dirname(pathImpl.dirname(outputRoot));
    }
  }
  return null;
}

function resolveManagedStorage(paths, options = {}) {
  const pathImpl = options.path || path;
  const settingsFile = options.settingsFile || paths.settingsFile || pathImpl.join(paths.dataRoot, "config", "user-settings.json");
  const stored = options.stored || readStoredDesktopSettings(settingsFile, options);
  const fallbackRoot = options.fallbackRoot || paths.storageRoot || pathImpl.dirname(paths.dataRoot);
  const storageRoot = inferStorageRootFromLegacySettings(stored, pathImpl) || pathImpl.resolve(fallbackRoot);
  return {
    storageRoot,
    dataRoot: pathImpl.join(storageRoot, "data"),
    modelStoreRoot: pathImpl.join(storageRoot, "models"),
    settingsFile
  };
}

function resolveDesktopSettings(paths, options = {}) {
  const settingsFile = options.settingsFile || paths.settingsFile || path.join(paths.dataRoot, "config", "user-settings.json");
  const stored = readStoredDesktopSettings(settingsFile, options);

  const apiHost = normalizeApiHost(options.apiHost ?? stored.api_host);
  const apiPort = normalizeApiPort(options.apiPort ?? stored.api_port);
  const backendToken = typeof options.backendToken === "string" && options.backendToken.trim() ? options.backendToken : null;

  return {
    apiBase: `http://${apiHost}:${apiPort}`,
    apiHost,
    apiPort,
    backendToken,
    settingsFile
  };
}

function resolveBilibiliInputsDirectory(paths) {
  return path.join(paths.dataRoot, "inputs", "bilibili");
}

function resolveBilibiliOutputDirectory(paths) {
  return path.join(paths.dataRoot, "outputs");
}

function resolveFfmpegPath(paths, options = {}) {
  const env = options.env || process.env;
  const existsSync = options.existsSync || fs.existsSync;
  const requireFn = options.require || require;
  const explicitPath = typeof env.OPEN_TTS_FFMPEG_PATH === "string" ? env.OPEN_TTS_FFMPEG_PATH.trim() : "";

  if (explicitPath && existsSync(explicitPath)) {
    return explicitPath;
  }

  const packagedPath = path.join(paths.resourcesRoot, "ffmpeg", "ffmpeg.exe");
  if (existsSync(packagedPath)) {
    return packagedPath;
  }

  try {
    const staticPath = requireFn("ffmpeg-static");
    if (typeof staticPath === "string" && staticPath.trim()) {
      return staticPath;
    }
  } catch {
    // Fall back to PATH below.
  }

  return "ffmpeg";
}

async function isHttpOk(url, fetchImpl = fetch, timeoutMs = 1000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function isBackendHealthy(url, expectedToken, fetchImpl = fetch, timeoutMs = 1000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) {
      return false;
    }
    if (!expectedToken) {
      return true;
    }
    const payload = await response.json().catch(() => null);
    return Boolean(payload && payload.instance_token === expectedToken);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForBackend(options) {
  const healthUrl = options.healthUrl;
  const isHealthy = options.isHealthy || ((url) => isHttpOk(url));
  const timeoutMs = options.timeoutMs ?? 30000;
  const intervalMs = options.intervalMs ?? 500;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (await isHealthy(healthUrl)) {
      return true;
    }
    await sleep(intervalMs);
  }

  return false;
}

const DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024; // 10 MiB per log file

function resolveWindowBackgroundColor(theme) {
  return theme === "dark" ? "#0c1017" : "#dfe6ef";
}

function rotateLogFileIfOversized(filePath, maxBytes = DEFAULT_MAX_LOG_BYTES, fsApi = fs) {
  try {
    if (!fsApi.existsSync(filePath)) {
      return false;
    }
    const stat = fsApi.statSync(filePath);
    if (!stat || stat.size < maxBytes) {
      return false;
    }
    const prevPath = `${filePath}.prev`;
    if (fsApi.existsSync(prevPath)) {
      fsApi.unlinkSync(prevPath);
    }
    fsApi.renameSync(filePath, prevPath);
    return true;
  } catch {
    return false;
  }
}

function createActiveTaskGuard() {
  const active = new Map();

  function setTaskState(reason, isActive, label = "") {
    const key = String(reason || "default").trim() || "default";
    if (isActive) {
      active.set(key, String(label || key));
    } else {
      active.delete(key);
    }
    return getState();
  }

  function getState() {
    return {
      hasActive: active.size > 0,
      reasons: Array.from(active.keys()),
      labels: Array.from(active.values())
    };
  }

  function clear() {
    active.clear();
  }

  return {
    setTaskState,
    hasActiveTasks: () => active.size > 0,
    getState,
    clear
  };
}

function spawnBackendProcess(paths, port = DEFAULT_API_PORT, spawnFn = childProcess.spawn) {
  const launchOptions = buildBackendLaunchOptions(paths, port);
  fs.mkdirSync(paths.logsDir, { recursive: true });
  const outLogPath = path.join(paths.logsDir, "desktop-api.out.log");
  const errLogPath = path.join(paths.logsDir, "desktop-api.err.log");
  rotateLogFileIfOversized(outLogPath);
  rotateLogFileIfOversized(errLogPath);
  const stdout = fs.openSync(outLogPath, "a");
  const stderr = fs.openSync(errLogPath, "a");

  try {
    return spawnFn(launchOptions.filePath, launchOptions.args, {
      cwd: launchOptions.cwd,
      env: launchOptions.env,
      windowsHide: true,
      stdio: ["ignore", stdout, stderr]
    });
  } finally {
    try { fs.closeSync(stdout); } catch { /* ignore */ }
    try { fs.closeSync(stderr); } catch { /* ignore */ }
  }
}

async function ensureBackend(options) {
  const healthUrl = options.healthUrl;
  const isHealthy = options.isHealthy || ((url) => isHttpOk(url));

  if (await isHealthy(healthUrl)) {
    return { status: "reused", process: null };
  }

  const processHandle = options.spawnBackend();
  const ready = options.waitForReady
    ? await options.waitForReady()
    : await waitForBackend({ healthUrl, isHealthy });

  return { status: ready ? "started" : "starting", process: processHandle };
}

function createBackendSupervisor(options) {
  const isHealthy = options.isHealthy || (() => isHttpOk(options.healthUrl));
  const waitForReady = options.waitForReady || (() => waitForBackend({ healthUrl: options.healthUrl, isHealthy }));
  const spawnBackend = options.spawnBackend;
  const terminate = options.terminate || terminateProcessTree;
  const restartOnExit = options.restartOnExit ?? true;
  const restartDelayMs = options.restartDelayMs ?? 1200;
  const maxUnexpectedExitRetries = options.maxUnexpectedExitRetries ?? 2;
  const onStatusChanged = typeof options.onStatusChanged === "function" ? options.onStatusChanged : null;
  let backendProcess = null;
  let recoveryPromise = null;
  let lastError = null;
  let stopped = false;
  let restartTimer = null;
  let unexpectedExitRetries = 0;

  function emitStatus(payload) {
    if (!onStatusChanged) return;
    try {
      onStatusChanged(payload);
    } catch {
      // Status listeners must never break supervision.
    }
  }

  function clearRestartTimer() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

  function scheduleRecovery() {
    if (!restartOnExit || stopped || recoveryPromise || restartTimer) {
      return;
    }
    if (unexpectedExitRetries >= maxUnexpectedExitRetries) {
      const errorMessage = lastError || "本地后端多次意外退出，自动重启已暂停，请手动重启或查看日志。";
      lastError = errorMessage;
      emitStatus({ ready: false, status: "failed", error: errorMessage, retries: unexpectedExitRetries });
      return;
    }
    unexpectedExitRetries += 1;
    emitStatus({
      ready: false,
      status: "recovering",
      error: lastError || "本地后端连接中断，正在自动重启…",
      retries: unexpectedExitRetries
    });
    restartTimer = setTimeout(async () => {
      restartTimer = null;
      const result = await ensureOnline();
      if (!result.ready) {
        scheduleRecovery();
      }
    }, restartDelayMs);
    restartTimer.unref?.();
  }

  function watchProcess(processHandle) {
    if (!processHandle || typeof processHandle.once !== "function") {
      return;
    }
    const clearProcess = () => {
      if (backendProcess === processHandle) {
        backendProcess = null;
        return true;
      }
      return false;
    };
    processHandle.once("exit", () => {
      if (clearProcess()) {
        scheduleRecovery();
      }
    });
    processHandle.once("error", (error) => {
      lastError = error instanceof Error ? error.message : "本地后端启动失败。";
      if (clearProcess()) {
        scheduleRecovery();
      }
    });
  }

  async function ensureOnline() {
    if (recoveryPromise) {
      return recoveryPromise;
    }

    recoveryPromise = (async () => {
      stopped = false;
      if (await isHealthy()) {
        lastError = null;
        unexpectedExitRetries = 0;
        const result = { ready: true, status: backendProcess ? "ready" : "reused", process: backendProcess };
        emitStatus({ ready: true, status: result.status, error: null, retries: 0 });
        return result;
      }

      if (backendProcess) {
        const processToTerminate = backendProcess;
        backendProcess = null;
        terminate(processToTerminate);
      }

      try {
        backendProcess = spawnBackend();
        watchProcess(backendProcess);
        const ready = await waitForReady();
        if (ready) {
          lastError = null;
          unexpectedExitRetries = 0;
          emitStatus({ ready: true, status: "started", error: null, retries: 0 });
          return { ready: true, status: "started", process: backendProcess };
        }
        lastError = "本地后端未在预期时间内恢复，请查看任务诊断。";
        emitStatus({ ready: false, status: "unavailable", error: lastError, retries: unexpectedExitRetries });
        return { ready: false, status: "unavailable", process: backendProcess, error: lastError };
      } catch (error) {
        lastError = error instanceof Error ? error.message : "无法启动本地后端。";
        emitStatus({ ready: false, status: "failed", error: lastError, retries: unexpectedExitRetries });
        return { ready: false, status: "failed", process: backendProcess, error: lastError };
      }
    })();

    try {
      return await recoveryPromise;
    } finally {
      recoveryPromise = null;
    }
  }

  async function restart() {
    clearRestartTimer();
    unexpectedExitRetries = 0;
    stopped = false;
    if (backendProcess) {
      const processToTerminate = backendProcess;
      backendProcess = null;
      terminate(processToTerminate);
    }
    return ensureOnline();
  }

  return {
    ensureOnline,
    restart,
    getProcess: () => backendProcess,
    getLastError: () => lastError,
    stop: () => {
      stopped = true;
      clearRestartTimer();
      if (backendProcess) {
        const processToTerminate = backendProcess;
        backendProcess = null;
        terminate(processToTerminate);
      }
    }
  };
}

async function chooseFrontendTarget(paths, options = {}) {
  const devUrl = options.devUrl || process.env.OPEN_TTS_DESKTOP_DEV_URL || DEFAULT_DEV_URL;
  const preferDevServer = options.preferDevServer ?? true;
  const isDevServerAvailable = options.isDevServerAvailable || ((url) => isHttpOk(url));
  const fileExists = options.fileExists || fs.existsSync;

  if (preferDevServer && await isDevServerAvailable(devUrl)) {
    return { kind: "url", value: devUrl };
  }

  if (fileExists(paths.distIndex)) {
    return { kind: "file", value: paths.distIndex };
  }

  return { kind: "url", value: devUrl };
}

function loadFrontend(window, target) {
  if (target.kind === "file") {
    return window.loadFile(target.value);
  }
  return window.loadURL(target.value);
}

function terminateProcessTree(processHandle, options = {}) {
  if (!processHandle || !processHandle.pid) {
    return;
  }
  const platform = options.platform || process.platform;
  const execFileSync = options.execFileSync || childProcess.execFileSync;
  if (platform === "win32") {
    try {
      // Electron can exit immediately after before-quit. Wait for taskkill so
      // model grandchildren cannot survive an update as unmanaged services.
      execFileSync("taskkill", ["/PID", String(processHandle.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore"
      });
    } catch {
      // The process may already have exited between the health check and quit.
    }
    return;
  }
  processHandle.kill();
}

async function openLocalPath(targetPath, shellImpl) {
  const normalizedPath = typeof targetPath === "string" ? targetPath.trim() : "";
  if (!normalizedPath) {
    throw new Error("Path is required");
  }
  return shellImpl.openPath(normalizedPath);
}

function revealLocalItem(targetPath, shellImpl) {
  const normalizedPath = typeof targetPath === "string" ? targetPath.trim() : "";
  if (!normalizedPath) {
    throw new Error("Path is required");
  }
  shellImpl.showItemInFolder(normalizedPath);
}

function validateLegadoImportUrl(targetUrl) {
  if (typeof targetUrl !== "string" || !targetUrl.trim()) {
    throw new Error("Legado import URL is required");
  }
  if (targetUrl.length > 16 * 1024) {
    throw new Error("Legado import URL is too large");
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error("Legado import URL is invalid");
  }
  if (parsed.protocol !== "legado:" || parsed.hostname !== "import" || parsed.pathname !== "/httpTTS") {
    throw new Error("Only Legado HTTP TTS import links are allowed");
  }
  if (parsed.username || parsed.password || parsed.hash) {
    throw new Error("Legado import URL contains unsupported credentials or fragments");
  }
  const source = parsed.searchParams.get("src");
  if (!source || parsed.searchParams.getAll("src").length !== 1 || [...parsed.searchParams.keys()].some((key) => key !== "src")) {
    throw new Error("Legado import URL must contain only one src parameter");
  }

  let sourceUrl;
  try {
    sourceUrl = new URL(source);
  } catch {
    throw new Error("Legado import source URL is invalid");
  }
  if (!["http:", "https:"].includes(sourceUrl.protocol) || sourceUrl.username || sourceUrl.password) {
    throw new Error("Legado import source must be an HTTP or HTTPS URL without credentials");
  }
  return parsed.toString();
}

async function openLegadoImportUrl(targetUrl, shellImpl) {
  const validated = validateLegadoImportUrl(targetUrl);
  await shellImpl.openExternal(validated);
  return validated;
}

async function selectReferenceAudio(dialogImpl) {
  const result = await dialogImpl.showOpenDialog({
    title: "选择参考音频",
    properties: ["openFile"],
    filters: [
      {
        name: "Audio",
        extensions: ["wav", "mp3", "flac", "m4a", "aac", "ogg", "opus", "webm"]
      }
    ]
  });
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

async function selectManagedMedia(dialogImpl, fsPromises, inputDirectory, title, idFactory = randomUUID) {
  const result = await dialogImpl.showOpenDialog({
    title,
    properties: ["openFile"],
    filters: [{ name: "Audio and video", extensions: TRANSCRIPTION_MEDIA_EXTENSIONS }]
  });
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  return stageManagedMediaFile(fsPromises, result.filePaths[0], inputDirectory, idFactory);
}

async function stageManagedMediaFile(fsPromises, sourcePath, inputDirectory, idFactory = randomUUID) {
  const selectedPath = typeof sourcePath === "string" ? sourcePath.trim() : "";
  if (!selectedPath) {
    throw new Error("媒体文件路径无效");
  }
  const info = await fsPromises.stat(selectedPath);
  if (!info.isFile() || info.size <= 0 || info.size > MAX_TRANSCRIPTION_MEDIA_BYTES) {
    throw new Error("媒体文件无效、为空或超过 8 GB");
  }
  const extension = path.extname(selectedPath).toLowerCase();
  if (!extension || extension.length > 16) {
    throw new Error("媒体文件扩展名无效");
  }
  const inputId = String(idFactory()).replace(/-/g, "").toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(inputId)) {
    throw new Error("无法创建安全的媒体导入标识");
  }
  await fsPromises.mkdir(inputDirectory, { recursive: true });
  const targetPath = path.join(inputDirectory, `${inputId}${extension}`);
  await fsPromises.copyFile(selectedPath, targetPath);
  return {
    id: inputId,
    fileName: path.basename(selectedPath),
    fileSizeBytes: info.size
  };
}

async function selectTranscriptionMedia(dialogImpl, fsPromises, inputDirectory, idFactory = randomUUID) {
  return selectManagedMedia(dialogImpl, fsPromises, inputDirectory, "选择要转写的音频或视频", idFactory);
}

async function selectAudioEnhancementMedia(dialogImpl, fsPromises, inputDirectory, idFactory = randomUUID) {
  return selectManagedMedia(dialogImpl, fsPromises, inputDirectory, "选择要降噪或增强的音频或视频", idFactory);
}

async function selectAudioSeparationMedia(dialogImpl, fsPromises, inputDirectory, idFactory = randomUUID) {
  return selectManagedMedia(dialogImpl, fsPromises, inputDirectory, "选择要分离人声与伴奏的音频或视频", idFactory);
}

async function saveTranscriptionExport(dialogImpl, fsPromises, content, defaultName, extension, defaultDirectory = null) {
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("没有可导出的转写内容");
  }
  const normalizedExtension = extension === "srt" ? "srt" : "txt";
  const safeName = path.basename(String(defaultName || `transcription.${normalizedExtension}`));
  const defaultPath = defaultDirectory
    ? path.join(defaultDirectory, safeName.endsWith(`.${normalizedExtension}`) ? safeName : `${safeName}.${normalizedExtension}`)
    : safeName.endsWith(`.${normalizedExtension}`) ? safeName : `${safeName}.${normalizedExtension}`;
  const result = await dialogImpl.showSaveDialog({
    title: `导出 ${normalizedExtension.toUpperCase()}`,
    defaultPath,
    filters: [{ name: normalizedExtension.toUpperCase(), extensions: [normalizedExtension] }]
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  await fsPromises.writeFile(result.filePath, content, "utf8");
  return result.filePath;
}

async function selectVoicePackage(dialogImpl) {
  const result = await dialogImpl.showOpenDialog({
    title: "导入音色包",
    properties: ["openFile"],
    filters: [{ name: "OpenTTS voice package", extensions: ["zip"] }]
  });
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

async function saveVoicePackage(dialogImpl, fsPromises, sourcePath, defaultName) {
  if (typeof sourcePath !== "string" || !sourcePath.trim()) {
    throw new Error("Voice package path is required");
  }
  const result = await dialogImpl.showSaveDialog({
    title: "导出音色包",
    defaultPath: defaultName || "OpenTTS-voice.zip",
    filters: [{ name: "OpenTTS voice package", extensions: ["zip"] }]
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  await fsPromises.copyFile(sourcePath, result.filePath);
  return result.filePath;
}

async function selectBgmBackup(dialogImpl) {
  const result = await dialogImpl.showOpenDialog({
    title: "选择配乐库备份包",
    properties: ["openFile"],
    filters: [{ name: "OpenTTS BGM backup", extensions: ["zip"] }]
  });
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

async function saveBgmBackup(dialogImpl, fsPromises, sourcePath, defaultName) {
  if (typeof sourcePath !== "string" || !sourcePath.trim()) {
    throw new Error("BGM backup path is required");
  }
  const result = await dialogImpl.showSaveDialog({
    title: "导出配乐库备份包",
    defaultPath: defaultName || "OpenTTS-BGM-Library.zip",
    filters: [{ name: "OpenTTS BGM backup", extensions: ["zip"] }]
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  await fsPromises.copyFile(sourcePath, result.filePath);
  return result.filePath;
}

async function saveBgmAudioFile(dialogImpl, fsPromises, sourcePath, defaultName) {
  if (typeof sourcePath !== "string" || !sourcePath.trim()) {
    throw new Error("BGM audio file path is required");
  }
  const ext = path.extname(sourcePath).replace(/^\./, "").toLowerCase() || "mp3";
  const result = await dialogImpl.showSaveDialog({
    title: "导出配乐音频",
    defaultPath: defaultName || `bgm.${ext}`,
    filters: [
      { name: `${ext.toUpperCase()} Audio`, extensions: [ext] },
      { name: "All Audio Files", extensions: ["mp3", "wav", "m4a", "flac", "ogg", "aac", "opus"] }
    ]
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  await fsPromises.copyFile(sourcePath, result.filePath);
  return result.filePath;
}

async function selectDirectory(dialogImpl) {
  const result = await dialogImpl.showOpenDialog({
    title: "选择目录",
    properties: ["openDirectory"]
  });
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

async function selectPythonExecutable(dialogImpl) {
  const result = await dialogImpl.showOpenDialog({
    title: "选择语音增强 Python 运行时",
    properties: ["openFile"],
    filters: [{ name: "Python executable", extensions: ["exe"] }]
  });
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

async function selectModelArchive(dialogImpl) {
  const result = await dialogImpl.showOpenDialog({
    title: "选择模型压缩包",
    properties: ["openFile"],
    filters: [
      {
        name: "Model archives",
        extensions: ["zip", "7z", "rar", "tar", "gz", "bz2", "xz"]
      }
    ]
  });
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

async function saveSettingsBackup(dialogImpl, fsPromises, content, defaultPath) {
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Backup content is required");
  }
  if (content.length > 1024 * 1024) {
    throw new Error("Backup content is too large");
  }
  const result = await dialogImpl.showSaveDialog({
    title: "导出设置备份",
    defaultPath,
    filters: [{ name: "JSON", extensions: ["json"] }]
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  await fsPromises.writeFile(result.filePath, content, "utf8");
  return result.filePath;
}

async function selectSettingsBackup(dialogImpl, fsPromises) {
  const result = await dialogImpl.showOpenDialog({
    title: "选择设置备份",
    properties: ["openFile"],
    filters: [{ name: "JSON", extensions: ["json"] }]
  });
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return null;
  }
  const selectedPath = result.filePaths[0];
  const content = await fsPromises.readFile(selectedPath, "utf8");
  if (content.length > 1024 * 1024) {
    throw new Error("Backup file is too large");
  }
  return { path: selectedPath, content };
}

function createPowerSaveController(powerSaveBlockerImpl) {
  const activeReasons = new Set();
  let blockerId = null;

  function setKeepAwake(active, reason = "batch-tts") {
    const key = typeof reason === "string" && reason.trim() ? reason.trim() : "default";
    if (active) {
      activeReasons.add(key);
      if (blockerId === null && powerSaveBlockerImpl && typeof powerSaveBlockerImpl.start === "function") {
        blockerId = powerSaveBlockerImpl.start("prevent-app-suspension");
      }
    } else {
      activeReasons.delete(key);
      if (activeReasons.size === 0 && blockerId !== null) {
        try {
          if (
            powerSaveBlockerImpl &&
            typeof powerSaveBlockerImpl.stop === "function" &&
            (typeof powerSaveBlockerImpl.isStarted !== "function" || powerSaveBlockerImpl.isStarted(blockerId))
          ) {
            powerSaveBlockerImpl.stop(blockerId);
          }
        } catch {
          // Ignore shutdown race
        }
        blockerId = null;
      }
    }
    return {
      active: blockerId !== null,
      reasons: Array.from(activeReasons)
    };
  }

  function dispose() {
    activeReasons.clear();
    if (blockerId !== null) {
      try {
        if (
          powerSaveBlockerImpl &&
          typeof powerSaveBlockerImpl.stop === "function" &&
          (typeof powerSaveBlockerImpl.isStarted !== "function" || powerSaveBlockerImpl.isStarted(blockerId))
        ) {
          powerSaveBlockerImpl.stop(blockerId);
        }
      } catch {
        // Ignore shutdown race
      }
      blockerId = null;
    }
  }

  return {
    setKeepAwake,
    getState: () => ({ active: blockerId !== null, reasons: Array.from(activeReasons) }),
    dispose
  };
}

module.exports = {
  DEFAULT_API_HOST,
  DEFAULT_API_PORT,
  DEFAULT_DEV_URL,
  DEFAULT_WINDOWS_STORAGE_ROOT,
  buildBackendLaunchOptions,
  chooseFrontendTarget,
  clearConfiguredStorageRoot,
  createDesktopPaths,
  createActiveTaskGuard,
  createBackendSupervisor,
  createPowerSaveController,
  ensureBackend,
  getStoragePointerFile,
  isBackendHealthy,
  isHttpOk,
  loadFrontend,
  mergeLoopbackNoProxy,
  migrateLegacyManagedModelAssets,
  migrateManagedStorage,
  openLegadoImportUrl,
  openLocalPath,
  readConfiguredStorageRoot,
  revealLocalItem,
  resolveBilibiliInputsDirectory,
  resolveBilibiliOutputDirectory,
  resolveDesktopSettings,
  resolvePreferredStorageRoot,
  resolveManagedStorage,
  resolveFfmpegPath,
  resolveWindowBackgroundColor,
  rotateLogFileIfOversized,
  saveSettingsBackup,
  saveTranscriptionExport,
  selectDirectory,
  selectPythonExecutable,
  selectModelArchive,
  selectSettingsBackup,
  selectAudioEnhancementMedia,
  selectAudioSeparationMedia,
  selectTranscriptionMedia,
  selectReferenceAudio,
  selectVoicePackage,
  saveVoicePackage,
  selectBgmBackup,
  saveBgmBackup,
  saveBgmAudioFile,
  moveManagedPath,
  remapManagedJsonFiles,
  synchronizeManagedStorageSettings,
  stageManagedMediaFile,
  spawnBackendProcess,
  terminateProcessTree,
  validateLegadoImportUrl,
  validateStorageRootChoice,
  waitForBackend,
  writeConfiguredStorageRoot
};
