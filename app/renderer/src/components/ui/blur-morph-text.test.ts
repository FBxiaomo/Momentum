// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlurMorphText } from "./BlurMorphText";

interface MockAnimRecord {
  el: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancelled: boolean;
  resolve: () => void;
}

let container: HTMLDivElement;
let root: Root;
let records: MockAnimRecord[];
let mockWidth = 24;
let reduceMotion = false;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  records = [];
  mockWidth = 24;
  reduceMotion = false;

  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduceMotion : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));

  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    width: mockWidth,
    height: 16,
    top: 0,
    left: 0,
    right: mockWidth,
    bottom: 16,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  }));

  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value(this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions = {}) {
      let resolve!: () => void;
      const finished = new Promise<void>((res) => { resolve = res; });
      const rec: MockAnimRecord = { el: this, keyframes, options, cancelled: false, resolve };
      records.push(rec);
      return {
        finished,
        cancel: () => {
          rec.cancelled = true;
          resolve();
        },
      } as unknown as Animation;
    },
  });

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("BlurMorphText", () => {
  it("首次挂载不触发动画", () => {
    act(() => root.render(createElement(BlurMorphText, { text: "中" })));
    expect(records).toHaveLength(0);
    expect(container.textContent).toBe("中");
  });

  it("文本切换时触发宽度弹簧与新旧双层柔焦模糊变换，且 Spatial/Effects 曲线严格分离", async () => {
    mockWidth = 14;
    act(() => root.render(createElement(BlurMorphText, { text: "中" })));
    expect(records).toHaveLength(0);

    mockWidth = 28;
    act(() => root.render(createElement(BlurMorphText, { text: "超高" })));

    // 应触发 4 条动画：容器宽度弹簧 + 旧字退场模糊 + 新字位移弹簧 + 新字模糊聚焦
    expect(records).toHaveLength(4);
    const widthAnim = records.find((r) => r.keyframes[0] !== undefined && "width" in r.keyframes[0]);
    const outgoingAnim = records.find((r) => r.el.classList.contains("blur-morph-outgoing"));
    const incomingSpatial = records.find(
      (r) => r.el.classList.contains("blur-morph-incoming") && r.keyframes[0] !== undefined && "transform" in r.keyframes[0],
    );
    const incomingEffects = records.find(
      (r) => r.el.classList.contains("blur-morph-incoming") && r.keyframes[0] !== undefined && "filter" in r.keyframes[0],
    );

    expect(widthAnim?.keyframes).toEqual([{ width: "14px" }, { width: "28px" }]);
    expect(String(widthAnim?.options.easing)).toContain("linear(");
    expect(outgoingAnim?.keyframes[1]?.filter).toBe("blur(4px)");
    expect(incomingSpatial?.options.easing).toContain("linear(");
    expect(incomingEffects?.keyframes[0]?.filter).toBe("blur(4px)");
    expect(incomingEffects?.keyframes[1]?.filter).toBe("blur(0px)");
    expect(String(incomingEffects?.options.easing)).toContain("cubic-bezier(");

    // 动画结束后自动清理旧文字叠层
    await act(async () => {
      records.forEach((r) => r.resolve());
      await Promise.resolve();
    });
    expect(container.querySelector(".blur-morph-outgoing")).toBeNull();
    expect(container.textContent).toBe("超高");
  });

  it("连续快速切换时可中断前一次未完成的动画", () => {
    mockWidth = 14;
    act(() => root.render(createElement(BlurMorphText, { text: "低" })));

    mockWidth = 20;
    act(() => root.render(createElement(BlurMorphText, { text: "高" })));
    const firstBatch = [...records];
    expect(firstBatch.length).toBeGreaterThan(0);

    mockWidth = 28;
    act(() => root.render(createElement(BlurMorphText, { text: "超高" })));
    expect(firstBatch.every((r) => r.cancelled)).toBe(true);
  });

  it("prefers-reduced-motion 开启时静默切换且不播放动画", () => {
    reduceMotion = true;
    act(() => root.render(createElement(BlurMorphText, { text: "中" })));
    act(() => root.render(createElement(BlurMorphText, { text: "超高" })));

    expect(records).toHaveLength(0);
    expect(container.querySelector(".blur-morph-outgoing")).toBeNull();
    expect(container.textContent).toBe("超高");
  });
});
