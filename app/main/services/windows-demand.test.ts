import { beforeEach, expect, it, vi } from "vitest";
import path from "node:path";
import type { ExecutionContext } from "./permission/execution-context";
import { requestedWindowsTools, ensureMxcWindowsTools } from "./windows-toolchain";

const tools = vi.hoisted(() => ({ git: vi.fn(), node: vi.fn() }));
vi.mock("electron", () => ({ app: undefined }));
vi.mock("./windows-runtime", () => ({ ensureGitCli: tools.git }));
vi.mock("./windows-node-runtime", () => ({ ensureNodeRuntime: tools.node }));

const context: ExecutionContext = {
  mode: "standard", workspaceRealPath: "workspace", runtimeRoot: "runtime",
  environment: { PATH: "system", CUSTOM: "preserved" }, policyVersion: "2",
};
beforeEach(() => {
  tools.git.mockReset().mockResolvedValue(path.join("git-root", "cmd", "git.exe"));
  tools.node.mockReset().mockResolvedValue({ root: "node-root" });
});

it.each(["Get-ChildItem", "Write-Output 'node; git'", "Get-Command git", "# npm install", "'git'", "python app.py"])(
  "does not provision anything for %s", async command => {
    expect(await ensureMxcWindowsTools(context, undefined, requestedWindowsTools(command))).toBe(context);
    expect(tools.git).not.toHaveBeenCalled();
    expect(tools.node).not.toHaveBeenCalled();
  },
);

it("preserves execution environment and adds only Git cmd for Git CLI", async () => {
  const result = await ensureMxcWindowsTools(context, undefined, requestedWindowsTools("git status | Out-String"));
  expect(result.environment.PATH).toBe(path.join("git-root", "cmd") + ";system");
  expect(result.windowsToolchainRoots).toEqual(["git-root"]);
  expect(result.environment.CUSTOM).toBe("preserved");
  expect(tools.node).not.toHaveBeenCalled();
});

it("uses only the executable of structured MCP commands", async () => {
  const result = await ensureMxcWindowsTools(context, undefined, requestedWindowsTools("git", ["npx.cmd", "git"]));
  expect(result.environment.PATH).toBe("node-root;system");
  expect(tools.node).toHaveBeenCalledWith(expect.anything(), "npx");
  expect(tools.git).not.toHaveBeenCalled();
});

it("recognizes compound commands and ignores quoted arguments", () => {
  expect(requestedWindowsTools("Set-Location src; & 'git.exe' status && npm run build")).toEqual({ git: true, node: "npm" });
  expect(requestedWindowsTools("node -e \"console.log('git')\"")).toEqual({ node: "node" });
});

it("stops on cancellation without starting a download", async () => {
  await expect(ensureMxcWindowsTools(context, AbortSignal.abort(), { node: "npm" })).rejects.toMatchObject({ name: "AbortError" });
  expect(tools.node).not.toHaveBeenCalled();
});
