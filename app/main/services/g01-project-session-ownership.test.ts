import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";

vi.mock("electron", () => ({ app: {} }));
vi.mock("./pi-sdk", () => ({ getSessionManagerClassLite: async () => SessionManager }));
vi.mock("./history-workspaces", () => ({}));
vi.mock("./windows-toolchain", () => ({}));

const stamp = "2027-01-01T00:00:00.000Z";
let root: string, a: string, b: string, c: string, d: string;
function row(cwd: string | undefined, id: string, version = 3) {
  return JSON.stringify({ type: "session", id, cwd, timestamp: stamp, version }) + "\n" +
    JSON.stringify({ type: "message", id: "m", parentId: null, timestamp: stamp, message: { role: "user", content: id, timestamp: 0 } }) + "\n";
}
function save(project: string, filename: string, data: string): string {
  const dir = SessionManager.create(project).getSessionDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, filename);
  fs.writeFileSync(file, data);
  return file;
}
beforeEach(() => {
  const temp = path.join(process.cwd(), "temp", "g01-tests");
  fs.mkdirSync(temp, { recursive: true });
  root = fs.mkdtempSync(path.join(temp, "ownership-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent"));
  [a, b, c, d] = ["a-b/c", "a/b-c", "control-one", "control-two"].map(value => path.join(root, value)) as [string, string, string, string];
  for (const project of [a, b, c, d]) fs.mkdirSync(project, { recursive: true });
  vi.resetModules();
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it("reproduces Pi 1.8 default bucket list and lookup, unlike its custom directory", async () => {
  save(a, "a.jsonl", row(a, "alpha"));
  save(b, "b.jsonl", row(b, "beta"));
  const dir = SessionManager.create(a).getSessionDir();
  expect(dir).toBe(SessionManager.create(b).getSessionDir());
  expect(SessionManager.create(c).getSessionDir()).not.toBe(SessionManager.create(d).getSessionDir());
  expect((await SessionManager.list(a, dir)).map(r => r.id).sort()).toEqual(["alpha", "beta"]);
  expect(SessionManager.findById(a, "beta", dir)).toBeTruthy();
  const custom = path.join(root, "custom");
  fs.cpSync(dir, custom, { recursive: true });
  expect((await SessionManager.list(a, custom)).map(r => r.id)).toEqual(["alpha"]);
  expect(SessionManager.findById(a, "beta", custom)).toBeUndefined();
});

it("uses the registered ID and journal header, not display name, filename or Pi bucket", async () => {
  const file = save(a, "beta.jsonl", row(a, "alpha"));
  save(b, "alpha.jsonl", row(b, "beta"));
  fs.writeFileSync(path.join(root, "projects.json"), JSON.stringify({ projects: [{ id: "A", path: a, name: "Same" }, { id: "B", path: b, name: "Same" }] }));
  const { inspectProjectSession, resolveProjectSession } = await import("./project-session-ownership");
  expect(inspectProjectSession({ projectId: "A", projectPath: a }, "alpha")).toEqual({ ok: false, reason: "unavailable" });
  const [correct, foreign, wrongId, missing] = await Promise.all([
    resolveProjectSession({ projectId: "A", projectPath: a }, "alpha"),
    resolveProjectSession({ projectId: "A", projectPath: a }, "beta"),
    resolveProjectSession({ projectId: "B", projectPath: a }, "alpha"),
    resolveProjectSession({ projectPath: d }, "absent"),
  ]);
  expect(correct).toMatchObject({ ok: true, session: { file, projectPath: a, workspacePath: a } });
  expect(foreign).toEqual({ ok: false, reason: "foreign" });
  expect(wrongId).toEqual({ ok: false, reason: "unavailable" });
  expect(missing).toEqual({ ok: false, reason: "missing" });
  expect(fs.existsSync(SessionManager.create(d).getSessionDir())).toBe(false);
  save(b, "copy.jsonl", row(b, "alpha"));
  expect(inspectProjectSession({ projectPath: a }, "alpha")).toEqual({ ok: false, reason: "ambiguous" });
  fs.rmSync(path.join(path.dirname(file), "copy.jsonl"));
  save(c, "copy.jsonl", row(c, "alpha"));
  expect(inspectProjectSession({ projectPath: a }, "alpha")).toEqual({ ok: false, reason: "ambiguous" });
});

it("accepts a trusted workspace binding and compatible old headers but not an unbound cwd", async () => {
  const { bindWorkspace } = await import("./project-workspace-bindings");
  const { resolveProjectSession } = await import("./project-session-ownership");
  save(a, "bound.jsonl", row(c, "bound"));
  save(a, "unbound.jsonl", row(c, "unbound"));
  save(a, "old.jsonl", "\ninvalid line\n" + row(a, "old", 1));
  save(a, "absent.jsonl", row(undefined, "no-cwd", 1));
  save(a, "bound-old.jsonl", row(undefined, "bound-old", 1));
  save(a, "bad.jsonl", '{"type":"message"}\n' + row(a, "bad"));
  bindWorkspace(a, "bound", "a".repeat(64), c, null);
  bindWorkspace(a, "bound-old", "b".repeat(64), c, null);
  expect(await resolveProjectSession({ projectPath: a }, "bound")).toMatchObject({ ok: true, session: { workspacePath: c, bound: true } });
  expect(await resolveProjectSession({ projectPath: a }, "bound-old")).toMatchObject({ ok: true });
  expect(await resolveProjectSession({ projectPath: a }, "old")).toMatchObject({ ok: true });
  expect(await resolveProjectSession({ projectPath: b }, "bound")).toEqual({ ok: false, reason: "foreign" });
  expect(await resolveProjectSession({ projectPath: a }, "unbound")).toEqual({ ok: false, reason: "foreign" });
  expect(await resolveProjectSession({ projectPath: a }, "no-cwd")).toEqual({ ok: false, reason: "invalid" });
  expect(await resolveProjectSession({ projectPath: a }, "bad")).toEqual({ ok: false, reason: "missing" });
});
