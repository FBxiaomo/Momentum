import { AGENT_CORE } from "./agent-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentService } from "./agent-service";
import type { Store } from "./store";

import { PERMISSION_RULES_PROMPT } from "./prompt-sections";
import * as piSessions from "./pi-session";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" }, BrowserWindow: { getAllWindows: () => [] } }));


function create(session?: object) {
  const service = new AgentService({ getSettings: () => ({ memory: { enabled: false } }) } as unknown as Store);
  const internals = service as unknown as {
    activeChats: Map<string, unknown>;
    buildSystemPrompt(path: string): string;
  };
  if (session) internals.activeChats.set("chat-health", { chatId: "chat-health", sessionId: "session-health", session, abortController: new AbortController() });
  return { service, internals };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("final prompt assembly", () => {
  it("routes a background worker as a task even with a custom main-role prompt", async () => {
    const { service } = create();
    const execution = service as unknown as {
      getModel(): Promise<unknown>;
      buildExtraTools(): Promise<unknown>;
      promptAndBridge(): Promise<void>;
    };
    vi.spyOn(execution, "getModel").mockResolvedValue({ id: "fixture" });
    vi.spyOn(execution, "buildExtraTools").mockResolvedValue({ tools: [] });
    vi.spyOn(execution, "promptAndBridge").mockResolvedValue();
    const factory = vi.spyOn(piSessions, "createPiSession").mockResolvedValue({ sessionId: "worker" } as never);
    const dispose = vi.spyOn(piSessions, "disposePiSession").mockResolvedValue();
    await service.runWorker("/tmp/health-project", "AUTHORIZED_TASK", {} as never);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    expect(factory).toHaveBeenCalledOnce();
    expect(factory.mock.calls[0][0]).toMatchObject({ deliveryMode: "task", systemPrompt: expect.stringContaining("Momentum") });
  });
  it("keeps the runtime base separate from editable role and thinking language preferences", () => {
    const { internals } = create();
    const prompt = internals.buildSystemPrompt("/tmp/health-project");
    expect(prompt).not.toContain("项目经理 + 架构师");
    expect(prompt).toContain("/tmp/health-project");
    expect(prompt.split(PERMISSION_RULES_PROMPT)).toHaveLength(2);
    expect(prompt).not.toContain(AGENT_CORE);
    expect(prompt).not.toContain("<thinking_language>");
  });
});

describe("bounded stale SDK recovery", () => {
  it("steer returns a recoverable error instead of hanging or queuing into stale busy state", async () => {
    vi.useFakeTimers();
    const never = new Promise<void>(() => {});
    const steer = vi.fn();
    const { service } = create({ isStreaming: true, abort: () => never, waitForIdle: () => never, steer });
    const result = service.steer("session-health", "new message").catch(error => error);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await result).toMatchObject({ message: expect.stringContaining("会话尚未停止") });
    expect(steer).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
