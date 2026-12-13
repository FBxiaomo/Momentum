// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTabStore } from "../stores/tab-store";
import { ProjectTreePanel } from "./ProjectTreePanel";

let root:Root,screen:HTMLDivElement;
const fixture={id:"p-loader",path:"fixture-project",name:"Fixture project"};
const sessions=[
  {sessionId:"dots-a",title:"Alpha conversation",createdAt:1,updatedAt:2,pinnedAt:1},
  {sessionId:"dots-b",title:"Beta conversation",createdAt:1,updatedAt:2},
];
const noOp=()=>{};
const row=(title:string)=>Array.from(screen.querySelectorAll<HTMLButtonElement>("button.pt-session-item")).find(el=>el.textContent?.includes(title))!;
const dots=(title:string)=>row(title).querySelector("[data-session-loading-dots]");
beforeEach(async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("electronAPI",{project:{list:async()=>[fixture]},conv:{list:async()=>sessions}});
  screen=document.createElement("div");document.body.append(screen);root=createRoot(screen);
  await act(async()=>root.render(createElement(ProjectTreePanel,{
    activeProjectId:fixture.id,activeSessionId:"dots-b",searchQuery:"",
    onSelectProject:noOp,onSelectSession:noOp,onNewSessionInProject:noOp,onShowProjectFiles:noOp,
    onNewProject:noOp,onImportProject:noOp,
  })));
});
afterEach(async()=>{
  await act(async()=>root.unmount());screen.remove();
  for(const {sessionId} of sessions)useTabStore.getState().setSessionRunning(sessionId,false);
  vi.unstubAllGlobals();
});
describe("sidebar loading dots use the real per-session running store",()=>{
  it("shows three dots only on running rows independently of selection; keeps the pin separate",async()=>{
    expect(row("Beta").classList.contains("active")).toBe(true);
    expect(screen.querySelector("[data-session-loading-dots]")).toBeNull();
    await act(async()=>useTabStore.getState().setSessionRunning("dots-a",true));
    expect(dots("Alpha")?.children).toHaveLength(3);
    expect(dots("Alpha")?.getAttribute("aria-hidden")).toBe("true");
    expect(row("Alpha").getAttribute("aria-label")).toContain("Alpha conversation");
    expect(row("Alpha").querySelector(".pt-pin-dot")).not.toBeNull();
    expect(dots("Beta")).toBeNull();
    await act(async()=>useTabStore.getState().setSessionRunning("dots-b",true));
    expect(screen.querySelectorAll("[data-session-loading-dots]")).toHaveLength(2);
    await act(async()=>useTabStore.getState().setSessionRunning("dots-a",false));
    expect(dots("Alpha")).toBeNull();expect(dots("Beta")).not.toBeNull();
    await act(async()=>useTabStore.getState().setSessionRunning("dots-b",false));
    expect(screen.querySelector("[data-session-loading-dots]")).toBeNull();
  });
  it("stops painting collapsed rows and restores the indicator when reopened",async()=>{
    await act(async()=>useTabStore.getState().setSessionRunning("dots-b",true));
    const project=screen.querySelector<HTMLButtonElement>(".pt-project-main")!;
    expect(dots("Beta")).not.toBeNull();
    await act(async()=>project.click());
    expect(dots("Beta")).toBeNull();
    expect(useTabStore.getState().runningSessions.has("dots-b")).toBe(true);
    await act(async()=>project.click());
    expect(dots("Beta")).not.toBeNull();
  });
});
