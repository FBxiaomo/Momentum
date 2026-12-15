// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { QuestionHistory } from "./QuestionHistory";
import { useHistoryHighlight } from "./use-history-highlight";

it("keeps the selected tick through scroll corrections and releases it on manual scrolling", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.createElement("div");
  const scrollContainer = document.createElement("div");
  const root = createRoot(host);
  const messages = [1, 2, 3].map(id => ({ id, role: "user" as const, text: String(id), timestamp: id }));
  function History({ sessionId }: { sessionId: string }) {
    const [id, onJump] = useHistoryHighlight<number>(sessionId);
    return createElement("div", { "data-selected": id },
      createElement(QuestionHistory, { sessionId, messages, scrollContainer, onJump }));
  }
  const tick = (index: number) => host.querySelectorAll<HTMLButtonElement>(".qh-tick")[index]!;
  const selected = () => host.firstElementChild?.getAttribute("data-selected");
  const scroll = () => act(() => {
    scrollContainer.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(32);
  });
  try {
    act(() => root.render(createElement(History, { sessionId: "a" })));
    act(() => tick(0).click());
    act(() => tick(1).click());
    scroll();
    expect(tick(1).getAttribute("aria-current")).toBe("location");
    act(() => { vi.advanceTimersByTime(600); });
    act(() => tick(1).click());
    act(() => { vi.advanceTimersByTime(500); });
    expect(selected()).toBe("2");
    scrollContainer.dispatchEvent(new Event("wheel"));
    scroll();
    expect(tick(2).getAttribute("aria-current")).toBe("location");
    act(() => { vi.advanceTimersByTime(600); });
    expect(selected()).toBeNull();
    act(() => tick(0).click());
    act(() => root.render(createElement(History, { sessionId: "b" })));
    expect(selected()).toBeNull();
    expect(tick(2).getAttribute("aria-current")).toBe("location");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
