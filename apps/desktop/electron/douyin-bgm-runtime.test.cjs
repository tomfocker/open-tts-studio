const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  DouyinBgmService,
  attachExternalProtocolBlocker,
  hasDouyinAuthCookies,
  isAllowedDouyinNavigationUrl,
  isDouyinCookieDomain,
  normalizeDouyinAwemeAudioEntry,
  normalizeDouyinFolders,
  normalizeDouyinMusicEntry
} = require("./douyin-bgm-runtime.cjs");

test("attachExternalProtocolBlocker blocks bytedance:// and non-http navigations", () => {
  const wc = new EventEmitter();
  let popupHandler = null;
  let permHandler = null;
  wc.setWindowOpenHandler = (fn) => { popupHandler = fn; };
  const loaded = [];
  const fakeWin = { webContents: wc, loadURL: (u) => loaded.push(u) };
  const fakeSession = { setPermissionRequestHandler: (fn) => { permHandler = fn; } };

  attachExternalProtocolBlocker(fakeWin, { allowAllowedPopups: false, webSession: fakeSession });
  assert.deepEqual(popupHandler({ url: "bytedance://dispatch_message/" }), { action: "deny" });
  assert.equal(loaded.length, 0);

  let permAllowed = true;
  permHandler(wc, "openExternal", (allowed) => { permAllowed = allowed; });
  assert.equal(permAllowed, false);

  // Electron 31+ will-frame-navigate passes a single details object { url, preventDefault }
  let preventedFrame = false;
  wc.emit("will-frame-navigate", { url: "bytedance://aweme/detail/123", preventDefault: () => { preventedFrame = true; } });
  assert.equal(preventedFrame, true);

  for (const eventName of ["will-navigate", "will-redirect"]) {
    let preventedBad = false;
    wc.emit(eventName, { preventDefault: () => { preventedBad = true; } }, "bytedance://aweme/detail/123");
    assert.equal(preventedBad, true, `${eventName} must block bytedance://`);

    let preventedHttp = false;
    wc.emit(eventName, { preventDefault: () => { preventedHttp = true; } }, "https://www.douyin.com/user/self");
    assert.equal(preventedHttp, false, `${eventName} must allow https://`);
  }
});

test("Douyin domain, URL allowlist, and auth cookie checks", () => {
  assert.equal(isDouyinCookieDomain(".douyin.com"), true);
  assert.equal(isDouyinCookieDomain("www.douyin.com"), true);
  assert.equal(isDouyinCookieDomain("evil-douyin.com"), false);
  assert.equal(isAllowedDouyinNavigationUrl("https://www.douyin.com/user/self"), true);
  assert.equal(isAllowedDouyinNavigationUrl("https://evil.example.com/"), false);

  const now = 1_750_000_000;
  assert.equal(
    hasDouyinAuthCookies(
      [
        { name: "sessionid", value: "sess_123456", domain: ".douyin.com", expirationDate: now + 3600 },
        { name: "uid_tt", value: "uid_999", domain: ".douyin.com", expirationDate: now + 3600 }
      ],
      { nowSeconds: now }
    ),
    true
  );
  assert.equal(
    hasDouyinAuthCookies(
      [{ name: "sessionid", value: "expired_val", domain: ".douyin.com", expirationDate: now - 10 }],
      { nowSeconds: now }
    ),
    false
  );
});

test("normalizeDouyinMusicEntry, normalizeDouyinAwemeAudioEntry and folder normalization", () => {
  const m = normalizeDouyinMusicEntry({
    id_str: "731234567890",
    title: "治愈轻音乐",
    author: "钢琴日记",
    duration: 142,
    cover_thumb: { url_list: ["https://p3.douyinpic.com/cover.jpg"] },
    play_url: { url_list: ["https://sf3-cdn-tos.douyinstatic.com/audio.mp3", "https://backup.douyinstatic.com/audio.mp3"] }
  });
  assert.equal(m.key, "douyin:music:731234567890");
  assert.equal(m.durationSeconds, 142);
  assert.equal(m.playUrl, "https://sf3-cdn-tos.douyinstatic.com/audio.mp3");
  assert.deepEqual(m.backupUrls, ["https://backup.douyinstatic.com/audio.mp3"]);

  const fromAweme = normalizeDouyinAwemeAudioEntry({
    aweme_id: "74000001",
    desc: "超适合做 Vlog 的背景音乐 #BGM",
    music: {
      id_str: "7399999",
      title: "阳光午后",
      author: "原声",
      duration: 95,
      play_url: { url_list: ["https://sf6-cdn-tos.douyinstatic.com/sun.mp3"] }
    }
  }, { sourceKind: "folder", sourceLabel: "抖音·收藏夹「配乐」" });
  assert.equal(fromAweme.key, "douyin:music:7399999");
  assert.equal(fromAweme.sourceLabel, "抖音·收藏夹「配乐」");

  const folders = normalizeDouyinFolders([
    { collects_id_str: "1001", collects_name: "配乐", total_number: 18 }
  ]);
  assert.equal(folders.length, 1);
  assert.equal(folders[0].name, "配乐");
  assert.equal(folders[0].totalCount, 18);
});

test("DouyinBgmService syncs incrementally, deduplicates, and schedules background sync", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "douyin-bgm-test-"));
  try {
    const storedCookies = [
      { name: "sessionid", value: "valid_sess_abc", domain: ".douyin.com" },
      { name: "uid_tt", value: "uid_123", domain: ".douyin.com" }
    ];
    const fakeSession = {
      fromPartition() {
        return {
          cookies: Object.assign(new EventEmitter(), {
            async get() { return storedCookies; }
          }),
          async clearStorageData() {},
          async clearCache() {},
          async clearAuthCache() {}
        };
      }
    };

    const importedRequests = [];
    const savedClips = [];
    const fakeApi = async (_base, endpoint, opts = {}) => {
      if (endpoint === "/v1/bgm") {
        return { ok: true, status: 200, data: { clips: savedClips } };
      }
      if (endpoint === "/v1/bgm/import-url") {
        importedRequests.push(opts.body);
        const clip = {
          id: `bgm-dy-${importedRequests.length}`,
          name: `${opts.body.title} - ${opts.body.artist}`,
          source_name: opts.body.source_key,
          created_at: "2026-12-13T10:00:00Z"
        };
        savedClips.push(clip);
        return { ok: true, status: 200, data: { name: clip.name, saved_clip: clip } };
      }
      return { ok: false, status: 404, data: {} };
    };

    const service = new DouyinBgmService({
      session: fakeSession,
      requestLocalApiJson: fakeApi,
      configFilePath: path.join(tmpDir, "douyin-bgm-sync.json"),
      fetchCollectionsImpl: async () => ({
        ok: true,
        profile: { nickname: "剪辑达人", avatarUrl: "https://p3.douyinpic.com/a.jpg", secUid: "MS4w" },
        folders: [{ collects_id_str: "99", collects_name: "BGM 收藏", total_number: 2 }],
        rawItems: [
          {
            id_str: "m1",
            title: "微风钢琴",
            author: "林木",
            duration: 120,
            play_url: { url_list: ["https://sf3-cdn-tos.douyinstatic.com/m1.mp3"] }
          },
          {
            id_str: "m2",
            title: "夜晚爵士",
            author: "夜猫",
            duration: 180,
            play_url: { url_list: ["https://sf3-cdn-tos.douyinstatic.com/m2.mp3"] }
          }
        ]
      })
    });

    // First sync auto-downloads both new tracks
    const res1 = await service.syncNow();
    assert.equal(res1.ok, true);
    assert.equal(res1.addedClips.length, 2);
    assert.equal(importedRequests.length, 2);
    assert.equal(res1.state.account.nickname, "剪辑达人");
    assert.equal(res1.state.folders.length, 1);

    // Second sync deduplicates and downloads 0 new tracks
    const res2 = await service.syncNow();
    assert.equal(res2.ok, true);
    assert.equal(res2.addedClips.length, 0);
    assert.equal(importedRequests.length, 2);

    // Background scheduler toggles cleanly
    service.updateSettings({ backgroundSyncEnabled: true, backgroundIntervalMinutes: 30 });
    assert.notEqual(service.bgTimer, null);
    service.updateSettings({ backgroundSyncEnabled: false });
    assert.equal(service.bgTimer, null);
    service.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
