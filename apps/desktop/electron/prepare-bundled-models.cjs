const { createHash } = require("node:crypto");
const fsSync = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const DEEPFILTERNET3_VERSION = "v0.5.6";

// Verified against upstream Rikorose/DeepFilterNet v0.5.6 release assets and
// main branch ONNX archive. Any downloaded or cached file must match both size
// and SHA-256 before being bundled into Electron extraResources.
const BUNDLED_DEEPFILTERNET3_ASSETS = [
  {
    id: "deep-filter-binary",
    fileName: "deep-filter.exe",
    expectedSize: 26912256,
    sha256: "75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915",
    urls: [
      "https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe",
      "https://ghfast.top/https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe",
      "https://gh-proxy.com/https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe"
    ]
  },
  {
    id: "deepfilternet3-onnx-archive",
    fileName: "DeepFilterNet3_onnx.tar.gz",
    expectedSize: 7983136,
    sha256: "c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616",
    urls: [
      "https://raw.githubusercontent.com/Rikorose/DeepFilterNet/main/models/DeepFilterNet3_onnx.tar.gz",
      "https://github.com/Rikorose/DeepFilterNet/raw/main/models/DeepFilterNet3_onnx.tar.gz",
      "https://ghfast.top/https://github.com/Rikorose/DeepFilterNet/raw/main/models/DeepFilterNet3_onnx.tar.gz",
      "https://gh-proxy.com/https://github.com/Rikorose/DeepFilterNet/raw/main/models/DeepFilterNet3_onnx.tar.gz"
    ]
  }
];

async function fileSha256(filePath) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = fsSync.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return hash.digest("hex").toLowerCase();
}

async function verifyAssetFile(filePath, asset) {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return { valid: false, reason: "missing" };
  }
  if (!stat.isFile()) {
    return { valid: false, reason: "not_a_file" };
  }
  if (typeof asset.expectedSize === "number" && asset.expectedSize > 0 && stat.size !== asset.expectedSize) {
    return { valid: false, reason: `size_mismatch:${stat.size}!=${asset.expectedSize}` };
  }
  if (asset.sha256) {
    const actual = await fileSha256(filePath);
    if (actual !== asset.sha256.toLowerCase()) {
      return { valid: false, reason: `sha256_mismatch:${actual}` };
    }
    return { valid: true, size: stat.size, sha256: actual };
  }
  return { valid: true, size: stat.size, sha256: null };
}

function buildLocalCacheCandidates(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const desktopRoot = options.desktopRoot || path.resolve(__dirname, "..");
  const workspaceRoot = options.workspaceRoot || path.resolve(desktopRoot, "..", "..");
  const rawDirs = [];

  if (typeof env.OPEN_TTS_BUNDLED_MODELS_CACHE === "string" && env.OPEN_TTS_BUNDLED_MODELS_CACHE.trim()) {
    const cacheRoot = path.resolve(env.OPEN_TTS_BUNDLED_MODELS_CACHE.trim());
    rawDirs.push(path.join(cacheRoot, "DeepFilterNet3"));
    rawDirs.push(cacheRoot);
  }

  for (const explicit of options.cacheDirs || []) {
    if (typeof explicit === "string" && explicit.trim()) {
      const resolved = path.resolve(explicit.trim());
      rawDirs.push(path.join(resolved, "DeepFilterNet3"));
      rawDirs.push(resolved);
    }
  }

  if (options.useDefaultLocalCaches !== false) {
    if (typeof env.OPEN_TTS_MODEL_STORE_ROOT === "string" && env.OPEN_TTS_MODEL_STORE_ROOT.trim()) {
      rawDirs.push(path.join(path.resolve(env.OPEN_TTS_MODEL_STORE_ROOT.trim()), "DeepFilterNet3"));
    }
    if (platform === "win32") {
      rawDirs.push(path.resolve("D:\\open-tts\\models\\DeepFilterNet3"));
    }
    rawDirs.push(path.join(workspaceRoot, "models", "DeepFilterNet3"));
  }

  const unique = [];
  const seen = new Set();
  for (const dir of rawDirs) {
    const key = dir.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(dir);
    }
  }
  return unique;
}

async function downloadFileFromMirrors(urls, destinationPath, asset, options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("当前 Node 运行时不支持 fetch，无法下载随包模型。");
  }
  const timeoutMs = options.timeoutMs ?? 120_000;
  const partPath = `${destinationPath}.${process.pid}.part`;
  const errors = [];

  await fs.mkdir(path.dirname(destinationPath), { recursive: true });

  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        headers: { "User-Agent": "OpenTTS-Studio-Packager/1.0" },
        redirect: "follow",
        signal: controller.signal
      });
      if (!response || !response.ok) {
        throw new Error(`HTTP ${response ? response.status : "no_response"}`);
      }

      if (response.body && typeof response.body.getReader === "function") {
        await pipeline(Readable.fromWeb(response.body), fsSync.createWriteStream(partPath));
      } else if (typeof response.arrayBuffer === "function") {
        const buffer = Buffer.from(await response.arrayBuffer());
        await fs.writeFile(partPath, buffer);
      } else {
        throw new Error("响应体不可读");
      }

      const check = await verifyAssetFile(partPath, asset);
      if (!check.valid) {
        throw new Error(`文件校验失败（${check.reason}）`);
      }

      await fs.rename(partPath, destinationPath);
      return { source: "download", url, size: check.size, sha256: check.sha256 };
    } catch (error) {
      errors.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
      await fs.rm(partPath, { force: true }).catch(() => {});
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`无法下载随包资产 ${asset.fileName}：${errors.join(" | ")}`);
}

async function prepareAsset(asset, modelDir, cacheDirs, options = {}) {
  const targetPath = path.join(modelDir, asset.fileName);

  const existing = await verifyAssetFile(targetPath, asset);
  if (existing.valid) {
    return {
      fileName: asset.fileName,
      targetPath,
      source: "reused",
      size: existing.size,
      sha256: existing.sha256
    };
  }

  for (const cacheDir of cacheDirs) {
    const candidate = path.join(cacheDir, asset.fileName);
    if (path.resolve(candidate) === path.resolve(targetPath)) {
      continue;
    }
    const verified = await verifyAssetFile(candidate, asset);
    if (!verified.valid) {
      continue;
    }
    await fs.mkdir(modelDir, { recursive: true });
    const tempCopy = `${targetPath}.${process.pid}.copy.tmp`;
    try {
      await fs.copyFile(candidate, tempCopy);
      const copiedCheck = await verifyAssetFile(tempCopy, asset);
      if (!copiedCheck.valid) {
        throw new Error(`复制后校验失败（${copiedCheck.reason}）`);
      }
      await fs.rename(tempCopy, targetPath);
      return {
        fileName: asset.fileName,
        targetPath,
        source: "cache",
        cachePath: candidate,
        size: copiedCheck.size,
        sha256: copiedCheck.sha256
      };
    } catch {
      await fs.rm(tempCopy, { force: true }).catch(() => {});
    }
  }

  const downloaded = await downloadFileFromMirrors(asset.urls, targetPath, asset, options);
  return {
    fileName: asset.fileName,
    targetPath,
    source: downloaded.source,
    url: downloaded.url,
    size: downloaded.size,
    sha256: downloaded.sha256
  };
}

async function prepareBundledModels(options = {}) {
  const desktopRoot = options.desktopRoot || path.resolve(__dirname, "..");
  const targetRoot = options.targetRoot || path.join(desktopRoot, ".runtime", "bundled-models");
  const modelDir = path.join(targetRoot, "DeepFilterNet3");
  const assets = options.assets || BUNDLED_DEEPFILTERNET3_ASSETS;
  const cacheDirs = buildLocalCacheCandidates({ ...options, desktopRoot });
  const optional = Boolean(options.optional);

  await fs.mkdir(modelDir, { recursive: true });

  const preparedAssets = [];
  try {
    for (const asset of assets) {
      const result = await prepareAsset(asset, modelDir, cacheDirs, options);
      preparedAssets.push(result);
    }
  } catch (error) {
    if (optional) {
      return {
        ok: false,
        skipped: true,
        targetRoot,
        modelDir,
        error: error instanceof Error ? error.message : String(error),
        assets: preparedAssets
      };
    }
    throw error;
  }

  const manifest = {
    schema: "opentts-bundled-model",
    version: 1,
    model_id: "deepfilternet3",
    upstream_release: DEEPFILTERNET3_VERSION,
    prepared_at: new Date().toISOString(),
    assets: preparedAssets.map((item) => ({
      file_name: item.fileName,
      size: item.size,
      sha256: item.sha256,
      source: item.source
    }))
  };
  await fs.writeFile(
    path.join(modelDir, "opentts-bundled-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );

  return {
    ok: true,
    skipped: false,
    targetRoot,
    modelDir,
    assets: preparedAssets
  };
}

function parseCliArgs(argv) {
  const parsed = { optional: false, cacheDirs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--optional") {
      parsed.optional = true;
    } else if (arg === "--cache-dir" && argv[index + 1]) {
      parsed.cacheDirs.push(argv[index + 1]);
      index += 1;
    } else if (arg === "--target-root" && argv[index + 1]) {
      parsed.targetRoot = path.resolve(argv[index + 1]);
      index += 1;
    }
  }
  return parsed;
}

if (require.main === module) {
  const cliOptions = parseCliArgs(process.argv.slice(2));
  prepareBundledModels(cliOptions)
    .then((result) => {
      if (result.skipped) {
        process.stderr.write(`[bundled-models] Optional preparation skipped: ${result.error}\n`);
        return;
      }
      const summary = result.assets.map((item) => `${item.fileName} (${item.source})`).join(", ");
      process.stdout.write(`Prepared bundled DeepFilterNet3: ${result.modelDir} [${summary}]\n`);
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}

module.exports = {
  BUNDLED_DEEPFILTERNET3_ASSETS,
  DEEPFILTERNET3_VERSION,
  buildLocalCacheCandidates,
  downloadFileFromMirrors,
  fileSha256,
  parseCliArgs,
  prepareBundledModels,
  verifyAssetFile
};
