// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { activityMotion, companionGesture, motionSeconds, useActivityMotion } from "./activity-motion";
import { markPose } from "./ActivityMark";
import { MintAvatar } from "./MintAvatar";
import { useStatusStore, type StatusSignal } from "../stores/status-store";
import { CAT_IDS, DOG_IDS, GESTURES, DOG_GESTURES } from "./mlin/cats/cat-state";

const tool = (name: string, seq = 1): StatusSignal => ({ id: "tool:" + seq, seq, tool: { name }, text: "any locale" });
const outcome: StatusSignal = { id: "outcome", seq: 2, text: "", phase: "completed" };
afterEach(() => { useStatusStore.getState().reset(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([
  ["read", "read"], ["web_fetch", "read"], ["grep", "search"], ["web_search", "search"], ["memory", "search"],
  ["edit", "code"], ["write", "code"], ["bash", "run"], ["codemode", "run"], ["task", "team"], ["ask_user", "wait"],
])("maps %s by action without exposing arguments", (name, state) => {
  expect(activityMotion([tool(name)], true)).toBe(state);
});

it("respects control signals, stale outcomes and explicit completion", () => {
  const signals = [tool("read"), tool("bash", 3), outcome];
  expect(activityMotion(signals, true)).toBe("run");
  expect(activityMotion([{ id:"agent", seq:1, text:"" }], true)).toBe("team");
  expect(activityMotion([tool("bash"), { id:"agent", seq:2, text:"" }], true)).toBe("run");
  expect(activityMotion(signals, true, true)).toBe("wait");
  expect(activityMotion([{ ...outcome, id:"stopping" }], true, true)).toBe("stop");
  expect(activityMotion([{ ...outcome, id:"compact" }], false)).toBe("compact");
  expect(activityMotion([{ ...outcome, id:"retry" }], true)).toBe("retry");
  expect(activityMotion([{ ...outcome, id:"request", phase:"text" }], true)).toBe("write");
  expect(activityMotion([outcome], false)).toBe("done");
  expect(activityMotion([{ ...outcome, phase:"failed" }], false)).toBe("error");
  expect(activityMotion([{ ...outcome, phase:"cancelled" }], false)).toBe("cancel");
  expect(activityMotion([], false)).toBe("idle");
  expect(activityMotion([], true)).toBe("think");
});

it("keeps every pose finite and the five cats and dogs within their own gesture sets", () => {
  for (const state of Object.keys(motionSeconds) as (keyof typeof motionSeconds)[]) {
    for (const cat of CAT_IDS) expect([undefined, ...GESTURES]).toContain(companionGesture(cat, state));
    for (const dog of DOG_IDS) expect([undefined, ...DOG_GESTURES]).toContain(companionGesture(dog, state));
    expect(companionGesture("bot-00000000-0000-4000-8000-000000000000", state)).toBeUndefined();
    if (state === "think") continue;
    for (let frame = 0; frame <= 100; frame++) {
      expect(Object.values(markPose(state, frame / 100)).every(Number.isFinite)).toBe(true);
    }
  }
  expect(companionGesture("mugi","run")).toBe("fetch");
  expect(companionGesture("puff","read")).toBe("read");
  for (const state of ["error","branch","done","stop","cancel"] as const) {
    expect(markPose(state, 1)).toMatchObject({ light:0, branch:0, alpha:1, scale:1 });
  }
});

it("ignores fleeting tool changes, isolates sessions and keeps reduced motion static", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches:true }));
  const el = document.createElement("div"), root = createRoot(el);
  const status = useStatusStore.getState();
  function Avatar({ sid }: { sid:string }) {
    return createElement(MintAvatar, { motion:useActivityMotion(sid,true,false) });
  }
  const motion = () => el.querySelector("svg")?.dataset.activity;
  try {
    status.pushSignal("a","tool:first","",undefined,{name:"read"});
    await act(async () => root.render(createElement(Avatar,{sid:"a"})));
    expect(motion()).toBe("read");
    await act(async () => status.pushSignal("a","tool:second","",undefined,{name:"bash"}));
    await act(async () => {vi.advanceTimersByTime(100);});
    expect(motion()).toBe("read");
    await act(async () => status.pushSignal("a","tool:third","",undefined,{name:"edit"}));
    await act(async () => {vi.advanceTimersByTime(200);});
    expect(motion()).toBe("code");
    await act(async () => root.render(createElement(Avatar,{sid:"b"})));
    expect(el.querySelector("svg")?.dataset.state).toBe("idle");
    await act(async () => status.pushSignal("b","dialog",""));
    expect(motion()).toBe("wait");
    expect(el.querySelector("svg")?.getAnimations?.() ?? []).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
  }
});
