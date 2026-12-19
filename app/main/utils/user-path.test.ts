import { afterEach, expect, it, vi } from "vitest";
import { loadUserEnv, waitForUserEnv } from "./user-path";

const exec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: exec }));
vi.mock("node:fs", () => ({ default: { existsSync: () => false } }));
vi.mock("node:os", () => ({ default: { homedir: () => "/isolated" } }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("异步环境加载共用一次请求，保留数据目录和启动期间写入的变量", async () => {
  const env = { PATH: "/bin", MOMENTUM_HOME: "/temp", PI_CODING_AGENT_DIR: "/agent", OTHER: "before" };
  vi.stubGlobal("process", Object.assign(Object.create(process), { env }));
  Object.defineProperty(process, "platform", { value: "linux" });
  let finish!: (error: null, stdout: string) => void;
  exec.mockImplementation((_shell, _args, _options, callback) => { finish = callback; });
  loadUserEnv();
  loadUserEnv();
  expect(exec).toHaveBeenCalledOnce();
  const ready = vi.fn();
  const done = waitForUserEnv().then(ready);
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  env.OTHER = "new";
  finish(null, "PATH=/tools\nOTHER=old\nMOMENTUM_HOME=/wrong\nPI_CODING_AGENT_DIR=/wrong\nJAVA_HOME=/java");
  await done;
  expect(ready).toHaveBeenCalledOnce();
  expect(env).toEqual({ PATH: "/tools:/bin", MOMENTUM_HOME: "/temp", PI_CODING_AGENT_DIR: "/agent", OTHER: "new", JAVA_HOME: "/java" });
});
