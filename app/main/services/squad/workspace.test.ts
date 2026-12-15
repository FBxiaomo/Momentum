import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, linkSync, symlinkSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { captureMaterials, MaterialSelection } from "./workspace";
import { outputFiles } from "./artifacts";

let root: string, project: string;
const put = (name: string, text: string | Buffer = "safe text") => {
  const file = path.resolve(project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
beforeEach(() => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(path.join(base, "squad-files-"));
  project = path.join(root, "project");
  mkdirSync(project);
  vi.stubEnv("MOMENTUM_HOME", path.join(root, "controlled"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("keeps the preview bytes immutable and scopes selection to one window, task, revision and expiry", async () => {
  const text = "\ufeff模型草图\r\n";
  const file = put("src/样例.obj", text);
  const files = await captureMaterials(project, [file]);
  const first = files[0]!;
  expect(first).toMatchObject({ name: "src/样例.obj", text, bytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex") });
  expect(JSON.stringify(first)).not.toContain(root);
  const selection = new MaterialSelection();
  vi.useFakeTimers();
  selection.set(1, "task", 2, files);
  writeFileSync(file, "unreviewed edits");
  const ids = [first.id];
  expect(selection.resolve(1, "task", 2, ids)[0].text).toBe(text);
  expect(() => selection.resolve(2, "task", 2, ids)).toThrow("SQUAD_MATERIAL");
  expect(() => selection.resolve(1, "another", 2, ids)).toThrow("SQUAD_MATERIAL");
  expect(() => selection.resolve(1, "task", 3, ids)).toThrow("SQUAD_MATERIAL");
  expect(() => selection.resolve(1, "task", 2, [...ids, ...ids])).toThrow("SQUAD_MATERIAL");
  vi.advanceTimersByTime(31 * 60_000);
  expect(() => selection.resolve(1, "task", 2, ids)).toThrow("SQUAD_MATERIAL");
  selection.set(1, "task", 2, files);
  selection.clear(1);
  expect(() => selection.resolve(1, "task", 2, ids)).toThrow("SQUAD_MATERIAL");
});

it("rejects outside paths, private content, binary data, hardlinks and aggregate size overflow", async () => {
  const safe = put("brief.md");
  const big = put("big.txt", "a".repeat(32 * 1024));
  const hidden = put(".private/notes.md");
  const large = put("huge.txt", "a".repeat(32 * 1024 + 1));
  const source = put("first.txt");
  const link = path.join(project, "second.txt");
  linkSync(source, link);
  const outside = put("../outside/note.txt");
  const alias = path.join(project, "alias");
  symlinkSync(path.dirname(outside), alias, "junction");
  const cases = [[outside], [path.join(alias,"note.txt")], [link], [hidden], [put("tokens.txt")], [put("picture.png")],
    [put("notes.txt", "API_KEY=abcdef123456789")], [put("binary.txt", Buffer.from([65,0,63]))],
    [put("invalid.txt", Buffer.from([0xff,0x00]))], [safe,safe], [safe,big], [large], [put("empty.txt","")],
    Array.from({ length: 5 }, (_, i) => put(i + ".md"))];
  expect((await captureMaterials(project, [big]))[0].bytes).toBe(32768);
  for (const files of cases) await expect(captureMaterials(project, files)).rejects.toThrow();
});

const produce = (text: string) => outputFiles({ step: "produce", id: "call", text, role: "specialist", startedAt: 1, inputs: [] });
it("keeps Markdown and patches as inert text and accepts isolated multi-file deliveries", () => {
  expect(produce("# Notes").files[0]).toMatchObject({ name: "report.md", content: "# Notes" });
  expect(produce("--- a/file\n+++ b/file\n").files[0].name).toBe("changes.patch");
  const files = [{ name: "便利店.obj", content: "v 0 0 0" }, { name: "mesh.mtl", content: "newmtl sign" }];
  expect(produce(JSON.stringify({ summary: "mesh", files })).files).toEqual(files.map(file =>
    ({ ...file, author: "specialist", callId: "call" })));
});
it.each(["../x.md", "./z.ts", "a.js.exe", "CON.md", "a/child.py", "a\\name.obj", "a:stream.txt", ".private.md", "a.ps1"])(
  "rejects an invalid output name %s", name => {
    expect(() => produce(JSON.stringify({ summary: "bad", files: [{ name, content: "x" }] }))).toThrow("SQUAD_PROTOCOL");
  });
it("rejects duplicate file names, invalid content, malformed manifests and control fields", () => {
  const x = { name: "a.md", content: "abc" };
  for (const files of [[x, { ...x, name: "A.md" }], [], [{ ...x, content: "\0" }], [{ ...x, path: "../" }]]) {
    expect(() => produce(JSON.stringify({ summary: "bad", files }))).toThrow("SQUAD_PROTOCOL");
  }
  expect(() => produce('{"files":[')).toThrow("SQUAD_PROTOCOL");
});
