import { gt, prerelease, valid } from "semver";
import type { UpdateRelease } from "../../shared/app-update";

const REPOSITORY = "FBxiaomo/Momentum";
const REPO_URL = `https://github.com/${REPOSITORY}/releases`;
export const RELEASES_API = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=100`;
const REQUEST_TIMEOUT_MS = 9_000;
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface GitHubRelease extends UpdateRelease {
  tag: string;
  assets: Map<string, number>;
  digests: Map<string, string>;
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
  ) && /^\/(?:github-production-release-asset|github-production-repository-file)(?:-[a-z0-9]+)?\//.test(url.pathname);
}

export function parseReleaseList(data: unknown, installed: string, allowPrerelease: boolean | "rc"): GitHubRelease | null {
  const current = valid(installed);
  if (!current || !Array.isArray(data)) throw new Error("Invalid GitHub release response");
  let latest: GitHubRelease | null = null;
  for (const item of data) {
    if (!item || typeof item.tag_name !== "string" || item.draft !== false || typeof item.prerelease !== "boolean") continue;
    const tag: string = item.tag_name;
    const version = valid(tag);
    if (!version || !gt(version, current) || (latest && !gt(version, latest.version))) continue;
    if (!allowPrerelease && (item.prerelease || prerelease(version))) continue;
    if (allowPrerelease === "rc" && (item.prerelease || prerelease(version))
      && !/^v?\d+\.\d+\.\d+-rc\.[1-9]\d*$/.test(tag)) continue;
    const assets = new Map<string, number>();
    const digests = new Map<string, string>();
    for (const asset of Array.isArray(item.assets) ? item.assets : []) {
      if (!asset || typeof asset.name !== "string" || !ASSET_NAME.test(asset.name)) continue;
      if (asset.state !== "uploaded" || !Number.isSafeInteger(asset.size) || asset.size <= 0) continue;
      if (asset.browser_download_url !== releaseAsset(tag, asset.name)) continue;
      assets.set(asset.name, asset.size);
      if (typeof asset.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
        digests.set(asset.name, asset.digest.slice(7));
      }
    }
    const date = typeof item.published_at === "string" ? Date.parse(item.published_at) : NaN;
    latest = {
      version,
      tag,
      assets,
      digests,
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

export async function fetchGitHubRelease(fetch: UpdateFetch, url: string, installed: string, allowPrerelease: boolean | "rc"): Promise<GitHubRelease | null> {
  const body = await fetchUpdateText(fetch, url, { api: true, maxBytes: 8 * 1024 * 1024 });
  return parseReleaseList(JSON.parse(body), installed, allowPrerelease);
}

export function selectDownload(
  release: GitHubRelease,
  platform: NodeJS.Platform,
  arch: string,
  { portable = false, appImage = false, lite = false } = {},
): { name: string; size: number; sha256: string } | null {
  const product = lite ? "Momentum-Lite" : "Momentum";
  let name: string;
  switch (platform) {
    case "win32":
      name = `${product}-windows-${arch}.${portable ? "zip" : "exe"}`;
      break;
    case "darwin":
      name = `${product}-macOS-${arch}.dmg`;
      break;
    case "linux":
      name = appImage
        ? `${product}-linux-${arch === "x64" ? "x86_64" : arch}.AppImage`
        : `${product}-linux-${arch}.tar.gz`;
      break;
    default:
      return null;
  }
  const size = release.assets.get(name);
  const sha256 = release.digests.get(name);
  return size && sha256 ? { name, size, sha256 } : null;
}
