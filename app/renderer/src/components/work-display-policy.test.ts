// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setChatViewMode, useChatViewMode } from "../stores/chat-view-mode";
import { activeWorkHumanActions, workTurnStatus } from "./work-display-policy";
import type { ChatMessage } from "./chat-utils";

const user = (id:number):ChatMessage => ({id,role:"user",timestamp:id});
const ai = (id:number,stopReason?:string):ChatMessage => ({id,role:"ai",timestamp:id,stopReason});
it("keeps slow paths readable and removes success decoration only for turns with a final answer",()=>{
  const messages=[user(0),ai(1),ai(2,"stop"),user(3),ai(4,"stop"),user(5),ai(6,"aborted"),user(7),ai(8,"error")];
  const timings=new Map([[1,{first:1,active:false}],[2,{first:1,active:false}],[4,{first:4,active:false}],[6,{first:6,active:false}],[8,{first:8,active:false}]]);
  const finals=new Map([[2,[{kind:"text",text:"The result",timestamp:2}] as const],[6,[{kind:"text",text:"Partial result",timestamp:6}] as const]]);
  const work=workTurnStatus(messages,timings,finals);
  expect([...work.rows]).toEqual([[4,"done"],[6,"stopped"],[8,"error"]]);
  expect(work.latestSettled).toBe("error");
  expect(workTurnStatus([...messages,user(9)],timings,finals).latestSettled).toBeUndefined();
});

it("does not surface a previous approval link as actionable unless the same shell and session are still running",()=>{
  const event=(id:number,cmd:string):ChatMessage => ({...user(id),customType:"system_message",details:{kind:"human-action"},text:`notice\n命令: ${cmd}\n提示: continue`});
  const events=[event(10,"first"),event(22,"first"),event(24,"second")];
  const shells=[{sessionId:"here",command:"first",startedAt:20,status:"running" as const},{sessionId:"elsewhere",command:"second",startedAt:20,status:"running" as const}];
  expect([...activeWorkHumanActions(events,shells,"here")]).toEqual([1]);
  expect(activeWorkHumanActions(events,shells.map(task=>({...task,status:"stopping"})),"here").size).toBe(0);
});

it("keeps project and Mlin presentations on Code while Work is offline, even with a stored Work preference",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  function View(){const project=useChatViewMode(),mlin=useChatViewMode("code");return createElement("p",null,project+"/"+mlin);}
  try{
    localStorage.setItem("momentum.chat-view-mode","work");
    await act(async()=>{root.render(createElement(View));});
    expect(host.textContent).toBe("code/code");
    await act(async()=>setChatViewMode("work"));
    expect(host.textContent).toBe("code/code");
    await act(async()=>setChatViewMode("code"));
    expect(host.textContent).toBe("code/code");
  }finally{await act(async()=>root.unmount());host.remove();localStorage.removeItem("momentum.chat-view-mode");vi.unstubAllGlobals();}
});
