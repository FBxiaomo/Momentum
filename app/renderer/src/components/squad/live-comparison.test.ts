// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { uiI18n } from "../../lib/i18n";
import { LiveComparison } from "./LiveComparison";

afterEach(() => vi.unstubAllGlobals());

it("loads only selected screenshots on demand, clips previews and releases them when closed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  const image = vi.fn(async () => "data:image/png;base64,aaaa");
  vi.stubGlobal("electronAPI", { squad: { image } });
  const screen = document.createElement("div");
  const root = createRoot(screen);
  const id = crypto.randomUUID();
  const files = ["before.png", "source.html", "after.jpg"].map(path => ({
    path, bytes: 30, workspace: "x", previewable: true,
  }));
  try {
    await act(async () => root.render(createElement(LiveComparison, { events: [],
      delivered: [{ id, files, text: "result", createdAt: 0, receipts: [] }] })));
    expect(image).not.toHaveBeenCalled();
    await act(async () => screen.querySelector("button")!.click());
    expect(image.mock.calls).toHaveLength(2);
    expect(image).toHaveBeenCalledWith({ messageId: id, index: 0 });
    expect(image).toHaveBeenCalledWith({ messageId: id, index: 2 });
    expect(screen.querySelectorAll("img")).toHaveLength(2);
    const slider = screen.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "25");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(screen.querySelector<HTMLImageElement>('img[alt="before.png"]')!.style.clipPath).toContain("75%");
    expect(image.mock.calls).toHaveLength(2);
    await act(async () => screen.querySelector("button")!.click());
    expect(screen.querySelector("img")).toBeNull();
  } finally { await act(async () => root.unmount()); }
});
