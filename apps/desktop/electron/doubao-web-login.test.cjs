const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");

const {
  DEFAULT_DOUBAO_LOGIN_TITLE,
  DEFAULT_DOUBAO_LOGIN_URL,
  formatDoubaoCookieHeader,
  hasRequiredDoubaoAuthCookies,
  isDoubaoCookieDomain,
  openDoubaoWebLoginWindow
} = require("./doubao-web-login.cjs");

function createFakeElectronHarness(initialCookies = []) {
  const cookieStore = [...initialCookies];
  const createdSessions = [];
  const createdWindows = [];
  const storageCalls = [];

  class FakeCookies extends EventEmitter {
    async get(filter = {}) {
      if (filter.domain) {
        const needle = filter.domain.toLowerCase().replace(/^\.+/, "");
        return cookieStore.filter((item) => {
          const dom = String(item.domain || "").toLowerCase().replace(/^\.+/, "");
          return dom === needle || dom.endsWith(`.${needle}`);
        });
      }
      return [...cookieStore];
    }

    pushCookie(cookie, { emit = true, removed = false } = {}) {
      cookieStore.push(cookie);
      if (emit) {
        this.emit("changed", {}, cookie, "explicit", removed);
      }
    }
  }

  const fakeCookies = new FakeCookies();
  const fakeWebSession = {
    cookies: fakeCookies,
    clearStorageData: async () => {
      storageCalls.push("clearStorageData");
    },
    clearCache: async () => {
      storageCalls.push("clearCache");
    },
    clearAuthCache: async () => {
      storageCalls.push("clearAuthCache");
    }
  };

  const session = {
    fromPartition(partition, options) {
      createdSessions.push({ partition, options });
      return fakeWebSession;
    }
  };

  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.loadedUrls = [];
      this.menuBarVisible = true;
      this.windowOpenHandler = null;
      this.webContents = {
        setWindowOpenHandler: (handler) => {
          this.windowOpenHandler = handler;
        }
      };
      createdWindows.push(this);
    }

    setMenuBarVisibility(visible) {
      this.menuBarVisible = visible;
    }

    async loadURL(url) {
      this.loadedUrls.push(url);
    }

    isDestroyed() {
      return this.destroyed;
    }

    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("closed");
    }

    simulateUserClose() {
      this.destroyed = true;
      this.emit("closed");
    }
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    session,
    fakeCookies,
    createdSessions,
    createdWindows,
    storageCalls
  };
}

test("isDoubaoCookieDomain matches doubao domains and rejects unrelated hosts", () => {
  assert.equal(isDoubaoCookieDomain(".doubao.com"), true);
  assert.equal(isDoubaoCookieDomain("www.doubao.com"), true);
  assert.equal(isDoubaoCookieDomain("doubao.com"), true);
  assert.equal(isDoubaoCookieDomain("samantha.doubao.com"), true);
  assert.equal(isDoubaoCookieDomain("evil-doubao.com"), false);
  assert.equal(isDoubaoCookieDomain(".bytedance.com"), false);
  assert.equal(isDoubaoCookieDomain(".douyin.com"), false);
  assert.equal(isDoubaoCookieDomain(""), false);
});

test("hasRequiredDoubaoAuthCookies requires valid non-expired auth pairs on doubao domain", () => {
  const now = 2000;

  // Visitor cookies only
  assert.equal(
    hasRequiredDoubaoAuthCookies(
      [
        { name: "ttwid", value: "t1", domain: ".doubao.com" },
        { name: "s_v_web_id", value: "verify_x", domain: ".doubao.com" },
        { name: "passport_csrf_token", value: "csrf", domain: ".doubao.com" }
      ],
      { nowSeconds: now }
    ),
    false
  );

  // Incomplete auth (sessionid alone)
  assert.equal(
    hasRequiredDoubaoAuthCookies(
      [{ name: "sessionid", value: "sess1", domain: ".doubao.com" }],
      { nowSeconds: now }
    ),
    false
  );

  // Expired sid_guard or empty value
  assert.equal(
    hasRequiredDoubaoAuthCookies(
      [
        { name: "sid_guard", value: "g1", domain: ".doubao.com", expirationDate: 1999 },
        { name: "sessionid", value: "sess1", domain: ".doubao.com" }
      ],
      { nowSeconds: now }
    ),
    false
  );
  assert.equal(
    hasRequiredDoubaoAuthCookies(
      [
        { name: "sid_guard", value: "   ", domain: ".doubao.com" },
        { name: "sessionid", value: "sess1", domain: ".doubao.com" }
      ],
      { nowSeconds: now }
    ),
    false
  );

  // Wrong domain
  assert.equal(
    hasRequiredDoubaoAuthCookies(
      [
        { name: "sid_guard", value: "g1", domain: ".douyin.com" },
        { name: "sessionid", value: "sess1", domain: ".douyin.com" }
      ],
      { nowSeconds: now }
    ),
    false
  );

  // Valid combinations
  assert.equal(
    hasRequiredDoubaoAuthCookies(
      [
        { name: "sid_guard", value: "g1", domain: ".doubao.com", expirationDate: 3000 },
        { name: "sessionid_ss", value: "ss1", domain: ".doubao.com" }
      ],
      { nowSeconds: now }
    ),
    true
  );
  assert.equal(
    hasRequiredDoubaoAuthCookies(
      [
        { name: "sessionid", value: "sess1", domain: "www.doubao.com" },
        { name: "uid_tt", value: "uid1", domain: ".doubao.com" }
      ],
      { nowSeconds: now }
    ),
    true
  );
});

test("formatDoubaoCookieHeader deduplicates, prefers specific domain, and strips invalid entries", () => {
  const header = formatDoubaoCookieHeader(
    [
      { name: "sessionid", value: "wildcard-val", domain: ".doubao.com", path: "/" },
      { name: "sessionid", value: "www-val", domain: "www.doubao.com", path: "/" },
      { name: "sid_guard", value: "guard-1", domain: ".doubao.com", expirationDate: 5000 },
      { name: "expired_key", value: "old", domain: ".doubao.com", expirationDate: 1000 },
      { name: "empty_key", value: "", domain: ".doubao.com" },
      { name: "quoted_empty", value: '""', domain: ".doubao.com" },
      { name: "other_site", value: "ignored", domain: ".bytedance.com" },
      { name: "s_v_web_id", value: "verify_abc", domain: ".doubao.com" }
    ],
    { nowSeconds: 2000 }
  );

  assert.equal(header, "sessionid=www-val; sid_guard=guard-1; s_v_web_id=verify_abc");
});

test("openDoubaoWebLoginWindow captures full cookies after settle debounce, destroys window, and cleans partition", async () => {
  const harness = createFakeElectronHarness([
    { name: "ttwid", value: "init-ttwid", domain: ".doubao.com" }
  ]);
  const parentWindow = { isDestroyed: () => false };

  const loginPromise = openDoubaoWebLoginWindow({
    BrowserWindow: harness.BrowserWindow,
    session: harness.session,
    parentWindow,
    randomId: () => "test-uuid-1",
    pollIntervalMs: 500,
    settleDelayMs: 40,
    timeoutMs: 5000
  });

  assert.equal(harness.createdSessions.length, 1);
  assert.equal(harness.createdSessions[0].partition, "doubao-web-login-test-uuid-1");
  assert.deepEqual(harness.createdSessions[0].options, { cache: false });

  assert.equal(harness.createdWindows.length, 1);
  const win = harness.createdWindows[0];
  assert.equal(win.options.width, 520);
  assert.equal(win.options.height, 740);
  assert.equal(win.options.title, DEFAULT_DOUBAO_LOGIN_TITLE);
  assert.equal(win.options.autoHideMenuBar, true);
  assert.equal(win.options.parent, parentWindow);
  assert.equal(win.options.webPreferences.partition, "doubao-web-login-test-uuid-1");
  assert.equal(win.options.webPreferences.nodeIntegration, false);
  assert.equal(win.options.webPreferences.contextIsolation, true);
  assert.deepEqual(win.loadedUrls, [DEFAULT_DOUBAO_LOGIN_URL]);

  // First auth cookie arrives (not enough yet)
  harness.fakeCookies.pushCookie({ name: "sessionid", value: "sess-1", domain: ".doubao.com" });
  // Second required cookie triggers debounce timer
  harness.fakeCookies.pushCookie({ name: "sid_guard", value: "guard-1", domain: ".doubao.com" });
  // Additional cookie arrives during the settle window and should be included in the final snapshot
  setTimeout(() => {
    harness.fakeCookies.pushCookie({ name: "s_v_web_id", value: "verify-late", domain: ".doubao.com" });
  }, 10);

  const result = await loginPromise;

  assert.equal(result.status, "confirmed");
  assert.equal(
    result.cookie,
    "ttwid=init-ttwid; sessionid=sess-1; sid_guard=guard-1; s_v_web_id=verify-late"
  );
  assert.deepEqual(result.cookieNames, ["ttwid", "sessionid", "sid_guard", "s_v_web_id"]);
  assert.equal(win.isDestroyed(), true);
  assert.equal(harness.fakeCookies.listenerCount("changed"), 0);
  assert.deepEqual(harness.storageCalls, ["clearStorageData", "clearCache", "clearAuthCache"]);
});

test("openDoubaoWebLoginWindow fallback polling detects auth cookies even without changed events", async () => {
  const harness = createFakeElectronHarness();

  const loginPromise = openDoubaoWebLoginWindow({
    BrowserWindow: harness.BrowserWindow,
    session: harness.session,
    randomId: () => "poll-id",
    pollIntervalMs: 20,
    settleDelayMs: 20,
    timeoutMs: 2000
  });

  // Push silently (emit: false) so only the polling loop discovers them.
  harness.fakeCookies.pushCookie(
    { name: "sessionid", value: "polled-sess", domain: ".doubao.com" },
    { emit: false }
  );
  harness.fakeCookies.pushCookie(
    { name: "uid_tt", value: "polled-uid", domain: ".doubao.com" },
    { emit: false }
  );

  const result = await loginPromise;

  assert.equal(result.status, "confirmed");
  assert.equal(result.cookie, "sessionid=polled-sess; uid_tt=polled-uid");
  assert.deepEqual(result.cookieNames, ["sessionid", "uid_tt"]);
  assert.equal(harness.fakeCookies.listenerCount("changed"), 0);
});

test("openDoubaoWebLoginWindow returns cancelled when user closes the window", async () => {
  const harness = createFakeElectronHarness();

  const loginPromise = openDoubaoWebLoginWindow({
    BrowserWindow: harness.BrowserWindow,
    session: harness.session,
    randomId: () => "cancel-id",
    pollIntervalMs: 1000,
    settleDelayMs: 100,
    timeoutMs: 5000
  });

  const win = harness.createdWindows[0];
  win.simulateUserClose();

  const result = await loginPromise;

  assert.deepEqual(result, { status: "cancelled" });
  assert.equal(harness.fakeCookies.listenerCount("changed"), 0);
  assert.deepEqual(harness.storageCalls, ["clearStorageData", "clearCache", "clearAuthCache"]);
});

test("openDoubaoWebLoginWindow returns timeout and tears down window when login expires", async () => {
  const harness = createFakeElectronHarness();

  const result = await openDoubaoWebLoginWindow({
    BrowserWindow: harness.BrowserWindow,
    session: harness.session,
    randomId: () => "timeout-id",
    pollIntervalMs: 1000,
    settleDelayMs: 100,
    timeoutMs: 30
  });

  assert.deepEqual(result, { status: "timeout" });
  assert.equal(harness.createdWindows[0].isDestroyed(), true);
  assert.equal(harness.fakeCookies.listenerCount("changed"), 0);
  assert.deepEqual(harness.storageCalls, ["clearStorageData", "clearCache", "clearAuthCache"]);
});

test("windowOpenHandler keeps trusted login redirects inside the isolated window and denies external popups", async () => {
  const harness = createFakeElectronHarness();

  const loginPromise = openDoubaoWebLoginWindow({
    BrowserWindow: harness.BrowserWindow,
    session: harness.session,
    pollIntervalMs: 1000,
    timeoutMs: 5000
  });

  const win = harness.createdWindows[0];
  assert.equal(typeof win.windowOpenHandler, "function");

  assert.deepEqual(
    win.windowOpenHandler({ url: "https://passport.bytedance.com/auth/login" }),
    { action: "deny" }
  );
  assert.deepEqual(
    win.windowOpenHandler({ url: "https://evil.example.com/phish" }),
    { action: "deny" }
  );

  assert.deepEqual(win.loadedUrls, [
    DEFAULT_DOUBAO_LOGIN_URL,
    "https://passport.bytedance.com/auth/login"
  ]);

  win.simulateUserClose();
  assert.deepEqual(await loginPromise, { status: "cancelled" });
});
