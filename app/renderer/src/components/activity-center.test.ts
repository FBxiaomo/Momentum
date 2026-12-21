// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiI18n } from "../lib/i18n";
import { setChatViewMode } from "../stores/chat-view-mode";
import { useDelegationStore } from "../stores/delegation-store";
import { useIssueStore, type IssueItem } from "../stores/issue-store";
import { useProcessStore, type Runnable } from "../stores/process-store";
import { ActivityCenter } from "./ActivityCenter";
import { ProjectFileContext } from "./project-file-context";
import { QuestionHistory } from "./QuestionHistory";
import { ToastHost } from "./ui/Toast";
import type { ProjectTask } from "./TaskPanel";

function events<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    listen: (listener: (value: T) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (value: T) => { for (const listener of listeners) listener(value); },
    size: () => listeners.size,
  };
}

const tasks = events<{ projectPath: string; status: string }>();
const issues = events<{ projectPath: string }>();
const runs = events<{ projectPath: string; commandId: string; running: boolean }>();
const output = events<{ projectPath: string; commandId: string; line: string }>();
const config = events<{ projectPath: string }>();
const projectPath = "/demo";
const task = { id: "1", title: "Build the app", description: "Build notes", status: "pending" };
const issue: IssueItem = { id: "bug", module: "Viewer", title: "Lost focus", status: "open", createdAt: 1 };
const cmd = { id: "python server.py", run_command: "python server.py", label: "Demo server", platform: "python" };
const openFile = vi.fn();
const read = vi.fn(async (_path: string): Promise<{ tasks: ProjectTask[] }> => ({ tasks: [] }));
const list = vi.fn(async (_path: string): Promise<IssueItem[]> => []);
const runningIds = vi.fn(async (_path: string): Promise<string[]> => []);
const detect = vi.fn(async (_path: string): Promise<Runnable[]> => []);
const status = vi.fn(async (_id: string, _path: string) => ({ running: true, pid: 42, output: ["ready"] }));
const start = vi.fn(async () => true);
const stop = vi.fn(async () => {});
const restart = vi.fn(async () => true);
const setStatus = vi.fn(async () => { list.mockResolvedValue([{ ...issue, status: "fixed" }]); });
const add = vi.fn(async (_path: string, title: string) => { list.mockResolvedValue([{ ...issue, title }]); });

let host: HTMLElement;
let root: Root;
const render = async (path = projectPath) => act(async () => {
  root.render(createElement(ProjectFileContext.Provider, { value: openFile },
    createElement(ToastHost),
    createElement(QuestionHistory, {
      messages: [], onJump: vi.fn(),
      action: createElement(ActivityCenter, { key: path, projectPath: path, projectName: "Demo" }),
    })));
});
const trigger = () => host.querySelector<HTMLButtonElement>(".qh-actions[data-paired] > .project-activity-trigger")!;
const drawer = () => document.querySelector<HTMLElement>(".project-activity-drawer");
const selected = () => drawer()?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
const button = (label: string) => {
  const match = [...document.querySelectorAll("button")].find(item =>
    item.getAttribute("aria-label") === label || item.textContent?.trim() === label);
  expect(match, label).toBeTruthy();
  return match!;
};
const click = async (target: HTMLElement) => act(async () => target.click());
const key = async (value: string, target: EventTarget = window) => act(async () => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", {
    task: { read }, agent: { onTaskStatus: tasks.listen },
    issue: { list, setStatus, add, onChanged: issues.listen },
    process: { runningIds, detect, status, start, stop, restart, onStatusChanged: runs.listen, onRunJsonChanged: config.listen, onOutput: output.listen },
  });
  await uiI18n.changeLanguage("zh-CN");
  setChatViewMode("code");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect([tasks, issues, runs, output, config].map(channel => channel.size())).toEqual([0, 0, 0, 0, 0]);
  await useIssueStore.getState().load("");
  useDelegationStore.getState().reset();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("stays quiet when idle, opens the Code default and restores focus on Escape or an outside click", async () => {
  await render();
  expect(trigger().title).toBe("项目活动");
  expect(trigger().querySelector(".project-activity-dot")).toBeNull();
  expect(runningIds).toHaveBeenCalledWith(projectPath);
  expect(detect).not.toHaveBeenCalled();
  expect(output.size()).toBe(0);
  await click(trigger());
  expect(selected()?.textContent).toBe("运行");
  expect(drawer()?.textContent).toContain("Demo");
  expect(document.getElementById(trigger().getAttribute("aria-controls")!)).toBe(drawer());
  await key("Escape");
  expect(drawer()).toBeNull();
  expect(document.activeElement).toBe(trigger());
  await act(async () => { setChatViewMode("work"); });
  await click(trigger());
  expect(selected()?.textContent).toBe("运行");
  const overlay = drawer()!.parentElement!;
  await act(async () => {
    drawer()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    overlay.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  expect(drawer()).not.toBeNull();
  await act(async () => {
    overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    overlay.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  expect(drawer()).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

it("uses scoped events while closed, prioritizes runs, issues and unfinished tasks, and never steals an open tab", async () => {
  read.mockResolvedValue({ tasks: [task, { ...task, id: "2", status: "done" }, { ...task, id: "3", title: "{{template}}" }] });
  list.mockResolvedValue([issue, { ...issue, id: "2", status: "fixed" }]);
  await render();
  expect(trigger().title).toBe("项目活动 · 1 项未完成 · 1 个问题未修复");
  await act(async () => {
    tasks.emit({ projectPath: "/other", status: "done" });
    issues.emit({ projectPath: "/other" });
    runs.emit({ projectPath: "/other", commandId: cmd.id, running: true });
  });
  for (const action of [read, list, runningIds]) expect(action).toHaveBeenCalledOnce();
  runningIds.mockResolvedValue([cmd.id]);
  await act(async () => runs.emit({ projectPath, commandId: cmd.id, running: true }));
  expect(trigger().querySelectorAll(".project-activity-dot")).toHaveLength(1);
  expect(trigger().textContent).toBe("");
  await click(trigger());
  expect(selected()?.getAttribute("aria-label")).toBe("运行");
  expect(drawer()?.querySelectorAll(".activity-center-count")).toHaveLength(3);
  await click(button("任务"));
  expect(drawer()?.textContent).not.toContain("{{template}}");
  await click(drawer()!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!);
  expect(drawer()?.querySelector('[aria-expanded="true"]')).toBeTruthy();
  runningIds.mockResolvedValue([]);
  await act(async () => runs.emit({ projectPath, commandId: cmd.id, running: false }));
  expect(selected()?.getAttribute("aria-label")).toBe("任务");
  await key("Escape");
  await click(trigger());
  expect(selected()?.getAttribute("aria-label")).toBe("问题");
  await click(button("标记已修复"));
  expect(setStatus).toHaveBeenCalledWith(projectPath, issue.id, "fixed");
  await key("Escape");
  await click(trigger());
  expect(selected()?.getAttribute("aria-label")).toBe("任务");
  await key("Escape");
  read.mockResolvedValue({ tasks: [{ ...task, status: "done" }] });
  await act(async () => tasks.emit({ projectPath, status: "done" }));
  expect(trigger().querySelector(".project-activity-dot")).toBeNull();
  list.mockResolvedValue([issue]);
  await act(async () => issues.emit({ projectPath }));
  expect(trigger().title).toContain("1 个问题未修复");
});

it("isolates live delegation progress for identical task IDs in two projects", async () => {
  read.mockResolvedValue({ tasks: [task] });
  const update = useDelegationStore.getState().setTaskExecution;
  update("/other", task.id, { status: "running", durationMs: 7000 });
  await render();
  await click(trigger());
  expect(drawer()?.textContent).not.toContain("运行中 · 7s");
  await act(async () => update(projectPath, task.id, { status: "running", durationMs: 3000 }));
  expect(drawer()?.textContent).toContain("运行中 · 3s");
  await act(async () => update("/other", task.id, { status: "done", durationMs: 8000 }));
  expect(drawer()?.textContent).toContain("运行中 · 3s");
  await act(async () => update(projectPath, task.id, { status: "done", durationMs: 3300 }));
  expect(drawer()?.textContent).not.toContain("运行中 · 3s");
});

it("navigates localized tabs by keyboard and closes the issue form before the drawer", async () => {
  await uiI18n.changeLanguage("en");
  await render();
  await click(trigger());
  expect(trigger().title).toBe("Project activity");
  await key("Home", selected()!);
  expect(document.activeElement).toBe(button("Tasks"));
  await key("ArrowLeft", selected()!);
  expect(document.activeElement).toBe(button("Issues"));
  expect(document.getElementById(selected()!.getAttribute("aria-controls")!)?.hidden).toBe(false);
  await click(button("Record issue"));
  expect(document.querySelector("textarea")).toBeTruthy();
  await key("Escape");
  expect(document.querySelector("textarea")).toBeNull();
  expect(drawer()).toBeTruthy();
  await click(button("Record issue"));
  const field = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "A new issue");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("Save"));
  expect(add).toHaveBeenCalledWith(projectPath, "A new issue", "");
  expect(drawer()?.textContent).toContain("A new issue");
  await key("ArrowRight", selected()!);
  expect(selected()?.getAttribute("aria-label")).toBe("Tasks");
  await key("End", selected()!);
  expect(selected()?.getAttribute("aria-label")).toBe("Issues");
  await click(drawer()!.querySelector<HTMLButtonElement>(".dialog-close-button")!);
  expect(drawer()).toBeNull();
});

it("keeps output and script edits above the drawer and releases the drawer on editor navigation", async () => {
  runningIds.mockResolvedValue([cmd.id]);
  detect.mockResolvedValue([cmd]);
  await render();
  await click(trigger());
  expect(status).toHaveBeenCalledWith(cmd.id, projectPath);
  await click(button("查看运行日志"));
  const log = () => document.querySelector(".output-window");
  expect(log()?.textContent).toContain("ready");
  await act(async () => {
    output.emit({ projectPath: "/other", commandId: cmd.id, line: "wrong" });
    output.emit({ projectPath, commandId: cmd.id, line: "correct" });
  });
  expect(log()?.textContent).not.toContain("wrong");
  expect(log()?.textContent).toContain("correct");
  await key("Escape");
  expect(log()).toBeNull();
  expect(drawer()).toBeTruthy();
  await click(button("Demo server"));
  expect(document.querySelector("textarea")?.value).toBe(cmd.run_command);
  await key("Escape");
  expect(document.querySelector("textarea")).toBeNull();
  expect(drawer()).toBeTruthy();
  await click(button("Demo server"));
  await click(button("编辑脚本文件"));
  expect(openFile).toHaveBeenCalledWith(expect.stringMatching(/server\.py$/), "server.py");
  expect(drawer()).toBeNull();
  expect(output.size()).toBe(0);
});

it("reports a command occupied by another project, then opens only the local log and scopes stop", async () => {
  detect.mockResolvedValue([cmd]);
  status.mockResolvedValueOnce({ running: false, pid: 0, output: [] });
  start.mockResolvedValueOnce(false);
  await render();
  await click(trigger());
  const launch = () => [...drawer()!.querySelectorAll<HTMLButtonElement>('[role="tabpanel"] button')].find(item => item.textContent === "运行")!;
  await click(launch());
  expect(document.querySelector('[role="status"]')?.textContent).toContain("另一个项目");
  expect(document.querySelector(".output-window")).toBeNull();
  await click(launch());
  expect(start).toHaveBeenCalledWith(projectPath, cmd.id, undefined);
  expect(document.querySelector(".output-window")?.textContent).toContain("ready");
  await key("Escape");
  await click(button("重新启动"));
  expect(restart).toHaveBeenCalledWith(projectPath, cmd.id);
  await click(button("停止"));
  expect(stop).toHaveBeenCalledWith(cmd.id, projectPath);
});

it("waits for the first snapshot and does not reopen a dismissed drawer", async () => {
  let finish!: (value: IssueItem[]) => void;
  list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render();
  await click(trigger());
  expect(drawer()?.querySelector('[role="status"]')).toBeTruthy();
  await key("Escape");
  await act(async () => finish([issue]));
  expect(drawer()).toBeNull();
  expect(trigger().title).toContain("1 个问题未修复");
  await click(trigger());
  expect(selected()?.getAttribute("aria-label")).toBe("问题");
});

it("distinguishes IPC read errors from empty lists and recovers on refresh", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const failure = new Error("read failed");
  read.mockRejectedValue(failure);
  list.mockRejectedValue(failure);
  detect.mockRejectedValueOnce(failure);
  await render();
  await click(trigger());
  const alert = () => drawer()?.querySelector('[role="alert"]')?.textContent;
  expect(alert()).toContain("无法读取运行配置");
  expect(drawer()?.textContent).not.toContain("未检测到启动配置");
  await click(button("重新检测启动配置"));
  expect(alert()).toBeUndefined();
  expect(drawer()?.textContent).toContain("未检测到启动配置");
  await click(button("任务"));
  expect(alert()).toContain("无法读取任务清单");
  expect(drawer()?.textContent).not.toContain("当前项目还没有正式任务");
  await click(button("问题"));
  expect(alert()).toContain("无法读取问题记录");
  expect(drawer()?.textContent).not.toContain("暂无记录的问题");
  read.mockResolvedValue({ tasks: [task] });
  list.mockResolvedValue([issue]);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(alert()).toBeUndefined();
  expect(drawer()?.textContent).toContain(issue.title);
  await click(button("任务"));
  expect(drawer()?.textContent).toContain(task.title);
});

it("discards late task, issue, command and badge responses when changing projects", async () => {
  let sendIssues!: (value: IssueItem[]) => void;
  let sendTasks!: (value: { tasks: ProjectTask[] }) => void;
  let sendRuns!: (value: string[]) => void;
  let sendConfig!: (value: Runnable[]) => void;
  list.mockReturnValueOnce(new Promise(resolve => { sendIssues = resolve; }));
  read.mockReturnValueOnce(new Promise(resolve => { sendTasks = resolve; }));
  runningIds.mockReturnValueOnce(new Promise(resolve => { sendRuns = resolve; }));
  detect.mockReturnValueOnce(new Promise(resolve => { sendConfig = resolve; }));
  await render("/previous");
  await click(trigger());
  await click(button("运行"));
  await render();
  expect(drawer()).toBeNull();
  await click(trigger());
  await act(async () => {
    sendIssues([issue]);
    sendTasks({ tasks: [task] });
    sendRuns([cmd.id]);
    sendConfig([cmd]);
  });
  expect(trigger().title).toBe("项目活动");
  expect(drawer()?.textContent).not.toContain(cmd.label);
  expect(useIssueStore.getState()).toMatchObject({ projectPath, issues: [] });
  expect(useProcessStore.getState()).toMatchObject({ projectPath, runnables: [], activeLogId: null });
});
