// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TypewriterGreeting } from "./TypewriterGreeting";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    media: "",
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TypewriterGreeting", () => {
  it("切换系统减动立即完成当前句，恢复动效不重新打字", () => {
    const events = new EventTarget();
    const media = Object.assign(events, { matches: false });
    vi.stubGlobal("matchMedia", () => media);
    act(() => root.render(createElement(TypewriterGreeting, { text: "让想法有一个起点" })));
    act(() => { vi.advanceTimersByTime(150); });
    expect(container.textContent).toBe("让");
    act(() => { media.matches = true; media.dispatchEvent(new Event("change")); });
    expect(container.textContent).toBe("让想法有一个起点");
    expect(container.querySelector(".chat-empty-caret")).toBeNull();
    act(() => { media.matches = false; media.dispatchEvent(new Event("change")); });
    expect(container.textContent).toBe("让想法有一个起点");
  });

  it("前几个字较慢、后续提速流式打印，完成后光标淡出", async () => {
    act(() => root.render(createElement(TypewriterGreeting, { text: "从这里，开始推进" })));
    const textSpan = () => container.querySelector(".chat-empty-greeting > span")?.textContent ?? "";
    const caret = () => container.querySelector(".chat-empty-caret");

    expect(textSpan()).toBe("");
    // 前两个字延迟分别为 140ms / 125ms
    await act(async () => { vi.advanceTimersByTime(140); });
    expect(textSpan()).toBe("从");
    await act(async () => { vi.advanceTimersByTime(125); });
    expect(textSpan()).toBe("从这");

    // 推进剩余字符打完并等到光标淡出
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(textSpan()).toBe("从这里，开始推进");
    expect(caret()?.classList.contains("is-done")).toBe(true);

    await act(async () => { vi.advanceTimersByTime(1300); });
    expect(caret()?.classList.contains("is-faded")).toBe(true);
  });
});
