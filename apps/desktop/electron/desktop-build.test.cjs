const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("packaged frontend uses relative asset paths for file loading", () => {
  const distIndex = path.resolve(__dirname, "..", "dist", "index.html");
  const html = fs.readFileSync(distIndex, "utf-8");

  assert.match(html, /src="\.\/assets\//);
  assert.match(html, /href="\.\/assets\//);
  assert.doesNotMatch(html, /src="\/assets\//);
  assert.doesNotMatch(html, /href="\/assets\//);
});

test("desktop package bundles the FFmpeg executable used by Doubao AAC conversion", () => {
  const desktopRoot = path.resolve(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(desktopRoot, "package.json"), "utf-8"));
  const resource = manifest.build.extraResources.find((item) => item.to === "ffmpeg/ffmpeg.exe");

  assert.ok(resource);
  assert.equal(resource.from, "node_modules/ffmpeg-static/ffmpeg.exe");
  assert.ok(fs.existsSync(path.join(desktopRoot, resource.from)));
});

test("desktop package configures an existing Windows multi-resolution app icon", () => {
  const desktopRoot = path.resolve(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(desktopRoot, "package.json"), "utf-8"));
  const configuredIcon = manifest.build?.win?.icon;

  assert.equal(configuredIcon, "icon.ico");
  assert.ok(fs.existsSync(path.join(desktopRoot, "build", configuredIcon)));
});

test("desktop voice avatar packs exist and have valid WebP headers", () => {
  const assetsDir = path.resolve(__dirname, "..", "src", "assets");
  for (const filename of ["voice-avatar-pack-cutout.webp", "voice-avatar-pack-studio.webp"]) {
    const filePath = path.join(assetsDir, filename);
    assert.ok(fs.existsSync(filePath), `missing avatar pack: ${filename}`);
    const header = fs.readFileSync(filePath).subarray(0, 12);
    assert.equal(header.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(header.subarray(8, 12).toString("ascii"), "WEBP");
  }
});

test("desktop package configures bundled DeepFilterNet3 model resource and runtime env", () => {
  const desktopRoot = path.resolve(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(desktopRoot, "package.json"), "utf-8"));
  const resource = manifest.build.extraResources.find((item) => item.to === "workspace/models/bundled");

  assert.ok(resource, "bundled models extraResource mapping is missing");
  assert.equal(resource.from, ".runtime/bundled-models");
  assert.match(manifest.scripts["prepare:bundled-models"], /prepare-bundled-models\.cjs/);
  assert.match(manifest.scripts["prepare:runtime"], /prepare-bundled-models\.cjs/);

  const { buildBackendLaunchOptions, createDesktopPaths } = require("./desktop-runtime.cjs");
  const devPaths = createDesktopPaths(__dirname, path.resolve("D:/code/tts"));
  const devLaunch = buildBackendLaunchOptions(devPaths, 8765);
  assert.equal(
    devLaunch.env.OPEN_TTS_BUNDLED_MODELS_ROOT,
    path.join(path.resolve("D:/code/tts"), "apps", "desktop", ".runtime", "bundled-models")
  );

  const packagedPaths = createDesktopPaths(__dirname, path.resolve("D:/OpenTTS/resources/workspace"), {
    resourcesRoot: path.resolve("D:/OpenTTS/resources"),
    storageRoot: path.resolve("D:/open-tts"),
    dataRoot: path.resolve("D:/open-tts/data"),
    modelStoreRoot: path.resolve("D:/open-tts/models")
  });
  const packagedLaunch = buildBackendLaunchOptions(packagedPaths, 8765);
  assert.equal(
    packagedLaunch.env.OPEN_TTS_BUNDLED_MODELS_ROOT,
    path.join(path.resolve("D:/OpenTTS/resources/workspace"), "models", "bundled")
  );
});
