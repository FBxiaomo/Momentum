import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatDelivery, handleChatFileClick, openChatFileLink } from "./chat-delivery";
import { FileService } from "./file-service";

vi.mock("electron", () => ({ app: { getPath: () => os.tmpdir() } }));
const files = new FileService();
const shell = {
  openPath: vi.fn(async (_file: string) => ""),
  openExternal: vi.fn(async (_url: string): Promise<void> => {}),
  showItemInFolder: vi.fn(),
};
let base: string, root: string;
beforeEach(() => {
  vi.clearAllMocks();
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "delivery-"));
  root = path.join(base, "project");
  fs.mkdirSync(path.join(root, "temp", "drafts"), { recursive: true });
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

it("同一项目文件默认预览，菜单定位时仅选中目标文件", async () => {
  const relative = "temp/drafts/02.html";
  const file = path.resolve(root, relative);
  fs.writeFileSync(file, "test");
  const preview = { kind: "preview", path: file, name: "02.html" };
  expect(await handleChatFileClick(root, relative, files, shell)).toEqual(preview);
  expect(await handleChatFileClick(root, file, files, shell, "open")).toEqual(preview);
  expect(await handleChatFileClick(root, relative, files, shell, "reveal")).toEqual({ kind: "revealed" });
  expect(shell.showItemInFolder).toHaveBeenCalledExactlyOnceWith(file);
  expect(shell.openPath).not.toHaveBeenCalled();
  expect(shell.openExternal).not.toHaveBeenCalled();
});

it.each(["项目内", "项目外"])("%s HTML 菜单只传本地文件 URL，保留文件名特殊字符并重新检查存在性", async scope => {
  const name = "交付 #2 80%.HTM";
  const file = path.join(scope === "项目内" ? root : base, name);
  const candidate = scope === "项目内" ? name : file.replaceAll("\\", "/");
  fs.writeFileSync(file, "test");
  const browser = () => handleChatFileClick(root, candidate, files, shell, "browser");
  expect(await browser()).toEqual({ kind: "opened" });
  const url = new URL(shell.openExternal.mock.calls[0]![0]);
  expect(url.protocol).toBe("file:");
  expect(url.hash).toBe("");
  expect(fileURLToPath(url)).toBe(file);
  expect(await handleChatFileClick(root, candidate, files, shell, "reveal")).toEqual({ kind: "revealed" });
  expect(shell.showItemInFolder).toHaveBeenCalledExactlyOnceWith(file);
  fs.unlinkSync(file);
  expect(await browser()).toEqual({ kind: "error", reason: "missing" });
  expect(shell.openExternal).toHaveBeenCalledOnce();
  expect(shell.openPath).not.toHaveBeenCalled();
});

it("浏览器动作拒绝非网页和非本地路径，系统打开失败时不改用其他应用", async () => {
  for (const file of ["readme.md", "a.html.cmd", "index.html.lnk"]) fs.writeFileSync(path.join(root, file), "test");
  for (const file of ["readme.md", "a.html.cmd", "index.html.lnk", "file:///a.html", "https://example.test/index.html"]) {
    expect(await handleChatFileClick(root, file, files, shell, "browser")).toEqual({ kind: "error", reason: "restricted" });
  }
  expect(shell.openExternal).not.toHaveBeenCalled();
  fs.writeFileSync(path.join(root, "index.html"), "test");
  shell.openExternal.mockRejectedValueOnce(new Error("failed"));
  expect(await handleChatFileClick(root, "index.html", files, shell, "browser")).toEqual({ kind: "error", reason: "openFailed" });
  expect(shell.openPath).not.toHaveBeenCalled();
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
});

it.each(["reveal", "browser"] as const)("%s 复用路径限制，拒绝越界、硬链接、目录链接和受限文件", async action => {
  const outside = path.join(base, "outside.html");
  fs.writeFileSync(outside, "test");
  fs.linkSync(outside, path.join(root, "alias.html"));
  fs.symlinkSync(base, path.join(root, "linked"), "junction");
  fs.writeFileSync(path.join(root, "blocked.html"), "test");
  for (const candidate of ["../outside.html", "alias.html", "linked/blocked.html", "//server/a.html"]) {
    expect(await handleChatFileClick(root, candidate, files, shell, action)).toMatchObject({ reason: "restricted" });
  }
  const denied = { isPathSafe: () => false, readContent: vi.fn() };
  expect(await handleChatFileClick(root, "blocked.html", denied, shell, action)).toMatchObject({ reason: "restricted" });
  expect(denied.readContent).not.toHaveBeenCalled();
  expect(shell.openPath).not.toHaveBeenCalled();
  expect(shell.openExternal).not.toHaveBeenCalled();
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
});

it("opens an external HTML link once on the first click and rechecks every subsequent click", async () => {
  const file = path.join(base, "语音胶囊 index.html");
  fs.writeFileSync(file, "test");
  const click = () => handleChatFileClick(root, file.replaceAll("\\", "/"), files, shell);
  expect(await click()).toEqual({ kind: "opened" });
  expect(shell.openPath).toHaveBeenCalledOnce();
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
  expect(shell.openPath).toHaveBeenCalledWith(file);
  fs.unlinkSync(file);
  expect(await click()).toEqual({ kind: "error", reason: "missing" });
  expect(shell.openPath).toHaveBeenCalledOnce();
});

it("blocks traversal and external aliases and only reveals scripts", async () => {
  const click = (file: string) => handleChatFileClick(root, file, files, shell);
  expect(await click("../outside.html")).toMatchObject({ reason: "restricted" });
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
  const script = path.join(base, "run.cmd");
  fs.writeFileSync(script, "");
  expect(await click(script)).toEqual({ kind: "revealed" });
  expect(shell.showItemInFolder).toHaveBeenCalledWith(script);
  const alias = path.join(base, "alias.html");
  fs.linkSync(script, alias);
  expect(await click(alias)).toMatchObject({ reason: "restricted" });
  expect(shell.openPath).not.toHaveBeenCalled();
});

it.each(["temp/drafts/交付 报告.md", "页面.html", "data.json"])("checks %s again for every action", async file => {
  const absolute = path.resolve(root, file);
  fs.writeFileSync(absolute, "文");
  expect(await chatDelivery(root, absolute, "inspect", files, shell)).toEqual({
    path: absolute, relative: path.normalize(file), name: path.basename(file), size: 3,
  });
  expect(shell.openPath).not.toHaveBeenCalled();
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
  await chatDelivery(root, file, "open", files, shell);
  await chatDelivery(root, file, "reveal", files, shell);
  expect(shell.openPath).toHaveBeenCalledWith(absolute);
  expect(shell.showItemInFolder).toHaveBeenCalledWith(absolute);
  shell.openPath.mockResolvedValueOnce("no association");
  expect(await chatDelivery(root, file, "open", files, shell)).toBeNull();
  fs.unlinkSync(absolute);
  expect(await chatDelivery(root, file, "open", files, shell)).toBeNull();
  expect(shell.openPath).toHaveBeenCalledTimes(2);
});

it("rejects shortcuts, executables, schemes, protected paths, traversal, junction swaps and hardlinks", async () => {
  const outside = path.join(base, "outside.md");
  fs.writeFileSync(outside, "outside");
  fs.linkSync(outside, path.join(root, "alias.md"));
  const folder = path.join(root, "folder");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "outside.md"), "inside");
  expect(await chatDelivery(root, "folder/outside.md", "inspect", files, shell)).toBeTruthy();
  fs.renameSync(folder, folder + "-old");
  fs.symlinkSync(base, folder, "junction");
  for (const name of ["a.md.cmd", "a.exe", "a.lnk", "a.url", "a.ps1", "a.bat", "a.md"]) fs.writeFileSync(path.join(root, name), "");
  const denied = ["a.md.cmd", "a.exe", "a.lnk", "a.url", "a.ps1", "a.bat", "alias.md", "folder/outside.md",
    outside, "../outside.md", "..\\outside.md", "file:///a.md", "javascript:a.md", "https://evil/a.md", "\\\\host\\a.md",
    "\\\\?\\C:\\a.md", "a.exe:stream.md", "NUL.md", "a.md\u0000", "missing.md", "a.md "];
  for (const action of ["inspect", "open", "reveal"] as const) {
    for (const name of denied) expect(await chatDelivery(root, name, action, files, shell), name).toBeNull();
    expect(await chatDelivery(root, "a.md", action, { isPathSafe: () => false }, shell)).toBeNull();
  }
  expect(shell.openPath).not.toHaveBeenCalled();
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
});

it.each(["temp/drafts/entry.ts", "README.md", "Makefile", "image.png"])("previews %s via either relative or absolute path", candidate => {
  const absolute = path.join(root, candidate);
  fs.writeFileSync(absolute, "preview");
  const result = { kind: "preview", path: absolute, name: path.basename(absolute) };
  expect(openChatFileLink(root, candidate, files, shell)).toEqual(result);
  expect(openChatFileLink(root, absolute, files, shell)).toEqual(result);
  expect(shell.openPath).not.toHaveBeenCalled();
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
});

it.each(["xingya.glb", "archive.zip"])("reveals unsupported binary %s and handles a file deleted before clicking again", candidate => {
  const absolute = path.join(root, candidate);
  fs.writeFileSync(absolute, Buffer.from([0, 0xff]));
  expect(openChatFileLink(root, candidate, files, shell)).toEqual({ kind: "revealed" });
  expect(shell.showItemInFolder).toHaveBeenCalledWith(absolute);
  fs.unlinkSync(absolute);
  expect(openChatFileLink(root, candidate, files, shell)).toBeNull();
  expect(shell.showItemInFolder).toHaveBeenCalledOnce();
  expect(shell.openPath).not.toHaveBeenCalled();
});

it("reveals binary content even when the extension is unknown", () => {
  const absolute = path.join(root, "payload.bin");
  fs.writeFileSync(absolute, Buffer.from([0, 0xff]));
  expect(openChatFileLink(root, "payload.bin", files, shell)).toEqual({ kind: "revealed" });
  expect(shell.showItemInFolder).toHaveBeenCalledWith(absolute);
});

it("rejects foreign paths, junctions and hardlinks before reading or revealing an inline file", () => {
  const outside = path.join(base, "outside.glb");
  fs.writeFileSync(outside, Buffer.from([0, 0xff]));
  fs.linkSync(outside, path.join(root, "alias.glb"));
  fs.symlinkSync(base, path.join(root, "linked"), "junction");
  const readContent = vi.spyOn(files, "readContent");
  try {
    for (const candidate of [outside, "../outside.glb", "alias.glb", "linked/outside.glb", "NUL.glb", "a.glb:stream"]) {
      expect(openChatFileLink(root, candidate, files, shell), candidate).toBeNull();
    }
    expect(readContent).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  } finally {
    readContent.mockRestore();
  }
});
