import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentService } from "./agent-service";
import type { Store } from "./store";
import type { SessionCoordinator } from "./session-coordinator";
import type { RemoteUploadInbox } from "./remote-attachment-upload";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import {
  computeRemoteSecret,
  decryptRemoteMessage,
  deriveRemoteKeys,
  encryptRemoteMessage,
  generateRemoteKeyPair,
  pairingCode,
  remoteProof,
} from "./remote-crypto";
import { androidHistoryWireBytes, RemoteTerminalService, unpackPairingPayload, type MobilePairRequest } from "./remote-terminal-service";
import { appEventBus } from "./app-event-bus";
import { RemoteMlinChat } from "./remote-mlin-chat";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
});

function waitForMessage(socket: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("message timeout")), 2_000);
    socket.once("message", (raw) => {
      clearTimeout(timer);
      resolve(JSON.parse(raw.toString()) as Record<string, unknown>);
    });
  });
}

function waitForOpen(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
}

interface PhoneConnection {
  socket: WebSocket;
  keys: ReturnType<typeof deriveRemoteKeys>;
  connectionId: string;
}

/** 扫码配对 + 加密连接（两个用例共用；配对过程的协议断言留在此处，调用方只关心拿到可用连接） */
async function connectPhone(
  service: RemoteTerminalService,
  offer: Awaited<ReturnType<RemoteTerminalService["createPairingOffer"]>>,
  capabilities?: string[],
  deviceId = "phone-1",
): Promise<PhoneConnection & { ack: Record<string, unknown> }> {
  const phone = generateRemoteKeyPair();
  const keys = deriveRemoteKeys(computeRemoteSecret(phone.privateKey, offer.publicKey));
  const pairSocket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
  await waitForOpen(pairSocket);
  const pairRequestPromise = new Promise<MobilePairRequest>((resolve) => service.once("pair-request", resolve));
  pairSocket.send(JSON.stringify({
    type: "mobile-pair-init",
    token: offer.token,
    deviceId,
    deviceName: "Test Phone",
    publicKey: phone.publicKey,
  }));
  const pairRequest = await pairRequestPromise;
  expect(pairRequest.verificationCode).toBe(pairingCode(keys.auth, offer.token));
  const acceptedMessagePromise = waitForMessage(pairSocket);
  expect(service.acceptPair(pairRequest.requestId)).toBe(true);
  const accepted = await acceptedMessagePromise;
  expect(accepted.type).toBe("mobile-pair-accepted");
  pairSocket.close();
  return resumePhone(offer.port, keys, deviceId, capabilities);
}

async function resumePhone(port: number, keys: PhoneConnection["keys"], deviceId: string, capabilities?: string[]) {
  const connectionId = "connection-1";
  const nonce = "nonce-1";
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  await waitForOpen(socket);
  const ackPromise = waitForMessage(socket);
  socket.send(JSON.stringify({
    type: "mobile-hello",
    deviceId,
    connectionId,
    nonce,
    proof: remoteProof(keys.auth, `hello:${deviceId}:${connectionId}:${nonce}`),
    ...(capabilities ? { capabilities } : {}),
  }));
  const ack = await ackPromise;
  expect(ack.type).toBe("mobile-hello-ack");
  return { socket, keys, connectionId, ack };
}

/** 发一条加密命令并解出结果信封（服务端按 connectionId/sequence 校验，两者由此处统一回填） */
async function sendCommand(
  connection: PhoneConnection,
  sequence: number,
  envelope: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const encrypted = encryptRemoteMessage(
    connection.keys.clientToServer,
    "c2s",
    connection.connectionId,
    sequence,
    JSON.stringify({ ...envelope, connectionId: connection.connectionId, sequence }),
  );
  const responsePromise = waitForMessage(connection.socket);
  connection.socket.send(JSON.stringify({ type: "mobile-encrypted", ...encrypted }));
  const response = await responsePromise;
  const plaintext = decryptRemoteMessage(connection.keys.serverToClient, "s2c", connection.connectionId, {
    sequence: Number(response.sequence),
    iv: String(response.iv),
    tag: String(response.tag),
    data: String(response.data),
  });
  expect(plaintext).not.toBeNull();
  return JSON.parse(plaintext!) as Record<string, unknown>;
}

/** 解出下一条服务端事件信封 */
async function receiveEvent(connection: PhoneConnection): Promise<{ kind: string; payload: { channel: string; data: Record<string, unknown> } }> {
  const response = await waitForMessage(connection.socket);
  const plaintext = decryptRemoteMessage(connection.keys.serverToClient, "s2c", connection.connectionId, {
    sequence: Number(response.sequence),
    iv: String(response.iv),
    tag: String(response.tag),
    data: String(response.data),
  });
  expect(plaintext).not.toBeNull();
  return JSON.parse(plaintext!) as { kind: string; payload: { channel: string; data: Record<string, unknown> } };
}

/** 「不应收到」的反向断言：ms 内收不到则 resolve，收到了则 reject */
function receiveNothing(connection: PhoneConnection, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { connection.socket.off("message", onMessage); resolve(); }, ms);
    const onMessage = (): void => { clearTimeout(timer); reject(new Error("收到了不该收到的事件")); };
    connection.socket.on("message", onMessage);
  });
}

describe("Mlin 配对设备授权", () => {
  function fixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mlin-pair-"));
    const pairedFile = path.join(dir, "paired.json");
    const confirm = vi.fn(async (_name: string, _code: string) => true);
    const run = vi.fn(async (text: string, valid: () => boolean) => valid() ? text + " OK" : "");
    let now = 0;
    function start() {
      const service: RemoteTerminalService = new RemoteTerminalService((id, request) => chat.handle(id, request),
        { port: 0, pairedFile });
      const chat = new RemoteMlinChat({ devices: service, confirm, run, now: () => now });
      cleanup.push(() => service.close());
      return service;
    }
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    return { start, confirm, run, pairedFile, advance: () => { now += 900_001; } };
  }

  function client(phone: PhoneConnection) {
    let sequence = 0;
    const call = async (action: string, data: object) => {
      const result = await sendCommand(phone, ++sequence, { version: 1, kind: "command", sentAt: 1,
        requestId: "shared-request-id", payload: { command: "mlin.chat." + action, data } });
      return result.payload as { ok: boolean; data?: { challenge: string; authorized: boolean; latest?: unknown } };
    };
    const status = async (authorized: boolean) => {
      const result = await call("status", { scope: "pairing" });
      expect(result).toMatchObject({ ok: true, data: { scope: "pairing", authorized, challenge: expect.any(String) } });
      return result.data!;
    };
    const grant = async () => {
      const { challenge } = await status(false);
      expect(await call("authorize", { challenge })).toMatchObject({ ok: true, data: { authorized: true } });
      return challenge;
    };
    return { call, status, grant };
  }

  it("同名设备独立授权，换连接和重启只恢复许可，撤销后不再恢复", async () => {
    const { start, confirm, run, pairedFile, advance } = fixture();
    let service = start();
    const pair = (id: string) => service.createPairingOffer("127.0.0.1").then(offer => connectPhone(service, offer, [], id));
    const a = await pair("a");
    const b = await pair("b");
    const first = client(a);
    const other = client(b);
    const challenge = await first.grant();
    expect(confirm).toHaveBeenCalledWith("Test Phone", challenge.slice(0, 6).toUpperCase());
    const text = "private phone turn";
    advance();
    expect(await first.call("send", { challenge, text, turn: randomUUID() })).toMatchObject({ ok: true });
    expect((await first.status(true)).latest).toMatchObject({ reply: text + " OK" });
    expect(fs.readFileSync(pairedFile, "utf8")).not.toContain(text);
    expect(JSON.stringify(service.listDevices())).not.toMatch(/sharedSecret|mlinChatBinding|challenge/);
    expect(service.listDevices().map(d => d.mlinChatAuthorized)).toEqual([true, false]);
    const second = await other.status(false);
    expect(second.latest).toBeUndefined();
    for (const token of [challenge, second.challenge]) {
      expect(await other.call("send", { challenge: token, text, turn: randomUUID() })).toMatchObject({ ok: false });
    }
    expect((await client(await pair("web-a")).call("status", { scope: "pairing" })).ok).toBe(false);
    const again = client(await resumePhone(service.listeningPortNumber(), a.keys, "a"));
    const resumed = await again.status(true);
    expect(resumed.latest).toBeUndefined();
    expect(resumed.challenge).not.toBe(challenge);
    expect(await again.call("send", { challenge, text, turn: randomUUID() })).toMatchObject({ ok: false });
    expect(await again.call("close", { challenge })).toMatchObject({ ok: false });
    expect(run.mock.calls[0]![1]()).toBe(false);
    service.setAccessPolicy({ allowApp: false, allowWeb: true });
    expect(service.mlinChatPeer("a", a.connectionId)).toBeUndefined();
    service.close();
    service = start();
    await service.ensureStarted();
    const restoredPhone = await resumePhone(service.listeningPortNumber(), a.keys, "a");
    const restored = client(restoredPhone);
    const current = await restored.status(true);
    expect(current.latest).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await restored.call("send", { challenge: current.challenge, text, turn: randomUUID() })).toMatchObject({ ok: true });
    const event = receiveEvent(restoredPhone);
    const device = service.listDevices().find(d => d.id === "a")!;
    expect(service.revokeMlinChat("a", device.pairedAt + 1)).toBe(false);
    expect(service.revokeMlinChat("a", device.pairedAt)).toBe(true);
    expect((await event).payload.channel).toBe("mlin.chat.revoked");
    expect(run.mock.calls[1]![1]()).toBe(false);
    expect((await restored.status(false)).latest).toBeUndefined();
    expect(await restored.call("send", { challenge: current.challenge, text, turn: randomUUID() })).toMatchObject({ ok: false });
    service.close();
    service = start();
    await service.ensureStarted();
    await client(await resumePhone(service.listeningPortNumber(), a.keys, "a")).status(false);
  });

  it("手机撤销、离线撤销、同 ID 换绑及解除配对均不可继承旧授权", async () => {
    const { start, advance } = fixture();
    const service = start();
    const pair = async () => connectPhone(service, await service.createPairingOffer("127.0.0.1"));
    const phone = await pair();
    const a = client(phone);
    const challenge = await a.grant();
    expect(await a.call("close", { challenge })).toMatchObject({ ok: true, data: { authorized: false } });
    advance();
    const again = client(await resumePhone(service.listeningPortNumber(), phone.keys, "phone-1"));
    await again.grant();
    service.close();
    const [paired] = service.listDevices();
    expect(paired).toMatchObject({ online: false, mlinChatAuthorized: true });
    expect(service.revokeMlinChat(paired.id, paired.pairedAt)).toBe(true);
    await service.ensureStarted();
    advance();
    await client(await resumePhone(service.listeningPortNumber(), phone.keys, "phone-1")).grant();
    advance();
    const replacement = client(await pair());
    await replacement.grant();
    expect(service.revokeDevice("phone-1")).toBe(true);
    expect(service.listDevices()).toEqual([]);
    await client(await pair()).status(false);
  });

  it("无有效配对证明不能接管已授权设备，复制许可到另一配对也不能恢复授权", async () => {
    const { start, pairedFile, confirm, run } = fixture();
    let service = start();
    const a = await connectPhone(service, await service.createPairingOffer("127.0.0.1"), [], "a");
    const b = await connectPhone(service, await service.createPairingOffer("127.0.0.1"), [], "b");
    const first = client(a);
    await first.grant();
    const socket = new WebSocket(`ws://127.0.0.1:${service.listeningPortNumber()}`);
    await waitForOpen(socket);
    const closed = new Promise<number>(resolve => socket.once("close", resolve));
    socket.send(JSON.stringify({ type: "mobile-hello", deviceId: "a", deviceName: "Test Phone",
      connectionId: a.connectionId, nonce: "test", proof: "invalid" }));
    expect(await closed).toBe(1008);
    await first.status(true);
    service.close();
    const records = JSON.parse(fs.readFileSync(pairedFile, "utf8"));
    records[1].mlinChatBinding = records[0].mlinChatBinding;
    fs.writeFileSync(pairedFile, JSON.stringify(records));
    service = start();
    await service.ensureStarted();
    await client(await resumePhone(service.listeningPortNumber(), b.keys, "b")).status(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("旧配对不会自动获准，保存失败不授予，也不向手机误报撤销成功", async () => {
    const { start, pairedFile, advance } = fixture();
    let service = start();
    const phone = await connectPhone(service, await service.createPairingOffer("127.0.0.1"));
    service.close();
    expect(fs.readFileSync(pairedFile, "utf8")).not.toContain("mlinChatBinding");
    service = start();
    await service.ensureStarted();
    const a = client(await resumePhone(service.listeningPortNumber(), phone.keys, "phone-1"));
    const { challenge } = await a.status(false);
    async function failSave(action: string) {
      const blocked = pairedFile + ".blocked";
      fs.renameSync(pairedFile, blocked);
      fs.mkdirSync(pairedFile);
      try {
        expect(await a.call(action, { challenge })).toMatchObject({ ok: false });
      } finally {
        fs.rmdirSync(pairedFile);
        fs.renameSync(blocked, pairedFile);
      }
    }
    await failSave("authorize");
    advance();
    await a.grant();
    await failSave("close");
    await a.status(true);
  });
});

describe("RemoteTerminalService", () => {
  it("Android 快照预算与现有协议帧逐字节一致，包括转义、多字节文字和 Base64 尾部填充", () => {
    for (const sequence of [1, 103, 100000]) {
      for (const text of ["a", "aa", "aaa", JSON.stringify({ value: "中文引号 \" 与换行\n 😀" })]) {
        const sealed = encryptRemoteMessage(Buffer.alloc(32), "s2c", "local-fixture", sequence, text);
        const actual = Buffer.byteLength(JSON.stringify({ type: "mobile-encrypted", ...sealed }));
        expect(androidHistoryWireBytes(text, sequence)).toBe(actual);
      }
    }
  });

  it("超 32 MiB 的 Android 快照发送可读错误且连接不变，前一页不替换订阅", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-oversize-"));
    const service = new RemoteTerminalService(async (_, command) => {
      if (command.sessionId === "huge") {
        // 单条 UTF-8 恰好 24 MiB，再加结果信封和外层数据已超过中继上限。
        return { messages: [{ type: "assistant", message: { content: "测".repeat(8 * 1024 * 1024) } }] };
      }
      return { messages: [{ uuid: "earlier", message: { content: "原文未截断" } }] };
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const connection = await connectPhone(service, await service.createPairingOffer());
    const snapshot = (sequence: number, sessionId: string, historyBeforeId?: string) =>
      sendCommand(connection, sequence, { version: 1, kind: "command", sentAt: Date.now(), requestId: String(sequence),
        projectId: "p", sessionId, payload: { command: "session.snapshot", data: { view: "android", historyBeforeId } } });
    expect((await snapshot(1, "selected")).payload).toMatchObject({ ok: true });
    expect(await snapshot(2, "huge")).toMatchObject({ sequence: 2,
      payload: { ok: false, error: { code: "HISTORY_TOO_LARGE", message: expect.stringContaining("分段") } } });
    expect(await snapshot(3, "other", "anchor")).toMatchObject({ sequence: 3,
      payload: { ok: true, data: { messages: [{ uuid: "earlier", message: { content: "原文未截断" } }] } } });
    const pending = receiveEvent(connection);
    for (const sessionId of ["other", "huge", "selected"]) {
      service.forwardAppEvent({ channel: "agent:stream", sequence: 5, emittedAt: Date.now(),
        data: { type: "turn_start", projectId: "p", sessionId } });
    }
    expect((await pending).payload.data.sessionId).toBe("selected");
    connection.socket.close();
  });

  it.each(["revoke", "disable", "disconnect"])("分块协商只在 App 中生效，%s 会回收本次连接暂存", async action => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-inbox-"));
    const owner = { deviceId: "phone-1", connectionId: "connection-1", root: dir, projectId: "p", sessionId: "s" };
    let active: RemoteUploadInbox | undefined;
    const service = new RemoteTerminalService(async (_, request, authorized, uploads) => {
      if (!authorized() || !uploads) throw Error("没有可用的暂存");
      active = uploads;
      return uploads.append(owner, request.payload.data);
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const client = await connectPhone(service, await service.createPairingOffer(), ["attachment-chunks"]);
    expect(client.ack.capabilities).toContain("attachment-chunks");
    const uploadId = "5532d03a-36c9-4608-967f-fdd1926138c2";
    const frame = {
      version: 1, kind: "command", projectId: "p", sessionId: "s", sentAt: Date.now(), requestId: "repeated",
      payload: { command: "session.upload.chunk", data: { uploadId, file: 0, offset: 0, data: "QUFB",
        files: [{ name: "a.txt", kind: "doc", mimeType: "text/plain", size: 3 }] } },
    };
    expect((await sendCommand(client, 1, frame)).payload).toMatchObject({ ok: true, data: { complete: true } });
    // 若误用了发送回执缓存，重复请求会跳过序号校验并再次返回成功。
    expect((await sendCommand(client, 2, frame)).payload).toMatchObject({ ok: false, error: { code: "INVALID_UPLOAD" } });
    expect(active).toBeDefined();
    if (action === "revoke") service.revokeDevice("phone-1");
    else if (action === "disable") service.setAccessPolicy({ allowApp: false, allowWeb: true });
    else {
      client.socket.close();
      await vi.waitFor(() => expect(service.listDevices().some(device => device.online)).toBe(false));
    }
    expect(() => active!.take(owner, uploadId)).toThrow();
    client.socket.close();
    const web = await connectPhone(service, await service.createPairingOffer(), ["attachment-chunks"], "web-test");
    expect(web.ack.capabilities).toBeUndefined();
    web.socket.close();
  });

  it.each(["revoke", "disable", "disconnect", "navigate", "release"])("连接或会话变化会取消文件读取：%s", async action => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-file-read-"));
    let active: AbortSignal | undefined;
    const service = new RemoteTerminalService(async (_, command, _authorized, _uploads, download) => {
      if (command.payload.command === "session.file.read") active = download;
      return {};
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const client = await connectPhone(service, await service.createPairingOffer());
    const frame = { version: 1, kind: "command", projectId: "p", sessionId: "s", sentAt: Date.now(), requestId: "file" };
    await sendCommand(client, 1, { ...frame, payload: { command: "session.file.read", data: { id: "file" } } });
    expect(active?.aborted).toBe(false);
    await sendCommand(client, 2, { ...frame, requestId: "same", payload: { command: "session.snapshot" } });
    expect(active?.aborted).toBe(false);
    if (action === "revoke") service.revokeDevice("phone-1");
    else if (action === "disable") service.setAccessPolicy({ allowApp: false, allowWeb: true });
    else if (action === "navigate") await sendCommand(client, 3, { ...frame, requestId: "other", sessionId: "other",
      payload: { command: "session.snapshot" } });
    else if (action === "release") await sendCommand(client, 3, { ...frame, requestId: "release", sessionId: undefined,
      payload: { command: "session.view", data: { releaseSubscription: true } } });
    else client.socket.close();
    await vi.waitFor(() => expect(active?.aborted).toBe(true));
    client.socket.close();
  });

  it("配对连接到会话绑定：同名模型按供应商切换，撤销再配对不能复用旧回执", async () => {
    // 使用实际连接、路由与模型控制器。模型 SDK 和缓存仅保留在测试内存，不访问个人配置。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-settings-"));
    const configs = {
      first: { id: "first", name: "甲", presetId: "custom", model: "q", models: ["q"], apiKey: "test-private-field" },
      second: { id: "second", name: "乙", presetId: "custom", model: "q", models: ["q"], baseUrl: "test-private-url" },
    };
    const settings = { apiProviders: { current: "first", configs } };
    const store = { getSettings: () => settings } as unknown as Store;
    const state = new Map([["session-1", { provider: "first", model: "q" }], ["session-2", { provider: "first", model: "q" }]]);
    const writeCache = vi.fn((id: string, choice: { provider: string; model: string }) => state.set(id, choice));
    vi.doMock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
    vi.doMock("./agent-service", () => ({ getPendingAskSnapshots: () => [], respondAsk: vi.fn() }));
    vi.doMock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
    vi.doMock("./session-cache", () => ({ readCache: (id: string) => state.get(id), writeCache }));
    vi.doMock("./pi-init", () => ({ getModelRuntime: async () => ({
      getModel: (provider: string, id: string) => ({ provider, id }),
    }) }));
    vi.doMock("./native-config", () => ({ getNativeConfig: async () => ({ resolveProviderId: (id: string) => id }) }));
    cleanup.push(() => {
      for (const name of ["electron", "./agent-service", "./ipc-broadcast", "./session-cache", "./pi-init", "./native-config"]) vi.doUnmock(name);
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const { RemoteCommandRouter } = await import("./remote-command-router");
    const { ModelController } = await import("./agent/model-control");
    const models = new ModelController(store, {
      findActiveChat: () => undefined, getActiveChats: () => [], frontActivity() {}, deferRefresh() {}, isPromptActive: () => false,
    });
    const service = {
      getModelThinkingSupport: async () => ["low"], getChatStatus: () => "idle",
      activateSession: async () => "test-chat", setModel: models.setModel.bind(models),
    } as unknown as AgentService;
    const coordinator = { requireSession: async (pid: string, sid: string) => {
      if (pid !== "project" || !state.has(sid)) throw Error("项目或会话不可用");
      return { project: { path: dir }, check: () => { if (!state.has(sid)) throw Error("会话不可用"); } };
    } } as unknown as SessionCoordinator;
    const router = new RemoteCommandRouter(coordinator, service, store);
    const server = new RemoteTerminalService((id, command, live) => router.handle(id, command, live),
      { port: 0, pairedFile: path.join(dir, "paired.json") });
    server.on("error", () => {});
    cleanup.push(() => server.close());
    const phone = await connectPhone(server, await server.createPairingOffer());
    const base = { version: 1, sentAt: Date.now(), kind: "command", projectId: "project", sessionId: "session-1" };
    const result = await sendCommand(phone, 1, { ...base, requestId: "models",
      payload: { command: "capability.models", data: { scope: "configured" } } });
    expect(result.payload).toMatchObject({ ok: true, data: { providers: [{ name: "甲" }, { name: "乙" }] } });
    expect(JSON.stringify(result.payload)).not.toMatch(/test-private|apiKey|baseUrl/);
    const switchRequest = { ...base, requestId: "change", payload: {
      command: "session.setModel", data: { provider: "second", model: "q" },
    } };
    const first = await sendCommand(phone, 2, { ...switchRequest, projectId: "unavailable", requestId: "wrong" });
    expect(first.payload).toMatchObject({ ok: false });
    expect(writeCache).not.toHaveBeenCalled();
    const valid = await sendCommand(phone, 3, switchRequest);
    expect(valid.payload).toMatchObject({ ok: true, data: { provider: "second", model: "q" } });
    expect(state.get("session-1")).toEqual({ provider: "second", model: "q" });
    expect(state.get("session-2")).toEqual({ provider: "first", model: "q" });
    expect(settings.apiProviders.current).toBe("first");
    expect(server.revokeDevice("phone-1")).toBe(true);
    const again = await connectPhone(server, await server.createPairingOffer());
    configs.second.models = [];
    expect((await sendCommand(again, 1, switchRequest)).payload)
      .toMatchObject({ ok: false, error: { code: "UNSUPPORTED_MODEL" } });
    expect(writeCache).toHaveBeenCalledTimes(1);
    again.socket.close();
  });

  it.each(["revoke", "disable"])("invalidates the paired connection's model authorization on %s", async action => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    let live: (() => boolean) | undefined;
    const service = new RemoteTerminalService(async (_id, _command, authorized) => {
      live = authorized;
      return { ok: authorized() };
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const connection = await connectPhone(service, await service.createPairingOffer());
    const result = await sendCommand(connection, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "model-auth",
      payload: { command: "capability.models", data: { scope: "configured" } },
    });
    expect(result.payload).toMatchObject({ ok: true, data: { ok: true } });
    expect(live?.()).toBe(true);
    if (action === "revoke") expect(service.revokeDevice("phone-1")).toBe(true);
    else service.setAccessPolicy({ allowApp: false, allowWeb: true });
    expect(live?.()).toBe(false);
    connection.socket.close();
  });
  it("已授权 Android 设备的实时和快照补帧只携带公开执行类别，文件分块按次重新授权", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-phone-execution-"));
    let chunks = 0;
    const service = new RemoteTerminalService(async (_id, request, authorized) => {
      if (request.payload.command === "session.file.read") {
        if (!authorized()) throw Error("授权已过期");
        return { chunk: ++chunks };
      }
      const eventSequence = appEventBus.currentSequence();
      appEventBus.publish("agent:stream", { sessionId: "selected", type: "tool_progress", toolCallId: "private-call-id",
        toolName: "bash", toolArgs: { command: "private-arguments" } });
      appEventBus.publish("agent:stream", { sessionId: "another", type: "tool_progress", toolCallId: "s2", toolName: "read" });
      appEventBus.publish("agent:stream", { sessionId: "selected", type: "message", partial: true,
        blocks: [{ type: "text", text: "公开文本" }, { type: "thinking", text: "private-thoughts" }] });
      return { eventSequence, messages: [], status: "running", bufferedEvents: [] };
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const phone = await connectPhone(service, await service.createPairingOffer(), ["stream-delta", "android-execution"]);
    expect(phone.ack.capabilities).toEqual(["stream-delta", "android-execution"]);
    const base = { version: 1, sentAt: Date.now(), kind: "command", projectId: "p", sessionId: "selected" };
    const initial = await sendCommand(phone, 1, { ...base, requestId: "snapshot", payload: {
      command: "session.snapshot", data: { view: "android" },
    } });
    expect(initial.payload).toMatchObject({ ok: true, data: {
      execution: { steps: [{ kind: "command", state: "running" }] },
      bufferedEvents: [{ blocks: [{ type: "text", text: "公开文本" }] }],
    } });
    expect(JSON.stringify(initial)).not.toContain("private-");
    const file = { ...base, sessionId: "another", requestId: "chunk", payload: { command: "session.file.read", data: {} } };
    for (const i of [1, 2]) {
      expect((await sendCommand(phone, 1 + i, file)).payload).toMatchObject({ ok: true, data: { chunk: i } });
    }
    const stream = (seq: number, data: Record<string, unknown>) => service.forwardAppEvent({
      sequence: seq, channel: "agent:stream", data: { sessionId: "selected", ...data }, emittedAt: Date.now(),
    });
    const output = receiveEvent(phone);
    stream(4, { sessionId: "another", type: "tool_progress", toolName: "edit", toolCallId: "other" });
    stream(5, { type: "tool_progress", toolName: "bash", toolCallId: "private-call-id", deltaText: "private-delta" });
    service.forwardAppEvent({ sequence: 6, channel: "agent:shell-output",
      data: { sessionId: "selected", output: "private-log" }, emittedAt: Date.now() });
    stream(7, { type: "tool_result", toolCallId: "private-call-id", toolName: "bash", content: "private-result",
      isError: true, durationMs: 125 });
    const event = await output;
    const start = (initial.payload as { data: { execution: { steps: { id: string }[] } } }).data.execution.steps[0]!;
    expect(event.payload.data).toMatchObject({ type: "execution", execution: {
      steps: [{ id: start.id, kind: "command", state: "failed", durationMs: 125 }],
    } });
    expect(JSON.stringify(event)).not.toContain("private-");
    const first = receiveEvent(phone);
    stream(8, { type: "message", partial: true, blocks: [
      { type: "text", text: "公开正文".repeat(50) }, { type: "tool_use", input: { path: "private-file" } },
    ] });
    expect(JSON.stringify(await first)).not.toContain("private-");
    const next = receiveEvent(phone);
    stream(9, { type: "message", partial: true, blocks: [
      { type: "text", text: "公开正文".repeat(50) + "继续" }, { type: "thinking", text: "private-chain" },
    ] });
    const patch = await next;
    expect(patch.payload.data).toMatchObject({ streamDelta: { a: "继续" } });
    expect(JSON.stringify(patch)).not.toContain("private-");
    phone.socket.close();
  });

  it("catches up the Android view with its latest public partial only; raw tool frames stay off the phone", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(async () => {
      const eventSequence = appEventBus.currentSequence();
      appEventBus.publish("agent:stream", { sessionId: "session-1", type: "message", partial:true,
        blocks: [{type:"text",text:"visible"}, {type:"tool_use",input:{raw:"not rendered"}}] });
      return { messages: [], bufferedEvents: [], eventSequence };
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const connection = await connectPhone(service, await service.createPairingOffer());
    const response = await sendCommand(connection, 1, {
      version:1, sentAt:Date.now(), kind:"command", requestId:"native-catchup", projectId:"p", sessionId:"session-1",
      payload:{command:"session.snapshot", data:{view:"android", historyLimit:48}},
    });
    expect(response.payload).toMatchObject({ok:true,data:{bufferedEvents:[{
      type:"message", partial:true, blocks:[{type:"text",text:"visible"}], eventSequence:expect.any(Number),
    }]}});
    expect(JSON.stringify(response.payload)).not.toContain("not rendered");
    connection.socket.close();
  });
  it("快照生成后、订阅生效前的流式帧从事件游标补齐", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(async () => {
      const eventSequence = appEventBus.currentSequence();
      appEventBus.publish("agent:stream", { sessionId: "session-1", type: "message", blocks: [{ type: "text", text: "补帧" }] });
      return { messages: [], bufferedEvents: [], eventSequence };
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    const response = await sendCommand(connection, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "snapshot-catchup",
      projectId: "project-1", sessionId: "session-1", payload: { command: "session.snapshot", data: {} },
    });
    const payload = response.payload as { ok: boolean; data: { bufferedEvents: Array<{ type: string; eventSequence: number }> } };
    expect(payload.ok).toBe(true);
    expect(payload.data.bufferedEvents).toMatchObject([{ type: "message" }]);
    expect(payload.data.bufferedEvents[0]?.eventSequence).toBeGreaterThan(0);
    connection.socket.close();
  });

  it("完成扫码配对、认证和加密命令往返", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const handler = vi.fn(async () => [{ id: "project-1", name: "Demo", status: "development" }]);
    const service = new RemoteTerminalService(handler, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);

    const response = await sendCommand(connection, 1, {
      version: 1,
      sentAt: Date.now(),
      kind: "command",
      requestId: "request-1",
      payload: { command: "project.listOpen", data: {} },
    });
    const payload = response.payload as { ok: boolean; data: Array<{ id: string }> };
    expect(payload.ok).toBe(true);
    expect(payload.data[0].id).toBe("project-1");
    expect(handler).toHaveBeenCalledTimes(1);
    connection.socket.close();
  });

  it("reauthorizes private document requests even when a paired client repeats a request ID", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mlin-remote-"));
    let allowed = true;
    const handler = vi.fn(async () => {
      if (!allowed) throw Error("Grant revoked");
      return [{ path: "report.md", text: "fixture", truncated: false }];
    });
    const service = new RemoteTerminalService(handler, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const connection = await connectPhone(service, await service.createPairingOffer());
    const request = {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "repeat-id", projectId: "demo",
      payload: { command: "mlin.documents.read", data: { paths: ["report.md"] } },
    };
    expect((await sendCommand(connection, 1, request)).payload).toMatchObject({ ok: true });
    allowed = false;
    expect((await sendCommand(connection, 2, request)).payload).toMatchObject({ ok: false, error: { message: "Grant revoked" } });
    expect(handler).toHaveBeenCalledTimes(2);
    connection.socket.close();
  });

  it("上下文用量事件随会话下发（载荷缺 sessionId 会被订阅过滤丢弃）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    // 先发一条带 sessionId 的命令登记会话订阅（对应手机进会话后的首次命令），再推会话事件
    await sendCommand(connection, 1, {
      version: 1,
      sentAt: Date.now(),
      kind: "command",
      requestId: "request-1",
      projectId: "project-1",
      sessionId: "session-1",
      payload: { command: "session.snapshot", data: {} },
    });

    service.forwardAppEvent({
      sequence: 7,
      channel: "agent:context-usage",
      data: { chatId: "chat-1", sessionId: "session-1", percentage: 42, totalTokens: 42, maxTokens: 100 },
      emittedAt: Date.now(),
    });
    const envelope = await receiveEvent(connection);
    expect(envelope.kind).toBe("event");
    expect(envelope.payload.channel).toBe("agent:context-usage");
    expect(envelope.payload.data).toMatchObject({ chatId: "chat-1", sessionId: "session-1", percentage: 42 });
    connection.socket.close();
  });

  it("流式正文只按会话订阅放行：只有项目订阅的手机收不到（避免灌死手机端 JS）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    // 手机在首页拉一次会话列表：命令带 projectId、不带 sessionId → 只登记「项目订阅」
    await sendCommand(connection, 1, {
      version: 1,
      sentAt: Date.now(),
      kind: "command",
      requestId: "request-1",
      projectId: "project-1",
      payload: { command: "session.list", data: { projectId: "project-1" } },
    });

    // 列表类事件仍按项目放行（手机要能跟着刷新列表）
    service.forwardAppEvent({
      sequence: 1,
      channel: "session:list-changed",
      data: { projectId: "project-1" },
      emittedAt: Date.now(),
    });
    expect((await receiveEvent(connection)).payload.channel).toBe("session:list-changed");

    // 流式正文是高频大载荷（每帧全量累计正文）：没打开该会话就不推——否则手机逐帧解密+解析，JS 线程被吃死
    const streamEvent = {
      sequence: 2,
      channel: "agent:stream" as const,
      data: { sessionId: "session-1", projectId: "project-1", type: "turn_start" },
      emittedAt: Date.now(),
    };
    service.forwardAppEvent(streamEvent);
    await expect(receiveNothing(connection, 150)).resolves.toBeUndefined();

    // 打开会话后（带 sessionId 的命令登记会话订阅）才放行
    await sendCommand(connection, 2, {
      version: 1,
      sentAt: Date.now(),
      kind: "command",
      requestId: "request-2",
      projectId: "project-1",
      sessionId: "session-1",
      payload: { command: "session.snapshot", data: {} },
    });
    service.forwardAppEvent({ ...streamEvent, sequence: 3 });
    expect((await receiveEvent(connection)).payload.channel).toBe("agent:stream");
    connection.socket.close();
  });

  it("原生多文件夹摘要不占去重缓存，也不改变当前项目和会话的订阅", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    let title = "original title";
    const handler = vi.fn(async (_device: string, command: { payload: { command: string } }) =>
      command.payload.command === "session.list" ? [{ sessionId: "s", title }] : ({}));
    const service = new RemoteTerminalService(handler, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const phone = await connectPhone(service, offer);
    const base = { version: 1, sentAt: Date.now(), kind: "command" };
    await sendCommand(phone, 1, { ...base, requestId: "snapshot", projectId: "project-1", sessionId: "session-1",
      payload: { command: "session.snapshot", data: {} } });
    const summary = { ...base, requestId: "same-summary-id", projectId: "project-2",
      payload: { command: "session.list", data: { summaryOnly: true } } };
    const first = await sendCommand(phone, 2, summary);
    expect(first.payload).toMatchObject({ ok: true, data: [{ title: "original title" }] });
    title = "newly changed title";
    const repeated = await sendCommand(phone, 3, summary);
    expect(repeated.payload).toMatchObject({ ok: true, data: [{ title: "newly changed title" }] });
    expect(handler).toHaveBeenCalledTimes(3);
    service.forwardAppEvent({ sequence: 1, channel: "session:list-changed", data: { projectId: "project-2" }, emittedAt: Date.now() });
    await expect(receiveNothing(phone, 150)).resolves.toBeUndefined();
    service.forwardAppEvent({ sequence: 2, channel: "session:list-changed", data: { projectId: "project-1" }, emittedAt: Date.now() });
    expect((await receiveEvent(phone)).payload.channel).toBe("session:list-changed");
    service.forwardAppEvent({ sequence: 3, channel: "agent:stream", data: { projectId: "project-1", sessionId: "session-1", type: "turn_start" }, emittedAt: Date.now() });
    expect((await receiveEvent(phone)).payload.channel).toBe("agent:stream");
    phone.socket.close();
  });

  it("切换会话后旧会话不再推送事件", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(async () => ({})), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);

    for (const [sequence, sessionId] of [[1, "session-1"], [2, "session-2"]] as const) {
      await sendCommand(connection, sequence, {
        version: 1, sentAt: Date.now(), kind: "command", requestId: `request-${sequence}`,
        projectId: "project-1", sessionId, payload: { command: "session.snapshot", data: {} },
      });
    }
    const stream = (sessionId: string, sequence: number) => ({
      sequence, channel: "agent:stream", data: { sessionId, type: "turn_start" }, emittedAt: Date.now(),
    });
    service.forwardAppEvent(stream("session-1", 10));
    await expect(receiveNothing(connection, 150)).resolves.toBeUndefined();
    service.forwardAppEvent(stream("session-2", 11));
    expect((await receiveEvent(connection)).payload.data.sessionId).toBe("session-2");
    await sendCommand(connection, 3, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-3",
      projectId: "project-1", payload: { command: "session.list", data: {} },
    });
    service.forwardAppEvent(stream("session-2", 12));
    expect((await receiveEvent(connection)).payload.data.sessionId).toBe("session-2");
    await sendCommand(connection, 4, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-4",
      projectId: "project-2", payload: { command: "session.list", data: {} },
    });
    service.forwardAppEvent(stream("session-2", 13));
    expect((await receiveEvent(connection)).payload.data.sessionId).toBe("session-2");
    await sendCommand(connection, 5, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-5",
      projectId: "project-2", sessionId: "session-3", payload: { command: "session.snapshot", data: {} },
    });
    service.forwardAppEvent(stream("session-2", 14));
    await expect(receiveNothing(connection, 150)).resolves.toBeUndefined();
    await sendCommand(connection, 6, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "draft",
      projectId: "project-2", payload: { command: "session.create" },
    });
    service.forwardAppEvent(stream("session-3", 15));
    await expect(receiveNothing(connection, 150)).resolves.toBeUndefined();
    await sendCommand(connection, 7, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "view-again",
      projectId: "project-2", sessionId: "session-3", payload: { command: "session.snapshot" },
    });
    await sendCommand(connection, 8, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "leave",
      payload: { command: "session.view", data: { viewerId: "android", releaseSubscription: true } },
    });
    service.forwardAppEvent(stream("session-3", 16));
    await expect(receiveNothing(connection, 150)).resolves.toBeUndefined();
    connection.socket.close();
  });

  it("forwardAppEvent 脱敏：shell-count 剥 logPath 且按订阅过滤，delegation-count 不泄露未订阅会话", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    // 登记 session-1 的会话订阅
    await sendCommand(connection, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-1",
      projectId: "project-1", sessionId: "session-1", payload: { command: "session.snapshot", data: {} },
    });

    // shell-count：非对象元素丢弃、未订阅会话剔除、logPath 剥离
    service.forwardAppEvent({
      sequence: 1, channel: "agent:shell-count",
      data: [
        { sessionId: "session-1", id: "s1", logPath: "/Users/me/secret.log" },
        { sessionId: "session-2", id: "s2", logPath: "/Users/me/other.log" },
        "not-an-object",
      ],
      emittedAt: Date.now(),
    });
    const shell = await receiveEvent(connection);
    expect(shell.payload.channel).toBe("agent:shell-count");
    expect(shell.payload.data as unknown).toEqual([{ sessionId: "session-1", id: "s1" }]);
    expect(JSON.stringify(shell.payload.data)).not.toContain("secret.log");

    // delegation-count 仍在转发白名单内：tasks 只含订阅会话、count 按 delegationId 去重
    service.forwardAppEvent({
      sequence: 2, channel: "agent:delegation-count",
      data: { tasks: [
        { sessionId: "session-1", delegationId: "d1", label: "A" },
        { sessionId: "session-1", delegationId: "d1", label: "A2" },
        { sessionId: "session-2", delegationId: "d2", label: "SECRET_OTHER_SESSION" },
      ] },
      emittedAt: Date.now(),
    });
    const delegation = await receiveEvent(connection);
    expect(delegation.payload.channel).toBe("agent:delegation-count");
    const dData = delegation.payload.data as unknown as { count: number; tasks: Array<Record<string, unknown>> };
    expect(dData.count).toBe(1);
    expect(dData.tasks).toEqual([
      { sessionId: "session-1", delegationId: "d1", label: "A" },
      { sessionId: "session-1", delegationId: "d1", label: "A2" },
    ]);
    expect(JSON.stringify(dData)).not.toContain("SECRET_OTHER_SESSION");
    connection.socket.close();
  });

  it("forwardAppEvent 脱敏：delegation-init 剥 prompt、delegation-progress 剥 sessionFile/prompt 且兼容缺失/非对象载荷", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    await sendCommand(connection, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-1",
      projectId: "project-1", sessionId: "session-1", payload: { command: "session.snapshot", data: {} },
    });

    service.forwardAppEvent({
      sequence: 1, channel: "agent:delegation-init",
      data: { sessionId: "session-1", tasks: [{ prompt: "SECRET_PROMPT", id: "t1" }] },
      emittedAt: Date.now(),
    });
    const init = await receiveEvent(connection);
    expect(init.payload.channel).toBe("agent:delegation-init");
    expect((init.payload.data as unknown as { tasks: unknown[] }).tasks).toEqual([{ id: "t1" }]);
    expect(JSON.stringify(init.payload.data)).not.toContain("SECRET_PROMPT");

    service.forwardAppEvent({
      sequence: 2, channel: "agent:delegation-progress",
      data: { sessionId: "session-1", progress: { sessionFile: "/Users/me/secret", prompt: "SECRET_PROMPT", pct: 50 } },
      emittedAt: Date.now(),
    });
    const progress = await receiveEvent(connection);
    expect((progress.payload.data as unknown as { progress: unknown }).progress).toEqual({ pct: 50 });
    expect(JSON.stringify(progress.payload.data)).not.toContain("sessionFile");

    // progress 字段缺失 → 空对象，不抛异常
    service.forwardAppEvent({
      sequence: 3, channel: "agent:delegation-progress",
      data: { sessionId: "session-1" },
      emittedAt: Date.now(),
    });
    const empty = await receiveEvent(connection);
    expect((empty.payload.data as unknown as { progress: unknown }).progress).toEqual({});

    // event.data 非对象：shell-count 原样透传（filteredTaskEvent 仍放行），不崩
    service.forwardAppEvent({
      sequence: 4, channel: "agent:shell-count",
      data: "not-an-object",
      emittedAt: Date.now(),
    });
    const raw = await receiveEvent(connection);
    expect(raw.payload.data as unknown).toBe("not-an-object");
    connection.socket.close();
  });

  it("零连接时畸形 delegation-init 载荷不抛异常（脱敏外提须与原实现执行时机一致）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    // 原实现的脱敏在连接循环体内，零连接时不计算；外提后若无连接门控，解构 null 会抛 TypeError。
    expect(() => service.forwardAppEvent({
      sequence: 1, channel: "agent:delegation-init",
      data: { tasks: [null] },
      emittedAt: Date.now(),
    })).not.toThrow();
  });

  it("关闭通道必须真正释放端口：close 后同端口能被重新占用", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    await service.ensureStarted();
    expect(service.isRunning()).toBe(true);
    const port = service.listeningPortNumber();
    service.close();
    expect(service.isRunning()).toBe(false);

    // 再用同一端口起一个新实例：起得来 = 上一个监听确实释放了（否则 EADDRINUSE）
    const again = new RemoteTerminalService(vi.fn(), { port, pairedFile: path.join(dir, "paired2.json") });
    cleanup.push(() => again.close());
    await again.ensureStarted();
    expect(again.listeningPortNumber()).toBe(port);
  });

  it("同一实例 close 后可以重新 ensureStarted（开关来回切换）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    await service.ensureStarted();
    service.close();
    expect(service.isRunning()).toBe(false);
    await service.ensureStarted();
    expect(service.isRunning()).toBe(true);
    // port:0 每次重新监听会拿到新的临时端口，这里只证明「能再起来」，端口复用由上一个用例证明
    expect(service.listeningPortNumber()).toBeGreaterThan(0);
  });

  it("短码二维码：手机连上来用短码换完整载荷，码里不含公钥", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const offer = await service.createPairingOffer("192.168.1.8");
    // 二维码只带地址/端口/6 位短码——公钥与 token 都不能出现在码里，否则模块数翻倍
    expect(offer.uri).toMatch(/^momentum:\/\/pair\?h=192\.168\.1\.8&p=\d+&c=[A-Z0-9]{6}$/);
    expect(offer.uri.length).toBeLessThan(70);
    expect(offer.uri).not.toContain(offer.publicKey);

    const code = /c=([A-Z0-9]{6})$/.exec(offer.uri)![1];
    const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => socket.close());
    await waitForOpen(socket);
    const reply = waitForMessage(socket);
    socket.send(JSON.stringify({ type: "mobile-pair-lookup", code }));
    const message = await reply;
    expect(message.type).toBe("mobile-pair-offer");
    const payload = unpackPairingPayload(String(message.payload));
    // 载荷是查表这一刻**现场签发**的：地址与端口沿用二维码里的，
    // token/公钥必然是最新那对（最初那份已经用于生成二维码，用户可能隔几分钟才点配对）
    expect(payload.addresses).toEqual(["192.168.1.8"]);
    expect(payload.port).toBe(offer.port);
    expect(payload.pcId).toBe(offer.pcId);
    expect(payload.token).not.toBe(offer.token);
    expect(payload.publicKey).not.toBe(offer.publicKey);
  });

  it("同一短码可反复查表：每次现场签发新 offer（要把「添加到主屏幕」的时间等进去）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const code = /c=([A-Z0-9]{6})$/.exec(offer.uri)![1];

    const tokens = new Set<string>();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
      cleanup.push(() => socket.close());
      await waitForOpen(socket);
      const reply = waitForMessage(socket);
      socket.send(JSON.stringify({ type: "mobile-pair-lookup", code }));
      const message = await reply;
      expect(message.type).toBe("mobile-pair-offer");
      tokens.add(unpackPairingPayload(String(message.payload)).token);
    }
    // 两次都是可用的不同 token：用户先装到主屏、再回来配对，短码不能因为「用过一次」就废
    expect(tokens.size).toBe(2);
  });

  it("短码查表：未知短码回 lookup-failed，且不消耗真实短码", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();

    const bad = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => bad.close());
    await waitForOpen(bad);
    const failed = waitForMessage(bad);
    bad.send(JSON.stringify({ type: "mobile-pair-lookup", code: "ZZZZZZ" }));
    expect((await failed).type).toBe("mobile-pair-lookup-failed");

    // 查表失败不影响真实短码：同一条连接再查一次仍能拿到载荷
    const code = /c=([A-Z0-9]{6})$/.exec(offer.uri)![1];
    const okReply = waitForMessage(bad);
    bad.send(JSON.stringify({ type: "mobile-pair-lookup", code }));
    expect((await okReply).type).toBe("mobile-pair-offer");
  });

  it("短码查表限次：同一连接试错超过 5 次即被断开", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();

    const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => socket.close());
    await waitForOpen(socket);
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));
    for (let i = 0; i < 6; i += 1) {
      socket.send(JSON.stringify({ type: "mobile-pair-lookup", code: "ZZZZZZ" }));
    }
    // 6 位短码不设上限就能被当字典猛试：第 6 次必须直接断开（1008）
    await expect(closed).resolves.toBe(1008);
  });

  it("关掉 App 通道后，已连接的手机立刻被断开（准入不是装饰）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    const closed = new Promise<number>((resolve) => connection.socket.once("close", (code) => resolve(code)));
    service.setAccessPolicy({ allowApp: false, allowWeb: true });
    await expect(closed).resolves.toBe(1008);
  });

  it("浏览器设备在浏览器通道关闭时同样被拒（accessPolicy 按前缀分流）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    // web- 前缀设备由浏览器开关管：允许 app、禁 web，不影响手机 App 连接
    service.setAccessPolicy({ allowApp: true, allowWeb: false });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(connection.socket.readyState).toBe(WebSocket.OPEN);
  });

  it("关闭 App 通道会撤掉待确认的配对请求并断开那条连接", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();

    // 停在「手机已发起、电脑还没点允许」：这条连接未认证，不在 connections 里
    const phone = generateRemoteKeyPair();
    const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => socket.close());
    await waitForOpen(socket);
    const pairRequest = new Promise<MobilePairRequest>((resolve) => service.once("pair-request", resolve));
    socket.send(JSON.stringify({
      type: "mobile-pair-init",
      token: offer.token,
      deviceId: "phone-1",
      deviceName: "Test Phone",
      publicKey: phone.publicKey,
    }));
    await pairRequest;
    expect(service.listPendingPairs()).toHaveLength(1);
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));

    service.setAccessPolicy({ allowApp: false, allowWeb: true });

    // 弹窗必须跟着消失：留着它会让人点「允许」，点了什么也不会发生
    expect(service.listPendingPairs()).toHaveLength(0);
    await expect(closed).resolves.toBe(1008);
  });

  it("App 通道关闭时短码查表不返回配对材料", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const code = /c=([A-Z0-9]{6})$/.exec(offer.uri)![1];
    service.setAccessPolicy({ allowApp: false, allowWeb: true });

    const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => socket.close());
    await waitForOpen(socket);
    const reply = waitForMessage(socket);
    socket.send(JSON.stringify({ type: "mobile-pair-lookup", code }));
    // 端口因浏览器通道还开着所以在听，但 App 通道关着就不该把公钥与 token 发出去
    expect((await reply).type).toBe("mobile-pair-lookup-failed");
  });

  it("两条通道都关时拒绝签发配对材料（否则刷新二维码会偷偷把端口听起来）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    service.setAccessPolicy({ allowApp: false, allowWeb: false });
    expect(service.isRunning()).toBe(false);
    await expect(service.createPairingOffer()).rejects.toThrow();
    expect(service.isRunning()).toBe(false);
  });
});

it("订阅会话后增量编码只发给声明能力的设备；ping/pong 不影响双向加密序号", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-delta2-"));
  const service = new RemoteTerminalService(vi.fn(async () => ({ sessionId: "s", messages: [] })), {
    port: 0, pairedFile: path.join(dir, "paired.json"),
  });
  service.on("error", () => {});
  cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const modern = await connectPhone(service, await service.createPairingOffer(), ["stream-delta", "desktop-heartbeat"], "phone-modern");
  const legacy = await connectPhone(service, await service.createPairingOffer(), undefined, "phone-legacy");
  expect(modern.ack.capabilities).toEqual(["desktop-heartbeat", "stream-delta"]);
  expect(legacy.ack.capabilities).toBeUndefined();

  for (const conn of [modern, legacy]) {
    await sendCommand(conn, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: `sub-${conn.connectionId}-${conn.socket.url}`,
      projectId: "project-1", sessionId: "s1", payload: { command: "session.snapshot", data: {} },
    });
  }

  const makeFrame = (text: string, seq: number) => ({
    sequence: seq, channel: "agent:stream" as const,
    data: { sessionId: "s1", projectId: "project-1", type: "message", partial: true, chatId: "c", runId: "r", timestamp: 1, blocks: [{ type: "text", text }] },
    emittedAt: Date.now(),
  });
  const firstText = "你好，这是一段初始回复正文，用来建立全量基线帧";
  const secondText = "你好，这是一段初始回复正文，用来建立全量基线帧；现在继续追加一段明显更长的增量内容，让增量收益足够覆盖字段开销";

  // 先挂好两端接收监听器再推送：once('message') 若在 await 另一端期间收到本端帧会无人消费而丢弃
  const mFirstP = receiveEvent(modern);
  const lFirstP = receiveEvent(legacy);
  service.forwardAppEvent(makeFrame(firstText, 10));
  expect((await mFirstP).payload.data).toHaveProperty("blocks");
  expect((await lFirstP).payload.data).toHaveProperty("blocks");

  const mSecondP = receiveEvent(modern);
  const lSecondP = receiveEvent(legacy);
  service.forwardAppEvent(makeFrame(secondText, 11));
  const modernSecond = await mSecondP;
  expect(modernSecond.payload.data).toHaveProperty("streamDelta");
  expect(modernSecond.payload.data).not.toHaveProperty("blocks");
  const legacySecond = await lSecondP;
  expect(legacySecond.payload.data).toHaveProperty("blocks");
  expect(legacySecond.payload.data).not.toHaveProperty("streamDelta");

  // 明文 ping → pong（proof 正确），不占双向加密帧序号
  const pongPromise = waitForMessage(modern.socket);
  modern.socket.send(JSON.stringify({ type: "mobile-ping", connectionId: modern.connectionId, nonce: "abc" }));
  const pong = await pongPromise;
  expect(pong.type).toBe("mobile-pong");
  expect(pong.proof).toBe(remoteProof(modern.keys.auth, `pong:${modern.connectionId}:abc`));

  // 若 ping/pong 错占序号，这里 sequence=2 与下一个下行序号都会错位触发 1008
  await sendCommand(modern, 2, {
    version: 1, sentAt: Date.now(), kind: "command", requestId: "after-ping",
    projectId: "project-1", sessionId: "s1", payload: { command: "session.list", data: {} },
  });
  modern.socket.close();
  legacy.socket.close();
});
