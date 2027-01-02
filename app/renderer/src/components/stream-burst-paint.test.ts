// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableIframePageLoading":true}}
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect,it,vi } from "vitest";
import { TextBlockView } from "./ChatBlocks";

function fixture(reduced=false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.spyOn(document,"hidden","get").mockReturnValue(false);
  vi.spyOn(window,"matchMedia").mockImplementation(query=>({matches:query.includes("reduced-motion") && reduced} as MediaQueryList));
  let sequence=0;const frames=new Map<number,FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame",(cb:FrameRequestCallback)=>{const n=++sequence;frames.set(n,cb);return n;});
  vi.stubGlobal("cancelAnimationFrame",(n:number)=>frames.delete(n));
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  return {host,frames,paint:()=>act(()=>{const batch=[...frames.values()];frames.clear();for(const f of batch)f(16*sequence);}),
    render:(text:string,streaming=true,tail=true)=>act(()=>root.render(createElement(TextBlockView,{block:{kind:"text",text,keyPrefix:"row"},streaming,tail}))),
    close:()=>{act(()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();}};
}
it("coalesces same-frame packets into one complete snapshot without replaying characters", () => {
  const f = fixture(), original = "开头", a = original + "连续输出测试".repeat(12), b = a + "END";
  try {
    f.render(original);
    const paragraph = f.host.querySelector("p");
    f.render(a);
    f.render(b);
    expect(f.frames.size).toBe(1);
    expect(f.host.textContent).toBe(original);
    f.paint();
    expect(f.host.textContent).toBe(b);
    expect(f.host.querySelector("p")).toBe(paragraph);
    expect(f.frames.size).toBe(0);

    f.render(b + "另一大段".repeat(15));
    expect(f.frames.size).toBe(1);
    const done = b + "最终修订";
    f.render(done, false, false);
    expect(f.host.textContent!.trim()).toBe(done);
    expect(f.frames.size).toBe(0);
    expect(f.host.querySelector(".stream-tail-fade")).toBeNull();
  } finally { f.close(); }
});

it("shows whole small appends and accepts corrections before the next frame", () => {
  const f = fixture(), a = "自然语言", b = a + "连续均匀地展示文字";
  try {
    f.render(a);
    const paragraph = f.host.querySelector("p");
    f.render(b);
    f.paint();
    expect(f.host.querySelector("p")).toBe(paragraph);
    expect(f.host.textContent).toBe(b);
    expect(f.frames.size).toBe(0);
    f.render(b + "尚未显示");
    f.render("重新开始");
    expect(f.host.textContent).toBe("重新开始");
    expect(f.frames.size).toBe(0);
  } finally { f.close(); }
});

it("never builds a backlog under sustained load", () => {
  const f = fixture();
  try {
    let latest = "开始";
    f.render(latest);
    for (let i = 0; i < 30; i++) {
      latest += "保持顺序";
      f.render(latest);
      f.paint();
      expect(f.host.textContent).toBe(latest);
      expect(f.frames.size).toBe(0);
    }
  } finally { f.close(); }
});

it("paints paragraph and Markdown boundaries as received without an intermediate marker", () => {
  const f = fixture(), start = "前文。";
  try {
    for (const [line, rendered] of [["- 列表", "列表"], ["1. 列表", "列表"], ["标题\n---", "标题"], ["## 标题", "标题"]] as const) {
      f.render(start);
      f.render(start + "\n\n" + line);
      f.paint();
      expect(f.host.querySelector(".chat-markdown-part:last-child")?.textContent?.trim()).toBe(rendered);
      expect(f.frames.size).toBe(0);
    }
  } finally { f.close(); }
});

it("settles a mid-paragraph interruption immediately without a pending replay", () => {
  const f = fixture(), start = "第一段。", target = start + "\n\n第二段内容继续增长。";
  try {
    f.render(start);
    f.render(target);
    f.paint();
    const parts = f.host.querySelectorAll(".chat-markdown-part");
    expect(parts).toHaveLength(2);
    expect(parts[0]?.textContent?.trim()).toBe(start);
    expect(parts[1]?.textContent?.trim()).toBe("第二段内容继续增长。");
    f.render(target + "尚未显示");
    expect(f.frames.size).toBe(1);
    f.render(target, false, false);
    expect(f.host.textContent).toContain("第二段内容继续增长。");
    expect(f.host.textContent).not.toContain("尚未显示");
    expect(f.frames.size).toBe(0);
  } finally { f.close(); }
});
it("paints live updates directly with reduced motion and uses the newest tail flag",()=>{
  const f=fixture(true), text="开头"+"分段展示文字".repeat(12);
  try { f.render("开头");f.render(text);f.render(text,true,false);f.paint();
    expect(f.host.textContent!.trim()).toBe(text);expect(f.frames.size).toBe(0);expect(f.host.querySelector(".stream-tail-fade")).toBeNull();
  } finally{ f.close(); }
});
it("keeps the same copy button and focus while a fence closes, its prefix freezes and the turn completes",()=>{
  const f=fixture(), raw="前言。\n\n```text\n第一行";
  try {f.render(raw);const first=f.host.querySelector<HTMLButtonElement>(".plain-fence-copy")!;expect(first).toBeTruthy();first.focus();
    f.render(raw+"\n```\n\n后文\n");f.paint();expect(f.host.querySelector(".plain-fence-copy")).toBe(first);expect(document.activeElement).toBe(first);
    f.render(raw+"\n```\n\n后文\n结束",false,false);expect(f.host.querySelector(".plain-fence-copy")).toBe(first);expect(document.activeElement).toBe(first);
  }finally{f.close();}
});
it("does not insert phantom paragraphs around a frozen fence or lose text at settlement",()=>{
  const f=fixture(), mark=String.fromCharCode(96).repeat(3);
  const source="段落一。\n\n段落二。\n\n"+mark+"ts\nconst answer = 42;\n"+mark+"\n\n正文。";
  try {
    f.render("段落一。");f.render(source);f.paint();
    const paragraphs=()=>Array.from(f.host.querySelectorAll(".chat-markdown-part"))
      .flatMap(el=>el.textContent!.trim().split(/\n+/));
    expect(paragraphs()).toEqual(["段落一。","段落二。","正文。"]);
    const code=f.host.querySelector("pre");
    expect(code).toBeTruthy();
    expect(f.host.querySelector(".chat-markdown-part:empty")).toBeNull();
    expect(f.host.querySelector(".not-prose")?.nextElementSibling?.textContent?.trim()).toBe("正文。");
    f.render(source,false,false);
    expect(f.host.querySelector("pre")).toBe(code);
    expect(paragraphs()).toEqual(["段落一。","段落二。","正文。"]);
  }finally{f.close()}
});

it("coalesces a long open code fence and catches up to the latest snapshot", () => {
  const f = fixture();
  const opening = "固定前言。\n\n```ts\n";
  let code = "const value = 42;\n".repeat(10000);
  try {
    f.render(opening + code);
    const prefix = f.host.querySelector("p");
    const pre = f.host.querySelector("pre");
    expect(pre?.textContent).toBe(code);
    let paints = 0;
    let previous = code;
    for (let i = 0; i < 80; i++) {
      code += "// update " + i + "\n";
      f.render(opening + code);
      expect(f.frames.size).toBe(1);
      f.paint();
      const displayed = pre?.textContent ?? "";
      expect(code.startsWith(displayed)).toBe(true);
      if (displayed !== previous) paints++;
      previous = displayed;
    }
    expect(paints).toBe(20);
    for (let i = 0; i < 4; i++) f.paint();
    expect(pre?.textContent).toBe(code);
    expect(f.frames.size).toBe(0);
    expect(f.host.querySelector("p")).toBe(prefix);

    f.render(opening + code + "// waiting\n");
    f.paint();
    expect(f.frames.size).toBe(1);
    f.render(opening + code + "```\n\n修订后文。", false, false);
    expect(pre?.textContent).toBe(code.trimEnd());
    expect(f.host.textContent).toContain("修订后文。");
    expect(f.frames.size).toBe(0);
  } finally {
    f.close();
  }
});

it("paints a long fence closure and corrections before the next coalescing window", () => {
  const f = fixture();
  const opening = "```ts\n";
  const code = "x".repeat(12000);
  try {
    f.render(opening + code);
    f.render(opening + code + " first");
    f.paint();
    const closed = opening + code + " closed\n```\n\nNext";
    f.render(closed);
    f.paint();
    expect(f.host.querySelector("pre")?.textContent).toBe(code + " closed");
    expect(f.host.textContent).toContain("Next");
    expect(f.frames.size).toBe(0);

    f.render(closed + "!");
    f.paint();
    expect(f.host.textContent).toContain("Next!");
    expect(f.frames.size).toBe(0);

    f.render("Corrected");
    expect(f.host.textContent).toBe("Corrected");
    expect(f.frames.size).toBe(0);
  } finally {
    f.close();
  }
});

it("never synthesizes half a grapheme, a fence fragment or an intermediate pasted snapshot", () => {
  const f = fixture();
  try {
    for (const [prefix, append] of [["前言", "👩🏽‍💻".repeat(9)], ["前言", "x".repeat(300)], ["```text\n", "a".repeat(30)]] as const) {
      f.render(prefix);
      f.render(prefix + append);
      f.paint();
      expect(f.host.textContent).toContain(append);
      expect(f.frames.size).toBe(0);
    }
  } finally { f.close(); }
});

it("does not close or reopen an already-open HTML preview when streamed text after its fence freezes or finalizes",async()=>{
  const f=fixture(), previous=window.electronAPI;
  const open=vi.fn(async()=>"about:blank"),close=vi.fn(async()=>{});
  Object.assign(window,{electronAPI:{chatHtmlPreview:{open,close}}});
  const fence="```html\n<p>fixture</p>\n```";
  try {
    f.render(fence);const trigger=f.host.querySelector("button")!;await act(async()=>trigger.click());
    const preview=document.querySelector("iframe");expect(preview).toBeTruthy();expect(open).toHaveBeenCalledTimes(1);
    f.render(fence+"\n\n第三段\n");f.paint();
    f.render(fence+"\n\n第三段\n收尾",false,false);
    expect(document.querySelector("iframe")).toBe(preview);expect(close).not.toHaveBeenCalled();expect(open).toHaveBeenCalledTimes(1);
  } finally {f.close();Object.assign(window,{electronAPI:previous});}
});
