const childProcess = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { URL } = require("node:url");

const QR_BOOTSTRAP_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate";
const QR_POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll";
const BILIBILI_VIDEO_VIEW_URL = "https://api.bilibili.com/x/web-interface/view";
const BILIBILI_VIDEO_PLAY_URL = "https://api.bilibili.com/x/player/playurl";
const BILIBILI_BANGUMI_SEASON_URL = "https://api.bilibili.com/pgc/view/web/season";
const BILIBILI_BANGUMI_PLAY_URL = "https://api.bilibili.com/pgc/player/web/playurl";
// Start at 1080P instead of 4K.  Requesting 4K first can make Bilibili
// downgrade a regular logged-in account straight to 720P, even when 1080P is
// otherwise available.  The returned quality list still exposes 4K and above
// whenever the current video/account is entitled to them.
const DEFAULT_STREAM_QN = 80;
const DEFAULT_FNVAL = 4048;
const BILIBILI_MEDIA_REFERER = "https://www.bilibili.com/";
const BILIBILI_MEDIA_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SESSION_FILE_NAME = "bilibili-sampler-session.json";
const HISTORY_FILE_NAME = "bilibili-sampler-history.json";
const HISTORY_VERSION = 1;
const MAX_HISTORY_ENTRIES = 80;
const TASK_ROOT_DIRECTORY_NAME = "bilibili-sampler";
const TASKS_DIRECTORY_NAME = "tasks";
const SOURCE_AUDIO_FILE_NAME = "source.audio";
const SOURCE_VIDEO_FILE_NAME = "source.video";
const DEFAULT_SAMPLE_RATE = 24000;
const DEFAULT_CHANNELS = 1;
const OUTPUT_TITLE_MAX_LENGTH = 48;

const BILIBILI_VIDEO_REGEX = /\/video\/(BV[0-9A-Za-z]+)/i;
const BILIBILI_BARE_BVID_REGEX = /\b(BV[0-9A-Za-z]{10})\b/i;
const BILIBILI_BANGUMI_EP_REGEX = /\/bangumi\/play\/(ep\d+)/i;
const BILIBILI_BANGUMI_SS_REGEX = /\/bangumi\/play\/(ss\d+)/i;
const BILIBILI_URL_EXTRACT_REGEX = /(https?:\/\/[^\s"'<>]+)/i;
const BILIBILI_SHORT_HOSTS = new Set(["b23.tv", "bili2233.cn"]);
const LOCAL_AUDIO_EXTENSIONS = new Set([".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus"]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeText(value) {
  const text = String(value ?? "").trim();
  return text ? text : null;
}

function normalizePositiveInteger(value, fallback) {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numberValue)) {
    return fallback;
  }
  const normalized = Math.trunc(numberValue);
  return normalized > 0 ? normalized : fallback;
}

function normalizePositiveNumber(value) {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numberValue) || numberValue <= 0) {
    return null;
  }
  return Math.trunc(numberValue);
}

function normalizeSeconds(value) {
  if (value === null || typeof value === "undefined" || value === "") {
    return null;
  }
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) {
    return null;
  }
  return numberValue;
}

function extractCandidateUrlText(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) {
    return null;
  }
  const urlMatch = trimmed.match(BILIBILI_URL_EXTRACT_REGEX);
  if (urlMatch?.[1]) {
    return urlMatch[1].replace(/[),.;!?，。；！？】》」』]+$/u, "");
  }
  return trimmed;
}

function parseBilibiliHost(rawInput) {
  const candidate = extractCandidateUrlText(rawInput);
  if (!candidate) {
    return null;
  }

  const withProtocol = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
  try {
    return new URL(withProtocol);
  } catch {
    return null;
  }
}

function isRealBilibiliHost(hostname) {
  return hostname === "bilibili.com" || hostname.endsWith(".bilibili.com");
}

function isShortBilibiliHost(hostname) {
  const lowered = String(hostname ?? "").toLowerCase();
  return BILIBILI_SHORT_HOSTS.has(lowered);
}

function extractShortBilibiliUrl(rawInput) {
  const url = parseBilibiliHost(rawInput);
  if (!url || !isShortBilibiliHost(url.hostname)) {
    return null;
  }
  return url.toString();
}

function createPageItem(page, title) {
  const normalizedPage = normalizePositiveInteger(page, 1);
  return {
    id: `page:${normalizedPage}`,
    kind: "page",
    title: normalizeText(title) ?? `P${normalizedPage}`,
    page: normalizedPage
  };
}

function createEpisodeItem(epId, title) {
  const normalizedEpId = normalizeText(epId);
  if (!normalizedEpId) {
    throw new Error("Episode item requires epId");
  }
  return {
    id: `episode:${normalizedEpId}`,
    kind: "episode",
    title: normalizeText(title) ?? `EP ${normalizedEpId}`,
    epId: normalizedEpId
  };
}

function createSeasonItem(seasonId, title) {
  const normalizedSeasonId = normalizeText(seasonId);
  if (!normalizedSeasonId) {
    throw new Error("Season item requires seasonId");
  }
  return {
    id: `season:${normalizedSeasonId}`,
    kind: "season",
    title: normalizeText(title) ?? `SS ${normalizedSeasonId}`,
    seasonId: normalizedSeasonId
  };
}

function parseBilibiliLink(input) {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) {
    return null;
  }

  const url = parseBilibiliHost(trimmed);
  if (url && isRealBilibiliHost(url.hostname)) {
    const videoMatch = url.pathname.match(BILIBILI_VIDEO_REGEX);
    if (videoMatch?.[1]) {
      const page = normalizePositiveInteger(url.searchParams.get("p"), 1);
      return {
        kind: "video",
        bvid: videoMatch[1],
        page,
        title: null,
        coverUrl: null,
        items: [createPageItem(page)],
        selectedItemId: `page:${page}`
      };
    }

    const episodeMatch = url.pathname.match(BILIBILI_BANGUMI_EP_REGEX);
    if (episodeMatch?.[1]) {
      return {
        kind: "episode",
        epId: episodeMatch[1],
        title: null,
        coverUrl: null,
        items: [createEpisodeItem(episodeMatch[1])],
        selectedItemId: `episode:${episodeMatch[1]}`
      };
    }

    const seasonMatch = url.pathname.match(BILIBILI_BANGUMI_SS_REGEX);
    if (seasonMatch?.[1]) {
      return {
        kind: "season",
        seasonId: seasonMatch[1],
        title: null,
        coverUrl: null,
        items: [createSeasonItem(seasonMatch[1])],
        selectedItemId: `season:${seasonMatch[1]}`
      };
    }

    return null;
  }

  // Accept a bare BV id (e.g. pasted from a Bilibili page or share snippet),
  // while still rejecting arbitrary non-Bilibili URLs.
  if (!/^https?:\/\//i.test(trimmed) && !/[./]/.test(trimmed)) {
    const bvidMatch = trimmed.match(BILIBILI_BARE_BVID_REGEX);
    if (bvidMatch?.[1]) {
      return {
        kind: "video",
        bvid: bvidMatch[1],
        page: 1,
        title: null,
        coverUrl: null,
        items: [createPageItem(1)],
        selectedItemId: "page:1"
      };
    }
  }

  return null;
}

function createDefaultBilibiliSamplerState() {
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

function resolvePollStatus(payload) {
  const status = String(payload?.status ?? "").trim().toLowerCase();
  const code = Number(payload?.code);
  if (status === "confirmed" || code === 0) {
    return "confirmed";
  }
  if (status === "pending" || code === 86101) {
    return "pending";
  }
  if (status === "scanned" || code === 86090) {
    return "scanned";
  }
  if (status === "expired" || code === 86038) {
    return "expired";
  }
  return "invalid";
}

function readSetCookieValues(response) {
  const headers = response?.headers;
  if (!headers) {
    return new Map();
  }

  const rawHeaders = typeof headers.getSetCookie === "function"
    ? headers.getSetCookie()
    : [headers.get?.("set-cookie")].filter(Boolean);
  const values = new Map();
  for (const rawHeader of rawHeaders) {
    const matcher = /\b(SESSDATA|bili_jct)=([^;,\s]+)/gi;
    for (const match of String(rawHeader ?? "").matchAll(matcher)) {
      values.set(match[1], match[2]);
    }
  }
  return values;
}

function normalizeConfirmedSession(payload, responseCookies = new Map()) {
  const loginSession = {
    isLoggedIn: true,
    nickname: normalizeText(payload?.user_info?.uname),
    avatarUrl: normalizeText(payload?.user_info?.face),
    expiresAt: normalizeText(payload?.expires_at)
  };

  const cookieEntries = Array.isArray(payload?.cookie_info?.cookies) ? payload.cookie_info.cookies : [];
  const cookieMap = new Map();
  for (const cookie of cookieEntries) {
    const name = normalizeText(cookie?.name);
    const value = normalizeText(cookie?.value);
    if (name && value) {
      cookieMap.set(name, value);
    }
  }

  // Bilibili's current QR poll API places the authenticated cookies in the
  // successful HTTP response headers.  Older variants included them in JSON,
  // so retain that fallback for compatibility.  The cookie values never leave
  // this main-process service.
  const sessData = responseCookies.get("SESSDATA") ?? normalizeText(payload?.sessdata) ?? cookieMap.get("SESSDATA") ?? null;
  const biliJct = responseCookies.get("bili_jct") ?? normalizeText(payload?.bili_jct) ?? cookieMap.get("bili_jct") ?? null;
  if (!sessData || !biliJct) {
    throw new Error("Bilibili confirmed login is missing auth cookies");
  }

  return {
    loginSession,
    auth: {
      sessData,
      biliJct,
      refreshToken: normalizeText(payload?.refresh_token)
    }
  };
}

function isValidLoginSession(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof value.isLoggedIn === "boolean" &&
      (typeof value.nickname === "string" || value.nickname === null) &&
      (typeof value.avatarUrl === "string" || value.avatarUrl === null) &&
      (typeof value.expiresAt === "string" || value.expiresAt === null)
  );
}

function isValidAuthSession(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof value.sessData === "string" &&
      value.sessData.trim() &&
      typeof value.biliJct === "string" &&
      value.biliJct.trim() &&
      (typeof value.refreshToken === "string" || value.refreshToken === null)
  );
}

function buildItemTitle(primary, secondary, fallback) {
  const parts = [normalizeText(primary), normalizeText(secondary)].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : fallback;
}

function parseNumericId(rawValue, prefix) {
  const normalized = normalizeText(rawValue);
  if (!normalized) {
    return null;
  }
  return normalized.startsWith(prefix) ? normalized.slice(prefix.length) || null : normalized;
}

function getExtensionFromUrl(url) {
  try {
    const extension = path.extname(new URL(url).pathname);
    return extension || ".bin";
  } catch {
    return ".bin";
  }
}

function sanitizeFileName(value) {
  return (normalizeText(value) ?? "bilibili-sample")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, OUTPUT_TITLE_MAX_LENGTH) || "bilibili-sample";
}

function formatOutputTimestamp(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function getResourceUrl(resource) {
  if (!resource) {
    return null;
  }
  const primary = normalizeText(resource.baseUrl ?? resource.base_url);
  if (primary) {
    return primary;
  }
  const backupList = Array.isArray(resource.backupUrl)
    ? resource.backupUrl
    : Array.isArray(resource.backup_url)
      ? resource.backup_url
      : [];
  for (const candidate of backupList) {
    const normalized = normalizeText(candidate);
    if (normalized) {
      return normalized;
    }
  }
  return null;
}

function summarizeFfmpegStderr(value) {
  const relevantLines = String(value ?? "")
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^ffmpeg version|^built with|^configuration:|^lib\w+/i.test(line));
  const summary = relevantLines
    .slice(-5)
    .join(" ")
    .replace(/(?:[A-Za-z]:)?[\\/][^\s'\"]+/g, "<local-file>")
    .slice(0, 1200);
  return summary || null;
}

function readWavMetadata(pathToWav, fsImpl = fs) {
  const buffer = fsImpl.readFileSync(pathToWav);
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < 44 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return {
      sampleRate: DEFAULT_SAMPLE_RATE,
      durationSeconds: 0
    };
  }
  let channels = 0;
  let sampleRate = DEFAULT_SAMPLE_RATE;
  let byteRate = 0;
  let bitsPerSample = 0;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    if (chunkId === "fmt " && chunkDataStart + 16 <= buffer.length) {
      channels = buffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = buffer.readUInt32LE(chunkDataStart + 4) || DEFAULT_SAMPLE_RATE;
      byteRate = buffer.readUInt32LE(chunkDataStart + 8);
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14);
    } else if (chunkId === "data") {
      dataSize = Math.min(chunkSize, Math.max(0, buffer.length - chunkDataStart));
      break;
    }
    // RIFF chunks are word-aligned (padded with 1 byte when chunkSize is odd).
    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }
  const bytesPerSecond = byteRate > 0 ? byteRate : sampleRate * channels * (bitsPerSample / 8);
  return {
    sampleRate,
    durationSeconds: bytesPerSecond > 0 ? dataSize / bytesPerSecond : 0
  };
}

class BilibiliSamplerService {
  constructor(dependencies = {}) {
    this.app = dependencies.app ?? {
      getPath(name) {
        if (name === "userData") {
          return path.join(process.cwd(), "data", "userData");
        }
        if (name === "downloads") {
          return path.join(process.cwd(), "data", "downloads");
        }
        return process.cwd();
      }
    };
    this.fs = dependencies.fs ?? fs;
    this.fetchImpl = dependencies.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    this.now = dependencies.now ?? (() => Date.now());
    this.createHistoryId = dependencies.createHistoryId ?? randomUUID;
    this.defaultOutputDirectory = dependencies.defaultOutputDirectory ?? null;
    this.userDataRoot = dependencies.userDataRoot ?? this.app.getPath("userData");
    this.downloadBinaryImpl = dependencies.downloadBinary ?? ((input) => this.downloadBinary(input));
    this.runFfmpegImpl = dependencies.runFfmpeg ?? ((input) => this.runFfmpeg(input));
    this.mergeFfmpegImpl = dependencies.mergeFfmpeg ?? ((input) => this.mergeFfmpeg(input));
    this.getFfmpegPathImpl = dependencies.getFfmpegPath ?? (() => process.env.OPEN_TTS_FFMPEG_PATH || "ffmpeg");
    this.readWavMetadataImpl = dependencies.readWavMetadata ?? ((filePath) => readWavMetadata(filePath, this.fs));
    this.stateListeners = new Set();
    this.state = createDefaultBilibiliSamplerState();
    this.authSession = null;
    this.pendingAuthCode = null;
    this.itemPlaybackTargets = new Map();
    this.playPayloads = new Map();
    this.activeExtractTask = null;
  }

  getState() {
    return clone(this.state);
  }

  onStateChanged(listener) {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  loadSession() {
    try {
      const sessionPath = this.getSessionPath();
      if (!this.fs.existsSync(sessionPath)) {
        return { success: true, data: this.getState().loginSession };
      }
      const record = JSON.parse(this.fs.readFileSync(sessionPath, "utf-8"));
      if (!isValidLoginSession(record.loginSession) || !isValidAuthSession(record.auth)) {
        this.clearPersistedSession();
        this.authSession = null;
        this.updateState({
          loginSession: createDefaultBilibiliSamplerState().loginSession,
          error: "Stored Bilibili session is invalid"
        });
        return { success: false, error: "Stored Bilibili session is invalid" };
      }
      this.authSession = record.auth;
      this.updateState({
        loginSession: record.loginSession,
        error: null
      });
      return { success: true, data: record.loginSession };
    } catch (error) {
      this.clearPersistedSession();
      this.authSession = null;
      const message = this.toErrorMessage(error);
      this.updateState({
        loginSession: createDefaultBilibiliSamplerState().loginSession,
        error: message
      });
      return { success: false, error: message };
    }
  }

  async bootstrapQrLogin() {
    try {
      const payload = await this.fetchJson(QR_BOOTSTRAP_URL, { includeAuth: false, allowNonZeroCode: false });
      const qrUrl = normalizeText(payload?.data?.url);
      const authCode = normalizeText(payload?.data?.qrcode_key);
      if (!qrUrl || !authCode) {
        throw new Error("Bilibili QR bootstrap response is missing url or qrcode_key");
      }
      this.pendingAuthCode = authCode;
      this.updateState({ error: null });
      return { success: true, data: { qrUrl, authCode } };
    } catch (error) {
      const message = this.toErrorMessage(error);
      this.updateState({ error: message });
      return { success: false, error: message };
    }
  }

  async pollLogin() {
    if (!this.pendingAuthCode) {
      return { success: false, error: "QR login has not been initialized" };
    }
    try {
      const { payload, responseCookies } = await this.fetchJson(
        `${QR_POLL_URL}?qrcode_key=${encodeURIComponent(this.pendingAuthCode)}`,
        { includeAuth: false, allowNonZeroCode: true, captureResponseCookies: true }
      );
      const pollData = payload?.data ?? {};
      const status = resolvePollStatus(pollData);
      if (status === "pending" || status === "scanned") {
        this.updateState({ error: null });
        return { success: true, data: { status } };
      }
      if (status === "expired") {
        this.pendingAuthCode = null;
        this.clearPersistedSession();
        this.authSession = null;
        this.updateState({
          loginSession: createDefaultBilibiliSamplerState().loginSession,
          error: "QR login expired"
        });
        return { success: false, error: "QR login expired" };
      }
      if (status === "confirmed") {
        const confirmedSession = normalizeConfirmedSession(pollData, responseCookies);
        await this.persistSession(confirmedSession);
        this.pendingAuthCode = null;
        this.authSession = confirmedSession.auth;
        this.updateState({
          loginSession: confirmedSession.loginSession,
          error: null
        });
        return { success: true, data: { status, loginSession: confirmedSession.loginSession } };
      }
      throw new Error("Bilibili login status was invalid");
    } catch (error) {
      const message = this.toErrorMessage(error);
      this.updateState({ error: message });
      return { success: false, error: message };
    }
  }

  async logout() {
    try {
      this.pendingAuthCode = null;
      this.clearPersistedSession();
      this.authSession = null;
      this.updateState({
        loginSession: createDefaultBilibiliSamplerState().loginSession,
        error: null
      });
      return { success: true };
    } catch (error) {
      const message = this.toErrorMessage(error);
      this.updateState({ error: message });
      return { success: false, error: message };
    }
  }

  async resolveShortLink(shortUrl) {
    if (!this.fetchImpl) {
      throw new Error("Fetch is not available");
    }
    const response = await this.fetchImpl(shortUrl, {
      method: "GET",
      redirect: "follow",
      headers: this.getMediaRequestHeaders()
    });
    const resolvedUrl = normalizeText(response?.url) || normalizeText(response?.headers?.get?.("location"));
    if (!resolvedUrl) {
      throw new Error("无法解析 b23.tv 短链接目标地址");
    }
    return resolvedUrl;
  }

  async parseLink(request) {
    let rawUrl = request?.url;
    let parsedInput = parseBilibiliLink(rawUrl);
    if (!parsedInput) {
      const shortUrl = extractShortBilibiliUrl(rawUrl);
      if (shortUrl) {
        this.itemPlaybackTargets.clear();
        this.playPayloads.clear();
        this.updateState({ taskStage: "parsing", error: null });
        try {
          rawUrl = await this.resolveShortLink(shortUrl);
          parsedInput = parseBilibiliLink(rawUrl);
        } catch (error) {
          const message = this.toErrorMessage(error);
          this.updateState({
            parsedLink: null,
            selection: { itemId: null, qn: null },
            audioOptionSummary: null,
            taskStage: "failed",
            error: message
          });
          return { success: false, error: message };
        }
      }
    }
    if (!parsedInput) {
      this.itemPlaybackTargets.clear();
      this.playPayloads.clear();
      this.updateState({
        parsedLink: null,
        selection: { itemId: null, qn: null },
        audioOptionSummary: null,
        taskStage: "failed",
        error: "Unsupported Bilibili link"
      });
      return { success: false, error: "Unsupported Bilibili link" };
    }
    this.itemPlaybackTargets.clear();
    this.playPayloads.clear();
    this.updateState({ taskStage: "parsing", error: null });

    try {
      const parsedLink =
        parsedInput.kind === "video"
          ? await this.loadVideoMetadata(parsedInput)
          : await this.loadBangumiMetadata(parsedInput);
      this.updateState({
        parsedLink,
        selection: { itemId: parsedLink.selectedItemId, qn: null },
        audioOptionSummary: null,
        taskStage: "idle",
        error: null
      });
      return { success: true, data: parsedLink };
    } catch (error) {
      const message = this.toErrorMessage(error);
      this.updateState({
        parsedLink: null,
        selection: { itemId: null, qn: null },
        audioOptionSummary: null,
        taskStage: "failed",
        error: message
      });
      return { success: false, error: message };
    }
  }

  async loadAudioOptions(request) {
    if (!this.state.parsedLink) {
      return { success: false, error: "Parse a Bilibili link before loading audio options" };
    }
    if (this.state.parsedLink.kind !== request.kind) {
      return { success: false, error: "Selected item does not match the parsed link type" };
    }
    if (!this.state.parsedLink.items.some((item) => item.id === request.itemId)) {
      return { success: false, error: "Selected item was not found" };
    }

    const requestedQn = normalizePositiveNumber(request?.qn) ?? DEFAULT_STREAM_QN;
    this.updateState({
      taskStage: "loading-audio-options",
      selection: { itemId: request.itemId, qn: null },
      error: null
    });

    try {
      const playPayload = await this.loadPlayInfo(this.state.parsedLink, request.itemId, requestedQn);
      this.playPayloads.set(request.itemId, playPayload);
      const summary = this.buildAudioSummary(playPayload);
      const selectedVideo = this.describeSelectedVideo(playPayload, requestedQn);
      const data = {
        itemId: request.itemId,
        qnOptions: this.normalizeQnOptions(playPayload, selectedVideo?.qn ?? requestedQn),
        summary,
        selectedVideo
      };
      this.updateState({
        audioOptionSummary: summary,
        selection: { itemId: request.itemId, qn: selectedVideo?.qn ?? null },
        taskStage: "idle",
        error: null
      });
      return { success: true, data };
    } catch (error) {
      const message = this.toErrorMessage(error);
      this.updateState({
        audioOptionSummary: null,
        taskStage: "failed",
        error: message
      });
      return { success: false, error: message };
    }
  }

  async extractSample(request = {}) {
    const startSeconds = normalizeSeconds(request.startSeconds);
    const endSeconds = normalizeSeconds(request.endSeconds);
    if (startSeconds !== null && startSeconds < 0) {
      return { success: false, error: "Start time must be greater than or equal to zero" };
    }
    if (endSeconds !== null && endSeconds <= (startSeconds ?? 0)) {
      return { success: false, error: "End time must be greater than start time" };
    }
    if (!this.state.parsedLink || !this.state.selection.itemId) {
      return { success: false, error: "Load Bilibili audio options before extracting a sample" };
    }

    const selectedItemId = this.state.selection.itemId;
    const playPayload = this.playPayloads.get(selectedItemId);
    if (!playPayload) {
      return { success: false, error: "Selected item is missing loaded audio options" };
    }

    const audioUrl = this.resolveAudioUrl(playPayload);
    if (!audioUrl) {
      return { success: false, error: "Selected item does not have an audio stream" };
    }

    const ffmpegPath = this.getFfmpegPathImpl();
    if (!ffmpegPath) {
      return { success: false, error: "FFmpeg is not available" };
    }

    const controller = new AbortController();
    const tempDirectory = this.getTaskDirectory();
    const outputDirectory = request.outputDirectory || this.defaultOutputDirectory || this.app.getPath("downloads");
    const sampleBaseName = this.createPublishedBaseName(outputDirectory, request.sampleName || this.getDefaultSampleName(), ".wav");
    const sourceExtension = getExtensionFromUrl(audioUrl);
    const sourceTempPath = path.join(tempDirectory, `${SOURCE_AUDIO_FILE_NAME}${sourceExtension}`);
    const outputPath = path.join(outputDirectory, `${sampleBaseName}.wav`);
    const sourceOutputPath = path.join(this.userDataRoot, "sources", `${sampleBaseName}.source${sourceExtension}`);

    this.activeExtractTask = { controller, tempDirectory };
    this.fs.mkdirSync(tempDirectory, { recursive: true });
    this.fs.mkdirSync(outputDirectory, { recursive: true });
    this.fs.mkdirSync(path.dirname(sourceOutputPath), { recursive: true });

    try {
      this.updateState({ taskStage: "downloading-audio", downloadProgress: this.emptyDownloadProgress(), error: null });
      await this.downloadBinaryImpl({
        url: audioUrl,
        destinationPath: sourceTempPath,
        signal: controller.signal,
        headers: this.getMediaRequestHeaders(),
        onProgress: this.createDownloadProgressReporter("downloading-audio")
      });
      this.completeDownloadProgress("downloading-audio");

      this.updateState({ taskStage: "converting", error: null });
      this.removeExistingFileIfPresent(outputPath);
      await this.runFfmpegImpl({
        ffmpegPath,
        inputPath: sourceTempPath,
        outputPath,
        startSeconds,
        endSeconds,
        sampleRate: DEFAULT_SAMPLE_RATE,
        channels: DEFAULT_CHANNELS
      });

      this.assertOutputFile(outputPath);
      this.removeExistingFileIfPresent(sourceOutputPath);
      this.moveFile(sourceTempPath, sourceOutputPath);
      await this.cleanupTaskDirectory(tempDirectory);

      const metadata = this.readWavMetadataImpl(outputPath);
      if (!metadata.durationSeconds || metadata.durationSeconds <= 0) {
        throw new Error("Extracted audio is empty");
      }
      const selectedItem = this.getSelectedItem();
      this.updateState({ taskStage: "completed", error: null });
      return {
        success: true,
        data: {
          audioPath: outputPath,
          sourceAudioPath: sourceOutputPath,
          durationSeconds: metadata.durationSeconds,
          sampleRate: metadata.sampleRate,
          title: this.state.parsedLink.title,
          itemTitle: selectedItem?.title ?? null
        }
      };
    } catch (error) {
      const cancelled = controller.signal.aborted || this.isAbortError(error);
      if (cancelled) {
        await this.cleanupTaskDirectory(tempDirectory);
        this.updateState({ taskStage: "cancelled", error: null });
        return { success: false, error: "Extraction cancelled" };
      }
      const message = this.toErrorMessage(error);
      await this.cleanupTaskDirectory(tempDirectory);
      this.updateState({ taskStage: "failed", error: message });
      return { success: false, error: message };
    } finally {
      this.activeExtractTask = null;
    }
  }

  async extractLocalSample(request = {}) {
    const inputPath = typeof request.inputPath === "string" ? request.inputPath.trim() : "";
    const startSeconds = normalizeSeconds(request.startSeconds);
    const endSeconds = normalizeSeconds(request.endSeconds);
    if (!inputPath || !this.fs.existsSync(inputPath)) {
      return { success: false, error: "本地视频文件已不存在，无法提取片段" };
    }
    if (startSeconds === null || startSeconds < 0 || endSeconds === null || endSeconds <= startSeconds) {
      return { success: false, error: "请先选择一个有效的片段范围" };
    }
    const ffmpegPath = this.getFfmpegPathImpl();
    if (!ffmpegPath) {
      return { success: false, error: "未找到 FFmpeg，无法提取本地音频" };
    }

    const outputDirectory = request.outputDirectory || this.defaultOutputDirectory || this.app.getPath("downloads");
    const sampleBaseName = this.createPublishedBaseName(outputDirectory, request.sampleName || this.getDefaultSampleName(), ".wav");
    const outputPath = this.prepareLocalSampleOutputPath(outputDirectory, sampleBaseName);
    const preserveStereo = Boolean(request.preserveStereo);
    const channels = preserveStereo ? 2 : DEFAULT_CHANNELS;
    const sampleRate = normalizePositiveInteger(request.sampleRate, DEFAULT_SAMPLE_RATE);
    this.fs.mkdirSync(outputDirectory, { recursive: true });

    try {
      this.updateState({ taskStage: "converting", error: null });
      await this.runFfmpegImpl({
        ffmpegPath,
        inputPath,
        outputPath,
        startSeconds,
        endSeconds,
        sampleRate,
        channels
      });
      this.assertOutputFile(outputPath);
      const metadata = this.readWavMetadataImpl(outputPath);
      if (!metadata.durationSeconds || metadata.durationSeconds <= 0) {
        throw new Error("提取出的音频为空");
      }
      this.updateState({ taskStage: "completed", error: null });
      return {
        success: true,
        data: {
          audioPath: outputPath,
          durationSeconds: metadata.durationSeconds,
          sampleRate: metadata.sampleRate
        }
      };
    } catch (error) {
      const message = this.toErrorMessage(error);
      this.updateState({ taskStage: "failed", error: message });
      return { success: false, error: message };
    }
  }

  async downloadVideo(request = {}) {
    if (!this.state.parsedLink || !this.state.selection.itemId) {
      return { success: false, error: "Load Bilibili stream options before downloading video" };
    }
    if (this.activeExtractTask) {
      return { success: false, error: "A Bilibili task is already in progress" };
    }

    const selectedItemId = this.state.selection.itemId;
    const playPayload = this.playPayloads.get(selectedItemId);
    if (!playPayload) {
      return { success: false, error: "Selected item is missing loaded stream options" };
    }
    const selectedVideo = this.describeSelectedVideo(playPayload, this.state.selection.qn ?? DEFAULT_STREAM_QN);
    const videoUrl = this.resolveVideoUrl(playPayload);
    const audioUrl = this.resolveAudioUrl(playPayload);
    if (!videoUrl || !audioUrl) {
      return { success: false, error: "Selected item does not have both video and audio streams" };
    }

    const ffmpegPath = this.getFfmpegPathImpl();
    if (!ffmpegPath) {
      return { success: false, error: "FFmpeg is not available" };
    }

    const controller = new AbortController();
    const tempDirectory = this.getTaskDirectory();
    const outputDirectory = request.outputDirectory || this.app.getPath("downloads");
    const outputBaseName = this.createPublishedBaseName(outputDirectory, request.fileName || this.getDefaultSampleName(), ".mp4");
    const videoTempPath = path.join(tempDirectory, `${SOURCE_VIDEO_FILE_NAME}${getExtensionFromUrl(videoUrl)}`);
    const audioTempPath = path.join(tempDirectory, `${SOURCE_AUDIO_FILE_NAME}${getExtensionFromUrl(audioUrl)}`);
    let outputPath = path.join(outputDirectory, `${outputBaseName}.mp4`);

    this.activeExtractTask = { controller, tempDirectory };
    this.fs.mkdirSync(tempDirectory, { recursive: true });
    this.fs.mkdirSync(outputDirectory, { recursive: true });

    try {
      this.updateState({ taskStage: "downloading-video", downloadProgress: this.emptyDownloadProgress(), error: null });
      await this.downloadBinaryImpl({
        url: videoUrl,
        destinationPath: videoTempPath,
        signal: controller.signal,
        headers: this.getMediaRequestHeaders(),
        onProgress: this.createDownloadProgressReporter("downloading-video")
      });
      this.completeDownloadProgress("downloading-video");

      this.updateState({ taskStage: "downloading-audio", downloadProgress: this.emptyDownloadProgress(), error: null });
      await this.downloadBinaryImpl({
        url: audioUrl,
        destinationPath: audioTempPath,
        signal: controller.signal,
        headers: this.getMediaRequestHeaders(),
        onProgress: this.createDownloadProgressReporter("downloading-audio")
      });
      this.completeDownloadProgress("downloading-audio");

      this.updateState({ taskStage: "merging", downloadProgress: this.emptyDownloadProgress(), error: null });
      outputPath = this.prepareVideoOutputPath(outputDirectory, outputBaseName);
      await this.mergeFfmpegImpl({
        ffmpegPath,
        videoPath: videoTempPath,
        audioPath: audioTempPath,
        outputPath
      });
      this.assertOutputFile(outputPath);
      await this.recordVideoHistory({
        videoPath: outputPath,
        title: this.state.parsedLink?.title ?? null,
        itemTitle: this.getSelectedItem()?.title ?? null,
        videoQuality: selectedVideo
      });
      await this.cleanupTaskDirectory(tempDirectory);

      const selectedItem = this.getSelectedItem();
      this.updateState({ taskStage: "completed", error: null });
      return {
        success: true,
        data: {
          videoPath: outputPath,
          title: this.state.parsedLink.title,
          itemTitle: selectedItem?.title ?? null,
          videoQuality: selectedVideo
        }
      };
    } catch (error) {
      const cancelled = controller.signal.aborted || this.isAbortError(error);
      await this.cleanupTaskDirectory(tempDirectory);
      if (cancelled) {
        this.updateState({ taskStage: "cancelled", error: null });
        return { success: false, error: "Video download cancelled" };
      }
      const message = this.toErrorMessage(error);
      this.updateState({ taskStage: "failed", error: message });
      return { success: false, error: message };
    } finally {
      this.activeExtractTask = null;
    }
  }

  cancelExtract() {
    if (!this.activeExtractTask) {
      return { success: false, error: "No Bilibili extraction is in progress" };
    }
    this.activeExtractTask.controller.abort();
    return { success: true };
  }

  async loadVideoMetadata(parsedInput) {
    const url = new URL(BILIBILI_VIDEO_VIEW_URL);
    url.searchParams.set("bvid", parsedInput.bvid);
    const payload = await this.fetchJson(url.toString(), { headers: this.getMediaRequestHeaders() });
    const data = payload?.data ?? payload;
    const pages = Array.isArray(data?.pages) ? data.pages : [];
    const requestedPage = parsedInput.page ?? 1;
    const items = pages.length > 0
      ? pages.map((pageEntry) => {
          const item = createPageItem(pageEntry?.page, pageEntry?.part);
          this.itemPlaybackTargets.set(item.id, {
            cid: normalizePositiveNumber(pageEntry?.cid),
            page: item.page
          });
          return item;
        })
      : parsedInput.items.map((item) => {
          this.itemPlaybackTargets.set(item.id, { cid: null, page: item.page });
          return item;
        });
    const selected = items.find((item) => item.page === requestedPage) ?? items[0];
    return {
      kind: "video",
      bvid: parsedInput.bvid,
      page: selected?.page ?? requestedPage,
      title: normalizeText(data?.title),
      coverUrl: normalizeText(data?.pic),
      items,
      selectedItemId: selected?.id ?? `page:${requestedPage}`
    };
  }

  async loadBangumiMetadata(parsedInput) {
    const url = new URL(BILIBILI_BANGUMI_SEASON_URL);
    const selectedEpisodeId = parsedInput.kind === "episode" ? parseNumericId(parsedInput.epId, "ep") : null;
    const selectedSeasonId = parsedInput.kind === "season" ? parseNumericId(parsedInput.seasonId, "ss") : null;
    if (selectedEpisodeId) {
      url.searchParams.set("ep_id", selectedEpisodeId);
    } else if (selectedSeasonId) {
      url.searchParams.set("season_id", selectedSeasonId);
    }

    const payload = await this.fetchJson(url.toString());
    const data = payload?.result ?? payload?.data ?? payload;
    const episodes = Array.isArray(data?.episodes) ? data.episodes : [];
    const episodeItems = episodes.map((episode) => {
      const epId = `ep${episode?.id}`;
      const item = createEpisodeItem(epId, buildItemTitle(episode?.title, episode?.long_title, `EP ${epId}`));
      this.itemPlaybackTargets.set(item.id, {
        cid: normalizePositiveNumber(episode?.cid),
        epId
      });
      return item;
    });

    if (episodeItems.length > 0) {
      const requestedId = parsedInput.kind === "episode" ? `episode:${parsedInput.epId}` : null;
      const selected = episodeItems.find((item) => item.id === requestedId) ?? episodeItems[0];
      return {
        kind: "episode",
        epId: selected.epId,
        title: normalizeText(data?.season_title) ?? normalizeText(data?.title),
        coverUrl: normalizeText(data?.cover),
        items: episodeItems,
        selectedItemId: selected.id
      };
    }

    if (parsedInput.kind === "episode") {
      const item = createEpisodeItem(parsedInput.epId);
      this.itemPlaybackTargets.set(item.id, { cid: null, epId: parsedInput.epId });
      return {
        ...parsedInput,
        items: [item],
        selectedItemId: item.id
      };
    }

    const item = createSeasonItem(parsedInput.seasonId);
    this.itemPlaybackTargets.set(item.id, { cid: null, seasonId: parsedInput.seasonId });
    return {
      ...parsedInput,
      items: [item],
      selectedItemId: item.id
    };
  }

  async loadPlayInfo(parsedLink, itemId, requestedQn = DEFAULT_STREAM_QN) {
    const target = this.itemPlaybackTargets.get(itemId);
    if (!target?.cid) {
      throw new Error("Selected item is missing playback metadata");
    }
    const url = new URL(parsedLink.kind === "video" ? BILIBILI_VIDEO_PLAY_URL : BILIBILI_BANGUMI_PLAY_URL);
    if (parsedLink.kind === "video") {
      url.searchParams.set("bvid", parsedLink.bvid);
    } else {
      const epId = parseNumericId(target.epId ?? parsedLink.epId, "ep");
      if (epId) {
        url.searchParams.set("ep_id", epId);
      } else {
        const seasonId = parseNumericId(target.seasonId ?? parsedLink.seasonId, "ss");
        if (!seasonId) {
          throw new Error("Selected item is missing season metadata");
        }
        url.searchParams.set("season_id", seasonId);
      }
    }
    url.searchParams.set("cid", String(target.cid));
    url.searchParams.set("fnval", String(DEFAULT_FNVAL));
    url.searchParams.set("qn", String(normalizePositiveNumber(requestedQn) ?? DEFAULT_STREAM_QN));
    url.searchParams.set("fourk", "1");
    const payload = await this.fetchJson(url.toString(), { headers: this.getMediaRequestHeaders() });
    return payload?.result ?? payload?.data ?? payload;
  }

  normalizeQnOptions(playPayload, selectedQn = null) {
    const qualityList = Array.isArray(playPayload?.accept_quality) ? playPayload.accept_quality : [];
    const descriptions = Array.isArray(playPayload?.accept_description) ? playPayload.accept_description : [];
    const seen = new Set();
    const options = [];
    qualityList.forEach((quality, index) => {
      const qn = normalizePositiveNumber(quality);
      if (!qn || seen.has(qn)) {
        return;
      }
      seen.add(qn);
      options.push({
        qn,
        label: normalizeText(descriptions[index]) ?? `${qn}P`,
        selected: qn === selectedQn,
        available: true
      });
    });
    if (selectedQn && !seen.has(selectedQn)) {
      options.unshift({
        qn: selectedQn,
        label: this.getQualityLabel(playPayload, selectedQn),
        selected: true,
        available: true
      });
    }
    return options;
  }

  getQualityLabel(playPayload, qn) {
    const qualities = Array.isArray(playPayload?.accept_quality) ? playPayload.accept_quality : [];
    const descriptions = Array.isArray(playPayload?.accept_description) ? playPayload.accept_description : [];
    const index = qualities.findIndex((quality) => normalizePositiveNumber(quality) === qn);
    return normalizeText(index >= 0 ? descriptions[index] : null) ?? `${qn}P`;
  }

  buildAudioSummary(playPayload) {
    const audioStreams = Array.isArray(playPayload?.dash?.audio) ? playPayload.dash.audio : [];
    const videoStreams = Array.isArray(playPayload?.dash?.video) ? playPayload.dash.video : [];
    const hasAudio = audioStreams.some((stream) => Boolean(getResourceUrl(stream)));
    const hasVideo = videoStreams.some((stream) => Boolean(getResourceUrl(stream)));
    return {
      hasAudio,
      hasVideo,
      disabledReason: hasAudio ? null : "当前条目没有可用音频流",
      videoDisabledReason: hasVideo ? null : "当前条目没有可用视频流"
    };
  }

  resolveAudioUrl(playPayload) {
    const audioStreams = Array.isArray(playPayload?.dash?.audio) ? playPayload.dash.audio : [];
    for (const stream of audioStreams) {
      const url = getResourceUrl(stream);
      if (url) {
        return url;
      }
    }
    return null;
  }

  resolveVideoUrl(playPayload) {
    return this.resolveVideoStream(playPayload)?.url ?? null;
  }

  resolveVideoStream(playPayload) {
    const videoStreams = Array.isArray(playPayload?.dash?.video) ? playPayload.dash.video : [];
    const actualQn = normalizePositiveNumber(playPayload?.quality);
    const candidates = videoStreams
      .filter((stream) => Boolean(getResourceUrl(stream)))
      .sort((left, right) => this.videoCodecRank(left) - this.videoCodecRank(right));
    if (candidates.length === 0) {
      return null;
    }
    const selected = candidates.find((stream) => normalizePositiveNumber(stream?.id) === actualQn) ?? candidates[0];
    return {
      stream: selected,
      url: getResourceUrl(selected),
      qn: actualQn ?? normalizePositiveNumber(selected?.id)
    };
  }

  videoCodecRank(stream) {
    const codec = String(stream?.codecs ?? "").toLowerCase();
    if (codec.includes("avc") || codec.includes("h264")) {
      return 0;
    }
    if (codec.includes("hev") || codec.includes("hvc")) {
      return 1;
    }
    if (codec.includes("av01") || codec.includes("av1")) {
      return 2;
    }
    return 3;
  }

  describeSelectedVideo(playPayload, requestedQn) {
    const resolved = this.resolveVideoStream(playPayload);
    if (!resolved?.stream || !resolved.qn) {
      return null;
    }
    const stream = resolved.stream;
    const codec = normalizeText(stream.codecs);
    return {
      qn: resolved.qn,
      label: this.getQualityLabel(playPayload, resolved.qn),
      width: normalizePositiveNumber(stream.width),
      height: normalizePositiveNumber(stream.height),
      codec: codec ? codec.toUpperCase() : null,
      requestedQn: normalizePositiveNumber(requestedQn) ?? DEFAULT_STREAM_QN,
      fellBack: resolved.qn !== (normalizePositiveNumber(requestedQn) ?? DEFAULT_STREAM_QN)
    };
  }

  async fetchJson(url, options = {}) {
    if (!this.fetchImpl) {
      throw new Error("Fetch is not available");
    }
    const response = await this.fetchImpl(url, {
      headers: {
        ...(options.includeAuth === false ? {} : this.getRequestHeaders()),
        ...(options.headers ?? {})
      }
    });
    if (response && response.ok === false) {
      throw new Error(`Bilibili request failed (HTTP ${response.status ?? "unknown"})`);
    }
    const payload = await response.json();
    const code = Number(payload?.code ?? 0);
    if (!options.allowNonZeroCode && Number.isFinite(code) && code !== 0) {
      throw new Error(normalizeText(payload?.message) ?? "Bilibili request failed");
    }
    if (options.captureResponseCookies) {
      return {
        payload,
        responseCookies: readSetCookieValues(response)
      };
    }
    return payload;
  }

  getRequestHeaders() {
    if (!this.authSession) {
      return {};
    }
    return {
      cookie: `SESSDATA=${this.authSession.sessData}; bili_jct=${this.authSession.biliJct}`
    };
  }

  getMediaRequestHeaders() {
    return {
      accept: "*/*",
      "accept-language": "zh-CN,zh;q=0.9",
      referer: BILIBILI_MEDIA_REFERER,
      "user-agent": BILIBILI_MEDIA_USER_AGENT,
      ...this.getRequestHeaders()
    };
  }

  getSessionPath() {
    return path.join(this.userDataRoot, SESSION_FILE_NAME);
  }

  getHistoryPath() {
    return path.join(this.userDataRoot, HISTORY_FILE_NAME);
  }

  readVideoHistory() {
    const historyPath = this.getHistoryPath();
    if (!this.fs.existsSync(historyPath)) {
      return [];
    }
    try {
      const parsed = JSON.parse(this.fs.readFileSync(historyPath, "utf-8"));
      const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
      return entries.filter((entry) => (
        entry &&
        typeof entry.id === "string" && entry.id.trim() &&
        typeof entry.videoPath === "string" && entry.videoPath.trim() &&
        typeof entry.downloadedAt === "string" && entry.downloadedAt.trim()
      ));
    } catch {
      return [];
    }
  }

  async writeVideoHistory(entries) {
    const historyPath = this.getHistoryPath();
    this.fs.mkdirSync(path.dirname(historyPath), { recursive: true });
    await this.fs.promises.writeFile(historyPath, JSON.stringify({
      version: HISTORY_VERSION,
      entries
    }, null, 2));
  }

  async recordVideoHistory(input) {
    const info = this.fs.statSync(input.videoPath);
    const ext = path.extname(input.videoPath).toLowerCase();
    const mediaKind = input.mediaKind ?? (LOCAL_AUDIO_EXTENSIONS.has(ext) ? "audio" : "video");
    const entry = {
      id: String(this.createHistoryId()),
      videoPath: input.videoPath,
      title: normalizeText(input.title),
      itemTitle: normalizeText(input.itemTitle),
      videoQuality: input.videoQuality ?? null,
      fileSizeBytes: info.size,
      downloadedAt: new Date(this.now()).toISOString(),
      ...(input.source ? { source: input.source } : {}),
      ...(mediaKind === "audio" ? { mediaKind } : {})
    };
    const entries = this.readVideoHistory().filter((item) => item.videoPath !== entry.videoPath);
    await this.writeVideoHistory([entry, ...entries].slice(0, MAX_HISTORY_ENTRIES));
    return clone(entry);
  }

  listVideoHistory() {
    return this.readVideoHistory().map((entry) => ({
      ...this.toPublicVideoHistoryEntry(entry),
      exists: this.fs.existsSync(entry.videoPath)
    }));
  }

  toPublicVideoHistoryEntry(entry) {
    const { videoPath: _videoPath, ...publicEntry } = clone(entry);
    return publicEntry;
  }

  getVideoHistoryEntry(historyId) {
    const normalizedId = String(historyId ?? "").trim();
    if (!normalizedId) {
      return null;
    }
    const entry = this.readVideoHistory().find((item) => item.id === normalizedId);
    return entry ? clone(entry) : null;
  }

  async removeVideoHistoryEntry(historyId) {
    const normalizedId = String(historyId ?? "").trim();
    if (!normalizedId) {
      return false;
    }
    const entries = this.readVideoHistory();
    const nextEntries = entries.filter((entry) => entry.id !== normalizedId);
    if (nextEntries.length === entries.length) {
      return false;
    }
    await this.writeVideoHistory(nextEntries);
    return true;
  }

  async persistSession(session) {
    const sessionPath = this.getSessionPath();
    this.fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
    await this.fs.promises.writeFile(sessionPath, JSON.stringify(session, null, 2));
  }

  clearPersistedSession() {
    const sessionPath = this.getSessionPath();
    if (this.fs.existsSync(sessionPath)) {
      this.fs.unlinkSync(sessionPath);
    }
  }

  getTaskDirectory() {
    return path.join(this.userDataRoot, TASK_ROOT_DIRECTORY_NAME, TASKS_DIRECTORY_NAME, String(this.now()));
  }

  emptyDownloadProgress() {
    return {
      receivedBytes: 0,
      totalBytes: null,
      percent: null,
      bytesPerSecond: null
    };
  }

  createDownloadProgressReporter(stage) {
    const startedAt = this.now();
    let lastReportedAt = 0;
    return ({ receivedBytes = 0, totalBytes = null } = {}) => {
      const now = this.now();
      // Avoid flooding the renderer while keeping the bar responsive. Always
      // publish the first and final updates even for very fast CDNs.
      const percent = totalBytes && totalBytes > 0
        ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100))
        : null;
      if (receivedBytes < totalBytes && lastReportedAt && now - lastReportedAt < 120) {
        return;
      }
      lastReportedAt = now;
      const elapsedSeconds = Math.max(0, (now - startedAt) / 1000);
      this.updateState({
        taskStage: stage,
        downloadProgress: {
          receivedBytes: Math.max(0, Number(receivedBytes) || 0),
          totalBytes: totalBytes && totalBytes > 0 ? totalBytes : null,
          percent,
          bytesPerSecond: elapsedSeconds > 0 ? Math.max(0, Math.round(receivedBytes / elapsedSeconds)) : null
        }
      });
    };
  }

  completeDownloadProgress(stage) {
    const current = this.state.downloadProgress ?? this.emptyDownloadProgress();
    this.updateState({
      taskStage: stage,
      downloadProgress: {
        ...current,
        receivedBytes: current.totalBytes ?? current.receivedBytes,
        percent: 100
      }
    });
  }

  getSelectedItem() {
    return this.state.parsedLink?.items.find((item) => item.id === this.state.selection.itemId) ?? null;
  }

  getDefaultSampleName() {
    const selectedItem = this.getSelectedItem();
    return [this.state.parsedLink?.title, selectedItem?.title].filter(Boolean).join(" - ") || "bilibili-sample";
  }

  createPublishedBaseName(outputDirectory, title, extension) {
    const baseName = `${formatOutputTimestamp(this.now())}-${sanitizeFileName(title)}`;
    const normalizedExtension = extension.startsWith(".") ? extension : `.${extension}`;
    const preferredPath = path.join(outputDirectory, `${baseName}${normalizedExtension}`);
    if (!this.fs.existsSync(preferredPath)) {
      return baseName;
    }
    for (let sequence = 2; sequence <= 999; sequence += 1) {
      const candidate = path.join(outputDirectory, `${baseName}-${String(sequence).padStart(2, "0")}${normalizedExtension}`);
      if (!this.fs.existsSync(candidate)) {
        return `${baseName}-${String(sequence).padStart(2, "0")}`;
      }
    }
    throw new Error("无法为产出文件选择可用文件名");
  }

  updateState(patch) {
    const nextState = {
      ...this.state,
      ...patch,
      loginSession: patch.loginSession ?? this.state.loginSession,
      selection: patch.selection ?? this.state.selection
    };
    const changed = JSON.stringify(nextState) !== JSON.stringify(this.state);
    this.state = nextState;
    if (!changed) {
      return;
    }
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      listener(snapshot);
    }
  }

  removeExistingFileIfPresent(filePath) {
    if (this.fs.existsSync(filePath)) {
      this.fs.unlinkSync(filePath);
    }
  }

  prepareVideoOutputPath(outputDirectory, outputBaseName) {
    const preferredPath = path.join(outputDirectory, `${outputBaseName}.mp4`);
    try {
      this.removeExistingFileIfPresent(preferredPath);
      return preferredPath;
    } catch (error) {
      const code = String(error?.code ?? "").toUpperCase();
      if (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES") {
        throw error;
      }
    }

    for (let index = 2; index <= 999; index += 1) {
      const alternativePath = path.join(outputDirectory, `${outputBaseName} (${index}).mp4`);
      if (!this.fs.existsSync(alternativePath)) {
        return alternativePath;
      }
    }
    throw new Error("Unable to choose an available MP4 output name");
  }

  prepareLocalSampleOutputPath(outputDirectory, outputBaseName) {
    for (let index = 1; index <= 999; index += 1) {
      const suffix = index === 1 ? "" : ` (${index})`;
      const outputPath = path.join(outputDirectory, `${outputBaseName}${suffix}.wav`);
      if (!this.fs.existsSync(outputPath)) {
        return outputPath;
      }
    }
    throw new Error("无法为提取的 WAV 选择可用文件名");
  }

  moveFile(fromPath, toPath) {
    this.removeExistingFileIfPresent(toPath);
    this.fs.renameSync(fromPath, toPath);
  }

  assertOutputFile(filePath) {
    if (!this.fs.existsSync(filePath)) {
      throw new Error("Extracted audio file was not created");
    }
    const stat = this.fs.statSync(filePath);
    if (!stat.size || stat.size <= 0) {
      throw new Error("Extracted audio is empty");
    }
  }

  async cleanupTaskDirectory(taskDirectory) {
    await this.fs.promises.rm(taskDirectory, { recursive: true, force: true });
  }

  async downloadBinary(input) {
    if (!this.fetchImpl) {
      throw new Error("Fetch is not available");
    }
    const response = await this.fetchImpl(input.url, {
      headers: input.headers,
      signal: input.signal
    });
    if (response && response.ok === false) {
      throw new Error(`Bilibili media download failed (HTTP ${response.status ?? "unknown"})`);
    }
    if (typeof response.arrayBuffer !== "function") {
      throw new Error("Binary downloads are not supported by the current fetch implementation");
    }
    const totalBytes = normalizePositiveNumber(response.headers?.get?.("content-length"));
    const report = typeof input.onProgress === "function" ? input.onProgress : null;
    if (response.body?.getReader && typeof this.fs.createWriteStream === "function") {
      const writer = this.fs.createWriteStream(input.destinationPath);
      const finished = new Promise((resolve, reject) => {
        writer.once("finish", resolve);
        writer.once("error", reject);
      });
      const reader = response.body.getReader();
      let receivedBytes = 0;
      try {
        report?.({ receivedBytes, totalBytes });
        while (true) {
          if (input.signal?.aborted) {
            await reader.cancel();
            const abortError = new Error("The operation was aborted");
            abortError.name = "AbortError";
            throw abortError;
          }
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value);
          receivedBytes += chunk.length;
          if (!writer.write(chunk)) {
            await once(writer, "drain");
          }
          report?.({ receivedBytes, totalBytes });
        }
        writer.end();
        await finished;
        return;
      } catch (error) {
        writer.destroy();
        throw error;
      }
    }
    const payload = Buffer.from(await response.arrayBuffer());
    await this.fs.promises.writeFile(input.destinationPath, payload);
    report?.({ receivedBytes: payload.length, totalBytes: totalBytes ?? payload.length });
  }

  async runFfmpeg(input) {
    const args = ["-y"];
    if (input.startSeconds !== null && typeof input.startSeconds !== "undefined") {
      args.push("-ss", String(input.startSeconds));
    }
    args.push("-i", input.inputPath);
    if (input.endSeconds !== null && typeof input.endSeconds !== "undefined") {
      // -to after -i is interpreted against the source timeline.  Using it
      // together with -ss therefore produces a clip that is too long.  The
      // UI always supplies an absolute end position, so convert it to the
      // requested output duration explicitly.
      const startSeconds = input.startSeconds === null || typeof input.startSeconds === "undefined" ? 0 : Number(input.startSeconds);
      const clipDuration = Number(input.endSeconds) - startSeconds;
      if (!Number.isFinite(clipDuration) || clipDuration <= 0) {
        throw new Error("End time must be greater than start time");
      }
      args.push("-t", String(clipDuration));
    }
    args.push("-vn", "-map", "0:a:0", "-map_metadata", "-1", "-ac", String(input.channels), "-ar", String(input.sampleRate), "-c:a", "pcm_s16le", input.outputPath);

    await this.runFfmpegCommand(input.ffmpegPath, args);
  }

  async mergeFfmpeg(input) {
    await this.runFfmpegCommand(input.ffmpegPath, [
      "-y",
      "-i", input.videoPath,
      "-i", input.audioPath,
      "-map", "0:v:0",
      "-map", "1:a:0",
      "-c", "copy",
      "-movflags", "+faststart",
      input.outputPath
    ]);
  }

  async runFfmpegCommand(ffmpegPath, args) {
    await new Promise((resolve, reject) => {
      const child = childProcess.spawn(ffmpegPath, args, {
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"]
      });
      let stderr = "";
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk) => {
        if (stderr.length < 16 * 1024) {
          stderr += chunk;
        }
      });
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) {
          resolve();
          return;
        }
        const detail = summarizeFfmpegStderr(stderr);
        const exitReason = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
        reject(new Error(`FFmpeg exited with ${exitReason}${detail ? `: ${detail}` : ""}`));
      });
    });
  }

  isAbortError(error) {
    const message = this.toErrorMessage(error).toLowerCase();
    return message === "aborted" || message.includes("abort");
  }

  toErrorMessage(error) {
    if (error instanceof Error) {
      return error.message;
    }
    if (error && typeof error === "object" && typeof error.message === "string") {
      return error.message;
    }
    return String(error);
  }
}

module.exports = {
  BilibiliSamplerService,
  createDefaultBilibiliSamplerState,
  parseBilibiliLink,
  readWavMetadata
};
