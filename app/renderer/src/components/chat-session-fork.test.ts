// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { uiText } from "../lib/i18n";
import { MemoChatMessage } from "./ChatPanel";
import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";

it("offers the branch action at saved answers and sends the selected record identity", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onFork = vi.fn();
  const entries: StreamEntry[] = [{ kind: "text", text: "Saved answer", phase: "final_answer", timestamp: 1000 }];
  const answer: ChatMessage = { id: 1, entryId: "saved-answer", role: "ai", stopReason: "stop", timestamp: 1000, entries };
  const render = (msg: ChatMessage, streaming = false) => act(async () => root.render(createElement(MemoChatMessage, {
    msg, streaming, busy: streaming, conclusions: entries, sid: "fork-fixture",
    userBubble: () => createElement("div"), onPin: () => {}, onRegenerate: () => {},
    onContextMenu: () => {}, onFork,
  })));
  const findAction = () => Array.from(container.querySelectorAll("button"))
    .find(button => button.getAttribute("aria-label") === uiText("ui.ChatPanel.branchFromHere"));

  try {
    await render(answer);
    await act(async () => container.querySelector<HTMLElement>(".msg-conclusion")?.focus());
    const action = findAction();
    expect(action).toBeDefined();
    await act(async () => action?.click());
    expect(onFork).toHaveBeenCalledExactlyOnceWith("saved-answer");

    await render(answer, true);
    expect(findAction()).toBeUndefined();
    await render({ ...answer, stopReason: "toolUse" });
    expect(findAction()).toBeUndefined();
    await render({ ...answer, entryId: undefined });
    expect(findAction()).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
