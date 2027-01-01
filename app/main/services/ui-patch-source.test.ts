import { describe, expect, it, vi } from "vitest";
import { UI_PATCH_FILE_LIMIT, UI_PATCH_MANIFEST_LIMIT } from "../../shared/ui-patch-manifest";
import { uiPatchSource } from "./ui-patch-source";

const direct = "https://raw.githubusercontent.com/FBxiaomo/Momentum/ui-patches/";
const proxy = "https://gh-proxy.com/" + direct;
const stable = "stable/1.10.0/latest.json";
const hash = "01abcdef".repeat(8);
const blob = "blobs/" + hash;
const fakeFetch = () => vi.fn<(url: string, options: RequestInit) => Promise<Response>>();
const request = {
  method: "GET", credentials: "omit", redirect: "error", cache: "no-store", signal: expect.any(AbortSignal),
};

describe("UI patch source", () => {
  it("pins the installed version and fetches only the manifest and content-addressed assets", async () => {
    const fetch = fakeFetch().mockResolvedValueOnce(new Response("补丁")).mockResolvedValueOnce(new Response("abc"));
    const source = uiPatchSource("1.10.0", "auto", fetch);
    expect(source.channel).toBe("stable");
    expect(await source.manifest()).toBe("补丁");
    expect(await source.blob(hash, 3)).toEqual(Uint8Array.from([97, 98, 99]));
    expect(fetch.mock.calls).toEqual([[direct + stable, request], [direct + blob, request]]);
  });

  it("uses only the chosen proxy for an RC, preserving its full version", async () => {
    const fetch = fakeFetch().mockResolvedValueOnce(new Response("{}")).mockRejectedValueOnce(Error("offline"));
    const source = uiPatchSource("1.10.0-rc.12", "proxy", fetch);
    expect(source.channel).toBe("rc");
    expect(await source.manifest()).toBe("{}");
    await expect(source.blob(hash, 1)).rejects.toThrow();
    expect(fetch.mock.calls).toEqual([[proxy + "rc/1.10.0-rc.12/latest.json", request], [proxy + blob, request]]);
  });

  it("falls back once to the proxy for failed direct requests without following redirects", async () => {
    const fetch = fakeFetch()
      .mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response("x"));
    const source = uiPatchSource("1.10.0", "auto", fetch);
    expect(await source.manifest()).toBe("{}");
    expect(await source.blob(hash, 1)).toEqual(Uint8Array.of(120));
    expect(fetch.mock.calls).toEqual([
      [direct + stable, request], [proxy + stable, request], [direct + blob, request], [proxy + blob, request],
    ]);
    const redirected = fakeFetch().mockResolvedValue(new Response(null, {
      status: 302, headers: { Location: "https://example.invalid/other" },
    }));
    await expect(uiPatchSource("1.10.0", "github", redirected).manifest()).rejects.toThrow();
    expect(redirected.mock.calls).toEqual([[direct + stable, request]]);
  });

  it("treats a missing manifest as no update but a missing resource as an error", async () => {
    const cancel = vi.fn();
    const fetch = fakeFetch()
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const source = uiPatchSource("1.10.0", "auto", fetch);
    expect(await source.manifest()).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(source.blob(hash, 1)).rejects.toThrow();
    expect(fetch.mock.calls).toEqual([[direct + stable, request], [direct + blob, request], [proxy + blob, request]]);
  });

  it("rejects invalid paths and sizes before making any request", async () => {
    const fetch = fakeFetch();
    for (const version of ["", "v1.0.0", "1.0.0-rc.0", "1.0.0-beta.1", "1.0.0/../../patch", "1.0.0?token"]) {
      expect(() => uiPatchSource(version, "auto", fetch)).toThrow();
    }
    const source = uiPatchSource("1.10.0", "github", fetch);
    for (const id of [hash.toUpperCase(), hash.slice(1), "a" + hash, "../" + hash, hash + "?q=1", "/".repeat(64)]) {
      await expect(source.blob(id, 1)).rejects.toThrow();
    }
    for (const size of [-1, 0, 1.5, NaN, Infinity, UI_PATCH_FILE_LIMIT + 1]) {
      await expect(source.blob(hash, size)).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retries truncated streams in auto mode and returns only the complete response", async () => {
    const fetch = fakeFetch().mockResolvedValueOnce(new Response("ab")).mockResolvedValueOnce(new Response("xyz"));
    const source = uiPatchSource("1.10.0", "auto", fetch);
    expect(await source.blob(hash, 3)).toEqual(Uint8Array.of(120, 121, 122));
    expect(fetch.mock.calls).toEqual([[direct + blob, request], [proxy + blob, request]]);
  });

  it("bounds streaming reads even without a length or with a misleading header, cancelling the body on overflow", async () => {
    const cancel = vi.fn();
    const overflow = (size: number) => new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(size));
        controller.enqueue(Uint8Array.of(1));
      },
      cancel,
    });
    const fetch = fakeFetch()
      .mockResolvedValueOnce(new Response(overflow(UI_PATCH_MANIFEST_LIMIT)))
      .mockResolvedValueOnce(new Response(overflow(3), { headers: { "Content-Length": "1" } }))
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers: { "Content-Length": "4" } }));
    const source = uiPatchSource("1.10.0", "github", fetch);
    await expect(source.manifest()).rejects.toThrow(/limit/);
    await expect(source.blob(hash, 3)).rejects.toThrow(/limit/);
    await expect(source.blob(hash, 3)).rejects.toThrow();
    expect(cancel).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("accepts exactly the manifest byte limit, rejects malformed UTF-8 and truncated resources", async () => {
    const fetch = fakeFetch()
      .mockResolvedValueOnce(new Response("a".repeat(UI_PATCH_MANIFEST_LIMIT)))
      .mockResolvedValueOnce(new Response(Uint8Array.of(0xff)))
      .mockResolvedValueOnce(new Response("xx"));
    const source = uiPatchSource("1.10.0", "github", fetch);
    expect(await source.manifest()).toHaveLength(UI_PATCH_MANIFEST_LIMIT);
    await expect(source.manifest()).rejects.toThrow();
    await expect(source.blob(hash, 3)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
