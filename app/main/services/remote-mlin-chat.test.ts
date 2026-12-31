import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { RemoteMlinChat, type MobileChatPeer } from "./remote-mlin-chat";
import { remoteCommandEnvelopeSchema, type RemoteCommandName } from "../../shared/remote-protocol";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

function fixture() {
  let now = 0;
  let peer: MobileChatPeer = { name: "Phone", authorized: false, challenge: randomUUID() };
  const run = vi.fn(async (text: string, valid: () => boolean) => valid() ? text + " OK" : "");
  const confirm = vi.fn(async (name: string) => name === "Phone");
  const chat = new RemoteMlinChat({ devices: {
    mlinChatPeer: (device, conn) => device === "phone" && conn === "c" ? peer : undefined,
    setMlinChatAuthorized: (device, current, authorized) => {
      expect(device).toBe("phone");
      expect(current).toBe(peer);
      peer = { ...peer, authorized };
    },
  },
    run, confirm, now: () => now });
  const call = (command: RemoteCommandName, input = {}, extra = {}) => chat.handle("phone",
    remoteCommandEnvelopeSchema.parse({ version: 1, kind: "command", requestId: randomUUID(),
      sentAt: 1, sequence: 1, connectionId: "c", payload: { command, data: command === "mlin.chat.status"
        ? { scope: "pairing", ...input } : { challenge: peer.challenge, ...input } }, ...extra }));
  return { call, confirm, run, advance: () => { now += 900_001; }, reconnect: () => { peer = { ...peer, challenge: randomUUID() }; } };
}
describe("phone access to Mlin", () => {
  it("requires desktop approval and never accepts project or session routing from the phone", async () => {
    const { call, confirm, run } = fixture();
    expect(await call("mlin.chat.status")).toMatchObject({ authorized: false, scope: "pairing" });
    await expect(call("mlin.chat.status", { scope: undefined })).rejects.toMatchObject({ code: "MLIN_UPDATE_REQUIRED" });
    await expect(call("mlin.chat.authorize", { challenge: undefined })).rejects.toThrow();
    await expect(call("mlin.chat.authorize", { challenge: randomUUID() })).rejects.toThrow();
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
    const { call, run, reconnect, advance, confirm } = fixture();
    await call("mlin.chat.authorize");
    advance();
    const send = { turn: randomUUID(), text: "hello" };
    expect(await call("mlin.chat.send", send)).toMatchObject({ latest: { state: "running" } });
    await vi.waitFor(async () => expect(await call("mlin.chat.status")).toMatchObject({
      latest: { turn: send.turn, state: "completed", reply: "hello OK" },
    }));
    await call("mlin.chat.send", send);
    await expect(call("mlin.chat.send", { ...send, text: " " })).rejects.toThrow();
    await expect(call("mlin.chat.send", { ...send, text: "x".repeat(12001) })).rejects.toThrow();
    for (const extra of [{ permission: "full" }, { model: "other" }, { paths: ["private"] }, { sessionId: "main" }]) {
      await expect(call("mlin.chat.send", { ...send, ...extra })).rejects.toThrow();
    }
    expect(run).toHaveBeenCalledTimes(1);
    reconnect();
    expect(await call("mlin.chat.status")).toEqual({ authorized: true, scope: "pairing", challenge: expect.any(String) });
    await call("mlin.chat.authorize");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![1]()).toBe(false);
  });
  it("discards queued work and late replies on revoke or reconnect, even after a new grant", async () => {
    for (const revoke of [true, false]) {
      const { call, run, advance, reconnect } = fixture();
      const reply = deferred<string>();
      run.mockReturnValueOnce(reply.promise);
      await call("mlin.chat.authorize");
      await call("mlin.chat.send", { turn: randomUUID(), text: "work" });
      await expect(call("mlin.chat.send", { turn: randomUUID(), text: "other" })).rejects.toThrow("上一条");
      if (revoke) {
        await call("mlin.chat.close");
        expect(await call("mlin.chat.status")).toMatchObject({ authorized: false });
        advance();
        await call("mlin.chat.authorize");
      } else reconnect();
      reply.resolve("private");
      await reply.promise;
      expect(run.mock.calls[0]![1]()).toBe(false);
      expect(await call("mlin.chat.status")).toEqual({ authorized: true, challenge: expect.any(String), scope: "pairing" });
    }
  });
  it.each(["replace", "close", "timeout"])("drops delayed approval after %s", async action => {
    const { call, confirm, reconnect, advance } = fixture();
    const result = deferred<boolean>();
    confirm.mockReturnValueOnce(result.promise);
    const pending = call("mlin.chat.authorize");
    if (action === "replace") reconnect();
    if (action === "close") await call("mlin.chat.close");
    if (action === "timeout") advance();
    result.resolve(true);
    await expect(pending).rejects.toThrow();
    expect(await call("mlin.chat.status")).toMatchObject({ authorized: false });
  });
});
