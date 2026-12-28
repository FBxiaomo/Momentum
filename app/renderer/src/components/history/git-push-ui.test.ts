// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GitPushPreview } from "@shared/git-push";
import copies from "@shared/i18n/git-push-ui.json";
import { uiI18n } from "../../lib/i18n";
import { GitHistory } from "./GitHistory";
import { WorkspaceCommitIndicator } from "./WorkspaceCommitIndicator";
import { GitPushDialog } from "./GitPushDialog";

const ready: GitPushPreview = {
  branch: "feature/team/work", remote: "origin", target: "release/team/main",
  destination: "https://user:secret@example.org/team/repo.git?token=private",
  head: "a".repeat(40), base: "b".repeat(40), state: "ready",
  commits: [{ id: "a".repeat(40), subject: "Latest change" }, { id: "c".repeat(40), subject: "Earlier work" }],
};
const pushPreview = vi.fn(async () => ready);
const pushConfirm = vi.fn(async () => {});
const onRefresh = vi.fn();
const onClose = vi.fn();
let host: HTMLElement;
let root: Root;
const mount = (sessionId = "session") => act(async () => {
  root.render(createElement(GitPushDialog, { projectId: "project", sessionId, onClose, onRefresh }));
});
const primary = () => document.querySelector<HTMLButtonElement>(".gp-dialog .gc-primary");
const click = (label: string) => act(async () => {
  const button = [...document.querySelectorAll("button")].find(b => b.textContent === label);
  expect(button).toBeDefined();
  button!.click();
});

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { project: { pushPreview, pushConfirm } });
  await uiI18n.changeLanguage("en");
  host = document.body.appendChild(document.createElement("main"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("only queries outgoing commits in history, then refreshes the count after explicit confirmation", async () => {
  const pushCount = vi.fn(async () => 2).mockResolvedValueOnce(2).mockResolvedValueOnce(0);
  const history = vi.fn(async () => ({ branch: "main", commits: [], head: null, hasMore: false }));
  Object.assign(window.electronAPI.project, { pushCount, history, historyWorkspaces: async () => [], commitCount: async () => 1 });
  const scope = { projectId: "project", sessionId: "session" };
  await act(async () => root.render(createElement(WorkspaceCommitIndicator, scope)));
  expect(pushCount).not.toHaveBeenCalled();
  expect(host.querySelector('button[title]')).toBeNull();
  await act(async () => root.render(createElement(GitHistory, { ...scope, onClose })));
  const entry = document.querySelector<HTMLButtonElement>('.gh-header .gm-button[aria-haspopup="dialog"]')!;
  expect(entry.textContent).toContain("2");
  expect(pushCount).toHaveBeenCalledWith("project", "session");
  expect(pushPreview).not.toHaveBeenCalled();
  await act(async () => { entry.click(); await vi.dynamicImportSettled(); });
  expect(pushPreview).toHaveBeenCalledWith("project", "session");
  expect(pushConfirm).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>(".gp-dialog .gc-primary")!.click());
  expect(pushConfirm).toHaveBeenCalledOnce();
  expect(history).toHaveBeenCalledTimes(2);
  expect(entry.textContent).toContain("0");
});

it("reviews the exact scope and commits, locks sending and refreshes only on success", async () => {
  let finish!: () => void;
  pushConfirm.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  await mount();
  expect(pushPreview).toHaveBeenCalledExactlyOnceWith("project", "session");
  expect(pushConfirm).not.toHaveBeenCalled();
  for (const value of [ready.branch, ready.target, ready.remote, "https://example.org/team/repo.git", "Commits to push: 2", copies.en.scope]) {
    expect(document.body.textContent).toContain(value);
  }
  expect(document.body.innerHTML).not.toMatch(/secret|private/);
  expect([...document.querySelectorAll("li bdi")].map(el => el.textContent)).toEqual(ready.commits.map(c => c.subject));
  await act(async () => { primary()!.click(); primary()!.click(); });
  expect(pushConfirm).toHaveBeenCalledExactlyOnceWith("project", ready, "session");
  expect(document.querySelectorAll("button:disabled")).toHaveLength(3);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  document.querySelector<HTMLElement>(".gc-overlay")!.click();
  expect(onClose).not.toHaveBeenCalled();
  expect(onRefresh).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(document.body.textContent).toContain(copies.en.success);
  expect(primary()).toBeNull();
  expect(onRefresh).toHaveBeenCalledTimes(1);
  await click("Close");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it.each(["synced", "behind", "diverged"] as const)("blocks %s", async state => {
  pushPreview.mockResolvedValueOnce({ ...ready, state });
  await mount();
  expect(document.body.textContent).toContain(copies.en[state]);
  expect(primary()).toBeNull();
  expect(pushConfirm).not.toHaveBeenCalled();
  expect(onRefresh).not.toHaveBeenCalled();
});

it.each(["GIT_PUSH_UNKNOWN", "GIT_PUSH_STALE", "IPC failed"])("requires a fresh manual review after %s", async code => {
  pushConfirm.mockRejectedValueOnce(new Error(`${code}: secret`));
  await mount();
  await click(copies.en.confirm);
  expect(primary()).toBeNull();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    code === "GIT_PUSH_STALE" ? copies.en.GIT_PUSH_STALE : copies.en.GIT_PUSH_UNKNOWN,
  );
  expect(onRefresh).not.toHaveBeenCalled();
  const fresh = { ...ready, head: "d".repeat(40) };
  pushPreview.mockResolvedValueOnce(fresh);
  await click(copies.en.check);
  expect(pushPreview).toHaveBeenCalledTimes(2);
  expect(pushConfirm).toHaveBeenCalledTimes(1);
  await click(copies.en.confirm);
  expect(pushConfirm).toHaveBeenLastCalledWith("project", fresh, "session");
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

it("ignores late previews from another session and localizes safe IPC errors", async () => {
  await uiI18n.changeLanguage("zh-CN");
  let finish!: (value: GitPushPreview) => void;
  pushPreview.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new Error("Error invoking remote method: GIT_PUSH_AUTH secret"));
  await mount();
  await mount("other");
  await act(async () => finish(ready));
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(copies.zh.GIT_PUSH_AUTH);
  expect(primary()).toBeNull();
  expect(onRefresh).not.toHaveBeenCalled();
});
