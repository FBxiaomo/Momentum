// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatFileLinkResult } from "@shared/chat-file-link";
import { renderMarkdownToHtml } from "../lib/markdown";
import { TextBlockView } from "./ChatBlocks";
import { ChatFileLinkContext, useChatFileLinks } from "./chat-file-link";
import { toast } from "./ui/Toast";

vi.mock("./ui/Toast", () => ({ toast: vi.fn() }));
vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "TEXT", tokenizeLines: () => [] }));

const project = "D:/workspace";
const preview = vi.fn();
const openChatFileLink = vi.fn<(project: string, path: string) => Promise<ChatFileLinkResult>>();
let container: HTMLDivElement;
let root: Root;

function Message({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const open = useChatFileLinks(project, "session", true, preview);
  return createElement(ChatFileLinkContext.Provider, { value: open },
    createElement(TextBlockView, { block: { kind: "text", text }, streaming, tail: streaming }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.electronAPI = { file: { openChatFileLink } } as unknown as typeof window.electronAPI;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.deleteProperty(window, "electronAPI");
  vi.unstubAllGlobals();
});

it.each([
  ["./src/../README.md", "README.md", undefined],
  ["D:/workspace/src/App.tsx:42", "D:/workspace/src/App.tsx", 42],
  ["D:\\workspace\\src\\App.tsx#L42", "D:/workspace/src/App.tsx", 42],
  ["/home/me/project/src/App.tsx#L42", "/home/me/project/src/App.tsx", 42],
  ["file:///D:/workspace/docs/%E4%BA%A4%E4%BB%98%20%E6%8A%A5%E5%91%8A.md", "D:/workspace/docs/交付 报告.md", undefined],
  ["file:///home/me/workspace/README.md", "/home/me/workspace/README.md", undefined],
  ["src/App.tsx:42", "src/App.tsx", 42],
])("routes %s from assistant prose to the preview", async (href, path, line) => {
  openChatFileLink.mockResolvedValue({ kind: "preview", path, name: "fixture" });
  await act(async () => root.render(createElement(Message, { text: 'See [**Source**](' + href + ') here.' })));
  const anchor = container.querySelector<HTMLAnchorElement>("a.chat-file-link")!;
  expect(anchor.title).toBe(path + (line === undefined ? "" : ":" + line));
  expect(anchor.querySelector("strong")?.textContent).toBe("Source");
  await act(async () => anchor.querySelector("strong")!.click());
  expect(openChatFileLink).toHaveBeenCalledWith(project, path,"session");
  expect(preview).toHaveBeenCalledWith(path, "fixture", line);
});

it("passes external HTML links from saved delivery lists through without opening an internal preview", async () => {
  const path = "D:/其他文件/想法/UI动画/Encre/语音胶囊/index.html";
  const text = "交付文件：\n- [index.html](" + path + ")";
  openChatFileLink.mockResolvedValueOnce({ kind: "opened" });
  await act(async () => root.render(createElement(Message, { text })));
  const anchor = container.querySelector<HTMLAnchorElement>("a.chat-file-link")!;
  expect(openChatFileLink).not.toHaveBeenCalled();
  await act(async () => anchor.click());
  expect(openChatFileLink).toHaveBeenCalledOnce();
  expect(openChatFileLink).toHaveBeenCalledWith(project, path,"session");
  expect(preview).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});

it("keeps web destinations on the external link path and leaves standalone Markdown unchanged", async () => {
  await act(async () => root.render(createElement(Message, { text: "[website](https://example.test/path#L42)" })));
  const anchor = container.querySelector<HTMLAnchorElement>("a")!;
  expect(anchor.getAttribute("href")).toBe("https://example.test/path#L42");
  expect(anchor.target).toBe("_blank");
  expect(anchor.rel).toBe("noopener noreferrer");
  expect(anchor.matches(".chat-file-link")).toBe(false);
  expect(openChatFileLink).not.toHaveBeenCalled();
  expect(renderMarkdownToHtml("[read](README.md)")).not.toContain("<a");
});

it("allows clicks while streaming and shows a toast when a local file disappears", async () => {
  openChatFileLink.mockResolvedValueOnce({ kind: "revealed" }).mockResolvedValueOnce(null);
  const text = "[独立 GLB 模型](public/models/xingya.glb)";
  await act(async () => root.render(createElement(Message, { text, streaming: true })));
  await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
  expect(openChatFileLink).toHaveBeenCalledWith(project, "public/models/xingya.glb","session");
  expect(preview).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
  await act(async () => root.render(createElement(Message, { text })));
  await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
  expect(toast).toHaveBeenCalledOnce();
});

it.each(["javascript:alert%281%29", "file://server/a.md", "//example.test/a.md", "\\\\host\\a.md", "file:////server/a.md", "src/a.md%00", "#L42"])(
  "does not render %s as a local file link", href => {
    expect(renderMarkdownToHtml("[unsafe](" + href + ")", { fileLinks: true })).not.toContain("data-chat-file-path");
  },
);
