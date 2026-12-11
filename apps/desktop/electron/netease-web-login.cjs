const { randomUUID } = require("node:crypto");

const DEFAULT_NETEASE_LOGIN_URL = "https://music.163.com/";
const DEFAULT_NETEASE_LOGIN_TITLE = "网易云音乐登录 — 完成后自动关闭";
const DEFAULT_WINDOW_WIDTH = 1140;
const DEFAULT_WINDOW_HEIGHT = 760;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 1200;
const DEFAULT_SETTLE_DELAY_MS = 650;

const ALLOWED_LOGIN_NAVIGATION_DOMAINS = [
  "music.163.com",
  "163.com",
  "126.net",
  "netease.com",
  "qq.com",
  "weixin.qq.com",
  "weibo.com",
  "sina.com.cn"
];

function normalizeDomain(domain) {
  if (typeof domain !== "string") {
    return "";
  }
  return domain.trim().toLowerCase().replace(/^\.+/, "");
}

function isNeteaseCookieDomain(domain) {
  const normalized = normalizeDomain(domain);
  return normalized === "music.163.com" || normalized.endsWith(".music.163.com") || normalized === "163.com";
}

function isAllowedNeteaseNavigationUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_LOGIN_NAVIGATION_DOMAINS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

function isCookieExpired(cookie, nowSeconds) {
  if (!cookie || typeof cookie !== "object") {
    return true;
  }
  if (cookie.expirationDate === undefined || cookie.expirationDate === null) {
    return false;
  }
  const expiresAt = Number(cookie.expirationDate);
  if (!Number.isFinite(expiresAt)) {
    return false;
  }
  return expiresAt <= nowSeconds;
}

function cookieSpecificity(cookie) {
  const rawDomain = typeof cookie.domain === "string" ? cookie.domain.trim().toLowerCase() : "";
  const isHostOnly = rawDomain.length > 0 && !rawDomain.startsWith(".");
  const normalizedDomain = normalizeDomain(rawDomain);
  const pathLength = typeof cookie.path === "string" ? cookie.path.trim().length : 0;
  return (isHostOnly ? 1000 : 0) + normalizedDomain.length * 10 + pathLength;
}

function collectValidNeteaseCookies(cookies, options = {}) {
  const nowSeconds = typeof options.nowSeconds === "number" && Number.isFinite(options.nowSeconds)
    ? options.nowSeconds
    : Date.now() / 1000;
  const deduped = new Map();
  if (!Array.isArray(cookies)) {
    return deduped;
  }
  for (const cookie of cookies) {
    if (!cookie || typeof cookie !== "object") {
      continue;
    }
    const name = typeof cookie.name === "string" ? cookie.name.trim() : "";
    const rawValue = typeof cookie.value === "string" ? cookie.value : "";
    const trimmedValue = rawValue.trim();
    if (!name || !trimmedValue || trimmedValue === '""') {
      continue;
    }
    if (!isNeteaseCookieDomain(cookie.domain)) {
      continue;
    }
    if (isCookieExpired(cookie, nowSeconds)) {
      continue;
    }
    const specificity = cookieSpecificity(cookie);
    const existing = deduped.get(name);
    if (!existing || specificity >= existing.specificity) {
      deduped.set(name, { name, value: trimmedValue, specificity });
    }
  }
  return deduped;
}

function hasRequiredNeteaseAuthCookies(cookies, options = {}) {
  const valid = collectValidNeteaseCookies(cookies, options);
  const musicU = valid.get("MUSIC_U");
  return Boolean(musicU && musicU.value.length >= 16);
}

function formatNeteaseCookieHeader(cookies, options = {}) {
  const valid = collectValidNeteaseCookies(cookies, options);
  const parts = [];
  for (const entry of valid.values()) {
    parts.push(`${entry.name}=${entry.value}`);
  }
  return parts.join("; ");
}

function cleanupSessionStorage(webSession) {
  if (!webSession || typeof webSession !== "object") {
    return;
  }
  const tasks = [];
  for (const methodName of ["clearStorageData", "clearCache", "clearAuthCache"]) {
    if (typeof webSession[methodName] === "function") {
      try {
        tasks.push(Promise.resolve(webSession[methodName]()));
      } catch {
        // ignore
      }
    }
  }
  if (tasks.length > 0) {
    Promise.allSettled(tasks).catch(() => {});
  }
}

function removeCookieChangedListener(cookiesApi, listener) {
  if (!cookiesApi || typeof cookiesApi !== "object") {
    return;
  }
  if (typeof cookiesApi.removeListener === "function") {
    cookiesApi.removeListener("changed", listener);
  } else if (typeof cookiesApi.off === "function") {
    cookiesApi.off("changed", listener);
  }
}

function destroyWindowSafely(loginWindow) {
  if (!loginWindow || typeof loginWindow !== "object") {
    return;
  }
  try {
    if (typeof loginWindow.isDestroyed === "function" && loginWindow.isDestroyed()) {
      return;
    }
    if (typeof loginWindow.destroy === "function") {
      loginWindow.destroy();
    } else if (typeof loginWindow.close === "function") {
      loginWindow.close();
    }
  } catch {
    // ignore
  }
}

async function openNeteaseWebLoginWindow(options = {}) {
  const {
    BrowserWindow,
    session,
    parentWindow = null,
    loginUrl = DEFAULT_NETEASE_LOGIN_URL,
    title = DEFAULT_NETEASE_LOGIN_TITLE,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    settleDelayMs = DEFAULT_SETTLE_DELAY_MS,
    width = DEFAULT_WINDOW_WIDTH,
    height = DEFAULT_WINDOW_HEIGHT,
    randomId = randomUUID,
    setTimeoutImpl = setTimeout,
    clearTimeoutImpl = clearTimeout,
    setIntervalImpl = setInterval,
    clearIntervalImpl = clearInterval,
    nowSeconds = () => Date.now() / 1000
  } = options;

  if (typeof BrowserWindow !== "function") {
    throw new TypeError("BrowserWindow constructor is required.");
  }
  if (!session || typeof session.fromPartition !== "function") {
    throw new TypeError("Electron session with fromPartition() is required.");
  }

  const partition = `netease-web-login-${randomId()}`;
  const webSession = session.fromPartition(partition, { cache: false });

  const windowOptions = {
    width,
    height,
    title,
    autoHideMenuBar: true,
    show: true,
    resizable: true,
    minimizable: true,
    maximizable: true,
    webPreferences: {
      partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  };
  if (parentWindow && (typeof parentWindow.isDestroyed !== "function" || !parentWindow.isDestroyed())) {
    windowOptions.parent = parentWindow;
  }

  const loginWindow = new BrowserWindow(windowOptions);
  if (typeof loginWindow.setMenuBarVisibility === "function") {
    try {
      loginWindow.setMenuBarVisibility(false);
    } catch {
      // ignore
    }
  }
  if (loginWindow.webContents && typeof loginWindow.webContents.setWindowOpenHandler === "function") {
    loginWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedNeteaseNavigationUrl(url) && typeof loginWindow.loadURL === "function") {
        Promise.resolve(loginWindow.loadURL(url)).catch(() => {});
      }
      return { action: "deny" };
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    let checking = false;
    let recheckPending = false;
    let pollTimer = null;
    let settleTimer = null;
    let timeoutTimer = null;

    const finish = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      if (pollTimer !== null) {
        clearIntervalImpl(pollTimer);
        pollTimer = null;
      }
      if (settleTimer !== null) {
        clearTimeoutImpl(settleTimer);
        settleTimer = null;
      }
      if (timeoutTimer !== null) {
        clearTimeoutImpl(timeoutTimer);
        timeoutTimer = null;
      }
      removeCookieChangedListener(webSession.cookies, onCookieChanged);
      destroyWindowSafely(loginWindow);
      cleanupSessionStorage(webSession);
      resolve(result);
    };

    const readNeteaseCookies = async () => {
      if (!webSession.cookies || typeof webSession.cookies.get !== "function") {
        return [];
      }
      try {
        // Query all cookies in this isolated single-purpose partition; passing
        // { domain: "163.com" } in Electron misses subdomain cookies like ".music.163.com".
        const list = await webSession.cookies.get({});
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    };

    const finalizeConfirmed = async () => {
      settleTimer = null;
      if (settled) {
        return;
      }
      const latestCookies = await readNeteaseCookies();
      if (settled) {
        return;
      }
      const currentNow = nowSeconds();
      if (!hasRequiredNeteaseAuthCookies(latestCookies, { nowSeconds: currentNow })) {
        return;
      }
      const cookieHeader = formatNeteaseCookieHeader(latestCookies, { nowSeconds: currentNow });
      if (!cookieHeader) {
        return;
      }
      finish({
        status: "confirmed",
        cookie: cookieHeader
      });
    };

    const inspectCookies = async () => {
      if (settled) {
        return;
      }
      if (checking) {
        recheckPending = true;
        return;
      }
      checking = true;
      try {
        const allCookies = await readNeteaseCookies();
        if (settled) {
          return;
        }
        if (hasRequiredNeteaseAuthCookies(allCookies, { nowSeconds: nowSeconds() })) {
          if (settleTimer === null) {
            settleTimer = setTimeoutImpl(() => {
              void finalizeConfirmed();
            }, settleDelayMs);
          }
        }
      } finally {
        checking = false;
        if (recheckPending && !settled && settleTimer === null) {
          recheckPending = false;
          void inspectCookies();
        } else {
          recheckPending = false;
        }
      }
    };

    const onCookieChanged = (_event, cookie, _cause, removed) => {
      if (settled || removed) {
        return;
      }
      if (cookie && isNeteaseCookieDomain(cookie.domain)) {
        void inspectCookies();
      }
    };

    if (webSession.cookies && typeof webSession.cookies.on === "function") {
      webSession.cookies.on("changed", onCookieChanged);
    }

    if (typeof loginWindow.on === "function") {
      loginWindow.on("closed", () => {
        finish({ status: "cancelled" });
      });
    }

    pollTimer = setIntervalImpl(() => {
      void inspectCookies();
    }, pollIntervalMs);

    timeoutTimer = setTimeoutImpl(() => {
      finish({ status: "timeout" });
    }, timeoutMs);

    Promise.resolve(loginWindow.loadURL(loginUrl)).catch((error) => {
      finish({
        status: "error",
        message: error instanceof Error ? error.message : "无法打开网易云音乐登录网页。"
      });
    });
  });
}

module.exports = {
  DEFAULT_NETEASE_LOGIN_URL,
  collectValidNeteaseCookies,
  formatNeteaseCookieHeader,
  hasRequiredNeteaseAuthCookies,
  isAllowedNeteaseNavigationUrl,
  isNeteaseCookieDomain,
  openNeteaseWebLoginWindow
};
