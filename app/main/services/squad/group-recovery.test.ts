import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { AgentToolCall } from "@earendil-works/pi-agent-core";
import { GroupProgress, groupFailureReason } from "./group-recovery";
import { GroupScratch } from "./group-scratch";

it.each([
  ["Request timeout", "timeout"],
  ["HTTP 408", "timeout"],
  ["403 forbidden", "forbidden"],
  ["401 invalid api key SECRET", "authentication"],
  ["429 insufficient_quota", "quota"],
  ["429 quota exceeded for requests per minute", "rate_limit"],
  ["429 monthly usage limit reached", "quota"],
  ["Unexpected upstream status 503", "unavailable"],
  ["404 unknown model", "model_missing"],
  ["ECONNRESET", "network"],
  ["maximum context length exceeded", "context_limit"],
  ["SQUAD_NO_PROGRESS", "no_progress"],
  ["opaque upstream diagnostic SECRET", undefined],
])("returns a safe diagnosis for %s", (message, code) => {
  expect(groupFailureReason(new Error(message!))).toBe(code);
});

it("preserves changed, replaced and unrelated files inside a probe directory during cleanup", async () => {
  const base = await mkdtemp(path.join(tmpdir(), "squad-probes-"));
  try {
    const scratch = new GroupScratch({ workspace: { key: "test", path: base, name: "Test" },
      check() {}, ensure() {} });
    const file = (name: string) => path.join(base, scratch.name, name);
    for (const name of ["altered", "replaced", "original"]) {
      await scratch.write({ path: file(name), content: "temp" }, () => writeFile(file(name), "temp"));
    }
    await writeFile(file("altered"), "user");
    await expect(scratch.write({ path: file("altered"), content: "again" },
      () => writeFile(file("altered"), "again"))).rejects.toThrow("has changed");
    await rename(file("replaced"), file("elsewhere"));
    await writeFile(file("replaced"), "temp");
    await writeFile(file("other"), "other");
    await scratch.cleanup();
    expect(await readFile(file("altered"), "utf8")).toBe("user");
    expect(await readFile(file("replaced"), "utf8")).toBe("temp");
    expect(await readFile(file("other"), "utf8")).toBe("other");
    await expect(readFile(file("original"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

const call = (name: string, args: AgentToolCall["arguments"]): AgentToolCall =>
  ({ type: "toolCall", id: "call", name, arguments: args });

it("allows normal rechecks after edits or user redirection and recognizes changing observations", () => {
  const progress = new GroupProgress();
  const read = call("read", { path: "note" });
  const test = call("bash", { command: "npm test" });
  const one = call("write", { path: "note", content: "one" });
  const two = call("write", { path: "note", content: "two" });
  progress.succeeded(one, "ok");
  progress.succeeded(test, "pass");
  expect(progress.block(one)).toMatch(/already succeeded/);
  expect(progress.block(test)).toMatch(/already succeeded/);
  expect(progress.block(two)).toBeUndefined();
  progress.succeeded(two, "ok");
  expect(progress.block(test)).toBeUndefined();
  expect(progress.block(one)).toBeUndefined();
  for (let i = 0; i < 6; i++) progress.succeeded(read, String(i));
  expect(progress.stalled).toBe(false);
  for (let i = 0; i < 3; i++) progress.succeeded(read, "5");
  expect(progress.stalled).toBe(true);
  progress.redirect();
  expect(progress.stalled).toBe(false);
  expect(progress.block(two)).toMatch(/already succeeded/);
});
