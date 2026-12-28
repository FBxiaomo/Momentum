import { describe, it, expect, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { DiagnosticLog, startLog, observeEvent } from "./diagnostic-log";
import { downloadSources, readPreferences, downloadAsset } from "./auto-updater";
import { parseReleaseList } from "./github-releases";
vi.mock("electron", () => ({}));
vi.mock("./system-proxy", () => ({}));
const { plan } = require("../../../scripts/release-version.cjs");
const dirs: string[] = [];
async function scratch() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "momentum-diagnostic-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});
describe("local diagnostics", () => {
  it("bounds burst queues and survives malformed rows and private fields", async () => {
    const dir = await scratch();
    const log = new DiagnosticLog(dir);
    for (let i = 0; i < 100000; i++) log.add("sample", undefined, 120);
    log.add("boundary", 1, 3, "Error: privatePayload\n at C:/privatePayload/main.cjs:123:45");
    expect(log.queued).toBe(256);
    await log.flush();
    const [file] = await log.files();
    await fs.appendFile(file, 'bad\n' + JSON.stringify({ at: Date.now(), kind: "error", id: 1, run: "abcdef12", message: "privatePayload" }) + "\n");
    const zip = path.join(dir, "test.zip");
    const result = await log.exportZip(zip, 24, "token=privatePayload", { version: "1.2.3" });
    expect(result.report).toContain("main.cjs:123:45");
    const bundle = await JSZip.loadAsync(await fs.readFile(zip), { checkCRC32: true });
    expect(Object.keys(bundle.files)).toHaveLength(6);
    for (const entry of Object.values(bundle.files)) expect(await entry.async("string")).not.toContain("privatePayload");
    expect(JSON.parse(await bundle.file("manifest.json")!.async("string"))).toMatchObject({ invalid: 1, dropped: 99745 });
    await log.clear();
    expect(await log.files()).toHaveLength(0);
    expect((await fs.stat(zip)).size).toBeGreaterThan(0);
  });
  it("never logs individual deltas, chat contents or session IDs", async () => {
    const dir = await scratch();
    const log = startLog(dir);
    const packet = { sessionId: "secretSession", partial: true, blocks: [{ type: "text", text: "secretText" }] };
    for (let i = 0; i < 100000; i++) observeEvent("agent:stream", packet);
    expect(log.queued).toBe(1);
    await log.flush();
    const data = await fs.readFile((await log.files())[0], "utf8");
    expect(data).toContain("first.text");
    expect(data).not.toContain("secret");
  });
  it("removes expired segments and limits the number of files", async () => {
    const dir = await scratch();
    const log = new DiagnosticLog(dir);
    for (let i = 0; i < 195; i++) await fs.writeFile(path.join(dir, (Date.now() - 5000 + i) + "-12345678.jsonl"), "");
    await fs.writeFile(path.join(dir, "1000000000000-12345678.jsonl"), "");
    expect(await log.files()).toHaveLength(192);
  });
  it("streams many segments into a valid archive while yielding to timers", async () => {
    const dir = await scratch();
    const log = new DiagnosticLog(dir);
    const line = JSON.stringify({ at: Date.now(), id: 1, run: "abcd1234", kind: "turn_end", trace: 1 }) + "\n";
    const chunk = line.repeat(Math.floor(256 * 1024 / line.length));
    const n = process.env.DIAGNOSTIC_STRESS ? 192 : 8;
    for (let i = 0; i < n; i++) await fs.writeFile(path.join(dir, (Date.now() - 10000 + i) + "-12345678.jsonl"), chunk);
    const start = process.memoryUsage().heapUsed;
    let ticks = 0, peak = start;
    const timer = setInterval(() => { ticks++; peak = Math.max(peak, process.memoryUsage().heapUsed); }, 10);
    try {
      const result = await log.exportZip(path.join(dir, "result.zip"), 24, "", {});
      expect(result.report).toContain('"count":' + (n * Math.floor(256 * 1024 / line.length)));
      expect(ticks).toBeGreaterThan(1);
      console.log({ segments: n, ticks, peakHeapDeltaMiB: (peak - start) / 1048576 });
    } finally { clearInterval(timer); }
  }, 30000);
});
describe("RC and download policy", () => {
  it("orders RC numbers, excludes unrelated previews, promotes and never downgrades", () => {
    const tags = ["v1.6.1", "v1.7.0-rc.9", "v1.7.0-rc.10", "v1.9.0-beta.1"];
    const list = tags.map(tag_name => ({ tag_name, draft: false, prerelease: tag_name.includes("-") }));
    expect(parseReleaseList(list, "1.6.1", "rc")?.version).toBe("1.7.0-rc.10");
    expect(parseReleaseList(list, "1.7.0-rc.9", false)).toBeNull();
    expect(plan("rc", "minor", "1.7.0-rc.11", tags)).toBe("1.7.0-rc.11");
    expect(plan("stable", "minor", "1.7.0-rc.11", tags)).toBe("1.7.0");
    expect(plan("rc", "patch", "1.7.0", [...tags, "v1.7.0"])).toBe("1.7.1-rc.1");
    expect(() => plan("rc", "1.6.1", "1.6.1", tags)).toThrow();
    expect(parseReleaseList([{ tag_name: "v1.7.0", draft: false, prerelease: false }], "1.7.0-rc.9", false)?.version).toBe("1.7.0");
  });
  it("persists explicit stable settings and limits fallback to automatic mode", async () => {
    const file = path.join(await scratch(), "pref.json");
    expect(readPreferences(file, "2.0.0-rc.1").channel).toBe("rc");
    await fs.writeFile(file, JSON.stringify({ channel: "stable", source: "proxy" }));
    expect(readPreferences(file, "2.0.0-rc.1").channel).toBe("stable");
    const url = "https://github.com/FBxiaomo/Momentum/releases/download/v2.0.0/a.exe";
    const proxy = "https://gh-proxy.com/" + url;
    expect(downloadSources(url, "auto")).toEqual([url, proxy]);
    expect(downloadSources(url, "proxy")).toEqual([proxy]);
    expect(downloadSources(url, "github")).toEqual([url]);
  });
  it("rejects a tampered proxy response even at the correct size", async () => {
    const file = await fs.open(path.join(await scratch(), "asset"), "wx");
    try {
      await expect(downloadAsset(async () => new Response("bad"), "https://gh-proxy.com/", 3, "a".repeat(64), () => {}, file)).rejects.toThrow("checksum");
    } finally { await file.close(); }
  });
});
