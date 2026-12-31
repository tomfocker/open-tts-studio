const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const { randomUUID } = require("node:crypto");
const { fileURLToPath } = require("node:url");
const desktopPackage = require("../package.json");
const { app, BrowserWindow, clipboard, dialog, ipcMain, net, powerSaveBlocker, protocol, safeStorage, screen, session, shell } = require("electron");
const { autoUpdater } = require("electron-updater");
const {
  DEFAULT_WINDOWS_STORAGE_ROOT,
  chooseFrontendTarget,
  clearConfiguredStorageRoot,
  createActiveTaskGuard,
  createBackendSupervisor,
  createDesktopPaths,
  createPowerSaveController,
  getStoragePointerFile,
  isBackendHealthy,
  loadFrontend,
  openLegadoImportUrl,
  openLocalPath,
  readConfiguredStorageRoot,
  remapManagedJsonFiles,
  revealLocalItem,
  resolveBilibiliInputsDirectory,
  resolveBilibiliOutputDirectory,
  resolveDesktopSettings,
  resolvePreferredStorageRoot,
  resolveFfmpegPath,
  resolveWindowBackgroundColor,
  saveSettingsBackup,
  saveTranscriptionExport,
  saveVoicePackage,
  saveBgmBackup,
  saveBgmAudioFile,
  selectDirectory,
  selectPythonExecutable,
  selectModelArchive,
  selectSettingsBackup,
  selectAudioEnhancementMedia,
  selectAudioSeparationMedia,
  selectTranscriptionMedia,
  selectReferenceAudio,
  selectVoicePackage,
  selectBgmBackup,
  spawnBackendProcess,
  stageManagedMediaFile,
  synchronizeManagedStorageSettings,
  terminateProcessTree,
  writeConfiguredStorageRoot
} = require("./desktop-runtime.cjs");
const { BilibiliSamplerService } = require("./bilibili-sampler-runtime.cjs");
const { LOCAL_MEDIA_SCHEME, createLocalMediaRegistry, parseByteRange } = require("./local-media-runtime.cjs");
const { createUpdateService } = require("./updater-runtime.cjs");
const { createRealtimeSettingsStore } = require("./realtime-settings-runtime.cjs");
const { createLlmSettingsStore } = require("./llm-settings-runtime.cjs");
const { openDoubaoWebLoginWindow } = require("./doubao-web-login.cjs");
const { openNeteaseWebLoginWindow } = require("./netease-web-login.cjs");
const { DOUYIN_CONFIG_FILE_NAME, DouyinBgmService } = require("./douyin-bgm-runtime.cjs");

protocol.registerSchemesAsPrivileged([{
  scheme: LOCAL_MEDIA_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    stream: true,
    supportFetchAPI: true,
    corsEnabled: true
  }
}]);

let mainWindow;
let backendProcess;
let backendSupervisor;
let windowStateSaveTimer;
let lastKnownTheme = "light";
let forceQuitting = false;
const selectedPreviewAudioPaths = new Set();
const localMediaRegistry = createLocalMediaRegistry();
const powerSaveController = createPowerSaveController(powerSaveBlocker);
const activeTaskGuard = createActiveTaskGuard();
const backendToken = app.isPackaged ? randomUUID() : null;
// Electron's development executable can resolve the workspace root package
// instead of apps/desktop/package.json. Keep the updater and local API
// banner on the desktop product version in both dev and packaged builds.
const runtimeAppVersion = app.isPackaged ? app.getVersion() : desktopPackage.version;
const packagedWorkspaceRoot = app.isPackaged ? path.join(process.resourcesPath, "workspace") : undefined;
const storagePointerFile = getStoragePointerFile({
  env: process.env,
  platform: process.platform
});
const defaultStorageRoot = resolvePreferredStorageRoot({
  platform: process.platform,
  fallbackRoot: path.resolve(DEFAULT_WINDOWS_STORAGE_ROOT)
});
const managedStorageRoot = resolvePreferredStorageRoot({
  env: process.env,
  platform: process.platform,
  pointerFile: storagePointerFile
});
let pendingRestartStorageRoot = null;
// Keep Chromium's cache, cookies and renderer local storage beside the
// managed application data as well. This must run before app.whenReady().
// Development runs use a separate profile folder so a dev preview can run
// side-by-side with an installed production desktop instance without cache locks.
if (process.platform === "win32") {
  const customUserData = typeof process.env.OPEN_TTS_ELECTRON_USER_DATA === "string"
    ? process.env.OPEN_TTS_ELECTRON_USER_DATA.trim()
    : "";
  const electronProfileDir = customUserData
    ? path.resolve(customUserData)
    : path.join(managedStorageRoot, "data", app.isPackaged ? "electron" : "electron-dev");
  app.setPath("userData", electronProfileDir);
}
// The renderer bundle is part of app.asar, while API files are copied to
// resources/workspace. Keep those roots separate in packaged builds.
const packagedAppRoot = app.isPackaged ? path.resolve(__dirname, "..") : undefined;
const paths = createDesktopPaths(__dirname, packagedWorkspaceRoot, {
  dataRoot: path.join(managedStorageRoot, "data"),
  modelStoreRoot: path.join(managedStorageRoot, "models"),
  storageRoot: managedStorageRoot,
  settingsFile: path.join(managedStorageRoot, "data", "config", "user-settings.json"),
  apiPython: app.isPackaged ? path.join(process.resourcesPath, "workspace", "runtime", "python", "python.exe") : undefined,
  desktopDir: packagedAppRoot,
  resourcesRoot: app.isPackaged ? process.resourcesPath : undefined,
  distIndex: packagedAppRoot ? path.join(packagedAppRoot, "dist", "index.html") : undefined
});
const windowStateFile = path.join(paths.dataRoot, "config", "window-state.json");
const defaultWindowBounds = {
  width: 1520,
  height: 920,
  minWidth: 960,
  minHeight: 640
};
let desktopSettings = resolveDesktopSettings(paths, { backendToken });
const bilibiliSamplerService = new BilibiliSamplerService({
  app,
  userDataRoot: path.join(paths.dataRoot, "bilibili"),
  defaultOutputDirectory: resolveBilibiliOutputDirectory(paths),
  getFfmpegPath: () => resolveFfmpegPath(paths)
});
const douyinBgmService = new DouyinBgmService({
  BrowserWindow,
  session,
  getParentWindow: () => mainWindow,
  requestLocalApiJson: (...args) => requestLocalApiJson(...args),
  getApiBase: () => desktopSettings.apiBase,
  configFilePath: path.join(paths.dataRoot, "config", DOUYIN_CONFIG_FILE_NAME)
});
const updateService = createUpdateService({
  app,
  autoUpdater,
  enabled: app.isPackaged && process.env.OPEN_TTS_DISABLE_AUTO_UPDATE !== "1",
  currentVersion: runtimeAppVersion
});
const realtimeSettingsStore = createRealtimeSettingsStore({
  fs,
  safeStorage,
  getUserDataPath: () => path.join(paths.dataRoot, "config")
});
const llmSettingsStore = createLlmSettingsStore({
  fs,
  safeStorage,
  getUserDataPath: () => path.join(paths.dataRoot, "config"),
  loadLegacySettings: async () => {
    const legacy = await realtimeSettingsStore.load();
    return {
      enabled: true,
      baseUrl: legacy.llmBaseUrl,
      model: legacy.llmModel,
      apiKey: legacy.llmApiKey,
      systemPrompt: legacy.systemPrompt,
      temperature: 0.7,
      maxTokens: 512
    };
  }
});

updateService.subscribe((state) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send("app-update:state-changed", state);
});

function configureBackend() {
  const envApiPort = process.env.OPEN_TTS_API_PORT ? Number(process.env.OPEN_TTS_API_PORT) : undefined;
  const apiPortOverride = Number.isInteger(envApiPort) && envApiPort >= 1024 && envApiPort <= 65535
    ? { apiPort: envApiPort }
    : {};
  desktopSettings = resolveDesktopSettings(paths, { backendToken, ...apiPortOverride });
  process.env.OPEN_TTS_API_BASE = desktopSettings.apiBase;
  process.env.OPEN_TTS_APP_VERSION = runtimeAppVersion;
}

function getBackendSupervisor() {
  if (backendSupervisor) {
    return backendSupervisor;
  }
  const healthUrl = `${desktopSettings.apiBase}/v1/health`;
  backendSupervisor = createBackendSupervisor({
    healthUrl,
    isHealthy: () => isBackendHealthy(healthUrl, desktopSettings.backendToken),
    spawnBackend: () => spawnBackendProcess(paths, desktopSettings),
    onStatusChanged: (statusPayload) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return;
      }
      mainWindow.webContents.send("backend:status-changed", statusPayload);
    }
  });
  return backendSupervisor;
}

async function ensureLocalBackend() {
  const result = await getBackendSupervisor().ensureOnline();
  backendProcess = result.process;
  return result;
}

function normalizeWindowState(value) {
  if (!value || typeof value !== "object") {
    return null;
  }

  const width = Number(value.width);
  const height = Number(value.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)
    || width < defaultWindowBounds.minWidth || height < defaultWindowBounds.minHeight
    || width > 10000 || height > 10000) {
    return null;
  }

  const state = {
    width: Math.round(width),
    height: Math.round(height),
    isMaximized: value.isMaximized === true,
    theme: value.theme === "dark" ? "dark" : "light"
  };
  const x = Number(value.x);
  const y = Number(value.y);
  if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 50000 && Math.abs(y) <= 50000) {
    state.x = Math.round(x);
    state.y = Math.round(y);
  }
  return state;
}

async function loadWindowState() {
  try {
    const raw = await fs.readFile(windowStateFile, "utf8");
    return normalizeWindowState(JSON.parse(raw));
  } catch {
    return null;
  }
}

function isWindowStateVisible(state) {
  if (!Number.isFinite(state?.x) || !Number.isFinite(state?.y)) {
    return false;
  }
  try {
    return screen.getAllDisplays().some(({ workArea }) => (
      state.x < workArea.x + workArea.width
      && state.x + Math.min(state.width, workArea.width) > workArea.x
      && state.y < workArea.y + workArea.height
      && state.y + Math.min(state.height, workArea.height) > workArea.y
    ));
  } catch {
    // A display query can briefly fail during startup or monitor hot-plugging.
    // Keeping the validated state is safer than aborting the application.
    return true;
  }
}

function getWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return null;
  }
  const bounds = mainWindow.isMaximized() ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  return {
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    isMaximized: mainWindow.isMaximized(),
    theme: lastKnownTheme
  };
}

function saveWindowState() {
  const state = getWindowState();
  if (!state) {
    return;
  }
  try {
    fsSync.mkdirSync(path.dirname(windowStateFile), { recursive: true });
    fsSync.writeFileSync(windowStateFile, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  } catch {
    // Window geometry should never prevent the desktop application from closing.
  }
}

function scheduleWindowStateSave() {
  if (windowStateSaveTimer) {
    clearTimeout(windowStateSaveTimer);
  }
  windowStateSaveTimer = setTimeout(() => {
    windowStateSaveTimer = undefined;
    saveWindowState();
  }, 300);
}

function resolveInitialWindowSize(initialWindowState) {
  if (initialWindowState) {
    return {
      width: initialWindowState.width,
      height: initialWindowState.height
    };
  }
  try {
    const workArea = screen.getPrimaryDisplay().workAreaSize;
    return {
      width: Math.max(defaultWindowBounds.minWidth, Math.min(defaultWindowBounds.width, workArea.width - 48)),
      height: Math.max(defaultWindowBounds.minHeight, Math.min(defaultWindowBounds.height, workArea.height - 48))
    };
  } catch {
    return {
      width: defaultWindowBounds.width,
      height: defaultWindowBounds.height
    };
  }
}

function broadcastWindowMaximizedState() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send("window:maximized-changed", mainWindow.isMaximized());
}

async function createWindow() {
  const restoredWindowState = await loadWindowState();
  if (restoredWindowState?.theme === "dark" || restoredWindowState?.theme === "light") {
    lastKnownTheme = restoredWindowState.theme;
  }
  const initialWindowState = restoredWindowState && isWindowStateVisible(restoredWindowState)
    ? restoredWindowState
    : null;
  const initialSize = resolveInitialWindowSize(initialWindowState);
  const frontendTarget = await chooseFrontendTarget(paths, {
    preferDevServer: process.env.OPEN_TTS_DESKTOP_FORCE_DIST === "1" ? false : !app.isPackaged
  });
  const windowIconCandidates = [
    path.join(__dirname, "..", "build", "icon.ico"),
    path.join(__dirname, "..", "dist", "app-icon.png"),
    path.join(__dirname, "..", "public", "app-icon.png")
  ];
  const windowIconPath = windowIconCandidates.find((candidate) => fsSync.existsSync(candidate));
  mainWindow = new BrowserWindow({
    width: initialSize.width,
    height: initialSize.height,
    minWidth: defaultWindowBounds.minWidth,
    minHeight: defaultWindowBounds.minHeight,
    ...(initialWindowState?.x !== undefined && initialWindowState?.y !== undefined
      ? { x: initialWindowState.x, y: initialWindowState.y }
      : {}),
    ...(windowIconPath ? { icon: windowIconPath } : {}),
    show: false,
    title: "OpenTTS Studio",
    frame: false,
    backgroundColor: resolveWindowBackgroundColor(lastKnownTheme),
    webPreferences: {
      contextIsolation: true,
      preload: path.join(__dirname, "preload.cjs")
    }
  });

  mainWindow.webContents.on("render-process-gone", async (_event, details) => {
    if (!mainWindow || mainWindow.isDestroyed() || details?.reason === "clean-exit") {
      return;
    }
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "error",
      title: "界面进程异常退出",
      message: "OpenTTS Studio 界面渲染进程意外中断。",
      detail: `退出原因：${details?.reason || "unknown"}。点击“重新加载界面”可立即恢复，不会中断已保存的任务记录。`,
      buttons: ["重新加载界面", "关闭软件"],
      defaultId: 0,
      cancelId: 1
    });
    if (response === 0 && mainWindow && !mainWindow.isDestroyed()) {
      void loadFrontend(mainWindow, frontendTarget);
    } else {
      forceQuitting = true;
      app.quit();
    }
  });

  mainWindow.on("unresponsive", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "界面暂时无响应",
      message: "OpenTTS Studio 界面暂时没有响应，是否重新加载界面？",
      buttons: ["继续等待", "重新加载界面"],
      defaultId: 0,
      cancelId: 0
    });
    if (response === 1 && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.reload();
    }
  });

  mainWindow.once("ready-to-show", () => {
    // Avoid showing the first frame while the responsive header is still
    // measuring its navigation width on high-DPI displays.
    if (initialWindowState?.isMaximized) {
      mainWindow?.maximize();
    }
    broadcastWindowMaximizedState();
    mainWindow?.show();
  });

  mainWindow.on("resize", scheduleWindowStateSave);
  mainWindow.on("move", scheduleWindowStateSave);
  mainWindow.on("maximize", () => {
    scheduleWindowStateSave();
    broadcastWindowMaximizedState();
  });
  mainWindow.on("unmaximize", () => {
    scheduleWindowStateSave();
    broadcastWindowMaximizedState();
  });
  mainWindow.on("close", (event) => {
    if (!forceQuitting && activeTaskGuard.hasActiveTasks()) {
      event.preventDefault();
      const { labels } = activeTaskGuard.getState();
      const summary = labels.length > 0 ? labels.join("、") : "后台语音任务";
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: "warning",
        title: "存在正在进行的任务",
        message: `当前仍有任务在运行：${summary}`,
        detail: "直接关闭软件将中止正在执行的推理或批量任务并释放本地后端。确定要现在退出吗？",
        buttons: ["留在此处（推荐）", "强制退出"],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      });
      if (choice === 1) {
        forceQuitting = true;
        activeTaskGuard.clear();
        mainWindow?.close();
      }
      return;
    }
    if (windowStateSaveTimer) {
      clearTimeout(windowStateSaveTimer);
      windowStateSaveTimer = undefined;
    }
    saveWindowState();
  });

  await loadFrontend(mainWindow, frontendTarget);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  forceQuitting = true;
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
  });
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) {
    return;
  }
  // v0.9 is a clean D: installation: it never follows or mutates data left
  // by an older AppData-based installation. Every managed file is read from
  // the single storage root selected above.
  configureBackend();
  protocol.handle(LOCAL_MEDIA_SCHEME, async (request) => {
    const fileUrl = localMediaRegistry.resolve(request.url);
    if (!fileUrl) {
      return new Response("Preview media was not found", { status: 404 });
    }
    let totalBytes;
    try {
      totalBytes = (await fs.stat(fileURLToPath(fileUrl))).size;
    } catch {
      return new Response("Preview media was not found", { status: 404 });
    }
    const range = parseByteRange(request.headers.get("range"), totalBytes);
    if (range?.unsatisfiable) {
      return new Response(null, {
        status: 416,
        headers: {
          "accept-ranges": "bytes",
          "content-range": `bytes */${totalBytes}`
        }
      });
    }
    const source = await net.fetch(fileUrl, { headers: request.headers });
    const headers = new Headers();
    for (const name of ["content-type", "last-modified", "etag"]) {
      const value = source.headers.get(name);
      if (value) {
        headers.set(name, value);
      }
    }
    headers.set("accept-ranges", "bytes");
    headers.set("content-length", String(range?.length ?? totalBytes));
    if (range) {
      headers.set("content-range", `bytes ${range.start}-${range.end}/${totalBytes}`);
    }
    return new Response(source.body, { status: range ? 206 : 200, headers });
  });
  await createWindow();
  void ensureLocalBackend();
  void douyinBgmService.checkPersistentLoginStatus();
  if (app.isPackaged) {
    setTimeout(() => void updateService.check(), 3500);
  }
});

ipcMain.on("window:minimize", () => {
  mainWindow?.minimize();
});

ipcMain.on("window:maximize", () => {
  if (!mainWindow) {
    return;
  }
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.on("window:close", () => {
  mainWindow?.close();
});

ipcMain.handle("window:is-maximized", () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));

ipcMain.on("window:set-theme", (_event, theme) => {
  lastKnownTheme = theme === "dark" ? "dark" : "light";
  scheduleWindowStateSave();
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.setBackgroundColor(resolveWindowBackgroundColor(lastKnownTheme));
});

ipcMain.handle("file:open-path", (_event, targetPath) => openLocalPath(targetPath, shell));

ipcMain.handle("file:reveal-in-folder", (_event, targetPath) => revealLocalItem(targetPath, shell));

ipcMain.handle("external:open-legado-import", (_event, targetUrl) => openLegadoImportUrl(targetUrl, shell));

function requestLocalApiJson(apiBase, pathname, options = {}) {
  return new Promise((resolve, reject) => {
    const targetUrl = new URL(pathname, apiBase);
    const transport = targetUrl.protocol === "https:" ? https : http;
    const payload = options.body === undefined ? null : JSON.stringify(options.body);
    const apiAccessKey = typeof process.env.OPEN_TTS_API_ACCESS_KEY === "string"
      ? process.env.OPEN_TTS_API_ACCESS_KEY.trim()
      : "";
    const headers = {
      Accept: "application/json",
      ...(payload !== null ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
      ...(apiAccessKey ? { "X-OpenTTS-Key": apiAccessKey } : {}),
      ...(options.headers || {})
    };
    const req = transport.request(targetUrl, {
      method: options.method || "GET",
      headers,
      timeout: options.timeoutMs || 15000
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = null;
          }
        }
        const statusCode = res.statusCode || 0;
        resolve({ ok: statusCode >= 200 && statusCode < 300, status: statusCode, data });
      });
    });
    req.on("timeout", () => {
      req.destroy(new Error("本地后端响应超时"));
    });
    req.on("error", reject);
    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

ipcMain.handle("doubao:open-web-login", async (_event, options = {}) => {
  const cookieName = typeof options?.cookieName === "string" && options.cookieName.trim()
    ? options.cookieName.trim().slice(0, 100)
    : "豆包网页账号";
  const loginResult = await openDoubaoWebLoginWindow({
    BrowserWindow,
    session,
    parentWindow: mainWindow
  });
  if (loginResult.status !== "confirmed") {
    return loginResult;
  }
  const apiBase = desktopSettings.apiBase;
  try {
    const listResp = await requestLocalApiJson(apiBase, "/v1/doubao/cookies");
    const existingList = listResp.ok && Array.isArray(listResp.data?.data) ? listResp.data.data : [];
    const existing = existingList.find((item) => item && item.name === cookieName);

    let saveResp;
    if (existing?.id) {
      saveResp = await requestLocalApiJson(apiBase, `/v1/doubao/cookies/${encodeURIComponent(existing.id)}`, {
        method: "PUT",
        body: {
          name: cookieName,
          value: loginResult.cookie,
          description: "通过桌面网页窗口登录更新"
        }
      });
    } else {
      saveResp = await requestLocalApiJson(apiBase, "/v1/doubao/cookies", {
        method: "POST",
        body: {
          name: cookieName,
          value: loginResult.cookie,
          description: "通过桌面网页窗口登录添加"
        }
      });
    }
    const saveJson = saveResp.data;
    if (!saveResp.ok || saveJson?.success === false) {
      const detail = saveJson?.detail || saveJson?.message || `保存 Cookie 失败（HTTP ${saveResp.status}）`;
      return { status: "error", message: detail };
    }
    if (existing?.id && existing?.status?.isDisabled) {
      await requestLocalApiJson(apiBase, `/v1/doubao/cookies/${encodeURIComponent(existing.id)}/toggle`, {
        method: "POST"
      }).catch(() => undefined);
    }
    return {
      status: "confirmed",
      id: saveJson?.data?.id ?? existing?.id ?? "",
      name: saveJson?.data?.name ?? cookieName,
      cookieNames: loginResult.cookieNames
    };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : "保存网页登录 Cookie 失败"
    };
  }
});

ipcMain.handle("netease:open-web-login", async () => {
  const loginResult = await openNeteaseWebLoginWindow({
    BrowserWindow,
    session,
    parentWindow: mainWindow
  });
  if (loginResult.status !== "confirmed") {
    return loginResult;
  }
  const apiBase = desktopSettings.apiBase;
  try {
    const saveResp = await requestLocalApiJson(apiBase, "/v1/bgm/netease/auth/cookie", {
      method: "POST",
      body: { cookie: loginResult.cookie }
    });
    if (!saveResp.ok) {
      const detail = saveResp.data?.detail || `保存网易云登录凭据失败（HTTP ${saveResp.status}）`;
      return { status: "error", message: detail };
    }
    return {
      status: "confirmed",
      account: saveResp.data
    };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : "保存网易云登录凭据失败"
    };
  }
});

ipcMain.handle("file:select-reference-audio", async () => {
  const selectedPath = await selectReferenceAudio(dialog);
  if (selectedPath) {
    selectedPreviewAudioPaths.add(path.resolve(selectedPath));
  }
  return selectedPath;
});

ipcMain.handle("file:select-transcription-media", () => (
  selectTranscriptionMedia(dialog, fs, path.join(paths.dataRoot, "transcriptions", "inputs"))
));

ipcMain.handle("file:select-audio-enhancement-media", () => (
  selectAudioEnhancementMedia(dialog, fs, path.join(paths.dataRoot, "audio-enhancements", "inputs"))
));

ipcMain.handle("file:select-audio-separation-media", () => (
  selectAudioSeparationMedia(dialog, fs, path.join(paths.dataRoot, "audio-separations", "inputs"))
));

ipcMain.handle("file:save-transcription-export", (_event, content, defaultName, extension) => (
  saveTranscriptionExport(dialog, fs, content, defaultName, extension, resolveBilibiliOutputDirectory(paths))
));

ipcMain.handle("file:read-selected-audio", async (_event, targetPath) => {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new Error("Audio path is required");
  }
  const normalizedPath = path.resolve(targetPath);
  if (!selectedPreviewAudioPaths.has(normalizedPath)) {
    throw new Error("请先通过应用选择参考音频");
  }
  const info = await fs.stat(normalizedPath);
  if (!info.isFile() || info.size > 200 * 1024 * 1024) {
    throw new Error("参考音频无效或超过 200 MB");
  }
  return fs.readFile(normalizedPath);
});

ipcMain.handle("file:read-managed-reference-audio", async (_event, targetPath) => {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new Error("Audio path is required");
  }
  const managedRoot = await fs.realpath(path.join(paths.dataRoot, "voices"));
  const normalizedPath = path.resolve(targetPath);
  const resolvedPath = await fs.realpath(normalizedPath);
  const relativePath = path.relative(managedRoot, resolvedPath);
  if (!relativePath || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
    throw new Error("只能裁切音色库托管的参考音频");
  }
  const info = await fs.stat(resolvedPath);
  if (!info.isFile() || info.size > 200 * 1024 * 1024) {
    throw new Error("参考音频无效或超过 200 MB");
  }
  return fs.readFile(resolvedPath);
});

ipcMain.handle("file:select-voice-package", () => selectVoicePackage(dialog));

ipcMain.handle("file:save-voice-package", (_event, sourcePath, defaultName) => saveVoicePackage(dialog, fs, sourcePath, defaultName));

ipcMain.handle("file:select-bgm-backup", () => selectBgmBackup(dialog));

ipcMain.handle("file:save-bgm-backup", (_event, sourcePath, defaultName) => saveBgmBackup(dialog, fs, sourcePath, defaultName));

ipcMain.handle("file:save-bgm-audio", (_event, sourcePath, defaultName) => saveBgmAudioFile(dialog, fs, sourcePath, defaultName));

ipcMain.handle("file:select-directory", () => selectDirectory(dialog));

ipcMain.handle("file:select-python-executable", () => selectPythonExecutable(dialog));

ipcMain.handle("file:select-model-archive", () => selectModelArchive(dialog));

ipcMain.handle("file:save-settings-backup", (_event, content) => {
  const date = new Date().toISOString().slice(0, 10);
  return saveSettingsBackup(dialog, fs, content, `OpenTTS-Studio-settings-${date}.json`);
});

ipcMain.handle("file:select-settings-backup", () => selectSettingsBackup(dialog, fs));

ipcMain.handle("realtime-settings:load", () => realtimeSettingsStore.load());

ipcMain.handle("realtime-settings:save", (_event, settings) => realtimeSettingsStore.save(settings));

ipcMain.handle("llm-settings:load", () => llmSettingsStore.load());

ipcMain.handle("llm-settings:save", (_event, settings) => llmSettingsStore.save(settings));

function getStorageLocationInfo() {
  const configuredRoot = readConfiguredStorageRoot(storagePointerFile);
  const envOverridden = Boolean(
    typeof process.env.OPEN_TTS_STORAGE_ROOT === "string" && process.env.OPEN_TTS_STORAGE_ROOT.trim()
  );
  return {
    currentRoot: paths.storageRoot,
    configuredRoot,
    defaultRoot: defaultStorageRoot,
    pendingRestartRoot: pendingRestartStorageRoot,
    envOverridden,
    modelStoreRoot: paths.modelStoreRoot,
    dataRoot: paths.dataRoot,
    outputsRoot: path.join(paths.dataRoot, "outputs")
  };
}

ipcMain.handle("storage:get-info", () => getStorageLocationInfo());

ipcMain.handle("storage:choose-root", async () => {
  const selected = await selectDirectory(dialog);
  if (!selected) {
    return { success: true, cancelled: true, data: getStorageLocationInfo() };
  }
  try {
    const forbiddenRoots = [paths.resourcesRoot, paths.desktopDir].filter(Boolean);
    const nextRoot = writeConfiguredStorageRoot(storagePointerFile, selected, {
      platform: process.platform,
      forbiddenRoots
    });
    fsSync.mkdirSync(path.join(nextRoot, "models"), { recursive: true });
    fsSync.mkdirSync(path.join(nextRoot, "data", "outputs"), { recursive: true });

    // If the user already copied their existing data folder into the new root,
    // remap recorded JSON paths so every model/voice works seamlessly after restart.
    const nextDataRoot = path.join(nextRoot, "data");
    if (nextRoot.toLowerCase() !== paths.storageRoot.toLowerCase() && fsSync.existsSync(nextDataRoot)) {
      try {
        remapManagedJsonFiles(nextDataRoot, [{ source: paths.storageRoot, target: nextRoot }]);
        synchronizeManagedStorageSettings(path.join(nextDataRoot, "config", "user-settings.json"), nextRoot);
      } catch {
        // Non-fatal: backend startup layout alignment will also auto-discover models under <nextRoot>/models.
      }
    }

    pendingRestartStorageRoot = nextRoot.toLowerCase() === paths.storageRoot.toLowerCase() ? null : nextRoot;
    return { success: true, cancelled: false, data: getStorageLocationInfo() };
  } catch (error) {
    return {
      success: false,
      cancelled: false,
      error: error instanceof Error ? error.message : "无法设置新的统一存储目录",
      data: getStorageLocationInfo()
    };
  }
});

ipcMain.handle("storage:reset-default", () => {
  try {
    clearConfiguredStorageRoot(storagePointerFile);
    pendingRestartStorageRoot =
      defaultStorageRoot.toLowerCase() === paths.storageRoot.toLowerCase() ? null : defaultStorageRoot;
    return { success: true, data: getStorageLocationInfo() };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "无法恢复默认存储目录",
      data: getStorageLocationInfo()
    };
  }
});

ipcMain.handle("storage:relaunch", () => {
  if (backendSupervisor) {
    backendSupervisor.stop();
  } else {
    terminateProcessTree(backendProcess);
  }
  app.relaunch();
  app.exit(0);
  return { success: true };
});

ipcMain.handle("backend:ensure-online", async () => {
  const result = await ensureLocalBackend();
  return {
    ready: result.ready,
    status: result.status,
    message: result.error ?? null
  };
});

ipcMain.handle("backend:restart", async () => {
  const result = await getBackendSupervisor().restart();
  backendProcess = result.process;
  return {
    ready: result.ready,
    status: result.status,
    message: result.error ?? null
  };
});

ipcMain.handle("app-update:get-state", () => updateService.getState());

ipcMain.handle("app-update:check", () => updateService.check());

ipcMain.handle("app-update:download", () => updateService.download());

ipcMain.handle("app-update:install", () => updateService.install());

ipcMain.handle("clipboard:write-text", (_event, content) => {
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Clipboard text is required");
  }
  if (content.length > 256 * 1024) {
    throw new Error("Clipboard text is too large");
  }
  clipboard.writeText(content);
});

ipcMain.handle("bilibili-sampler:get-session", () => bilibiliSamplerService.loadSession());

ipcMain.handle("bilibili-sampler:start-login", () => bilibiliSamplerService.bootstrapQrLogin());

ipcMain.handle("bilibili-sampler:poll-login", () => bilibiliSamplerService.pollLogin());

ipcMain.handle("bilibili-sampler:logout", () => bilibiliSamplerService.logout());

ipcMain.handle("bilibili-sampler:parse-link", (_event, link) => {
  return bilibiliSamplerService.parseLink({ url: link });
});

ipcMain.handle("bilibili-sampler:load-audio-options", (_event, payload) => {
  return bilibiliSamplerService.loadAudioOptions(payload);
});

ipcMain.handle("bilibili-sampler:extract-sample", (_event, payload) => {
  return bilibiliSamplerService.extractSample(payload);
});

ipcMain.handle("bilibili-sampler:download-video", async (_event, payload) => {
  const result = await bilibiliSamplerService.downloadVideo(payload);
  if (result.success && result.data?.videoPath) {
    result.data.previewUrl = localMediaRegistry.register(result.data.videoPath);
  }
  return result;
});

ipcMain.handle("bilibili-sampler:list-history", () => ({
  success: true,
  data: bilibiliSamplerService.listVideoHistory()
}));

ipcMain.handle("bilibili-sampler:get-history-item", (_event, historyId) => {
  const entry = bilibiliSamplerService.getVideoHistoryEntry(historyId);
  if (!entry) {
    return { success: false, error: "未找到这条本地下载记录" };
  }
  if (!fsSync.existsSync(entry.videoPath)) {
    return { success: false, error: "原始视频文件已不存在，请从历史记录中移除后重新下载" };
  }
  return {
    success: true,
    data: {
      ...bilibiliSamplerService.toPublicVideoHistoryEntry(entry),
      exists: true,
      previewUrl: localMediaRegistry.register(entry.videoPath)
    }
  };
});

ipcMain.handle("bilibili-sampler:extract-history-sample", async (_event, historyId, payload) => {
  const entry = bilibiliSamplerService.getVideoHistoryEntry(historyId);
  if (!entry || !fsSync.existsSync(entry.videoPath)) {
    return { success: false, error: "原始视频文件已不存在，无法提取片段" };
  }
  const clipsDirectory = path.join(paths.dataRoot, "bilibili", "clips");
  const result = await bilibiliSamplerService.extractLocalSample({
    inputPath: entry.videoPath,
    startSeconds: payload?.startSeconds,
    endSeconds: payload?.endSeconds,
    sampleName: payload?.sampleName,
    preserveStereo: Boolean(payload?.preserveStereo),
    sampleRate: payload?.sampleRate,
    outputDirectory: clipsDirectory
  });
  if (result.success && result.data?.audioPath) {
    result.data.previewUrl = localMediaRegistry.register(result.data.audioPath);
  }
  return result;
});

ipcMain.handle("bilibili-sampler:import-local-media", async () => {
  const result = await dialog.showOpenDialog({
    title: "选择本地视频或音频",
    properties: ["openFile"],
    filters: [
      {
        name: "视频与音频文件",
        extensions: ["mp4", "mkv", "mov", "webm", "m4v", "avi", "wav", "mp3", "m4a", "flac", "ogg", "aac", "opus"]
      }
    ]
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { success: true, data: null };
  }
  const targetPath = result.filePaths[0];
  if (!fsSync.existsSync(targetPath)) {
    return { success: false, error: "所选本地文件不存在" };
  }
  const baseTitle = path.basename(targetPath, path.extname(targetPath));
  const entry = await bilibiliSamplerService.recordVideoHistory({
    videoPath: targetPath,
    title: baseTitle,
    itemTitle: path.extname(targetPath).replace(/^\./, "").toUpperCase() || "本地媒体",
    videoQuality: null,
    source: "local"
  });
  return {
    success: true,
    data: {
      ...bilibiliSamplerService.toPublicVideoHistoryEntry(entry),
      exists: true,
      previewUrl: localMediaRegistry.register(entry.videoPath)
    }
  };
});

ipcMain.handle("bilibili-sampler:reveal-history-item", async (_event, historyId) => {
  const entry = bilibiliSamplerService.getVideoHistoryEntry(historyId);
  if (!entry || !fsSync.existsSync(entry.videoPath)) {
    return { success: false, error: "本地媒体文件已不存在" };
  }
  try {
    await revealLocalItem(entry.videoPath, shell);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "无法在资源管理器中显示文件" };
  }
});

ipcMain.handle("bilibili-sampler:stage-transcription", async (_event, historyId) => {
  const entry = bilibiliSamplerService.getVideoHistoryEntry(historyId);
  if (!entry || !fsSync.existsSync(entry.videoPath)) {
    return { success: false, error: "原始视频文件已不存在，无法创建转写任务" };
  }
  try {
    const data = await stageManagedMediaFile(fs, entry.videoPath, path.join(paths.dataRoot, "transcriptions", "inputs"));
    return { success: true, data };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "无法准备本地转写媒体" };
  }
});

ipcMain.handle("bilibili-sampler:remove-history", async (_event, historyId) => ({
  success: await bilibiliSamplerService.removeVideoHistoryEntry(historyId)
}));

ipcMain.handle("bilibili-sampler:cancel-extract", () => bilibiliSamplerService.cancelExtract());

ipcMain.handle("douyin-bgm:get-state", async () => douyinBgmService.checkPersistentLoginStatus());
ipcMain.handle("douyin-bgm:open-login", async (_event, options = {}) => douyinBgmService.openLoginWindow(options));
ipcMain.handle("douyin-bgm:logout", async () => douyinBgmService.logout());
ipcMain.handle("douyin-bgm:update-settings", (_event, patch) => douyinBgmService.updateSettings(patch));
ipcMain.handle("douyin-bgm:sync-now", async (_event, options = {}) => douyinBgmService.syncNow(options));
ipcMain.handle("douyin-bgm:download-track", async (_event, trackKey, options = {}) => (
  douyinBgmService.downloadTrackByKey(trackKey, options)
));
ipcMain.handle("douyin-bgm:download-all-new", async (_event, options = {}) => (
  douyinBgmService.downloadAllNewTracks(options)
));

ipcMain.handle("system:set-keep-awake", (_event, active, reason = "batch-tts") => (
  powerSaveController.setKeepAwake(Boolean(active), reason)
));

ipcMain.handle("system:set-active-tasks", (_event, reason, active, label = "") => (
  activeTaskGuard.setTaskState(reason, Boolean(active), label)
));

ipcMain.handle("system:open-logs-dir", async () => {
  fsSync.mkdirSync(paths.logsDir, { recursive: true });
  return openLocalPath(paths.logsDir, shell);
});

douyinBgmService.onStateChanged((state, extra = {}) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send("douyin-bgm:state-changed", {
    state,
    addedClips: Array.isArray(extra?.addedClips) ? extra.addedClips : []
  });
});

bilibiliSamplerService.onStateChanged((state) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send("bilibili-sampler:state-changed", state);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  forceQuitting = true;
  activeTaskGuard.clear();
  powerSaveController.dispose();
  douyinBgmService.dispose();
  if (backendSupervisor) {
    backendSupervisor.stop();
  } else {
    terminateProcessTree(backendProcess);
  }
});
