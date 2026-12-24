// Run with Node after build:preload. Intercept the launch in an isolated Electron process.
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-link-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const result = require("node:child_process").spawnSync(require("electron"), [__filename, dir],
      { env, windowsHide: true, stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  return;
}
const { app, BrowserWindow, ipcMain } = require("electron");
app.setPath("userData", process.argv[2]);
const timeout = setTimeout(() => app.exit(2), 20000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: {
    preload: path.resolve(__dirname, "../app/preload/dist/preload.cjs"),
    contextIsolation: true, sandbox: true, offscreen: true, backgroundThrottling: false,
  } });
  const wc = win.webContents;
  const target = "D:/其他文件/想法/UI动画/Encre/语音胶囊/index.html";
  const calls = [];
  ipcMain.handle("file:openChatFileLink", (_e, data) => {
    calls.push(data);
    return { kind: "opened" };
  });
  const markup = `<!doctype html><meta charset="utf-8">
    <a href="#" class="chat-file-link" data-chat-file-path="${target}"><strong>index.html</strong></a>
    <script>
      window.results = [];
      const link = document.querySelector('a');
      document.addEventListener('click', async e => {
        e.preventDefault();
        const send = path => window.electronAPI.file.openChatFileLink("D:/My_Mods/shengmo", path);
        const path = link.dataset.chatFilePath;
        const results = await Promise.all([send(path + ".other"), send(path), send(path)]);
        window.results.push(results.map(r => r.kind));
      });
    </script>`;
  await win.loadURL("data:text/html;charset=UTF-8," + encodeURIComponent(markup));
  const js = source => wc.executeJavaScript(source);
  const expectResults = async count => {
    for (let i = 0; i < 100 && await js("window.results.length") < count; i++) await delay(20);
    const results = await js("window.results");
    assert.equal(results.length, count, JSON.stringify(results));
    assert.deepEqual(results.at(-1), ["error", count === 1 ? "error" : "opened", "error"]);
    assert.equal(calls.length, count - 1);
    if (count > 1) assert.equal(calls.at(-1).path, target);
  };
  await js("document.querySelector('strong').click()");
  await expectResults(1);
  wc.sendInputEvent({ type: "mouseDown", button: "left", x: 20, y: 15, clickCount: 1 });
  wc.sendInputEvent({ type: "mouseUp", button: "left", x: 20, y: 15, clickCount: 1 });
  await expectResults(2);
  await js("document.querySelector('a').focus()");
  wc.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
  wc.sendInputEvent({ type: "char", keyCode: "\r" });
  wc.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
  await expectResults(3);
  console.log("Passed: one IPC per mouse or keyboard activation, no synthetic or mismatched opens");
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
