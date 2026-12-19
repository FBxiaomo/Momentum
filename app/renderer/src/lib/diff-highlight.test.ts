import { describe, expect, it } from "vitest";
import { inferLang, tokenizeLine, tokenizeLines, warmupLanguage } from "./diff-highlight";

describe("diff-highlight", () => {
  it("正确推断文件语言（含 Dockerfile）", () => {
    expect(inferLang("src/App.tsx")).toBe("typescript");
    expect(inferLang("main.py")).toBe("python");
    expect(inferLang("path/to/Dockerfile")).toBe("dockerfile");
    expect(inferLang("README.unknown")).toBeUndefined();
  });

  it("对 TypeScript 关键字、类型、函数、字符串、数字和注释着色", async () => {
    await warmupLanguage("typescript");
    const tokens = await tokenizeLine('const count: MyType = calc("ok", 42); // note', "typescript");
    expect(tokens).not.toBeNull();
    expect(tokens?.some((t) => t.text === "const" && t.color === "var(--color-code-kw)")).toBe(true);
    expect(tokens?.some((t) => t.text === "MyType" && t.color === "var(--color-code-type)")).toBe(true);
    expect(tokens?.some((t) => t.text === "calc" && t.color === "var(--color-code-fn)")).toBe(true);
    expect(tokens?.some((t) => t.text === '"ok"' && t.color === "var(--color-code-str)")).toBe(true);
    expect(tokens?.some((t) => t.text === "42" && t.color === "var(--color-code-num)")).toBe(true);
    expect(tokens?.some((t) => t.text === "// note" && t.color === "var(--color-code-cm)")).toBe(true);
  });

  it("批量分词保持与输入长度一致且未知语言返回 null", async () => {
    const unknown = await tokenizeLines(["hello", "world"], "unknown-lang");
    expect(unknown).toEqual([null, null]);

    const py = await tokenizeLines(["def foo(): # comment", "    return 1"], "python");
    expect(py).toHaveLength(2);
    expect(py[0]?.some((t) => t.text === "def" && t.color === "var(--color-code-kw)")).toBe(true);
    expect(py[0]?.some((t) => t.text === "# comment" && t.color === "var(--color-code-cm)")).toBe(true);
  });
});
