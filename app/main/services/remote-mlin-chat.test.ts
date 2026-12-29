import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { RemoteMlinChat } from "./remote-mlin-chat";
import { remoteCommandEnvelopeSchema, type RemoteCommandName } from "../../shared/remote-protocol";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

function fixture() {
  let now = 0;
  let peer = { name: "Phone" };
  const run = vi.fn(async (text: string, valid: () => boolean) => valid() ? text + " OK" : "");
  const confirm = vi.fn(async (name: string) => name === "Phone");
  const chat = new RemoteMlinChat({ peer: (device, conn) => device === "phone" && conn === "c" ? peer : undefined,
    run, confirm, now: () => now });
  const call = (command: RemoteCommandName, data?: unknown, extra = {}) => chat.handle("phone",
    remoteCommandEnvelopeSchema.parse({ version: 1, kind: "command", requestId: randomUUID(),
      sentAt: 1, sequence: 1, connectionId: "c", payload: { command, data }, ...extra }));
  return { call, confirm, run, advance: () => { now += 900_001; }, reconnect: () => { peer = { name: "Phone" }; } };
}
describe("phone access to Mlin", () => {
  it("requires desktop approval and never accepts project or session routing from the phone", async () => {
    const { call, confirm, run } = fixture();
    expect(await call("mlin.chat.status")).toEqual({ authorized: false });
    await expect(call("mlin.chat.send", { text: "x", turn: randomUUID() })).rejects.toThrow();
    await expect(call("mlin.chat.authorize", {}, { projectId: "x" })).rejects.toThrow();
    await expect(call("mlin.chat.authorize", {}, { sessionId: "x" })).rejects.toThrow();
    await expect(call("mlin.chat.authorize", {}, { connectionId: "other" })).rejects.toThrow();
    confirm.mockResolvedValueOnce(false);
    await expect(call("mlin.chat.authorize")).rejects.toThrow();
    await expect(call("mlin.chat.authorize")).rejects.toThrow("稍后");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });
  it("isolates the latest mobile turn and never replays a repeated send", async () => {
    const { call, run, reconnect } = fixture();
    await call("mlin.chat.authorize");
    const send = { turn: randomUUID(), text: "hello" };
    expect(await call("mlin.chat.send", send)).toMatchObject({ latest: { state: "running" } });
    await vi.waitFor(async () => expect(await call("mlin.chat.status")).toMatchObject({
      latest: { turn: send.turn, state: "completed", reply: "hello OK" },
    }));
    await call("mlin.chat.send", send);
    await expect(call("mlin.chat.send", { ...send, text: " " })).rejects.toThrow();
    await expect(call("mlin.chat.send", { ...send, text: "x".repeat(12001) })).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
    reconnect();
    expect(await call("mlin.chat.status")).toEqual({ authorized: false });
    expect(run.mock.calls[0]![1]()).toBe(false);
  });
  it("expires or revokes even when a reply arrives late", async () => {
    for (const revoke of [true, false]) {
      const { call, run, advance } = fixture();
      const reply = deferred<string>();
      run.mockReturnValueOnce(reply.promise);
      await call("mlin.chat.authorize");
      await call("mlin.chat.send", { turn: randomUUID(), text: "work" });
      await expect(call("mlin.chat.send", { turn: randomUUID(), text: "other" })).rejects.toThrow("上一条");
      if (revoke) await call("mlin.chat.close");
      else advance();
      reply.resolve("private");
      await reply.promise;
      expect(run.mock.calls[0]![1]()).toBe(false);
      expect(await call("mlin.chat.status")).toEqual({ authorized: false });
    }
  });
  it("does not deliver a delayed approval to a replaced connection", async () => {
    const { call, confirm, reconnect } = fixture();
    const result = deferred<boolean>();
    confirm.mockReturnValueOnce(result.promise);
    const pending = call("mlin.chat.authorize");
    reconnect();
    result.resolve(true);
    await expect(pending).rejects.toThrow();
    expect(await call("mlin.chat.status")).toEqual({ authorized: false });
  });
});
