// Run via node scripts/chat-bench/run-stream-flow.mjs. The only simulated pieces
// are I/O endpoints: SDK events, persistence and the Electron transport itself.
import { createRoot } from "react-dom/client";
import { WorkspaceChatPanel } from "@/components/ChatPanel";
import { useChatStore } from "@/stores/chat-store";
import { desktopCodec, type DesktopFrame } from "@shared/desktop-stream";
import "./bench.css";

const sid = "stream-fixture", run = "fixture-run", noop = () => {};
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let receive: ((e: unknown) => void) | undefined, exit: ((e: unknown) => void) | undefined;
let aborts: string[] = [];
let busyReads = 0;
const agent = new Proxy({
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
  composerDrafts: { read: async () => "", save: async () => {} },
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
  const root = createRoot(document.querySelector("#root")!);
  root.render(<WorkspaceChatPanel sessionId={sid} tabId="wire" projectPath="/fixture" active />);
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
  root.unmount();
  return { packets, deltas, aborts: aborts.length, observed: ["live mixed-block text in DOM", "ordered tool output/result",
    "stop button reached abort", "cancelled first turn", "second turn visible and completed"] };
};
