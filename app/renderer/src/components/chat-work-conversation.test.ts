// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiText } from "../lib/i18n";
import { useChatStore } from "../stores/chat-store";
import { MemoChatMessage } from "./ChatPanel";
import { WorkAnswers, WorkView } from "./chat-work-context";
import { workAskResults } from "./work-chat-presentation";
import { buildChatPresentation } from "./chat-turn-presentation";
import { buildRunningProcessSlices } from "./chat-running-process";
import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const copy = vi.fn(async (_text: string) => {});
const fork = vi.fn();
const inspect = vi.fn();
const text = (value: string, phase?: "commentary" | "final_answer"): StreamEntry => ({kind:"text",text:value,phase,timestamp:1});
const tool: StreamEntry = {kind:"tool_use",id:"cmd",name:"bash",input:{command:"PRIVATE_COMMAND"},timestamp:2,collapsed:false};
const result: StreamEntry = {kind:"tool_result",toolUseId:"cmd",name:"bash",content:"PRIVATE_OUTPUT",timestamp:3,isError:true};
const code = ["const rows = [];", "for (const item of input) {", "  rows.push(item);", "}", "return rows;"].join("\n");
const fence = (value:string, lang="ts") => "\x60\x60\x60" + lang + "\n" + value + "\n\x60\x60\x60";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(copy);
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  useChatStore.getState().evictSession("work-check");
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function render(entries: StreamEntry[], mode: "work" | "code", streaming = false, failed = false) {
  const msg: ChatMessage = {id: 1, role: "ai", timestamp: 1, entryId:"saved", entries, streaming,
    stopReason: streaming ? undefined : failed ? "error" : "stop", turnOutcome: streaming ? undefined : failed ? "failed" : "completed"};
  const {turnPresentations, finalAnswerEntries} = buildChatPresentation([msg], streaming);
  const slices = buildRunningProcessSlices([msg], turnPresentations);
  act(() => root.render(createElement(WorkView.Provider, {value:mode === "work" ? {onInspect:inspect} : null},
    createElement(WorkAnswers.Provider, {value:workAskResults([msg])}, createElement(MemoChatMessage, {
      msg, streaming, busy:streaming, sid:"work-check", runningSlices:slices.get(0), processActive:streaming,
      conclusions:finalAnswerEntries.get(0), conclusionsOnly: !streaming && !failed && turnPresentations.has(0),
      userBubble:()=>createElement("div"), onPin:vi.fn(), onRegenerate:vi.fn(), onContextMenu:vi.fn(), onFork:fork,
    })))));
}

it.each(["work","code"] as const)("refreshes a %s stream from the authoritative store without a new list render", (mode) => {
  const store=useChatStore.getState();
  const entries=[text("initial")];
  store.loadSession("work-check",[{id:1,role:"ai",entries,streaming:true,timestamp:1}]);
  render(entries,mode,true);
  expect(host.textContent).toContain("initial");
  act(()=>{store.replaceAiEntriesById("work-check",1,[text("corrected snapshot")]);});
  expect(host.textContent).toContain("corrected snapshot");
  expect(host.textContent).not.toContain("initial");
  act(()=>{store.replaceAiEntriesById("other",1,[text("unrelated")]);});
  expect(host.textContent).not.toContain("unrelated");
  useChatStore.getState().evictSession("other");
});

it("preserves the reader's expanded code and focus across settlement, keeps copy exact and takes the original fork point", async () => {
  const entries = [text("说明\n\n" + fence(code) + "\n\n完成", "final_answer")];
  render(entries, "work", true);
  const button = host.querySelector<HTMLButtonElement>(".work-code-toggle")!;
  expect(button.textContent).toContain("TypeScript");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector("pre")).toBeNull();
  const copyCode = [...host.querySelectorAll("button")].find(el => el.textContent === uiText("common.copy"))!;
  await act(async () => copyCode.click());
  expect(copy).toHaveBeenCalledExactlyOnceWith(code);
  act(() => {button.focus();button.click();});
  expect(inspect).toHaveBeenCalledOnce();
  expect(host.querySelector("code")?.textContent).toBe(code);
  render(entries, "work");
  expect(host.querySelector(".work-code-toggle")).toBe(button);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  act(() => button.click());
  expect(host.querySelector("pre")).toBeNull();
  act(() => host.querySelector<HTMLElement>(".msg-conclusion")?.focus());
  const forkButton = [...host.querySelectorAll("button")].find(el=>el.getAttribute("aria-label")===uiText("ui.ChatPanel.branchFromHere"));
  act(() => forkButton!.click());
  expect(fork).toHaveBeenCalledExactlyOnceWith("saved");
  render(entries, "code");
  expect(host.querySelector("code")?.textContent).toBe(code);
  render(entries, "work");
  expect(host.querySelector("pre")).toBeNull();
  expect(host.textContent?.match(/说明/g)).toHaveLength(1);
});

it("keeps short examples and plain-text excerpts visible while folding long code", () => {
  render([text(fence("npm test", "sh")+"\n\n"+fence(code, "text")+"\n\n"+fence("x".repeat(241)))], "work");
  expect(host.querySelectorAll("pre")).toHaveLength(2);
  expect(host.textContent).toContain("npm test");
  expect(host.textContent).toContain("return rows;");
  expect(host.querySelectorAll(".work-code-toggle")).toHaveLength(1);
});

it("shows commentary and untagged text during tool calls, keeping commands, reasoning and failed details out of the transcript", () => {
  const entries:StreamEntry[] = [{kind:"thinking",text:"PRIVATE_THINKING",timestamp:1},
    text("先核对数据。","commentary"),tool,result,text("需要重试。")];
  const before = structuredClone(entries);
  for (const streaming of [true,false]) {
    render(entries,"work",streaming,!streaming);
    expect(host.textContent).toMatch(/先核对数据。.*需要重试。/s);
    expect(host.innerHTML).not.toContain("PRIVATE");
    expect(host.querySelector("details[open]")).toBeNull();
    expect(host.querySelector('[data-step-state="failed"]')).toBeTruthy();
  }
  expect(entries).toEqual(before);
});

it("leaves the pending question to the live card and shows the answered question only once", () => {
  const ask:StreamEntry = {kind:"tool_use",id:"q",name:"ask_user",input:{questions:[{question:"导出格式？"}]},timestamp:1,collapsed:false};
  render([text("先确认格式。"),ask],"work",true);
  expect(host.textContent).not.toContain("导出格式？");
  render([text("先确认格式。"),ask,{...result,toolUseId:"q",name:"ask_user",content:"导出格式？\nPDF",isError:false}],"work",true);
  expect(host.textContent?.match(/导出格式？/g)).toHaveLength(1);
  expect(host.textContent).toContain("PDF");
});
