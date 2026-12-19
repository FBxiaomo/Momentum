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
    const host = path.join(temp, "host");
    fs.mkdirSync(host);
    fs.writeFileSync(path.join(host, "npx.cmd"), "@echo off");
    const context = createExecutionContext(workspace, "standard", { PATH: host }, path.join(temp, "runtimes"));
    expect(bundledWindowsToolchain(host)?.root).toBe(root);
    expect(context.windowsToolchainRoot).toBeUndefined();
    expect(context.environment.PATH).not.toContain(root);
    const prepare = () => prepareWindowsMxcPolicy({ context, cwd: workspace, env: context.environment,
      target: { argv: ["npx", "--yes", "@playwright/mcp@0.0.85", "--headless"] } });
    const policy = prepare();
    expect(policy.commandLine.toLowerCase()).toContain(path.join(host, "npx.cmd").toLowerCase());
    expect(policy.readRoots).toContain(fs.realpathSync.native(host));
    expect(policy.readRoots).not.toContain(root);
    fixture.isPackaged = true;
    const packaged = bundledWindowsToolchain(context.workspaceRealPath)!;
    fs.mkdirSync(packaged.root, { recursive: true });
    context.windowsToolchainRoot = packaged.root;
    expect(prepare).toThrow(/安装资源目录重叠/);
  } finally {
    fixture.isPackaged = false;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
