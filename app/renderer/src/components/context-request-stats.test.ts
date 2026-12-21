// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionStatsPopup } from "./SessionStatsPopup";
import { ConversationTab } from "./settings/ProvidersTab";

const sessionStats = vi.fn();
let node: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { electronAPI: { agent: { sessionStats }, settings: { set: vi.fn() } } });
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
  const compactButton = document.querySelector<HTMLButtonElement>("button.update-install-btn");
  expect(compactButton?.textContent).toBe("压缩会话");
  await act(async () => compactButton!.click());
  expect(onCompress).toHaveBeenCalledOnce();
});
it("no longer exposes a compaction threshold or mode setting", async () => {
  await render(createElement(ConversationTab));
  const content = node.textContent!;
  expect(content).not.toContain("上下文压缩阈值");
  expect(content).not.toContain("达到阈值时");
  expect(content).toContain("全局思考等级");
  expect(content).toContain("默认权限模式");
});
