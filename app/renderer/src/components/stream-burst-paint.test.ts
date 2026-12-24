// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableIframePageLoading":true}}
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect,it,vi } from "vitest";
import { TextBlockView } from "./ChatBlocks";
import { burstFrame, packetWindow, planProseBurst } from "./stream-burst-paint";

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
it("spreads bursts across a bounded number of frames and never delays the final text",()=>{
  const f=fixture(), original="开头", a=original+"连续输出测试".repeat(12), b=a+"END";
  try {
    f.render(original);f.render(a);f.render(b);expect(f.frames.size).toBe(1);
    f.paint();const first=f.host.textContent!.trim();expect(first.length).toBeGreaterThan(original.length);expect(first.length).toBeLessThan(b.length);expect(b.startsWith(first)).toBe(true);
    f.paint();
    expect(f.host.textContent!.trim().length).toBeGreaterThan(first.length);
    expect(f.host.textContent!.trim().length).toBeLessThan(b.length);
    for(let i=0;i<7;i++)f.paint();
    expect(f.host.textContent!.trim()).toBe(b);expect(f.frames.size).toBe(0);
    f.render(b+"另一大段".repeat(15));f.paint();expect(f.frames.size).toBe(1);
    const done=b+"最终修订";f.render(done,false,false);expect(f.host.textContent!.trim()).toBe(done);
    expect(f.frames.size).toBe(0);expect(f.host.querySelector(".stream-tail-fade")).toBeNull();
  } finally { f.close(); }
});
it("paces small batches without replacing the paragraph, and accepts corrections immediately",()=>{
  const f=fixture(), a="自然语言", b=a+"连续均匀地展示文字";
  try {
    f.render(a);const paragraph=f.host.querySelector("p");f.render(b);
    for(let i=0;i<3;i++){
      f.paint();expect(f.host.querySelector("p")).toBe(paragraph);
      expect(f.host.textContent!.length).toBeLessThan(b.length);
      expect(b.startsWith(f.host.textContent!)).toBe(true);
    }
    f.render("重新开始");expect(f.host.textContent!.trim()).toBe("重新开始");expect(f.frames.size).toBe(0);
  }finally{f.close()}
});
it("honors elapsed time, falls back after stalls and delivers the latest snapshot under sustained load",()=>{
  expect(packetWindow(70,15)).toBeLessThan(50);
  expect(packetWindow(70,2000)).toBe(76);
  const target="一段连续更新的文字";
  const plan=planProseBurst("一",target,10,100)!;
  expect(burstFrame(plan,25).length).toBeLessThan(burstFrame(plan,70).length);
  expect(burstFrame(plan,300)).toBe(target);
  const f=fixture();
  try {
    let latest="开始";f.render(latest);
    for(let i=0;i<30;i++){ latest+="保持顺序";f.render(latest);f.paint();expect(latest.startsWith(f.host.textContent!)).toBe(true); }
    for(let i=0;i<9;i++)f.paint();
    expect(f.host.textContent!.trim()).toBe(latest);expect(f.frames.size).toBe(0);
  }finally{f.close()}
});
it("paces paragraphs without spending a frame on whitespace or splitting structural lines", () => {
  const start = "前文。";
  const target = start + "\r\n\r\n下一段继续输出。  ";
  const plan = planProseBurst(start, target, 0, packetWindow(150, 150))!;
  expect(burstFrame(plan, 0)).toBe(start + "\r\n\r\n下");
  expect(burstFrame(plan, 150)).toBe(target);
  for (const line of ["- 列表", "1. 列表", "    code", "标题\n---", "|表|格|", "## 标题"]) {
    expect(planProseBurst(start, start + "\n\n" + line, 0, 150)).toBeUndefined();
    expect(planProseBurst(start + "\n", start + "\n" + line, 0, 150)).toBeUndefined();
  }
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
    expect(parts[1]?.textContent).toMatch(/^第/);
    expect(f.host.textContent).not.toContain("继续增长");
    f.render(target, false, false);
    expect(f.host.textContent).toContain("第二段内容继续增长。");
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

it("does not split a grapheme, interpolate a rewrite, an open fence, or a large pasted snapshot",()=>{
  const tail="👩🏽‍💻".repeat(9);const prefix="前言";const staged=burstFrame(planProseBurst(prefix,prefix+tail,0,80)!,0);
  expect(staged.length).toBeLessThan((prefix+tail).length);expect([...new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(staged.slice(prefix.length))].every(x=>x.segment==="👩🏽‍💻")).toBe(true);
  for (const [a,b] of [[prefix,"改写"],["```text\n","```text\n"+"a".repeat(30)],[prefix,prefix+"x".repeat(300)],[prefix,prefix+"x".repeat(28)+"\n# 标题"]])expect(planProseBurst(a!,b!,0,80)).toBeUndefined();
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
