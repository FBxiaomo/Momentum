// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TextBlockView } from "./ChatBlocks";

it("uses a neutral plaintext card, preserves its raw line breaks when copied, and leaves real code fences alone",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers();
  const box=document.body.appendChild(document.createElement("div"));
  const root=createRoot(box);
  const copy=vi.spyOn(navigator.clipboard,"writeText").mockResolvedValue(undefined);
  const render=(text:string,streaming=false)=>act(async()=>root.render(createElement(TextBlockView,{block:{kind:"text",text},streaming,tail:streaming})));
  try{
    const raw="\r\n  摘录第一行\r\n\t路径不自动改写\r\n";
    await render("\x60\x60\x60TEXT\r\n"+raw+"\r\n\x60\x60\x60");
    expect(box.querySelector(".plain-fence")?.getAttribute("data-variant")).toBe("text");
    expect(box.querySelector(".plain-fence-body")?.textContent).toBe(raw);
    await act(async()=>box.querySelector<HTMLButtonElement>(".plain-fence-copy")!.click());
    expect(copy).toHaveBeenCalledExactlyOnceWith(raw);
    await act(async()=>vi.advanceTimersByTime(2100));
    await render("\x60\x60\x60typescript\nconst value = 1;\n\x60\x60\x60");
    expect(box.querySelector(".plain-fence")).toBeNull();
    expect(box.querySelector("pre")?.textContent).toContain("const value = 1;");
    expect(box.textContent).toContain("TypeScript");
  }finally{await act(async()=>root.unmount());box.remove();vi.restoreAllMocks();vi.useRealTimers();vi.unstubAllGlobals();}
});

it("keeps an unfinished fence quiet, then recognizes JSON without changing the exact copied payload",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const box=document.body.appendChild(document.createElement("div"));
  const root=createRoot(box);
  const raw='{"label":"fixture","amount":9007199254740993,"longField":"a long text value not to be copied from rendered tokens"}';
  const render=(text:string,streaming=false)=>act(async()=>root.render(createElement(TextBlockView,{block:{kind:"text",text},streaming,tail:streaming})));
  try{
    await render("\x60\x60\x60text\n"+raw,true);
    expect(box.querySelector(".plain-fence")?.getAttribute("data-variant")).toBe("text");
    await render("\x60\x60\x60text\n"+raw+"\n\x60\x60\x60");
    expect(box.querySelector(".plain-fence")?.getAttribute("data-variant")).toBe("json");
    expect(box.querySelector(".plain-fence-value")?.textContent).toBe("9007199254740993");
  }finally{await act(async()=>root.unmount());box.remove();vi.unstubAllGlobals();}
});
