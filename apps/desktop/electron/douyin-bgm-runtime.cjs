const fs = require("node:fs");
const path = require("node:path");

const DOUYIN_PERSIST_PARTITION = "persist:douyin-bgm";
const DOUYIN_HOME_URL = "https://www.douyin.com/user/self?showTab=favorite_collection";
const DOUYIN_LOGIN_TITLE = "抖音账号登录 — 登录后自动保活并关闭";
const DOUYIN_VERIFY_TITLE = "抖音安全验证 / 账号管理 — 完成后关闭窗口";
const DOUYIN_CONFIG_FILE_NAME = "douyin-bgm-sync.json";
const DEFAULT_WINDOW_WIDTH = 1160;
const DEFAULT_WINDOW_HEIGHT = 780;
const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_LOGIN_POLL_MS = 1200;
const DEFAULT_SETTLE_DELAY_MS = 1000;
const DEFAULT_FETCH_TIMEOUT_MS = 35 * 1000;

const ALLOWED_DOUYIN_NAVIGATION_DOMAINS = [
  "douyin.com",
  "iesdouyin.com",
  "bytedance.com",
  "snssdk.com",
  "toutiao.com",
  "amemv.com",
  "douyinstatic.com"
];

const DEFAULT_SYNC_CONFIG = {
  sourceMode: "music", // "music" | "folder" | "videos"
  selectedFolderId: "",
  selectedFolderName: "",
  autoSyncOnOpen: true,
  autoDownloadNew: true,
  backgroundSyncEnabled: false,
  backgroundIntervalMinutes: 15,
  outputFormat: "mp3", // "mp3" | "wav"
  maxItemsPerSync: 30,
  account: {
    loggedIn: false,
    nickname: "",
    avatarUrl: "",
    secUid: ""
  },
  syncedKeys: {},
  folders: [],
  lastSyncAt: "",
  lastSyncSummary: "",
  lastError: "",
  needsVerification: false
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeDomain(domain) {
  if (typeof domain !== "string") return "";
  return domain.trim().toLowerCase().replace(/^\.+/, "");
}

function isDouyinCookieDomain(domain) {
  const normalized = normalizeDomain(domain);
  return (
    normalized === "douyin.com" ||
    normalized.endsWith(".douyin.com") ||
    normalized === "iesdouyin.com" ||
    normalized.endsWith(".iesdouyin.com")
  );
}

function isAllowedDouyinNavigationUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_DOUYIN_NAVIGATION_DOMAINS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

function isCookieExpired(cookie, nowSeconds) {
  if (!cookie || typeof cookie !== "object") return true;
  if (cookie.expirationDate === undefined || cookie.expirationDate === null) return false;
  const expiresAt = Number(cookie.expirationDate);
  if (!Number.isFinite(expiresAt)) return false;
  return expiresAt <= nowSeconds;
}

function hasDouyinAuthCookies(cookies, options = {}) {
  const nowSeconds = typeof options.nowSeconds === "number" && Number.isFinite(options.nowSeconds)
    ? options.nowSeconds
    : Date.now() / 1000;
  if (!Array.isArray(cookies)) return false;
  const names = new Set();
  for (const cookie of cookies) {
    if (!cookie || typeof cookie !== "object") continue;
    const name = typeof cookie.name === "string" ? cookie.name.trim() : "";
    const value = typeof cookie.value === "string" ? cookie.value.trim() : "";
    if (!name || !value || value === '""') continue;
    if (!isDouyinCookieDomain(cookie.domain)) continue;
    if (isCookieExpired(cookie, nowSeconds)) continue;
    names.add(name);
  }
  const hasSession = names.has("sessionid") || names.has("sessionid_ss") || names.has("sid_tt");
  const hasUid = names.has("uid_tt") || names.has("uid_tt_ss") || names.has("sid_guard");
  return hasSession && (hasUid || names.has("passport_csrf_token") || names.has("LOGIN_STATUS"));
}

function normalizeUrlList(obj) {
  if (!obj) return [];
  if (typeof obj === "string") return obj.trim() ? [obj.trim()] : [];
  const rawList = Array.isArray(obj.url_list)
    ? obj.url_list
    : Array.isArray(obj.urlList)
      ? obj.urlList
      : typeof obj.uri === "string" && obj.uri.startsWith("http")
        ? [obj.uri]
        : [];
  const urls = [];
  for (const item of rawList) {
    const text = typeof item === "string" ? item.trim() : "";
    if (text && /^https?:\/\//i.test(text) && !urls.includes(text)) {
      urls.push(text);
    }
  }
  return urls;
}

function normalizeCoverUrl(obj) {
  const urls = normalizeUrlList(obj);
  if (urls.length > 0) return urls[0];
  if (typeof obj === "string" && obj.trim()) {
    return obj.trim().startsWith("//") ? `https:${obj.trim()}` : obj.trim();
  }
  return "";
}

function normalizeDurationSeconds(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  // Douyin music.duration is usually in seconds, while video.duration is in ms.
  if (num > 3600) {
    return Math.round((num / 1000) * 100) / 100;
  }
  return Math.round(num * 100) / 100;
}

function normalizeDouyinMusicEntry(rawMusic, options = {}) {
  if (!rawMusic || typeof rawMusic !== "object") return null;
  const music = rawMusic.music_info && typeof rawMusic.music_info === "object"
    ? rawMusic.music_info
    : rawMusic;

  const musicId = String(music.id_str ?? music.id ?? music.mid ?? "").trim();
  if (!musicId) return null;

  const playUrls = normalizeUrlList(music.play_url || music.playUrl);
  if (playUrls.length === 0) return null;

  const title = String(music.title ?? music.name ?? "").trim() || `抖音配乐 ${musicId}`;
  const author = String(music.author ?? music.owner_nickname ?? music.author_name ?? "").trim() || "抖音音乐人";
  const coverUrl = normalizeCoverUrl(
    music.cover_medium || music.cover_thumb || music.cover_large || music.cover_hd || music.coverUrl
  );
  const durationSeconds = normalizeDurationSeconds(music.duration ?? music.shoot_duration ?? 0);
  const sourceKind = options.sourceKind || "music";
  const sourceLabel = options.sourceLabel || "抖音·收藏音乐";

  return {
    key: `douyin:music:${musicId}`,
    musicId,
    title,
    author,
    durationSeconds,
    coverUrl,
    playUrl: playUrls[0],
    backupUrls: playUrls.slice(1, 4),
    sourceKind,
    sourceLabel,
    awemeId: options.awemeId ? String(options.awemeId) : "",
    awemeDesc: options.awemeDesc ? String(options.awemeDesc).slice(0, 120) : ""
  };
}

function normalizeDouyinAwemeAudioEntry(aweme, options = {}) {
  if (!aweme || typeof aweme !== "object") return null;
  const awemeId = String(aweme.aweme_id ?? aweme.awemeId ?? "").trim();
  const awemeDesc = String(aweme.desc ?? "").trim();
  const sourceKind = options.sourceKind || "videos";
  const sourceLabel = options.sourceLabel || "抖音·收藏视频";

  // 1. Prefer the track's dedicated music stream (cleaner, full BGM, smaller)
  if (aweme.music && typeof aweme.music === "object") {
    const fromMusic = normalizeDouyinMusicEntry(aweme.music, {
      sourceKind,
      sourceLabel,
      awemeId,
      awemeDesc
    });
    if (fromMusic) {
      return fromMusic;
    }
  }

  // 2. Fallback to extracting audio from the bookmarked video's media stream
  const videoUrls = normalizeUrlList(aweme.video?.play_addr || aweme.video?.download_addr);
  if (!awemeId || videoUrls.length === 0) return null;
  const author = String(aweme.author?.nickname ?? "").trim() || "抖音创作者";
  const title = awemeDesc.replace(/#[^\s#]+/g, "").trim().slice(0, 48) || `${author} 的作品配乐`;
  const coverUrl = normalizeCoverUrl(aweme.video?.cover || aweme.video?.origin_cover);
  const durationSeconds = normalizeDurationSeconds(aweme.duration ?? aweme.video?.duration ?? 0);

  return {
    key: `douyin:aweme:${awemeId}`,
    musicId: awemeId,
    title,
    author,
    durationSeconds,
    coverUrl,
    playUrl: videoUrls[0],
    backupUrls: videoUrls.slice(1, 3),
    sourceKind,
    sourceLabel,
    awemeId,
    awemeDesc: awemeDesc.slice(0, 120)
  };
}

function normalizeDouyinFolders(rawList) {
  if (!Array.isArray(rawList)) return [];
  const folders = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.collects_id_str ?? item.collects_id ?? item.id ?? "").trim();
    if (!id) continue;
    folders.push({
      id,
      name: String(item.collects_name ?? item.name ?? `收藏夹 ${id}`).trim(),
      totalCount: Math.max(0, Number(item.total_number ?? item.total_count ?? 0) || 0),
      coverUrl: normalizeCoverUrl(item.cover || item.cover_url)
    });
  }
  return folders;
}

function sanitizeSyncConfig(raw) {
  const merged = { ...clone(DEFAULT_SYNC_CONFIG), ...(raw && typeof raw === "object" ? raw : {}) };
  merged.sourceMode = ["music", "folder", "videos"].includes(merged.sourceMode) ? merged.sourceMode : "music";
  merged.selectedFolderId = typeof merged.selectedFolderId === "string" ? merged.selectedFolderId.trim() : "";
  merged.selectedFolderName = typeof merged.selectedFolderName === "string" ? merged.selectedFolderName.trim() : "";
  merged.autoSyncOnOpen = Boolean(merged.autoSyncOnOpen);
  merged.autoDownloadNew = Boolean(merged.autoDownloadNew);
  merged.backgroundSyncEnabled = Boolean(merged.backgroundSyncEnabled);
  const interval = Number(merged.backgroundIntervalMinutes);
  merged.backgroundIntervalMinutes = [15, 30, 60].includes(interval) ? interval : 15;
  merged.outputFormat = merged.outputFormat === "wav" ? "wav" : "mp3";
  const maxItems = Number(merged.maxItemsPerSync);
  merged.maxItemsPerSync = Number.isFinite(maxItems) ? Math.max(5, Math.min(100, Math.trunc(maxItems))) : 30;
  merged.account = {
    loggedIn: Boolean(merged.account?.loggedIn),
    nickname: typeof merged.account?.nickname === "string" ? merged.account.nickname : "",
    avatarUrl: typeof merged.account?.avatarUrl === "string" ? merged.account.avatarUrl : "",
    secUid: typeof merged.account?.secUid === "string" ? merged.account.secUid : ""
  };
  merged.syncedKeys = merged.syncedKeys && typeof merged.syncedKeys === "object" && !Array.isArray(merged.syncedKeys)
    ? merged.syncedKeys
    : {};
  merged.folders = Array.isArray(merged.folders) ? merged.folders : [];
  merged.lastSyncAt = typeof merged.lastSyncAt === "string" ? merged.lastSyncAt : "";
  merged.lastSyncSummary = typeof merged.lastSyncSummary === "string" ? merged.lastSyncSummary : "";
  merged.lastError = typeof merged.lastError === "string" ? merged.lastError : "";
  merged.needsVerification = Boolean(merged.needsVerification);
  return merged;
}

function isHttpOrHttpsUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  return /^https?:\/\//i.test(rawUrl.trim());
}

function attachExternalProtocolBlocker(win, { allowAllowedPopups = false, webSession = null } = {}) {
  const wc = win?.webContents;
  if (webSession && typeof webSession.setPermissionRequestHandler === "function") {
    try {
      webSession.setPermissionRequestHandler((_wc, permission, callback) => {
        if (permission === "openExternal") {
          callback(false);
          return;
        }
        callback(false);
      });
    } catch {
      // ignore if session mock does not support permission handler
    }
  }
  if (!wc) return;
  if (typeof wc.setWindowOpenHandler === "function") {
    wc.setWindowOpenHandler(({ url }) => {
      if (allowAllowedPopups && isAllowedDouyinNavigationUrl(url) && typeof win.loadURL === "function") {
        Promise.resolve(win.loadURL(url)).catch(() => {});
      }
      return { action: "deny" };
    });
  }
  if (typeof wc.on === "function") {
    const blockNonHttp = (event, maybeUrl) => {
      // Electron passes (event, url) for will-navigate/will-redirect, and
      // (details) with details.url for will-frame-navigate in Electron 31+.
      const targetUrl = typeof maybeUrl === "string" ? maybeUrl : event?.url;
      if (
        typeof targetUrl === "string" &&
        targetUrl.trim() &&
        !isHttpOrHttpsUrl(targetUrl) &&
        !/^(?:about:blank|blob:|data:)/i.test(targetUrl.trim())
      ) {
        if (typeof event?.preventDefault === "function") {
          event.preventDefault();
        }
      }
    };
    wc.on("will-navigate", blockNonHttp);
    wc.on("will-frame-navigate", blockNonHttp);
    wc.on("will-redirect", blockNonHttp);
  }
}

function destroyWindowSafely(win) {
  if (!win || typeof win !== "object") return;
  try {
    if (typeof win.isDestroyed === "function" && win.isDestroyed()) return;
    if (typeof win.destroy === "function") win.destroy();
    else if (typeof win.close === "function") win.close();
  } catch {
    // ignore
  }
}

function removeCookieListener(cookiesApi, listener) {
  if (!cookiesApi || typeof cookiesApi !== "object" || !listener) return;
  if (typeof cookiesApi.removeListener === "function") {
    cookiesApi.removeListener("changed", listener);
  } else if (typeof cookiesApi.off === "function") {
    cookiesApi.off("changed", listener);
  }
}

function buildInPageFetchScript(options) {
  const payload = JSON.stringify({
    sourceMode: options.sourceMode || "music",
    folderId: options.folderId || "",
    maxItems: options.maxItems || 30,
    includeFolders: Boolean(options.includeFolders)
  });

  return `(async () => {
    const cfg = ${payload};
    const common = "device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1&version_code=190500&version_name=19.5.0&cookie_enabled=true";
    const href = String(location.href || "");
    const title = String(document.title || "");
    if (/verifycenter|captcha|baxia/i.test(href) || /验证|安全中心/.test(title)) {
      return { ok: false, needsVerification: true, error: "抖音页面触发安全验证，请点击「打开抖音窗口」手动完成验证。" };
    }

    async function callJson(url, method = "GET", formBody = null) {
      try {
        const init = {
          method,
          credentials: "include",
          headers: { "Accept": "application/json, text/plain, */*" }
        };
        if (method === "POST" && formBody) {
          init.headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
          init.body = formBody;
        }
        const resp = await fetch(url, init);
        const text = await resp.text();
        if (!text || !text.trim()) {
          return { ok: false, status: resp.status, empty: true, data: null };
        }
        try {
          return { ok: resp.ok, status: resp.status, empty: false, data: JSON.parse(text) };
        } catch {
          return { ok: false, status: resp.status, empty: false, rawSnippet: text.slice(0, 120), data: null };
        }
      } catch (err) {
        return { ok: false, status: 0, error: String(err && err.message || err), data: null };
      }
    }

    // 1. Fetch current logged-in profile
    let profile = null;
    const profResp = await callJson("/aweme/v1/web/user/profile/self/?" + common, "GET");
    if (profResp.data && profResp.data.user && (profResp.data.user.uid || profResp.data.user.sec_uid || profResp.data.user.nickname)) {
      const u = profResp.data.user;
      profile = {
        nickname: String(u.nickname || ""),
        avatarUrl: (u.avatar_thumb && u.avatar_thumb.url_list && u.avatar_thumb.url_list[0]) || "",
        secUid: String(u.sec_uid || "")
      };
    } else if (profResp.data && (profResp.data.status_code === 8 || profResp.data.status_code === 2151)) {
      return { ok: false, needsLogin: true, error: "抖音登录状态已过期，请重新登录抖音账号。" };
    }

    // 2. Optionally fetch custom collection folders
    let folders = [];
    if (cfg.includeFolders || cfg.sourceMode === "folder") {
      const fr = await callJson("/aweme/v1/web/collects/list/?" + common + "&cursor=0&count=30", "GET");
      if (fr.data && Array.isArray(fr.data.collects_list)) {
        folders = fr.data.collects_list;
      }
    }

    // 3. Fetch collected music / folder videos / collected videos (paginated up to maxItems)
    const rawItems = [];
    let cursor = 0;
    let pages = 0;
    const maxPages = Math.max(1, Math.min(5, Math.ceil(cfg.maxItems / 18)));
    let apiError = "";
    let emptyResponseCount = 0;

    while (pages < maxPages && rawItems.length < cfg.maxItems) {
      pages += 1;
      let res = null;
      if (cfg.sourceMode === "music") {
        res = await callJson("/aweme/v1/web/music/listcollection/?" + common + "&cursor=" + cursor + "&count=20", "GET");
        if (!res.data) {
          res = await callJson("/aweme/v1/web/music/listcollection/?" + common, "POST", "cursor=" + cursor + "&count=20");
        }
      } else if (cfg.sourceMode === "folder" && cfg.folderId) {
        const fid = encodeURIComponent(cfg.folderId);
        res = await callJson("/aweme/v1/web/collects/video/list/?" + common + "&collects_id=" + fid + "&cursor=" + cursor + "&count=20", "GET");
      } else {
        res = await callJson("/aweme/v1/web/aweme/listcollection/?" + common + "&cursor=" + cursor + "&count=20", "POST", "cursor=" + cursor + "&count=20");
        if (!res.data) {
          res = await callJson("/aweme/v1/web/aweme/listcollection/?" + common + "&cursor=" + cursor + "&count=20", "GET");
        }
      }

      if (!res || !res.data) {
        if (res && res.empty) emptyResponseCount += 1;
        else apiError = (res && res.error) || "抖音接口返回为空";
        break;
      }
      const d = res.data;
      if (d.status_code && Number(d.status_code) !== 0) {
        if (Number(d.status_code) === 8 || Number(d.status_code) === 2151) {
          return { ok: false, needsLogin: true, error: "抖音登录态已失效，请重新登录。" };
        }
        apiError = d.status_msg || ("抖音接口返回状态码 " + d.status_code);
        break;
      }

      const batch = cfg.sourceMode === "music"
        ? (Array.isArray(d.mc_list) ? d.mc_list : Array.isArray(d.music_list) ? d.music_list : [])
        : (Array.isArray(d.aweme_list) ? d.aweme_list : []);

      for (const item of batch) {
        rawItems.push(item);
        if (rawItems.length >= cfg.maxItems) break;
      }

      const nextCursor = d.cursor ?? d.max_cursor ?? 0;
      const hasMore = Boolean(d.has_more) && batch.length > 0 && String(nextCursor) !== String(cursor);
      if (!hasMore) break;
      cursor = nextCursor;
    }

    if (rawItems.length === 0 && emptyResponseCount > 0) {
      return {
        ok: false,
        needsVerification: true,
        profile,
        folders,
        error: "抖音返回空响应（可能触发临时安全验证），请点击「打开抖音窗口」确认账号状态或完成滑块验证。"
      };
    }

    return {
      ok: true,
      profile,
      folders,
      rawItems,
      apiError
    };
  })()`;
}

class DouyinBgmService {
  constructor(dependencies = {}) {
    this.BrowserWindow = dependencies.BrowserWindow || null;
    this.session = dependencies.session || null;
    this.getParentWindow = dependencies.getParentWindow || (() => null);
    this.requestLocalApiJson = dependencies.requestLocalApiJson || null;
    this.getApiBase = dependencies.getApiBase || (() => "http://127.0.0.1:8765");
    this.fs = dependencies.fs || fs;
    this.configFilePath = dependencies.configFilePath || path.join(process.cwd(), "data", "config", DOUYIN_CONFIG_FILE_NAME);
    this.now = dependencies.now || (() => Date.now());
    this.setIntervalImpl = dependencies.setInterval || setInterval;
    this.clearIntervalImpl = dependencies.clearInterval || clearInterval;
    this.setTimeoutImpl = dependencies.setTimeout || setTimeout;
    this.clearTimeoutImpl = dependencies.clearTimeout || clearTimeout;
    this.fetchCollectionsImpl = dependencies.fetchCollectionsImpl || null;

    this.stateListeners = new Set();
    this.config = this.loadConfig();
    this.tracks = [];
    this.syncing = false;
    this.downloading = false;
    this.downloadProgress = null; // { current, total, title }
    this.bgTimer = null;
  }

  getPartitionSession() {
    if (!this.session || typeof this.session.fromPartition !== "function") {
      throw new Error("Electron session is not available");
    }
    return this.session.fromPartition(DOUYIN_PERSIST_PARTITION);
  }

  loadConfig() {
    try {
      if (!this.fs.existsSync(this.configFilePath)) {
        return clone(DEFAULT_SYNC_CONFIG);
      }
      const parsed = JSON.parse(this.fs.readFileSync(this.configFilePath, "utf-8"));
      return sanitizeSyncConfig(parsed);
    } catch {
      return clone(DEFAULT_SYNC_CONFIG);
    }
  }

  saveConfig() {
    try {
      this.fs.mkdirSync(path.dirname(this.configFilePath), { recursive: true });
      const tmp = `${this.configFilePath}.tmp`;
      this.fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), "utf-8");
      this.fs.renameSync(tmp, this.configFilePath);
    } catch {
      // Non-fatal persistence error
    }
  }

  onStateChanged(listener) {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  emitState(extra = {}) {
    const snapshot = this.getPublicState();
    for (const listener of this.stateListeners) {
      try {
        listener(snapshot, extra);
      } catch {
        // ignore listener failure
      }
    }
  }

  getPublicState() {
    const tracksWithStatus = this.tracks.map((track) => {
      const synced = this.config.syncedKeys[track.key] || null;
      return {
        ...track,
        syncedClipId: synced ? synced.clipId : null,
        syncedAt: synced ? synced.syncedAt : null
      };
    });
    return {
      account: clone(this.config.account),
      settings: {
        sourceMode: this.config.sourceMode,
        selectedFolderId: this.config.selectedFolderId,
        selectedFolderName: this.config.selectedFolderName,
        autoSyncOnOpen: this.config.autoSyncOnOpen,
        autoDownloadNew: this.config.autoDownloadNew,
        backgroundSyncEnabled: this.config.backgroundSyncEnabled,
        backgroundIntervalMinutes: this.config.backgroundIntervalMinutes,
        outputFormat: this.config.outputFormat,
        maxItemsPerSync: this.config.maxItemsPerSync
      },
      folders: clone(this.config.folders),
      tracks: tracksWithStatus,
      syncedCount: Object.keys(this.config.syncedKeys).length,
      syncing: this.syncing,
      downloading: this.downloading,
      downloadProgress: this.downloadProgress ? { ...this.downloadProgress } : null,
      lastSyncAt: this.config.lastSyncAt,
      lastSyncSummary: this.config.lastSyncSummary,
      lastError: this.config.lastError,
      needsVerification: this.config.needsVerification
    };
  }

  async checkPersistentLoginStatus() {
    try {
      const webSession = this.getPartitionSession();
      const cookies = await webSession.cookies.get({});
      const loggedIn = hasDouyinAuthCookies(cookies, { nowSeconds: this.now() / 1000 });
      if (this.config.account.loggedIn !== loggedIn) {
        this.config.account.loggedIn = loggedIn;
        if (!loggedIn) {
          this.config.account.nickname = "";
          this.config.account.avatarUrl = "";
          this.config.account.secUid = "";
        }
        this.saveConfig();
        this.emitState();
      }
      this.refreshBackgroundScheduler();
      return this.getPublicState();
    } catch {
      return this.getPublicState();
    }
  }

  updateSettings(patch = {}) {
    if (!patch || typeof patch !== "object") {
      return this.getPublicState();
    }
    const next = sanitizeSyncConfig({
      ...this.config,
      ...patch,
      account: this.config.account,
      syncedKeys: this.config.syncedKeys,
      folders: this.config.folders
    });
    this.config = next;
    this.saveConfig();
    this.refreshBackgroundScheduler();
    this.emitState();
    return this.getPublicState();
  }

  refreshBackgroundScheduler() {
    if (this.bgTimer !== null) {
      this.clearIntervalImpl(this.bgTimer);
      this.bgTimer = null;
    }
    if (
      this.config.backgroundSyncEnabled &&
      this.config.account.loggedIn &&
      !this.config.needsVerification
    ) {
      const intervalMs = Math.max(5, this.config.backgroundIntervalMinutes) * 60 * 1000;
      this.bgTimer = this.setIntervalImpl(() => {
        if (!this.syncing && !this.downloading && this.config.account.loggedIn && !this.config.needsVerification) {
          void this.syncNow({ trigger: "background" });
        }
      }, intervalMs);
    }
  }

  dispose() {
    if (this.bgTimer !== null) {
      this.clearIntervalImpl(this.bgTimer);
      this.bgTimer = null;
    }
  }

  async openLoginWindow(options = {}) {
    if (typeof this.BrowserWindow !== "function") {
      return { status: "error", message: "桌面窗口不可用。" };
    }
    const isVerifyMode = Boolean(options.verifyOnly);
    const webSession = this.getPartitionSession();
    const parentWindow = this.getParentWindow();
    const winOptions = {
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      title: isVerifyMode ? DOUYIN_VERIFY_TITLE : DOUYIN_LOGIN_TITLE,
      autoHideMenuBar: true,
      show: true,
      resizable: true,
      minimizable: true,
      maximizable: true,
      webPreferences: {
        partition: DOUYIN_PERSIST_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    };
    if (parentWindow && (typeof parentWindow.isDestroyed !== "function" || !parentWindow.isDestroyed())) {
      winOptions.parent = parentWindow;
    }

    const loginWindow = new this.BrowserWindow(winOptions);
    if (typeof loginWindow.setMenuBarVisibility === "function") {
      try { loginWindow.setMenuBarVisibility(false); } catch {}
    }
    attachExternalProtocolBlocker(loginWindow, { allowAllowedPopups: true, webSession });

    const result = await new Promise((resolve) => {
      let settled = false;
      let settleTimer = null;
      let pollTimer = null;
      let timeoutTimer = null;

      const finish = (payload) => {
        if (settled) return;
        settled = true;
        if (settleTimer !== null) this.clearTimeoutImpl(settleTimer);
        if (pollTimer !== null) this.clearIntervalImpl(pollTimer);
        if (timeoutTimer !== null) this.clearTimeoutImpl(timeoutTimer);
        removeCookieListener(webSession.cookies, onCookieChanged);
        destroyWindowSafely(loginWindow);
        resolve(payload);
      };

      const checkAuth = async () => {
        if (settled || isVerifyMode) return;
        try {
          const cookies = await webSession.cookies.get({});
          if (hasDouyinAuthCookies(cookies, { nowSeconds: this.now() / 1000 })) {
            if (settleTimer === null) {
              settleTimer = this.setTimeoutImpl(async () => {
                settleTimer = null;
                if (settled) return;
                let profile = null;
                try {
                  profile = await loginWindow.webContents.executeJavaScript(`(async () => {
                    try {
                      const r = await fetch("/aweme/v1/web/user/profile/self/?device_platform=webapp&aid=6383&channel=channel_pc_web", { credentials: "include" });
                      const d = await r.json();
                      if (d && d.user) {
                        return {
                          nickname: String(d.user.nickname || ""),
                          avatarUrl: (d.user.avatar_thumb && d.user.avatar_thumb.url_list && d.user.avatar_thumb.url_list[0]) || "",
                          secUid: String(d.user.sec_uid || "")
                        };
                      }
                    } catch {}
                    return null;
                  })()`);
                } catch {}
                finish({ status: "confirmed", profile });
              }, options.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS);
            }
          }
        } catch {
          // ignore transient errors
        }
      };

      const onCookieChanged = (_event, cookie, _cause, removed) => {
        if (settled || removed || isVerifyMode) return;
        if (cookie && isDouyinCookieDomain(cookie.domain)) {
          void checkAuth();
        }
      };

      if (!isVerifyMode && webSession.cookies && typeof webSession.cookies.on === "function") {
        webSession.cookies.on("changed", onCookieChanged);
      }

      if (typeof loginWindow.on === "function") {
        loginWindow.on("closed", async () => {
          if (isVerifyMode) {
            let loggedIn = false;
            try {
              const cookies = await webSession.cookies.get({});
              loggedIn = hasDouyinAuthCookies(cookies, { nowSeconds: this.now() / 1000 });
            } catch {}
            finish({ status: loggedIn ? "verified" : "cancelled" });
          } else {
            finish({ status: "cancelled" });
          }
        });
      }

      if (!isVerifyMode) {
        pollTimer = this.setIntervalImpl(() => {
          void checkAuth();
        }, options.pollIntervalMs ?? DEFAULT_LOGIN_POLL_MS);
        timeoutTimer = this.setTimeoutImpl(() => {
          finish({ status: "timeout" });
        }, options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS);
      }

      Promise.resolve(loginWindow.loadURL(options.loginUrl || DOUYIN_HOME_URL)).catch((err) => {
        finish({ status: "error", message: err instanceof Error ? err.message : "无法打开抖音登录页面。" });
      });
    });

    if (result.status === "confirmed" || result.status === "verified") {
      this.config.account.loggedIn = true;
      if (result.profile?.nickname) {
        this.config.account.nickname = result.profile.nickname;
        this.config.account.avatarUrl = result.profile.avatarUrl || "";
        this.config.account.secUid = result.profile.secUid || "";
      } else if (!this.config.account.nickname) {
        this.config.account.nickname = "抖音用户";
      }
      this.config.needsVerification = false;
      this.config.lastError = "";
      this.saveConfig();
      this.refreshBackgroundScheduler();
      this.emitState();
    }

    return {
      status: result.status,
      message: result.message,
      state: this.getPublicState()
    };
  }

  async logout() {
    try {
      const webSession = this.getPartitionSession();
      for (const method of ["clearStorageData", "clearCache", "clearAuthCache"]) {
        if (typeof webSession[method] === "function") {
          await Promise.resolve(webSession[method]()).catch(() => {});
        }
      }
    } catch {
      // ignore
    }
    this.config.account = { loggedIn: false, nickname: "", avatarUrl: "", secUid: "" };
    this.config.folders = [];
    this.config.needsVerification = false;
    this.config.lastError = "";
    this.tracks = [];
    this.saveConfig();
    this.refreshBackgroundScheduler();
    this.emitState();
    return this.getPublicState();
  }

  async fetchCollectionsInHiddenWindow(options = {}) {
    if (this.fetchCollectionsImpl) {
      return this.fetchCollectionsImpl(options);
    }
    if (typeof this.BrowserWindow !== "function") {
      throw new Error("Electron BrowserWindow 不可用。");
    }

    const webSession = this.session && typeof this.session.fromPartition === "function"
      ? this.getPartitionSession()
      : null;
    const hiddenWindow = new this.BrowserWindow({
      width: 1200,
      height: 800,
      show: false,
      webPreferences: {
        partition: DOUYIN_PERSIST_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    });
    attachExternalProtocolBlocker(hiddenWindow, { allowAllowedPopups: false, webSession });
    if (hiddenWindow.webContents && typeof hiddenWindow.webContents.setAudioMuted === "function") {
      try { hiddenWindow.webContents.setAudioMuted(true); } catch {}
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    try {
      await Promise.race([
        hiddenWindow.loadURL(DOUYIN_HOME_URL),
        new Promise((_, reject) =>
          this.setTimeoutImpl(() => reject(new Error("加载抖音收藏页面超时，请检查网络连接。")), timeoutMs)
        )
      ]);
      // Allow Douyin's bdms/webmssdk signing script to initialize before calling in-page fetch
      await new Promise((r) => this.setTimeoutImpl(r, 2400));

      const script = buildInPageFetchScript(options);
      const rawResult = await Promise.race([
        hiddenWindow.webContents.executeJavaScript(script, true),
        new Promise((_, reject) =>
          this.setTimeoutImpl(() => reject(new Error("读取抖音收藏列表超时。")), timeoutMs)
        )
      ]);
      return rawResult;
    } finally {
      destroyWindowSafely(hiddenWindow);
    }
  }

  async reconcileSyncedKeysWithBackend() {
    if (!this.requestLocalApiJson) return;
    try {
      const resp = await this.requestLocalApiJson(this.getApiBase(), "/v1/bgm");
      if (!resp.ok || !Array.isArray(resp.data?.clips)) return;
      const bySource = new Map();
      const liveIds = new Set();
      for (const clip of resp.data.clips) {
        if (!clip?.id) continue;
        liveIds.add(clip.id);
        if (typeof clip.source_name === "string" && clip.source_name.startsWith("douyin:")) {
          bySource.set(clip.source_name, {
            clipId: clip.id,
            title: clip.name || "",
            syncedAt: clip.created_at || ""
          });
        }
      }
      // Remove stale records if user deleted clip from local library, and hydrate existing clips
      const nextMap = {};
      for (const [key, entry] of Object.entries(this.config.syncedKeys)) {
        if (entry?.clipId && liveIds.has(entry.clipId)) {
          nextMap[key] = entry;
        }
      }
      for (const [key, entry] of bySource.entries()) {
        nextMap[key] = entry;
      }
      this.config.syncedKeys = nextMap;
    } catch {
      // ignore if backend momentarily busy
    }
  }

  async importTrackToBackend(track, options = {}) {
    if (!this.requestLocalApiJson) {
      throw new Error("本地 API 客户端不可用。");
    }
    const saveToLibrary = options.saveToLibrary !== false;
    const outputFormat = options.outputFormat || this.config.outputFormat || "mp3";
    const resp = await this.requestLocalApiJson(this.getApiBase(), "/v1/bgm/import-url", {
      method: "POST",
      body: {
        url: track.playUrl,
        backup_urls: track.backupUrls || [],
        title: track.title,
        artist: track.author,
        source_key: track.key,
        source_label: track.sourceLabel,
        referer: "https://www.douyin.com/",
        output_format: outputFormat,
        save_to_library: saveToLibrary,
        dedupe_by_source: saveToLibrary
      }
    });
    if (!resp.ok) {
      throw new Error(resp.data?.detail || `下载抖音音频失败（HTTP ${resp.status}）`);
    }
    const imported = resp.data;
    if (saveToLibrary && imported?.saved_clip?.id) {
      this.config.syncedKeys[track.key] = {
        clipId: imported.saved_clip.id,
        title: imported.saved_clip.name,
        syncedAt: imported.saved_clip.created_at || new Date(this.now()).toISOString()
      };
      this.saveConfig();
    }
    return imported;
  }

  async downloadTrackByKey(trackKey, options = {}) {
    const track = this.tracks.find((item) => item.key === trackKey);
    if (!track) {
      throw new Error("未在当前抖音收藏列表中找到该曲目，请先刷新同步。");
    }
    const imported = await this.importTrackToBackend(track, options);
    this.emitState({ addedClips: imported?.saved_clip ? [imported.saved_clip] : [] });
    return { imported, state: this.getPublicState() };
  }

  async downloadAllNewTracks(options = {}) {
    if (this.downloading) {
      return { downloaded: [], failed: [], state: this.getPublicState() };
    }
    await this.reconcileSyncedKeysWithBackend();
    const pending = this.tracks.filter((track) => !this.config.syncedKeys[track.key]);
    if (pending.length === 0) {
      return { downloaded: [], failed: [], state: this.getPublicState() };
    }

    this.downloading = true;
    const downloaded = [];
    const failed = [];
    this.emitState();
    try {
      for (let i = 0; i < pending.length; i += 1) {
        const track = pending[i];
        this.downloadProgress = { current: i + 1, total: pending.length, title: track.title };
        this.emitState();
        try {
          const imported = await this.importTrackToBackend(track, {
            saveToLibrary: true,
            outputFormat: options.outputFormat || this.config.outputFormat
          });
          if (imported?.saved_clip) {
            downloaded.push(imported.saved_clip);
          }
        } catch (err) {
          failed.push({
            key: track.key,
            title: track.title,
            error: err instanceof Error ? err.message : "下载失败"
          });
        }
      }
    } finally {
      this.downloading = false;
      this.downloadProgress = null;
      this.saveConfig();
      this.emitState({ addedClips: downloaded });
    }
    return { downloaded, failed, state: this.getPublicState() };
  }

  async syncNow(options = {}) {
    if (this.syncing) {
      return { ok: true, skipped: true, state: this.getPublicState() };
    }
    await this.checkPersistentLoginStatus();
    if (!this.config.account.loggedIn) {
      this.config.lastError = "请先登录抖音账号后再同步收藏音乐。";
      this.emitState();
      return { ok: false, error: this.config.lastError, state: this.getPublicState() };
    }

    this.syncing = true;
    this.config.lastError = "";
    this.emitState();

    let addedClips = [];
    try {
      await this.reconcileSyncedKeysWithBackend();
      const raw = await this.fetchCollectionsInHiddenWindow({
        sourceMode: this.config.sourceMode,
        folderId: this.config.selectedFolderId,
        maxItems: this.config.maxItemsPerSync,
        includeFolders: true
      });

      if (raw?.profile?.nickname) {
        this.config.account.nickname = raw.profile.nickname;
        this.config.account.avatarUrl = raw.profile.avatarUrl || this.config.account.avatarUrl;
        this.config.account.secUid = raw.profile.secUid || this.config.account.secUid;
      }

      if (Array.isArray(raw?.folders)) {
        const folders = normalizeDouyinFolders(raw.folders);
        this.config.folders = folders;
        if (this.config.sourceMode === "folder" && !this.config.selectedFolderId && folders.length > 0) {
          this.config.selectedFolderId = folders[0].id;
          this.config.selectedFolderName = folders[0].name;
        }
      }

      if (!raw || raw.ok === false) {
        if (raw?.needsLogin) {
          this.config.account.loggedIn = false;
          this.config.needsVerification = false;
        } else if (raw?.needsVerification) {
          this.config.needsVerification = true;
        }
        this.config.lastError = raw?.error || "同步抖音收藏失败，请稍后重试。";
        this.saveConfig();
        this.refreshBackgroundScheduler();
        return { ok: false, error: this.config.lastError, state: this.getPublicState() };
      }

      this.config.needsVerification = false;
      const sourceLabel = this.config.sourceMode === "music"
        ? "抖音·收藏音乐"
        : this.config.sourceMode === "folder"
          ? `抖音·收藏夹「${this.config.selectedFolderName || "已选"}」`
          : "抖音·收藏视频";

      const seen = new Set();
      const normalized = [];
      for (const item of Array.isArray(raw.rawItems) ? raw.rawItems : []) {
        const entry = this.config.sourceMode === "music"
          ? normalizeDouyinMusicEntry(item, { sourceKind: "music", sourceLabel })
          : normalizeDouyinAwemeAudioEntry(item, { sourceKind: this.config.sourceMode, sourceLabel });
        if (entry && !seen.has(entry.key)) {
          seen.add(entry.key);
          normalized.push(entry);
        }
      }
      this.tracks = normalized;
      this.config.lastSyncAt = new Date(this.now()).toISOString();

      const pendingCount = normalized.filter((t) => !this.config.syncedKeys[t.key]).length;
      if (this.config.autoDownloadNew && options.autoDownload !== false && pendingCount > 0) {
        this.syncing = false; // Hand off to downloading phase cleanly
        const dlRes = await this.downloadAllNewTracks({ outputFormat: this.config.outputFormat });
        addedClips = dlRes.downloaded;
        this.config.lastSyncSummary = dlRes.failed.length > 0
          ? `读取 ${normalized.length} 首，自动入库 ${addedClips.length} 首，${dlRes.failed.length} 首失败`
          : `读取 ${normalized.length} 首，新增自动入库 ${addedClips.length} 首`;
      } else {
        this.config.lastSyncSummary = pendingCount > 0
          ? `读取 ${normalized.length} 首，其中 ${pendingCount} 首待下载`
          : `读取 ${normalized.length} 首，均已同步到本地配乐库`;
      }

      if (raw.apiError && normalized.length === 0) {
        this.config.lastError = raw.apiError;
      }
      this.saveConfig();
      return { ok: true, addedClips, state: this.getPublicState() };
    } catch (err) {
      this.config.lastError = err instanceof Error ? err.message : "同步抖音收藏时发生异常。";
      this.saveConfig();
      return { ok: false, error: this.config.lastError, state: this.getPublicState() };
    } finally {
      this.syncing = false;
      this.emitState({ addedClips });
    }
  }
}

module.exports = {
  DOUYIN_CONFIG_FILE_NAME,
  DOUYIN_HOME_URL,
  DOUYIN_PERSIST_PARTITION,
  DouyinBgmService,
  attachExternalProtocolBlocker,
  hasDouyinAuthCookies,
  isAllowedDouyinNavigationUrl,
  isDouyinCookieDomain,
  isHttpOrHttpsUrl,
  normalizeDouyinAwemeAudioEntry,
  normalizeDouyinFolders,
  normalizeDouyinMusicEntry,
  sanitizeSyncConfig
};
