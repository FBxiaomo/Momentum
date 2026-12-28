// @vitest-environment node
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SquadApi, SquadChange, SquadProject } from "@shared/squad";
import { SquadStore } from "../../../../main/services/squad/store";
import { uiI18n, uiText } from "../../lib/i18n";
import { useTabStore } from "../../stores/tab-store";
import { ProjectTreePanel } from "../ProjectTreePanel";
import { DelegateDialog } from "./DelegateDialog";
import SquadTasks from "./SquadTasks";

// Keep real SQLite in Node while installing the same DOM environment used by the renderer tests.
const dom = await vi.hoisted(async () => {
  const { builtinEnvironments } = await import("vitest/runtime");
  return builtinEnvironments["happy-dom"].setup(globalThis, {});
});
afterAll(() => dom.teardown(globalThis));

// 委派入口暂停，独立保留旧交付和回流逻辑的回归覆盖。
vi.mock("./availability", () => ({ SQUAD_TASKS_ENABLED: true }));
import { SquadCard, useSquadReceipts } from "./SquadReceipt";
import { delegateToSquad, openSquad, useSquad } from "./state";
import { loadSquadReference } from "./reference";
import { squadRecipients, type SquadTeam } from "@shared/squad-team";

let db: SquadStore, api: SquadApi, root: Root, screen: HTMLDivElement;
const listeners = new Set<(event: SquadChange) => void>();
const onProject = vi.fn();
const onJump = vi.fn();
const selected = { projectId: "p", sessionId: "first" };
const project = { id: "p", name: "Project", path: "fixture", exists: true };
const sessions = ["first", "active"].map(sessionId => ({ sessionId, title: "Same name", createdAt: 1, updatedAt: 2 }));
const noop = () => {};
const markers = [{ role: "user" as const, text: "Plan", timestamp: 1, id: 27, entryId: "prompt" }];

function Source({ target }: { target: SquadProject }) {
  const rows = useSquadReceipts(target.projectId, target.sessionId, true, markers, onJump);
  return createElement("section", { "data-source": target.sessionId },
    rows.get("prompt")?.map(item => createElement(SquadCard, { item, key: item.id })));
}
function Harness() {
  const dialog = useSquad(state => state.dialog);
  return createElement(Fragment, null,
    createElement(ProjectTreePanel, {
      activeProjectId: "p", activeSessionId: "active", searchQuery: "", onSelectProject: noop, onSelectSession: noop,
      onNewSessionInProject: noop, onShowProjectFiles: noop, onNewProject: noop, onImportProject: noop,
    }),
    createElement(SquadTasks, { configure: noop, onProject }),
    createElement(Source, { target: selected }),
    createElement(Source, { target: { ...selected, sessionId: "active" } }),
    dialog && createElement(DelegateDialog, { request: dialog }));
}

async function click(key: string, scope = "body") {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>(scope + " button"))
    .find(el => el.textContent?.trim() === uiText("squad." + key));
  expect(button, key).toBeTruthy();
  await act(async () => button!.click());
}
async function fill(query: string, text: string) {
  const textarea = document.querySelector<HTMLTextAreaElement>(query)!;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  db = new SquadStore(":memory:", async target => ({ label: target.sessionId, prompts: new Map([["prompt", "Plan"]]) }),
    event => { for (const listener of listeners) listener(event); });
  api = {
    fileAction: vi.fn(async () => {}),
    actionFile: vi.fn(async () => {}),
    actionDiff: vi.fn(async () => null),
    image: vi.fn(async () => ""),
    openMonitor: vi.fn(async () => {}),
    prepare: vi.fn(target => db.prepare(target)), commit: command => db.commit(command),
    settings: async () => db.ledger.settings(), catalog: async () => [], history: async (id, page) => db.ledger.history(id, page),
    preview: async () => [], exportFile: async () => false, workspaces: async () => [], openWorkspace: async () => {},
    questions: async (text, page) => db.questions(text, page), questionPage: async sequence => db.questionPage(sequence),
    revisions: async (id, page) => db.revisions(id, page),
    recommend: async () => null, channels: async () => ({}), pickMaterials: async () => [],
    artifact: async id => db.ledger.artifact(id).content, mlinPending: async () => 0,
    room: async page => db.room(page), tasks: async (page, filter, search) => db.tasks(page, filter, search),
    detail: id => db.detail(id), receipts: target => db.receipts(target), pending: async () => db.pending(),
    linkedCount: async target => db.linkedCount(target.projectId, target.sessionId),
    onChanged: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  vi.stubGlobal("electronAPI", { squad: api, project: { list: async () => [project] }, conv: { list: async () => sessions } });
  useTabStore.setState({ tabs: [], activeTabId: null });
  useSquad.setState({ view: { mode: "group" }, dialog: undefined, jump: undefined });
  screen = document.createElement("div");
  document.body.append(screen);
  root = createRoot(screen);
  await act(async () => root.render(createElement(Harness)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  screen.remove();
  db.close();
  expect(listeners.size).toBe(0);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("opens one independent Squad without consuming the empty project tab or binding Mlin", async () => {
  const tabs = useTabStore.getState();
  tabs.openTab({ id: "draft", type: "chat", title: "draft", projectId: "p" });
  await act(async () => { openSquad(); openSquad({ mode: "tasks" }); });
  expect(useTabStore.getState().tabs.map(tab => tab.type)).toEqual(["chat", "squad"]);
  expect(screen.textContent).toContain(uiText("squad.assignments"));
  tabs.switchProjectTabs("p");
  expect(useTabStore.getState().activeTabId).toBe("draft");
  expect(useTabStore.getState().tabs).toHaveLength(2);
});

it("returns a manually submitted result to a saved group message without changing project conversations", async () => {
  const messageId = crypto.randomUUID();
  await db.commit({ kind: "message", id: messageId, text: "Keep the sign" });
  await act(async () => delegateToSquad({ kind: "group", messageId, text: "Keep the sign" }));
  expect(document.querySelector<HTMLTextAreaElement>(".sq-dialog textarea")?.value).toBe("Keep the sign");
  await click("confirm");
  expect(db.tasks(0, false).items[0]?.source.kind).toBe("group");
  await fill(".sq-heading textarea", "The sign remains separate");
  await click("deliver");
  await click("backGroup");
  expect(useSquad.getState().view).toMatchObject({ mode: "group", messageId });
  expect(db.room(0).items[0]?.receipts[0]?.result).toBe("The sign remains separate");
  expect(screen.querySelector("[data-source] .sq-receipt")).toBeNull();
  await db.commit({ kind: "accept", id: db.tasks(0, false).items[0]!.id });
  expect(db.pending()).toBe(0);
});

it("delegates the right-clicked inactive row, updates one card in place and returns to its source", async () => {
  await act(async () => {
    screen.querySelector(".pt-session-item:not(.active)")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await click("delegate");
  expect(api.prepare).toHaveBeenCalledWith(selected);
  await click("confirm");
  const original = screen.querySelector('[data-source="first"] .sq-receipt');
  expect(original).not.toBeNull();
  await fill(".sq-heading textarea", "Verified result");
  await click("deliver");
  expect(screen.querySelector('[data-source="first"] .sq-receipt')).toBe(original);
  expect(original?.textContent).toContain("Verified result");
  expect(screen.querySelector('[data-source="active"] .sq-receipt')).toBeNull();
  await click("backProject");
  expect(onProject).toHaveBeenCalledWith(selected);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(onJump).toHaveBeenCalledWith(27);
  await click("accept", '[data-source="first"]');
  expect(db.pending()).toBe(0);
});

it("keeps direct tasks in the team area and keeps unsent results per task", async () => {
  await act(async () => delegateToSquad({ kind: "direct" }));
  await fill(".sq-dialog textarea", "Independent brief");
  await click("confirm");
  await fill(".sq-heading textarea", "Draft A");
  await act(async () => openSquad({ mode: "group" }));
  await act(async () => openSquad({ mode: "tasks" }));
  await act(async () => screen.querySelector<HTMLButtonElement>(".sq-list-row")!.click());
  expect(screen.querySelector<HTMLTextAreaElement>(".sq-heading textarea")?.value).toBe("Draft A");
  await click("deliverLocal");
  expect(db.tasks(0, true).items[0]?.source.kind).toBe("direct");
  expect(screen.querySelector(".sq-receipt")).toBeNull();
  expect(db.room(0).items).toHaveLength(0);
});

it("revises from a source card, compares versions and validates a short reference against the original entry", async () => {
  const id = crypto.randomUUID();
  await act(async () => {
    await db.commit({ kind: "create", id, source: { kind: "project", ...selected, entryId: "prompt" }, brief: "Scope", criteria: "" });
    await db.commit({ kind: "deliver", id, result: "before" });
  });
  const scope = '[data-source="first"]';
  await click("return", scope);
  await fill(".sq-dialog textarea", "Second edition");
  await click("saveRevision");
  expect((await db.detail(id))?.revision).toBe(2);
  expect(screen.querySelector(".sq-versions")?.textContent).toContain("Second edition");
  await fill(".sq-heading textarea", "after ".repeat(390));
  await click("deliver");
  await click("versions");
  await act(async () => document.querySelector<HTMLButtonElement>(".sq-version-row button")!.click());
  expect(screen.querySelector('[data-diff="add"]')?.textContent).toContain("after");
  expect(screen.querySelector('[data-diff="delete"]')?.textContent).toContain("before");
  await click("accept", scope);
  const card = (await db.receipts(selected))[0]!;
  const reference = await loadSquadReference(card, "p", "first");
  expect(reference?.text.length).toBe(1801);
  expect(await loadSquadReference(card, "p", "active")).toBeUndefined();
  expect(await loadSquadReference({ ...card, revision: 1 }, "p", "first")).toBeUndefined();
  expect(await loadSquadReference({ ...card, status: "delivered" }, "p", "first")).toBeUndefined();
  expect(screen.querySelectorAll(scope + " .sq-receipt")).toHaveLength(1);
});

it("resolves deliberate mentions, rejecting unknown recipients instead of sending to the default model", () => {
  const team = { members: [{ name: "Lead" }, { name: "乙" }] } as SquadTeam;
  expect(squadRecipients(team, "user@foo.bar").members).toEqual(team.members.slice(0,1));
  expect(squadRecipients(team, "@乙，@lead @乙").members).toEqual([...team.members].reverse());
  expect(squadRecipients(team, "＠所有人").members).toEqual(team.members);
  expect(squadRecipients(team, "@乙 @absent").members).toHaveLength(0);
});
