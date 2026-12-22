import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, ipcMain, session, shell } from "electron";
import { valid } from "semver";
import { IS_LITE, PRODUCT_NAME } from "../../shared/edition";
import type { UpdateAction, UpdateProgress } from "../../shared/app-update";
import {
  fetchGitHubRelease, isReleaseAssetCdn,
  releaseAsset, RELEASES_API, selectDownload,
  type GitHubRelease, type UpdateFetch,
} from "./github-releases";
import { currentSystemProxy } from "./system-proxy";
import { UpdateController } from "./update-controller";

const INITIAL_DELAY_MS = 4_000;
const partition = "electron-updater";
const windows = new Map<number, { window: BrowserWindow; entries: Set<string> }>();
let controller: UpdateController;
const activeProxies = new WeakMap<Pick<Electron.Session, "setProxy">, string | undefined>();

export function mockUpdateOrigin(packaged: boolean, input?: string): string | undefined {
  if (packaged || !input) return;
  const url = URL.parse(input);
  if (url?.protocol === "http:" && url.hostname === "127.0.0.1" && url.port && url.href === `${url.origin}/`) {
    return url.origin;
  }
}

export async function configureUpdateProxy(updateSession: Pick<Electron.Session, "setProxy">): Promise<void> {
  const proxy = currentSystemProxy();
  const url = proxy ? URL.parse(proxy) : null;
  const rules = url && !url.username && !url.password ? proxy?.replace(/^socks5h:/i, "socks5:") : undefined;
  if (activeProxies.get(updateSession) === rules) return;
  await updateSession.setProxy(rules ? { proxyRules: rules } : { mode: "system" });
  activeProxies.set(updateSession, rules);
}

function skipFile(mock: boolean): string {
  return path.join(app.getPath("userData"), mock ? "update-mock-skips.json" : IS_LITE ? "update-lite-skips.json" : "update-skips.json");
}

export function loadSkippedVersions(file: string): Set<string> {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(data)) return new Set(data.map(value => typeof value === "string" ? valid(value) : null)
      .filter((version): version is string => version !== null));
  } catch { /* Missing or invalid preferences start empty. */ }
  return new Set();
}

export function saveSkippedVersion(file: string, version: string): void {
  const normalized = valid(version);
  if (!normalized) throw new Error("Invalid skipped version");
  const saved = loadSkippedVersions(file);
  saved.add(normalized);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify([...saved]), { mode: 0o600 });
  fs.renameSync(temp, file);
}

async function fileChecksum(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function downloadAsset(
  fetch: UpdateFetch, url: string, size: number, checksum: string, progress: (value: UpdateProgress) => void,
  file: fs.promises.FileHandle,
): Promise<void> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30 * 60_000),
    redirect: "follow",
    credentials: "omit",
  });
  if (!response.ok || !response.body) throw new Error("Update download failed");
  const reader = response.body.getReader();
  const started = performance.now();
  const hash = createHash("sha256");
  let received = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > size) throw new Error("Update asset exceeds expected size");
      hash.update(value);
      await file.writeFile(value);
      progress({ percent: Math.floor(received / size * 100), bytesPerSecond: received * 1000 / Math.max(1, performance.now() - started) });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (received !== size || hash.digest("hex") !== checksum) throw new Error("Update asset checksum mismatch");
}

async function markInternetDownload(file: string, url: string): Promise<void> {
  if (process.platform === "win32") {
    await fs.promises.writeFile(`${file}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${url}\r\n`);
  } else if (process.platform === "darwin") {
    const time = Math.floor(Date.now() / 1000).toString(16);
    await new Promise<void>((resolve, reject) => {
      execFile("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0081;${time};Momentum;`, file],
        { timeout: 4_000 }, error => error ? reject(error) : resolve());
    });
  }
}

async function saveReleaseDownload(
  fetch: UpdateFetch, release: GitHubRelease, asset: NonNullable<ReturnType<typeof selectDownload>>,
  url: string, progress: (value: UpdateProgress) => void, directory: string,
): Promise<string> {
  await fs.promises.mkdir(directory, { recursive: true });
  const file = path.join(directory, asset.name.replace(/^Momentum(?:-Lite)?/, prefix => `${prefix}-${release.version}`));
  const existing = await fs.promises.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing?.isFile() && existing.size === asset.size && await fileChecksum(file) === asset.sha256) {
    await markInternetDownload(file, url);
    return file;
  }
  const destination = existing ? path.join(directory, `${randomUUID()}-${path.basename(file)}`) : file;
  const temporary = path.join(directory, `.momentum-update-${randomUUID()}.part`);
  const handle = await fs.promises.open(temporary, "wx", 0o600);
  try {
    try {
      await downloadAsset(fetch, url, asset.size, asset.sha256, progress, handle);
    } finally {
      await handle.close();
    }
    // Retain the OS's Internet-origin checks when the user opens the file.
    await markInternetDownload(temporary, url);
    await fs.promises.link(temporary, destination);
    return destination;
  } finally {
    await fs.promises.unlink(temporary);
  }
}

function createUpdater(mockOrigin: string | undefined): UpdateController {
  const updateSession = session.fromPartition(partition, { cache: false });
  const currentVersion = app.getVersion();
  const apiUrl = mockOrigin ? `${mockOrigin}${new URL(RELEASES_API).pathname}${new URL(RELEASES_API).search}` : RELEASES_API;
  const allowPrerelease = process.env.MOMENTUM_UPDATE_PRERELEASE === "1";
  const fetch: UpdateFetch = (url, options) => updateSession.fetch(url, options);
  let allowedAsset: string | undefined;
  let remainingAssetRequests = 0;
  let downloadedFile: string | undefined;

  updateSession.webRequest.onBeforeRequest((request, callback) => {
    const isAsset = allowedAsset === request.url
      || (!mockOrigin && !!allowedAsset && isReleaseAssetCdn(request.url));
    const allowed = request.method === "GET" && (request.url === apiUrl || (isAsset && remainingAssetRequests > 0));
    if (allowed && isAsset) remainingAssetRequests--;
    callback({ cancel: !allowed });
  });

  return new UpdateController({
    enabled: app.isPackaged || !!mockOrigin,
    currentVersion,
    lookup: async () => {
      if (!mockOrigin) await configureUpdateProxy(updateSession);
      return fetchGitHubRelease(fetch, apiUrl, currentVersion, allowPrerelease);
    },
    autoOwner: () => {
      const focused = BrowserWindow.getFocusedWindow()?.webContents.id;
      const trusted = [...windows].filter(([id, { window }]) => !window.isDestroyed()
        && !window.webContents.isDestroyed() && canUseUpdater(id, window.webContents.getURL()));
      return trusted.find(([id]) => id === focused)?.[0] ?? trusted.find(([, { window }]) => window.isVisible())?.[0] ?? trusted[0]?.[0];
    },
    skipped: version => loadSkippedVersions(skipFile(!!mockOrigin)).has(version),
    rememberSkip: version => saveSkippedVersion(skipFile(!!mockOrigin), version),
    download: async (release, progress) => {
      downloadedFile = undefined;
      const asset = selectDownload(release, mockOrigin ? "win32" : process.platform, mockOrigin ? "x64" : process.arch, {
        portable: !mockOrigin && (!!process.env.PORTABLE_EXECUTABLE_FILE
          || (process.platform === "win32" && !fs.existsSync(path.join(path.dirname(app.getPath("exe")), `Uninstall ${PRODUCT_NAME}.exe`)))),
        lite: IS_LITE,
        appImage: !!process.env.APPIMAGE,
      });
      if (!asset) throw new Error("No verified update asset for this platform");
      const official = new URL(releaseAsset(release.tag, asset.name));
      const url = mockOrigin ? mockOrigin + official.pathname : official.href;
      const directory = mockOrigin ? path.join(app.getPath("userData"), "update-mock-downloads") : app.getPath("downloads");
      allowedAsset = url;
      remainingAssetRequests = 12;
      try {
        downloadedFile = await saveReleaseDownload(fetch, release, asset, url, progress, directory);
      } finally {
        allowedAsset = undefined;
      }
    },
    showFile: () => {
      if (!downloadedFile || !fs.existsSync(downloadedFile)) return false;
      if (!mockOrigin) shell.showItemInFolder(downloadedFile);
      return true;
    },
    changed: () => {
      for (const [id, { window }] of windows) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()
          && canUseUpdater(id, window.webContents.getURL())) window.webContents.send("app:update-status", controller.snapshot(id));
      }
    },
  });
}

function canUseUpdater(id: number, value: string): boolean {
  const url = URL.parse(value);
  if (!url) return false;
  url.hash = "";
  return windows.get(id)?.entries.has(url.href) ?? false;
}

export function registerUpdateWindow(window: BrowserWindow, entryUrls: string[]): void {
  const id = window.webContents.id;
  windows.set(id, { window, entries: new Set(entryUrls.map(url => new URL(url).href)) });
  window.webContents.once("destroyed", () => windows.delete(id));
}

export function startAutoUpdater(window: BrowserWindow): void {
  const mockOrigin = mockUpdateOrigin(app.isPackaged, process.env.MOMENTUM_UPDATE_MOCK_URL);
  controller = createUpdater(mockOrigin);
  let manualRequested = false;
  if (app.isPackaged || mockOrigin) {
    window.webContents.once("did-finish-load", () => {
      setTimeout(() => { if (!manualRequested) void controller.check(); }, INITIAL_DELAY_MS).unref();
    });
  }

  const owned = (event: Electron.IpcMainInvokeEvent) => !!event.senderFrame
    && event.senderFrame === event.sender.mainFrame && canUseUpdater(event.sender.id, event.senderFrame.url);
  ipcMain.handle("app:get-version", () => app.getVersion());
  ipcMain.handle("app:check-update", event => {
    if (!owned(event)) return "disabled";
    manualRequested = true;
    return controller.check(event.sender.id);
  });
  ipcMain.handle("app:get-update-state", event => owned(event) ? controller.snapshot(event.sender.id) : { offer: null, visible: false });
  ipcMain.handle("app:update-action", (event, version: string, action: UpdateAction) =>
    owned(event) && controller.act(event.sender.id, version, action));
  ipcMain.handle("app:clear-update-cache", event => app.isPackaged && owned(event) ? clearUpdateCache() : { cleaned: [], errors: [] });
  ipcMain.handle("app:update-cache-size", event => app.isPackaged && owned(event) ? getUpdateCacheSize() : 0);
  ipcMain.handle("app:open-update-cache", event => {
    if (app.isPackaged && owned(event)) void shell.openPath(fs.existsSync(updaterCacheDir()) ? updaterCacheDir() : os.tmpdir());
  });
}

function updaterCacheDir(): string {
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Caches", "momentum-updater");
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || os.tmpdir(), "momentum-updater");
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "momentum-updater");
}

function clearUpdateCache(): { cleaned: string[]; errors: string[] } {
  if (controller.busy) return { cleaned: [], errors: ["Update is in progress"] };
  const dir = updaterCacheDir();
  try {
    const existed = fs.existsSync(dir);
    if (existed) fs.rmSync(dir, { recursive: true, force: true });
    controller.reset();
    return { cleaned: existed ? [dir] : [], errors: [] };
  } catch (error) {
    return { cleaned: [], errors: [String(error)] };
  }
}

function getUpdateCacheSize(): number {
  const dir = updaterCacheDir();
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (entry.isFile()) total += fs.statSync(path.join(entry.parentPath, entry.name)).size;
    }
  } catch { /* Cache is optional and may be removed concurrently. */ }
  return total >= 1024 * 1024 ? total : 0;
}
