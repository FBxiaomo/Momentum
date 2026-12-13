import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseLaunchDirectory, resolveExistingDirectory } from "./launch-target";

let tmpDir: string;
let projectDir: string;
let spacedDir: string;
let plainFile: string;

beforeEach(() => {
  tmpDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "momentum-launch-")));
  projectDir = path.join(tmpDir, "demo-repo");
  spacedDir = path.join(tmpDir, "my project folder");
  plainFile = path.join(tmpDir, "README.md");
  fs.mkdirSync(projectDir);
  fs.mkdirSync(spacedDir);
  fs.writeFileSync(plainFile, "# demo\n", "utf8");
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("resolveExistingDirectory", () => {
  it("解析绝对路径、相对路径与带空格目录", () => {
    expect(resolveExistingDirectory(projectDir)).toBe(projectDir);
    expect(resolveExistingDirectory("./demo-repo", tmpDir)).toBe(projectDir);
    expect(resolveExistingDirectory(".", projectDir)).toBe(projectDir);
    expect(resolveExistingDirectory(spacedDir)).toBe(spacedDir);
  });

  it("支持 file:// URL 转为本地目录", () => {
    const fileUrl = pathToFileURL(spacedDir).toString();
    expect(resolveExistingDirectory(fileUrl)).toBe(spacedDir);
  });

  it("拒绝普通文件、不存在路径与空字符串", () => {
    expect(resolveExistingDirectory(plainFile)).toBeUndefined();
    expect(resolveExistingDirectory(path.join(tmpDir, "missing-dir"))).toBeUndefined();
    expect(resolveExistingDirectory("   ")).toBeUndefined();
    expect(resolveExistingDirectory("file://[invalid")).toBeUndefined();
  });
});

describe("parseLaunchDirectory", () => {
  it("打包态下解析直接传入的目录参数", () => {
    const result = parseLaunchDirectory(["Momentum.exe", projectDir], { isPackaged: true });
    expect(result).toEqual({ dirPath: projectDir });
  });

  it("打包态下配合 workingDirectory 解析相对路径", () => {
    const result = parseLaunchDirectory(["Momentum", "./demo-repo"], {
      isPackaged: true,
      cwd: tmpDir,
    });
    expect(result).toEqual({ dirPath: projectDir });
  });

  it("自动跳过 Electron / Chromium 标志及其值、macOS -psn_ 与 Squirrel 参数", () => {
    const argv = [
      "Momentum",
      "-psn_0_123456",
      "--user-data-dir",
      tmpDir,
      "--remote-debugging-port=9222",
      "--disable-gpu-shader-disk-cache",
      spacedDir,
    ];
    expect(parseLaunchDirectory(argv, { isPackaged: true })).toEqual({ dirPath: spacedDir });

    expect(
      parseLaunchDirectory(["Momentum.exe", "--squirrel-firstrun"], { isPackaged: true }),
    ).toEqual({});
  });

  it("支持 --open 与 --open= 显式指定目标目录（优先于开发态入口 `.`）", () => {
    expect(
      parseLaunchDirectory(["electron", ".", "--open", projectDir], { isPackaged: false }),
    ).toEqual({ dirPath: projectDir });

    expect(
      parseLaunchDirectory(["electron", ".", `--open=${spacedDir}`], { isPackaged: false }),
    ).toEqual({ dirPath: spacedDir });
  });

  it("开发态跳过入口 `.` 或 `.js` 脚本，提取其后的目录参数", () => {
    expect(parseLaunchDirectory(["electron", "."], { isPackaged: false, cwd: tmpDir })).toEqual({});
    expect(
      parseLaunchDirectory(["electron", ".", "demo-repo"], { isPackaged: false, cwd: tmpDir }),
    ).toEqual({ dirPath: projectDir });
    expect(
      parseLaunchDirectory(["electron", "app/main/dist/main/index.js", spacedDir], {
        isPackaged: false,
      }),
    ).toEqual({ dirPath: spacedDir });
  });

  it("支持 `--` 终止开关解析", () => {
    const dashDir = path.join(tmpDir, "-weird-dir");
    fs.mkdirSync(dashDir);
    expect(
      parseLaunchDirectory(["Momentum", "--", "-weird-dir"], { isPackaged: true, cwd: tmpDir }),
    ).toEqual({ dirPath: dashDir });
  });

  it("传入普通文件或不存在路径时返回 invalidArg 而不误判为有效目录", () => {
    expect(parseLaunchDirectory(["Momentum", plainFile], { isPackaged: true })).toEqual({
      invalidArg: plainFile,
    });
    const missing = path.join(tmpDir, "not-found");
    expect(parseLaunchDirectory(["Momentum", missing], { isPackaged: true })).toEqual({
      invalidArg: missing,
    });
  });
});
