import { describe, expect, it } from "vitest";
import { initialLiveStatusState, liveStatusReducer, type LiveStatusState } from "./LiveStatusText";

const phase = { text: "进行中", serif: true } as const;
const action = { text: "正在查看文件", serif: false } as const;

describe("LiveStatusText 进出场状态", () => {
  it("初始有词时直接处于可见态，无词时不渲染任何层", () => {
    expect(initialLiveStatusState({ text: "", serif: true })).toEqual({ layers: [], nextKey: 0 });
    expect(initialLiveStatusState(phase)).toEqual({ layers: [{ key: 0, text: "进行中", serif: true, phase: "idle" }], nextKey: 1 });
    expect(initialLiveStatusState(action)).toEqual({ layers: [{ key: 0, text: "正在查看文件", serif: false, phase: "idle" }], nextKey: 1 });
  });

  it("相同文案与字形同步不产生新层", () => {
    const state = initialLiveStatusState(phase);
    expect(liveStatusReducer(state, { type: "sync", ...phase })).toBe(state);
  });

  it("出现、退场与换词：旧词保留到退场结束，新词同帧入场", () => {
    let state = initialLiveStatusState({ text: "", serif: true });
    state = liveStatusReducer(state, { type: "sync", ...action });
    expect(state.layers).toEqual([{ key: 0, text: "正在查看文件", serif: false, phase: "idle" }]);

    state = liveStatusReducer(state, { type: "sync", text: "正在搜索网页", serif: false });
    expect(state.layers).toEqual([
      { key: 0, text: "正在查看文件", serif: false, phase: "exit" },
      { key: 1, text: "正在搜索网页", serif: false, phase: "idle" },
    ]);

    state = liveStatusReducer(state, { type: "sync", ...phase });
    expect(state.layers.map(layer => [layer.text, layer.serif, layer.phase])).toEqual([
      ["正在搜索网页", false, "exit"],
      ["进行中", true, "idle"],
    ]);

    state = liveStatusReducer(state, { type: "sync", text: "", serif: true });
    expect(state.layers.every(layer => layer.phase === "exit")).toBe(true);
    state = liveStatusReducer(state, { type: "settle-exit", key: state.layers.at(-1)!.key });
    expect(state.layers.some(layer => layer.phase === "idle")).toBe(false);
  });

  it("中断退场时复用原节点，过期回调不会移除已恢复的状态词", () => {
    let state = initialLiveStatusState(phase);
    state = liveStatusReducer(state, { type: "sync", ...action });
    state = liveStatusReducer(state, { type: "sync", ...phase });
    expect(state.layers.map(layer => [layer.key, layer.phase])).toEqual([[0, "idle"], [1, "exit"]]);
    expect(liveStatusReducer(state, { type: "settle-exit", key: 0 })).toBe(state);
    state = liveStatusReducer(state, { type: "sync", text: "", serif: true });
    state = liveStatusReducer(state, { type: "sync", ...phase });
    expect(state.layers.map(layer => [layer.key, layer.phase])).toEqual([[0, "idle"], [1, "exit"]]);
    state = liveStatusReducer(state, { type: "settle-exit", key: 1 });
    expect(state.layers).toEqual([{ ...phase, key: 0, phase: "idle" }]);
    for (let i = 0; i < 100; i++) {
      state = liveStatusReducer(state, { type: "sync", text: String(i), serif: false });
      expect(state.layers).toHaveLength(2);
      expect(state.layers[1]).toMatchObject({ text: String(i), phase: "idle" });
    }
  });

  it("文案相同但字形不同（动作回退到阶段词）也会换新层", () => {
    const state: LiveStatusState = { layers: [{ key: 0, text: "进行中", serif: false, phase: "idle" }], nextKey: 1 };
    const next = liveStatusReducer(state, { type: "sync", ...phase });
    expect(next.layers).toEqual([
      { key: 0, text: "进行中", serif: false, phase: "exit" },
      { key: 1, text: "进行中", serif: true, phase: "idle" },
    ]);
  });

  it("退场结束只移除对应的退场层，不会误删可见层", () => {
    const state: LiveStatusState = { layers: [{ key: 3, text: "进行中", serif: true, phase: "idle" }], nextKey: 4 };
    expect(liveStatusReducer(state, { type: "settle-exit", key: 3 })).toBe(state);
  });
});
