const { randomUUID } = require("node:crypto");

const DEFAULT_DOUBAO_LOGIN_URL = "https://www.doubao.com/chat/";
const DEFAULT_DOUBAO_LOGIN_TITLE = "豆包网页登录 — 完成后自动关闭";
const DEFAULT_WINDOW_WIDTH = 520;
const DEFAULT_WINDOW_HEIGHT = 740;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 1500;
const DEFAULT_SETTLE_DELAY_MS = 600;

const ALLOWED_LOGIN_NAVIGATION_DOMAINS = [
  "doubao.com",
  "bytedance.com",
  "douyin.com",
  "snssdk.com"
];

function normalizeDomain(domain) {
  if (typeof domain !== "string") {
    return "";
  }
  return domain.trim().toLowerCase().replace(/^\.+/, "");
}

function isDoubaoCookieDomain(domain) {
  const normalized = normalizeDomain(domain);
  return normalized === "doubao.com" || normalized.endsWith(".doubao.com");
}

function isAllowedLoginNavigationUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") {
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
  // Prefer exact/more specific subdomain (e.g. www.doubao.com) over wildcard (.doubao.com).
  return (isHostOnly ? 1000 : 0) + normalizedDomain.length * 10 + pathLength;
}

function collectValidDoubaoCookies(cookies, options = {}) {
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
    if (!isDoubaoCookieDomain(cookie.domain)) {
      continue;
    }
    if (isCookieExpired(cookie, nowSeconds)) {
      continue;
    }

    const specificity = cookieSpecificity(cookie);
    const existing = deduped.get(name);
    if (!existing || specificity >= existing.specificity) {
      deduped.set(name, {
        name,
        value: trimmedValue,
        specificity
      });
    }
  }
  return deduped;
}

function hasRequiredDoubaoAuthCookies(cookies, options = {}) {
  const valid = collectValidDoubaoCookies(cookies, options);
  const has = (name) => valid.has(name);

  const hasSession = has("sessionid") || has("sessionid_ss");
  const hasUid = has("uid_tt") || has("uid_tt_ss");
  const hasGuard = has("sid_guard");
  const hasSidTt = has("sid_tt");

  return (
    (hasGuard && hasSession) ||
    (hasSession && hasUid) ||
    (hasGuard && hasSidTt && hasUid)
  );
}

function formatDoubaoCookieHeader(cookies, options = {}) {
  const valid = collectValidDoubaoCookies(cookies, options);
  const parts = [];
  for (const entry of valid.values()) {
    parts.push(`${entry.name}=${entry.value}`);
  }
  return parts.join("; ");
}

function extractDoubaoCookieNames(cookies, options = {}) {
  return Array.from(collectValidDoubaoCookies(cookies, options).keys());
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
        // Ignore synchronous storage cleanup errors.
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
    // Ignore errors when window is already torn down.
  }
}

async function openDoubaoWebLoginWindow(options = {}) {
  const {
    BrowserWindow,
    session,
    parentWindow = null,
    loginUrl = DEFAULT_DOUBAO_LOGIN_URL,
    title = DEFAULT_DOUBAO_LOGIN_TITLE,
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

  const partition = `doubao-web-login-${randomId()}`;
  const webSession = session.fromPartition(partition, { cache: false });

  const windowOptions = {
    width,
    height,
    title,
    autoHideMenuBar: true,
    show: true,
    resizable: true,
    minimizable: true,
    maximizable: false,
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
      // Ignore platforms without menu bar toggling.
    }
  }
  if (loginWindow.webContents && typeof loginWindow.webContents.setWindowOpenHandler === "function") {
    loginWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedLoginNavigationUrl(url) && typeof loginWindow.loadURL === "function") {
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

    const readDoubaoCookies = async () => {
      if (!webSession.cookies || typeof webSession.cookies.get !== "function") {
        return [];
      }
      try {
        const list = await webSession.cookies.get({ domain: "doubao.com" });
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
      const latestCookies = await readDoubaoCookies();
      if (settled) {
        return;
      }
      const currentNow = nowSeconds();
      if (!hasRequiredDoubaoAuthCookies(latestCookies, { nowSeconds: currentNow })) {
        return;
      }
      const cookieHeader = formatDoubaoCookieHeader(latestCookies, { nowSeconds: currentNow });
      const cookieNames = extractDoubaoCookieNames(latestCookies, { nowSeconds: currentNow });
      if (!cookieHeader) {
        return;
      }
      finish({
        status: "confirmed",
        cookie: cookieHeader,
        cookieNames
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
        const allCookies = await readDoubaoCookies();
        if (settled) {
          return;
        }
        if (hasRequiredDoubaoAuthCookies(allCookies, { nowSeconds: nowSeconds() })) {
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
      if (cookie && cookie.domain && !isDoubaoCookieDomain(cookie.domain)) {
        return;
      }
      void inspectCookies();
    };

    if (webSession.cookies && typeof webSession.cookies.on === "function") {
      webSession.cookies.on("changed", onCookieChanged);
    }

    if (typeof loginWindow.on === "function") {
      loginWindow.on("closed", () => {
        finish({ status: "cancelled" });
      });
    }

    if (pollIntervalMs > 0) {
      pollTimer = setIntervalImpl(() => {
        void inspectCookies();
      }, pollIntervalMs);
    }

    if (timeoutMs > 0) {
      timeoutTimer = setTimeoutImpl(() => {
        finish({ status: "timeout" });
      }, timeoutMs);
    }

    if (typeof loginWindow.loadURL === "function") {
      Promise.resolve(loginWindow.loadURL(loginUrl)).catch(() => {
        // Redirects (ERR_ABORTED) or user-closed windows can reject loadURL; keep listening until closed/timeout.
      });
    }
  });
}

module.exports = {
  DEFAULT_DOUBAO_LOGIN_TITLE,
  DEFAULT_DOUBAO_LOGIN_URL,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_SETTLE_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
  extractDoubaoCookieNames,
  formatDoubaoCookieHeader,
  hasRequiredDoubaoAuthCookies,
  isAllowedLoginNavigationUrl,
  isDoubaoCookieDomain,
  openDoubaoWebLoginWindow
};
