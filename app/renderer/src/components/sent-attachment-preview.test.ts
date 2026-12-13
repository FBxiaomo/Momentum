// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { mapSessionMessages } from "./chat-utils";
import { SentAttachmentPreview } from "./SentAttachmentPreview";

it("previews a Windows history attachment as inert text and closes with Escape", async () => {
  const path = "C:\\Momentum\\uploads\\1796799113446-report.html";
  const [message] = mapSessionMessages([{ type: "user", message: { content: `[File #1: ${path}]\nReview this` } }]);
  expect(message?.attaches?.[0]).toMatchObject({ name: "report.html", path, kind: "doc" });
  const previewAttachment = vi.fn(async () => ({ kind: "text", text: "<script>Example</script>", truncated: false }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = window.electronAPI;
  Object.assign(window, { electronAPI: { file: { previewAttachment } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  try {
    await act(async () => root.render(createElement(SentAttachmentPreview, { file: message!.attaches![0]!, onClose })));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(previewAttachment).toHaveBeenCalledExactlyOnceWith(path);
    expect(dialog.querySelector("pre")?.textContent).toBe("<script>Example</script>");
    expect(dialog.querySelector("script")).toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, { electronAPI: previous });
    vi.unstubAllGlobals();
  }
});
