import { useChatStore } from "@/stores/chat-store";
import { useStatusStore } from "@/stores/status-store";
import { useTabStore } from "@/stores/tab-store";
import { frame, wait, summary } from "./metrics";

interface ToolFixture {
  sid: string;
  id: number;
  rows: number;
  loadMs: number;
  pane: HTMLElement;
  editor: HTMLTextAreaElement;
}

export async function runToolsBench({sid, id, rows, loadMs, pane, editor}: ToolFixture) {
  const store = useChatStore.getState(), status = useStatusStore.getState();
  const write = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  const stream: number[] = [], input: number[] = [], frames: number[] = [], longs: number[] = [];
  const obs = new PerformanceObserver(list => longs.push(...list.getEntries().map(e => e.duration)));
  obs.observe({entryTypes: ["longtask"]});
  const toolId = "synthetic-test";
  const pieces = [
    {kind: "thinking", text: "检查项目", timestamp: 1},
    {kind: "tool_use", name: "bash", id: toolId, input: {command: "npm test"}, collapsed: true, timestamp: 2},
  ];
  const markdown = Array.from({length: 96}, (_, i) =>
    "### 测试项目 " + i + "\n\n| 行 | 结果 |\n|--|--|\n| " + i + " | **通过** |\n\n").join("");
  let log = "", last = await frame();
  const update = (text: string) => store.replaceAiEntriesById(sid, id, [...pieces,
    {kind: "tool_output", toolUseId: toolId, text: log, timestamp: 3}, {kind: "text", text, timestamp: 4}]);
  for (let i = 1; i <= 150; i++) {
    const t = performance.now();
    if (i % 8 === 1) status.pushSignal(sid, "tool:" + toolId, "测试运行 " + i, undefined, {name: "bash", args: {command: "npm test"}});
    log += "[build] completed fixture " + i + "; all synthetic checks passed.\n";
    update(markdown.slice(0, Math.round(markdown.length * i / 150)));
    const s = performance.now();
    write.call(editor, "测试".repeat(i));
    editor.dispatchEvent(new Event("input", {bubbles: true}));
    const end = performance.now(), now = await frame();
    if (i > 10) { stream.push(s - t); input.push(end - s); frames.push(now - last); }
    last = now;
  }
  await wait(50);
  obs.disconnect();
  await wait(500);
  const result = { workload: "tool stdout + Markdown tables + concurrent typing", longTasks: longs.length,
    maxLongTaskMs: Math.max(0,...longs), rows, loadMs: Math.round(loadMs), streamMs: summary(stream),
    inputMs: summary(input), frameMs: summary(frames), visible: pane.querySelectorAll("[data-index]").length,
    tailGap: pane.scrollHeight - pane.scrollTop - pane.clientHeight, draftLength: editor.value.length };
  if (result.tailGap > 2 || result.draftLength !== 300 || !pane.textContent?.includes("测试项目 95")) {
    throw Error("Incomplete streaming transcript or draft: " + JSON.stringify(result));
  }
  // 模拟明确上翻使阅读跟随失效，再结算当前回合；只有点击提醒可以回到底部。
  pane.dispatchEvent(new WheelEvent("wheel", {bubbles: true, deltaY: -1200}));
  pane.scrollTop = Math.max(0, pane.scrollTop - 1800);
  pane.dispatchEvent(new Event("scroll"));
  await wait(350);
  const away = pane.scrollTop;
  for (let i = 0; i < 12; i++) { update(markdown + " final " + i); await frame(); }
  status.popSignal(sid, "tool:" + toolId);
  useTabStore.getState().setSessionRunning(sid, false);
  await wait(350);
  const stayed = Math.abs(pane.scrollTop - away) < 3;
  const bubble = document.querySelector<HTMLButtonElement>("button.new-msg-bubble");
  if (!stayed || !bubble) throw Error("Detached reading regression: " + JSON.stringify({stayed, away, now: pane.scrollTop, bubble: !!bubble}));
  bubble.click();
  await wait(1200);
  const gap = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
  if (gap > 2 || editor.value.length !== 300) throw Error("Follow or draft regression: " + JSON.stringify({gap, draft: editor.value.length}));
  return {...result, detachedPositionStable: stayed, followButtonTailGap: gap};
}
