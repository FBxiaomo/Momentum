// @vitest-environment happy-dom
import {describe,expect,it,vi} from "vitest";
import {CHAT_DOCK_FADE_PX,CHAT_FOLLOW_THRESHOLD_PX,captureReadingAnchor,createChatTailMotion,restoreReadingAnchor,showTailButton} from "./chat-tail-motion";

it("优先稳定正在操作的过程按钮，首行消失后仍能用下一条可见消息恢复原文位置", () => {
  const scroller = document.body.appendChild(document.createElement("div"));
  const scroll = vi.fn();
  scroller.scrollBy = scroll;
  const locate = (el: HTMLElement, top: number, height: number) => {
    el.getBoundingClientRect = () => new DOMRect(0, top, 300, height);
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: height });
  };
  const add = (id: string, top: number) => {
    const row = scroller.appendChild(document.createElement("div"));
    row.dataset.readerKey = id;
    locate(row, top, 150);
    return row;
  };
  try {
    locate(scroller, 80, 400);
    add("0", -120);
    const first = add("1", 30);
    const second = add('queue:task"2', 180);
    const button = first.appendChild(document.createElement("button"));
    button.setAttribute("aria-controls", "step-1");
    button.setAttribute("aria-expanded", "true");
    locate(button, 100, 36);
    button.focus();
    const anchors = captureReadingAnchor(scroller, true);
    expect(anchors).toHaveLength(3);
    locate(button, 120, 36);
    restoreReadingAnchor(scroller, anchors);
    expect(scroll).toHaveBeenLastCalledWith({ top: 20, behavior: "instant" });
    button.remove();
    locate(first, 45, 150);
    restoreReadingAnchor(scroller, anchors);
    expect(scroll).toHaveBeenLastCalledWith({ top: 15, behavior: "instant" });
    locate(first, 45, 0);
    locate(second, 95, 150);
    restoreReadingAnchor(scroller, anchors);
    expect(scroll).toHaveBeenLastCalledWith({ top: -85, behavior: "instant" });
    first.remove();
    locate(second, 180.5, 150);
    restoreReadingAnchor(scroller, anchors);
    expect(scroll).toHaveBeenCalledTimes(3);
  } finally {
    scroller.remove();
  }
});

describe("return to latest button (Kimi Code hysteresis)", () => {
  const viewport = { clientHeight: 600, scrollHeight: 1600, scrollTop: 1000 };
  it("ignores zero-height viewports and negative scroll tops", () => {
    expect(showTailButton({ ...viewport, clientHeight: 0 }, false)).toBe(false);
    expect(showTailButton({ ...viewport, clientHeight: 0 }, true)).toBe(false);
    expect(showTailButton({ ...viewport, scrollHeight: 600, scrollTop: -120 }, true)).toBe(false);
  });
  it("shows once the gap exceeds half the viewport", () => {
    expect(showTailButton(viewport, false)).toBe(false);
    expect(showTailButton({ ...viewport, scrollTop: 700 }, false)).toBe(false);
    expect(showTailButton({ ...viewport, scrollTop: 699 }, false)).toBe(true);
  });
  it("hides within 80px of the bottom and keeps the previous state between thresholds", () => {
    expect(showTailButton({ ...viewport, scrollTop: 919 }, true)).toBe(true);
    expect(showTailButton({ ...viewport, scrollTop: 920 }, true)).toBe(false);
    expect(showTailButton({ ...viewport, scrollTop: 919 }, false)).toBe(false);
    expect(showTailButton({ ...viewport, scrollTop: 800 }, true)).toBe(true);
    expect(showTailButton({ ...viewport, scrollTop: 800 }, false)).toBe(false);
  });
});

describe("bottom fade spacing for the in-flow composer", () => {
  it("reserves only the 54px visual fade", () => {
    expect(CHAT_DOCK_FADE_PX).toBe(54);
  });
  it("uses Kimi Code's 24px follow threshold", () => {
    expect(CHAT_FOLLOW_THRESHOLD_PX).toBe(24);
  });
});

function driver() {
  let top=0,end=1600,reduced=false,following=true,now=0,id=0,reached=0;
  const requests=new Map<number,(t:number)=>void>();
  const writes:number[]=[];
  const motion=createChatTailMotion({
    frame:cb=>{requests.set(++id,cb);return id;}, cancel:n=>{requests.delete(n);},
    read:()=>following?{top,end,reduced}:null,
    write:value=>{top=Math.round(value);writes.push(top);}, reached:()=>{reached++;},
  });
  const frame=()=>{const entries=Array.from(requests);for(const [key,callback] of entries){requests.delete(key);callback(now+=16);}};
  return {motion,writes,frame,frames:(n:number)=>{for(let i=0;i<n;i++)frame();},
    get top(){return top;},get reached(){return reached;},get active(){return requests.size;},
    grow:(size:number)=>{end=size;},reduce:()=>{reduced=true;},
    detach:()=>{following=false;motion.cancel();},follow:()=>{following=true;motion.request();}};
}

describe("chat actual-tail motion",()=>{
  it("coalesces repeated geometry updates and never snaps to the last virtual row on the first frame",()=>{
    const d=driver();for(let i=0;i<25;i++)d.motion.request();
    expect(d.active).toBe(1);d.frame();
    expect(d.top).toBeGreaterThan(0);expect(d.top).toBeLessThan(1600);
    d.frames(80);expect(d.top).toBe(1600);expect(d.reached).toBe(1);expect(d.active).toBe(0);
  });
  it("follows changes outside the virtual list, through completion, using a single frame loop",()=>{
    const d=driver();d.motion.request();d.frames(4);
    d.grow(2100);d.motion.request();d.frame();expect(d.top).toBeLessThan(2100);
    d.grow(1950);d.motion.request();d.frames(100);
    expect(d.top).toBe(1950);expect(d.active).toBe(0);
  });
  it("user interruption wins; no content resize or stale completion can pull a detached reader",()=>{
    const d=driver();d.motion.request();d.frames(3);const reader=d.top;
    d.detach();d.grow(2400);d.motion.request();d.frames(100);
    expect(d.top).toBe(reader);expect(d.reached).toBe(0);
    d.follow();d.frame();expect(d.top).toBeGreaterThan(reader);expect(d.top).toBeLessThan(2400);
    d.frames(100);expect(d.top).toBe(2400);expect(d.reached).toBe(1);
  });
  it("reduced motion applies immediately and a missing scroller never acknowledges unread content",()=>{
    const d=driver();d.reduce();d.detach();d.motion.request();d.frame();expect(d.writes).toEqual([]);
    d.follow();d.frame();expect(d.writes).toEqual([1600]);expect(d.reached).toBe(1);
  });
});
