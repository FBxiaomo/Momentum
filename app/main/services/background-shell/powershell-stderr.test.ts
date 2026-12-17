import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createExecutionContext } from "../permission/execution-context";
import { EXECUTION_POLICY } from "../permission/wrap-tool";
import { createPowerShellStderr } from "./powershell-stderr";
import { createEnhancedPowerShellTool } from "./powershell-tool";
import { createEnhancedBashTool, formatShellResult } from "./tool";
import type { BackgroundShell } from "./registry";

vi.mock("electron", () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }));

const xml = (body: string) => '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">' + body + "</Objs>";
const progress = '<Obj S="progress"><MS><PR N="Record"><AV>正在准备首次使用模块。</AV></PR></MS></Obj>';
const error = (line: string) => '<S S="Error">' + line + '_x000D__x000A_</S>';

function parse(...chunks: string[]) {
  const ps = createPowerShellStderr();
  const text = chunks.map(chunk => ps.feed(chunk)).join("") + ps.finish();
  return { text, hasError: ps.hasError };
}

it("requires a nonblank command and describes display text as optional", async () => {
  const tool = await createEnhancedBashTool(process.cwd());
  expect(tool.parameters).toMatchObject({ required: ["command"] });
  expect(tool.description).toContain("可选 description");
  for (const command of [undefined, "", " \t\r\n", 42]) {
    const updates = vi.fn();
    const result = await tool.execute("invalid-command", { command }, undefined, updates, undefined as never);
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("请提供 command") }] });
    expect(updates).not.toHaveBeenCalled();
  }
});

describe("PowerShell stderr", () => {
  it("removes split progress and module records while retaining native stderr and warnings", () => {
    const stream = "native\n" + xml(progress + '<S S="warning">a &amp; b</S>') + "tail";
    expect(parse(...stream)).toEqual({ text: "native\nWarning: a & b\ntail", hasError: false });
    expect(parse(xml(progress))).toEqual({ text: "", hasError: false });
    expect(parse("plain error text from native stderr")).toEqual({ text: "plain error text from native stderr", hasError: false });
  });

  it("decodes errors with location, category and id and excludes the echoed script", () => {
    const stream = xml(progress + ["缺少 &lt;文件&gt;", "所在位置 行:2 字符:1", "+ Get-Item secret", "+ ~~~",
      "    + CategoryInfo          : ObjectNotFound", "    + FullyQualifiedErrorId : PathNotFound", " "].map(error).join(""));
    expect(parse(...stream)).toEqual({
      text: "缺少 <文件>\n所在位置 行:2 字符:1\nCategoryInfo: ObjectNotFound\nFullyQualifiedErrorId: PathNotFound\n",
      hasError: true,
    });
  });

  it("keeps native diagnostics and still detects a subsequent PowerShell error", () => {
    const native = ["cmd.exe : downloading", "    + FullyQualifiedErrorId : NativeCommandError", " ", "second line"].map(error).join("");
    expect(parse(xml(native))).toEqual({ text: "cmd.exe : downloading\nsecond line\n", hasError: false });
    const result = parse(xml(native), xml(error("failed")));
    expect(result.hasError).toBe(true);
    expect(result.text).toContain("failed");
  });

  it("preserves native messages between the marker and root, and completed records on truncation", () => {
    const result = parse("#< CLIXML\r\nnative progress\n<Objs>", error("failure"), "<Obj S=\"progress\">");
    expect(result).toEqual({ text: "native progress\nfailure\n", hasError: true });
  });

  it("reads structured error records and avoids repeating Write-Host output from stdout", () => {
    const host = '<Obj S="information"><ToString>already shown</ToString><Props><S N="Source">Write-Host</S></Props></Obj>';
    const record = '<Obj S="Error"><ToString>missing</ToString><Props><S N="FullyQualifiedErrorId">PathNotFound</S></Props></Obj>';
    expect(parse(...xml(host + record))).toEqual({ text: "missing\nFullyQualifiedErrorId: PathNotFound\n", hasError: true });
  });
});

describe.skipIf(process.platform !== "win32")("Windows PowerShell 5.1 tool", () => {
  it.each([
    ["Get-Item -LiteralPath .\\__momentum_missing_08__; Write-Output done", true, "PathNotFound", 0],
    ["Write-Warning 'notice'; Write-Progress -Activity test -Status loading; 'done'", false, "notice", 0],
    ["cmd.exe /d /c 'echo native-progress 1>&2'; 'done'", false, "native-progress", 0],
    ["cmd.exe /d /c 'echo native-progress 1>&2' 2>&1 | Out-Default; 'done'", false, "native-progress", 0],
    ["cmd.exe /d /c 'echo native-progress 1>&2' 2>&1 | Out-Default; Get-Item .\\__momentum_missing_08__; 'done'", true, "PathNotFound", 0],
    ["try { Get-Item .\\__momentum_missing_08__ -ErrorAction Stop } catch { 'caught' }", false, "caught", 0],
    ["Write-Output done; exit 7", true, "退出码: 7", 7],
    ["'x' && 'y'", true, "[语法提示] Windows PowerShell 5.1", 1],
    ["'x' || 'y'", true, "[语法提示] Windows PowerShell 5.1", 1],
    ["'literal && ||'", false, "literal && ||", 0],
  ] as const)("executes %s", async (command, failed, expected, exitCode) => {
    const cwd = process.cwd();
    const tool = await createEnhancedPowerShellTool(cwd, { includeExitReceipt: true });
    const updates: string[] = [];
    const result = await tool.execute("ps-test", { command, [EXECUTION_POLICY]: createExecutionContext(cwd, "full") },
      undefined, update => updates.push(update.content.map(block => block.text).join("")));
    expect(Boolean(result.isError)).toBe(failed);
    expect(result.details).toMatchObject({ exitCode });
    expect(result.content[0]?.text).toContain(expected);
    if (!expected.startsWith("[语法提示]")) expect(result.content[0]?.text).not.toContain("[语法提示]");
    expect(result.content[0]?.text).not.toMatch(/#< CLIXML|<Objs|<Obj S=/);
    expect(updates.join("")).not.toMatch(/#< CLIXML|<Objs|<Obj S=/);
  }, 20_000);

  it.each([
    ["Get-Item .\\missing; 'done'", 0, "PathNotFound"],
    ["'x' && 'y'", 1, "[语法提示] Windows PowerShell 5.1"],
  ] as const)("reports background failure and the real exit code for %s", async (command, exitCode, expected) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-ps-"));
    try {
      let onExit!: (shell: BackgroundShell) => void;
      const exited = new Promise<BackgroundShell>(resolve => { onExit = resolve; });
      const tool = await createEnhancedPowerShellTool(cwd, { onExit });
      await tool.execute("bg-test", { command, background: true,
        [EXECUTION_POLICY]: createExecutionContext(cwd, "full") }, undefined, undefined);
      const shell = await exited;
      expect(shell.exitCode).toBe(exitCode);
      expect(formatShellResult(shell)).toContain("后台命令 - 失败");
      expect(formatShellResult(shell)).toContain(expected);
      expect(shell.output).not.toContain("CLIXML");
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  }, 20_000);
});
