import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { powerShellArgs, systemPowerShell } from "../sandbox/windows-command";
import { executeForeground } from "./tool";
import { FOREGROUND_OUTPUT_BYTES } from "./foreground-output";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

let home: string;
const pids = new Set<number>();
const root = () => path.join(home, "foreground-shell-logs");
const textOf = (result: Awaited<ReturnType<typeof executeForeground>>) => result.content[0]!.text;
const ps = (script: string) => ({ argv: [systemPowerShell(), ...powerShellArgs(script)], env: process.env, powerShell: true });
const literal = (text: string) => "'" + text.replaceAll("'", "''") + "'";

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function trackOutput(text: string): void {
  for (const match of text.matchAll(/PID=(\d+)/g)) pids.add(Number(match[1]));
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-fg-"));
  vi.stubEnv("MOMENTUM_HOME", home);
  vi.stubEnv("MOMENTUM_FOREGROUND_TIMEOUT_SECONDS", undefined);
});
afterEach(() => {
  for (const pid of pids) {
    if (alive(pid) && process.platform === "win32") {
      try { execFileSync(path.join(process.env.SystemRoot!, "System32", "taskkill.exe"),
        ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5_000 }); }
      catch { /* The test process may have exited in the meantime. */ }
    }
  }
  pids.clear();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.skipIf(process.platform !== "win32")("real Windows foreground execution", () => {
  it("spools multiple MiB and preserves first PowerShell error, latest output and bounded live updates", async () => {
    const line = "大😀".repeat(200);
    const repetitions = 4300;
    const script = [
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
      "Write-Output 'START'",
      "Get-Item -LiteralPath .\\__missing_foreground_12__",
      "Write-Progress -Activity 'test progress' -Status 'test status'",
      "for ($i=0; $i -lt " + repetitions + "; $i++) { [Console]::WriteLine(" + literal(line) + ") }",
      "Write-Output 'FINAL'",
    ].join("\n");
    let maxUpdate = 0;
    const result = await executeForeground(ps(script), home, undefined, 25, undefined,
      update => { maxUpdate = Math.max(maxUpdate, Buffer.byteLength(textOf(update))); }, undefined, true);
    const text = textOf(result);
    expect(result.isError).toBe(true);
    expect(result.details).toMatchObject({ exitCode: 0 });
    expect(text).toContain("START");
    expect(text).toContain("PathNotFound");
    expect(text).toContain("FINAL");
    expect(text).not.toMatch(/#< CLIXML|<Objs|\ufffd/);
    expect(maxUpdate).toBeLessThanOrEqual(FOREGROUND_OUTPUT_BYTES);
    expect(Buffer.byteLength(text)).toBeLessThan(FOREGROUND_OUTPUT_BYTES + 1024);
    const file = text.match(/完整日志: (.*)\]/)?.[1];
    expect(file).toBeDefined();
    expect(path.dirname(file!)).toBe(fs.realpathSync.native(root()));
    const log = fs.readFileSync(file!, "utf8");
    expect(Buffer.byteLength(log)).toBeGreaterThan(5 * 1024 * 1024);
    expect(log.split(line).length - 1).toBe(repetitions);
    expect(log).toContain("PathNotFound");
    expect(log).toContain("FINAL");
    expect(log).not.toMatch(/#< CLIXML|<Objs|\ufffd/);
  }, 35_000);

  const leafPath = () => path.join(home, "leaf.cjs");
  const fixture = () => {
    fs.writeFileSync(leafPath(), "console.log('PID='+process.pid);setTimeout(()=>{},30000)");
    const parent = path.join(home, "parent.cjs");
    fs.writeFileSync(parent, "const child = require('node:child_process').spawn(process.execPath, [require('node:path').join(__dirname,'leaf.cjs')],"
      + "{stdio:'inherit',windowsHide:true,detached:process.argv.includes('orphan')});"
      + "if(process.argv.includes('orphan'))child.unref();else{console.log('PID='+process.pid);setTimeout(()=>{},30000)}");
    return parent;
  };

  it.each(["configured default", "explicit", "abort"])("stops the PowerShell tree on %s", async reason => {
    vi.stubEnv("MOMENTUM_FOREGROUND_TIMEOUT_SECONDS", reason === "configured default" ? "2" : "20");
    const controller = new AbortController();
    const started = Date.now();
    const script = "Write-Output ('PID='+$PID)\n& " + literal(process.execPath) + " " + literal(fixture());
    const result = await executeForeground(ps(script), home, controller.signal, reason === "explicit" ? 2 : undefined,
      undefined, update => {
        trackOutput(textOf(update));
        if (reason === "abort" && pids.size === 3) controller.abort();
      }, undefined, true);
    trackOutput(textOf(result));
    expect(pids.size).toBe(3);
    expect([...pids].filter(alive)).toEqual([]);
    expect(result).toMatchObject({ isError: true, details: { interrupted: true, phase: "exited" } });
    expect(textOf(result)).toContain(reason === "abort" ? "命令已取消（Abort）" : "命令执行超时（2 秒）");
    expect(textOf(result)).not.toContain("未能确认");
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(fs.existsSync(root())).toBe(false);
  }, 18_000);

  it("stops a surviving child after its parent exited with a still-open stdout pipe", async () => {
    const result = await executeForeground({ argv: [process.execPath, fixture(), "orphan"], env: process.env },
      home, undefined, 2, undefined, update => trackOutput(textOf(update)), undefined, true);
    trackOutput(textOf(result));
    expect(pids.size).toBe(1);
    expect([...pids].filter(alive)).toEqual([]);
    expect(textOf(result)).toContain("命令执行超时（2 秒）");
    expect(textOf(result)).not.toContain("未能确认");
  }, 18_000);

  it("keeps a normal short result and distinguishes a nonzero exit code", async () => {
    expect(await executeForeground(ps("Write-Output 'done'"), home, undefined)).toMatchObject({ content: [{ text: "done\r\n" }] });
    const failed = await executeForeground(ps("exit 7"), home, undefined);
    expect(failed.isError).toBe(true);
    expect(textOf(failed)).toContain("退出码: 7");
    expect(fs.existsSync(root())).toBe(false);
  });
});
