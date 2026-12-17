import { gt, prerelease, valid } from "semver";
import { parseDocument } from "yaml";
import type { UpdateRelease } from "../../shared/app-update";

const REPOSITORY = "FBxiaomo/Momentum";
const REPO_URL = `https://github.com/${REPOSITORY}/releases`;
export const RELEASES_API = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=100`;
const REQUEST_TIMEOUT_MS = 9_000;
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA512 = /^[A-Za-z0-9+/]{86}==$/;

export interface GitHubRelease extends UpdateRelease {
  tag: string;
  assets: Map<string, number>;
}

export function releasePage(tag: string): string {
  return `${REPO_URL}/tag/${encodeURIComponent(tag)}`;
}

export function releaseAsset(tag: string, name: string): string {
  if (!valid(tag) || !ASSET_NAME.test(name)) throw new Error("Invalid release asset name");
  return `${REPO_URL}/download/${encodeURIComponent(tag)}/${name}`;
}

// Requests start at a URL constructed for the pinned release. GitHub redirects
// file downloads to its release asset CDN.
export function isReleaseAssetCdn(value: string): boolean {
  const url = URL.parse(value);
  return !!url && !url.username && !url.password && (
    url.origin === "https://release-assets.githubusercontent.com" || url.origin === "https://objects.githubusercontent.com"
  ) && /^\/(?:github-production-release-asset-|github-production-repository-file-)/.test(url.pathname);
}

export function parseReleaseList(data: unknown, installed: string, allowPrerelease: boolean): GitHubRelease | null {
  const current = valid(installed);
  if (!current || !Array.isArray(data)) throw new Error("Invalid GitHub release response");
  let latest: GitHubRelease | null = null;
  for (const item of data) {
    if (!item || typeof item.tag_name !== "string" || item.draft !== false || typeof item.prerelease !== "boolean") continue;
    const tag: string = item.tag_name;
    const version = valid(tag);
    if (!version || !gt(version, current) || (latest && !gt(version, latest.version))) continue;
    if (!allowPrerelease && (item.prerelease || prerelease(version))) continue;
    const assets = new Map<string, number>();
    for (const asset of Array.isArray(item.assets) ? item.assets : []) {
      if (!asset || typeof asset.name !== "string" || !ASSET_NAME.test(asset.name)) continue;
      if (asset.state !== "uploaded" || !Number.isSafeInteger(asset.size) || asset.size <= 0) continue;
      if (asset.browser_download_url === releaseAsset(tag, asset.name)) assets.set(asset.name, asset.size);
    }
    const date = typeof item.published_at === "string" ? Date.parse(item.published_at) : NaN;
    latest = {
      version,
      tag,
      assets,
      notes: typeof item.body === "string" ? item.body.slice(0, 64_000) : "",
      publishedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
    };
  }
  return latest;
}

export type UpdateFetch = (url: string, init: RequestInit) => Promise<Response>;

export async function fetchUpdateText(fetch: UpdateFetch, url: string, options: {
  maxBytes: number;
  timeoutMs?: number;
  api?: boolean;
}): Promise<string> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const response = await fetch(url, {
    signal,
    credentials: "omit",
    redirect: options.api ? "error" : "follow",
    headers: options.api ? { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } : {},
  });
  if (!response.ok || !response.body) throw new Error(`Update metadata HTTP ${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > options.maxBytes) throw new Error("Update metadata exceeds size limit");
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchGitHubRelease(fetch: UpdateFetch, url: string, installed: string, allowPrerelease: boolean): Promise<GitHubRelease | null> {
  const body = await fetchUpdateText(fetch, url, { api: true, maxBytes: 8 * 1024 * 1024 });
  return parseReleaseList(JSON.parse(body), installed, allowPrerelease);
}

export interface InstallerAsset {
  name: string;
  manifest: string;
  size: number;
}

export function selectInstaller(release: GitHubRelease, platform: NodeJS.Platform, arch: string): InstallerAsset | null {
  if (platform !== "win32" && platform !== "darwin") return null;
  const mac = platform === "darwin";
  if (arch !== "arm64" && arch !== "x64" && !(platform === "win32" && arch === "ia32")) return null;
  const name = mac ? `Momentum-macOS-${arch}.zip` : `Momentum-windows-${arch}.exe`;
  const channel = prerelease(release.version)?.[0];
  const manifests = ["latest", ...(typeof channel === "string" && ASSET_NAME.test(channel) ? [channel] : [])]
    .map(label => `${label}${mac ? "-mac" : ""}.yml`);
  const manifest = manifests.find(file => release.assets.has(file));
  const size = release.assets.get(name);
  return manifest && size ? { name, manifest, size } : null;
}

export function readInstallerChecksum(text: string, version: string, asset: InstallerAsset): string {
  const document = parseDocument(text);
  if (document.errors.length) throw new Error("Invalid update manifest");
  const info = document.toJS({ maxAliasCount: 0 });
  const entry = Array.isArray(info?.files) && info.files.find(
    (file: unknown) => !!file && typeof file === "object" && "url" in file && file.url === asset.name,
  );
  if (info?.version !== version || !entry || typeof entry.sha512 !== "string" || !SHA512.test(entry.sha512)
    || (entry.size !== undefined && entry.size !== asset.size)) {
    throw new Error("Update manifest does not match the pinned release asset");
  }
  return entry.sha512;
}
