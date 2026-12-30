// 主进程、预加载、消息存储、工具与界面全部走实际入口。模型流是内存中的可重复脚本。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, ipcMain } from "electron";
import type { Api, Model, ToolCall } from "@earendil-works/pi-ai";
import type { SquadBackend } from "../../app/main/services/squad/models";
import type { GroupBrief } from "../../app/main/services/squad/group-dialogue";
import { registerSquadIpc } from "../../app/main/services/squad/ipc";
import { watchProjectWindow } from "../../app/main/services/window-manager";
import { flushMetrics } from "../../app/main/services/performance-metrics";

const dir = path.resolve(process.argv[2]!);
assert.equal(process.env.MOMENTUM_HOME, path.join(dir, "test-home"));
app.setPath("userData", path.join(dir, "electron-profile"));
app.disableHardwareAcceleration();

const file = "opening-hours.txt";
const first = "周一至周六 09:00–17:00";
const corrected = first + "\n周日闭馆";
const models: Model<Api>[] = ["DeepSeek V4.1", "Kimi K3", "Qwen 3"].map((name, i) => ({
  name, id: "physical-" + i, provider: "custom-" + (1000000 + i), api: "openai-completions",
  baseUrl: "https://fixture.invalid", input: ["text"], reasoning: false, contextWindow: 65536, maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
}));
const action = (name: string, args: ToolCall["arguments"]): ToolCall => ({
  type: "toolCall", name, id: randomUUID(), arguments: args,
});
interface Prompt { role: string; group: GroupBrief; context: { replies: { phase: string; text: string }[] } }
function respond({ role, group, context }: Prompt, serialized: string, toolResult?: string): string | ToolCall {
  const assign = (task: string) => action("assign_tasks", { assign: [{ to: "Kimi", task }] });
  if (group.strategy === "discuss") {
    assert.equal(group.allowAssignment, false);
    return group.phase === "plan" ? "只讨论了方案，未写入文件。" : role + " 建议明确列出休息日。";
  }
  switch (group.phase) {
    case "plan":
      assert.equal(group.participants[1]?.focus, "implement");
      return assign("把开馆时间写入 opening-hours.txt，先确认休息日。");
    case "execute": {
      assert.equal(role, "Kimi");
      const repair = group.assignment?.includes("补上");
      if (toolResult) return repair ? "已将周日闭馆补到第二行。" : "已写入开馆时间。";
      if (!serialized.includes("选择：周日闭馆")) return action("ask_user", { askUser: "周日是否开放？", options: ["周日闭馆", "周日正常开放"] });
      return action("write", { path: file, content: repair ? corrected : first });
    }
    case "challenge":
      assert.equal(role, "Qwen");
      if (!context.replies.some(reply => reply.phase === "answer")) {
        return action("request_discussion", { to: "Kimi", ask: "你把闭馆日单独列出来了吗？" });
      }
      if (!toolResult) return action("read", { path: file });
      assert.ok(toolResult.includes(first) && !toolResult.includes("周日闭馆"));
      return "文件只有周一至周六的时间，没有写明周日闭馆。";
    case "answer":
      assert.equal(group.question?.from, "Qwen");
      return "我只列出了开放时间，漏了闭馆日。";
    case "review":
      assert.ok(context.replies.some(reply => reply.text.includes("没有写明周日闭馆")));
      return assign("保留开放时间，第二行补上周日闭馆。");
    case "final":
      if (!toolResult) return action("read", { path: file });
      assert.ok(toolResult.includes("周日闭馆"));
      return "已重新读取公告，确认开放时间和周日闭馆都已写入。";
    default: throw Error("Unexpected phase " + group.phase);
  }
}

async function verify() {
  const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
  const errors: string[] = [];
  const backend: SquadBackend = { current: () => true, runtime: {
    getModels: () => models, getPhysicalModel: (provider, id) => models.find(m => m.provider === provider && m.id === id),
    hasConfiguredAuth: () => true, isUsingSubscription: () => false,
    streamSimple(model, context) {
      const prompt = JSON.parse(String(context.messages.find(message => message.role === "user")?.content)) as Prompt;
      const tool = context.messages.find(message => message.role === "toolResult");
      if (prompt.group.strategy === "discuss") assert.ok(!context.tools?.length);
      const response = respond(prompt, JSON.stringify(context.messages), tool && JSON.stringify(tool.content));
      const stream = createAssistantMessageEventStream();
      const reason = typeof response === "string" ? "stop" : "toolUse";
      stream.push({ type: "done", reason, message: {
        role: "assistant", model: model.id, api: model.api, provider: model.provider, timestamp: Date.now(),
        content: [typeof response === "string" ? { type: "text", text: response } : response], stopReason: reason,
        usage: { input: 70, output: 18, totalTokens: 88, cacheRead: 0, cacheWrite: 0,
          cost: { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      } });
      stream.end();
      return stream;
    },
  } };
  ipcMain.handle("settings:voice-input-configured", () => false);
  const runtime = registerSquadIpc({ get: () => undefined, list: () => [] }, { findActiveChat: () => undefined },
    async () => backend, undefined, () => path.join(dir, "projects"));
  const win = new BrowserWindow({ show: false, useContentSize: true, width: 1060, height: 810,
    webPreferences: { preload: path.join(dir, "preload.cjs"), offscreen: true, sandbox: true, contextIsolation: true,
      backgroundThrottling: false } });
  watchProjectWindow(win);
  try {
    win.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, cb) => cb({ cancel: true }));
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("console-message", event => { if (event.level === "error") errors.push(event.message); });
    const js = (code: string) => win.webContents.executeJavaScript(code, true);
    const wait = async (code: string) => {
      for (let i = 0; i < 240; i++) {
        if (await js("Boolean(" + code + ")")) return;
        if (errors.length) break;
        await delay(60);
      }
      throw Error([code, ...errors, await js("document.body.innerText.slice(-800)")].join("\n"));
    };
    const click = async (selector: string) => {
      const element = "document.querySelector(" + JSON.stringify(selector) + ")";
      await wait(element + " && !" + element + ".disabled");
      await js(element + ".click()");
    };
    const send = async (strategy: string, question: string) => {
      await click(".group-invite-all");
      await click('[data-strategy="' + strategy + '"]');
      await js(`(() => { const el = document.querySelector(".chat-input");
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,el.value + ${JSON.stringify(question)});
        el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      await click(".send-btn:not(.is-stop)");
    };
    const capture = async (name: string) => {
      await delay(500);
      fs.writeFileSync(path.join(dir, name + ".png"), (await win.webContents.capturePage()).toPNG());
    };
    await win.loadFile(path.join(dir, "index.html"));
    await wait("document.querySelector('.group-lineup-add')");
    await js(`(async () => {
      const api = window.electronAPI.squad;
      const catalog = await api.catalog();
      const members = catalog.map(({provider, model, route}, i) => ({provider, model, route,
        name: ["DeepSeek","Kimi","Qwen"][i], focus: ["design","implement","review"][i]}));
      await api.commit({kind:"members",version:null,members});
    })()`);
    await wait("document.querySelectorAll('.group-lineup .provider-mark').length === 3");
    await send("review", "创建一份场馆开放时间公告，周一至周六 09:00–17:00。请先确认周日的安排，再检查是否写全。");
    await wait("document.querySelector('.sl-question')");
    const output = path.join(dir,"projects","workspace","Squad",file);
    assert.equal(fs.existsSync(output), false);
    await js(`(() => { const el = document.querySelector(".sl-answer input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el, "先保留这一行");
      el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await click(".group-progress-open");
    await wait("document.querySelector('.sl-root .sl-answer input')?.value === '先保留这一行'");
    await click("header .sl-button:last-child");
    await wait("document.querySelector('.sl-answer input')?.value === '先保留这一行'");
    assert.equal(fs.existsSync(output), false);
    await capture("confirm");
    await click(".sl-question .sl-line button");
    await wait("document.querySelector('.group-round-open') && !document.querySelector('.group-progress')");
    const rows = runtime.room(0).items;
    const turn = rows[0]?.turn;
    assert.ok(turn);
    assert.equal(turn.status, "done", JSON.stringify(rows.map(row => [row.text, row.failure?.problem])));
    assert.deepEqual(turn.tasks?.map(t => t.status), ["done", "done"]);
    assert.equal(fs.readFileSync(output, "utf8"), corrected);
    assert.equal(rows.at(-1)?.speaker?.phase, "final");
    assert.equal(rows.filter(row => row.speaker?.inReplyTo).length, 2);
    const history = await js("window.electronAPI.squad.history(" + JSON.stringify(turn.id) + ",0)");
    const phases = history.runs[0].calls.map((call: { phase: string }) => call.phase);
    assert.deepEqual(phases, ["plan","execute","execute","challenge","answer","challenge","review","execute","final"]);
    assert.equal(history.runs[0].calls.reduce((sum: number, call: { usage: { requests: number } }) => sum + call.usage.requests, 0), 13);
    await wait("document.querySelector('.group-reply-origin')");
    await click(".group-reply-origin");
    await wait("document.querySelector('.group-message[data-highlighted]')");
    await capture("exchange");
    await click(".group-round-open");
    await wait("document.querySelector('.sl-checks')?.innerText.includes('1 / 1')");
    assert.equal(await js("document.querySelectorAll('.sl-root .squad-file-card').length"), 1);
    assert.ok(await js("document.querySelector('.sl-root header').innerText.includes('13')"));
    await capture("outcome");
    await click("header .sl-button:last-child");
    await send("discuss", "请创建第二份公告，只讨论内容。");
    await wait("document.body.innerText.includes('只讨论了方案') && !document.querySelector('.group-progress')");
    assert.deepEqual(fs.readdirSync(path.dirname(output)), [file]);
    const count = runtime.room(0).items.length;
    win.webContents.reload();
    await wait("document.querySelectorAll('.group-message').length === " + count);
    assert.ok(await js("document.body.innerText.includes('已重新读取公告')"));
    assert.ok(fs.existsSync(path.join(dir, "test-home","squad","local.sqlite")));
    assert.deepEqual(errors, []);
    console.log("Squad Electron IPC passed", { phases, count, writes: 2, checks: 2 });
  } finally { win.destroy(); runtime.close(); await flushMetrics(); }
}

app.whenReady().then(verify).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
