import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const { ZipArchive } = createRequire(path.join(process.cwd(), "package.json"))("archiver") as { ZipArchive: new (opts?: unknown) => { pipe(s: unknown): void; append(b: unknown, o: { name: string }): void; finalize(): Promise<void> } };
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManagedNodeService } from "./windows-node-runtime";

let root: string;
beforeEach(() => {
  root = path.join(process.cwd(), "temp/tests", `managed-node-${randomUUID()}`);
  fs.mkdirSync(root, { recursive: true });
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

async function makeZip(name: string, entries: Record<string, string>): Promise<string> {
  const file = path.join(root, name);
  const out = fs.createWriteStream(file);
  const archive = new ZipArchive({ zlib: { level: 0 } });
  archive.pipe(out);
  for (const [entryName, content] of Object.entries(entries)) archive.append(content, { name: entryName });
  await archive.finalize();
  await new Promise<void>(resolve => out.on("close", resolve));
  return file;
}

function fakeRunner(opts?: { wrongVersion?: boolean }) {
  return vi.fn(async (file: string, args: string[]) => {
    if (args[0] === "--version") return opts?.wrongVersion ? "v0.0.1\n" : "v24.22.1\n";
    return opts?.wrongVersion ? "v0.0.1:arm64" : "v24.22.1:x64";
  });
}

describe("ManagedNodeService", () => {
  it("downloads with SHA-256 verification, extracts safely and caches verified results", async () => {
    const zip = await makeZip("node-v24.22.1-win-x64.zip", {
      "node-v24.22.1-win-x64/node.exe": "fake-exe",
      "node-v24.22.1-win-x64/npm.cmd": "@echo off",
      "node-v24.22.1-win-x64/npx.cmd": "@echo off",
      "node-v24.22.1-win-x64/node_modules/npm/bin/npx-cli.js": "console.log(1)",
      "node-v24.22.1-win-x64/node_modules/npm/bin/npm-cli.js": "console.log(1)",
    });
    const sha256 = createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
    const download = vi.fn(async (_url: string, target: string) => { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(zip, target); });
    const run = fakeRunner();
    const service = new ManagedNodeService({
      arch: "x64", dataRoot: path.join(root, "data"), version: "24.22.1",
      archive: { fileName: "node-v24.22.1-win-x64.zip", url: "https://nodejs.org/dist/v24.22.1/node-v24.22.1-win-x64.zip", sha256 },
      run, download,
    });
    expect(await service.prepared()).toBeUndefined();
    const paths = await service.ensure();
    expect(paths.node).toBe(path.join(paths.root, "node.exe"));
    expect(fs.readFileSync(paths.node, "utf8")).toBe("fake-exe");
    expect(download).toHaveBeenCalledTimes(1);

    // Second ensure uses cache without re-downloading.
    await service.ensure();
    expect(download).toHaveBeenCalledTimes(1);

    // New service instance (app restart) trusts the verified marker with a quick version check.
    const restarted = new ManagedNodeService({
      arch: "x64", dataRoot: path.join(root, "data"), version: "24.22.1",
      archive: { fileName: "node-v24.22.1-win-x64.zip", url: "https://nodejs.org/dist/v24.22.1/node-v24.22.1-win-x64.zip", sha256 },
      run: fakeRunner(), download,
    });
    expect(await restarted.prepared()).toBeDefined();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("retries once when SHA-256 mismatches and leaves no published runtime on failure", async () => {
    const zip = await makeZip("node-v24.22.1-win-x64.zip", { "node-v24.22.1-win-x64/node.exe": "ok" });
    const sha256 = createHash("sha256").update("expected-different").digest("hex");
    void zip;
    const download = vi.fn(async (_url: string, target: string) => { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, "corrupt"); });
    const service = new ManagedNodeService({
      arch: "x64", dataRoot: path.join(root, "data"), version: "24.22.1",
      archive: { fileName: "node-v24.22.1-win-x64.zip", url: "https://example.invalid/node.zip", sha256 },
      run: fakeRunner(), download,
    });
    await expect(service.ensure()).rejects.toThrow(/SHA-256/);
    expect(download).toHaveBeenCalledTimes(2);
    expect(await service.prepared()).toBeUndefined();
  });

  it("rejects zip entries with path traversal", async () => {
    // Build an entry name that unzipper preserves as ../escape.txt
    const zipPath = await makeZip("evil.zip", { "node-v24.22.1-win-x64/node.exe": "x" });
    // Rebuild manually with ../ using raw archiver entry name
    fs.rmSync(zipPath, { force: true });
    const out = fs.createWriteStream(zipPath);
    const a = new ZipArchive({ zlib: { level: 0 } });
    a.pipe(out);
    a.append("evil", { name: "node-v24.22.1-win-x64/../evil.txt" });
    await a.finalize();
    await new Promise<void>(resolve => out.on("close", resolve));
    const sha256 = createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");
    const download = vi.fn(async (_url: string, target: string) => { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(zipPath, target); });
    const service = new ManagedNodeService({
      arch: "x64", dataRoot: path.join(root, "data"), version: "24.22.1",
      archive: { fileName: "evil.zip", url: "https://example.invalid/evil.zip", sha256 },
      run: fakeRunner(), download,
    });
    await expect(service.ensure()).rejects.toThrow(/非法压缩包路径|越界/);
    expect(fs.existsSync(path.join(root, "data", "evil.txt"))).toBe(false);
  });
});
