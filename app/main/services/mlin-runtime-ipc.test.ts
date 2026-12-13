import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebContents } from "electron";

const m = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => unknown>(),
  quit: undefined as (()=>void) | undefined,
  start: vi.fn(), stop: vi.fn(), list: vi.fn(), enqueue: vi.fn(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, fn: (e: unknown, ...args: unknown[])=>unknown) => m.handlers.set(name,fn) },
  app: { once: (_name: string, fn: ()=>void) => { m.quit=fn; } } }));
vi.mock("./mlin-runtime", () => ({ MlinRuntime: class { start=m.start; stop=m.stop; list=m.list; enqueue=m.enqueue; } }));
import { registerMlinLocalRuntime, trustMlinHost } from "./mlin-runtime-ipc";

const base = "http://localhost:5173", id="57ef8489-027d-4f11-befb-183ee8efbe77";
const event = (url:string, trust=true, top=true, dedicated=false) => {
  const mainFrame={url}, sender={mainFrame, getURL:()=>url,isDestroyed:()=>false};
  if(trust) trustMlinHost(sender as unknown as WebContents,dedicated);
  return {sender,senderFrame:top?mainFrame:{url}};
};
describe("Mlin fixed local diagnostic bridge", () => {
  beforeEach(()=>{vi.resetAllMocks();m.handlers.clear();m.quit=undefined;});
  it("accepts registered main and detached hosts but not project-task pages, foreign documents or subframes",()=>{
    registerMlinLocalRuntime("unused",base);
    const list=m.handlers.get("mlin:local-runs:list")!;
    for(const route of ["/", "/project/p-1", "/mlin"]) list(event(base+"/#"+route));
    expect(m.list).toHaveBeenCalledTimes(3);
    for(const e of [event(base+"/#/mlin",false),event(base+"/#/mlin",true,false),event(base+"/other#/mlin"),event("https://example.invalid/#/mlin"),event(base+"/#/mlin/task/p/1/2")]){
      expect(()=>list(e)).toThrow("Mlin host required");
    }
    expect(m.list).toHaveBeenCalledTimes(3);
  });
  it("accepts only a UUID and hardcodes the delay, without passing payload data",()=>{
    registerMlinLocalRuntime("unused",base);
    const enqueue=m.handlers.get("mlin:local-runs:enqueue")!, host=event(base+"/#/mlin");
    for(const value of ["",{},"run-this", {id,delayMs:1}])expect(()=>enqueue(host,value)).toThrow("Invalid request ID");
    enqueue(host,id);expect(m.enqueue).toHaveBeenCalledExactlyOnceWith(id,5000);
  });
  it("never grants approval visibility to regular hosts, route spoofing, subframes or project task routes",()=>{
    const managed={list:vi.fn(),decide:vi.fn(),pendingApprovalCount:vi.fn(()=>2)};
    registerMlinLocalRuntime("unused",base,managed);
    const list=m.handlers.get("mlin:managed-runs:list")!, decide=m.handlers.get("mlin:managed-runs:decide")!;
    for(const e of [event(base+"/#/project/p"),event(base+"/#/mlin"),event(base+"/#/mlin",true,false,true),event(base+"/#/mlin/task/p/1/2",true,true,true),event("https://example.invalid/#/mlin",true,true,true)]) {
      expect(()=>list(e)).toThrow("Private Mlin window required");
      expect(()=>decide(e,"valid",1,"approve")).toThrow("Private Mlin window required");
    }
    const count=m.handlers.get("mlin:managed-runs:pending-count")!;
    expect(count(event(base+"/#/project/p"))).toBe(2);
    expect(()=>count(event(base+"/#/mlin",true,false,true))).toThrow("Mlin host required");
    expect(managed.list).not.toHaveBeenCalled();expect(managed.decide).not.toHaveBeenCalled();
    const host=event(base+"/#/mlin?activity=1",true,true,true);list(host);decide(host,"occ:3",2,"approve");
    expect(managed.list).toHaveBeenCalledTimes(1);expect(managed.decide).toHaveBeenCalledExactlyOnceWith("occ:3",2,"approve");
    for(const args of [["a b",1,"reject"],["occ",1,"run"],["occ",0,"approve"],["occ",1.5,"approve"],["occ","2","approve"]]) {
      expect(()=>decide(host,...args)).toThrow("Invalid managed decision");
    }
    expect(managed.decide).toHaveBeenCalledTimes(1);
  });
  it("isolates startup failure, allows recovery on read, and releases the service on quit",()=>{
    const warning=vi.spyOn(console,"warn").mockImplementation(()=>{});m.start.mockImplementationOnce(()=>{throw Error("busy");});
    try{
      expect(()=>registerMlinLocalRuntime("unused",base)).not.toThrow();expect(m.stop).toHaveBeenCalledTimes(1);
      m.list.mockReturnValue([]);expect(m.handlers.get("mlin:local-runs:list")!(event(base+"/#/mlin"))).toEqual([]);
      expect(m.start).toHaveBeenCalledTimes(2);m.quit?.();expect(m.stop).toHaveBeenCalledTimes(2);
    }finally{warning.mockRestore();}
  });
});