import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { benchmarks, defaults, grade } from "../../shared/workbench";
import { Meter, desk, validateBudget } from "./workbench";
import { collectResearch } from "./research";
import { computerRequest } from "./computer-use";
vi.mock("electron", () => ({ app: {} }));
vi.mock("./pi-sdk", () => ({}));

it("scores only exact benchmark prompts and answers", () => {
  for (const b of benchmarks) {
    const task = "[benchmark:" + b.id + "] " + b.task;
    expect(grade(task, b.expected)?.pass).toBe(true);
    expect(grade(task, "wrong")?.pass).toBe(false);
    expect(grade(task + " extra", b.expected)).toBeUndefined();
  }
});
it("limits cumulative consumption, repeated calls and retries", () => {
  expect(() => validateBudget({ ...defaults, minutes: -1 })).toThrow();
  for (const key of ["tokens", "usd", "repeats", "retries"]) {
    const meter = new Meter({ ...defaults, [key]: 1 });
    for (let i = 0; i < 2; i++) {
      meter.charge(1, 0.5);
      meter.retry();
      meter.tool("read", { file: "a" });
    }
    expect(meter.controller.signal.aborted).toBe(true);
    meter.dispose();
  }
});
it("stops on deadline and clears timers", () => {
  vi.useFakeTimers();
  try {
    const meter = new Meter({ ...defaults, minutes: 1 });
    vi.advanceTimersByTime(60000);
    expect(meter.reason).toContain("minutes");
    meter.dispose();
  } finally { vi.useRealTimers(); }
});
it("isolates project history, snapshots revisions and never deletes originals", async () => {
  const home = mkdtempSync(join(tmpdir(), "momentum-desk-"));
  try {
    const source = join(home, "test.md");
    const store = desk("a", home);
    store.budget({ ...defaults, minutes: 1 });
    writeFileSync(source, "one");
    await store.add(source);
    expect((await store.add(source)).files).toHaveLength(1);
    writeFileSync(source, "two");
    const state = await store.add(source);
    expect(state.files[0].version).toBe(2);
    expect(store.preview(state.files[0].id).preview).toContain("- one\n+ two");
    expect(() => desk("b", home).snapshot(state.files[0].id)).toThrow();
    expect(() => store.snapshot("../test.md")).toThrow();
    store.remove(state.files[0].id);
    expect((await store.add(source)).files).toHaveLength(2);
    expect(store.load().budget.minutes).toBe(1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
it("deduplicates citations, reports gaps and rejects unsafe URLs", async () => {
  const data = await collectResearch(["a", "b"], async q => ({ provider: "tavily",
    results: ["https://a.test/?utm_source=" + q, "javascript:void(0)"].map(url => ({ url, title: q, snippet: q })) }));
  expect(data.sources).toHaveLength(1);
  expect(data.rounds[1]).toMatchObject({ citations: [1], needsMoreSources: true });
  await expect(collectResearch(["a", "a"], vi.fn())).rejects.toThrow();
  await expect(collectResearch(["a", "b"], vi.fn(), AbortSignal.abort())).rejects.toThrow();
});
it("requires exact desktop targets and rejects hidden approval text", () => {
  expect(() => computerRequest({ action: "invoke", window: "a" })).toThrow();
  expect(() => computerRequest({ action: "inspect", window: "a\nb" })).toThrow();
  expect(() => computerRequest({ action: "shell", window: "a" })).toThrow();
  expect(computerRequest({ action: "inspect", window: "a", command: "x" })).not.toHaveProperty("command");
});
