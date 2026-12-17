import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createEnhancedEditTool } from "./enhanced-edit";

it("suggests re-reading the file on a native match error and preserves successful diffs", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "momentum-edit-"));
  const file = path.join(cwd, "sample.txt");
  try {
    await fs.writeFile(file, "current line\n");
    const tool = await createEnhancedEditTool(cwd);
    const run = (oldText: string, target = "sample.txt") => tool.execute("edit-test",
      { path: target, edits: [{ oldText, newText: "updated line" }] }, undefined, undefined, undefined as never);
    await expect(run("stale line")).rejects.toThrow(/Could not find[\s\S]+重新读取目标文件/);
    expect(await fs.readFile(file, "utf8")).toBe("current line\n");
    await expect(run("current line", "missing.txt")).rejects.toThrow(/^Could not edit file: missing.txt\. Error code: ENOENT\.$/);
    const result = await run("current line");
    expect(result.content).toContainEqual({ type: "text", text: expect.stringContaining("变更内容:") });
    expect(await fs.readFile(file, "utf8")).toBe("updated line\n");
    await fs.writeFile(file, "duplicate\nduplicate\n");
    await expect(run("duplicate")).rejects.toThrow(/Found 2 occurrences[\s\S]+重新读取目标文件/);
    expect(await fs.readFile(file, "utf8")).toBe("duplicate\nduplicate\n");
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
