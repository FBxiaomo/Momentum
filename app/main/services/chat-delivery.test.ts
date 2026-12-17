import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatDelivery } from "./chat-delivery";
import { FileService } from "./file-service";

vi.mock("electron", () => ({ app: { getPath: () => os.tmpdir() } }));
const files = new FileService();
const shell = { openPath: vi.fn(async (_file: string) => ""), showItemInFolder: vi.fn() };
let base: string, root: string;
beforeEach(() => {
  vi.clearAllMocks();
  base = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-"));
  root = path.join(base, "project");
  fs.mkdirSync(path.join(root, "temp", "drafts"), { recursive: true });
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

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
