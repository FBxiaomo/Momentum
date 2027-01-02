// 只在隔离云端环境使用合成项目和会话，不加载个人配置、第三方账号或真实凭据。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
  throw Error("Only available to the hosted QA runner");
}
const home = fs.mkdtempSync(path.join(os.tmpdir(), "mlin-coordination-ui-"));
const project = path.join(home, "shengmo");
fs.mkdirSync(project);
process.env.MOMENTUM_HOME = home;
process.env.PI_CODING_AGENT_DIR = path.join(home, "agent");
const save = (name, value) => fs.writeFileSync(path.join(home, name), JSON.stringify(value));
save("em-settings.json", { setupComplete: true, lastProjectId: "qa-mlin", defaultProjectDir: home, uiLanguage: "zh-CN" });
save("projects.json", { projects: [{ id: "qa-mlin", path: project, name: "shengmo", status: "active", createdAt: Date.now() }] });
app.disableHardwareAcceleration();
const deadline = setTimeout(() => app.exit(2), 105000);

async function until(fn, label) {
  for (let n = 0; n < 240; n++) {
    if (await fn()) return;
    await wait(100);
  }
  throw Error("Timed out waiting for " + label);
}

(async () => {
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const dir = SessionManager.create(project).getSessionDir();
  fs.mkdirSync(dir, { recursive: true });
  const timestamp = new Date().toISOString();
  for (const id of ["qa-first", "qa-second"]) {
    const entries = [
      { type: "session", version: 3, id, timestamp, cwd: project },
      { type: "message", id: "10000001", parentId: null, timestamp,
        message: { role: "user", content: [{ type: "text", text: id }], timestamp: Date.now() } },
      { type: "session_info", id: "10000002", parentId: "10000001", timestamp, name: id },
    ];
    fs.writeFileSync(path.join(dir, id + ".jsonl"), entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
  }
  require("../app/main/dist/main.cjs");
  let win;
  await until(() => {
    win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http://localhost:5173"));
    return !!win;
  }, "workspace");
  const js = source => win.webContents.executeJavaScript(source, true);
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()');
  try {
    await until(() => js('document.querySelectorAll(".pt-session-item").length === 2'), "two sessions");
    await click(".pt-session-item");
    await until(() => js('!!document.querySelector(".pt-session-item.active") && !!document.querySelector(".permission-mode-trigger")'), "project selection");
    const selected = await js('document.querySelector(".pt-session-item.active").textContent');
    for (let n = 0; n < 3; n++) {
      await click(".mlin-sidebar-open");
      await until(() => js('!!document.querySelector(".mlin-sidebar-open[aria-current=page]") && !!document.querySelector("[data-mlin-chat] textarea")'), "Mlin");
      const check = await js('(() => { const pane = document.querySelector("[data-mlin-chat]"); return { selected: document.querySelectorAll(".pt-session-item.active, .pt-project-row.is-current").length, expanded: document.querySelectorAll(".pt-session-item").length, permission: !!pane.querySelector(".permission-mode-trigger"), model: !!pane.querySelector(".model-thinking-trigger"), pet: !!pane.querySelector(".mlin-cat-stage"), process: !!pane.querySelector(".execution-live-process, .execution-process-completed") }; })()');
      assert.deepEqual(check, { selected: 0, expanded: 2, permission: false, model: true, pet: true, process: false });
      const denied = await js('window.electronAPI.mlin.coordination.snapshot().then(() => false, () => true)');
      assert.equal(denied, true);
      await click(".pt-session-item");
      await until(() => js('document.querySelector(".pt-session-item.active")?.textContent === ' + JSON.stringify(selected) + ' && !document.querySelector(".mlin-sidebar-open[aria-current=page]")'), "correct return");
    }
    console.log("PASS: real Electron sidebar, Mlin, model/permission boundary, private IPC and return x3");
    clearTimeout(deadline);
    app.exit(0);
  } catch (error) {
    console.log("QA view:", await js('({ route: location.hash, sidebar: !!document.querySelector(".mlin-sidebar-open"), projects: document.querySelectorAll(".pt-project-row").length, sessions: document.querySelectorAll(".pt-session-item").length, headings: [...document.querySelectorAll("h1,h2,h3")].map(h => h.textContent.slice(0,40)) })'));
    throw error;
  }
})().catch(error => { console.error(error); app.exit(1); });
