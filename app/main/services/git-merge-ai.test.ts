import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { Api, Model } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { requestScope } from "./request-scheduler";
import { mergeAiModelInfo, proposeMergeText, type MergeAiBackend, type MergeAiConflictSnapshot } from "./git-merge-ai";

const file: MergeAiConflictSnapshot = { path: "app/button.ts", base: "v1\n", ours: "layout\n", theirs: "animation\n", binary: false };
const output = { text: "layout + animation\r\n", summary: "Combined layout and animation.", risks: ["Needs an interaction test."] };
const fake = (reply = fauxAssistantMessage(JSON.stringify(output))) => {
  const completeSimple = vi.fn(async () => reply);
  const backend: MergeAiBackend = { model: { id: "offline-test", provider: "review", baseUrl: "http://example.invalid/v1", maxTokens: 512 } as Model<Api>,
    runtime: { completeSimple }, revision: "revision-a", isCurrent: () => true };
  const check = vi.fn(), read = vi.fn(async () => ({ ...file }));
  const args = { backend, expected: mergeAiModelInfo(backend), path: file.path, read, check, signal: new AbortController().signal, language: "zh-CN" as const };
  return { args, completeSimple, backend, check, read };
};

it("uses the real Pi runtime with an offline provider: one file, no tools, no reasoning exposure, exact CRLF", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "em-merge-ai-fixture-"));
  try {
    const runtime = await ModelRuntime.create({ authPath: path.join(root, "auth.json"), modelsPath: null, allowModelNetwork: false });
    const faux = fauxProvider({ provider: "merge-fixture", models: [{ id: "offline" }], tokensPerSecond: 0 });
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({ allowNetwork: false });
    const receive = vi.fn<FauxResponseFactory>((context, _options, _state, model) => {
      expect(model.id).toBe("offline");
      const system = context.messages[0];
      expect(system?.role === "system" ? system.toolsAdded ?? [] : null).toEqual([]);
      expect(context.messages).toHaveLength(2);
      expect(context.messages[1]).toEqual(expect.objectContaining({ role: "user", content: JSON.stringify({ path: file.path, base: file.base, target: file.ours, source: file.theirs }) }));
      return fauxAssistantMessage([fauxThinking("not for display"), fauxText(JSON.stringify(output))]);
    });
    faux.setResponses([receive]);
    const backend: MergeAiBackend = { model: runtime.getModel("merge-fixture", "offline")!, revision: "isolated", runtime, isCurrent: () => true };
    const { args, read } = fake();
    const result = await proposeMergeText({ ...args, expected: mergeAiModelInfo(backend), backend });
    expect(result).toEqual({ ...output, provider: "merge-fixture", modelId: "offline" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(receive).toHaveBeenCalledTimes(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([
  ["binary", { binary: true }], ["not listed path", { path: "another-file" }],
  ["oversized", { ours: "x".repeat(48 * 1024 + 1) }], ["deleted", { theirs: null }], ["invalid text", { base: "\0" }],
])("refuses %s before sending any model request", async (_name, delta) => {
  const { args, read, completeSimple } = fake();
  read.mockResolvedValue({ ...file, ...(delta as Partial<MergeAiConflictSnapshot>) });
  await expect(proposeMergeText(args)).rejects.toThrow();
  expect(completeSimple).not.toHaveBeenCalled();
});

it("requires the exact model and route that the user confirmed", async () => {
  const { args, backend, completeSimple } = fake();
  backend.revision = "revision-b";
  await expect(proposeMergeText(args)).rejects.toThrow("configured model changed");
  expect(completeSimple).not.toHaveBeenCalled();
});

it("revalidates project, original blobs, and provider after the model returns", async () => {
  const { args, read, check, completeSimple } = fake();
  read.mockResolvedValueOnce({ ...file }).mockResolvedValueOnce({ ...file, theirs: "new" });
  await expect(proposeMergeText(args)).rejects.toThrow("Conflict changed");
  expect(check).toHaveBeenCalledTimes(4);
  expect(completeSimple).toHaveBeenCalledTimes(1);
});

it.each(["not JSON", JSON.stringify({ ...output, args: "shell" }), JSON.stringify({ ...output, text: "<<<<<<< ours\n" })])("refuses malformed output, extra fields, and conflict markers", async wrong => {
  const { args } = fake(fauxAssistantMessage(wrong));
  await expect(proposeMergeText(args)).rejects.toThrow(/proposal/i);
});

it("does not offer a truncated response as a valid suggestion", async () => {
  const { args } = fake(fauxAssistantMessage(JSON.stringify(output), { stopReason: "length" }));
  await expect(proposeMergeText(args)).rejects.toThrow(/incomplete/i);
});

it("aborting while the canonical conflict is loading sends no provider request", async () => {
  const { args, read, completeSimple } = fake();
  const controller = new AbortController();
  read.mockImplementationOnce(async () => { controller.abort(); return file; });
  await expect(proposeMergeText({ ...args, signal: controller.signal })).rejects.toThrow();
  expect(completeSimple).not.toHaveBeenCalled();
});

it("does not disclose provider credentials or URL parameters as model metadata", () => {
  const { backend } = fake();
  const configured = { ...backend.model!, baseUrl: "https://user:secret@domain.invalid/proxy/auth?key=private" };
  const meta = mergeAiModelInfo({ ...backend, model: configured });
  expect(meta?.endpoint).toBe("https://domain.invalid");
  expect(JSON.stringify(meta)).not.toMatch(/secret|private|proxy\/auth/);
});

it("never sends private draft edits and refuses to overwrite a concurrent manual choice", async () => {
  const { args, completeSimple, read } = fake();
  read.mockResolvedValueOnce({ ...file, result: "private draft #1" }).mockResolvedValueOnce({ ...file, result: "private draft #2" });
  await expect(proposeMergeText(args)).rejects.toThrow("Conflict changed");
  expect(completeSimple).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(completeSimple.mock.calls)).not.toContain("private draft");
});

it("rechecks the confirmed route when a queued request reaches transport and disallows automatic retries", async () => {
  const { args, backend, completeSimple, read } = fake();
  completeSimple.mockImplementationOnce(async () => {
    const scope = requestScope.getStore();
    expect(scope?.singleAttempt).toBe(true);
    backend.revision = "changed-while-in-queue";
    scope!.beforeDispatch!();
    throw new Error("must not reach the provider");
  });
  await expect(proposeMergeText(args)).rejects.toThrow("configured model changed");
  expect(read).toHaveBeenCalledTimes(1);
});
