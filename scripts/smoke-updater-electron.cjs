// After building the three Electron bundles, run with Node:
// node scripts/smoke-updater-electron.cjs [report-directory]
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");

const repo = path.resolve(__dirname, "..");
const version = require("../package.json").version;
const fixtureTag = "v90.10.0";
const modal = '[role="dialog"][aria-labelledby]:has([role="region"] h3)';
const labels = {
  later: ["Remind me later", "稍后提醒"],
  skip: ["Skip this version", "跳过此版本"],
  install: ["Install now", "立即安装"],
  cancel: ["Cancel download", "取消下载"],
  check: ["Check for updates", "检查更新"],
  getLogs: ["Get logs", "获取日志"],
  saveLogs: ["Save diagnostic bundle", "保存诊断包"],
  saved: ["Diagnostic bundle saved", "诊断包已保存"],
  settings: ["Settings", "环境设置", "设置"],
  about: ["About & updates", "关于与更新", "关于"],
  current: ["You’re up to date", "当前已是最新版本"],
  failed: ["Update check failed. Try again later.", "检查更新失败，请稍后再试"],
  downloadFailed: ["Download failed. Try again later.", "下载更新失败，请稍后再试"],
  disabled: ["Update checks are disabled in development mode.", "开发模式未启用更新检查。"],
};

async function runElectron(phase, reportDir) {
  const { app, BrowserWindow, dialog } = require("electron");
  if (phase === "disabled") dialog.showSaveDialog = async () => ({
    canceled: false, filePath: path.join(process.env.MOMENTUM_HOME, "diagnostics.zip"),
  });
  app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1");
  app.commandLine.appendSwitch("no-proxy-server");
  app.disableHardwareAcceleration();
  // The bootstrap is a stand-alone Electron script, so read the real package's version.
  app.getVersion = () => version;
  const watchdog = setTimeout(() => finish(new Error(`${phase}: UI smoke exceeded 35 seconds`)), 35_000);
  let win;
  function finish(error) {
    clearTimeout(watchdog);
    const report = { phase, ok: !error, ...(error ? { error: error.stack } : {}) };
    if (reportDir) fs.writeFileSync(path.join(reportDir, `${phase}.json`), JSON.stringify(report, null, 2));
    console.log("[updater UI]", JSON.stringify(report));
    app.exit(error ? 1 : 0);
  }
  const loadURL = BrowserWindow.prototype.loadURL;
  BrowserWindow.prototype.loadURL = function (url, ...args) {
    if (url.startsWith("http://localhost:5173")) {
      const { pathToFileURL } = require("node:url");
      url = pathToFileURL(path.join(repo, "app/renderer/dist/index.html")).href + new URL(url).hash;
    }
    return loadURL.call(this, url, ...args);
  };
  app.on("browser-window-created", (_event, window) => {
    if (win) return;
    win = window;
    win.hide();
    win.webContents.openDevTools = () => {};
    win.webContents.setBackgroundThrottling(false);
    win.webContents.once("did-finish-load", () => flow().then(() => finish(), finish));
    win.webContents.on("render-process-gone", (_event, details) => finish(new Error(details.reason)));
    win.webContents.on("did-fail-load", (_event, code, description) => finish(new Error(`${code} ${description}`)));
  });
  const js = code => win.webContents.executeJavaScript(code, true);
  async function until(label, probe, timeout = 14_000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await probe()) return;
      await sleep(30);
    }
    const body = await js("document.body.innerText.slice(-750)");
    throw new Error(`${phase}: timed out waiting for ${label}\n${body}`);
  }
  const query = (selector, expression) => js(`document.querySelector(${JSON.stringify(selector)})${expression}`);
  const hasModal = () => query(modal, " !== null");
  const press = key => until(`button ${key}`, () => js(`(() => {
    const labels = ${JSON.stringify(labels[key])};
    const button = [...document.querySelectorAll("button")].find(el => !el.disabled && el.getClientRects().length
      && labels.includes(el.getAttribute("aria-label") || el.textContent.trim()));
    button?.click();
    return !!button;
  })()`));
  const hasText = key => js(`${JSON.stringify(labels[key])}.some(text => document.body.innerText.includes(text))`);
  async function settings() {
    await press("settings");
    await press("about");
    await until("installed version in About", () => js(`document.body.innerText.includes("v${version}")`));
  }
  async function flow() {
    await until("preload", () => js("!!window.electronAPI?.app"));
    if (phase === "later" || phase === "skip") {
      await until("startup update modal", hasModal);
      assert.ok(await query(modal, `?.textContent.includes("v${version} → ${fixtureTag}")`));
      assert.equal(await query(modal, "?.querySelector('time')?.dateTime"), "2026-12-16T12:00:00.000Z");
      assert.equal(await query(modal, "?.querySelector('ul li strong')?.textContent"), "Faster");
      assert.equal(await query(modal, "?.querySelector('pre code')?.textContent.trim()"), "npm run dev");
      assert.equal(await query(modal, "?.querySelectorAll('[href], img, iframe, script').length"), 0);
      if (phase === "skip") await until("download finished", () => js('window.electronAPI.app.getUpdateState().then(state => state.offer?.status === "downloaded")'));
      await press(phase);
      await until("closed modal", async () => !await hasModal());
      if (phase === "later") await until("background download finished", () => js('window.electronAPI.app.getUpdateState().then(state => state.offer?.status === "downloaded")'));
      return;
    }
    if (phase === "download" || phase === "redirect" || phase === "corrupt") {
      if (phase === "download") {
        await sleep(5_500);
        assert.equal(await hasModal(), false, "a skipped release must stay hidden after restarting Electron");
      }
      await settings();
      await press("check");
      await until("manually reopened release", hasModal);
      if (phase === "redirect" || phase === "corrupt") {
        await until("rejected asset", () => hasText("downloadFailed"));
        await win.loadFile(path.join(process.env.MOMENTUM_HOME, "untrusted.html"));
        assert.equal(await js("window.electronAPI.app.checkUpdate()"), "disabled");
        assert.equal(await js("window.electronAPI.app.getUpdateState().then(state => state.offer)"), null);
        return;
      }
      await until("partial download and transfer rate", () => js(`(() => {
        const bar = document.querySelector(${JSON.stringify(modal + ' [role=progressbar]')});
        const percent = Number(bar?.getAttribute('aria-valuenow'));
        return percent > 0 && percent < 100 && bar.parentElement.innerText.includes('MB/s');
      })()`));
      await until("downloaded install action", () => js(`${JSON.stringify(labels.install)}.some(label =>
        [...document.querySelectorAll("button")].some(button => button.textContent.trim() === label))`));
      if (reportDir) {
        await sleep(180);
        fs.writeFileSync(path.join(reportDir, "update-ready.png"), (await win.webContents.capturePage()).toPNG());
      }
      await press("install");
      await until("closed modal after install", async () => !await hasModal());
      assert.equal(win.isDestroyed(), false);
      return;
    }
    if (phase === "cancel") {
      await until("startup update modal", hasModal);
      await press("cancel");
      await until("download cancelled", () => js('window.electronAPI.app.getUpdateState().then(state => state.offer?.status === "available")'));
      await until("re-download button after cancel", () => js(`["立即更新", "Update now"].some(label =>
        [...document.querySelectorAll("button")].some(button => button.textContent.trim() === label))`));
      assert.equal(await hasModal(), true);
      return;
    }
    await settings();
    await press("check");
    await until(phase === "disabled" ? "development status" : "latest-version status", () => hasText(phase === "disabled" ? "disabled" : "current"));
    if (phase === "disabled") {
      assert.equal(await js("window.electronAPI.app.support.updatePreferences().then(p=>p.channel)"), version.includes("-rc.") ? "rc" : "stable");
      assert.equal(await js("window.electronAPI.app.support.updatePreferences({source:'proxy'}).then(p=>p.source)"), "proxy");
      assert.equal(await js("window.electronAPI.app.support.updatePreferences({channel:'rc'}).then(p=>p.channel)"), "rc");
      await press("getLogs");
      await press("saveLogs");
      await until("saved local diagnostic archive", () => hasText("saved"));
      const zip = await require("jszip").loadAsync(fs.readFileSync(path.join(process.env.MOMENTUM_HOME, "diagnostics.zip")), { checkCRC32: true });
      assert.match(await zip.file("REPORT.md").async("string"), /startup/);
      assert.equal(JSON.parse(await zip.file("environment.json").async("string")).update.source, "proxy");
      return;
    }
    if (phase === "manual-status") {
      await press("check");
      await until("manual network error", () => hasText("failed"));
    }
    assert.equal(await hasModal(), false);
  }
  require(path.join(repo, "app/main/dist/main.cjs"));
}

async function runParent() {
  const http = require("node:http");
  const { spawn } = require("node:child_process");
  const { createHash } = require("node:crypto");
  const electron = process.env.MOMENTUM_UI_SMOKE_ELECTRON || require("electron");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-updater-smoke-"));
  const reportDir = process.argv[2] ? path.resolve(process.argv[2]) : "";
  if (reportDir) fs.mkdirSync(reportDir, { recursive: true });
  const settings = { migration: { schemaVersion: 1, nativeConfigVersion: 1 }, project: { setupComplete: true }, mcp: { hidden: ["codegraph", "playwright"] } };
  fs.writeFileSync(path.join(root, "em-settings.json"), JSON.stringify(settings));
  fs.mkdirSync(path.join(root, "agent"));
  fs.writeFileSync(path.join(root, "agent", "mcp.json"), JSON.stringify({ mcpServers: {} }));
  fs.writeFileSync(path.join(root, "untrusted.html"), "<!doctype html><title>Untrusted fixture</title>");
  const bytes = Buffer.alloc(768 * 1024, 86);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const lite = process.env.MOMENTUM_EDITION === "lite";
  const product = lite ? "Momentum-Lite" : "Momentum";
  const exe = `${product}-windows-x64.exe`;
  const releasePath = `/FBxiaomo/Momentum/releases/download/${fixtureTag}`;
  const asset = (name, size) => ({
    name, size, state: "uploaded", digest: `sha256:${sha256}`, browser_download_url: `https://github.com${releasePath}/${name}`,
  });
  const body = "### Fixes\n\n- **Faster** startup\n\n```sh\nnpm run dev\n```\n\n[Read more](https://example.invalid)\n\n<a href='custom:action'>raw link</a><img src='https://example.invalid/image'>";
  const notes = { tag_name: fixtureTag, draft: false, prerelease: false, published_at: "2026-12-16T12:00:00Z",
    body, assets: [asset(exe, bytes.length), ...(lite ? [asset("Momentum-windows-x64.exe", bytes.length)] : [])] };
  let phase;
  let apiCount = 0;
  let mirrorCount = 0;
  let downloads = 0;
  let unexpectedRequests = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/repos/FBxiaomo/Momentum/releases") {
      apiCount++;
      if (phase === "later") {
        res.writeHead(403, { "x-ratelimit-remaining": "0" }).end();
        return;
      }
      if (phase === "manual-status" && apiCount > 1) {
        res.writeHead(503).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(phase === "manual-status" ? [] : [notes]));
    } else if (url.pathname === "/Momentum/releases.json") {
      mirrorCount++;
      if (phase === "later") res.writeHead(200).end(JSON.stringify([notes]));
      else res.writeHead(503).end();
    } else if (url.pathname === `${releasePath}/${exe}`) {
      downloads++;
      if (phase === "redirect") {
        res.writeHead(302, { location: "/unexpected" }).end();
        return;
      }
      const payload = phase === "corrupt" ? Buffer.alloc(bytes.length, 99) : bytes;
      res.writeHead(200, { "content-length": bytes.length });
      let offset = 0;
      const timer = setInterval(() => {
        const next = Math.min(offset + 32 * 1024, bytes.length);
        res.write(payload.subarray(offset, next));
        offset = next;
        if (offset === bytes.length) res.end();
      }, 70);
      res.once("close", () => clearInterval(timer));
    } else {
      unexpectedRequests++;
      res.writeHead(404).end();
    }
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const mockUrl = `http://127.0.0.1:${server.address().port}`;
    for (phase of ["later", "skip", "download", "cancel", "redirect", "corrupt", "manual-status", "disabled"]) {
      apiCount = 0;
      mirrorCount = 0;
      downloads = 0;
      if (phase === "cancel") fs.rmSync(path.join(root, "electron", "update-mock-skips.json"), { force: true });
      await new Promise((resolve, reject) => {
        const child = spawn(electron, [__filename], {
          cwd: repo, stdio: "inherit", windowsHide: true,
          env: {
            ...process.env, MOMENTUM_HOME: root, MOMENTUM_UPDATE_MOCK_URL: phase === "disabled" ? "" : mockUrl,
            MOMENTUM_UI_SMOKE_PHASE: phase, MOMENTUM_UI_SMOKE_REPORT_DIR: reportDir,
          },
        });
        child.once("error", reject);
        child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`${phase}: Electron exited with ${code ?? signal}`)));
      });
      const filesDir = path.join(root, "electron", "update-mock-downloads");
      const downloaded = path.join(filesDir, `${product}-90.10.0-windows-x64.exe`);
      if (phase === "later" || phase === "download") {
        assert.deepEqual(fs.readFileSync(downloaded), bytes);
        if (process.platform === "win32") assert.match(fs.readFileSync(`${downloaded}:Zone.Identifier`, "utf8"), /ZoneId=3/);
        assert.deepEqual([apiCount, downloads], phase === "later" ? [1, 1] : [2, 1]);
      }
      if (phase === "skip") {
        assert.deepEqual([apiCount, downloads], [1, 0]);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "electron", "update-mock-skips.json"), "utf8")), [fixtureTag.slice(1)]);
      }
      if (phase === "skip" || phase === "download") fs.unlinkSync(downloaded);
      if (phase === "cancel") {
        assert.ok(downloads >= 1);
        assert.deepEqual(fs.readdirSync(filesDir), []);
      }
      if (phase === "redirect" || phase === "corrupt") {
        assert.deepEqual([downloads, unexpectedRequests], [1, 0]);
        assert.deepEqual(fs.readdirSync(filesDir), []);
      }
      if (phase === "manual-status") assert.equal(apiCount, 2);
      assert.equal(mirrorCount, phase === "later" || phase === "manual-status" ? 1 : 0);
      if (phase === "disabled") assert.equal(apiCount, 0);
    }
    console.log("Passed: eight isolated Electron launches, including install-ready UI, download cancellation, streamed checksum-verified mock download and blocked redirect.");
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.versions.electron) {
  void runElectron(process.env.MOMENTUM_UI_SMOKE_PHASE, process.env.MOMENTUM_UI_SMOKE_REPORT_DIR);
} else {
  runParent().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
