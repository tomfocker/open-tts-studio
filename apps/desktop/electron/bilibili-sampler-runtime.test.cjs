const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const {
  BilibiliSamplerService,
  createDefaultBilibiliSamplerState,
  parseBilibiliLink,
  readWavMetadata
} = require("./bilibili-sampler-runtime.cjs");

function createFsMock(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles));
  const directories = new Set();

  return {
    existsSync(filePath) {
      return files.has(filePath) || directories.has(filePath);
    },
    mkdirSync(filePath) {
      directories.add(filePath);
    },
    readFileSync(filePath) {
      if (!files.has(filePath)) {
        throw new Error(`ENOENT: ${filePath}`);
      }
      return files.get(filePath);
    },
    unlinkSync(filePath) {
      files.delete(filePath);
    },
    renameSync(fromPath, toPath) {
      if (!files.has(fromPath)) {
        throw new Error(`ENOENT: ${fromPath}`);
      }
      files.set(toPath, files.get(fromPath));
      files.delete(fromPath);
    },
    statSync(filePath) {
      if (!files.has(filePath)) {
        throw new Error(`ENOENT: ${filePath}`);
      }
      return { size: Buffer.byteLength(files.get(filePath)) };
    },
    promises: {
      async writeFile(filePath, content) {
        files.set(filePath, content);
      },
      async mkdir(filePath) {
        directories.add(filePath);
      },
      async rm(targetPath, options = {}) {
        const recursive = Boolean(options.recursive);
        const normalizedPrefix = `${targetPath}${path.sep}`;
        files.delete(targetPath);
        directories.delete(targetPath);
        if (recursive) {
          for (const filePath of [...files.keys()]) {
            if (filePath.startsWith(normalizedPrefix)) {
              files.delete(filePath);
            }
          }
          for (const directoryPath of [...directories]) {
            if (directoryPath.startsWith(normalizedPrefix)) {
              directories.delete(directoryPath);
            }
          }
        }
      }
    },
    files,
    directories
  };
}

function createFetchResponse(body, options = {}) {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    headers: {
      getSetCookie: () => options.setCookies ?? [],
      get: (name) => name.toLowerCase() === "set-cookie" ? (options.setCookies ?? []).join(", ") : null
    },
    async json() {
      return body;
    }
  };
}

function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

function outputTimestamp(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function createFixtureFetch({ metadataPayload, playPayload }) {
  return async (url) => {
    const normalizedUrl = String(url);
    if (normalizedUrl.includes("/x/web-interface/view")) {
      return createFetchResponse(metadataPayload);
    }
    if (normalizedUrl.includes("/x/player/playurl")) {
      return createFetchResponse(playPayload);
    }
    throw new Error(`Unexpected fetch url: ${normalizedUrl}`);
  };
}

function createTestApp() {
  return {
    getPath(name) {
      if (name === "userData") {
        return path.join("C:", "Users", "Test", "AppData", "Roaming", "OpenTTS");
      }
      if (name === "downloads") {
        return path.join("C:", "Users", "Test", "Downloads");
      }
      throw new Error(`Unexpected app path: ${name}`);
    }
  };
}

test("createDefaultBilibiliSamplerState returns an idle logged-out state", () => {
  assert.deepEqual(createDefaultBilibiliSamplerState(), {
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
  });
});

test("parseBilibiliLink rejects unsupported hosts and accepts video links", () => {
  assert.equal(parseBilibiliLink("https://example.com/watch?v=1"), null);
  assert.deepEqual(toPlain(parseBilibiliLink("https://www.bilibili.com/video/BV1xK4y1m7aA?p=2")), {
    kind: "video",
    bvid: "BV1xK4y1m7aA",
    page: 2,
    title: null,
    coverUrl: null,
    items: [
      {
        id: "page:2",
        kind: "page",
        title: "P2",
        page: 2
      }
    ],
    selectedItemId: "page:2"
  });
});

test("QR login persists only the auth cookies returned by the confirmed poll response", async () => {
  const fsMock = createFsMock();
  let pollCount = 0;
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    fetch: async (url) => {
      if (String(url).includes("qrcode/generate")) {
        return createFetchResponse({
          code: 0,
          data: { url: "https://passport.bilibili.com/h5-app/passport/sso?token=opaque", qrcode_key: "qr-key" }
        });
      }
      if (String(url).includes("qrcode/poll")) {
        pollCount += 1;
        return createFetchResponse({
          code: 0,
          data: {
            code: 0,
            refresh_token: "refresh-token",
            user_info: { uname: "Local User", face: "https://i0.hdslb.com/avatar.jpg" }
          }
        }, {
          setCookies: [
            "SESSDATA=sess-token; Path=/; HttpOnly",
            "bili_jct=csrf-token; Path=/"
          ]
        });
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    }
  });

  const bootstrap = await service.bootstrapQrLogin();
  assert.equal(bootstrap.success, true);
  assert.equal(bootstrap.data.qrUrl, "https://passport.bilibili.com/h5-app/passport/sso?token=opaque");

  const result = await service.pollLogin();
  assert.equal(pollCount, 1);
  assert.equal(result.success, true);
  assert.equal(result.data.status, "confirmed");
  assert.deepEqual(toPlain(result.data.loginSession), {
    isLoggedIn: true,
    nickname: "Local User",
    avatarUrl: "https://i0.hdslb.com/avatar.jpg",
    expiresAt: null
  });

  const persisted = JSON.parse(fsMock.files.get(path.join(createTestApp().getPath("userData"), "bilibili-sampler-session.json")));
  assert.equal(persisted.auth.sessData, "sess-token");
  assert.equal(persisted.auth.biliJct, "csrf-token");
  assert.doesNotMatch(JSON.stringify(result), /sess-token|csrf-token|refresh-token/);
});

test("QR login returns a safe HTTP error when Bilibili rejects the bootstrap request", async () => {
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fetch: async () => createFetchResponse({ code: -412, message: "blocked" }, { ok: false, status: 412 })
  });

  const result = await service.bootstrapQrLogin();
  assert.deepEqual(result, { success: false, error: "Bilibili request failed (HTTP 412)" });
  assert.equal(service.getState().error, "Bilibili request failed (HTTP 412)");
});

test("parseLink loads Bilibili page metadata and selectable pages", async () => {
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fetch: createFixtureFetch({
      metadataPayload: {
        code: 0,
        data: {
          title: "Voice Study",
          pic: "https://i0.hdslb.com/cover.jpg",
          pages: [
            { page: 1, part: "Intro", cid: 101 },
            { page: 2, part: "Clean Speech", cid: 202 }
          ]
        }
      },
      playPayload: {}
    })
  });

  const result = await service.parseLink({
    url: "https://www.bilibili.com/video/BV1xK4y1m7aA?p=2"
  });

  assert.equal(result.success, true);
  assert.deepEqual(toPlain(result.data), {
    kind: "video",
    bvid: "BV1xK4y1m7aA",
    page: 2,
    title: "Voice Study",
    coverUrl: "https://i0.hdslb.com/cover.jpg",
    items: [
      { id: "page:1", kind: "page", title: "Intro", page: 1 },
      { id: "page:2", kind: "page", title: "Clean Speech", page: 2 }
    ],
    selectedItemId: "page:2"
  });
  assert.equal(service.getState().taskStage, "idle");
  assert.equal(service.getState().selection.itemId, "page:2");
});

test("loadAudioOptions stores selected play payload and reports audio availability", async () => {
  const fetchCalls = [];
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fetch: async (url) => {
      fetchCalls.push(String(url));
      return createFixtureFetch({
        metadataPayload: {
          code: 0,
          data: {
            title: "Voice Study",
            pages: [{ page: 1, part: "Intro", cid: 101 }]
          }
        },
        playPayload: {
          code: 0,
          data: {
            accept_quality: [80],
            accept_description: ["1080P"],
            dash: {
              video: [{ id: 80, baseUrl: "https://cdn.example.com/video.m4s" }],
              audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }]
            }
          }
        }
      })(url);
    }
  });

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  const result = await service.loadAudioOptions({ kind: "video", itemId: "page:1" });

  assert.equal(result.success, true);
  assert.deepEqual(toPlain(result.data), {
    itemId: "page:1",
    qnOptions: [{ qn: 80, label: "1080P", selected: true, available: true }],
    summary: {
      hasAudio: true,
      hasVideo: true,
      disabledReason: null,
      videoDisabledReason: null
    },
    selectedVideo: {
      qn: 80,
      label: "1080P",
      width: null,
      height: null,
      codec: null,
      requestedQn: 80,
      fellBack: false
    }
  });
  assert.equal(fetchCalls[1], "https://api.bilibili.com/x/player/playurl?bvid=BV1xK4y1m7aA&cid=101&fnval=4048&qn=80&fourk=1");
});

test("extractSample downloads audio and runs ffmpeg with clipping options", async () => {
  const fsMock = createFsMock();
  const downloaded = [];
  const ffmpegCalls = [];
  const outputDirectory = path.join("D:", "code", "tts", "data", "inputs", "bilibili");
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    fetch: createFixtureFetch({
      metadataPayload: {
        code: 0,
        data: {
          title: "Voice Study",
          pages: [{ page: 1, part: "Intro", cid: 101 }]
        }
      },
      playPayload: {
        code: 0,
        data: {
          accept_quality: [80],
          accept_description: ["1080P"],
          dash: {
            audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }]
          }
        }
      }
    }),
    now: () => 1713657600000,
    defaultOutputDirectory: outputDirectory,
    getFfmpegPath: () => "C:\\ffmpeg\\bin\\ffmpeg.exe",
    downloadBinary: async ({ url, destinationPath, headers }) => {
      downloaded.push({ url, destinationPath, headers });
      await fsMock.promises.writeFile(destinationPath, Buffer.from(`payload:${url}`));
    },
    runFfmpeg: async (input) => {
      ffmpegCalls.push(input);
      await fsMock.promises.writeFile(input.outputPath, Buffer.from("RIFFwav"));
    },
    readWavMetadata: () => ({ sampleRate: 24000, durationSeconds: 8 })
  });

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  await service.loadAudioOptions({ kind: "video", itemId: "page:1" });

  const result = await service.extractSample({
    startSeconds: 5,
    endSeconds: 13,
    sampleName: "Clean Speech"
  });

  assert.equal(result.success, true);
  assert.equal(service.getState().taskStage, "completed");
  assert.deepEqual(downloaded, [
    {
      url: "https://cdn.example.com/audio.m4s",
      destinationPath: path.join(createTestApp().getPath("userData"), "bilibili-sampler", "tasks", "1713657600000", "source.audio.m4s"),
      headers: {
        accept: "*/*",
        "accept-language": "zh-CN,zh;q=0.9",
        referer: "https://www.bilibili.com/",
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      }
    }
  ]);
  assert.deepEqual(ffmpegCalls, [
    {
      ffmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe",
      inputPath: path.join(createTestApp().getPath("userData"), "bilibili-sampler", "tasks", "1713657600000", "source.audio.m4s"),
      outputPath: path.join(outputDirectory, `${outputTimestamp(1713657600000)}-Clean Speech.wav`),
      startSeconds: 5,
      endSeconds: 13,
      sampleRate: 24000,
      channels: 1
    }
  ]);
  assert.deepEqual(toPlain(result.data), {
    audioPath: path.join(outputDirectory, `${outputTimestamp(1713657600000)}-Clean Speech.wav`),
    sourceAudioPath: path.join(createTestApp().getPath("userData"), "sources", `${outputTimestamp(1713657600000)}-Clean Speech.source.m4s`),
    durationSeconds: 8,
    sampleRate: 24000,
    title: "Voice Study",
    itemTitle: "Intro"
  });
});

test("extractSample rejects an end time before start time", async () => {
  const service = new BilibiliSamplerService({ app: createTestApp() });

  const result = await service.extractSample({
    startSeconds: 10,
    endSeconds: 9,
    sampleName: "Bad Range"
  });

  assert.equal(result.success, false);
  assert.equal(result.error, "End time must be greater than start time");
});

test("downloadVideo downloads DASH tracks and remuxes a local MP4 without re-encoding", async () => {
  const fsMock = createFsMock();
  const downloaded = [];
  const mergeCalls = [];
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    fetch: createFixtureFetch({
      metadataPayload: {
        code: 0,
        data: { title: "Video Study", pages: [{ page: 1, part: "Intro", cid: 101 }] }
      },
      playPayload: {
        code: 0,
        data: {
          dash: {
            video: [{ id: 80, baseUrl: "https://cdn.example.com/video.m4s" }],
            audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }]
          }
        }
      }
    }),
    now: () => 1713657600002,
    getFfmpegPath: () => "C:\\ffmpeg\\bin\\ffmpeg.exe",
    downloadBinary: async ({ url, destinationPath, headers }) => {
      downloaded.push({ url, destinationPath, headers });
      await fsMock.promises.writeFile(destinationPath, Buffer.from(`track:${url}`));
    },
    mergeFfmpeg: async (input) => {
      mergeCalls.push(input);
      await fsMock.promises.writeFile(input.outputPath, Buffer.from("mp4"));
    }
  });

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  await service.loadAudioOptions({ kind: "video", itemId: "page:1" });
  const result = await service.downloadVideo({ fileName: "Video Export" });

  const taskDirectory = path.join(createTestApp().getPath("userData"), "bilibili-sampler", "tasks", "1713657600002");
  const outputPath = path.join(createTestApp().getPath("downloads"), `${outputTimestamp(1713657600002)}-Video Export.mp4`);
  assert.equal(result.success, true);
  assert.equal(service.getState().taskStage, "completed");
  assert.deepEqual(downloaded.map(({ url, destinationPath }) => ({ url, destinationPath })), [
    { url: "https://cdn.example.com/video.m4s", destinationPath: path.join(taskDirectory, "source.video.m4s") },
    { url: "https://cdn.example.com/audio.m4s", destinationPath: path.join(taskDirectory, "source.audio.m4s") }
  ]);
  assert.equal(downloaded.every(({ headers }) => headers.referer === "https://www.bilibili.com/"), true);
  assert.deepEqual(mergeCalls, [{
    ffmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe",
    videoPath: path.join(taskDirectory, "source.video.m4s"),
    audioPath: path.join(taskDirectory, "source.audio.m4s"),
    outputPath
  }]);
  assert.deepEqual(toPlain(result.data), {
    videoPath: outputPath,
    title: "Video Study",
    itemTitle: "Intro",
    videoQuality: {
      qn: 80,
      label: "80P",
      width: null,
      height: null,
      codec: null,
      requestedQn: 80,
      fellBack: false
    }
  });
});

test("downloadVideo publishes real byte progress for each DASH track", async () => {
  const fsMock = createFsMock();
  const stateChanges = [];
  let timestamp = 0;
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    now: () => (timestamp += 200),
    fetch: createFixtureFetch({
      metadataPayload: { code: 0, data: { pages: [{ page: 1, part: "Intro", cid: 101 }] } },
      playPayload: {
        code: 0,
        data: {
          quality: 80,
          dash: {
            video: [{ id: 80, baseUrl: "https://cdn.example.com/video.m4s" }],
            audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }]
          }
        }
      }
    }),
    downloadBinary: async ({ url, destinationPath, onProgress }) => {
      onProgress({ receivedBytes: 0, totalBytes: 100 });
      onProgress({ receivedBytes: 55, totalBytes: 100 });
      onProgress({ receivedBytes: 100, totalBytes: 100 });
      await fsMock.promises.writeFile(destinationPath, Buffer.from(`track:${url}`));
    },
    mergeFfmpeg: async (input) => fsMock.promises.writeFile(input.outputPath, Buffer.from("mp4"))
  });
  service.onStateChanged((state) => stateChanges.push(state));

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  await service.loadAudioOptions({ kind: "video", itemId: "page:1" });
  const result = await service.downloadVideo({ fileName: "Progress Export" });

  assert.equal(result.success, true);
  assert.equal(stateChanges.some((state) => state.taskStage === "downloading-video" && state.downloadProgress.percent === 55 && state.downloadProgress.totalBytes === 100), true);
  assert.equal(stateChanges.some((state) => state.taskStage === "downloading-audio" && state.downloadProgress.percent === 100 && state.downloadProgress.receivedBytes === 100), true);
});

test("downloadVideo chooses a new MP4 name when a playing preview locks the previous file", async () => {
  const fsMock = createFsMock();
  const downloadsPath = createTestApp().getPath("downloads");
  const lockedPath = path.join(downloadsPath, `${outputTimestamp(1713657600004)}-Video Export.mp4`);
  fsMock.files.set(lockedPath, Buffer.from("existing-mp4"));
  const originalUnlink = fsMock.unlinkSync.bind(fsMock);
  fsMock.unlinkSync = (filePath) => {
    if (filePath === lockedPath) {
      const error = new Error("resource busy");
      error.code = "EBUSY";
      throw error;
    }
    originalUnlink(filePath);
  };
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    fetch: createFixtureFetch({
      metadataPayload: { code: 0, data: { pages: [{ page: 1, part: "Intro", cid: 101 }] } },
      playPayload: {
        code: 0,
        data: {
          dash: {
            video: [{ id: 80, baseUrl: "https://cdn.example.com/video.m4s" }],
            audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }]
          }
        }
      }
    }),
    now: () => 1713657600004,
    getFfmpegPath: () => "C:\\ffmpeg\\bin\\ffmpeg.exe",
    downloadBinary: async ({ destinationPath }) => fsMock.promises.writeFile(destinationPath, Buffer.from("track")),
    mergeFfmpeg: async (input) => fsMock.promises.writeFile(input.outputPath, Buffer.from("mp4"))
  });

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  await service.loadAudioOptions({ kind: "video", itemId: "page:1" });
  const result = await service.downloadVideo({ fileName: "Video Export" });

  assert.equal(result.success, true);
  assert.equal(result.data.videoPath, path.join(downloadsPath, `${outputTimestamp(1713657600004)}-Video Export-02.mp4`));
  assert.equal(fsMock.files.has(lockedPath), true);
});

test("video quality selection re-requests Bilibili and downloads the actual selected track", async () => {
  const fsMock = createFsMock();
  const fetchUrls = [];
  const downloaded = [];
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    fetch: async (url) => {
      const parsedUrl = new URL(String(url));
      fetchUrls.push(parsedUrl);
      if (parsedUrl.pathname.endsWith("/x/web-interface/view")) {
        return createFetchResponse({
          code: 0,
          data: { title: "Quality Study", pages: [{ page: 1, part: "Intro", cid: 101 }] }
        });
      }
      if (parsedUrl.pathname.endsWith("/x/player/playurl")) {
        const qn = Number(parsedUrl.searchParams.get("qn"));
        return createFetchResponse({
          code: 0,
          data: {
            quality: qn,
            accept_quality: [120, 80],
            accept_description: ["4K", "1080P"],
            dash: {
              video: [{ id: qn, width: qn === 120 ? 3840 : 1920, height: qn === 120 ? 2160 : 1080, codecs: "avc1.640028", baseUrl: `https://cdn.example.com/video-${qn}.m4s` }],
              audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }]
            }
          }
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    },
    now: () => 1713657600003,
    getFfmpegPath: () => "C:\\ffmpeg\\bin\\ffmpeg.exe",
    downloadBinary: async ({ url, destinationPath }) => {
      downloaded.push(url);
      await fsMock.promises.writeFile(destinationPath, Buffer.from("track"));
    },
    mergeFfmpeg: async (input) => {
      await fsMock.promises.writeFile(input.outputPath, Buffer.from("mp4"));
    }
  });

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  await service.loadAudioOptions({ kind: "video", itemId: "page:1" });
  const result = await service.loadAudioOptions({ kind: "video", itemId: "page:1", qn: 80 });

  assert.equal(fetchUrls.at(-1).searchParams.get("qn"), "80");
  assert.deepEqual(toPlain(result.data.selectedVideo), {
    qn: 80,
    label: "1080P",
    width: 1920,
    height: 1080,
    codec: "AVC1.640028",
    requestedQn: 80,
    fellBack: false
  });
  assert.deepEqual(toPlain(result.data.qnOptions), [
    { qn: 120, label: "4K", selected: false, available: true },
    { qn: 80, label: "1080P", selected: true, available: true }
  ]);

  await service.downloadVideo({ fileName: "Selected Quality" });
  assert.deepEqual(downloaded, ["https://cdn.example.com/video-80.m4s", "https://cdn.example.com/audio.m4s"]);
});

test("video quality selection reports when Bilibili falls back to a lower actual stream", async () => {
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fetch: async (url) => {
      if (String(url).includes("/x/web-interface/view")) {
        return createFetchResponse({ code: 0, data: { pages: [{ page: 1, part: "Intro", cid: 101 }] } });
      }
      return createFetchResponse({
        code: 0,
        data: {
          quality: 80,
          accept_quality: [120, 80],
          accept_description: ["4K", "1080P"],
          dash: {
            video: [{ id: 80, width: 1920, height: 1080, codecs: "hev1.1.6.L153.B0", baseUrl: "https://cdn.example.com/video-80.m4s" }],
            audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }]
          }
        }
      });
    }
  });

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  const result = await service.loadAudioOptions({ kind: "video", itemId: "page:1", qn: 120 });

  assert.equal(result.data.selectedVideo.fellBack, true);
  assert.equal(result.data.selectedVideo.qn, 80);
  assert.equal(service.getState().selection.qn, 80);
});

test("extractSample surfaces a redacted FFmpeg diagnostic on conversion failure", async () => {
  const fsMock = createFsMock();
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    fetch: createFixtureFetch({
      metadataPayload: {
        code: 0,
        data: { title: "Voice Study", pages: [{ page: 1, part: "Intro", cid: 101 }] }
      },
      playPayload: {
        code: 0,
        data: { dash: { audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }] } }
      }
    }),
    downloadBinary: async ({ destinationPath }) => {
      await fsMock.promises.writeFile(destinationPath, Buffer.from("not-audio"));
    },
    runFfmpeg: async () => {
      throw new Error("FFmpeg exited with code 1: Error opening <local-file>");
    }
  });

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  await service.loadAudioOptions({ kind: "video", itemId: "page:1" });
  const result = await service.extractSample({ sampleName: "Failure Case" });

  assert.equal(result.success, false);
  assert.equal(result.error, "FFmpeg exited with code 1: Error opening <local-file>");
  assert.equal(service.getState().error, result.error);
});

test("cancelExtract aborts an active audio download", async () => {
  const fsMock = createFsMock();
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    fetch: createFixtureFetch({
      metadataPayload: {
        code: 0,
        data: {
          title: "Voice Study",
          pages: [{ page: 1, part: "Intro", cid: 101 }]
        }
      },
      playPayload: {
        code: 0,
        data: {
          dash: {
            audio: [{ id: 30280, baseUrl: "https://cdn.example.com/audio.m4s" }]
          }
        }
      }
    }),
    now: () => 1713657600001,
    defaultOutputDirectory: path.join("D:", "code", "tts", "data", "inputs", "bilibili"),
    downloadBinary: ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    })
  });

  await service.parseLink({ url: "https://www.bilibili.com/video/BV1xK4y1m7aA" });
  await service.loadAudioOptions({ kind: "video", itemId: "page:1" });

  const extracting = service.extractSample({ sampleName: "Cancelable" });
  const cancelResult = service.cancelExtract();
  const result = await extracting;

  assert.equal(cancelResult.success, true);
  assert.equal(result.success, false);
  assert.equal(result.error, "Extraction cancelled");
  assert.equal(service.getState().taskStage, "cancelled");
});

test("extractLocalSample clips the downloaded MP4 without contacting a Bilibili stream", async () => {
  const inputPath = path.join("D:", "downloads", "saved-video.mp4");
  const outputDirectory = path.join("D:", "code", "tts", "data", "inputs", "bilibili");
  const fsMock = createFsMock({ [inputPath]: Buffer.from("mp4") });
  const ffmpegCalls = [];
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    now: () => 1713657600000,
    defaultOutputDirectory: outputDirectory,
    getFfmpegPath: () => "C:\\ffmpeg\\bin\\ffmpeg.exe",
    runFfmpeg: async (input) => {
      ffmpegCalls.push(input);
      await fsMock.promises.writeFile(input.outputPath, Buffer.from("RIFFwav"));
    },
    readWavMetadata: () => ({ sampleRate: 24000, durationSeconds: 6.5 })
  });

  const result = await service.extractLocalSample({
    inputPath,
    startSeconds: 10,
    endSeconds: 16.5,
    sampleName: "Selected clip"
  });

  assert.equal(result.success, true);
  assert.deepEqual(ffmpegCalls, [{
    ffmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe",
    inputPath,
    outputPath: path.join(outputDirectory, `${outputTimestamp(1713657600000)}-Selected clip.wav`),
    startSeconds: 10,
    endSeconds: 16.5,
    sampleRate: 24000,
    channels: 1
  }]);
  assert.deepEqual(toPlain(result.data), {
    audioPath: path.join(outputDirectory, `${outputTimestamp(1713657600000)}-Selected clip.wav`),
    durationSeconds: 6.5,
    sampleRate: 24000
  });
});

test("runFfmpeg converts an absolute selection end into an output duration", async () => {
  const service = new BilibiliSamplerService({ app: createTestApp() });
  let command = null;
  service.runFfmpegCommand = async (ffmpegPath, args) => { command = { ffmpegPath, args }; };

  await service.runFfmpeg({
    ffmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe",
    inputPath: "C:\\media\\source.mp4",
    outputPath: "C:\\media\\clip.wav",
    startSeconds: 10,
    endSeconds: 18,
    sampleRate: 24000,
    channels: 1
  });

  assert.deepEqual(command, {
    ffmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe",
    args: [
      "-y",
      "-ss",
      "10",
      "-i",
      "C:\\media\\source.mp4",
      "-t",
      "8",
      "-vn",
      "-map",
      "0:a:0",
      "-map_metadata",
      "-1",
      "-ac",
      "1",
      "-ar",
      "24000",
      "-c:a",
      "pcm_s16le",
      "C:\\media\\clip.wav"
    ]
  });
});

test("readWavMetadata parses WAV duration even when preceded by odd-sized LIST metadata chunks", () => {
  const fmtChunk = Buffer.alloc(16);
  fmtChunk.writeUInt16LE(1, 0); // PCM
  fmtChunk.writeUInt16LE(1, 2); // mono
  fmtChunk.writeUInt32LE(48000, 4); // sampleRate
  fmtChunk.writeUInt32LE(48000 * 2, 8); // byteRate
  fmtChunk.writeUInt16LE(2, 12); // blockAlign
  fmtChunk.writeUInt16LE(16, 14); // bitsPerSample

  // Odd-length LIST payload (5 bytes) must be followed by a 1-byte RIFF pad.
  const listPayload = Buffer.from("INFO!");
  const listHeader = Buffer.alloc(8);
  listHeader.write("LIST", 0, "ascii");
  listHeader.writeUInt32LE(listPayload.length, 4);

  const dataByteLength = 48000 * 2 * 2; // 2.0 seconds
  const dataHeader = Buffer.alloc(8);
  dataHeader.write("data", 0, "ascii");
  dataHeader.writeUInt32LE(dataByteLength, 4);
  const dataPayload = Buffer.alloc(dataByteLength);

  const fmtHeader = Buffer.alloc(8);
  fmtHeader.write("fmt ", 0, "ascii");
  fmtHeader.writeUInt32LE(fmtChunk.length, 4);

  const waveBody = Buffer.concat([
    Buffer.from("WAVE", "ascii"),
    fmtHeader,
    fmtChunk,
    listHeader,
    listPayload,
    Buffer.from([0]),
    dataHeader,
    dataPayload
  ]);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write("RIFF", 0, "ascii");
  riffHeader.writeUInt32LE(waveBody.length, 4);
  const wavBuffer = Buffer.concat([riffHeader, waveBody]);

  const fsMock = createFsMock({ "C:\\clip.wav": wavBuffer });
  const metadata = readWavMetadata("C:\\clip.wav", fsMock);

  assert.equal(metadata.sampleRate, 48000);
  assert.equal(metadata.durationSeconds, 2);
});

test("parseBilibiliLink accepts share text and bare BV ids, and parseLink resolves b23.tv short links", async () => {
  assert.equal(parseBilibiliLink("【试听素材】 https://www.bilibili.com/video/BV1xK4y1m7aA/?p=3")?.bvid, "BV1xK4y1m7aA");
  assert.equal(parseBilibiliLink("【试听素材】 https://www.bilibili.com/video/BV1xK4y1m7aA/?p=3")?.page, 3);
  assert.equal(parseBilibiliLink("BV1xK4y1m7aA")?.bvid, "BV1xK4y1m7aA");
  assert.equal(parseBilibiliLink("https://evil.example/video/BV1xK4y1m7aA"), null);

  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fetch: async (url) => {
      const normalized = String(url);
      if (normalized.startsWith("https://b23.tv/")) {
        return {
          ok: true,
          status: 200,
          url: "https://www.bilibili.com/video/BV1xK4y1m7aA?p=1",
          headers: { get: () => null }
        };
      }
      if (normalized.includes("/x/web-interface/view")) {
        return createFetchResponse({
          code: 0,
          data: { title: "Short Link Study", pages: [{ page: 1, part: "P1", cid: 101 }] }
        });
      }
      throw new Error(`Unexpected url: ${normalized}`);
    }
  });

  const parsed = await service.parseLink({ url: "【分享】 https://b23.tv/abc123" });
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.bvid, "BV1xK4y1m7aA");
  assert.equal(parsed.data.title, "Short Link Study");
});

test("extractLocalSample forwards stereo and custom sampleRate for clean vocal separation", async () => {
  const inputPath = path.join("D:", "downloads", "bgm-video.mp4");
  const outputDirectory = path.join("D:", "data", "bilibili", "clips");
  const fsMock = createFsMock({ [inputPath]: Buffer.from("mp4") });
  const ffmpegCalls = [];
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    now: () => 1713657600000,
    getFfmpegPath: () => "C:\\ffmpeg\\bin\\ffmpeg.exe",
    runFfmpeg: async (input) => {
      ffmpegCalls.push(input);
      await fsMock.promises.writeFile(input.outputPath, Buffer.from("RIFFwav"));
    },
    readWavMetadata: () => ({ sampleRate: 44100, durationSeconds: 8 })
  });

  const result = await service.extractLocalSample({
    inputPath,
    outputDirectory,
    startSeconds: 2,
    endSeconds: 10,
    sampleName: "BGM Clip",
    preserveStereo: true,
    sampleRate: 44100
  });

  assert.equal(result.success, true);
  assert.equal(ffmpegCalls[0].channels, 2);
  assert.equal(ffmpegCalls[0].sampleRate, 44100);
});

test("video history keeps local paths in the main process and exposes only safe metadata", async () => {
  const videoPath = path.join("D:", "downloads", "saved-video.mp4");
  const fsMock = createFsMock({ [videoPath]: Buffer.from("mp4") });
  const service = new BilibiliSamplerService({
    app: createTestApp(),
    fs: fsMock,
    createHistoryId: () => "history-1",
    now: () => 1713657600000
  });

  await service.recordVideoHistory({
    videoPath,
    title: "Local Study",
    itemTitle: "Episode 1",
    videoQuality: { qn: 80, label: "1080P" }
  });

  assert.deepEqual(toPlain(service.listVideoHistory()), [{
    id: "history-1",
    title: "Local Study",
    itemTitle: "Episode 1",
    videoQuality: { qn: 80, label: "1080P" },
    fileSizeBytes: 3,
    downloadedAt: "2024-04-21T00:00:00.000Z",
    exists: true
  }]);
  assert.equal(service.getVideoHistoryEntry("history-1").videoPath, videoPath);
});
