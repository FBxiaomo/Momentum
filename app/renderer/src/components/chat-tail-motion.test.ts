import {describe,expect,it} from "vitest";
import {createChatTailMotion, showTailButton} from "./chat-tail-motion";

describe("return to latest button", () => {
  const viewport = { clientHeight: 600, scrollHeight: 1600, scrollTop: 1000 };
  it("ignores wheel intent without displacement, short chats and small scrolls", () => {
    expect(showTailButton(viewport, false)).toBe(false);
    expect(showTailButton({ ...viewport, scrollHeight: 600, scrollTop: -120 }, true)).toBe(false);
    expect(showTailButton({ ...viewport, scrollTop: 905 }, false)).toBe(false);
    expect(showTailButton({ ...viewport, clientHeight: 0 }, false)).toBe(false);
  });
  it("shows after a real scroll and stays visible until close to the bottom", () => {
    expect(showTailButton({ ...viewport, scrollTop: 904 }, false)).toBe(true);
    expect(showTailButton({ ...viewport, scrollTop: 975 }, true)).toBe(true);
    expect(showTailButton({ ...viewport, scrollTop: 976 }, true)).toBe(false);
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
