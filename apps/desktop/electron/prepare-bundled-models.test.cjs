const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  BUNDLED_DEEPFILTERNET3_ASSETS,
  buildLocalCacheCandidates,
  parseCliArgs,
  prepareBundledModels,
  verifyAssetFile
} = require("./prepare-bundled-models.cjs");

function sha256Of(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function makeFakeAssets() {
  const exeBytes = Buffer.from("fake-deep-filter-exe-binary-payload");
  const tarBytes = Buffer.from("fake-deepfilternet3-onnx-tar-gz-payload");
  return {
    exeBytes,
    tarBytes,
    assets: [
      {
        id: "deep-filter-binary",
        fileName: "deep-filter.exe",
        expectedSize: exeBytes.length,
        sha256: sha256Of(exeBytes),
        urls: [
          "https://primary.example/deep-filter.exe",
          "https://mirror.example/deep-filter.exe"
        ]
      },
      {
        id: "deepfilternet3-onnx-archive",
        fileName: "DeepFilterNet3_onnx.tar.gz",
        expectedSize: tarBytes.length,
        sha256: sha256Of(tarBytes),
        urls: [
          "https://primary.example/DeepFilterNet3_onnx.tar.gz",
          "https://mirror.example/DeepFilterNet3_onnx.tar.gz"
        ]
      }
    ]
  };
}

test("default bundled DeepFilterNet3 asset definitions include verified SHA-256 and mirror fallbacks", () => {
  assert.equal(BUNDLED_DEEPFILTERNET3_ASSETS.length, 2);
  const byName = Object.fromEntries(BUNDLED_DEEPFILTERNET3_ASSETS.map((item) => [item.fileName, item]));
  assert.equal(byName["deep-filter.exe"].expectedSize, 26912256);
  assert.equal(byName["deep-filter.exe"].sha256, "75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915");
  assert.ok(byName["deep-filter.exe"].urls.some((u) => u.includes("Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe")));
  assert.equal(byName["DeepFilterNet3_onnx.tar.gz"].expectedSize, 7983136);
  assert.equal(byName["DeepFilterNet3_onnx.tar.gz"].sha256, "c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616");
  assert.ok(byName["DeepFilterNet3_onnx.tar.gz"].urls.some((u) => u.includes("DeepFilterNet3_onnx.tar.gz")));
});

test("prepareBundledModels copies from verified local cache without network calls and reuses on second run", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opentts-bundled-cache-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const { exeBytes, tarBytes, assets } = makeFakeAssets();
  const cacheDir = path.join(root, "cache", "DeepFilterNet3");
  const targetRoot = path.join(root, ".runtime", "bundled-models");
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(path.join(cacheDir, "deep-filter.exe"), exeBytes);
  await fs.writeFile(path.join(cacheDir, "DeepFilterNet3_onnx.tar.gz"), tarBytes);

  let fetchCalls = 0;
  const first = await prepareBundledModels({
    targetRoot,
    assets,
    cacheDirs: [path.join(root, "cache")],
    useDefaultLocalCaches: false,
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("network should not be called when cache hits");
    }
  });

  assert.equal(first.ok, true);
  assert.equal(fetchCalls, 0);
  assert.deepEqual(first.assets.map((item) => item.source), ["cache", "cache"]);

  const manifestPath = path.join(targetRoot, "DeepFilterNet3", "opentts-bundled-manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  assert.equal(manifest.model_id, "deepfilternet3");
  assert.equal(manifest.assets.length, 2);

  // Second run reuses verified target files directly.
  const second = await prepareBundledModels({
    targetRoot,
    assets,
    cacheDirs: [],
    useDefaultLocalCaches: false,
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("network should not be called when target already valid");
    }
  });
  assert.equal(second.ok, true);
  assert.equal(fetchCalls, 0);
  assert.deepEqual(second.assets.map((item) => item.source), ["reused", "reused"]);
});

test("prepareBundledModels ignores corrupted cache and downloads with mirror fallback", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opentts-bundled-dl-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const { exeBytes, tarBytes, assets } = makeFakeAssets();
  const cacheDir = path.join(root, "cache", "DeepFilterNet3");
  const targetRoot = path.join(root, ".runtime", "bundled-models");
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(path.join(cacheDir, "deep-filter.exe"), Buffer.from("corrupted"));

  const requestedUrls = [];
  const fakeFetch = async (url) => {
    requestedUrls.push(url);
    if (url.startsWith("https://primary.example/")) {
      return { ok: false, status: 503 };
    }
    const payload = url.endsWith("deep-filter.exe") ? exeBytes : tarBytes;
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)
    };
  };

  const result = await prepareBundledModels({
    targetRoot,
    assets,
    cacheDirs: [path.join(root, "cache")],
    useDefaultLocalCaches: false,
    fetch: fakeFetch
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.assets.map((item) => item.source), ["download", "download"]);
  assert.deepEqual(requestedUrls, [
    "https://primary.example/deep-filter.exe",
    "https://mirror.example/deep-filter.exe",
    "https://primary.example/DeepFilterNet3_onnx.tar.gz",
    "https://mirror.example/DeepFilterNet3_onnx.tar.gz"
  ]);
  const verified = await verifyAssetFile(path.join(targetRoot, "DeepFilterNet3", "deep-filter.exe"), assets[0]);
  assert.equal(verified.valid, true);
});

test("prepareBundledModels supports --optional fallback when all mirrors fail and strict error otherwise", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opentts-bundled-fail-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const { assets } = makeFakeAssets();
  const failingFetch = async () => ({ ok: false, status: 404 });

  await assert.rejects(
    prepareBundledModels({
      targetRoot: path.join(root, "strict"),
      assets,
      cacheDirs: [],
      useDefaultLocalCaches: false,
      optional: false,
      fetch: failingFetch
    }),
    /无法下载随包资产/
  );

  const optionalResult = await prepareBundledModels({
    targetRoot: path.join(root, "optional"),
    assets,
    cacheDirs: [],
    useDefaultLocalCaches: false,
    optional: true,
    fetch: failingFetch
  });
  assert.equal(optionalResult.ok, false);
  assert.equal(optionalResult.skipped, true);
  assert.match(optionalResult.error, /无法下载随包资产/);
});

test("buildLocalCacheCandidates prioritizes OPEN_TTS_BUNDLED_MODELS_CACHE and parseCliArgs parses flags", () => {
  const candidates = buildLocalCacheCandidates({
    env: { OPEN_TTS_BUNDLED_MODELS_CACHE: "E:/bundled-cache" },
    platform: "win32",
    desktopRoot: "D:/repo/apps/desktop",
    workspaceRoot: "D:/repo"
  });
  assert.equal(candidates[0], path.join(path.resolve("E:/bundled-cache"), "DeepFilterNet3"));
  assert.ok(candidates.includes(path.resolve("D:\\open-tts\\models\\DeepFilterNet3")));

  const cli = parseCliArgs(["--optional", "--cache-dir", "E:/cache", "--target-root", "E:/out"]);
  assert.equal(cli.optional, true);
  assert.deepEqual(cli.cacheDirs, ["E:/cache"]);
  assert.equal(cli.targetRoot, path.resolve("E:/out"));
});
