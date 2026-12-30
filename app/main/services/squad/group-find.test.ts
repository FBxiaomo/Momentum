import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localGroupFind } from "./group-find";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
let root: string;
let cwd: string;
const options = { ignore: ["**/.git/**", "**/node_modules/**"], limit: 1001 };
const search = async (pattern: string, directory = cwd) =>
  localGroupFind(cwd, () => {}, false).operations.glob(pattern, directory, options);

beforeEach(() => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(path.join(base, "squad-local-find-"));
  vi.stubEnv("MOMENTUM_HOME", path.join(root, "isolated"));
  cwd = path.join(root, "project");
  for (const folder of ["src", "src/generated", "extra/src", ".momentum", "node_modules", ".git"]) {
    const parent = path.join(cwd, folder);
    mkdirSync(parent, { recursive: true });
    writeFileSync(path.join(parent, "item.ts"), "");
  }
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

it("uses basename and path globs, respects inherited, nested and negated ignore rules", async () => {
  writeFileSync(path.join(cwd, ".gitignore"), "generated/\n*.log\n");
  writeFileSync(path.join(cwd, "src/.gitignore"), "!visible.log\n");
  writeFileSync(path.join(cwd, "src/hide.log"), "");
  writeFileSync(path.join(cwd, "src/visible.log"), "");
  expect((await search("*.ts")).sort()).toEqual(["extra/src/item.ts", "src/item.ts"]);
  expect(await search("./src/*.ts")).toEqual(["src/item.ts"]);
  expect((await search("**/src/*.ts")).sort()).toEqual(["extra/src/item.ts", "src/item.ts"]);
  expect(await search("*.log", path.join(cwd, "src"))).toEqual(["visible.log"]);
  expect(await search("*.ts", path.join(cwd, "src"))).toEqual(["item.ts"]);
  expect(await search("*.ts", path.join(cwd, "src/generated"))).toEqual([]);
});

it("never follows a linked directory or an ignored file symlink outside the workspace", async () => {
  const elsewhere = path.join(root, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(path.join(elsewhere, "outside.ts"), "*");
  symlinkSync(elsewhere, path.join(cwd, "other"), process.platform === "win32" ? "junction" : "dir");
  symlinkSync(path.join(elsewhere, "outside.ts"), path.join(cwd, ".gitignore"), "file");
  const files = await search("*.ts");
  expect(files).toContain("src/item.ts");
  expect(files.join(" ")).not.toContain("outside.ts");
  await expect(search("*", elsewhere)).rejects.toThrow("Unavailable");
  await expect(search("*", path.join(cwd, "other"))).rejects.toThrow("Unavailable");
});

it("respects cancellation, caps result count and rejects oversized patterns", async () => {
  const safe = localGroupFind(cwd, () => {}, false);
  expect(await safe.operations.glob("*.ts", cwd, { ...options, limit: 1 })).toHaveLength(1);
  let guardCalls = 0;
  const cancelled = localGroupFind(cwd, () => { if (++guardCalls > 1) throw Error("stopped"); }, false);
  await expect(cancelled.operations.glob("*.ts", cwd, options)).rejects.toThrow("stopped");
  await expect(search("*".repeat(513))).rejects.toThrow("glob");
});
