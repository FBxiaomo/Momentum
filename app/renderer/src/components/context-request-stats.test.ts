// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionStatsPopup } from "./SessionStatsPopup";
import { ConversationTab } from "./settings/ProvidersTab";
import { useSettingsStore } from "../stores/settings-store";

const sessionStats = vi.fn(), save = vi.fn();
let node: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { electronAPI: { agent: { sessionStats }, settings: { set: save } } });
  useSettingsStore.setState({ contextThreshold: 75, autoCompactAtThreshold: false });
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
});
afterEach(async () => {
  await act(async () => root.unmount());
  node.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const render = async (content: ReactNode) => act(async () => root.render(content));
async function click(selector: string, label: string) {
  const element = Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).find(button => button.textContent?.trim() === label);
  expect(element, label).toBeDefined();
  await act(async () => element!.click());
}
it("shows stage timings, encoded size and a prior gateway failure after a partially received reply", async () => {
  sessionStats.mockResolvedValue({
    tokens: {}, contextUsage: { percent: null, tokens: 0, contextWindow: 1000000 },
    lastModelRequest: { foldedImages: 16, foldedToolResults: 45, toolBytesSaved: 5145831, requestBytes: 895153,
      uploadMs: 0.4, waitForHeadersMs: 1230, firstOutputMs: 2710, localEndpoint: true,
      httpStatus: 200, interrupted: true, lastGatewayStatus: 502, requestEncoding: "gzip", route: "direct" },
  });
  const onCompress = vi.fn();
  await render(createElement(SessionStatsPopup, { sessionId: "x", projectPath: "/tmp", onClose: vi.fn(), onCompress }));
  const content = document.body.textContent!;
  expect(content).toContain("应用连接方式直连");
  for (const text of ["本机服务 · HTTP 200 · 输出中断", "HTTP 502", "895.2 KB · gzip", "5.15 MB", "<1 ms", "1.23 s", "2.71 s", "省略的旧工具图片16"]) {
    expect(content).toContain(text);
  }
  expect(content).not.toMatch(/NaN|undefined|null|<0.01%/);
  await click("button", "压缩会话");
  expect(onCompress).toHaveBeenCalledOnce();
});
it("saves the threshold and mode independently and keeps the old selection on a failed save", async () => {
  save.mockResolvedValue(undefined);
  await render(createElement(ConversationTab));
  const select = 'button[aria-haspopup="listbox"]';
  const option = 'button[role="option"]';
  await click(select, "75%");
  await click(option, "25%");
  expect(save).toHaveBeenCalledWith("contextThreshold", 25);
  expect(useSettingsStore.getState()).toMatchObject({ contextThreshold: 25, autoCompactAtThreshold: false });
  await click(select, "先询问我");
  await click(option, "自动压缩");
  expect(save).toHaveBeenCalledWith("autoCompactAtThreshold", true);
  expect(useSettingsStore.getState().autoCompactAtThreshold).toBe(true);
  save.mockRejectedValueOnce(new Error("failed"));
  await click(select, "自动压缩");
  await click(option, "先询问我");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("保存失败");
  expect(useSettingsStore.getState()).toMatchObject({ contextThreshold: 25, autoCompactAtThreshold: true });
  expect(node.textContent).toContain("自动压缩");
});
