// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CodeToolDisclosureScope, useCodeToolDisclosure } from "./code-tool-disclosure";
import { useProcessDisclosure } from "./chat-process-disclosure";

beforeEach(()=>{ vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); useProcessDisclosure.setState({expanded:{}}); });
afterEach(()=>{ vi.unstubAllGlobals(); useProcessDisclosure.setState({expanded:{}}); });

function Row({callId, fallback}:{callId?:string;fallback:boolean}) {
  const [choice,setChoice]=useCodeToolDisclosure("tool",callId), open=choice??fallback;
  return createElement("button",{"aria-expanded":open,onClick:()=>setChoice(!open)},open?"expanded":"collapsed");
}
it("restores manual Code detail state after Work unmounts Code, not across other sessions or tools",()=>{
  const host=document.createElement("div"), root=createRoot(host);
  const code=(scope:string,callId:string, fallback=true)=>act(()=>root.render(
    createElement(CodeToolDisclosureScope.Provider,{value:scope},createElement(Row,{callId,fallback}))));
  try {
    code("session-A:turn-1","call-1");expect(host.textContent).toBe("expanded");
    act(()=>host.querySelector("button")!.click());expect(host.textContent).toBe("collapsed");
    act(()=>root.render(createElement("p",null,"Work")));expect(host.querySelector("button")).toBeNull();
    code("session-A:turn-1","call-1");expect(host.textContent).toBe("collapsed");
    code("session-B:turn-1","call-1");expect(host.textContent).toBe("expanded");
    code("session-A:turn-1","call-2",false);expect(host.textContent).toBe("collapsed");
    act(()=>host.querySelector("button")!.click());
    act(()=>root.render(null));code("session-A:turn-1","call-2",false);
    expect(host.textContent).toBe("expanded");
    expect(Object.values(useProcessDisclosure.getState().expanded)).toEqual([false,true]);
  } finally {act(()=>root.unmount());}
});
it("keeps non-Code and legacy tools without stable IDs local to their mounted instance",()=>{
  const host=document.createElement("div"), root=createRoot(host);
  for(const [scope,id] of [[null,"stable"],["session",undefined]] as const){
    const mount=()=>act(()=>root.render(createElement(CodeToolDisclosureScope.Provider,{value:scope},createElement(Row,{callId:id,fallback:false}))));
    mount();act(()=>host.querySelector("button")!.click());expect(host.textContent).toBe("expanded");
    act(()=>root.render(null));mount();expect(host.textContent).toBe("collapsed");
    act(()=>root.render(null));
  }
  expect(useProcessDisclosure.getState().expanded).toEqual({});act(()=>root.unmount());
});
