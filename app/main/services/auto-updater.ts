import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, ipcMain, session, shell } from "electron";
import { autoUpdater, NsisUpdater, Provider } from "electron-updater";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider";
import { parseDocument } from "yaml";
import { valid } from "semver";
import type { UpdateAction, UpdateProgress } from "../../shared/app-update";
import {
  fetchGitHubRelease, fetchUpdateText, isReleaseAssetCdn, readInstallerChecksum,
  releaseAsset, releasePage, RELEASES_API, selectInstaller,
  type GitHubRelease, type UpdateFetch,
} from "./github-releases";
import { currentSystemProxy } from "./system-proxy";
import { UpdateController } from "./update-controller";

const INITIAL_DELAY_MS = 4_000;
const partition = "electron-updater";
const windows = new Map<number, { window: BrowserWindow; entries: Set<string> }>();
let controller: UpdateController;
let activeProxy: string | undefined;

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
  if (activeProxy === rules) return;
  await updateSession.setProxy(rules ? { proxyRules: rules } : { mode: "system" });
  activeProxy = rules;
}

function skipFile(mock: boolean): string {
  return path.join(app.getPath("userData"), mock ? "update-mock-skips.json" : "update-skips.json");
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

async function windowsPublishers(): Promise<string[]> {
  if (process.env.PORTABLE_EXECUTABLE_FILE || !fs.existsSync(path.join(path.dirname(app.getPath("exe")), "Uninstall Momentum.exe"))) return [];
  try {
    const config = await fs.promises.readFile(path.join(process.resourcesPath, "app-update.yml"), "utf8");
    const names: unknown = parseDocument(config).toJS({ maxAliasCount: 0 })?.publisherName;
    const publishers = Array.isArray(names) ? names : [names];
    return publishers.every(name => typeof name === "string" && name.trim().length > 0) ? publishers : [];
  } catch {
    return [];
  }
}

function hasDeveloperId(): Promise<boolean> {
  return new Promise(resolve => {
    const bundle = path.resolve(path.dirname(app.getPath("exe")), "../..");
    execFile("/usr/bin/codesign", ["-dv", "--verbose=4", bundle], { timeout: 4_000 }, (error, _stdout, stderr) => {
      resolve(!error && /^Authority=Developer ID Application:/m.test(stderr));
    });
  });
}

// Use an absolute executable and pass the path via the environment so filenames
// never become shell code. Authenticode verification fails closed.
const signatureCommand = Buffer.from([
  "$ErrorActionPreference = 'Stop'",
  "$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')",
  "Import-Module ([IO.Path]::Combine($PSHOME, 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1'))",
  "$signature = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:MOMENTUM_SIGNED_ASSET",
  "if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate) { exit 1 }",
  "$values = @($signature.SignerCertificate.Subject, $signature.SignerCertificate.GetNameInfo('SimpleName', $false))",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "ConvertTo-Json -InputObject $values -Compress",
].join("\n"), "utf16le").toString("base64");

function verifyWindowsSignature(publishers: string[], file: string): Promise<string | null> {
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise(resolve => {
    const failure = "Installer Authenticode signature could not be verified";
    const env = { ...process.env, MOMENTUM_SIGNED_ASSET: file };
    execFile(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", signatureCommand],
      { timeout: 20_000, windowsHide: true, env, maxBuffer: 64 * 1024 }, (error, stdout) => {
        if (error) return resolve(failure);
        try {
          const names: unknown = JSON.parse(stdout);
          resolve(Array.isArray(names) && names.some(name => typeof name === "string" && publishers.includes(name)) ? null : failure);
        } catch {
          resolve(failure);
        }
      });
  });
}

async function fileSha512(file: string): Promise<string> {
  const hash = createHash("sha512");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("base64");
}

async function downloadMock(fetch: UpdateFetch, url: string, size: number, checksum: string, progress: (value: UpdateProgress) => void): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "error", credentials: "omit" });
  if (!response.ok || !response.body) throw new Error("Mock download failed");
  const reader = response.body.getReader();
  const started = performance.now();
  const hash = createHash("sha512");
  let received = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > size) throw new Error("Mock asset exceeds expected size");
      hash.update(value);
      progress({ percent: Math.floor(received / size * 100), bytesPerSecond: received * 1000 / Math.max(1, performance.now() - started) });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (received !== size || hash.digest("base64") !== checksum) throw new Error("Mock asset checksum mismatch");
}

function createUpdater(mockOrigin: string | undefined): UpdateController {
  const updateSession = session.fromPartition(partition, { cache: false });
  const currentVersion = app.getVersion();
  const apiUrl = mockOrigin ? `${mockOrigin}${new URL(RELEASES_API).pathname}${new URL(RELEASES_API).search}` : RELEASES_API;
  const allowPrerelease = process.env.MOMENTUM_UPDATE_PRERELEASE === "1";
  const fetch: UpdateFetch = (url, options) => updateSession.fetch(url, options);
  const select = (release: GitHubRelease) => selectInstaller(release, mockOrigin ? "win32" : process.platform, mockOrigin ? "x64" : process.arch);
  let allowedAssets = new Set<string>();
  let remainingAssetRequests = 0;
  let onProgress: ((value: UpdateProgress) => void) | undefined;
  let stagedWindows: { file: string; sha512: string; publishers: string[] } | undefined;

  updateSession.webRequest.onBeforeRequest((request, callback) => {
    const isAsset = allowedAssets.has(request.url)
      || (!mockOrigin && allowedAssets.size > 0 && isReleaseAssetCdn(request.url));
    const allowed = request.method === "GET" && (request.url === apiUrl || (isAsset && remainingAssetRequests > 0));
    if (allowed && isAsset) remainingAssetRequests--;
    callback({ cancel: !allowed });
  });

  if (app.isPackaged) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = allowPrerelease;
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.disableWebInstaller = true;
    if (autoUpdater instanceof NsisUpdater) autoUpdater.verifyUpdateCodeSignature = verifyWindowsSignature;
    autoUpdater.on("error", () => controller.installFailed());
    autoUpdater.on("download-progress", ({ percent, bytesPerSecond }) => {
      onProgress?.({ percent: Math.min(100, Math.max(0, percent || 0)), bytesPerSecond: Math.max(0, bytesPerSecond || 0) });
    });
  }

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
    canDownload: async release => {
      if (!select(release)) return false;
      if (mockOrigin) return true;
      if (process.platform === "win32") return (await windowsPublishers()).length > 0;
      return process.platform === "darwin" && await hasDeveloperId();
    },
    download: async (release, progress) => {
      const asset = select(release);
      stagedWindows = undefined;
      if (!asset) return false;
      const publishers = process.platform === "win32" && !mockOrigin ? await windowsPublishers() : [];
      if (!mockOrigin && process.platform === "win32" && !publishers.length) return false;
      const assetUrl = (name: string) => {
        const official = new URL(releaseAsset(release.tag, name));
        return mockOrigin ? `${mockOrigin}${official.pathname}` : official.href;
      };
      const url = assetUrl(asset.name);
      const manifest = assetUrl(asset.manifest);
      allowedAssets = new Set([url, manifest]);
      // Full transfers need only a manifest and one binary. Bound redirects even
      // when the download executor recreates the request for each response.
      remainingAssetRequests = 12;
      try {
        const sha512 = readInstallerChecksum(await fetchUpdateText(fetch, manifest, { maxBytes: 64 * 1024 }), release.version, asset);
        if (mockOrigin) {
          await downloadMock(fetch, url, asset.size, sha512, progress);
          return true;
        }
        // Feed electron-updater one checked asset from the selected tag. It verifies
        // SHA-512 and delegates installation to NSIS or the native Squirrel updater.
        const file = { url, sha512, size: asset.size };
        const info = { version: release.version, files: [file], path: url, sha512, releaseDate: release.publishedAt ?? "" };
        class ReleaseProvider extends Provider<typeof info> {
          constructor(_options: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
            super(runtime);
          }
          async getLatestVersion() { return info; }
          resolveFiles() { return [{ url: new URL(url), info: file }]; }
        }
        onProgress = progress;
        autoUpdater.setFeedURL({ provider: "custom", updateProvider: ReleaseProvider });
        const result = await autoUpdater.checkForUpdates();
        if (!result?.isUpdateAvailable || result.updateInfo.version !== release.version) return false;
        const files = await autoUpdater.downloadUpdate();
        if (process.platform === "win32") {
          // A cached installer may bypass the verifier inside downloadUpdate().
          if (!(autoUpdater instanceof NsisUpdater) || !files[0] || await verifyWindowsSignature(publishers, files[0]) !== null) return false;
          stagedWindows = { file: files[0], sha512, publishers };
        }
        return true;
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ERR_UPDATER_INVALID_SIGNATURE") return false;
        throw error;
      } finally {
        allowedAssets.clear();
        onProgress = undefined;
      }
    },
    install: async () => {
      if (mockOrigin) controller.reset();
      else if (app.isPackaged) {
        if (process.platform === "win32" && (!stagedWindows || await fileSha512(stagedWindows.file) !== stagedWindows.sha512
          || await verifyWindowsSignature(stagedWindows.publishers, stagedWindows.file) !== null)) {
          throw new Error("The staged Windows installer failed verification");
        }
        autoUpdater.quitAndInstall(false, true);
      }
    },
    openRelease: async tag => {
      if (!mockOrigin) await shell.openExternal(releasePage(tag));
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
