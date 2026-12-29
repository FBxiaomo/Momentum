import { afterEach, expect, it, vi } from "vitest";
import type { ExecutionContext } from "../permission/execution-context";
import { ensureSandbox, prepareWindowsSessionSandbox, wrapForSandbox } from "./manager";
import { createExecutionContext } from "../permission/execution-context";

vi.mock("./windows-mxc", () => ({ checkWindowsMxc: async () => ({ ok: false, reason: "missing SDK" }) }));
vi.mock("electron", () => ({ app: { isPackaged: false } }));
// This suite emulates Windows on Linux too. Exercise the real command router
// without downloading or trying to execute a Windows binary on the host.
const prepareNode = vi.hoisted(() => vi.fn(async () => ({ root: "C:\\fixture-node" })));
vi.mock("../windows-node-runtime", () => ({
  cachedNodePaths: () => undefined,
  findSystemNodeExecutable: () => undefined,
  ensureNodeRuntime: prepareNode,
}));

afterEach(() => vi.unstubAllGlobals());

it("routes Windows standard commands to MXC and preserves read-only mode", async () => {
  const win = Object.create(process);
  Object.defineProperty(win, "platform", { value: "win32" });
  vi.stubGlobal("process", win);
  const standard: ExecutionContext = {
    mode: "standard", ownerId: "fixture", workspaceRealPath: "C:\\work",
    runtimeRoot: "C:\\runtime", environment: {}, policyVersion: "2",
  };
  // A staged development toolchain inside this checkout must not mask the on-demand path.
  const reviewed = createExecutionContext(process.cwd(), "auto-review");
  expect(reviewed.mode).toBe("auto-review");
  expect(reviewed.environment.USERPROFILE).toBe(process.env.USERPROFILE);
  expect(reviewed.environment.TEMP).toBe(process.env.TEMP);
  await expect(ensureSandbox(standard.workspaceRealPath, reviewed.mode)).resolves.toEqual({ ok: true });
  await expect(wrapForSandbox("Write-Output test", { context: reviewed, windowsShell: "powershell" }))
    .resolves.toMatchObject({ kind: "argv", argv: expect.arrayContaining([expect.stringMatching(/powershell.exe$/i)]) });
  expect(prepareNode).not.toHaveBeenCalled();
  await expect(wrapForSandbox("npm install demo", { context: reviewed, windowsArgv: ["npm", "install", "demo"] }))
    .resolves.toMatchObject({ kind: "argv", argv: ["npm", "install", "demo"], env: { PATH: expect.stringMatching(/^C:\\fixture-node(;|$)/) } });
  expect(prepareNode).toHaveBeenCalledExactlyOnceWith(expect.anything(), "npm");
  await expect(prepareWindowsSessionSandbox(standard)).resolves.toBeUndefined();
  await expect(ensureSandbox(standard.workspaceRealPath, "standard")).resolves.toMatchObject({ ok: false, reason: "missing SDK" });
  await expect(wrapForSandbox("Write-Output test", { context: standard, windowsShell: "powershell" }))
    .resolves.toMatchObject({ kind: "managed" });
  await expect(ensureSandbox(standard.workspaceRealPath, "readonly")).resolves.toMatchObject({ ok: false });
  await expect(wrapForSandbox("Write-Output test", { context: { ...standard, mode: "full" }, windowsShell: "powershell" }))
    .resolves.toMatchObject({ kind: "argv", argv: expect.arrayContaining([expect.stringMatching(/powershell.exe$/i)]) });
});
