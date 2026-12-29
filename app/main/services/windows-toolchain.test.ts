import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createExecutionContext } from "./permission/execution-context";
import { prepareWindowsMxcPolicy } from "./sandbox/windows-mxc-policy";
import { bundledWindowsToolchain } from "./windows-toolchain";

const fixture = vi.hoisted(() => ({ resources: "", isPackaged: false }));
vi.mock("electron", () => ({ app: fixture }));
vi.mock("../utils/paths", async original => ({
  ...await original<typeof import("../utils/paths")>(), getResourcesDir: () => fixture.resources,
}));

it.skipIf(process.platform !== "win32")("can prepare MCP inside a dev checkout with staged tools, but still protects installed tools", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-tools-"));
  try {
    const workspace = path.join(temp, "checkout");
    fixture.resources = path.join(workspace, "resources");
    const root = path.join(workspace, "temp", "runtime-resources", "windows", process.arch, "toolchain");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "manifest.json"), "{}");
    fs.mkdirSync(path.dirname(path.join(root, "node", "node.exe")), { recursive: true });
    fs.writeFileSync(path.join(root, "node", "node.exe"), "");
    fs.mkdirSync(path.dirname(path.join(root, "git", "cmd", "git.exe")), { recursive: true });
    fs.writeFileSync(path.join(root, "git", "cmd", "git.exe"), "");
    const host = path.join(temp, "host");
    fs.mkdirSync(host);
    // 建立完整的 PATH 安装，并验证预装的系统 Node 不会抢占它的 npx。
    const programs = path.join(temp, "ProgramFiles");
    const fallback = path.join(programs, "nodejs");
    fs.mkdirSync(fallback, { recursive: true });
    fs.writeFileSync(path.join(fallback, "node.exe"), "");
    fs.writeFileSync(path.join(fallback, "npx.cmd"), "@echo off");
    vi.stubEnv("ProgramFiles", programs);
    fs.writeFileSync(path.join(host, "node.exe"), "");
    fs.writeFileSync(path.join(host, "npx.cmd"), "@echo off");
    const context = createExecutionContext(workspace, "standard", { PATH: host }, path.join(temp, "runtimes"));
    expect(bundledWindowsToolchain(host)?.root).toBe(root);
    expect(context.windowsToolchainRoot).toBeUndefined();
    expect(context.environment.PATH).not.toContain(root);
    const prepare = () => prepareWindowsMxcPolicy({ context, cwd: workspace, env: context.environment,
      target: { argv: ["npx", "--yes", "@playwright/mcp@0.0.85", "--headless"] } });
    const policy = prepare();
    expect(policy.environment.NODE_DISABLE_COMPILE_CACHE).toBe("1");
    expect(policy.commandLine.toLowerCase()).toContain(path.join(host, "npx.cmd").toLowerCase());
    expect(policy.readRoots).toContain(fs.realpathSync.native(host));
    expect(policy.readRoots).not.toContain(root);
    fixture.isPackaged = true;
    const resolvedBeforeDownload = bundledWindowsToolchain();
    expect(resolvedBeforeDownload?.root).not.toBe(path.join(fixture.resources, "windows-toolchain"));
    const packagedRoot = path.join(fixture.resources, "windows-toolchain");
    const nodeExe = path.join(packagedRoot, "node", "node.exe");
    const gitExe = path.join(packagedRoot, "git", "cmd", "git.exe");
    fs.mkdirSync(path.dirname(nodeExe), { recursive: true });
    fs.writeFileSync(nodeExe, "");
    fs.mkdirSync(path.dirname(gitExe), { recursive: true });
    fs.writeFileSync(gitExe, "");
    const packaged = bundledWindowsToolchain(context.workspaceRealPath)!;
    context.windowsToolchainRoot = packaged.root;
    context.windowsToolchainRoots = packaged.readRoots;
    expect(prepare).toThrow(/安装资源目录重叠/);
  } finally {
    vi.unstubAllEnvs();
    fixture.isPackaged = false;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "win32")("grants multiple component roots read-only access even outside system drive or user profile filters", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-multi-tools-"));
  try {
    const workspace = path.join(temp, "workspace");
    fs.mkdirSync(workspace);
    const nodeRoot = path.join(temp, "node-comp");
    const gitRoot = path.join(temp, "git-comp");
    fs.mkdirSync(nodeRoot);
    fs.mkdirSync(gitRoot);
    const context = createExecutionContext(workspace, "standard", {}, path.join(temp, "runtimes"));
    context.windowsToolchainRoot = undefined;
    context.windowsToolchainRoots = [nodeRoot, gitRoot, nodeRoot, path.join(temp, "not-installed")];
    const policy = prepareWindowsMxcPolicy({ context, cwd: workspace, env: { ...context.environment, PATH: [path.join(nodeRoot, "bin"), gitRoot, process.env.SystemRoot + "\\System32"].join(";") },
      target: { shell: "powershell", command: "node --version" } });
    expect(policy.readRoots).toContain(fs.realpathSync.native(nodeRoot));
    expect(policy.readRoots).toContain(fs.realpathSync.native(gitRoot));
    expect(policy.readRoots.filter(r => r === fs.realpathSync.native(nodeRoot))).toHaveLength(1);
    expect(policy.readRoots).not.toContain(path.join(fs.realpathSync.native(nodeRoot), "bin"));
    expect(policy.writeRoots).toEqual(expect.not.arrayContaining(policy.readRoots.filter(r => r.startsWith(fs.realpathSync.native(temp)))));

    context.windowsToolchainRoots = [workspace];
    expect(() => prepareWindowsMxcPolicy({ context, cwd: workspace, env: context.environment, target: { shell: "powershell", command: "echo 1" } })).toThrow(/安装资源目录重叠/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
