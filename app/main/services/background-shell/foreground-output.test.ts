import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ForegroundOutput, FOREGROUND_OUTPUT_BYTES } from "./foreground-output";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

let home: string;
const root = () => path.join(home, "foreground-shell-logs");

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-output-"));
  vi.stubEnv("MOMENTUM_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("foreground shell preview and log", () => {
  it("keeps exact short output and creates no log directory", async () => {
    const capture = new ForegroundOutput(vi.fn());
    capture.push("stdout", "短输出");
    capture.push("stderr", "warning");
    expect(await capture.finish()).toEqual({ stdout: "短输出", stderr: "warning", omitted: 0 });
    expect(fs.existsSync(root())).toBe(false);
  });

  it("keeps both streams' ends, exact omitted bytes, complete UTF-8 and on-disk output", async () => {
    const capture = new ForegroundOutput(vi.fn());
    const head = "首条错误\n";
    const block = "🙂进度".repeat(900);
    const tail = "\n最终结果🚀";
    capture.push("stderr", head);
    capture.push("stdout", "START\n");
    capture.push("stderr", block);
    capture.push("stdout", block);
    capture.push("stdout", tail);
    const result = await capture.finish();
    const full = head + "START\n" + block + block + tail;
    expect(result.stderr.startsWith(head)).toBe(true);
    expect(result.stdout.startsWith("START\n")).toBe(true);
    expect(result.stdout.endsWith(tail)).toBe(true);
    expect(result.stdout + result.stderr).not.toMatch(/\ufffd|[\ud800-\udfff](?![\udc00-\udfff])/u);
    const retained = (result.stdout + result.stderr).replaceAll("\n[…]\n", "");
    expect(Buffer.byteLength(retained)).toBeLessThanOrEqual(FOREGROUND_OUTPUT_BYTES);
    expect(result.omitted).toBe(Buffer.byteLength(full) - Buffer.byteLength(retained));
    expect(fs.readFileSync(result.logPath!, "utf8")).toBe(full);
  });

  it("refuses a redirected log directory and preserves the preview", async () => {
    const target = path.join(home, "redirected");
    fs.mkdirSync(target);
    fs.symlinkSync(target, root(), process.platform === "win32" ? "junction" : "dir");
    const capture = new ForegroundOutput(vi.fn());
    capture.push("stdout", "X".repeat(16_000));
    const result = await capture.finish();
    expect(result.omitted).toBe(16_000 - FOREGROUND_OUTPUT_BYTES / 2);
    expect(result.logPath).toBeUndefined();
    expect(fs.readdirSync(target)).toEqual([]);
  });

  it("keeps the last bytes of a long ordinary line and hides a clipped credential from the preview", async () => {
    const plain = new ForegroundOutput(vi.fn());
    plain.push("stdout", "HEAD name=" + "A".repeat(9_000) + "TAIL");
    expect((await plain.finish()).stdout).toMatch(/HEAD[\s\S]*TAIL$/);
    const sensitive = new ForegroundOutput(vi.fn());
    sensitive.push("stderr", "FIRST\n" + "A ".repeat(4_000) + "\npass");
    sensitive.push("stderr", "word= " + "Q".repeat(2044) + "\nEND");
    const result = await sensitive.finish();
    expect(result.stderr).toContain("END");
    expect(result.stderr).not.toContain("QQQQ");
  });

  it("cleans up expired foreground logs while retaining unrelated files", async () => {
    fs.mkdirSync(root());
    const expired = path.join(root(), "foreground-12345678-1234-1234-1234-123456789012.log");
    const unrelated = path.join(root(), "important.log");
    for (const file of [expired, unrelated]) {
      fs.writeFileSync(file, "old");
      fs.utimesSync(file, 1, 1);
    }
    const capture = new ForegroundOutput(vi.fn());
    capture.push("stdout", "X".repeat(16_000));
    const result = await capture.finish();
    expect(fs.existsSync(expired)).toBe(false);
    expect(fs.existsSync(unrelated)).toBe(true);
    expect(fs.existsSync(result.logPath!)).toBe(true);
  });
});
