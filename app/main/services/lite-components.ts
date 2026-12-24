import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { app, ipcMain, session, type IpcMainInvokeEvent } from "electron";
import { Open } from "unzipper";
import type { LiteComponentStatus } from "../../shared/lite-component";
import { IS_LITE } from "../../shared/edition";
import { emHome } from "../utils/paths";
import { configureUpdateProxy, downloadAsset } from "./auto-updater";
import { fetchUpdateText, isReleaseAssetCdn, parseReleaseList, releaseAsset, type UpdateFetch } from "./github-releases";
import { liteWindowsInstalled, liteWindowsRoot, LITE_WINDOWS_REVISION } from "./lite-windows-paths";
import { ensureWindowsRuntime, preparedWindowsRuntime, probeWindowsRuntime, resetWindowsRuntimeProbe } from "./windows-runtime";
import { shutdownWindowsExecutionWorkers } from "./sandbox/windows-execution-manager";

let pending: Promise<void> | undefined;
let downloadBytes: number | undefined;
let percent: number | undefined;
let usage: Promise<number> | undefined;
const ARCHIVE_ROOTS = new Set(["windows-runtime", "windows-toolchain", "windows-mxc"]);

async function freeSpace(root: string): Promise<number> {
  const disk = await fsp.statfs(root);
  return disk.bavail * disk.bsize;
}

async function diskUsage(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) bytes += await diskUsage(file);
    else if (entry.isFile()) bytes += (await fsp.lstat(file)).size;
  }
  return bytes;
}

async function snapshot(): Promise<LiteComponentStatus> {
  const installed = liteWindowsInstalled();
  const systemRuntime = !installed && !pending && (!!preparedWindowsRuntime() || (await probeWindowsRuntime()).status === "ready");
  if (!installed) usage = undefined;
  if (installed && !pending && !usage) {
    usage = diskUsage(liteWindowsRoot()).catch(() => { usage = undefined; return 0; });
  }
  return {
    systemRuntime,
    installed, freeBytes: await freeSpace(emHome()), downloadBytes, percent, busy: !!pending,
    installedBytes: installed && !pending ? await usage ?? 0 : 0,
  };
}

function assetFetch(fetch: UpdateFetch): UpdateFetch {
  return async (initial, options) => {
    let url = initial;
    for (let redirects = 0; redirects < 5; redirects++) {
      const response = await fetch(url, { ...options, redirect: "manual", credentials: "omit" });
      if (response.status < 300 || response.status >= 400) return response;
      const target = response.headers.get("location");
      if (response.body) await response.body.cancel();
      if (!target || !isReleaseAssetCdn(target)) throw new Error("Unexpected component download address");
      url = target;
    }
    throw new Error("Too many component download redirects");
  };
}

async function archiveInfo() {
  const tag = `v${app.getVersion()}`;
  // The app updater owns its webRequest filters. A separate partition supplies the same proxy settings.
  const components = session.fromPartition("momentum-components", { cache: false });
  await configureUpdateProxy(components);
  const fetch: UpdateFetch = (url, init) => components.fetch(url, init);
  const endpoint = `https://api.github.com/repos/FBxiaomo/Momentum/releases/tags/${encodeURIComponent(tag)}`;
  const raw = await fetchUpdateText(fetch, endpoint, { api: true, maxBytes: 2 * 1024 * 1024 });
  const release = parseReleaseList([JSON.parse(raw)], "0.0.0", true);
  const name = `Momentum-Lite-component-windows-${process.arch}.zip`;
  const size = release?.assets.get(name), sha256 = release?.digests.get(name);
  if (!release || release.tag !== tag || !size || !sha256) throw new Error("Verified component is unavailable for this version");
  return { fetch: assetFetch(fetch), url: releaseAsset(tag, name), size, sha256 };
}

async function unpack(file: string, destination: string, available: number): Promise<void> {
  const zip = await Open.file(file);
  let bytes = 0;
  const names = new Set<string>();
  const entries = zip.files.map(entry => {
    const parts = entry.path.replace(/\/$/, "").split("/");
    const invalid = parts.some(part => !part || part === "." || part === ".." || /[<>:"\\|?*\u0000-\u001f]|[ .]$/.test(part)
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
    const key = parts.join("/").toLowerCase();
    if (invalid || !ARCHIVE_ROOTS.has(parts[0]!) || names.has(key)) throw new Error("Invalid component archive path");
    names.add(key);
    if (entry.type === "File") bytes += entry.uncompressedSize;
    return { entry, target: path.join(destination, ...parts) };
  });
  if (bytes > available) throw new Error("liteComponents.lowDisk");
  for (const { entry, target } of entries) {
    if (entry.type === "Directory") {
      await fsp.mkdir(target, { recursive: true });
    } else {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await pipeline(entry.stream(), fs.createWriteStream(target, { flags: "wx" }));
    }
  }
}

async function trustedParent(): Promise<string> {
  const parent = path.dirname(liteWindowsRoot());
  await fsp.mkdir(parent, { recursive: true });
  if ((await fsp.realpath(parent)).toLowerCase() !== path.resolve(parent).toLowerCase()) {
    throw new Error("Component directory must be a local directory");
  }
  return parent;
}

async function install(): Promise<void> {
  if (liteWindowsInstalled()) {
    await ensureWindowsRuntime();
    return;
  }
  const root = liteWindowsRoot();
  const parent = await trustedParent();
  const asset = await archiveInfo();
  downloadBytes = asset.size;
  percent = 0;
  if (await freeSpace(parent) <= asset.size) throw new Error("liteComponents.lowDisk");
  const stage = await fsp.mkdtemp(path.join(parent, ".lite-download-"));
  try {
    const zip = path.join(stage, "component.zip");
    const file = await fsp.open(zip, "wx");
    try {
      await downloadAsset(asset.fetch, asset.url, asset.size, asset.sha256, progress => { percent = progress.percent; }, file);
    } finally { await file.close(); }
    const destination = path.join(stage, "contents");
    await unpack(zip, destination, await freeSpace(parent));
    await fsp.writeFile(path.join(destination, ".ready"), LITE_WINDOWS_REVISION, { flag: "wx" });
    if (!liteWindowsInstalled(destination)) throw new Error("The verified component archive is incomplete");
    await fsp.rm(root, { force: true, recursive: true });
    await fsp.rename(destination, root);
    resetWindowsRuntimeProbe();
    await ensureWindowsRuntime();
  } finally {
    await fsp.rm(stage, { force: true, recursive: true });
  }
}

export function registerLiteComponents(...rendererEntries: string[]): void {
  if (!IS_LITE || process.platform !== "win32") return;
  const guard = (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !rendererEntries.some(entry => new URL(entry).href === frame.url.split("#")[0])) {
      throw new Error("Unauthorized component request");
    }
  };
  const run = async (action: () => Promise<void>) => {
    if (pending) throw new Error("liteComponents.busy");
    usage = undefined;
    pending = action();
    try { await pending; } finally { pending = undefined; percent = undefined; }
    return snapshot();
  };
  ipcMain.handle("lite-components:status", event => { guard(event); return snapshot(); });
  ipcMain.handle("lite-components:install", event => { guard(event); return run(install); });
  ipcMain.handle("lite-components:remove", event => {
    guard(event);
    return run(async () => {
      await trustedParent();
      await shutdownWindowsExecutionWorkers();
      await fsp.rm(liteWindowsRoot(), { force: true, recursive: true });
      resetWindowsRuntimeProbe();
    });
  });
}
