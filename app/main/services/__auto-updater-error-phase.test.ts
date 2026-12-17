import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configureUpdateProxy, loadSkippedVersions, mockUpdateOrigin, saveSkippedVersion } from "./auto-updater";
import { fetchUpdateText, isReleaseAssetCdn, parseReleaseList, readInstallerChecksum, releasePage, selectInstaller } from "./github-releases";
import { UpdateController } from "./update-controller";

const { proxy } = vi.hoisted(() => ({ proxy: vi.fn<() => string | undefined>() }));
vi.mock("electron", () => ({}));
vi.mock("electron-updater", () => ({ autoUpdater: {}, NsisUpdater: class {}, Provider: class {} }));
vi.mock("./system-proxy", () => ({ currentSystemProxy: proxy }));

const repo = "https://github.com/FBxiaomo/Momentum/releases";
const notes = "### Fixes\n\n- **Faster** startup\n\n```ts\nconst version = 2;\n```";
const tag = (tag_name: string, extra = {}) => ({
  tag_name, draft: false, prerelease: false, body: notes, published_at: "2026-12-16T12:00:00Z", ...extra,
});
const release = parseReleaseList([tag("v2.0.0")], "1.3.0", false)!;

function fixture(overrides: Partial<ConstructorParameters<typeof UpdateController>[0]> = {}) {
  const options = {
    enabled: true,
    currentVersion: "1.3.0",
    lookup: vi.fn(async () => release),
    autoOwner: () => 11,
    skipped: vi.fn(() => false),
    rememberSkip: vi.fn(),
    canDownload: vi.fn(async () => true),
    download: vi.fn(async () => true),
    install: vi.fn(),
    openRelease: vi.fn(async () => {}),
    changed: vi.fn(),
  };
  return { state: new UpdateController({ ...options, ...overrides }), ...options };
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("GitHub Release metadata", () => {
  it("normalizes v prefixes, sorts numerically, and ignores equal or invalid versions", () => {
    expect(parseReleaseList([tag("v1.9.0"), tag("1.10.0"), tag("vlatest"), tag("v1.9.9")], "v1.2.0", false)?.version).toBe("1.10.0");
    expect(parseReleaseList([tag("v1.2.0"), tag("1.2.0+build.2")], "v1.2.0", false)).toBeNull();
  });

  it("preserves Markdown and only offers prereleases when enabled, even if GitHub flags a prerelease tag as stable", () => {
    const entries = [tag("v7.0.0", { draft: true }), tag("v3.0.0", { prerelease: true }), tag("v2.2.0-beta.1"), tag("v2.1.0")];
    expect(parseReleaseList(entries, "1.3.0", false)).toMatchObject({ version: "2.1.0", notes, publishedAt: "2026-12-16T12:00:00.000Z" });
    expect(parseReleaseList(entries.slice(2), "1.3.0", true)?.version).toBe("2.2.0-beta.1");
    expect(parseReleaseList(entries, "1.3.0", true)?.version).toBe("3.0.0");
  });

  it("pins the release page and accepts only official assets for the selected tag and architecture", () => {
    const asset = (name: string, browser_download_url: string) => ({ name, browser_download_url, state: "uploaded", size: 128 });
    const data = tag("v2.0.0", { html_url: "https://elsewhere.invalid", assets: [
      asset("latest.yml", `${repo}/download/v2.0.0/latest.yml`),
      asset("Momentum-windows-x64.exe", "https://github.com/Other/Momentum/releases/download/v2.0.0/Momentum-windows-x64.exe"),
      asset("Momentum-windows-arm64.exe", `${repo}/download/v2.0.0/Momentum-windows-arm64.exe`),
      asset("Momentum-windows-ia32.exe", `${repo}/download/v3.0.0/Momentum-windows-ia32.exe`),
    ]});
    const found = parseReleaseList([data], "1.3.0", false)!;
    expect(releasePage(found.tag)).toBe(`${repo}/tag/v2.0.0`);
    expect(selectInstaller(found, "win32", "x64")).toBeNull();
    expect(selectInstaller(found, "win32", "ia32")).toBeNull();
    expect(selectInstaller(found, "win32", "arm64")).toMatchObject({ name: "Momentum-windows-arm64.exe" });
    expect(selectInstaller(found, "linux", "arm64")).toBeNull();
  });

  it("requires a matching manifest version, exact relative asset filename, checksum and size", () => {
    const asset = { name: "Momentum-windows-x64.exe", manifest: "latest.yml", size: 128 };
    const sha512 = Buffer.alloc(64).toString("base64");
    const manifest = `version: 2.0.0\nfiles:\n  - url: ${asset.name}\n    sha512: ${sha512}\n    size: 128\n`;
    expect(readInstallerChecksum(manifest, "2.0.0", asset)).toBe(sha512);
    expect(() => readInstallerChecksum(manifest, "2.0.1", asset)).toThrow();
    expect(() => readInstallerChecksum(manifest.replace(asset.name, "//elsewhere.invalid/" + asset.name), "2.0.0", asset)).toThrow();
    expect(() => readInstallerChecksum(manifest.replace("128", "129"), "2.0.0", asset)).toThrow();
  });

  it("allows only exact GitHub release CDN origins and never enables the loopback fixture in packaged builds", () => {
    const cdn = "https://release-assets.githubusercontent.com/github-production-release-asset-123/id";
    expect(isReleaseAssetCdn(cdn)).toBe(true);
    for (const bad of [cdn.replace(".com", ".com.invalid"), cdn.replace("https:", "http:"), cdn.replace(".com/", ".com:8080/"), "file:///C:/file.exe"]) {
      expect(isReleaseAssetCdn(bad)).toBe(false);
    }
    expect(mockUpdateOrigin(false, "http://127.0.0.1:8099")).toBe("http://127.0.0.1:8099");
    expect(mockUpdateOrigin(true, "http://127.0.0.1:8099")).toBeUndefined();
    expect(mockUpdateOrigin(false, "http://127.0.0.1:8099@elsewhere.invalid/")).toBeUndefined();
  });

  it("reuses an enabled proxy and returns to Chromium system settings if the override is cleared", async () => {
    const updateSession = { setProxy: vi.fn(async () => {}) };
    proxy.mockReturnValue("socks5h://127.0.0.1:1080");
    await configureUpdateProxy(updateSession);
    await configureUpdateProxy(updateSession);
    proxy.mockReturnValue(undefined);
    await configureUpdateProxy(updateSession);
    expect(updateSession.setProxy.mock.calls).toEqual([[{ proxyRules: "socks5://127.0.0.1:1080" }], [{ mode: "system" }]]);
  });
});

describe("Update prompting and consent", () => {
  it("persists and filters skips across controllers while manual checking can still reopen the release", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-update-"));
    tempDirs.push(dir);
    const file = path.join(dir, "electron", "update-skips.json");
    const skipped = (version: string) => loadSkippedVersions(file).has(version);
    const first = fixture({ skipped, rememberSkip: version => saveSkippedVersion(file, version) });
    await first.state.check();
    expect(await first.state.act(11, "2.0.0", "skip")).toBe(true);
    saveSkippedVersion(file, "v2.1.0");
    expect([...loadSkippedVersions(file)]).toEqual(["2.0.0", "2.1.0"]);
    const second = fixture({ skipped });
    expect(await second.state.check()).toBe("current");
    expect(second.changed).not.toHaveBeenCalled();
    expect(await second.state.check(12)).toBe("available");
    expect(second.state.snapshot(12).visible).toBe(true);
  });

  it("bounds network requests and suppresses automatic failures without hiding manual failure feedback", async () => {
    const lookup = async () => {
      await fetchUpdateText((_url, { signal }) => new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
      }), "https://example.invalid", { api: true, maxBytes: 1024, timeoutMs: 15 });
      return null;
    };
    const { state, changed } = fixture({ lookup });
    // Keep the event loop alive for the platform's unref'd AbortSignal timer.
    const keepAlive = setTimeout(() => {}, 1_000);
    try {
      expect(await state.check()).toBe("failed");
      expect(state.snapshot(11)).toEqual({ offer: null, visible: false });
      expect(changed).not.toHaveBeenCalled();
      expect(await state.check(11)).toBe("failed");
    } finally {
      clearTimeout(keepAlive);
    }
  });

  it("coalesces startup/manual checks and downloads only for the consenting window/version", async () => {
    const { state, lookup, download, install } = fixture();
    await Promise.all([state.check(), state.check(12)]);
    expect(lookup).toHaveBeenCalledOnce();
    expect(state.snapshot(11).visible).toBe(false);
    expect(download).not.toHaveBeenCalled();
    expect(await state.act(11, "2.0.0", "download")).toBe(false);
    expect(await state.act(12, "3.0.0", "download")).toBe(false);
    expect(await state.act(12, "2.0.0", "install")).toBe(false);
    expect(await state.act(12, "2.0.0", "download")).toBe(true);
    expect(state.snapshot(12).offer?.status).toBe("downloaded");
    expect(install).not.toHaveBeenCalled();
    expect(await state.act(12, "2.0.0", "install")).toBe(true);
    expect(install).toHaveBeenCalledOnce();
  });

  it("labels failures after consent as download errors and lets the user open the selected release", async () => {
    const { state, openRelease } = fixture({ download: async () => { throw new Error("socket hang up"); } });
    await state.check();
    expect(await state.act(11, "2.0.0", "download")).toBe(false);
    expect(state.snapshot(11).offer).toMatchObject({ status: "error", errorPhase: "download" });
    expect(await state.act(11, "2.0.0", "open-release")).toBe(true);
    expect(openRelease).toHaveBeenCalledWith("v2.0.0");
  });

  it("offers the browser for unsupported packages or a failed signature check", async () => {
    for (const options of [{ canDownload: async () => false }, { download: async () => false }]) {
      const { state, openRelease, install } = fixture(options);
      await state.check();
      await state.act(11, "2.0.0", "download");
      expect(state.snapshot(11).offer?.method).toBe("browser");
      expect(await state.act(11, "2.0.0", "install")).toBe(false);
      expect(install).not.toHaveBeenCalled();
      expect(await state.act(11, "2.0.0", "open-release")).toBe(true);
      expect(openRelease).toHaveBeenCalledWith("v2.0.0");
    }
  });
});
