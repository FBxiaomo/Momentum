import { frame, wait, summary } from "./metrics";
import { runToolsBench } from "./tools";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { WorkspaceChatPanel } from "@/components/ChatPanel";
import { useChatStore } from "@/stores/chat-store";
import { useTabStore } from "@/stores/tab-store";
import "./bench.css";

const noop = () => {};
const sid = "perf";
const rows = Array.from({ length: BENCH_ROWS }, (_, i) => ({
  uuid: "entry" + i, type: i % 2 ? "assistant" : "user",
  message: { timestamp: 1000 + i, stopReason: i % 2 ? "stop" : undefined,
    content: i % 2 ? [{ type: "thinking", thinking: "检查文件" }, { type: "text", text: "已经完成第 **" + i + "** 步。" }] : "问题 " + i },
}));
const agent = new Proxy({
  busyState: async () => ({ busy: false, running: false, compacting: false, pendingAsks: [] }),
  getBufferedStream: async () => { await wait(30); return []; },
  getDelegations: async () => [], readChatQueue: async () => [],
  getThinkingLevels: async () => null, getModelThinkingSupport: async () => null, getModelInfo: async () => null,
}, { get: (target, key: string) => Reflect.get(target, key) ?? (key.startsWith("on") ? () => noop : undefined) });
window.electronAPI = {
  platform: "win32", agent, conv: { messages: async () => { await wait(30); return rows; } }, provider: {},
  project: { hasGit: async () => false, interrupted: async () => [] },
  sessionCache: { read: async () => null, write: async () => {} },
  composerDrafts: { read: async () => "", save: async () => {} },
  todos: { list: async () => ({ ok: true, data: [] }), onChanged: () => noop },
};
window.runBench = async () => {
  localStorage.setItem("momentum_input_history", JSON.stringify(Array.from({ length: 100 }, () => "输入内容".repeat(200))));
  const start = performance.now();
  const root = createRoot(document.querySelector("#root")!);
  root.render(<WorkspaceChatPanel sessionId={sid} tabId="bench" projectPath="/fixture" active />);
  const store = useChatStore.getState();
  const history = () => useChatStore.getState().messagesBySession[sid];
  while (history()?.length !== rows.length) {
    if (performance.now() - start > 8000) throw Error("Chat did not load");
    await frame();
  }
  const loadMs = performance.now() - start;
  console.log("bench loaded", Math.round(loadMs));
  await wait(500);
  const pane = document.querySelector<HTMLElement>(".chat-messages")!;
  const editor = document.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  const write = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  if (!pane.clientHeight || pane.scrollHeight <= pane.clientHeight || !editor) {
    throw Error("Invalid chat layout " + [pane.clientHeight, pane.scrollHeight, !!editor, getComputedStyle(pane).overflowY]);
  }
  useTabStore.getState().setSessionRunning(sid, true);
  store.appendUserMsg(sid, { role: "user", text: "开始", timestamp: Date.now() });
  store.appendUserMsg(sid, { role: "ai", streaming: true, timestamp: Date.now(), entries: [] });
  const id = history().at(-1).id;
  await wait(400);
  if (BENCH_SCENARIO === "cadence") {
    // Sample visible text changes, including frames where the renderer is idle.
    let text = "开始。";
    const push = () => store.replaceAiEntriesById(sid, id, [{ kind: "text", text, timestamp: 2 }]);
    const read = () => Array.from(pane.querySelectorAll(".chat-markdown-part"))
      .map(el => el.textContent).join("").split("开始。").at(-1)!.replace(/\s/g, "");
    push();
    await wait(200);
    const gaps: number[] = [], jumps: number[] = [], frames: number[] = [];
    let prev = "", last = await frame(), changed = last;
    for (let i = 0; i < 24; i++) {
      text += i % 2 ? "\n\n接下来我们继续检查每一段文字的显示效果。" : "这是一段用来测试连续输出的文字。";
      push();
      for (let j = 0; j < 9; j++) {
        const now = await frame(), shown = read();
        frames.push(now - last);
        last = now;
        if (!shown.startsWith(prev)) throw Error("Text moved backwards");
        if (shown === prev) continue;
        gaps.push(now - changed);
        jumps.push(shown.length - prev.length);
        changed = now;
        prev = shown;
      }
    }
    await wait(250);
    if (read() !== text.slice(3).replace(/\s/g, "")) throw Error("Missing text");
    const result = { hidden: document.hidden, changes: jumps.length, gapMs: summary(gaps),
      charsPerChange: summary(jumps), frameMs: summary(frames), tailGap: pane.scrollHeight - pane.scrollTop - pane.clientHeight };
    root.unmount();
    return result;
  }
  if (BENCH_SCENARIO === "tools") {
    try { return await runToolsBench({ sid, id, rows: rows.length, loadMs, pane, editor }); }
    finally { root.unmount(); }
  }
  const stream: number[] = [], input: number[] = [], frames: number[] = [];
  let last = await frame();
  for (let i = 1; i <= 130; i++) {
    if (i % 40 === 1) console.log("bench frame", i);
    const text = "正在整理数据。".repeat(i);
    const entries = [{ kind: "thinking", text: "检查", timestamp: 1 }, { kind: "text", text, timestamp: 2 }];
    const t = performance.now();
    flushSync(() => store.replaceAiEntriesById(sid, id, entries));
    void pane.scrollHeight;
    const s = performance.now();
    flushSync(() => {
      write.call(editor, "测试".repeat(i));
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    void editor.offsetHeight;
    const end = performance.now();
    const now = await frame();
    if (i > 10) { stream.push(s - t); input.push(end - s); frames.push(now - last); }
    last = now;
  }
  await wait(500);
  const result = { rows: rows.length, loadMs: Math.round(loadMs), streamMs: summary(stream),
    inputMs: summary(input), frameMs: summary(frames), visible: pane.querySelectorAll("[data-index]").length,
    tailGap: pane.scrollHeight - pane.scrollTop - pane.clientHeight, draftLength: editor.value.length };
  root.unmount();
  return result;
};
