import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  undoRecordedChanges,
  beginDelegatedFileChanges,
  beginTurnFileChanges,
  finishDelegatedFileChanges,
  getTurnFileChangeDetails,
  listTurnFileChanges,
  observeToolFileChanges,
} from "./turn-file-changes";

let root: string;
let project: string;
let manager: SessionManager;

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "momentum-turn-files-")));
  project = path.join(root, "project");
  const sessions = path.join(root, "sessions");
  fs.mkdirSync(project);
  fs.mkdirSync(sessions);
  manager = SessionManager.create(project, sessions);
  manager.appendMessage({ role: "user", content: "Modify the files", timestamp: Date.now() });
});

afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function assistant(text: string): string {
  return manager.appendMessage({
    role: "assistant", content: [{ type: "text", text }], api: "openai-completions",
    provider: "fixture", model: "fixture",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop", timestamp: Date.now(),
  });
}

function write(file: string, content: string, owner?: string): void {
  const finish = observeToolFileChanges(owner ? "child" : manager.getSessionId(), owner, project, "write", { path: file, content });
  fs.writeFileSync(path.join(project, file), content);
  finish?.(true);
}

it("saves the net change for the exact reply, reloads the diff, and hides records outside the branch", async () => {
  const before = assistant("Nothing changed in the first turn");
  fs.writeFileSync(path.join(project, "draft.txt"), "original\n");
  const onSaved = vi.fn();
  const turn = beginTurnFileChanges(manager, project, onSaved);
  write("draft.txt", "temporary\n");
  write("draft.txt", "123 final\n");
  write("new.txt", "new line\n");
  write("unchanged.txt", "temporary\n");
  const cancelChange = observeToolFileChanges(manager.getSessionId(), undefined, project, "powershell", {
    command: "@'\n*** Begin Patch\n*** Delete File: unchanged.txt\n*** End Patch\n'@ | apply_patch",
  });
  fs.unlinkSync(path.join(project, "unchanged.txt"));
  cancelChange?.(true);
  const anchor = assistant("Done");
  await turn.finish(anchor);

  const reopened = SessionManager.open(manager.getSessionFile()!, path.join(root, "sessions"), project);
  const records = listTurnFileChanges(reopened);
  expect(onSaved).toHaveBeenCalledOnce();
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ anchorEntryId: anchor, files: [
    { path: "draft.txt", kind: "modified", added: 1, removed: 1, hasDiff: true },
    { path: "new.txt", kind: "added", added: 1, removed: 0, hasDiff: true },
  ] });
  expect(getTurnFileChangeDetails(reopened, records[0]!.id)[0]?.diff).toContain("-original\n+123 final");
  expect(getTurnFileChangeDetails(reopened, records[0]!.id)[0]?.diff).not.toContain("temporary");
  reopened.branch(before);
  expect(listTurnFileChanges(reopened)).toEqual([]);
  expect(getTurnFileChangeDetails(reopened, records[0]!.id)).toEqual([]);
});

it("captures verified literal patches and excludes project symlinks that lead outside", async () => {
  const id = manager.getSessionId();
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(project, "linked"), process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(path.join(project, "removed.txt"), "old\n");
  const turn = beginTurnFileChanges(manager, project, vi.fn());
  expect(observeToolFileChanges(id, undefined, project, "write", { path: "linked/secret.txt", content: "outside" })).toBeUndefined();
  expect(observeToolFileChanges(id, undefined, project, "bash", { command: "echo unrelated" })).toBeUndefined();

  const patch = observeToolFileChanges(id, undefined, project, "bash", {
    command: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Delete File: removed.txt\n*** Add File: created.txt\n+new\n*** End Patch\nPATCH",
  });
  fs.unlinkSync(path.join(project, "removed.txt"));
  fs.writeFileSync(path.join(project, "created.txt"), "new\n");
  patch?.(true);
  await turn.finish(assistant("Applied the patch"));
  expect(listTurnFileChanges(manager)[0]?.files).toMatchObject([
    { path: "removed.txt", kind: "deleted", added: 0, removed: 1 },
    { path: "created.txt", kind: "added", added: 1, removed: 0 },
  ]);
});

it("keeps a late delegated write attached to the turn that started the delegation", async () => {
  const onSaved = vi.fn();
  const first = beginTurnFileChanges(manager, project, onSaved);
  beginDelegatedFileChanges(manager.getSessionId(), "delegation");
  const original = assistant("Delegated the edit");
  await first.finish(original);
  const second = beginTurnFileChanges(manager, project, onSaved);
  write("delegated.txt", "child\n", "delegation");
  await finishDelegatedFileChanges("delegation");
  write("current.txt", "parent\n");
  const next = assistant("Completed a separate response");
  await second.finish(next);
  expect(listTurnFileChanges(manager)).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "delegated", anchorEntryId: original, files: [expect.objectContaining({ path: "delegated.txt" })] }),
    expect.objectContaining({ anchorEntryId: next, files: [expect.objectContaining({ path: "current.txt" })] }),
  ]));
  expect(onSaved).toHaveBeenCalledTimes(2);
});

it("undo checks the entire record before writing and preserves CRLF and user edits", async () => {
  fs.writeFileSync(path.join(project, "a"), "old\r\nsecond");
  const turn = beginTurnFileChanges(manager, project, vi.fn());
  write("a", "new\r\nsecond");
  write("b", "generated");
  await turn.finish(assistant("finished"));
  const id = listTurnFileChanges(manager)[0]!.id;
  fs.writeFileSync(path.join(project, "b"), "user");
  expect(() => undoRecordedChanges(manager, project, id)).toThrow();
  expect(fs.readFileSync(path.join(project, "a"), "utf8")).toBe("new\r\nsecond");
  expect(undoRecordedChanges(manager, project, id, "a")).toBe(1);
  expect(fs.readFileSync(path.join(project, "a"), "utf8")).toBe("old\r\nsecond");
  expect(fs.readFileSync(path.join(project, "b"), "utf8")).toBe("user");
  fs.writeFileSync(path.join(project, "b"), "generated");
  expect(undoRecordedChanges(manager, project, id, "b")).toBe(1);
  expect(fs.existsSync(path.join(project, "b"))).toBe(false);
});

it("restores deleted files, including empty files, without replacing a recreated file", async () => {
  const turn = beginTurnFileChanges(manager, project, vi.fn());
  for (const name of ["empty", "text"]) {
    fs.writeFileSync(path.join(project, name), name === "text" ? "original" : "");
    const finish = observeToolFileChanges(manager.getSessionId(), undefined, project, "powershell", {
      command: "@'\n*** Begin Patch\n*** Delete File: " + name + "\n*** End Patch\n'@ | apply_patch",
    });
    fs.unlinkSync(path.join(project, name));
    finish?.(true);
  }
  await turn.finish(assistant("removed"));
  const id = listTurnFileChanges(manager)[0]!.id;
  expect(undoRecordedChanges(manager, project, id)).toBe(2);
  expect(fs.readFileSync(path.join(project, "text"), "utf8")).toBe("original");
  expect(fs.readFileSync(path.join(project, "empty"), "utf8")).toBe("");
  expect(() => undoRecordedChanges(manager, project, id)).toThrow();
});
