import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getSettingsManager } from "./pi-init";
import { Store } from "./store";
import { requestScope } from "./request-scheduler";
import { shouldCompact } from "@earendil-works/pi-coding-agent";

const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

it("applies opt-in compaction to the live model, respects native reserves and reverts to asking", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-compaction-"));
  roots.push(root);
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir);
  const file = path.join(agentDir, "settings.json");
  const contents = JSON.stringify({ compaction: { modelOverrides: { "p/special": { reserveTokens: 30000 } } } });
  fs.writeFileSync(file, contents);
  const store = new Store(root);
  const manager = await getSettingsManager(root, agentDir, store);
  const model = { id: "model", provider: "p", api: "openai-completions", contextWindow: 1000000 };
  expect(manager.getCompactionSettings(model).reserveTokens).toBe(4096);
  store.saveSettings({ ...store.getSettings(), contextThreshold: 25, autoCompactAtThreshold: true });
  expect(new Store(root).getAutoCompactThreshold()).toBe(25);
  const policy = manager.getCompactionSettings(model);
  expect(shouldCompact(249999, model.contextWindow, policy)).toBe(false);
  expect(shouldCompact(250000, model.contextWindow, policy)).toBe(true);
  const smaller = { ...model, contextWindow: 32000 };
  expect(manager.getCompactionSettings(smaller)).toMatchObject({ reserveTokens: 24001, keepRecentTokens: 2666 });
  expect(manager.getCompactionSettings({ ...smaller, id: "special" } as typeof model).reserveTokens).toBe(30000);
  const virtual = { ...model, api: "pi-virtual" };
  expect(manager.getCompactionSettings(virtual).reserveTokens).toBe(4096);
  requestScope.run({ priority: 0, routedModel: { contextWindow: 32000 } }, () => {
    expect(manager.getCompactionSettings(virtual).reserveTokens).toBe(24001);
  });
  store.saveSettings({ ...store.getSettings(), autoCompactAtThreshold: false });
  expect(manager.getCompactionSettings(model).reserveTokens).toBe(4096);
  expect(fs.readFileSync(file, "utf8")).toBe(contents);
});

describe("Pi cache warming compatibility", () => {
  it.each([undefined, "off", "streaming", "idle"] as const)("limits global choice %s without writing settings", async (mode) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-warming-"));
    roots.push(root);
    const agentDir = path.join(root, "agent");
    fs.mkdirSync(agentDir);
    const file = path.join(agentDir, "settings.json");
    const contents = JSON.stringify(mode ? { cacheWarming: mode } : {});
    fs.writeFileSync(file, contents);
    const manager = await getSettingsManager(root, agentDir);
    expect(manager.getCacheWarmingMode()).toBe(mode === "off" ? "off" : "streaming");
    expect(fs.readFileSync(file, "utf8")).toBe(contents);
  });

  it("stops Pi's actual scheduled warmer when a session settles even if global settings say idle", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-warming-"));
    roots.push(root);
    const agentDir = path.join(root, "agent");
    fs.mkdirSync(agentDir);
    const contents = JSON.stringify({ cacheWarming: "idle" });
    fs.writeFileSync(path.join(agentDir, "settings.json"), contents);
    const settings = await getSettingsManager(root, agentDir);
    const file = path.resolve("node_modules/@earendil-works/pi-coding-agent/dist/core/cache-warmer.js");
    const { CacheWarmer } = await import(pathToFileURL(file).href);
    vi.useFakeTimers();
    const streamSimple = vi.fn();
    const warmer = new CacheWarmer({ streamSimple }, { getBranch: () => [{ type: "message", message: { role: "assistant", usage: { input: 1_000_000, cacheRead: 0, cacheWrite: 0 } } }], appendUsage: vi.fn() }, () => settings.getCacheWarmingMode());
    warmer.start({ model: { id: "m", provider: "p", api: "openai-completions", promptCache: { short: 20 }, cost: { input: 10, output: 10, cacheRead: 1, cacheWrite: 10 } }, context: {}, options: {} }, () => true);
    expect(warmer.status.state).toBe("scheduled");
    warmer.onAgentSettled();
    expect(warmer.status).toMatchObject({ state: "inactive", reason: "agent run settled" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(streamSimple).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8")).toBe(contents);
  });
});
