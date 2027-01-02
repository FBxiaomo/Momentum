import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { localTarget, projectSessionFiles, RemoteSessionFiles } from "./remote-session-files";
import { bindDesktopUploads, bindMobileUploads, trackUpload } from "./upload-cache";
import { androidConversation } from "./remote-android-execution";
import { pathToFileURL } from "node:url";
import { RemoteCommandRouter } from "./remote-command-router";
import type { AgentService } from "./agent-service";
import type { SessionCoordinator } from "./session-coordinator";
import type { Store } from "./store";
import type { RemoteCommandEnvelope } from "../../shared/remote-protocol";

const fixture = vi.hoisted(() => {
  const root = process.cwd() + "/temp/tests/remote-session-files-" + crypto.randomUUID();
  vi.stubEnv("MOMENTUM_HOME", root + "/home");
  return { root, read: vi.fn() };
});
vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./session-service", () => ({ getSessionMessages: fixture.read }));
vi.mock("./agent-service", () => ({ getPendingAskSnapshots: () => [], respondAsk: vi.fn() }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));

const root = path.resolve(fixture.root, "project");
const owner = { projectId: "p", sessionId: "s", root };
const device = "app-1";
const alive = () => {};
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7d2iQAAAAASUVORK5CYII=";
type Row = Parameters<typeof projectSessionFiles>[1][number];

function row(content: unknown, type: Row["type"] = "assistant"): Row {
  return { type, session_id: "s", uuid: "turn-1", message: { content }, parent_tool_use_id: null };
}
function attach(file: string, content: string | Buffer) {
  fs.writeFileSync(path.join(root, file), content);
  const entry = row(`[文件](${file})`);
  fixture.read.mockResolvedValue([entry]);
  return projectSessionFiles(owner, [entry])[0].mobileFiles![0].id;
}
function read(id: string) {
  return new RemoteSessionFiles().read(owner, device, "connection-a", { id, offset: 0 }, alive);
}

beforeEach(() => {
  fs.mkdirSync(root, { recursive: true });
  fixture.read.mockReset();
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(fixture.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

describe("当前会话可见的文件", () => {
  it("projects local links, line anchors and references without reading any file", () => {
    const content = [
      "[本地](docs/阅读%20指南.md#L15-L17)", "[路径](<docs/A B.txt:10:2>)", "[注释](docs/未编码 空格.txt)",
      "![图表](assets/a(b).png)", "[附件][r]", "", "[r]: report.pdf", "",
      "`[代码](example.txt)`", "```md", "[代码块](other.md)", "```", "[外部](https://example.org/example.md)",
    ].join("\n");
    const files = projectSessionFiles(owner, [row(content)])[0].mobileFiles!;
    expect(files.map(item => item.name)).toEqual(["阅读 指南.md", "A B.txt", "未编码 空格.txt", "a(b).png", "report.pdf"]);
    expect(files[0].target).toBe("docs/阅读%20指南.md#L15-L17");
    expect(files[3]).toMatchObject({ inline: true, mime: "image/png" });
    expect(fixture.read).not.toHaveBeenCalled();
    for (const item of files) expect(item.id).not.toContain(item.name);
  });
  it("keeps absolute paths in the authorized project usable; does not treat text, user links or tool output as files", async () => {
    const file = path.join(root, "本地 说明.txt");
    fs.writeFileSync(file, "来自电脑");
    const markdown = `[查看](<${file}:12:4>)`;
    const entry = row(markdown);
    fixture.read.mockResolvedValue([entry]);
    const item = projectSessionFiles(owner, [entry])[0].mobileFiles![0];
    expect(item.name).toBe("本地 说明.txt");
    expect(Buffer.from((await read(item.id)).data, "base64").toString()).toBe("来自电脑");
    for (const message of [row(file), row(markdown, "user"), row(markdown, "toolResult")]) {
      expect(projectSessionFiles(owner, [message])[0].mobileFiles).toBeUndefined();
    }
  });
  it("does not forward large image data or file contents in the initial assistant snapshot", async () => {
    const bigger = png.slice(0, 24) + "A".repeat(180_000);
    const entry = row([{ type: "image", data: png, mimeType: "image/png" },
      { type: "image", data: bigger, mimeType: "image/png" }]);
    const projected = projectSessionFiles(owner, [entry])[0];
    expect(projected.message).toEqual({ content: [] });
    expect(projected.mobileFiles?.[0]).toMatchObject({ inline: true, name: "图片-1.png", preview: png });
    expect(projected.mobileFiles?.[1]?.preview).toBeUndefined();
    expect(JSON.stringify(projected)).not.toContain(bigger);
    fixture.read.mockResolvedValue([entry]);
    expect((await read(projected.mobileFiles![0].id)).data).toBe(png);
    expect(projectSessionFiles(owner, [{ ...entry, image_stripped: true }])[0].mobileFiles).toBeUndefined();
  });
  it("does not make personal configuration, alternate streams, network paths, unrelated files or unsupported types available", () => {
    const excluded = [
      "../document.txt", "%2e%2e/elsewhere.md", "https://example.org/page.md", "//desktop/reports/note.txt",
      "secret.json", ".env.local.txt", "tokens.md", "node_modules/x/README.md", "auth.json", "secret.pem",
      "docs/test.txt:stream", "script.exe", ".git/logs/doc.txt", "file:///tmp/file.txt", "a%00b.md",
      path.resolve(fixture.root, "unrelated.txt"),
    ];
    for (const path of excluded) {
      expect(projectSessionFiles(owner, [row(`[x](<${path}>)`)])[0].mobileFiles, path).toBeUndefined();
    }
    expect(localTarget("foo%20bar.md:12:2")).toBe("foo bar.md");
    expect(localTarget("my%23doc.md#L2")).toBe("my#doc.md");
  });
  it("denies stale entries, altered requests, unregistered content, folders and oversized files", async () => {
    const id = attach("valid.md", "内容");
    const service = new RemoteSessionFiles();
    await expect(service.read(owner, device, "conn", { id, offset: 0, path: "valid.md" }, alive)).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    expect(fixture.read).not.toHaveBeenCalled();
    fixture.read.mockResolvedValueOnce([row("[替换](another.md)")]);
    await expect(read(id)).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    fs.mkdirSync(path.join(root, "folder.txt"));
    const folder = row("[目录](folder.txt)");
    fixture.read.mockResolvedValueOnce([folder]);
    await expect(read(projectSessionFiles(owner, [folder])[0].mobileFiles![0].id)).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    await expect(read(attach("allow.txt", "api_key = synthetic-placeholder"))).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    const oversized = attach("too-large.md", "");
    fs.truncateSync(path.join(root, "too-large.md"), 16 * 1024 * 1024);
    await expect(read(oversized)).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
  });
  it("does not follow directory junctions or hard links", async () => {
    const external = path.resolve(fixture.root, "external");
    fs.mkdirSync(external);
    fs.writeFileSync(path.join(external, "text.md"), "本测试目录之外");
    fs.symlinkSync(external, path.join(root, "alias"), "junction");
    fs.linkSync(path.join(external, "text.md"), path.join(root, "copy.md"));
    for (const location of ["alias/text.md", "copy.md"]) {
      const entry = row(`[文档](${location})`);
      fixture.read.mockResolvedValueOnce([entry]);
      await expect(read(projectSessionFiles(owner, [entry])[0].mobileFiles![0].id)).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    }
  });
  it("allows only tracked uploads associated with this conversation", async () => {
    const name = "123-upload.txt";
    const file = path.resolve(fixture.root, "home", "uploads", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "attachment");
    trackUpload(name, 10);
    const entry = row(`[File #1: ${file}]\n整理文档`, "user");
    expect(projectSessionFiles(owner, [entry])[0].mobileFiles).toBeUndefined();
    bindMobileUploads("p", "s", [{ path: file, name: "原始名称.txt" }]);
    const item = projectSessionFiles(owner, [entry])[0].mobileFiles![0];
    expect(item).toMatchObject({ name: "原始名称.txt", attachment: "原始名称.txt" });
    expect(JSON.stringify(item)).not.toContain(path.dirname(file));
    expect(projectSessionFiles({ ...owner, sessionId: "other" }, [{ ...entry, session_id: "other" }])[0].mobileFiles).toBeUndefined();
    fixture.read.mockResolvedValue([entry]);
    expect(Buffer.from((await read(item.id)).data, "base64").toString()).toBe("attachment");
  });
  it("can restore legacy embedded images, compacting only when advertised and omitting upload paths", async () => {
    const image = row([{ type: "image", data: png, mimeType: "image/png" },
      { type: "text", text: "[Image #1: /private-path/old.png]\n历史图片" }], "user");
    const legacy = projectSessionFiles(owner, [image], false)[0];
    expect(legacy.mobileFiles).toBeUndefined();
    expect(JSON.stringify(legacy)).toContain(png);
    expect(JSON.stringify(legacy)).not.toContain("/private-path");
    const current = projectSessionFiles(owner, [image], true)[0];
    expect(current.mobileFiles?.[0]).toMatchObject({ name: "图片-1.png", mime: "image/png", attachment: "图片-1.png", preview: png });
    expect(JSON.stringify(current.message)).not.toContain(png);
    expect(JSON.stringify(current.message)).not.toContain("/private-path");
    fixture.read.mockResolvedValue([image]);
    expect((await read(current.mobileFiles![0].id)).data).toBe(png);
    const dropped = projectSessionFiles(owner, [{ ...image, image_stripped: true }])[0];
    expect(JSON.stringify(dropped)).not.toContain(png);
    const huge = row([{ type: "image", data: png.slice(0, 24) + "A".repeat(150_000) }], "user");
    const reduced = projectSessionFiles(owner, [huge])[0];
    expect(reduced.mobileFiles?.[0]?.preview).toBeUndefined();
    expect(JSON.stringify(reduced).length).toBeLessThan(900);
  });
  it("maps successful generate_image output using the stored tool result, never the input or a client path", async () => {
    const image = path.join(root, "output.png");
    fs.writeFileSync(image, Buffer.from(png, "base64"));
    const generated = { ...row("", "toolResult"), message: {
      toolName: "generate_image", toolCallId: "g1", generatedImagePath: image, isError: false, input: "do-not-expose",
    } };
    const project = androidConversation([generated], false, false, []);
    expect(JSON.stringify(project)).not.toContain(root);
    expect(JSON.stringify(project)).not.toContain("do-not-expose");
    const out = projectSessionFiles(owner, project.visible)[0];
    expect(out.mobileFiles?.[0]).toMatchObject({ name: "output.png", inline: true, mime: "image/png" });
    expect(JSON.stringify(out)).not.toContain("generatedImagePath");
    fixture.read.mockResolvedValue([generated]);
    expect((await read(out.mobileFiles![0].id)).data).toBe(png);
    const failed = { ...generated, message: { ...generated.message, isError: true } };
    expect(androidConversation([failed], false, false, []).visible).toHaveLength(0);
    fixture.read.mockResolvedValue([failed]);
    await expect(read(out.mobileFiles![0].id)).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    const foreign = { ...generated, message: { ...generated.message, generatedImagePath: path.join(fixture.root, "output.png") } };
    fixture.read.mockResolvedValue([foreign]);
    await expect(read(out.mobileFiles![0].id)).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
  });
  it("only a matching desktop window can associate a staged file, and replaced files stop resolving", async () => {
    const name = "777-desktop.md";
    const file = path.resolve(fixture.root, "home", "uploads", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "desktop");
    trackUpload(name, 7, { sender: 5, displayName: "电脑端.md" });
    const marker = `[File #1: ${file}]\n请查看`;
    const entry = row(marker, "user");
    bindDesktopUploads("p", "s", 6, marker);
    expect(projectSessionFiles(owner, [entry])[0].mobileFiles).toBeUndefined();
    bindDesktopUploads("p", "s", 5, marker);
    const verified = projectSessionFiles(owner, [entry])[0];
    expect(verified.mobileFiles![0].name).toBe("电脑端.md");
    expect(JSON.stringify(verified)).not.toContain("777-desktop");
    fixture.read.mockResolvedValue([entry]);
    expect(Buffer.from((await read(verified.mobileFiles![0].id)).data, "base64").toString()).toBe("desktop");
    fs.writeFileSync(file, "replacement");
    await expect(read(verified.mobileFiles![0].id)).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    const manuallyTyped = row(`[File #1: ${path.join(root, "other.txt")}]`, "user");
    expect(projectSessionFiles(owner, [manuallyTyped])[0].mobileFiles).toBeUndefined();
  });
  it("accepts desktop file URLs only inside the authorized root", async () => {
    const file = path.join(root, "说明 文档.txt");
    fs.writeFileSync(file, "文件");
    const entry = row(`[说明](${pathToFileURL(file).href}#L8)`);
    const item = projectSessionFiles(owner, [entry])[0].mobileFiles![0];
    expect(item.name).toBe("说明 文档.txt");
    expect(localTarget("file://server/other-notes.txt")).toBeUndefined();
    fixture.read.mockResolvedValue([entry]);
    expect(Buffer.from((await read(item.id)).data, "base64").toString()).toBe("文件");
  });
  it("uses a consistent bounded transfer, validating the original connection, revision and offset", async () => {
    const bytes = Buffer.from("内容".repeat(110_000));
    const id = attach("many.txt", bytes);
    const files = new RemoteSessionFiles();
    const first = await files.read(owner, device, "c1", { id, offset: 0 }, alive);
    const chunk = Buffer.from(first.data, "base64");
    expect(chunk.length).toBe(384 * 1024);
    const request = { id, offset: chunk.length, revision: first.revision };
    fs.writeFileSync(path.join(root, "many.txt"), "新版");
    const last = await files.read(owner, device, "c1", request, alive);
    expect(Buffer.concat([chunk, Buffer.from(last.data, "base64")]).equals(bytes)).toBe(true);
    expect(fixture.read).toHaveBeenCalledTimes(1);
    await expect(files.read(owner, device, "c1", request, alive)).rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    fs.writeFileSync(path.join(root, "many.txt"), bytes);
    const again = await files.read(owner, device, "c1", { id, offset: 0 }, alive);
    await expect(files.read(owner, device, "c2", { ...request, revision: again.revision }, alive))
      .rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
    let authorized = true;
    const active = await files.read(owner, device, "c1", { id, offset: 0 }, () => { if (!authorized) throw Error("失效"); });
    authorized = false;
    await expect(files.read(owner, device, "c1", { ...request, revision: active.revision }, alive))
      .rejects.toMatchObject({ code: "FILE_UNAVAILABLE" });
  });
  it("router allows only a paired and currently authorized App in the owning non-archived conversation", async () => {
    const id = attach("menu.md", "当前会话");
    const session = { archivedAt: 0 };
    const requireSession = vi.fn(async () => ({ project: { path: root }, session, check: vi.fn() }));
    const router = new RemoteCommandRouter({ requireSession, requireProject: () => ({ path: root }) } as unknown as SessionCoordinator,
      {} as AgentService, {} as Store);
    const command: RemoteCommandEnvelope = {
      version: 1, connectionId: "device-session", sequence: 1, sentAt: Date.now(), kind: "command", requestId: "read",
      projectId: owner.projectId, sessionId: owner.sessionId, payload: { command: "session.file.read", data: { id, offset: 0 } },
    };
    await expect(router.handle("web-one", command, () => true)).rejects.toMatchObject({ code: "UNSUPPORTED_COMMAND" });
    await expect(router.handle(device, command, () => false)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
    expect(requireSession).not.toHaveBeenCalled();
    session.archivedAt = 1;
    await expect(router.handle(device, command, () => true)).rejects.toMatchObject({ code: "SESSION_ARCHIVED" });
    expect(fixture.read).not.toHaveBeenCalled();
    session.archivedAt = 0;
    await expect(router.handle(device, command, () => true)).resolves.toMatchObject({ id, name: "menu.md", offset: 0, size: 12 });
    expect(requireSession).toHaveBeenCalledWith("p", "s", false);
  });
});
