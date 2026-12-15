import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { execShell } from "./shell-service";

const { wrap, stop, release } = vi.hoisted(() => ({ wrap: vi.fn(), stop: vi.fn(), release: vi.fn() }));
vi.mock("./sandbox/manager", () => ({ wrapForSandbox: wrap, ensureSandbox: async () => ({ ok: true }) }));
vi.mock("./sandbox/windows-mxc-mode", () => ({ usesWindowsMxc: () => true }));
vi.mock("./sandbox/windows-command", () => ({ stopWindowsCommand: stop }));
vi.mock("./permission/agent-permission-service", () => ({ isSystemMutationCommand: () => false }));
vi.mock("./permission/execution-context", () => ({ createExecutionContext: () => ({}) }));
vi.mock("./process-registry", () => ({ trackChild: vi.fn(), untrackChild: vi.fn() }));
vi.mock("../utils/paths", () => ({ resolveHome: (value: string) => value }));

it("releases a prepared sandbox without launching a command cancelled during setup", async () => {
  const abort = new AbortController();
  const start = vi.fn();
  wrap.mockImplementationOnce(async () => {
    abort.abort();
    return { kind: "managed", start, release };
  });
  const result = await execShell("/project", "echo hello", vi.fn(), vi.fn(), abort.signal);
  expect(result.code).toBeNull();
  expect(start).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it("stops a running project command and releases its sandbox exactly once", async () => {
  const abort = new AbortController();
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
  const dispose = vi.fn();
  wrap.mockResolvedValueOnce({ kind: "managed", start: async () => child, release: dispose });
  const output = vi.fn();
  const result = execShell("/project", "echo hello", output, vi.fn(), abort.signal);
  await vi.waitFor(() => expect(child.listenerCount("close")).toBe(1));
  child.stdout.emit("data", Buffer.from("hello\n"));
  expect(output).toHaveBeenCalledWith("hello");
  abort.abort();
  if (process.platform === "win32") expect(stop).toHaveBeenCalledWith(child);
  child.emit("close", 0);
  expect((await result).code).toBe(-1);
  expect(dispose).toHaveBeenCalledOnce();
});
