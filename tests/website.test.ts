// @vitest-environment happy-dom
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const root = resolve(import.meta.dirname, "../docs");
const script = readFileSync(resolve(root, "assets/site.js"), "utf8");
const releases = "https://github.com/FBxiaomo/Momentum/releases";
const api = "https://api.github.com/repos/FBxiaomo/Momentum/releases/latest";
const apk = { name: "Momentum-1.7.0.apk", size: 7456971, state: "uploaded" };
const stable = {
  draft: false, prerelease: false, tag_name: "v1.7.0", published_at: "2026-12-29T02:25:01Z",
  assets: [apk, { name: "Momentum-windows-x64.exe", size: 319364225, state: "uploaded" }],
};

function page(file: string) {
  const html = readFileSync(resolve(root, file), "utf8");
  // Keep stylesheet URLs available for the asset check without triggering network loads.
  return new DOMParser().parseFromString(html.replaceAll('rel="stylesheet"', 'rel="test-stylesheet"'), "text/html");
}

function downloads(latest: unknown, index: unknown = null, protocol = "https:") {
  const document = page("download.html");
  const fetch = vi.fn(async (path: string) => {
    const data = path === api ? latest : path === "releases.json" ? index : null;
    if (!data) throw new Error("offline");
    return { ok: true, json: async () => data };
  });
  runInNewContext(script, {
    document, fetch, location: { hash: "", protocol }, AbortSignal,
    navigator: { platform: "MacIntel", userAgent: "" },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
  });
  return { document, fetch };
}

describe("Momentum website", () => {
  it("ships all page, preview and theme assets and resolves in-page links", () => {
    const pages = new Map(["index.html", "download.html"].map(name => [name, page(name)]));
    for (const [name, doc] of pages) {
      for (const el of doc.querySelectorAll("[src], [href], [data-shot], [data-full]")) {
        for (const attr of ["src", "href", "data-shot", "data-full"]) {
          const value = el.getAttribute(attr);
          if (!value || value.startsWith("https://")) continue;
          const [file, fragment] = value.split("#");
          const path = file.split("?")[0] || name;
          expect(existsSync(resolve(root, path)), value).toBe(true);
          if (fragment) expect(pages.get(path)?.getElementById(fragment), value).toBeTruthy();
        }
      }
      const og = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
      expect(og).toMatch(/^https:\/\/fbxiaomo\.github\.io\/Momentum\/assets\//);
      expect(existsSync(resolve(root, new URL(og).pathname.slice("/Momentum/".length)))).toBe(true);
    }
  });

  it("uses stable direct links on all six desktop architectures even when offline", async () => {
    const { document, fetch } = downloads(null);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const links = [...document.querySelectorAll<HTMLAnchorElement>("[data-package]")];
    expect(new Set(links.map(link => link.dataset.package)).size).toBe(14);
    expect(document.querySelectorAll("[data-arch]")).toHaveLength(6);
    for (const link of links) {
      expect(link.href).toBe(releases + "/latest/download/" + link.dataset.package);
      expect(link.href).not.toContain("-Lite-");
    }
    expect(document.querySelector('[data-android] a')?.getAttribute("href")).toBe(releases + "/latest");
  });

  it("shows real file sizes and resolves APKs against their release tag", async () => {
    const { document, fetch } = downloads(stable);
    await vi.waitFor(() => expect(document.querySelector("[data-android] a")?.getAttribute("href"))
      .toBe(releases + "/download/v1.7.0/Momentum-1.7.0.apk"));
    expect(document.querySelector("[data-android] small")?.textContent).toBe("7.5 MB");
    expect(document.querySelector('[data-package="Momentum-windows-x64.exe"] small')?.textContent).toBe("319 MB");
    expect(document.querySelector(".suggested")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("never treats RC, prerelease, draft or debug APKs as public updates", async () => {
    const index = [
      { ...stable, tag_name: "v2.0.0-rc.1" },
      { ...stable, tag_name: "v2.0.0", prerelease: true },
      { ...stable, tag_name: "v2.0.1", draft: true },
      { ...stable, tag_name: "v1.8.0", published_at: "2026-12-30T10:00:00Z", assets: [
        { ...apk, name: "Momentum-debug.apk" }, { ...apk, name: "Momentum-unsigned.apk" },
        { ...apk, name: "Momentum-1.8.0.apk", size: 0 },
      ] },
      stable,
    ];
    const { document } = downloads(null,index);
    await vi.waitFor(() => expect(document.querySelector("[data-version]")?.textContent).toBe("v1.8.0"));
    expect(document.querySelectorAll("[data-android] a")).toHaveLength(1);
    expect(document.querySelector("[data-android] .version-note")?.textContent).toBe("Android v1.7.0");
    expect(document.querySelector("[data-android] a")?.getAttribute("href")).toBe(releases + "/download/v1.7.0/Momentum-1.7.0.apk");
  });

  it("does not issue a file:// fetch for the Pages index in local previews", async () => {
    const { document, fetch } = downloads({ ...stable, assets: [] },null,"file:");
    await vi.waitFor(() => expect(document.querySelector("[data-version]")?.textContent).toBe("v1.7.0"));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
