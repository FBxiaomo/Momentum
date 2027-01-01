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
  ["/D:/workspace/src/App.tsx:42:7", "D:/workspace/src/App.tsx", 42],
  ["src/App.tsx#L42-L56", "src/App.tsx", 42],
  ["docs/年度 报告 (终稿).md#小结", "docs/年度 报告 (终稿).md", undefined],
  ['docs/年度 报告.md "文件说明"', "docs/年度 报告.md", undefined],
  ["docs/预算%23表.md#L5", "docs/预算#表.md", 5],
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

it("流式回复中的空标签显示实际目标，点击仍通过文件预览", async () => {
  const text = "下载 [](docs/年度 报告.pdf) 或 [](https://example.test/a?x=1&y=2)";
  await act(async () => root.render(createElement(Message, { text, streaming: true })));
  const [file, web] = container.querySelectorAll<HTMLAnchorElement>("a");
  expect(file?.textContent).toBe("docs/年度 报告.pdf");
  expect(web?.textContent).toBe("https://example.test/a?x=1&y=2");
  expect(web?.getAttribute("href")).toBe(web?.textContent);
  openChatFileLink.mockResolvedValueOnce({ kind: "preview", path: "docs/年度 报告.pdf", name: "年度 报告.pdf" });
  await act(async () => file!.click());
  expect(openChatFileLink).toHaveBeenCalledExactlyOnceWith(project, "docs/年度 报告.pdf", "session");
});

it("中文句子内只截断裸网址，保留显式链接里的标点、标题和代码原文", async () => {
  const code = "[示例](docs/年度 报告.md)";
  const text = "见（https://example.test/指南），再看https://example.test/a(b)。\n"
    + '[官网](https://example.test/中文，标点 "说明") 和 [手册](docs/manual.md "说明") \x60' + code + "\x60";
  await act(async () => root.render(createElement(Message, { text })));
  const links = [...container.querySelectorAll<HTMLAnchorElement>("a")];
  expect(links.map(a => a.dataset.chatFilePath ?? a.getAttribute("href"))).toEqual([
    "https://example.test/指南", "https://example.test/a(b)", "https://example.test/中文，标点", "docs/manual.md",
  ]);
  expect(links[2]?.title).toBe("说明");
  expect(container.textContent).toContain("见（https://example.test/指南），再看https://example.test/a(b)。");
  expect(container.querySelector("code")?.textContent).toBe(code);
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

it.each(["javascript:alert%281%29", "file://server/a.md", "//example.test/a.md", "\\\\host\\a.md", "file:////server/a.md", "src/a.md%00", "#L42",
  "file://server/my report.md", "//server/my report.md", "javascript:bad file.md", "src/%00 file.md", "https://example.test/a b.md",
  "javascript:123:4", "file:123:4", "not a path"])(
  "does not render %s as a local file link", href => {
    expect(renderMarkdownToHtml("[unsafe](" + href + ")", { fileLinks: true })).not.toContain("data-chat-file-path");
  },
);
