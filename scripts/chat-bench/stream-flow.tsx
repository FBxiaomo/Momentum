// Run via node scripts/chat-bench/run-stream-flow.mjs. The only simulated pieces
// are I/O endpoints: SDK events, persistence and the Electron transport itself.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { WorkspaceChatPanel } from "@/components/ChatPanel";
import { GeneralTab } from "@/components/settings/GeneralTab";
import { predictionModelKey, type PredictionModel, type PredictionRequest } from "@shared/composer-prediction";
import { useSettingsStore } from "@/stores/settings-store";
import { useChatStore } from "@/stores/chat-store";
import { desktopCodec, type DesktopFrame } from "@shared/desktop-stream";
import "./bench.css";
import "@/components/project-dock.css";
import "@/components/settings/settings-layout.css";
import "@/context-meter.css";

const sid = "stream-fixture", run = "fixture-run", noop = () => {};
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let receive: ((e: unknown) => void) | undefined, exit: ((e: unknown) => void) | undefined;
let aborts: string[] = [];
let busyReads = 0;
const predictions: PredictionRequest[] = [];
const providers = ["A", "B"].map(id => ({
  id, name: "模拟服务商 " + id, presetId: "custom", model: "small", models: ["small"], createdAt: 0, apiKey: "",
}));
let savedModel: PredictionModel = { mode: "session" };
const savedDrafts: string[] = [];
let suggestion = "再检查一下这次改动有没有遗漏";
let predictionSetting = false;
const agent = new Proxy({
  nativeAiModels: async () => ({ chat: providers.map(p => ({ provider: p.id, model: "small", name: "快速模型" })), image: [] }),
  busyState: async () => { busyReads++; return { busy: false, running: false, compacting: false, chatId: run, pendingAsks: [] }; },
  getBufferedStream: async () => [], getDelegations: async () => [], readChatQueue: async () => [],
  getThinkingLevels: async () => null, getModelThinkingSupport: async () => null, getModelInfo: async () => null,
  onStream: (fn: typeof receive) => { receive = fn; return () => { receive = undefined; }; },
  onExit: (fn: typeof exit) => { exit = fn; return () => { exit = undefined; }; },
  abort: async (id: string) => { aborts.push(id); return { ok: true }; },
}, { get: (target, key: string) => Reflect.get(target, key) ?? (key.startsWith("on") ? () => noop : undefined) });
const history = [{ uuid: "seed", type: "user", message: { timestamp: 1000, content: "offline-fixture" } }];
window.electronAPI = {
  platform: "win32", agent, conv: { messages: async () => history }, provider: {},
  project: { hasGit: async () => false, interrupted: async () => [] },
  sessionCache: { read: async () => null, write: async () => {} },
  composerDrafts: { read: async () => "", save: async (_key: string, text: string) => { savedDrafts.push(text); } },
  settings: { set: async (key: string, value: boolean | PredictionModel) => {
    if (key === "composerPredictions" && typeof value === "boolean") predictionSetting = value;
    else if (key === "composerPredictionModel" && typeof value !== "boolean") savedModel = value;
    else throw Error("Unexpected settings write");
  } },
  predictNext: async request => { predictions.push(request); return suggestion; },
  cancelPrediction: async () => {},
  todos: { list: async () => ({ ok: true, data: [] }), onChanged: () => noop },
} as typeof window.electronAPI;
const rows = () => useChatStore.getState().messagesBySession[sid] ?? [];
const entries = () => rows().flatMap(row => row.entries ?? []);
function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw Error(what + " | fixture snapshot: " + JSON.stringify(rows()).slice(-2800));
}
async function until(fn: () => unknown, name: string) {
  for (let i = 0; i < 200; i++) { if (fn()) return; await delay(20); }
  check(false, name);
}
window.runBench = async () => {
  useSettingsStore.setState({ model: "测试模型", apiProviders: {
    current: null, configs: Object.fromEntries(providers.map(p => [p.id, p])),
  } });
  const root = createRoot(document.querySelector("#root")!);
  const renderChat = (active: boolean) =>
    root.render(<WorkspaceChatPanel sessionId={sid} tabId="wire" projectPath="/fixture" active={active} />);
  renderChat(true);
  await until(() => busyReads > 0 && receive && exit && rows().length, "panel did not subscribe and load");
  const main = desktopCodec(), preload = desktopCodec();
  let packets = 0, deltas = 0;
  const send = (type: string, fields: Record<string, unknown> = {}) => {
    const event = { sessionId: sid, chatId: run, type, ...fields };
    const packet = main.encode(event as DesktopFrame);
    const canonical = preload.decode(structuredClone(packet)); // simulate isolated sender/receiver ownership
    check(canonical && canonical.type === type, "preload dropped an ordered frame: " + type);
    receive!(canonical); packets++; if (packet.baseFrame !== undefined) deltas++;
  };
  const assistant = (ts: number, blocks: object[], partial: boolean) =>
    send("message", { timestamp: ts, blocks, partial, ...(partial ? { activity: "text" } : { stopReason: "stop" }) });
  const a = "thinking-fixture", b = "STREAM-FIXTURE:", c = "RESTART-FIXTURE";
  send("turn_start"); send("message_start", { timestamp: 2000 });
  send("message", { timestamp: 2000, partial: true, activity: "thinking", blocks: [{ type: "thinking", text: a }] });
  let visible = b;
  for (let i = 0; i < 40; i++) {
    visible += String.fromCharCode(65 + (i % 26));
    assistant(2000, [{ type: "thinking", text: a }, { type: "text", text: visible }], true);
  }
  const hasText = (t: string) => entries().some(e => e.kind === "text" && e.text === t);
  const dom = () => document.querySelector(".chat-messages")?.textContent ?? "";
  await until(() => hasText(visible) && dom().includes(visible), "real panel did not paint live text");
  const tool = { type: "tool_use", name: "bash", id: "T", input: { command: "echo fixture" } };
  send("message", { timestamp: 2000, partial: false, stopReason: "toolUse",
    blocks: [{ type: "thinking", text: a }, { type: "text", text: visible }, tool] });
  send("tool_progress", { toolCallId: "T", toolName: "bash", toolArgs: tool.input });
  for (const line of ["out-A\n", "out-B\n"]) send("tool_progress", { toolCallId: "T", toolName: "bash", deltaText: line });
  send("tool_result", { toolCallId: "T", toolName: "bash", content: "exit 0", isError: false });
  send("tool_done", { toolCallId: "T", toolName: "bash" });
  send("waiting_user", { waiting: true }); send("waiting_user", { waiting: false });
  const saved = entries();
  const idx = saved.findIndex(e => e.kind === "tool_use" && e.id === "T");
  const stdout = saved.findIndex(e => e.kind === "tool_output" && e.toolUseId === "T" && e.text === "out-A\nout-B\n");
  const result = saved.findIndex(e => e.kind === "tool_result" && e.toolUseId === "T" && e.content === "exit 0");
  check(idx >= 0 && stdout > idx && result > stdout && saved.some(e => e.kind === "thinking" && e.text === a), "tool order or text mismatch");
  await until(() => document.querySelector(".send-btn.is-stop"), "real Stop control not visible");
  (document.querySelector(".send-btn.is-stop") as HTMLButtonElement).click();
  await until(() => aborts.length === 1 && aborts[0] === run, "stop not routed to the run");
  send("turn_end", { outcome: "cancelled", timestamp: 2100 }); exit!({ runId: run, sessionId: sid });
  send("user_message", { text: "retry-fixture", timestamp: 3000, details: { messageId: "restart-user" } });
  send("turn_start"); send("message_start", { timestamp: 3100 });
  assistant(3100, [{ type: "text", text: c.slice(0, 4) }], true);
  assistant(3100, [{ type: "text", text: c }], false); send("turn_end", { outcome: "completed", timestamp: 3200 });
  exit!({ runId: run, sessionId: sid });
  await until(() => dom().includes(c) && hasText(c), "restarted run not visible");
  check(rows().some(r => r.turnOutcome === "cancelled") && rows().some(r => r.turnOutcome === "completed"), "terminal outcomes lost");
  check(hasText(visible) && entries().filter(e => e.kind === "tool_result" && e.toolUseId === "T").length === 1, "previous turn lost or duplicated");
  check(deltas > 30, "fixture did not exercise delta transport");
  // 通过真实「通用」开关和桌面流事件覆盖下一句预测，不直接向 ChatInput 注入候选。
  const settings = document.createElement("div");
  document.body.append(settings);
  const settingsRoot = createRoot(settings);
  settingsRoot.render(<GeneralTab />);
  const toggle = () => settings.querySelector<HTMLButtonElement>('button[role="switch"]');
  await until(toggle, "missing prediction setting");
  check(toggle()!.getAttribute("aria-checked") === "false", "unexpected default for predictions");
  const nextTurn = (id: string, outcome = "completed") => {
    const timestamp = Date.now();
    send("user_message", { text: "继续检查", timestamp, details: { messageId: "user-" + id } });
    send("turn_start"); send("message_start", { timestamp: timestamp + 1 });
    assistant(timestamp + 1, [{ type: "text", text: "检查完成 " + id }], false);
    send("turn_end", { outcome, timestamp: timestamp + 2, details: { predictionId: id } });
    exit!({ runId: run, sessionId: sid });
  };
  const input = document.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  const hint = () => document.querySelector<HTMLElement>(".chat-prediction");
  const press = (key: string) => input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }));
  nextTurn("disabled");
  await delay(400);
  check(!hint() && !predictions.length, "prediction ran while disabled");
  toggle()!.click();
  await until(() => predictionSetting && useSettingsStore.getState().composerPredictions, "general toggle did not persist");
  nextTurn("failed", "failed");
  await delay(400);
  check(!hint() && !predictions.length, "failed turn requested a prediction");
  const choose = async (label: string, option: string) => {
    const field = () => Array.from(settings.querySelectorAll("label")).find(item => item.textContent === label)?.control as HTMLButtonElement | null;
    await until(() => field() && !field()!.disabled, "Missing picker " + label);
    field()!.click();
    const row = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(item => item.textContent?.includes(option));
    await until(row, "Missing choice " + option);
    row()!.click();
  };
  await choose("预测模型", "指定模型");
  await until(() => savedModel.mode === "fixed", "fixed mode was not saved");
  nextTurn("unconfigured");
  await delay(400);
  check(!predictions.length && !hint(), "fixed mode implicitly fell back to chat");
  await choose("服务商与模型", "模拟服务商 B");
  await until(() => savedModel.mode === "fixed" && savedModel.target?.provider === "B", "provider selection was lost");
  check(useSettingsStore.getState().model === "测试模型", "selecting a predictor changed the chat model");
  const height = input.offsetHeight;
  flushSync(() => renderChat(false));
  nextTurn("first");
  await until(() => predictions.length, "inactive tab did not predict");
  window.dispatchEvent(new Event("blur"));
  await delay(50);
  check(!hint() && !input.value && !savedDrafts.length, "background suggestion affected the input");
  renderChat(true);
  await until(hint, "returning to the chat lost its prediction");
  const button = hint()!.querySelector("button")!;
  const rect = button.getBoundingClientRect();
  check(rect.width > 0 && rect.height > 0 && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button,
    "Tab keycap is not interactive");
  check(input.offsetHeight === height && !input.value && !savedDrafts.length, "prediction changed layout or draft");
  check(predictions[0]?.predictionId === "first" && predictions[0]?.sessionId === sid, "wrong prediction identity");
  check(predictions[0].modelKey === predictionModelKey(savedModel), "wrong configured prediction provider");
  input.focus(); press("Escape");
  await until(() => !hint(), "Escape did not clear the suggestion");
  await choose("预测模型", "跟随当前会话");
  await until(() => savedModel.mode === "session", "did not restore follow mode");
  suggestion = "那这次修复之后，再连续点几次保存还会生成两份文件吗？帮我实际测一下，看看结果怎么样。";
  const field = input.parentElement!;
  field.style.width = "420px";
  nextTurn("second");
  await until(hint, "second turn in the same chat did not predict");
  window.dispatchEvent(new Event("blur"));
  await delay(50);
  check(hint() && predictions.length === 2, "blur lost or repeated a prediction");
  check(predictions[1]?.modelKey === "session", "follow mode used a previous override");
  const checkWrap = (minLines: number) => {
    const box = hint()!;
    const span = box.querySelector("span")!;
    const lines = span.getClientRects();
    const key = box.querySelector("button")!.getBoundingClientRect();
    const frame = input.getBoundingClientRect();
    check(span.textContent === suggestion && lines.length >= minLines && box.scrollWidth <= box.clientWidth
      && box.scrollHeight <= box.clientHeight && key.right <= frame.right && key.bottom <= frame.bottom + 1
      && Array.from(lines).every(r => r.left >= frame.left && r.right <= frame.right + 1 && r.bottom <= frame.bottom + 1),
      "wrapped suggestion clipped or outside the input");
    check(!input.value && !savedDrafts.length, "preview changed the draft");
    return lines.length;
  };
  check(checkWrap(2) === 2 && input.offsetHeight > height, "expected two lines");
  const twoLines = input.offsetHeight;
  field.style.width = "260px";
  checkWrap(3);
  check(input.offsetHeight > twoLines, "narrow preview did not grow");
  field.style.removeProperty("width");
  check(checkWrap(1) === 1 && input.offsetHeight === height, "preview did not shrink when widened");
  field.style.width = "420px";
  checkWrap(2);
  input.focus(); press("Tab");
  await until(() => input.value === suggestion && !hint(), "Tab did not fill the draft");
  check(Math.abs(input.offsetHeight - twoLines) <= 1 && input.scrollHeight <= input.clientHeight + 1, "accepted text jumped or was clipped");
  field.style.removeProperty("width");
  check(document.activeElement === input && input.selectionStart === suggestion.length
    && input.selectionEnd === suggestion.length, "caret was not placed at the end");
  check(savedDrafts.length === 1 && savedDrafts[0] === suggestion, "accepted suggestion was not saved exactly once");
  nextTurn("draft");
  await delay(400);
  check(input.value === suggestion && !hint() && predictions.length === 2, "existing draft did not suppress prediction");
  settingsRoot.unmount();
  settings.remove();
  root.unmount();
  return { packets, deltas, aborts: aborts.length, predictions: predictions.length, observed: ["live mixed-block text in DOM", "ordered tool output/result",
    "General toggle", "background turn, tab return and window blur", "configured provider and model", "follow chat without changing the session", "disabled, failed and drafted turns skipped", "Escape and Tab across turns", "full wrapped prediction at two widths", "caret and saved draft",
    "stop button reached abort", "cancelled first turn", "second turn visible and completed"] };
};
