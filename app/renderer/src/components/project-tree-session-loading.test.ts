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
  it("keeps the dots through their exit and ignores a stale finish after thinking resumes", async () => {
    const running = (value: boolean) => act(async () => useTabStore.getState().setSessionRunning("dots-b", value));
    await running(true);
    const indicator = dots("Beta")!.parentElement!;
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    Object.defineProperty(indicator, "getAnimations", { value: () => [{ finished }] });
    await running(false);
    expect(indicator.hasAttribute("data-exiting")).toBe(true);
    expect(dots("Beta")?.children).toHaveLength(3);
    await running(true);
    await act(async () => finish());
    expect(dots("Beta")?.parentElement).toBe(indicator);
    expect(indicator.hasAttribute("data-exiting")).toBe(false);
    await running(false);
    expect(dots("Beta")).toBeNull();
  });
  it("auto-names the right-clicked inactive session and keeps the active row unchanged", async () => {
    let finish!: (result: { ok: true; title: string }) => void;
    const autoName = vi.fn(() => new Promise<{ ok: true; title: string }>(resolve => { finish = resolve; }));
    window.electronAPI.conv.autoName = autoName;
    async function openMenu() {
      await act(async () => { row("Alpha").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
      return document.querySelector<HTMLButtonElement>('[role="menuitem"] [data-icon="autoTitle"]')!.closest("button")!;
    }
    const action = await openMenu();
    await act(async () => action.click());
    expect(autoName).toHaveBeenCalledExactlyOnceWith("dots-a", fixture.path);
    expect(document.querySelector("[data-pt-menu]")).toBeNull();
    expect(dots("Alpha")?.getAttribute("data-session-loading-dots")).toBe("naming");
    expect(dots("Alpha")?.children).toHaveLength(3);
    expect(row("Alpha").getAttribute("aria-label")).toContain("Alpha conversation");
    await act(async () => useTabStore.getState().setSessionRunning("dots-a", true));
    expect(dots("Alpha")?.getAttribute("data-session-loading-dots")).toBe("naming");
    expect((await openMenu()).disabled).toBe(true);
    const orbit = dots("Alpha")!.parentElement!;
    let settle!: () => void;
    const finished = new Promise<void>(resolve => { settle = resolve; });
    Object.defineProperty(orbit, "getAnimations", { value: () => [{ finished }] });
    await act(async () => finish({ ok: true, title: "Inventory sync" }));
    expect(orbit.hasAttribute("data-exiting")).toBe(true);
    expect(row("Inventory sync").querySelector('[data-icon="chat"]')).toBeNull();
    await act(async () => settle());
    expect(dots("Inventory sync")?.getAttribute("data-session-loading-dots")).toBe("reply");
    await act(async () => useTabStore.getState().setSessionRunning("dots-a", false));
    expect(dots("Inventory sync")).toBeNull();
    expect(row("Beta").classList.contains("active")).toBe(true);
    expect(row("Inventory sync").querySelector(".pt-pin-dot")).not.toBeNull();
  });
  it("matches the open folder to the tree state and swaps the chat icon for the activity indicator", async () => {
    const project = screen.querySelector<HTMLButtonElement>(".pt-project-main")!;
    const folder = () => project.querySelector(".pt-folder-icon")?.getAttribute("data-icon");
    const message = () => row("Beta").querySelector('[data-icon="chat"]');
    expect(folder()).toBe("folderOpen");
    expect(message()?.getAttribute("aria-hidden")).toBe("true");
    await act(async () => useTabStore.getState().setSessionRunning("dots-b", true));
    expect(message()).toBeNull();
    expect(dots("Beta")).not.toBeNull();
    await act(async () => useTabStore.getState().setSessionRunning("dots-b", false));
    expect(message()).not.toBeNull();
    await act(async () => project.click());
    expect(folder()).toBe("folder");
    await act(async () => project.click());
    expect(folder()).toBe("folderOpen");
  });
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
