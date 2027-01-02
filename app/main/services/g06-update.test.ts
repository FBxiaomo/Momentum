import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import type { UpdateSnapshot } from "../../shared/app-update";
import { downloadAsset, downloadSources, registerUpdateWindow, startAutoUpdater } from "./auto-updater";
import { parseReleaseList, releaseAsset, selectDownload } from "./github-releases";

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  fetch: vi.fn(), profile: "", packaged: false,
}));
vi.mock("electron", () => ({
  app: { get isPackaged() { return ipc.packaged; }, getVersion: () => "1.8.0", getPath: () => ipc.profile },
  ipcMain: { handle: ipc.handlers.set.bind(ipc.handlers) },
  session: { fromPartition: () => ({ fetch: ipc.fetch, webRequest: { onBeforeRequest: vi.fn() } }) },
  BrowserWindow: { getFocusedWindow: () => null },
}));
vi.mock("./diagnostics", () => ({ registerDiagnostics: vi.fn(), record: vi.fn() }));
vi.mock("./system-proxy", () => ({ currentSystemProxy: () => undefined }));

const stable = "1.10.0";
const rc1 = stable + "-rc.1";
const rc2 = stable + "-rc.2";
const bytes = "verified";
const sha = createHash("sha256").update(bytes).digest("hex");
const exe = "Momentum-windows-x64.exe";
function release(version: string, names = [exe]) {
  const tag = "v" + version;
  return { tag_name: tag, draft: false, prerelease: version.includes("-rc."), published_at: "2027-01-01T00:00:00Z",
    assets: names.map(name => ({ name, size: bytes.length, state: "uploaded", digest: "sha256:" + sha,
      browser_download_url: releaseAsset(tag, name) })) };
}

it.each(["x64", "arm64"])("六种桌面目标与安装形态，%s 区分架构和格式", arch => {
  const cases = [
    ["win32", {}, "windows-" + arch + ".exe"],
    ["win32", { portable: true }, "windows-" + arch + ".zip"],
    ["darwin", {}, "macOS-" + arch + ".dmg"],
    ["linux", {}, "linux-" + arch + ".tar.gz"],
    ["linux", { appImage: true }, "linux-" + (arch === "x64" ? "x86_64" : arch) + ".AppImage"],
  ] as const;
  const names = cases.map(([, , name]) => "Momentum-" + name);
  const found = parseReleaseList([release(stable, names)], rc2, "rc")!;
  for (const [platform, kind, name] of cases) {
    expect(selectDownload(found, platform, arch, kind)).toEqual({ name: "Momentum-" + name, size: bytes.length, sha256: sha });
    expect(selectDownload(found, platform, "ia32", kind)).toBeNull();
  }
});

it("1.8.0 正式通道忽略 RC，RC1 可升 RC2，正式版可覆盖同轮 RC，不能降级", () => {
  const entries = [release(rc1), release(rc2), { ...release("1.11.0"), draft: true }];
  expect(parseReleaseList(entries, "1.8.0", false)).toBeNull();
  expect(parseReleaseList(entries, "1.8.0", "rc")?.version).toBe(rc2);
  expect(parseReleaseList(entries, rc1, "rc")?.version).toBe(rc2);
  entries.push(release(stable));
  for (const from of ["1.8.0", rc1, rc2]) {
    for (const channel of [false, "rc"] as const) expect(parseReleaseList(entries, from, channel)?.version).toBe(stable);
  }
  expect(parseReleaseList(entries, stable, "rc")).toBeNull();
});

it("自动通道只在直连之后使用代理，指定通道不混用", () => {
  const url = releaseAsset("v" + stable, exe);
  const proxy = "https://gh-proxy.com/" + url;
  expect(downloadSources(url, "auto")).toEqual([url, proxy]);
  expect(downloadSources(url, "github")).toEqual([url]);
  expect(downloadSources(url, "proxy")).toEqual([proxy]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  ipc.handlers.clear();
  ipc.packaged = false;
  ipc.fetch.mockReset();
  if (ipc.profile) fs.rmSync(ipc.profile, { recursive: true, force: true, maxRetries: 3 });
  ipc.profile = "";
});

it.each(["short", "modified", "oversized", bytes])("流式下载检验完整字节和摘要，%s", async input => {
  ipc.profile = fs.mkdtempSync(path.join(tmpdir(), "g06-stream-"));
  const handle = await fs.promises.open(path.join(ipc.profile, "test.part"), "wx");
  try {
    const promise = downloadAsset(async () => new Response(input), "https://example.invalid", bytes.length, sha, vi.fn(), handle);
    if (input === bytes) await expect(promise).resolves.toBeUndefined();
    else await expect(promise).rejects.toThrow(/size|checksum/);
  } finally { await handle.close(); }
});

function setup() {
  ipc.profile = fs.mkdtempSync(path.join(tmpdir(), "g06-user-"));
  vi.stubEnv("MOMENTUM_UPDATE_MOCK_URL", "http://127.0.0.1:8123");
  const url = "file:///fixture/index.html";
  const sender = Object.assign(new EventEmitter(), {
    id: 5, mainFrame: { url }, getURL: () => url, isDestroyed: () => false, send: vi.fn(),
  });
  const window = { webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow;
  registerUpdateWindow(window, [url]);
  startAutoUpdater(window);
  const call = (name: string, ...args: string[]) => ipc.handlers.get("app:" + name)!({ sender, senderFrame: sender.mainFrame }, ...args);
  const status = () => (call("get-update-state") as UpdateSnapshot).offer?.status;
  return { call, status, act: (action: string) => call("update-action", stable, action) };
}

async function download() {
  const { call, status, act } = setup();
  ipc.fetch.mockImplementation(async (address: string) => {
    if (address.includes("/releases?")) return Response.json([release(stable)]);
    expect(address).toBe("http://127.0.0.1:8123/FBxiaomo/Momentum/releases/download/v1.10.0/" + exe);
    return new Response(bytes);
  });
  expect(await call("check-update")).toBe("available");
  await vi.waitFor(() => expect(status()).toBe("downloaded"));
  expect(ipc.fetch).toHaveBeenCalledTimes(2);
  const file = path.join(ipc.profile, "update-mock-downloads", "Momentum-1.10.0-windows-x64.exe");
  expect(fs.readFileSync(file, "utf8")).toBe(bytes);
  return { file, status, act };
}

it.each(["modified", "short", "missing"])("自动下载后文件发生变化（%s），拒绝打开并允许重新下载", async damage => {
  const { file, act, status } = await download();
  if (damage === "missing") fs.unlinkSync(file);
  else fs.writeFileSync(file, damage);
  expect(await act("install")).toBe(false);
  expect(status()).toBe("error");
  expect(await act("download")).toBe(true);
  await vi.waitFor(() => expect(status()).toBe("downloaded"));
  expect(ipc.fetch).toHaveBeenCalledTimes(3);
  expect(await act("install")).toBe(true);
  if (damage !== "missing") expect(fs.readFileSync(file, "utf8")).toBe(damage);
});

it("连续点击只接受一次打开请求", async () => {
  const { act } = await download();
  expect(await Promise.all([act("install"), act("install")])).toEqual([true, false]);
});

it.each(["offline", "corrupt", "fallback"])("自动下载传输回退与校验失败隔离，%s", async mode => {
  ipc.packaged = true;
  vi.stubEnv("APPIMAGE", "");
  const { call, status } = setup();
  const arch = process.arch;
  const name = process.platform === "win32" ? "Momentum-windows-" + arch + ".zip"
    : process.platform === "darwin" ? "Momentum-macOS-" + arch + ".dmg" : "Momentum-linux-" + arch + ".tar.gz";
  const direct = releaseAsset("v" + stable, name);
  ipc.fetch.mockImplementation(async (url: string) => {
    if (url.includes("/releases?")) return Response.json([release(stable, [name])]);
    if (mode === "corrupt") return new Response("modified");
    if (mode === "fallback" && url === "https://gh-proxy.com/" + direct) return new Response(bytes);
    throw Error("offline");
  });
  expect(await call("check-update")).toBe("available");
  await vi.waitFor(() => expect(status()).toBe(mode === "fallback" ? "downloaded" : "error"));
  expect(ipc.fetch.mock.calls.slice(1).map(([url]) => url)).toEqual(mode === "corrupt"
    ? [direct] : [direct, "https://gh-proxy.com/" + direct]);
  const files = fs.readdirSync(ipc.profile);
  expect(files.some(file => file.endsWith(".part"))).toBe(false);
  expect(files.filter(file => file.startsWith("Momentum-"))).toHaveLength(mode === "fallback" ? 1 : 0);
});
