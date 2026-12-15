import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GroupAction } from "../../../shared/squad-team";
import { groupActionDiff, GroupFileTracker } from "./group-file-tracker";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
let root: string;
beforeEach(() => {
  const parent = path.resolve("temp/tests");
  mkdirSync(parent, { recursive: true });
  root = mkdtempSync(path.join(parent, "squad-diff-"));
  vi.stubEnv("MOMENTUM_HOME", path.join(root, ".home"));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });
const action = (tool = "write"): GroupAction => ({ tool, id: randomUUID(), label: "", state: "running" });

it("protects active writers and rejects a stale write until the file is read again", async () => {
  const file = path.join(root, "room.js");
  writeFileSync(file, "first");
  const first = new GroupFileTracker(root), second = new GroupFileTracker(root);
  const skip = async () => {};
  await first.run(action("read"), file, skip, skip);
  const edit = action("edit");
  await second.run(edit, file, skip, async () => {
    await expect(first.run(action(), file, skip, skip)).rejects.toThrow(/Another Squad/);
    writeFileSync(file, "changed");
  });
  expect(edit.change).toMatchObject({ added: 1, removed: 1, created: false });
  expect(groupActionDiff(edit.id!)).toContain("-first");
  expect(JSON.stringify(edit)).not.toContain("changed");
  await expect(first.run(action(), file, skip, skip)).rejects.toThrow(/File changed/);
  await first.run(action("read"), file, skip, skip);
  await expect(first.run(action(), file, skip, skip)).resolves.toBeUndefined();
});

it("excludes sensitive, probe and binary content, truncates long patches and releases failed writers", async () => {
  const tracker = new GroupFileTracker(root);
  for (const filename of [".env", "api-secret.txt", "probe.bin"]) {
    const op = action();
    const file = path.join(root, filename);
    await tracker.run(op, file, () => {}, async () => writeFileSync(file, filename.endsWith(".bin") ? "\0B" : "secret"));
    expect(op.change).toBeUndefined();
    expect(groupActionDiff(op.id!)).toBeNull();
  }
  const file = path.join(root, "index.js"), op = action();
  await expect(tracker.run(action(), file, () => {}, async () => { throw Error("denied"); })).rejects.toThrow("denied");
  await tracker.run(op, file, () => {}, async () => writeFileSync(file, "a".repeat(9000)));
  expect(op.change).toMatchObject({ truncated: true, created: true });
  expect(groupActionDiff(op.id!)).toHaveLength(8192);
});
