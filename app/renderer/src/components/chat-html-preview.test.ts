// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableIframePageLoading":true}}
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TextBlockView } from "./ChatBlocks";
import { uiText } from "../lib/i18n";

it("opens only a completed HTML fence on user action and releases the sandbox on close", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = window.electronAPI;
  const url = "about:blank"; // happy-dom checks the DOM wiring. Electron exercises the custom protocol.
  const open = vi.fn(async () => url);
  const close = vi.fn(async () => {});
  Object.assign(window, { electronAPI: { chatHtmlPreview: { open, close } } });
  const target = document.createElement("div");
  document.body.append(target);
  const root = createRoot(target);
  const html = "<button onclick='this.textContent=1'>0</button>";
  const render = (text: string, streaming = false) => act(async () => {
    root.render(createElement(TextBlockView, { block: { kind: "text", text }, streaming, tail: streaming }));
  });
  const findButton = (key: string) => Array.from(document.querySelectorAll("button"))
    .find(button => button.textContent === uiText(key));
  try {
    await render("```html\n" + html, true);
    expect(findButton("chatHtmlPreview.open")).toBeUndefined();
    await render("```html\n" + html + "\n```");
    expect(open).not.toHaveBeenCalled();
    await act(async () => findButton("chatHtmlPreview.open")!.click());
    expect(open).toHaveBeenCalledExactlyOnceWith(html);
    expect(document.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe(url);
    await act(async () => findButton("common.close")!.click());
    expect(close).toHaveBeenCalledExactlyOnceWith(url);
    expect(document.querySelector("iframe")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    target.remove();
    Object.assign(window, { electronAPI: previous });
    vi.unstubAllGlobals();
  }
});
