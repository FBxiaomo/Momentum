import { expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { auxMaxTokens, dispatchAuxText, fixedAuxBackend, namingBackend } from "./aux-text";

const native = vi.hoisted(() => vi.fn());
vi.mock("./native-config", () => ({ getNativeConfig: native }));

const model = (patch = {}) => ({ id: "chosen", api: "openai-responses", reasoning: false, maxTokens: 16384, ...patch }) as never;

it("推理型模型抬高辅助输出预算并按模型上限封顶", () => {
  expect(auxMaxTokens(model(), 512)).toBe(512);
  expect(auxMaxTokens(model({ reasoning: true }), 512)).toBe(2048);
  expect(auxMaxTokens(model({ reasoning: true, maxTokens: 1024 }), 512)).toBe(1024);
});

it("统一出口关闭思考、保留调用方预算，并在发出前后校验未过期", async () => {
  const { requestScope } = await import("./request-scheduler");
  let dispatched = 0;
  const completeSimple = vi.fn(async () => {
    requestScope.getStore()?.beforeDispatch?.();
    return fauxAssistantMessage("标题");
  });
  const chosen = model();
  const backend = { model: chosen, runtime: { completeSimple }, isCurrent: vi.fn(() => true) };
  const reply = await dispatchAuxText(backend as never, chosen as never, {
    signal: new AbortController().signal,
    context: { systemPrompt: "s", messages: [{ role: "user", content: "u", timestamp: 1 }] },
    maxTokens: 512, priority: 1, onDispatch: () => { dispatched++; },
  });
  expect(reply.content).toBeDefined();
  expect(completeSimple).toHaveBeenCalledWith(chosen, expect.objectContaining({ systemPrompt: "s" }),
    expect.objectContaining({ reasoning: "off", maxTokens: 512 }));
  expect(dispatched).toBe(1);
  expect(backend.isCurrent).toHaveBeenCalledTimes(2);
  expect(backend.isCurrent).toHaveBeenCalledWith(true);
  const stale = { model: chosen, runtime: { completeSimple }, isCurrent: () => false };
  await expect(dispatchAuxText(stale as never, chosen as never, {
    signal: new AbortController().signal, context: { messages: [] }, maxTokens: 64, priority: 1,
  })).rejects.toThrow();
  expect(completeSimple).toHaveBeenCalledTimes(1);
});

it("命名后端：固定辅助模型可用即用，不可用回退会话后端", async () => {
  const fixedModel = model({ id: "aux" });
  const runtime = { getPhysicalModel: vi.fn(() => fixedModel), hasConfiguredAuth: vi.fn(() => true), completeSimple: vi.fn() };
  native.mockResolvedValue({ modelConfigRevision: () => "r", getRuntime: async () => runtime });
  const sessionModel = model({ id: "session" });
  const sessionBackend = { model: sessionModel, runtime: { completeSimple: vi.fn() }, isCurrent: () => true };
  const session = vi.fn(async () => sessionBackend);
  const store = { getSettings: () => ({ composerPredictionModel: { mode: "fixed", target: { provider: "p", model: "aux" } } }) };
  expect((await namingBackend(store as never, "s1", session)).model).toBe(fixedModel);
  expect(session).not.toHaveBeenCalled();
  runtime.hasConfiguredAuth.mockReturnValue(false);
  expect((await namingBackend(store as never, "s1", session)).model).toBe(sessionModel);
  expect(session).toHaveBeenCalledWith("s1");
  expect((await namingBackend({ getSettings: () => ({}) } as never, "s1", session)).model).toBe(sessionModel);
  expect((await fixedAuxBackend(store as never, { provider: "p", model: "aux" })).model).toBeNull();
});
