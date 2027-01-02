import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteCommandEnvelope, RemoteCommandName } from "../../shared/remote-protocol";
import type { AgentService } from "./agent-service";
import type { SessionCoordinator } from "./session-coordinator";
import type { Store } from "./store";
import { RemoteUploadInbox, UPLOAD_PART_BYTES, UPLOAD_TOTAL_BYTES } from "./remote-attachment-upload";

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./agent-service", () => ({ getPendingAskSnapshots: () => [], respondAsk: vi.fn() }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));

const owner = { deviceId: "phone", connectionId: "link", projectId: "p", sessionId: "s", root: "/project" };
const example = (size = 3) => ({ name: "attachment.txt", size, mimeType: "text/plain", kind: "doc" });
const first = (size = 3) => ({
  uploadId: randomUUID(), file: 0, offset: 0, files: [example(size)],
  data: Buffer.alloc(Math.min(UPLOAD_PART_BYTES, size), 65).toString("base64"),
});
const boxes: RemoteUploadInbox[] = [];
function setup() {
  const receiver = new RemoteUploadInbox();
  boxes.push(receiver);
  return receiver;
}
afterEach(() => {
  for (const receiver of boxes.splice(0)) receiver.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("已授权连接的大附件暂存", () => {
  it("精确接收 15 MiB，最后一片回执后只允许提交一次", () => {
    const receiver = setup();
    const initial = first(UPLOAD_TOTAL_BYTES);
    for (let offset = 0; offset < UPLOAD_TOTAL_BYTES; offset += UPLOAD_PART_BYTES) {
      const end = offset + UPLOAD_PART_BYTES;
      const input = offset === 0 ? initial : { ...initial, offset, files: undefined };
      expect(receiver.append(owner, input)).toEqual({
        uploadId: initial.uploadId, file: 0, nextOffset: end, complete: end === UPLOAD_TOTAL_BYTES,
      });
    }
    const uploaded = receiver.take(owner, initial.uploadId);
    expect(uploaded[0]?.data.length).toBe(UPLOAD_TOTAL_BYTES / 3 * 4);
    expect(Buffer.from(uploaded[0]!.data, "base64").equals(Buffer.alloc(UPLOAD_TOTAL_BYTES, 65))).toBe(true);
    expect(() => receiver.take(owner, initial.uploadId)).toThrow();
  });

  it("校验文件顺序、片长度、偏移量和规范 Base64，拒绝不完整或重放的片段", () => {
    const receiver = setup();
    const initial = first(UPLOAD_PART_BYTES + 1);
    initial.files.push({ ...example(2), name: "second.txt" });
    expect(receiver.append(owner, initial).complete).toBe(false);
    const second = { uploadId: initial.uploadId, file: 0, offset: UPLOAD_PART_BYTES, data: "Qg==" };
    const final = { uploadId: initial.uploadId, file: 1, offset: 0, data: "Q0M=" };
    expect(() => receiver.take(owner, initial.uploadId)).toThrow();
    for (const item of [initial, final, { ...second, offset: 9 }, { ...second, data: "Qg=" },
      { ...second, data: "Qh==" }, { ...second, data: "AAAA" }]) {
      expect(() => receiver.append(owner, item)).toThrow();
    }
    expect(receiver.append(owner, second).complete).toBe(false);
    expect(() => receiver.append(owner, second)).toThrow();
    expect(receiver.append(owner, final).complete).toBe(true);
    const files = receiver.take(owner, initial.uploadId);
    expect(files.map(item => item.name)).toEqual(["attachment.txt", "second.txt"]);
    expect(files[0]?.data.endsWith("Qg==")).toBe(true);
    expect(files[1]?.data).toBe("Q0M=");
    expect(() => receiver.append(owner, final)).toThrow();
  });

  it("超预算、空文件、过多文件、非法名字和非预期字段都不占用暂存", () => {
    const receiver = setup();
    const initial = first();
    for (const files of [[example(UPLOAD_TOTAL_BYTES), example(1)], [example(0)], Array(11).fill(example()),
      [{ ...example(), name: "" }], [{ ...example(), path: "ignored" }]]) {
      expect(() => receiver.append(owner, { ...initial, files })).toThrow();
      expect(() => receiver.take(owner, initial.uploadId)).toThrow();
    }
    expect(() => receiver.append(owner, { ...initial, data: "*".repeat(524_289) })).toThrow();
  });

  it("设备、连接、项目、实际根路径、会话任一不匹配均不能继续、取消或取走暂存", () => {
    const receiver = setup();
    const initial = first(UPLOAD_PART_BYTES + 1);
    const next = { uploadId: initial.uploadId, file: 0, offset: UPLOAD_PART_BYTES, data: "Qg==" };
    receiver.append(owner, initial);
    const others = [{ ...owner, deviceId: "phone2" }, { ...owner, connectionId: "link2" },
      { ...owner, projectId: "other" }, { ...owner, root: "/other" }, { ...owner, sessionId: undefined }];
    for (const other of others) {
      expect(() => receiver.append(other, next)).toThrow();
      receiver.cancel(other, initial.uploadId);
    }
    receiver.append(owner, next);
    for (const other of others) expect(() => receiver.take(other, initial.uploadId)).toThrow();
    expect(() => setup().take(owner, initial.uploadId)).toThrow();
    receiver.cancel(owner, initial.uploadId);
    expect(() => receiver.take(owner, initial.uploadId)).toThrow();
  });

  it("空闲过期、主动清理、新批次都不能重用之前的片段", () => {
    vi.useFakeTimers();
    const receiver = setup();
    const initial = first();
    receiver.append(owner, initial);
    vi.advanceTimersByTime(60_001);
    expect(() => receiver.take(owner, initial.uploadId)).toThrow();
    receiver.append(owner, initial);
    receiver.clear();
    expect(() => receiver.take(owner, initial.uploadId)).toThrow();
    receiver.append(owner, initial);
    receiver.append(owner, first());
    expect(() => receiver.take(owner, initial.uploadId)).toThrow();
  });

  it("真实命令路由只在有效的最后一次发送落盘，撤销、浏览器和过期会话不能提交", async () => {
    const root = path.join(process.cwd(), "temp/tests", "remote-upload-" + randomUUID());
    mkdirSync(root, { recursive: true });
    vi.stubEnv("MOMENTUM_HOME", root);
    try {
      vi.resetModules();
      const { RemoteCommandRouter } = await import("./remote-command-router");
      const project = { id: "p", path: root };
      const session: { archivedAt?: number } = {};
      const sendMessage = vi.fn(async () => ({ sessionId: "s", chatId: "chat" }));
      let allowed = true;
      const coordinator = { requireProject: () => project, requireSession: vi.fn(async () => ({ project, session, check: vi.fn() })) };
      const router = new RemoteCommandRouter(coordinator as unknown as SessionCoordinator,
        { sendMessage } as unknown as AgentService, { getSettings: () => ({ chatPermissionMode: "standard" }) } as unknown as Store);
      const inbox = setup();
      const initial = first();
      let sequence = 0;
      const send = (command: RemoteCommandName, data: unknown, deviceId = "phone", connectionId = "link") => {
        const envelope: RemoteCommandEnvelope = {
          version: 1, kind: "command", connectionId, sequence: ++sequence, sentAt: Date.now(),
          projectId: "p", sessionId: "s", requestId: randomUUID(), payload: { command, data },
        };
        return router.handle(deviceId, envelope, () => allowed, inbox);
      };
      const commit = { attachmentUploadId: initial.uploadId };
      await expect(send("session.upload.chunk", initial, "web-user")).rejects.toMatchObject({ code: "UNSUPPORTED_UPLOAD" });
      coordinator.requireSession.mockImplementationOnce(async () => { allowed = false; return { project, session, check: vi.fn() }; });
      await expect(send("session.upload.chunk", initial)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
      allowed = true;
      await expect(send("session.send", commit)).rejects.toMatchObject({ code: "INVALID_UPLOAD" });
      await expect(send("session.upload.chunk", initial)).resolves.toMatchObject({ complete: true });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(readdirSync(root)).not.toContain("uploads");
      await expect(send("session.send", commit, "phone", "other")).rejects.toMatchObject({ code: "INVALID_UPLOAD" });
      await expect(send("session.send", { ...commit, attachments: [] })).rejects.toMatchObject({ code: "UNSUPPORTED_UPLOAD" });
      session.archivedAt = 1;
      await expect(send("session.send", commit)).rejects.toMatchObject({ code: "SESSION_ARCHIVED" });
      delete session.archivedAt;
      await expect(send("session.send", commit)).resolves.toMatchObject({ sessionId: "s" });
      await expect(send("session.send", commit)).rejects.toMatchObject({ code: "INVALID_UPLOAD" });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const directory = path.join(root, "uploads");
      const files = readdirSync(directory).filter(name => name.endsWith(".txt"));
      expect(files).toHaveLength(1);
      expect(readFileSync(path.join(directory, files[0]!), "utf8")).toBe("AAA");
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
