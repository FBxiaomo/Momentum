// 临时密钥、内存补丁源、真实 Electron 窗口与正式 preload；不读写用户的 Momentum 数据。
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { setTimeout: delay } = require("node:timers/promises");

if (!process.versions.electron) {
  const { mainOptions, preloadOptions } = require("./build.cjs");
  const root = path.resolve(__dirname, "..");
  fs.mkdirSync(path.join(root, "temp"), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "temp", "ui-patch-test-"));
  try {
    const esbuild = require("esbuild");
    esbuild.buildSync(preloadOptions({ outfile: path.join(dir, "preload.cjs") }));
    esbuild.buildSync(mainOptions({
      entryPoints: undefined, outfile: path.join(dir, "runtime.cjs"),
      stdin: { contents: 'export * from "./ui-patch-runtime";export * from "./ui-patch-store";',
        resolveDir: path.join(root, "app/main/services"), loader: "ts" },
    }));
    const env = { ...process.env, MOMENTUM_HOME: dir };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = require("node:child_process").spawnSync(require("electron"), [__filename, dir],
      { env, windowsHide: true, stdio: "inherit", timeout: 65_000 });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); }
  return;
}

const { app, BrowserWindow } = require("electron");
const dir = process.argv[2];
app.setPath("userData", dir);
app.disableHardwareAcceleration();
const timeout = setTimeout(() => app.exit(2), 55_000);
app.whenReady().then(async () => {
  const { UiPatchRuntime, UiPatchStore } = require(path.join(dir, "runtime.cjs"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const builtinDir = path.join(dir, "renderer");
  const options = { dir: path.join(dir, "patches"), builtinDir, baseVersion: "1.2.3", channel: "stable",
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
  const entry = pathToFileURL(path.join(builtinDir, "index.html")).href;
  const store = new UiPatchStore(options);
  const html = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./assets/base.css"><body><script type="module" src="./assets/view.js"></script>';
  const css = "body{color:rgb(1,2,3)}";
  const script = revision => [
    'const patch = window.electronAPI.app.support.uiPatch;',
    'patch.onPrepare(async () => !window.block);',
    'const actual = await patch.ready();',
    'document.title = "' + revision + ':" + actual;',
  ].join("\n");
  fs.mkdirSync(path.join(builtinDir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(builtinDir, "index.html"), html);
  fs.writeFileSync(path.join(builtinDir, "assets/base.css"), css);
  fs.writeFileSync(path.join(builtinDir, "assets/view.js"), script(0));
  const blobs = new Map();
  const fetched = [];
  function manifest(revision, code) {
    const files = Object.entries({ "index.html": html, "assets/base.css": css, "assets/view.js": code })
      .map(([name, value]) => {
        const bytes = Buffer.from(value);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        blobs.set(sha256, bytes);
        return { path: name, size: bytes.length, sha256 };
      });
    const payload = JSON.stringify({ schema: 1, channel: "stable", baseVersion: "1.2.3", revision, files });
    return JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), privateKey).toString("base64") });
  }
  let latest = manifest(1, script(1)), busy = true;
  const host = new UiPatchRuntime(entry, store, async () => ({
    manifest: async () => latest, blob: async hash => { fetched.push(hash); return blobs.get(hash); },
  }), () => busy);
  await host.start();
  const windows = [];
  for (const suffix of ["#/project/one", "#/project/two"]) {
    const win = new BrowserWindow({ show: false, webPreferences: {
      preload: path.join(dir, "preload.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: false,
    } });
    windows.push(win);
    host.track(win.webContents);
    await win.loadURL(entry + suffix);
    await win.webContents.executeJavaScript('sessionStorage.setItem("route",location.hash)');
  }
  const waitFor = async (title, ms = 6000) => {
    const deadline = Date.now() + ms;
    while (windows.some(w => w.webContents.getTitle() !== title)) {
      if (Date.now() >= deadline) throw Error("Expected " + title + ", got " + windows.map(w => w.webContents.getTitle()));
      await delay(50);
    }
  };
  await waitFor("0:0");
  await host.check();
  assert.equal(fetched.length, 1, "only changed JS downloaded");
  busy = false;
  await windows[1].webContents.executeJavaScript("window.block=true");
  await host.check(false);
  await delay(300);
  assert.ok(windows.every(w => w.webContents.getTitle() === "0:0"));
  await windows[1].webContents.executeJavaScript("window.block=false");
  await host.check(false);
  await waitFor("1:1");
  await delay(2100);
  for (const win of windows) {
    assert.ok(await win.webContents.executeJavaScript('sessionStorage.getItem("route") === location.hash && getComputedStyle(document.body).color === "rgb(1, 2, 3)"'));
  }
  assert.equal((await new UiPatchStore(options).restore())?.revision, 1);
  latest = manifest(2, 'document.title = "unhealthy"');
  await host.check();
  await waitFor("unhealthy");
  await waitFor("1:1", 26000);
  await delay(1800);
  await host.check();
  assert.equal(fetched.length, 2, "rejected revision was retried");
  assert.equal((await new UiPatchStore(options).restore())?.revision, 1);
  console.log("PASS: incremental download, busy gates, two windows, same origin, revision receipt, failed boot rollback");
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
