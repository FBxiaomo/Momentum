import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseUiPatchManifest, UI_PATCH_MANIFEST_LIMIT } from "../../shared/ui-patch-manifest";
import { readUiPatchFile, UiPatchStore } from "./ui-patch-store";

const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const target = { baseVersion: "1.10.0-rc.1", channel: "rc" } as const;
const blobs = new Map<string, Buffer>();
function file(name: string, content: string) {
  const bytes = Buffer.from(content);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  blobs.set(sha256, bytes);
  return { path: name, size: bytes.byteLength, sha256 };
}
const entry = file("index.html", "<p>界面</p>");
const script = file("assets/ui.js", "script");
const payload = (revision = 1, overrides = {}) =>
  JSON.stringify({ schema: 1, ...target, revision, files: [entry, script], ...overrides });
function envelope(revision = 1, overrides = {}, key = keys.privateKey) {
  const text = payload(revision, overrides);
  return JSON.stringify({ payload: text, signature: sign(null, Buffer.from(text), key).toString("base64") });
}
const fetchBlob = vi.fn(async (hash: string, _size: number) => blobs.get(hash)!);
let root: string, dir: string, builtinDir: string, store: UiPatchStore;
function reopen() {
  return new UiPatchStore({ ...target, dir, builtinDir, publicKey });
}
async function activate(revision: number) {
  const bundle = await store.stage(envelope(revision), fetchBlob);
  await store.begin(revision);
  await store.commit(revision);
  return bundle!;
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "momentum-ui-patch-"));
  dir = path.join(root, "cache");
  builtinDir = path.join(root, "renderer");
  fetchBlob.mockClear();
  store = reopen();
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("UI patch trust and compatibility", () => {
  it("authenticates the exact payload with the pinned Ed25519 key before fetching anything", async () => {
    const tampered = JSON.parse(envelope()) as { payload: string };
    tampered.payload += " ";
    await expect(store.stage(JSON.stringify(tampered), fetchBlob)).rejects.toThrow(/signature/);
    await expect(store.stage(envelope(1, {}, generateKeyPairSync("ed25519").privateKey), fetchBlob)).rejects.toThrow(/signature/);
    await expect(store.stage("x".repeat(UI_PATCH_MANIFEST_LIMIT + 1), fetchBlob)).rejects.toThrow(/large/);
    for (const overrides of [{ schema: 2 }, { channel: "stable" }, { baseVersion: "1.10.0-rc.2" }, { baseVersion: "1.10.0" },
      { revision: 0 }, { revision: 1.1 }, { revision: Number.MAX_SAFE_INTEGER + 1 }, { url: "other" }]) {
      await expect(store.stage(envelope(1, overrides), fetchBlob)).rejects.toThrow();
    }
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it("accepts renderer assets and rejects path aliases, file collisions and oversized data", () => {
    const paths = (names: string[]) => names.map(path => ({ ...script, path }));
    const parse = (...names: string[]) => parseUiPatchManifest(payload(1, { files: [entry, ...paths(names)] }));
    expect(parse("monacoeditorwork/ts.worker.bundle.js", "assets/main-D_v7.woff2", "appicon.png",
      "fonts/zhuque/LICENSE.txt", "fonts/zhuque/ZhuqueFangsong-Regular.ttf").files).toHaveLength(6);
    for (const name of ["../x.js", "assets/../x.js", "C:/bad.js", "assets\\bad.js", "/assets/a.js", "assets/aux.js",
      "assets/NUL .js", "assets/COM1/foo.js", "assets/x:stream.js", "assets/%2e%2e/x.js", "assets//a.js",
      "assets/bad.exe", "index.html", "assets/.p.js", "assets/a.asar/b.js", "assets/a.js.", "fonts/Sart-Sans/a.ttf"]) {
      expect(() => parse(name), name).toThrow();
    }
    expect(() => parse("assets/A.js", "assets/a.js")).toThrow();
    expect(() => parseUiPatchManifest(payload(1, { files: [script] }))).toThrow(/entry/);
    for (const size of [0, -1, 0.5, 32 * 1024 * 1024 + 1]) {
      expect(() => parseUiPatchManifest(payload(1, { files: [{ ...entry, size }] }))).toThrow();
    }
    expect(() => parseUiPatchManifest(payload(1, { files: [entry, ...Array.from({ length: 5 },
      (_, i) => ({ ...script, path: "assets/" + i + ".js", size: 32 * 1024 * 1024 }))] }))).toThrow(/large/);
    expect(() => parse(...Array.from({ length: 2048 }, (_, i) => "assets/" + i + ".js"))).toThrow();
  });

  it("checks length and hash, allows retry after a failed transfer, and leaves the active version intact", async () => {
    const active = await activate(1);
    const changed = envelope(2, { files: [entry, file("assets/new.js", "new")] });
    for (const bad of ["no", "BAD", "longer"]) {
      await expect(store.stage(changed, async () => Buffer.from(bad))).rejects.toThrow(/mismatch/);
      expect(await reopen().restore()).toEqual(active);
    }
    expect((await store.stage(changed, fetchBlob))?.revision).toBe(2);
  });

  it("will not read outside a bundle, even when the caller knows the resource hash", async () => {
    await fs.mkdir(dir);
    await fs.writeFile(path.join(root, "outside.js"), blobs.get(script.sha256)!);
    await expect(readUiPatchFile(dir, { ...script, path: "../outside.js" })).rejects.toThrow(/path/);
  });

  it("reuses verified built-ins, groups identical hashes and can copy a renamed file across revisions", async () => {
    await fs.mkdir(path.join(builtinDir, "assets"), { recursive: true });
    await fs.writeFile(path.join(builtinDir, "index.html"), blobs.get(entry.sha256)!);
    await fs.writeFile(path.join(builtinDir, "assets/ui.js"), "wrong!");
    await store.stage(envelope(1, { files: [entry, script, { ...script, path: "assets/twin.js" }] }), fetchBlob);
    expect(fetchBlob.mock.calls).toEqual([[script.sha256, script.size]]);
    await store.begin(1);
    await store.commit(1);
    const next = await store.stage(envelope(2, { files: [entry, { ...script, path: "assets/new-name.js" }] }), fetchBlob);
    expect(fetchBlob).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(path.join(next!.dir, "assets/new-name.js"), "utf8")).toBe("script");
  });
});

describe("UI patch activation and rollback", () => {
  it("recovers a verified offline candidate separately from the active bundle, never a running trial", async () => {
    const active = await activate(1);
    const candidate = await store.stage(envelope(2), fetchBlob);
    store = reopen();
    fetchBlob.mockClear();
    expect(await store.restore()).toEqual(active);
    expect(await store.staged()).toEqual(candidate);
    await store.begin(2);
    expect(await store.staged()).toBeNull();
    await store.cancel(2);
    expect(await store.staged()).toEqual(candidate);
    await store.begin(2);
    await store.commit(2);
    expect(await store.staged()).toBeNull();
    expect(await reopen().restore()).toEqual(candidate);
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it.each([".manifest", "assets/ui.js"])("ignores a damaged offline candidate (%s) and allows repair", async name => {
    const active = await activate(1);
    const candidate = await store.stage(envelope(2), fetchBlob);
    await fs.writeFile(path.join(candidate!.dir, name), "broken");
    store = reopen();
    expect(await store.restore()).toEqual(active);
    expect(await store.staged()).toBeNull();
    expect(await store.restore()).toEqual(active);
    const repaired = await store.stage(envelope(2), fetchBlob);
    expect(repaired?.revision).toBe(2);
    expect(await store.staged()).toEqual(repaired);
  });

  it("persists staged versions across cancellation, rejects stale transitions and serializes competing revisions", async () => {
    expect(await store.restore()).toBeNull();
    const [candidate, outdated] = await Promise.all([store.stage(envelope(4), fetchBlob), store.stage(envelope(3), fetchBlob)]);
    expect(outdated).toBeNull();
    await expect(store.commit(4)).rejects.toThrow();
    await expect(store.begin(3)).rejects.toThrow();
    await store.begin(4);
    await store.cancel(4);
    await expect(store.commit(4)).rejects.toThrow();
    store = reopen();
    expect(await store.restore()).toBeNull();
    fetchBlob.mockClear();
    expect(await store.stage(envelope(4), fetchBlob)).toEqual(candidate);
    expect(fetchBlob).not.toHaveBeenCalled();
    await store.begin(4);
    await store.commit(4);
    expect(await reopen().restore()).toEqual(candidate);
    expect(await store.stage(envelope(4), fetchBlob)).toBeNull();
  });

  it("recovers an interrupted trial and never retries a failed or older revision", async () => {
    const previous = await activate(1);
    await store.stage(envelope(4), fetchBlob);
    await store.begin(4);
    store = reopen();
    expect(await store.restore()).toEqual(previous);
    expect(await store.staged()).toBeNull();
    expect(await store.stage(envelope(3), fetchBlob)).toBeNull();
    expect(await store.stage(envelope(4), fetchBlob)).toBeNull();
    await store.stage(envelope(5), fetchBlob);
    await store.begin(5);
    await store.reject(5);
    expect(await reopen().restore()).toEqual(previous);
    expect(await store.stage(envelope(5), fetchBlob)).toBeNull();
  });

  it("can reject an already committed version on startup without deleting the previous bundle during use", async () => {
    await store.restore();
    const first = await activate(1);
    const second = await activate(2);
    expect(await fs.readFile(path.join(first.dir, "assets/ui.js"), "utf8")).toBe("script");
    await store.reject(2);
    expect(await store.restore()).toEqual(first);
    expect(await fs.readFile(path.join(second.dir, "assets/ui.js"), "utf8")).toBe("script");
    expect(await reopen().restore()).toEqual(first);
    await expect(fs.stat(second.dir)).rejects.toMatchObject({ code: "ENOENT" });
    await store.reject(1);
    expect(await reopen().restore()).toBeNull();
    expect(await store.stage(envelope(2), fetchBlob)).toBeNull();
  });

  it("does not commit tampered content or reset a malformed anti-replay record", async () => {
    const active = await activate(1);
    const pending = await store.stage(envelope(2), fetchBlob);
    await store.begin(2);
    await fs.writeFile(path.join(pending!.dir, ".manifest"), envelope(2, {}, generateKeyPairSync("ed25519").privateKey));
    await expect(store.commit(2)).rejects.toThrow(/signature/);
    expect(await reopen().restore()).toEqual(active);
    await fs.writeFile(path.join(path.dirname(active.dir), "state.json"), "{");
    await expect(reopen().restore()).rejects.toThrow();
    await expect(reopen().stage(envelope(1), fetchBlob)).rejects.toThrow();
  });

  it("verifies staged and active resources and their signed manifests again before use", async () => {
    const first = await activate(1);
    const bad = await store.stage(envelope(2), fetchBlob);
    await fs.writeFile(path.join(bad!.dir, "assets/ui.js"), "broken");
    await expect(store.begin(2)).rejects.toThrow();
    await store.reject(2);
    const latest = await activate(3);
    await fs.writeFile(path.join(latest.dir, "index.html"), "broken");
    expect(await reopen().restore()).toEqual(first);
    expect(await store.stage(envelope(3), fetchBlob)).toBeNull();
    await fs.writeFile(path.join(first.dir, ".manifest"), envelope(2));
    expect(await reopen().restore()).toBeNull();
  });

  it("refuses directory links even when their target has authentic bytes", async () => {
    const active = await activate(1);
    const assets = path.join(active.dir, "assets");
    const outside = path.join(root, "outside");
    await fs.rename(assets, outside);
    await fs.symlink(outside, assets, "junction");
    expect(await reopen().restore()).toBeNull();
    expect(await fs.readFile(path.join(outside, "ui.js"), "utf8")).toBe("script");
  });
});
