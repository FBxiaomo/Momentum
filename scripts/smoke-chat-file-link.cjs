// 用临时预加载包运行，不覆盖正在开发的桌面客户端。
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
    require("esbuild").buildSync(require("./build.cjs").preloadOptions({ outfile: path.join(dir, "preload.cjs") }));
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
    preload: path.join(process.argv[2], "preload.cjs"),
    contextIsolation: true, sandbox: true, offscreen: true, backgroundThrottling: false,
  } });
  const wc = win.webContents;
  const project = "C:/ExampleFixtures/示例项目";
  const target = "C:/ExampleFixtures/外部交付/演示 页面/index.html";
  const calls = [];
  ipcMain.handle("file:openChatFileLink", (_e, data) => {
    calls.push(data);
    return { kind: "opened" };
  });
  const markup = `<!doctype html><meta charset="utf-8">
    <div class="chat-workspace">
    <a href="#" class="chat-file-link" data-chat-file-path="${target}"><strong>index.html</strong></a>
    <div data-context-menu data-chat-file-path="${target}" hidden>
      <button data-chat-file-action="browser">Browser</button>
    </div></div>
    <script>
      window.results = [];
      const link = document.querySelector('a');
      const menu = document.querySelector('[data-context-menu]');
      link.addEventListener('contextmenu', e => { e.preventDefault(); menu.hidden = false; });
      document.addEventListener('click', async e => {
        e.preventDefault();
        const action = e.target.closest("button")?.dataset.chatFileAction;
        const send = (path, requested = action) => window.electronAPI.file.openChatFileLink(${JSON.stringify(project)}, path, "session", requested);
        const path = link.dataset.chatFilePath;
        const results = await Promise.all([send(path + ".other"), send(path, "reveal"), send(path), send(path)]);
        window.results.push(results.map(r => r.kind));
      });
    </script>`;
  await win.loadURL("data:text/html;charset=UTF-8," + encodeURIComponent(markup));
  const js = source => wc.executeJavaScript(source);
  const expectResults = async (count, action) => {
    for (let i = 0; i < 100 && await js("window.results.length") < count; i++) await delay(20);
    const results = await js("window.results");
    assert.equal(results.length, count, JSON.stringify(results));
    assert.deepEqual(results.at(-1), ["error", "error", action ? "opened" : "error", "error"]);
    if (action) {
      assert.equal(calls.at(-1).project, project);
      assert.equal(calls.at(-1).path, target);
      assert.equal(calls.at(-1).action, action);
    }
  };
  await js("document.querySelector('strong').click()");
  await expectResults(1);
  wc.sendInputEvent({ type: "mouseDown", button: "left", x: 20, y: 15, clickCount: 1 });
  wc.sendInputEvent({ type: "mouseUp", button: "left", x: 20, y: 15, clickCount: 1 });
  await expectResults(2, "open");
  await js("document.querySelector('a').focus()");
  wc.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
  wc.sendInputEvent({ type: "char", keyCode: "\r" });
  wc.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
  await expectResults(3, "open");
  assert.equal(calls.length, 2);
  const mouse = async (selector, button) => {
    const pos = await js(`(() => {
      const box = document.querySelector('${selector}').getBoundingClientRect();
      return { x: Math.round(box.left + 6), y: Math.round(box.top + 6) };
    })()`);
    for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, button, ...pos, clickCount: 1 });
    await delay(100);
  };
  await js("document.querySelector('a').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))");
  await mouse("button", "left");
  await expectResults(4);
  assert.equal(calls.length, 2);
  await mouse("strong", "right");
  assert.equal(calls.length, 2);
  await mouse("button", "left");
  await expectResults(5, "browser");
  await mouse("button", "left");
  await expectResults(6);
  assert.equal(calls.length, 3);
  console.log("Passed: link and menu actions require a matching, single-use activation");
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
