const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const {
  formatNeteaseCookieHeader,
  hasRequiredNeteaseAuthCookies,
  isAllowedNeteaseNavigationUrl,
  isNeteaseCookieDomain,
  openNeteaseWebLoginWindow
} = require("./netease-web-login.cjs");

test("isNeteaseCookieDomain and isAllowedNeteaseNavigationUrl validate domains", () => {
  assert.equal(isNeteaseCookieDomain(".music.163.com"), true);
  assert.equal(isNeteaseCookieDomain("music.163.com"), true);
  assert.equal(isNeteaseCookieDomain(".163.com"), true);
  assert.equal(isNeteaseCookieDomain("evil-163.com"), false);
  assert.equal(isAllowedNeteaseNavigationUrl("https://music.163.com/"), true);
  assert.equal(isAllowedNeteaseNavigationUrl("https://evil.example.com/"), false);
});

test("hasRequiredNeteaseAuthCookies detects non-expired MUSIC_U", () => {
  const now = 1_700_000_000;
  assert.equal(
    hasRequiredNeteaseAuthCookies(
      [{ name: "MUSIC_U", value: "abcdef1234567890abcdef", domain: ".music.163.com", expirationDate: now + 3600 }],
      { nowSeconds: now }
    ),
    true
  );
  assert.equal(
    hasRequiredNeteaseAuthCookies(
      [{ name: "MUSIC_U", value: "short", domain: ".music.163.com" }],
      { nowSeconds: now }
    ),
    false
  );
  const header = formatNeteaseCookieHeader(
    [
      { name: "MUSIC_U", value: "abcdef1234567890abcdef", domain: ".music.163.com" },
      { name: "__csrf", value: "csrf999", domain: "music.163.com" },
      { name: "OTHER", value: "skip", domain: "example.com" }
    ],
    { nowSeconds: now }
  );
  assert.match(header, /MUSIC_U=abcdef1234567890abcdef/);
  assert.match(header, /__csrf=csrf999/);
  assert.doesNotMatch(header, /OTHER=/);
});

test("openNeteaseWebLoginWindow captures MUSIC_U, destroys window, and cleans partition", async () => {
  let storedCookies = [];
  let destroyed = false;
  let cleared = 0;

  class FakeCookies extends EventEmitter {
    async get(filter) {
      assert.deepEqual(filter, {});
      return storedCookies;
    }
  }
  const fakeCookies = new FakeCookies();
  const fakeSession = {
    fromPartition() {
      return {
        cookies: fakeCookies,
        clearStorageData: async () => { cleared += 1; },
        clearCache: async () => { cleared += 1; },
        clearAuthCache: async () => { cleared += 1; }
      };
    }
  };
  class FakeWindow extends EventEmitter {
    constructor() {
      super();
      this.webContents = { setWindowOpenHandler() {} };
    }
    isDestroyed() { return destroyed; }
    destroy() { destroyed = true; }
    async loadURL() {
      setTimeout(() => {
        storedCookies = [
          { name: "MUSIC_U", value: "0123456789abcdef0123456789abcdef", domain: ".music.163.com" },
          { name: "__csrf", value: "testcsrf", domain: ".music.163.com" }
        ];
        fakeCookies.emit("changed", {}, storedCookies[0], "explicit", false);
      }, 10);
    }
  }

  const res = await openNeteaseWebLoginWindow({
    BrowserWindow: FakeWindow,
    session: fakeSession,
    settleDelayMs: 15,
    pollIntervalMs: 500
  });
  assert.equal(res.status, "confirmed");
  assert.match(res.cookie, /MUSIC_U=0123456789abcdef0123456789abcdef/);
  assert.equal(destroyed, true);
  assert.ok(cleared >= 3);
});
