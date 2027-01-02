import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ trash: vi.fn(), network: vi.fn(), paired: vi.fn(() => [{ id: "peer", online: true }]) }));
vi.mock("electron", () => ({ app: { getAppPath: () => path.join(process.cwd(), "app"), getLocale: () => "en" }, shell: { trashItem: mocks.trash }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./network-service", () => ({ networkService: Object.assign(new EventEmitter(), { listPaired: mocks.paired, sendToDevice: mocks.network, getSelf: () => ({ name: "test" }) }) }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn(), broadcastDesktop: vi.fn() }));
vi.mock("./pi-sdk", async original => ({ ...(await original<typeof import("./pi-sdk")>()), getSessionManagerClassLite: async () => SessionManager }));

const unzipper = createRequire(path.join(process.cwd(), "package.json"))("unzipper") as { Open: { buffer(bytes: Buffer): Promise<{ files: Array<{ path: string; buffer(): Promise<Buffer> }> }> } };
const stamp = "2027-01-01T00:00:00.000Z";
let sandbox: string, home: string, a: string, b: string, dest: string;
let sessions: typeof import("./session-service"), projects: import("./project-service").ProjectService;
let store: import("./store").Store, sdkDir: typeof import("./pi-session-dir");

function record(cwd: string, id: string, marker: string, target?: string): string {
  const dir = target ?? SessionManager.create(cwd).getSessionDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  const rows = [
    { type: "session", version: 3, id, cwd, timestamp: stamp },
    { type: "message", id: "m", parentId: null, timestamp: stamp, message: { role: "user", content: [{ type: "text", text: marker }, { type: "image", mimeType: "image/png", data: `attachment-${id}` }], timestamp: 0 } },
    { type: "session_info", id: "t", parentId: "m", timestamp: stamp, name: `${marker} title` },
  ];
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  return file;
}

beforeEach(async () => {
  const base = path.join(process.cwd(), "temp", "g01-tests");
  fs.mkdirSync(base, { recursive: true });
  sandbox = fs.mkdtempSync(path.join(base, "services-"));
  home = path.join(sandbox, "home");
  a = path.join(sandbox, "a-b", "c"); b = path.join(sandbox, "a", "b-c"); dest = path.join(sandbox, "moved");
  for (const folder of [home, a, b]) fs.mkdirSync(folder, { recursive: true });
  vi.stubEnv("MOMENTUM_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home, "agent"));
  vi.resetModules();
  vi.clearAllMocks();
  const { Store } = await import("./store");
  const { ProjectService } = await import("./project-service");
  sdkDir = await import("./pi-session-dir");
  await sdkDir.primeSessionManagerClass();
  sessions = await import("./session-service");
  store = new Store(home);
  projects = new ProjectService(store, sandbox);
  store.saveProjects([["A", a], ["B", b]].map(([id, projectPath]) => ({ id: id!, name: "same", path: projectPath!, createdAt: stamp, lastOpenedAt: stamp, status: "setup", description: "" })));
  const trash = path.join(sandbox, "mock-trash");
  fs.mkdirSync(trash);
  mocks.trash.mockImplementation(async (file: string) => { fs.renameSync(file, path.join(trash, `${mocks.trash.mock.calls.length}-${path.basename(file)}`)); });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(sandbox, { recursive: true, force: true }); });

it("isolates interleaved sidebar, preview, main/child transcripts, attachments and scoped metadata", async () => {
  const fa = record(a, "alpha", "only-A"), fb = record(b, "beta", "only-B");
  const pa = record(a, "child-a", "A child secret", path.join(path.dirname(fa), "alpha", "subagents"));
  const pb = record(b, "child-b", "B child secret", path.join(path.dirname(fb), "beta", "subagents"));
  const beforeB = fs.readFileSync(fb), beforeChildB = fs.readFileSync(pb);
  const [, qa, qb] = await Promise.all([
    sessions.listSessions(a), sessions.listSessions(a, { includePreview: false }), sessions.listSessions(b, { includePreview: false }),
  ]);
  expect(qa.map(x => [x.sessionId, x.title])).toEqual([["alpha", "only-A title"]]);
  expect(qb.map(x => [x.sessionId, x.title])).toEqual([["beta", "only-B title"]]);
  expect((await sessions.listSessions(a))[0]?.lastMessage).toBe("only-A");
  expect(await sessions.getSessionInfo("beta", a)).toBeNull();
  expect(await sessions.getSessionMessages("beta", a)).toEqual([]);
  expect(JSON.stringify(await sessions.getSessionMessages("alpha", a))).toContain("attachment-alpha");
  expect(JSON.stringify(await sessions.getSubagentMessages(pa, a))).toContain("A child secret");
  expect(await sessions.getSubagentMessages(pb, a)).toEqual([]);
  expect(await sessions.getSubagentMessages(pb)).toEqual([]);
  expect(() => sessions.togglePin("beta", a)).toThrow("ownership");
  expect(() => sessions.archiveSession("beta", a)).toThrow("ownership");
  await expect(sessions.renameSession("beta", "wrong", a)).rejects.toThrow("ownership");
  await expect(sessions.deleteSession("beta", a)).rejects.toThrow("ownership");
  await expect(sessions.forkSession("beta", "m", a, x => x)).resolves.toEqual({ ok: false, reason: "source-unavailable" });
  const cache = await import("./session-cache");
  cache.writeCache("beta", { permissionMode: "readonly" });
  const { bindWorkspace, readWorkspaceBinding } = await import("./project-workspace-bindings");
  bindWorkspace(b, "beta", "b".repeat(64), b, null);
  sessions.togglePin("beta", b);
  expect(sessions.togglePin("alpha", a)).toBe(true);
  sessions.archiveSession("alpha", a);
  await sessions.renameSession("alpha", "edited A", a);
  expect(await sessions.getSessionInfo("alpha", a, false)).toMatchObject({ title: "edited A", archivedAt: expect.any(Number), pinnedAt: undefined });
  await sessions.deleteSession("alpha", a);
  expect(fs.existsSync(fa)).toBe(false);
  expect(fs.existsSync(pa)).toBe(false);
  expect(fs.readFileSync(fb)).toEqual(beforeB);
  expect(fs.readFileSync(pb)).toEqual(beforeChildB);
  expect(readWorkspaceBinding(b, "beta")).toMatchObject({ root: b });
  expect(cache.readCache("beta")?.permissionMode).toBe("readonly");
  expect(await sessions.getSessionInfo("beta", b, false)).toMatchObject({ title: "only-B title", pinnedAt: expect.any(Number) });
  vi.resetModules();
  sessions = await import("./session-service");
  expect((await sessions.listSessions(a, { includePreview: false }))).toEqual([]);
  expect((await sessions.listSessions(b, { includePreview: false })).map(r => r.sessionId)).toEqual(["beta"]);
});

it.each([false, true])("only trashes owned entries with the requested project-folder behavior (%s)", async complete => {
  const fa = record(a, "alpha", "only-A"), fb = record(b, "beta", "only-B");
  const beforeB = fs.readFileSync(fb);
  if (complete) await projects.deleteCompletely("A", a); else await projects.delete("A");
  const calls = mocks.trash.mock.calls.map(([file]) => file);
  expect(calls).toEqual(complete ? [fs.realpathSync(path.dirname(a)) + path.sep + path.basename(a), fa] : [fa]);
  expect(fs.existsSync(a)).toBe(!complete);
  expect(store.getProjects().map(p => p.id)).toEqual(["B"]);
  expect(fs.readFileSync(fb)).toEqual(beforeB);
});

it("refuses damaged history, legacy bucket and damaged metadata before destructive effects", async () => {
  const fa = record(a, "alpha", "A"), fb = record(b, "beta", "B");
  const bad = path.join(path.dirname(fa), "partial.jsonl");
  fs.writeFileSync(bad, '{"type":');
  await expect(projects.deleteCompletely("A", a)).rejects.toThrow("ownership");
  expect(mocks.trash).not.toHaveBeenCalled();
  fs.rmSync(bad);
  const legacy = path.join(home, "projects", a.split(/[:/\\]/).join("-"));
  fs.mkdirSync(legacy, { recursive: true });
  await expect(projects.delete("A")).rejects.toThrow("Legacy");
  fs.rmdirSync(legacy);
  const pin = path.join(home, "pinned-sessions.json");
  fs.writeFileSync(pin, '{"beta":102}');
  expect(await sessions.getSessionInfo("beta", b, false)).toMatchObject({ pinnedAt: 102 });
  for (const invalid of ['{"beta":', '[]', '{"beta":"not a timestamp"}', '{"beta":1e999}']) {
    fs.writeFileSync(pin, invalid);
    expect(() => sessions.togglePin("alpha", a)).toThrow();
    expect(() => sessions.archiveSession("alpha", a)).toThrow();
    await expect(projects.deleteCompletely("A", a)).rejects.toThrow();
    await expect(sessions.deleteSession("alpha", a)).rejects.toThrow();
    expect(fs.readFileSync(pin, "utf8")).toBe(invalid);
  }
  expect(mocks.trash).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(home, "archived-sessions.json"))).toBe(false);
  expect(fs.existsSync(fa) && fs.existsSync(fb) && fs.existsSync(a)).toBe(true);
  const registry = path.join(home, "projects.json");
  fs.writeFileSync(registry, '{"projects":');
  fs.mkdirSync(dest);
  expect(() => projects.import_(dest, { seedRules: false })).toThrow();
  expect(fs.readFileSync(registry, "utf8")).toBe('{"projects":');
});

it("moves only owned transcripts and rolls back a failed project registration", async () => {
  const fa = record(a, "alpha", "A"), fb = record(b, "beta", "B");
  const rawA = fs.readFileSync(fa), rawB = fs.readFileSync(fb);
  fs.renameSync(a, dest);
  vi.spyOn(store, "updateProject").mockImplementationOnce(() => { throw new Error("interrupted write" ); });
  await expect(projects.relocate("A", a, dest, () => {})).rejects.toThrow("interrupted write");
  expect(fs.readFileSync(fa)).toEqual(rawA);
  expect(fs.readFileSync(fb)).toEqual(rawB);
  expect(store.getProjects().find(row => row.id === "A")?.path).toBe(a);
  await projects.relocate("A", a, dest, () => {});
  expect(await sessions.getSessionInfo("alpha", dest, false)).toMatchObject({ title: "A title" });
  expect(fs.existsSync(fa)).toBe(false);
  expect(fs.readFileSync(fb)).toEqual(rawB);
  expect(JSON.stringify(await sessions.getSessionMessages("alpha", dest))).toContain("attachment-alpha");
});

it("renames the project directory without changing the package name or scheduling old-bucket cleanup", async () => {
  record(a, "alpha", "A");
  const fb = record(b, "beta", "B");
  const raw = fs.readFileSync(fb);
  fs.writeFileSync(path.join(a, "package.json"), '{"name":"unrelated-identity"}');
  const target = path.join(path.dirname(a), "rename");
  await expect(projects.rename(a, "rename")).resolves.toEqual({ ok: true });
  expect(fs.existsSync(a)).toBe(false);
  expect(fs.existsSync(path.join(home, ".cleanup-pending.json"))).toBe(false);
  expect(fs.readFileSync(path.join(target, "package.json"), "utf8")).toBe('{"name":"unrelated-identity"}');
  expect(fs.readFileSync(fb)).toEqual(raw);
  expect((await sessions.listSessions(target)).map(row => row.sessionId)).toEqual(["alpha"]);
});

it("scans and builds a real ZIP containing only the owned snapshot; foreign selection never starts a handshake", async () => {
  record(a, "alpha", "A-secret"); record(b, "beta", "B-secret");
  fs.writeFileSync(path.join(a, "README.md"), "A project fixture");
  const { migrationService } = await import("./migration-service");
  expect(migrationService.scanProject(a).sessions.map(s => s.file)).toEqual(["alpha.jsonl"]);
  expect(migrationService.scanProject(b).sessions.map(s => s.file)).toEqual(["beta.jsonl"]);
  expect((await migrationService.prepareAndTransfer(a, "peer", { files: ["README.md"], sessions: ["beta.jsonl"] })).ok).toBe(false);
  expect(mocks.network).not.toHaveBeenCalled();
  let zip: Buffer | undefined;
  mocks.network.mockImplementation((_, message) => {
    if (message.type === "transfer-request") zip = fs.readFileSync(path.join(home, "migration-cache", message.manifest.zipName));
    return false;
  });
  await migrationService.prepareAndTransfer(a, "peer");
  expect(zip).toBeDefined();
  const archive = await unzipper.Open.buffer(zip!);
  expect(archive.files.map(entry => entry.path).sort()).toEqual([".momentum-session/alpha.jsonl", "README.md"]);
  const payload = (await archive.files.find(entry => entry.path.endsWith(".jsonl"))!.buffer()).toString("utf8");
  expect(payload).toContain("attachment-alpha");
  expect(payload).not.toContain("B-secret");
  expect(payload).not.toContain("attachment-beta");

  const channel = migrationService as unknown as { handleProtocolMessage(peerId: string, message: Record<string, unknown>): Promise<void> };
  const incomingName = "incoming-A";
  const manifest = { fromName: "test-peer", projectName: incomingName, originPath: a, zipName: "receive-fixture.zip", zipSize: zip!.length,
    zipSha256: createHash("sha256").update(zip!).digest("hex"), fileCount: 1, sessionFiles: ["alpha.jsonl"], createdAt: 0 };
  const received = path.join(sandbox, incomingName);
  const receive = async (transferId: string, originPath: string) => {
    await channel.handleProtocolMessage("peer", { type: "transfer-request", transferId, manifest: { ...manifest, originPath } });
    expect(await migrationService.acceptTransfer(transferId, sandbox)).toEqual({ ok: true });
    migrationService.handleChunk("peer", { transferId, index: 0, data: zip!.toString("base64") });
    await migrationService.completeTransfer("peer", { transferId });
  };
  // 源机仍持有同 ID 时，接收端不得覆盖；错误源根也必须在创建项目目录前拒绝。
  await receive("duplicate", a);
  expect(fs.existsSync(received)).toBe(false);
  await receive("wrong-origin", b);
  expect(fs.existsSync(received)).toBe(false);
  const senderAgent = process.env.PI_CODING_AGENT_DIR!;
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home, "receiver-agent"));
  await receive("separate-receiver", a);
  const items = await sessions.listSessions(received);
  expect(items).toHaveLength(1);
  expect(items[0]?.sessionId).not.toBe("alpha");
  expect(items[0]?.lastMessage).toBe("A-secret");
  expect(fs.readFileSync(path.join(received, "README.md"), "utf8")).toBe("A project fixture");
  vi.stubEnv("PI_CODING_AGENT_DIR", senderAgent);
  expect((await sessions.listSessions(b)).map(r => r.sessionId)).toEqual(["beta"]);
});

it("does not serve a warmed cache when a duplicate appears in another project", async () => {
  const original = record(a, "duplicate", "first owner");
  expect((await sessions.listSessions(a, { includePreview: false })).map(x => x.sessionId)).toEqual(["duplicate"]);
  const other = record(b, "duplicate", "second owner", path.join(path.dirname(original), "fixture"));
  const duplicate = path.join(path.dirname(original), "another-file.jsonl");
  fs.renameSync(other, duplicate);
  fs.rmdirSync(path.dirname(other));
  expect(await sessions.listSessions(a, { includePreview: false })).toEqual([]);
  expect(await sessions.listSessions(b, { includePreview: false })).toEqual([]);
  expect(() => sessions.togglePin("duplicate")).toThrow("ownership");
  await expect(projects.delete("A")).rejects.toThrow("ownership");
  expect(mocks.trash).not.toHaveBeenCalled();
});
