// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompletedExecution } from "./CompletedExecution";
import { RunningAssistantContent } from "./RunningAssistantContent";
import { buildRunningProcessSlices } from "./chat-running-process";
import { mergeContinuationText } from "./chat-message-presentation";
import { buildTurnPresentations } from "./chat-turn-presentation";
import { uiText } from "../lib/i18n";
import * as processSlices from "./chat-running-process";
import { useProcessDisclosure } from "./chat-process-disclosure";
import { mapSessionMessages, type ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";
vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "TEXT", tokenizeLines: () => [] }));
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  useProcessDisclosure.setState({ expanded: {} });
  container = document.createElement("div"); document.body.append(container); root=createRoot(container);
});
afterEach(async()=>{await act(async()=>root.unmount());container.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
const text=(text:string,phase?:"final_answer"):StreamEntry=>({kind:"text",text,phase,timestamp:0});
const call=(id:string):StreamEntry=>({kind:"tool_use",id,name:"read",input:{path:`/src/${id}.tsx`},timestamp:0,collapsed:true});
const result=(id:string):StreamEntry=>({kind:"tool_result",toolUseId:id,content:"content",isError:false,timestamp:0});
const fixture=(interrupted:boolean):ChatMessage[]=>[
  {id:1,role:"ai",timestamp:0,stopReason:"toolUse",entries:[text("First conclusion"),call("a"),result("a")]},
  {id:2,role:"ai",timestamp:1000,stopReason:interrupted?"aborted":"stop",turnOutcome:interrupted?"cancelled":"completed",turnDurationMs:62000,
    entries:[text("Second conclusion"),call("b"),...(interrupted?[]:[result("b"),text("Final answer","final_answer")])]}
];
it("uses only the elapsed heading after completion and restores the interleaved transcript on expansion",async()=>{
  const messages=fixture(false),turns=buildTurnPresentations(messages,false),turn=turns.get(0)!;
  await act(async()=>root.render(createElement(CompletedExecution,{id:"s:1",sessionId:"s",durationMs:turn.durationMs,messages,turn,renderSystemMessage:()=>null})));
  const heading=container.querySelector<HTMLButtonElement>(".execution-turn-time")!;
  expect(heading.textContent).toBe("用时 1分钟 2秒");
  expect(heading.textContent).not.toContain("读取");
  expect(container.querySelector(".execution-transcript")).toBeNull();
  await act(async()=>heading.click());
  expect(container.querySelector(".execution-transcript")).not.toBeNull();
  expect(container.querySelector(".execution-transcript")?.textContent).toMatch(/First conclusion.*读取文件.*Second conclusion.*读取文件/s);
  expect(container.textContent).not.toContain("Final answer");
  expect(container.querySelectorAll(".execution-process-toggle")).toHaveLength(2);
  expect([...container.querySelectorAll(".execution-process-toggle")].every(node=>node.getAttribute("aria-expanded")==="false")).toBe(true);
});
it("keeps an interrupted run in its interleaved shape and preserves an already-open segment",async()=>{
  const messages=fixture(true),turns=buildTurnPresentations(messages,false),turn=turns.get(0)!;
  expect(turn.preserveSegments).toBe(true);
  const rows=buildRunningProcessSlices(messages,turns);
  const firstKey=rows.get(0)![1]!.key!;
  useProcessDisclosure.getState().toggle(`s:${firstKey}`);
  await act(async()=>root.render(createElement("div",{},...messages.map((message,index)=>createElement(RunningAssistantContent,{key:message.id,sessionId:"s",messageId:String(message.id),slices:rows.get(index)??[],toolInputs:new Map(),streaming:false,active:false,interrupted:true})))));
  expect(container.querySelector(".execution-turn-time")).toBeNull();
  expect(container.textContent).toMatch(/First conclusion.*读取文件.*Second conclusion.*读取文件/s);
  expect(container.querySelector(".execution-process-toggle")?.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[data-state="cancelled"]')).not.toBeNull();
  expect(container.querySelector(".process-record-running")).toBeNull();
});

it.each(["aborted", "toolUse", "pending"])("folds a reopened execution ending in %s", async (stopReason) => {
  const messages = mapSessionMessages([
    { type: "user", message: { content: "Check the project", timestamp: 1 } },
    { type: "assistant", message: { stopReason, timestamp: 2, content: [
      { type: "text", text: "Checking project files" },
      { type: "thinking", thinking: "Saved reasoning" },
      { type: "tool_use", id: "read-file", name: "read", input: { path: "/src/app.ts" } },
    ] } },
  ]);
  const turn = buildTurnPresentations(messages, false).get(1)!;
  expect(turn).toMatchObject({ interrupted: true, preserveSegments: false });
  expect(turn.finalEntries.size).toBe(0);
  await act(async () => root.render(createElement(CompletedExecution, {
    id: `reopened:${turn.key}`, sessionId: "reopened", messages, turn, interrupted: turn.interrupted,
    durationMs: turn.durationMs, renderSystemMessage: () => null,
  })));
  const heading = container.querySelector<HTMLButtonElement>(".execution-turn-time")!;
  expect(heading.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".execution-transcript")).toBeNull();
  await act(async () => heading.click());
  expect(container.querySelector(".execution-transcript")?.textContent).toContain("Checking project files");
  const process = container.querySelector<HTMLButtonElement>(".execution-process-toggle")!;
  expect(process.getAttribute("aria-expanded")).toBe("false");
  await act(async () => process.click());
  expect(container.querySelector('[data-state="cancelled"]')).not.toBeNull();
  expect(container.querySelector(".process-record-running")).toBeNull();
});

it.each(["changed", "unchanged", "reloaded", "text only", "unknown previous"])(
  "renders a model change only in the expanded transcript (%s)", async scenario => {
    const change = {
      id: "model-change",
      from: scenario === "unknown previous" ? {} : { model: "a", name: "Model A", thinkingLevel: "low" },
      to: { model: "b", name: "Model B", thinkingLevel: "high" },
    };
    const messages = scenario === "reloaded" || scenario === "text only"
      ? mergeContinuationText(mapSessionMessages([
        { type: "assistant", uuid: "first", message: { stopReason: "aborted", content: scenario === "text only"
          ? [{ type: "text", text: "First half" }]
          : [{ type: "thinking", thinking: "First thought" }, { type: "text", text: "Before switch" }] } },
        { type: "modelChange", message: { change } },
        { type: "assistant", message: { continuationOfTurnId: "first", stopReason: "stop", content: scenario === "text only"
          ? [{ type: "text", text: "Second half" }]
          : [{ type: "thinking", thinking: "Second thought" }, { type: "text", text: "Final" }] } },
      ]))
      : [
        { ...fixture(false)[0]!, entryId: "first", turnOutcome: "cancelled" as const,
          entries: [...fixture(false)[0]!.entries!, ...(scenario === "unchanged" ? [] : [
            { kind: "model_change" as const, change, timestamp: 1 },
          ])] },
        { ...fixture(false)[1]!, continuationOfTurnId: "first" },
      ];
    const turn = buildTurnPresentations(messages, false).get(0)!;
    await act(async () => root.render(createElement(CompletedExecution, {
      id: "model-switch", sessionId: "s", messages, turn, durationMs: turn.durationMs, renderSystemMessage: () => null,
    })));
    const disclosure = container.querySelector<HTMLButtonElement>(".execution-turn-time")!;
    expect(container.textContent).not.toContain("Model B");
    await act(async () => disclosure.click());
    const steps = container.querySelectorAll(".execution-model-change");
    expect(steps).toHaveLength(scenario === "unchanged" ? 0 : 1);
    if (scenario === "unchanged") return;
    expect(steps[0]?.textContent).toBe(scenario === "unknown previous"
      ? "已切换模型为 Model B (高)" : "切换模型：Model A (低) → Model B (高)");
    expect(steps[0]?.querySelector("button,details")).toBeNull();
    expect(disclosure.textContent).not.toContain("Model B");
    const records = [...steps[0]!.parentElement!.children];
    expect(records.every(record => record.classList.contains("execution-process-record"))).toBe(true);
    if (scenario === "reloaded") {
      expect(records.slice(records.indexOf(steps[0]!) + 1).map(row => row.textContent)).toContain(uiText("ui.ToolActivity.thinking"));
    }
  },
);

it("retains internal scroll position through streamed updates and removes the fade at the bottom",async()=>{
  const messages=fixture(true),turns=buildTurnPresentations(messages,false),rows=buildRunningProcessSlices(messages,turns);
  const props={sessionId:"scroll",messageId:"1",slices:rows.get(0)!,toolInputs:new Map<string,Record<string,unknown>>(),streaming:false,active:false,interrupted:true};
  await act(async()=>root.render(createElement(RunningAssistantContent,props)));
  const viewport=container.querySelector<HTMLDivElement>(".execution-process-viewport")!;
  Object.defineProperties(viewport,{scrollHeight:{configurable:true,value:600},clientHeight:{configurable:true,value:240}});
  await act(async()=>container.querySelector<HTMLButtonElement>(".execution-process-toggle")!.click());
  expect(viewport.dataset.faded).toBe("true");
  await act(async()=>{viewport.scrollTop=100;viewport.dispatchEvent(new Event("scroll"));});
  await act(async()=>root.render(createElement(RunningAssistantContent,{...props,slices:[...props.slices]})));
  expect(viewport.scrollTop).toBe(100);
  await act(async()=>{viewport.scrollTop=360;viewport.dispatchEvent(new Event("scroll"));});
  expect(viewport.dataset.faded).toBe("false");
  await act(async()=>container.querySelector<HTMLButtonElement>(".execution-process-toggle")!.click());
  await act(async()=>container.querySelector<HTMLButtonElement>(".execution-process-toggle")!.click());
  expect(viewport.scrollTop).toBe(360);
});

it("does not construct or mount replay for closed history, including when other messages change",async()=>{
  const messages=fixture(false),turn=buildTurnPresentations(messages,false).get(0)!;
  const slices=vi.spyOn(processSlices,"buildRunningProcessSlices");
  const renderSystemMessage=vi.fn(()=>null);
  const props={id:"lazy:1",sessionId:"lazy",messages,turn,durationMs:62000,renderSystemMessage};
  await act(async()=>root.render(createElement(CompletedExecution,props)));
  expect(slices).not.toHaveBeenCalled();
  expect(container.querySelector(".execution-transcript")).toBeNull();
  expect(container.querySelector(".execution-process-viewport")).toBeNull();
  await act(async()=>container.querySelector<HTMLButtonElement>(".execution-turn-time")!.click());
  expect(slices).toHaveBeenCalledTimes(1);
  await act(async()=>container.querySelector<HTMLButtonElement>(".execution-turn-time")!.click());
  await act(async()=>root.render(createElement(CompletedExecution,{...props,messages:[...messages]})));
  expect(slices).toHaveBeenCalledTimes(1);
  expect(container.querySelector(".execution-transcript")).toBeNull();
});
it("retains opened record details after unloading and reopening the completed transcript",async()=>{
  const messages=fixture(false);messages[0]!.entries!.splice(1,0,{kind:"thinking",text:"remembered thought",timestamp:0});
  const turn=buildTurnPresentations(messages,false).get(0)!;
  await act(async()=>root.render(createElement(CompletedExecution,{id:"persist:1",sessionId:"persist",messages,turn,durationMs:62000,renderSystemMessage:()=>null})));
  const heading=()=>container.querySelector<HTMLButtonElement>(".execution-turn-time")!;
  await act(async()=>heading().click());
  await act(async()=>container.querySelector<HTMLButtonElement>(".execution-process-toggle")!.click());
  const record=container.querySelector<HTMLDetailsElement>(".execution-process-record")!;
  await act(async()=>{record.open=true;record.dispatchEvent(new Event("toggle"));});
  expect(container.textContent).toContain("remembered thought");
  await act(async()=>heading().click());expect(container.querySelector(".execution-process-record")).toBeNull();
  await act(async()=>heading().click());
  expect(container.querySelector<HTMLDetailsElement>(".execution-process-record")?.open).toBe(true);
  expect(container.textContent).toContain("remembered thought");
});
