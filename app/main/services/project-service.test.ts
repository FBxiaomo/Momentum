/**
 * project-service 单测 —— 打开项目弹窗的「最近打开」排序。
 *
 * 隔离方式：Store 传入临时目录作 baseDir（projects.json / em-settings.json 都落在那里），
 * 不碰用户真实的 ~/.momentum。electron 只用到 shell（delete 路径），本文件用不到但需存在。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs, { watch as watchDirectory } from "node:fs";
import {EventEmitter} from "node:events";
import type {BrowserWindow} from "electron";
import {app, shell} from "electron";
import {setWindowActiveChat, watchProjectWindow} from "./window-manager";
import {closeRunJsonWatchers, ensureRunJsonWatch} from "./process-service";
import {t} from "./ui-language";
// 静态导入：与 ProjectService 拿到的是同一个 pi-session-dir 模块实例（动态 import 在 resetModules 之后
// 会拿到新实例，预热状态不共享），删除用例需要它已就绪才能拿到真实的会话目录。
import {getPiSessionDir, primeSessionManagerClass} from "./pi-session-dir";
import os from "node:os";
import path from "node:path";

vi.mock("electron", () => ({
  app: { getAppPath: vi.fn(() => path.join(process.cwd(), "app")) },
  BrowserWindow: {},
  shell: { trashItem: vi.fn() },
}));
vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, watch: vi.fn(actual.watch) };
});

import { Store } from "./store";
import { ProjectService } from "./project-service";

const SDK_IMPORT_TIMEOUT_MS = 120_000;

let tmpDir: string;
let store: Store;
let svc: ProjectService;

function journal(cwd: string, id = "g01-session"): string {
  return JSON.stringify({ type: "session", id, version: 3, timestamp: "2027-01-01T00:00:00.000Z", cwd }) + "\n";
}

function rec(id: string, lastOpenedAt?: string): Record<string, unknown> {
  return {
    id,
    name: id,
    path: path.join(tmpDir, id),
    createdAt: "2026-01-01T00:00:00.000Z",
    ...(lastOpenedAt === undefined ? {} : { lastOpenedAt }),
    status: "setup",
    description: "",
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "em-project-svc-"));
  store = new Store(tmpDir);
  svc = new ProjectService(store, tmpDir);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  vi.useRealTimers();
});

it("remote access uses the visible project list and rechecks the directory", () => {
  store.saveSettings({ ...store.getSettings(), defaultProjectDir: tmpDir });
  const hidden = rec("workspace");
  const visible = rec("visible");
  fs.mkdirSync(path.join(tmpDir, "workspace"));
  fs.mkdirSync(path.join(tmpDir, "visible"));
  store.saveProjects([hidden, visible] as never);
  expect(svc.getListed("workspace")).toBeUndefined();
  expect(svc.getListed("unknown")).toBeUndefined();
  expect(svc.getListed("visible")?.path).toBe(visible.path);
  fs.rmdirSync(path.join(tmpDir, "visible"));
  expect(svc.getListed("visible")).toBeUndefined();
});

describe("ProjectService.list — 最近打开排序", () => {
  it("按 lastOpenedAt 降序返回（最近的在前），与 json 中的存储顺序无关", () => {
    store.saveProjects([
      rec("old", "2026-01-01T00:00:00.000Z"),
      rec("newest", "2026-03-01T00:00:00.000Z"),
      rec("mid", "2026-02-01T00:00:00.000Z"),
    ] as never);

    expect(svc.list().map((p) => p.id)).toEqual(["newest", "mid", "old"]);
  });

  it("lastOpenedAt 缺失或非法时排到最后，且不产生 NaN 乱序", () => {
    store.saveProjects([
      rec("noField"),
      rec("bad", "不是时间"),
      rec("ok", "2026-02-01T00:00:00.000Z"),
    ] as never);

    const ids = svc.list().map((p) => p.id);
    expect(ids[0]).toBe("ok");
    expect(ids.slice(1).sort()).toEqual(["bad", "noField"]);
  });

  it("lastOpenedAt 相同时保持 json 原有顺序（稳定排序，不来回抖）", () => {
    store.saveProjects([
      rec("a", "2026-02-01T00:00:00.000Z"),
      rec("b", "2026-02-01T00:00:00.000Z"),
      rec("c", "2026-02-01T00:00:00.000Z"),
    ] as never);

    expect(svc.list().map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
});

describe("会话目录就绪性 —— 同步入口的兜底与搬迁（回归防护）", () => {
  /**
   * 本组有两个用例会真实导入 SDK（拿它算目录做真值/预热），冷导入实测约 10.5 秒
   * （几乎全是文件 IO），全量套件并行抢 IO 时会明显更久 —— 故给足超时，别按小文件估。
   */
  let agentDir: string;
  let prevAgentDir: string | undefined;

  beforeEach(() => {
    // 隔离 agent 目录：会话目录由 PI_CODING_AGENT_DIR 决定，不能碰用户真实 ~/.momentum/agent
    agentDir = path.join(tmpDir, "agent");
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(async () => {
    // 兜底等待：本组有「未就绪」用例会调 update() → 搬迁被 deferSessionDirRename 挂到预热完成之后
    // （fire-and-forget 的 async IIFE）。若不等它，补偿会在下面 env 还原**之后**才跑 → 用真实
    // agentDir 算路径 → 往用户真实的 ~/.momentum/agent/sessions 里 mkdir 空壳
    // （实测：每跑一次套件多 1~2 个 `--var-folders-...-T-em-project-svc-*--` 目录）。
    // 等待本身也让「延后补偿确实补做」这件事在本组内被真正跑到。
    try {
      const { primeSessionManagerClass } = await import("./pi-session-dir");
      await primeSessionManagerClass();
      for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
    } catch { /* 等待失败不掩盖用例结论 */ }
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  }, SDK_IMPORT_TIMEOUT_MS);

  it("改项目路径：将已确认会话搬到新编码目录并改写 cwd", async () => {
    const { getPiSessionDir, primeSessionManagerClass } = await import("./pi-session-dir");
    await primeSessionManagerClass(); // 已就绪状态：走同步搬迁路径

    const oldCwd = path.join(tmpDir, "old-cwd");
    const newCwd = path.join(tmpDir, "new-cwd");
    const oldDir = getPiSessionDir(oldCwd);
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, "s.jsonl"), journal(oldCwd));
    store.saveProjects([{ ...rec("p-move"), path: oldCwd }] as never);

    svc.update("p-move", { path: newCwd });

    expect(fs.existsSync(path.join(getPiSessionDir(newCwd), "s.jsonl"))).toBe(true);
    expect(fs.readdirSync(oldDir)).toEqual([]);
    expect(store.getProjects().find((p) => p.id === "p-move")!.path).toBe(newCwd);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("重新定位外部移动的项目，重开后仍可按原 ID 读取会话与记忆来源", async () => {
    const oldPath = path.join(tmpDir, "初始 项目");
    const newPath = path.join(tmpDir, "移动后 的项目");
    fs.mkdirSync(oldPath);
    fs.writeFileSync(path.join(oldPath, "AGENTS.md"), "项目自己的规则\n");
    const { ensureSessionManagerClass, getPiSessionDir } = await import("./pi-session-dir");
    const { resolveSessionSource } = await import("./memory/source-reader");
    const SM = await ensureSessionManagerClass();
    const session = SM.create(oldPath);
    const sessionId = session.getSessionId();
    session.appendMessage({ role: "user", content: "移动前的消息", timestamp: Date.now() });
    const oldHistory = getPiSessionDir(oldPath);
    const child = SM.create(oldPath, path.join(oldHistory, sessionId, "subagents"));
    child.appendMessage({ role: "user", content: "子任务来源", timestamp: Date.now() });
    store.saveProjects([{ ...rec("original"), path: oldPath }] as never);
    fs.renameSync(oldPath, newPath);

    expect(svc.list()[0]).toMatchObject({ id: "original", exists: false });
    const guard = vi.fn();
    const canonical = fs.realpathSync(newPath);
    await expect(svc.relocate("original", oldPath, newPath, guard)).resolves.toMatchObject({ id: "original", name: "original", path: canonical, exists: true });
    expect(guard).toHaveBeenNthCalledWith(2, oldPath, canonical);
    const saved = new ProjectService(new Store(tmpDir)).get("original");
    expect(saved?.path).toBe(canonical);
    const newHistory = getPiSessionDir(canonical);
    const [history] = await SM.list(canonical, newHistory);
    expect(history?.id).toBe(sessionId);
    const resumed = SM.open(history!.path, newHistory, canonical);
    expect(resumed.getCwd()).toBe(canonical);
    expect(resumed.getEntries().some(entry => entry.type === "message")).toBe(true);
    expect(await resolveSessionSource(newHistory, child.getSessionId())).toBe(path.join(newHistory, sessionId, "subagents", path.basename(child.getSessionFile()!)));
    expect(fs.readdirSync(oldHistory)).toEqual([]);
    expect(fs.readFileSync(path.join(newPath, "AGENTS.md"), "utf8")).toBe("项目自己的规则\n");
  }, SDK_IMPORT_TIMEOUT_MS);

  it("登记失败时回退会话安装，重试可成功", async () => {
    const oldPath = path.join(tmpDir, "old");
    const newPath = fs.realpathSync(tmpDir);
    const { ensureSessionManagerClass, getPiSessionDir } = await import("./pi-session-dir");
    await ensureSessionManagerClass();
    const oldHistory = getPiSessionDir(oldPath);
    const newHistory = getPiSessionDir(newPath);
    fs.writeFileSync(path.join(oldHistory, "original.jsonl"), journal(oldPath));
    store.saveProjects([{ ...rec("original"), path: oldPath }] as never);
    const save = vi.spyOn(store, "updateProject").mockImplementationOnce(() => { throw new Error("write failed"); });

    await expect(svc.relocate("original", oldPath, newPath, () => {})).rejects.toThrow("write failed");
    expect(store.getProjects()[0]?.path).toBe(oldPath);
    expect(fs.readdirSync(newHistory)).toEqual([]);
    expect(fs.readFileSync(path.join(oldHistory, "original.jsonl"), "utf8")).toBe(journal(oldPath));

    save.mockRestore();
    await svc.relocate("original", oldPath, newPath, () => {});
    expect(fs.readdirSync(newHistory)).toEqual(["original.jsonl"]);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("保留已登记目录与既有会话目录，拒绝两次选择覆盖先完成的定位", async () => {
    const oldPath = path.join(tmpDir, "old");
    const newPath = fs.realpathSync(fs.mkdtempSync(path.join(tmpDir, "target-")));
    const otherPath = fs.realpathSync(fs.mkdtempSync(path.join(tmpDir, "other-")));
    const { ensureSessionManagerClass, getPiSessionDir } = await import("./pi-session-dir");
    await ensureSessionManagerClass();
    store.saveProjects([{ ...rec("original"), path: oldPath }, { ...rec("other"), path: otherPath }] as never);
    const history = path.join(getPiSessionDir(newPath), "existing.jsonl");
    fs.writeFileSync(history, "existing\n");
    const guard = vi.fn();

    await expect(svc.relocate("original", oldPath, otherPath, guard)).rejects.toThrow();
    await expect(svc.relocate("original", oldPath, newPath, guard)).rejects.toThrow();
    expect(fs.readFileSync(history, "utf8")).toBe("existing\n");
    expect(store.getProjects()[0]?.path).toBe(oldPath);
    fs.unlinkSync(history);

    const results = await Promise.allSettled([
      svc.relocate("original", oldPath, newPath, guard),
      svc.relocate("original", oldPath, newPath, guard),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(store.getProjects().map(project => project.path)).toEqual([newPath, otherPath]);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("删除项目：SDK 冷启动时等待就绪后再处理项目登记", async () => {
    // 改动前 getPiSessionDir 在未预热时抛「未就绪」→ 整个删除动作连带失败
    vi.resetModules(); // 取一份未预热的新模块实例（模块级缓存是单例）
    const { ProjectService: FreshSvc } = await import("./project-service");
    const fresh = new FreshSvc(store, tmpDir);
    store.saveProjects([{ ...rec("p-del"), path: path.join(tmpDir, "p-del") }] as never);

    await expect(fresh.delete("p-del")).resolves.toBeUndefined();
    expect(store.getProjects().some((p) => p.id === "p-del")).toBe(false);
  });

  it("删除项目只注销登记并清空对话，磁盘上的项目目录与文件原样保留", async () => {
    await primeSessionManagerClass();
    const projectPath = path.join(tmpDir, "keep-me");
    fs.mkdirSync(path.join(projectPath, ".momentum"), { recursive: true });
    fs.writeFileSync(path.join(projectPath, "AGENTS.md"), "用户规则\n");
    fs.writeFileSync(path.join(projectPath, ".momentum", "run.json"), "{\"keep\":true}");
    const sessionDir = getPiSessionDir(projectPath);
    fs.writeFileSync(path.join(sessionDir, "s.jsonl"), journal(projectPath));
    store.saveProjects([{ ...rec("keep-me"), path: projectPath }] as never);

    const priorHome = process.env.MOMENTUM_HOME;
    // 旧 SDK 遗留目录的兜底清理按 emHome() 算路径：指到临时目录，避免碰到真实的 ~/.momentum
    process.env.MOMENTUM_HOME = path.join(tmpDir, "home");
    const priorCalls = vi.mocked(shell.trashItem).mock.calls.length;
    try {
      await svc.delete("keep-me");
    } finally {
      if (priorHome === undefined) delete process.env.MOMENTUM_HOME;
      else process.env.MOMENTUM_HOME = priorHome;
    }

    // 被清走的只有该项目的对话记录：项目目录从未进入任何清理/回收路径
    expect(vi.mocked(shell.trashItem).mock.calls.slice(priorCalls).map(([target]) => path.resolve(String(target))))
      .toEqual([path.resolve(sessionDir, "s.jsonl")]);
    expect(store.getProjects().some((p) => p.id === "keep-me")).toBe(false);
    expect(fs.existsSync(projectPath)).toBe(true);
    expect(fs.readFileSync(path.join(projectPath, "AGENTS.md"), "utf8")).toBe("用户规则\n");
    expect(fs.readFileSync(path.join(projectPath, ".momentum", "run.json"), "utf8")).toBe("{\"keep\":true}");
  }, SDK_IMPORT_TIMEOUT_MS);

  it("改项目路径：未就绪时拒绝登记变更", async () => {
    vi.resetModules();
    const { ProjectService: FreshSvc } = await import("./project-service");
    const fresh = new FreshSvc(store, tmpDir);
    const oldCwd = path.join(tmpDir, "old-cwd2");
    const newCwd = path.join(tmpDir, "new-cwd2");
    store.saveProjects([{ ...rec("p-move2"), path: oldCwd }] as never);

    expect(() => fresh.update("p-move2", { path: newCwd })).toThrow(/未就绪/);
    expect(store.getProjects().find((p) => p.id === "p-move2")!.path).toBe(oldCwd);
  });

  it("改项目路径：预热前保留原件，预热完成后可显式重试", async () => {
    vi.resetModules();
    const oldCwd = path.join(tmpDir, "old-cwd3");
    const newCwd = path.join(tmpDir, "new-cwd3");
    // 先按 SDK 规则（同一份 SDK 实例）造出旧目录与会话文件——此时 pi-session-dir 尚未预热
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const oldDir = SessionManager.create(oldCwd).getSessionDir();
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, "s.jsonl"), journal(oldCwd));

    const { ProjectService: FreshSvc } = await import("./project-service");
    store.saveProjects([{ ...rec("p-move3"), path: oldCwd }] as never);
    const service = new FreshSvc(store, tmpDir);
    expect(() => service.update("p-move3", { path: newCwd })).toThrow(/未就绪/);
    expect(fs.readFileSync(path.join(oldDir, "s.jsonl"), "utf8")).toBe(journal(oldCwd));
    const dirMod = await import("./pi-session-dir");
    await dirMod.primeSessionManagerClass();
    service.update("p-move3", { path: newCwd });

    expect(fs.existsSync(path.join(dirMod.getPiSessionDir(newCwd), "s.jsonl"))).toBe(true);
    expect(fs.readdirSync(oldDir)).toEqual([]);
  }, SDK_IMPORT_TIMEOUT_MS);
});

describe("Store.setLastProjectId — 打开项目时刷新 lastOpenedAt", () => {
  it("更新目标项目的 lastOpenedAt 并落盘，其它项目不受影响", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-05T10:00:00.000Z"));
    store.saveProjects([
      rec("target", "2026-01-01T00:00:00.000Z"),
      rec("other", "2026-01-02T00:00:00.000Z"),
    ] as never);

    store.setLastProjectId("target");

    const after: Record<string, string> = {};
    for (const p of store.getProjects()) after[p.id] = p.lastOpenedAt;
    expect(after.target).toBe("2026-05-05T10:00:00.000Z");
    expect(after.other).toBe("2026-01-02T00:00:00.000Z");
    // 落盘的成果能被后续读取：重新构造 Store 依然是最新时间
    expect(new Store(tmpDir).getProjects().find((p) => p.id === "target")!.lastOpenedAt)
      .toBe("2026-05-05T10:00:00.000Z");
  });

  it("随后 list() 把刚打开的项目排到最前", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-05T10:00:00.000Z"));
    store.saveProjects([
      rec("first", "2026-03-01T00:00:00.000Z"),
      rec("second", "2026-04-01T00:00:00.000Z"),
    ] as never);

    store.setLastProjectId("first");

    expect(svc.list().map((p) => p.id)).toEqual(["first", "second"]);
  });

  it("id 不在项目列表中时只写 lastProjectId，不弄坏 projects.json", () => {
    store.saveProjects([rec("real", "2026-01-01T00:00:00.000Z")] as never);

    expect(() => store.setLastProjectId("ghost")).not.toThrow();

    expect(store.getLastProjectId()).toBe("ghost");
    expect(store.getProjects().find((p) => p.id === "real")!.lastOpenedAt)
      .toBe("2026-01-01T00:00:00.000Z");
  });
});

describe("project display names and directory names", () => {
  function creationService(): ProjectService {
    const template = path.join(tmpDir, "creation-template");
    fs.mkdirSync(template);
    fs.writeFileSync(path.join(template, "README.md"), "Template");
    return new ProjectService(store, template);
  }

  it("preserves the entered display name while using the translated folder name", () => {
    const service = creationService();
    const project = service.create({ name: "小账本", directoryName: "budget-book", path: path.join(tmpDir, "projects") });
    expect(project.name).toBe("小账本");
    expect(path.basename(project.path)).toBe("budget-book");
    expect(service.get(project.id)).toMatchObject({ name: "小账本", exists: true, path: project.path });
    expect(fs.readFileSync(path.join(project.path, "README.md"), "utf8")).toBe("Template");
  });

  it("keeps callers without a separate folder name compatible", () => {
    const service = creationService();
    const project = service.create({ name: "legacy", path: path.join(tmpDir, "projects") });
    expect(project.name).toBe("legacy");
    expect(path.basename(project.path)).toBe("legacy");
  });

  it.each(["../existing", "nested/folder", "nested\\folder", "", ".", ".."]) ("rejects unsafe folder names: %s", directoryName => {
    const service = creationService();
    expect(() => service.create({ name: "小账本", directoryName, path: path.join(tmpDir, "projects") })).toThrow();
    expect(store.getProjects()).toHaveLength(0);
    expect(fs.existsSync(path.join(tmpDir, "projects"))).toBe(false);
  });

  it("still rejects a populated directory when a separate display name is supplied", () => {
    const service = creationService();
    const root = path.join(tmpDir, "projects");
    service.create({ name: "小账本", directoryName: "budget-book", path: root });
    expect(() => service.create({ name: "另一个账本", directoryName: "budget-book", path: root })).toThrow("已存在且非空");
    expect(store.getProjects()).toHaveLength(1);
  });
});


it("refuses stale-list deletion of a project still open in a hidden workspace before touching files",async()=>{
 store.saveProjects([rec("open")] as never);const project=path.join(tmpDir,"open");fs.mkdirSync(project);fs.writeFileSync(path.join(project,"keep.txt"),"用户文件");
 const contents=Object.assign(new EventEmitter(),{getURL:()=>"file:///index.html#/project/open",isDestroyed:()=>false,isCrashed:()=>false});
 const window=Object.assign(new EventEmitter(),{id:901,webContents:contents,isVisible:()=>false,isDestroyed:()=>false});watchProjectWindow(window as unknown as BrowserWindow);
 try {
  const prior=vi.mocked(shell.trashItem).mock.calls.length;
  await expect(svc.delete("open")).rejects.toThrow("open in a window");
  await expect(svc.deleteCompletely("open", project)).rejects.toThrow(t("project.deleteOpen"));
  expect(vi.mocked(shell.trashItem).mock.calls).toHaveLength(prior);expect(fs.readFileSync(path.join(project,"keep.txt"),"utf8")).toBe("用户文件");expect(store.getProjects().map(p=>p.id)).toContain("open");
 } finally {window.emit("closed");}
});

describe("ProjectService.import_ — 目录校验与路径去重", () => {
  it("拒绝不存在路径、普通文件与系统内部 workspace 目录", () => {
    const file = path.join(tmpDir, "note.txt");
    fs.writeFileSync(file, "hello", "utf8");
    const defaultRoot = path.join(tmpDir, "default-projects");
    const workspaceDir = path.join(defaultRoot, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    store.saveSettings({ ...store.getSettings(), defaultProjectDir: defaultRoot });

    expect(() => svc.import_(path.join(tmpDir, "missing-dir"))).toThrow("不存在或不是文件夹");
    expect(() => svc.import_(file)).toThrow("不存在或不是文件夹");
    expect(() => svc.import_(workspaceDir)).toThrow("workspace");
    expect(store.getProjects()).toHaveLength(0);
  });

  it("重复导入同一目录（含大小写差异）时复用已有项目而不重复登记", () => {
    const template = path.join(tmpDir, "template");
    fs.mkdirSync(template, { recursive: true });
    fs.writeFileSync(path.join(template, "AGENTS.md"), "# {{PROJECT_NAME}}\n", "utf8");
    const service = new ProjectService(store, template);

    const repoDir = path.join(tmpDir, "MyRepo");
    fs.mkdirSync(repoDir);

    const first = service.import_(repoDir);
    expect(first.isNew).toBe(true);
    expect(first.exists).toBe(true);

    const second = service.import_(repoDir);
    expect(second.isNew).toBe(false);
    expect(second.id).toBe(first.id);
    expect(store.getProjects()).toHaveLength(1);

    if (process.platform === "win32") {
      const differentCase = path.join(tmpDir, "myrepo");
      const third = service.import_(differentCase);
      expect(third.isNew).toBe(false);
      expect(third.id).toBe(first.id);
      expect(store.getProjects()).toHaveLength(1);
    }
  });
});


describe("ProjectService.deleteCompletely", () => {
  let projectPath: string;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PI_CODING_AGENT_DIR", path.join(tmpDir, "agent"));
    vi.stubEnv("MOMENTUM_HOME", path.join(tmpDir, "home"));
    projectPath = path.join(tmpDir, "project");
    fs.mkdirSync(projectPath);
    store.saveProjects([rec("project"), rec("other")] as never);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("closes A's idle resources before trashing it after B takes the foreground on A's route", async () => {
    const otherPath = path.join(tmpDir, "other");
    fs.mkdirSync(otherPath);
    fs.mkdirSync(path.join(projectPath, ".momentum"));
    const contents = Object.assign(new EventEmitter(), {
      getURL: () => "file:///index.html#/project/project",
      isDestroyed: () => false,
      isCrashed: () => false,
    });
    const window = Object.assign(new EventEmitter(), { id: 902, webContents: contents, isDestroyed: () => false });
    const workspace = window as unknown as BrowserWindow;
    watchProjectWindow(workspace);
    try {
      ensureRunJsonWatch(projectPath);
      const watcher = vi.mocked(watchDirectory).mock.results.at(-1)?.value;
      expect(watcher).toBeDefined();
      const watcherClosed = vi.fn();
      watcher.once("close", watcherClosed);
      const releaseIdle = vi.fn(async (matches: (directory: string) => boolean) => {
        expect(matches(path.join(projectPath, "nested"))).toBe(true);
        expect(matches(otherPath)).toBe(false);
        expect(svc.isTrashingDirectory(projectPath)).toBe(true);
      });
      const releaseReservation = vi.fn();
      const runtime = { assertIdle: vi.fn(), reserve: () => releaseReservation, releaseIdle };
      setWindowActiveChat(workspace, "project", "project");
      await expect(svc.deleteCompletely("project", projectPath, runtime)).rejects.toThrow(t("project.deleteOpen"));
      expect(releaseIdle).not.toHaveBeenCalled();
      expect(watcherClosed).not.toHaveBeenCalled();

      setWindowActiveChat(workspace, "project", "other");
      vi.mocked(shell.trashItem).mockImplementationOnce(async target => {
        expect(releaseIdle).toHaveBeenCalledOnce();
        expect(watcherClosed).toHaveBeenCalledOnce();
        fs.renameSync(target, path.join(tmpDir, "mock-trash"));
      });
      await svc.deleteCompletely("project", projectPath, runtime);
      expect(shell.trashItem).toHaveBeenCalledOnce();
      expect(releaseReservation).toHaveBeenCalledOnce();
      expect(svc.isTrashingDirectory(projectPath)).toBe(false);
      expect(fs.existsSync(projectPath)).toBe(false);
      expect(store.getProjects().map(item => item.id)).toEqual(["other"]);
    } finally {
      window.emit("closed");
      await closeRunJsonWatchers(directory => directory === projectPath);
    }
  }, SDK_IMPORT_TIMEOUT_MS);

  it("rechecks all windows after waiting for idle resources to close", async () => {
    const contents = Object.assign(new EventEmitter(), {
      getURL: () => "file:///index.html#/project/other",
      isDestroyed: () => false,
      isCrashed: () => false,
    });
    const window = Object.assign(new EventEmitter(), { id: 903, webContents: contents, isDestroyed: () => false });
    const workspace = window as unknown as BrowserWindow;
    watchProjectWindow(workspace);
    try {
      setWindowActiveChat(workspace, "other", "other");
      const release = vi.fn();
      await expect(svc.deleteCompletely("project", projectPath, {
        reserve: () => release,
        assertIdle: () => {},
        releaseIdle: async () => { setWindowActiveChat(workspace, "other", "project"); },
      })).rejects.toThrow(t("project.deleteOpen"));
      expect(shell.trashItem).not.toHaveBeenCalled();
      expect(fs.existsSync(projectPath)).toBe(true);
      expect(release).toHaveBeenCalledOnce();
      expect(svc.isTrashingDirectory(projectPath)).toBe(false);
    } finally {
      window.emit("closed");
    }
  }, SDK_IMPORT_TIMEOUT_MS);

  it("trashes the complete project folder before cleaning session history and registration", async () => {
    await primeSessionManagerClass();
    const sessionDir = getPiSessionDir(projectPath);
    fs.writeFileSync(path.join(sessionDir, "s.jsonl"), journal(projectPath));
    vi.mocked(shell.trashItem).mockImplementationOnce(async target => {
      expect(store.getProjects().map(p => p.id)).toEqual(["project", "other"]);
      fs.renameSync(target, path.join(tmpDir, "mock-trash"));
    });

    await svc.deleteCompletely("project", projectPath);

    expect(vi.mocked(shell.trashItem).mock.calls.map(([target]) => path.resolve(target)))
      .toEqual([path.join(fs.realpathSync.native(tmpDir), "project"), path.resolve(sessionDir, "s.jsonl")]);
    expect(fs.existsSync(projectPath)).toBe(false);
    expect(store.getProjects().map(p => p.id)).toEqual(["other"]);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("keeps the registration when the system trash operation fails", async () => {
    vi.mocked(shell.trashItem).mockRejectedValueOnce(new Error("System trash unavailable"));

    await expect(svc.deleteCompletely("project", projectPath)).rejects.toThrow("System trash unavailable");

    expect(shell.trashItem).toHaveBeenCalledTimes(1);
    expect(store.getProjects().map(p => p.id)).toEqual(["project", "other"]);
    expect(fs.existsSync(projectPath)).toBe(true);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("rejects stale confirmations before requesting a trash operation", async () => {
    await expect(svc.deleteCompletely("project", path.join(tmpDir, "old-project"))).rejects.toThrow();

    expect(shell.trashItem).not.toHaveBeenCalled();
    expect(store.getProjects()).toHaveLength(2);
  });

  it("protects roots, the home directory, app data and the runtime directory", async () => {
    const runtime = path.join(tmpDir, "runtime");
    fs.mkdirSync(runtime);
    vi.mocked(app.getAppPath).mockReturnValue(runtime);
    try {
      for (const target of [path.parse(tmpDir).root, os.homedir(), path.join(os.homedir(), ".momentum"), runtime]) {
        store.saveProjects([{ ...rec("project"), path: target }] as never);
        await expect(svc.deleteCompletely("project", target)).rejects.toThrow();
      }
      const protectedFolder = path.join(runtime, "child");
      fs.mkdirSync(protectedFolder);
      const alias = path.join(tmpDir, "alias");
      fs.symlinkSync(runtime, alias, "junction");
      const aliasedTarget = path.join(alias, "child");
      store.saveProjects([{ ...rec("project"), path: aliasedTarget }] as never);
      await expect(svc.deleteCompletely("project", aliasedTarget)).rejects.toThrow();
    } finally {
      vi.mocked(app.getAppPath).mockImplementation(() => path.join(process.cwd(), "app"));
    }

    expect(shell.trashItem).not.toHaveBeenCalled();
    expect(store.getProjects()).toHaveLength(1);
  });

  it("rejects concurrent removal of the same project", async () => {
    const removal = svc.deleteCompletely("project", projectPath);
    await expect(svc.delete("project")).rejects.toThrow();
    await removal;

    expect(shell.trashItem).toHaveBeenCalledTimes(1);
    expect(store.getProjects().map(p => p.id)).toEqual(["other"]);
  }, SDK_IMPORT_TIMEOUT_MS);
});
