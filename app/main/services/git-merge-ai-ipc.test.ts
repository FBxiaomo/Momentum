import { EventEmitter } from "node:events";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { Store } from "./store";
import { registerGitMergeAiIpc } from "./git-merge-ai-ipc";

const f = vi.hoisted(() => ({ repo: vi.fn(), settings: vi.fn() }));
vi.mock("./native-config", () => ({ getNativeConfig: f.repo }));
vi.mock("./ui-language", () => ({ getUiLanguageState: f.settings }));
type Handler = (event:IpcMainInvokeEvent,...args:unknown[])=>unknown;

function fixture() {
  const handlers = new Map<string, Handler>();
  const frame = {};
  const sender = Object.assign(new EventEmitter(), {id:12, isDestroyed:()=>false, mainFrame:frame});
  const event = {sender, senderFrame:frame} as unknown as IpcMainInvokeEvent;
  const read = vi.fn(async () => ({path:"a.json", base:"1", ours:"2", theirs:"3", result:"conflict", binary:false}));
  const store = {} as Store;
  const rootOf = (_event:IpcMainInvokeEvent,id:unknown) => { if(id !== "active") throw Error("Invalid project"); return "/synthetic"; };
  const completeSimple = vi.fn(async () => fauxAssistantMessage(JSON.stringify({text:"4",summary:"suggestion",risks:[]})));
  const runtime = vi.fn(async () => ({completeSimple}));
  f.repo.mockResolvedValue({getRuntime:runtime,getDefaultModel:()=>({id:"fixture",provider:"qa",baseUrl:"https://qa.invalid",maxTokens:256}),modelConfigRevision:()=>"revision"});
  f.settings.mockReturnValue({locale:"en"});
  registerGitMergeAiIpc({handle:(name:string,handler:Handler)=>handlers.set(name,handler)} as Pick<IpcMain,"handle">,rootOf,store,read);
  const call=(channel:string,...args:unknown[])=>handlers.get("project:merge-ai-"+channel)!(event,...args);
  return { handlers,event,sender,read,runtime,completeSimple,call };
}

beforeEach(()=>{vi.resetAllMocks();});
it("does not query model configuration or send files on unauthorised project or subframe", async()=>{
  const x=fixture();
  await expect(x.call("model","wrong")).rejects.toThrow("Invalid project");
  await expect(x.handlers.get("project:merge-ai-model")!({...x.event,senderFrame:{}} as unknown as IpcMainInvokeEvent,"active")).rejects.toThrow(/unavailable/);
  expect(f.repo).not.toHaveBeenCalled();
  expect(x.read).not.toHaveBeenCalled(); expect(x.completeSimple).not.toHaveBeenCalled();
});
it("keeps model inspection read-only; only an explicit confirmed route reads the pinned conflict", async()=>{
  const x=fixture(), model=await x.call("model","active");
  expect(x.read).not.toHaveBeenCalled(); expect(x.completeSimple).not.toHaveBeenCalled();
  await expect(x.call("propose","active","ticket","a.json",{provider:"qa"})).rejects.toThrow();
  expect(x.read).not.toHaveBeenCalled();
  await expect(x.call("propose","active","ticket","a.json",model)).resolves.toMatchObject({text:"4",provider:"qa",modelId:"fixture"});
  expect(x.read.mock.calls).toEqual([["/synthetic",12,"ticket","a.json"],["/synthetic",12,"ticket","a.json"]]);
  expect(x.sender.listenerCount("destroyed")).toBe(0);
});
it("cancels a slow provider bootstrap and releases window occupancy without ever reading a file", async()=>{
  const x=fixture(), model=await x.call("model","active");
  x.runtime.mockImplementationOnce(()=>new Promise(()=>{}));
  const inFlight=x.call("propose","active","one","a.json",model);
  await expect(x.call("propose","active","two","a.json",model)).rejects.toThrow("already running");
  x.call("cancel","active","one","a.json");
  await expect(inFlight).rejects.toThrow();
  expect(x.read).not.toHaveBeenCalled();expect(x.completeSimple).not.toHaveBeenCalled();
  expect(x.sender.listenerCount("destroyed")).toBe(0);
  await expect(x.call("propose","active","two","a.json",model)).resolves.toMatchObject({text:"4"});
});
