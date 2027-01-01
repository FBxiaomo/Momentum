// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextBlockView } from "./ChatBlocks";
import { ChatFileLinkContext } from "./chat-file-link";

vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "TEXT", tokenizeLines: () => [] }));

const open = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // 隐藏窗口同步绘制每次流式快照，避免测试依赖帧时序。
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  open.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(text: string, streaming = false) {
  act(() => root.render(createElement(ChatFileLinkContext.Provider, { value: open },
    createElement(TextBlockView, { block: { kind: "text", text }, streaming, tail: streaming }))));
}

it.each([false, true])("跨代码围栏解析前后引用，跳过代码中的定义并保留首个目标 (streaming=%s)", streaming => {
  show([
    "[site]: https://example.test/one",
    "",
    "[**文件**][DOC] [未定义][missing]",
    "",
    "```js",
    "[doc]: wrong.md",
    "[missing]: wrong.md",
    "```",
    "",
    "[网页][site]",
    "",
    "[site]: https://example.test/two",
    "[doc]: <docs/a b.md#L9>",
  ].join("\r\n"), streaming);
  expect(host.querySelectorAll("a")).toHaveLength(2);
  expect(host.querySelector('a[href="https://example.test/one"]')?.textContent).toBe("网页");
  expect(host.querySelector("pre")?.textContent).toContain("[doc]: wrong.md");
  host.querySelector<HTMLElement>("a.chat-file-link strong")!.click();
  expect(open).toHaveBeenCalledExactlyOnceWith("docs/a b.md", 9);
});

it("流式中不把波浪线围栏空行后的代码示例解析为正文定义", () => {
  show("[文件][doc]\n\n~~~\n\n[doc]: inside.md\n~~~", true);
  expect(host.querySelector("a")).toBeNull();
  expect(host.querySelector("code")?.textContent).toContain("[doc]: inside.md");
});

it("流式尾段追加或修正定义时刷新冻结段，完成后不向其他回复泄漏", () => {
  const start = "[下载][doc]\n\n";
  show(start, true);
  expect(host.querySelector("a")).toBeNull();
  show(start + "[doc]: first.md", true);
  expect(host.querySelector("a")?.dataset.chatFilePath).toBe("first.md");
  const updated = start + "[doc]: second.md\n\n继续";
  show(updated, true);
  expect(host.querySelector("a")?.dataset.chatFilePath).toBe("second.md");
  show(updated);
  expect(host.querySelector("a")?.dataset.chatFilePath).toBe("second.md");
  show(start + "```js\n[doc]: inside.md\n```");
  expect(host.querySelector("a")).toBeNull();
});
