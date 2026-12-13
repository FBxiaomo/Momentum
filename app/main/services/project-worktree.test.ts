import { it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createProjectWorktree } from "./project-worktree";

it("creates a separate Git branch from HEAD and retains dirty files in the original", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-worktree-"));
  const cwd = path.join(base, "sample repo");
  fs.mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, windowsHide:true, encoding:"utf8" }).trim();
  try {
    git("init","-q");
    await expect(createProjectWorktree(cwd)).rejects.toThrow();
    fs.writeFileSync(path.join(cwd,"a"),"base");
    git("add","a");
    git("-c","user.name=Fixture","-c","user.email=local@example.invalid","-c","commit.gpgsign=false","commit","-qm","base");
    fs.writeFileSync(path.join(cwd,"a"),"user edit");
    const { directory, branch } = await createProjectWorktree(cwd);
    expect(git("-C",directory,"branch","--show-current")).toBe(branch);
    expect(fs.readFileSync(path.join(directory,"a"),"utf8")).toBe("base");
    expect(fs.readFileSync(path.join(cwd,"a"),"utf8")).toBe("user edit");
  } finally { fs.rmSync(base,{recursive:true,force:true,maxRetries:3}); }
});
