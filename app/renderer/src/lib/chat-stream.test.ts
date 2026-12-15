import { expect, it, vi } from "vitest";
import { subscribeChatStream } from "./chat-stream";

it("shares one bridge subscription across tabs and releases it after the last tab", () => {
  const off = vi.fn();
  const onStream = vi.fn((_receive: (event: StreamEvent) => void) => off);
  vi.stubGlobal("window", { electronAPI: { agent: { onStream } } });
  try {
    const tabs = Array.from({ length: 12 }, () => vi.fn());
    const close = tabs.map(subscribeChatStream);
    expect(onStream).toHaveBeenCalledTimes(1);
    close[0]!();
    expect(off).not.toHaveBeenCalled();
    const event = { type: "message", sessionId: "s" } as StreamEvent;
    onStream.mock.calls[0]![0](event);
    expect(tabs[0]).not.toHaveBeenCalled();
    for (const tab of tabs.slice(1)) expect(tab).toHaveBeenCalledWith(event);
    close.slice(1).forEach(remove => remove());
    expect(off).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllGlobals(); }
});
