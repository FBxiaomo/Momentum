import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { createReleaseLookup, RELEASES_API, RELEASES_MIRROR, selectDownload } from "./github-releases";

const name = "Momentum-windows-x64.exe";
const sha256 = "a".repeat(64);
function entry(tag: string) {
  return {
    tag_name: tag, draft: false, published_at: "2026-12-29T00:00:00Z", prerelease: tag.includes("-rc."),
    assets: [{ name, size: 512, state: "uploaded", digest: "sha256:" + sha256,
      browser_download_url: `https://github.com/FBxiaomo/Momentum/releases/download/${tag}/${name}` }],
  };
}

describe("public release index", () => {
  it("uses the generated index during rate limits and returns to GitHub after reset", async () => {
    const index = execFileSync(process.execPath, ["scripts/release-index.cjs"], {
      input: JSON.stringify([entry("v2.0.0"), entry("v2.1.0-rc.1"), { ...entry("v3.0.0"), draft: true },
        { ...entry("v4.0.0"), published_at: null }]), encoding: "utf8",
    });
    expect(JSON.parse(index)).toHaveLength(2);
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "150" } }))
        .mockResolvedValueOnce(new Response(index)).mockResolvedValueOnce(new Response(index))
        .mockResolvedValueOnce(Response.json([]));
      const fallback = vi.fn();
      const lookup = createReleaseLookup(fetch, RELEASES_API, RELEASES_MIRROR, fallback);
      const stable = await lookup("1.0.0", false);
      expect(stable?.version).toBe("2.0.0");
      expect(selectDownload(stable!, "win32", "x64")).toEqual({ name, size: 512, sha256 });
      expect((await lookup("2.0.0", "rc"))?.version).toBe("2.1.0-rc.1");
      expect(fallback).toHaveBeenCalledWith(403);
      expect(fetch.mock.calls[1][1]).toMatchObject({ credentials: "omit", redirect: "error", headers: {} });
      now.mockReturnValue(150_000);
      expect(await lookup("2.0.0", "rc")).toBeNull();
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([RELEASES_API, RELEASES_MIRROR, RELEASES_MIRROR, RELEASES_API]);
    } finally {
      now.mockRestore();
    }
  });

  it.each([429, 503, "offline", "invalid JSON"])("falls back on %s and rejects missing digests", async failure => {
    const bad = entry("v2.0.0");
    bad.assets[0].digest = "";
    const fetch = vi.fn().mockImplementationOnce(async () => {
      if (failure === "offline") throw new Error("offline");
      return typeof failure === "number" ? new Response(null, { status: failure }) : new Response("invalid");
    }).mockResolvedValueOnce(Response.json([bad]));
    const release = await createReleaseLookup(fetch, RELEASES_API, RELEASES_MIRROR, vi.fn())("1.0.0", false);
    expect(selectDownload(release!, "win32", "x64")).toBeNull();
  });

  it("does not report current when both sources fail", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(Response.json([]));
    await expect(createReleaseLookup(fetch, RELEASES_API, RELEASES_MIRROR, vi.fn())("1.0.0", false))
      .rejects.toThrow("Invalid release mirror");
  });
});
