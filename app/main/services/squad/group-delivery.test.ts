import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findGroupFiles, groupFilesFromPaths, resolveGroupFile } from "./group-delivery";
import type { GroupDirectory } from "./group-workspace";

let root: string, project: string, directory: GroupDirectory;
const put = (name: string) => {
  const file = path.resolve(project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "demo");
  return file;
};
beforeEach(() => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(path.join(base, "group-delivery-"));
  project = path.join(root, "project");
  mkdirSync(project);
  vi.stubEnv("MOMENTUM_HOME", path.join(root, "home"));
  directory = { workspace: { name: "Demo", path: project, key: "a".repeat(64) }, ensure: vi.fn(), check: vi.fn() };
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("returns the recent verified HTML in preference to launch scripts and other projects without writing anything", async () => {
  const index = put("海边 场景/index.html");
  put("other/index.html");
  put("海边 场景/run.cmd");
  const files = await findGroupFiles(directory, "把可运行的文件链接发给我",
    ["海边 场景/run.cmd", "入口是 `海边 场景/index.html`。", "other/index.html"]);
  expect(files).toEqual([{ path: "海边 场景/index.html", workspace: directory.workspace.key, previewable: true, bytes: 4 }]);
  expect(await resolveGroupFile(directory, files[0]!)).toEqual({ absolute: index, previewable: true });
  expect(readdirSync(project)).toHaveLength(2);
  expect(directory.ensure).not.toHaveBeenCalled();
});

it("uses a bounded discovery pass and excludes temporary, dependency, private and unrelated files", async () => {
  for (const folder of ["node_modules", "vendor", "_run_check", ".squad-check-demo", ".git", "tokens", "a/b/c/d"]) {
    put(folder + "/index.html");
  }
  put("readme.md");
  expect(await findGroupFiles(directory, "可以直接运行的文件", ["readme.md"])).toEqual([]);
  const file = put("场景/index.html");
  put("场景/help.html");
  expect(await findGroupFiles(directory, "@所有人 发给我", [])).toMatchObject([{ path: "场景/index.html" }]);
  expect(await findGroupFiles(directory, "请给我 index.html", [])).toMatchObject([{ path: "场景/index.html" }]);
  expect(await findGroupFiles(directory, "请给我 missing.pdf", ["场景/index.html"])).toEqual([]);
  expect(await groupFilesFromPaths(directory, [file, "./场景/index.html", "场景\\index.html"])).toHaveLength(1);
  expect(await groupFilesFromPaths(directory, ["_run_check/index.html", ".squad-check-demo/index.html"])).toEqual([]);
  expect(existsSync(path.join(project, "场景/run.cmd"))).toBe(false);
});

it("resolves screenshots, exact requests and recent non-page deliverables without substituting a random entry point", async () => {
  put("site/index.html");
  put("docs/报告.pdf");
  const hints = ["docs/报告.pdf", "site/index.html"];
  expect(await findGroupFiles(directory, "把截图发给我", hints)).toEqual([]);
  expect(await findGroupFiles(directory, "把未生成的.pdf发给我", hints)).toEqual([]);
  expect(await findGroupFiles(directory, "给我报告.pdf的链接", hints)).toMatchObject([{ path: "docs/报告.pdf" }]);
  expect(await findGroupFiles(directory, "把site/index.html路径发给我", [])).toMatchObject([{ path: "site/index.html" }]);
  expect(await findGroupFiles(directory, "发给我", hints)).toMatchObject([{ path: "docs/报告.pdf" }]);
  expect(await findGroupFiles(directory, "直接运行的入口", hints)).toMatchObject([{ path: "site/index.html" }]);
  put("shots/夕阳.png");
  put("shots/noon.jpg");
  expect(await findGroupFiles(directory, "发给我截图", ["shots/夕阳.png", ...hints])).toMatchObject([{ path: "shots/夕阳.png" }]);
  const photos = await findGroupFiles(directory, "screenshots", hints);
  expect(photos.map(file => file.path).sort()).toEqual(["shots/noon.jpg", "shots/夕阳.png"]);
});

it("prefers the named English document, resolves screenshot requests and repeats the most recent card", async () => {
  put("demo/index.html");
  put("docs/report.pdf");
  put("shots/scene 2.png");
  put("shots/scene 1.png");
  const history = ["demo/index.html", "docs/report.pdf", "shots/scene 2.png"];
  expect(await findGroupFiles(directory, "send me report.pdf", history)).toMatchObject([{ path: "docs/report.pdf" }]);
  expect(await findGroupFiles(directory, "Send me the report.pdf.", history)).toMatchObject([{ path: "docs/report.pdf" }]);
  expect(await findGroupFiles(directory, "send me absent.pdf", history)).toEqual([]);
  const shots = await findGroupFiles(directory, "how about send me a screenshot", history);
  expect(shots).toMatchObject([{ path: "shots/scene 2.png" }]);
  const updated = [...shots.map(file => file.path), ...history];
  expect(await findGroupFiles(directory, "再发我", updated)).toEqual(shots);
  expect(await findGroupFiles(directory, "send it again", updated)).toEqual(shots);
  expect(await findGroupFiles(directory, "send me the runnable file", updated)).toMatchObject([{ path: "demo/index.html" }]);
  expect(await findGroupFiles(directory, "send me \"scene 1.png\"", updated)).toMatchObject([{ path: "shots/scene 1.png" }]);
});

it("never treats scripts, shortcuts, commands or files masquerading as previews as openable", async () => {
  const scripts = ["run.cmd", "server.sh", "app.exe", "demo.html.lnk", "install.ps1", "index.js"];
  scripts.forEach(put);
  const files = await groupFilesFromPaths(directory, scripts);
  expect(files).toHaveLength(scripts.length);
  expect(files.every(item => !item.previewable)).toBe(true);
  expect((await resolveGroupFile(directory, { ...files[0]!, previewable: true })).previewable).toBe(false);
  expect(await groupFilesFromPaths(directory, ["../run.cmd", "demo.html:extra", "app.exe.", "aux.html", "https://example.test/x.html"])).toEqual([]);
});

it("rejects links, replaced folders, deleted entries, forged workspace keys and detached projects on click", async () => {
  const outside = put("../outside/index.html");
  linkSync(outside, path.join(project, "hard.html"));
  symlinkSync(path.dirname(outside), path.join(project, "junction"), "junction");
  expect(await groupFilesFromPaths(directory, [outside, "hard.html", "junction/index.html"])).toEqual([]);
  expect(await findGroupFiles(directory, "运行入口", [])).toEqual([]);
  const entry = put("site/index.html");
  const [file] = await groupFilesFromPaths(directory, [entry]);
  await expect(resolveGroupFile(directory, { ...file!, workspace: "b".repeat(64) })).rejects.toThrow("SQUAD_FILE");
  rmSync(entry);
  await expect(resolveGroupFile(directory, file!)).rejects.toThrow("SQUAD_FILE");
  rmSync(path.dirname(entry), { recursive: true });
  symlinkSync(path.dirname(outside), path.dirname(entry), "junction");
  await expect(resolveGroupFile(directory, file!)).rejects.toThrow("SQUAD_FILE");
  directory.check = () => { throw Error("SQUAD_WORKSPACE"); };
  await expect(resolveGroupFile(directory, file!)).rejects.toThrow("SQUAD_WORKSPACE");
});
