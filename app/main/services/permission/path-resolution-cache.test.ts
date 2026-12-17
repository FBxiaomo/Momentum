import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AgentPermissionService } from "./agent-permission-service";

vi.mock("../sandbox/manager", () => ({}));

it("normalizes the same target once per permission decision and resolves it again on the next check", async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "momentum-permission-cache-")));
  const file = path.join(dir, "fixture.txt");
  fs.writeFileSync(file, "fixture");
  const realpath = vi.spyOn(fs.realpathSync, "native");
  try {
    const check = new AgentPermissionService().createCanUseTool("fixture", dir, undefined, {
      mode: "readonly", userGoal: "read fixture", guard() {},
    });
    const options = { signal: new AbortController().signal, toolUseID: "fixture" };
    expect((await check("read", { path: "./fixture.txt", file_path: file }, options)).behavior).toBe("allow");
    expect(realpath.mock.calls.filter(([entry]) => entry === file)).toHaveLength(1);
    expect((await check("read", { path: "./fixture.txt" }, options)).behavior).toBe("allow");
    expect(realpath.mock.calls.filter(([entry]) => entry === file)).toHaveLength(2);
  } finally {
    realpath.mockRestore();
    fs.rmSync(dir, { force: true, recursive: true });
  }
});
