// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SquadApi, SquadChange, SquadMessage } from "@shared/squad";
import { groupRoster, type GroupMember, type SquadModel, type SquadSettings } from "@shared/squad-team";
import type { VoiceInputResult } from "@shared/voice-input";
import { uiI18n, uiText } from "../../lib/i18n";
import * as voiceCapture from "../../lib/voice-capture";
import { useSettingsStore } from "../../stores/settings-store";
import { useTabStore } from "../../stores/tab-store";
import { ConfirmHost } from "../ui/ConfirmDialog";
import SquadPage from "./SquadPage";
import { addressMember, groupChoices, mentionAt, newMember } from "./group-members";
import { delegateToSquad, openSquad, useSquad } from "./state";

const providers = ["Nvidia", "超算互联网Free", "超算互联网Token Plan", "Open Design"];
const names = ["Kimi K3.1 Pro", "GLM 5.3 Flash", "DeepSeek V4.1 Flash", "DeepSeek V4.1 Flash ECO"];
const catalog = names.map((modelName, i): SquadModel => ({
  provider: "custom-" + (1000000 + i), model: "physical-" + i, route: String(i).repeat(64),
  modelName, host: "fixture.invalid", priced: false,
}));
const configs = Object.fromEntries(catalog.map((item, i) => [item.provider, {
  id: item.provider, name: providers[i]!, model: item.model, models: [item.model], presetId: "custom", apiKey: "", createdAt: i,
}]));
const primary = catalog[3]!;
const data = { current: primary.provider, configs };
const choices = groupChoices(catalog, data);
const lead = newMember(choices[3]!, []);
const second = newMember(choices[1]!, [lead]);
const folders = [{ key: "e".repeat(64), name: "Squad", path: "root/Squad" },
  { key: "c".repeat(64), name: "Project", path: "root/Project", projectId: "p" }];
const listeners = new Set<(event: SquadChange) => void>();
let rows: SquadMessage[];
let settings: SquadSettings;
let root: Root, screen: HTMLDivElement;
let api: Pick<SquadApi, "settings" | "room" | "onChanged" | "commit" | "preview" | "catalog" | "workspaces" | "openWorkspace" | "questions" | "questionPage">;
const onProviders = vi.fn();
const onProject = vi.fn();
const render = (active = true) => createElement(Fragment, null, createElement(ConfirmHost),
  createElement(SquadPage, { active, onProviders, onProject }));
function emit(event: SquadChange) { for (const listener of listeners) listener(event); }
function roster(members: GroupMember[]) {
  settings = { team: groupRoster(members), version: crypto.randomUUID() };
  emit({ kind: "settings" });
}
const get = <T extends HTMLElement = HTMLButtonElement>(selector: string) => {
  const item = document.querySelector<T>(selector);
  expect(item, selector).not.toBeNull();
  return item!;
};
const click = async (selector: string) => act(async () => get(selector).click());
const input = () => get<HTMLTextAreaElement>(".chat-input");
async function type(text: string, element: HTMLTextAreaElement | HTMLInputElement = input()) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype.prototype, "value")!.set!.call(element, text);
    element.setSelectionRange(text.length, text.length);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function key(key: string, options?: KeyboardEventInit) {
  await act(async () => { input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...options })); });
}
const send = ".send-btn";
const manage = '.qh-actions > [aria-haspopup="dialog"]';
const permission = ".permission-mode-trigger";
const mode = (value: string) => `.permission-mode-menu [data-permission-mode="${value}"]`;
const menu = ".group-recipients";

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  useSettingsStore.setState({ apiProviders: data, chatPermissionMode: "standard" });
  useTabStore.setState({ tabs: [], activeTabId: null });
  useSquad.setState({ view: { mode: "group" }, dialog: undefined });
  rows = [];
  settings = { version: null, team: null };
  api = {
    settings: async () => settings,
    room: async page => ({ items: rows.slice().reverse().slice(page * 30, page * 30 + 30).reverse(), more: rows.length > (page + 1) * 30 }),
    catalog: async () => catalog, workspaces: async () => folders, openWorkspace: vi.fn(async () => {}),
    preview: async () => [],
    questions: async text => ({ items: rows.filter(row => row.text.includes(text)).map(row => ({
      id: row.sequence!, text: row.text, timestamp: row.createdAt,
    })), more: false }),
    questionPage: async id => Math.floor((rows.length - id) / 30),
    onChanged: callback => { listeners.add(callback); return () => { listeners.delete(callback); }; },
    commit: vi.fn<SquadApi["commit"]>(async command => {
      if (command.kind === "members") roster(command.members);
      if (command.kind === "chat") {
        if (command.initial) roster(command.initial);
        rows = [...rows, { id: command.id, text: command.text, receipts: [], createdAt: Date.now(), sequence: rows.length + 1 }];
        emit({ kind: "message" });
      }
    }),
  };
  vi.stubGlobal("electronAPI", { squad: api, platform: "win32" });
  screen = document.createElement("div");
  document.body.append(screen);
  root = createRoot(screen);
  await act(async () => root.render(render()));
});
afterEach(async () => {
  await act(async () => root.unmount());
  screen.remove();
  expect(listeners.size).toBe(0);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([
  { gapWidth: 24, target: ".voice-input-trigger" },
  { gapWidth: 144, target: ".inp-gap" },
])("shows voice feedback in $target with a $gapWidth px gap and keeps the latest recipient", async ({ gapWidth, target }) => {
  await act(async () => root.render(render(false)));
  let finish!: (result: VoiceInputResult) => void;
  const transcribe = vi.fn(() => new Promise<VoiceInputResult>(resolve => { finish = resolve; }));
  Object.assign(window.electronAPI, { voiceInput: { configured: async () => true, onConfigured: () => () => {}, transcribe } });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.spyOn(voiceCapture, "startVoiceCapture").mockResolvedValueOnce({ level: () => 0, stop: async () => new ArrayBuffer(64) });
  await act(async () => root.render(render()));
  await act(async () => roster([lead, second]));
  const initialPlaceholder = input().placeholder;
  Object.defineProperty(get(".chat-input-field"), "clientWidth", { value: 480 });
  Object.defineProperty(get(".inp-gap"), "clientWidth", { value: gapWidth });
  const wave = (container: string, phase: "recording" | "transcribing") =>
    screen.querySelector(`${container} .voice-waveform[data-phase="${phase}"] ${phase === "recording" ? ".voice-live-wave" : ".voice-transcription"}`);
  await type("原草稿");
  await click(".voice-input-trigger");
  expect(wave(target, "recording")).not.toBeNull();
  expect(input().placeholder).toBe(initialPlaceholder);
  expect(input().value).toBe("原草稿");
  expect(screen.querySelector(".voice-input-settings, .voice-input-status, .chat-input-placeholder")).toBeNull();
  expect(get(".input-top").childElementCount).toBe(1);
  await click(".voice-input-trigger");
  expect(transcribe).toHaveBeenCalledOnce();
  expect(wave(target, "transcribing")).not.toBeNull();
  await type("");
  expect(wave(".chat-input-field", "transcribing")).not.toBeNull();
  expect(input().placeholder).toBe(initialPlaceholder);
  expect(get(".chat-input-field").textContent).not.toContain(uiText("voiceInput.transcribing"));
  await type("@GLM 请核对");
  expect(wave(target, "transcribing")).not.toBeNull();
  expect(screen.querySelectorAll(".voice-waveform")).toHaveLength(1);
  await act(async () => finish({ ok: true, text: "第二段" }));
  expect(screen.querySelector(".voice-waveform")).toBeNull();
  expect(transcribe).toHaveBeenCalledOnce();
  expect(api.commit).not.toHaveBeenCalled();
  expect(input().value).toBe("@GLM 请核对\n第二段");
  expect(get(menu).title).toContain("GLM 5.3 Flash");
  await key("Enter", { ctrlKey: true, altKey: true });
  expect(api.commit).not.toHaveBeenCalled();
  await key("Enter");
  expect(api.commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "chat", text: "@GLM 请核对\n第二段" }));
  expect(get(".composer-send-group .voice-input-trigger").compareDocumentPosition(get(send))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it("opens straight into chat, uses the configured default, keeps IME and multiline edits, and never offers tasks or budgets", async () => {
  await act(async () => { openSquad({ mode: "tasks" }); delegateToSquad({ kind: "direct" }); });
  expect(useSquad.getState()).toMatchObject({ view: { mode: "group" }, dialog: undefined });
  expect(screen.querySelectorAll(".qh-actions > button")).toHaveLength(3);
  expect(screen.textContent).not.toMatch(/预算|团队协作|新建任务|custom-/);
  expect(get(menu).title).toContain("Open Design / DeepSeek V4.1 Flash ECO");
  expect(api.commit).not.toHaveBeenCalled();
  await type("写下说明");
  await key("Enter", { isComposing: true });
  await key("Enter", { shiftKey: true });
  expect(api.commit).not.toHaveBeenCalled();
  await key("Enter");
  expect(api.commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: "chat", version: null, initial: [lead], execution: { mode: "standard", workspace: folders[0]!.key },
  }));
  expect(input().value).toBe("");
  expect(get(".msg-bubble-user").textContent).toContain("写下说明");
});

it.each(["zh-CN", "en"])("invites the team and explicitly changes the strategy without submitting the draft in %s", async locale => {
  await act(async () => { await uiI18n.changeLanguage(locale); roster([lead, second]); });
  await type("保留我的需求");
  await click('[data-strategy="review"]');
  expect(get('[data-strategy="review"]').textContent).toContain(uiText("squad.strategy.selfReview"));
  expect(get(".group-strategy-hint").textContent).toBe(uiText("squad.strategy.selfReviewHelp"));
  expect(input().value).toBe("保留我的需求");
  await click(".group-invite-all");
  expect(input().value).toBe("@" + uiText("squad.allTag") + " 保留我的需求");
  expect(get('[data-strategy="review"]').textContent).toContain(uiText("squad.strategy.review"));
  expect(get('[data-strategy="review"]').getAttribute("aria-pressed")).toBe("true");
  expect(api.commit).not.toHaveBeenCalled();
  await key("Enter");
  expect(api.commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: "chat", strategy: "review", text: "@" + uiText("squad.allTag") + " 保留我的需求",
  }));
  expect(input().value).toBe("");
  expect(get(menu).title).not.toContain(second.name);
});

it("shows the reply audience before submitting and never sends an empty @all tag", async () => {
  await act(async () => roster([lead, second]));
  await click(".group-invite-all");
  expect(get(send).disabled).toBe(true);
  await key("Enter");
  expect(api.commit).not.toHaveBeenCalled();
  await type("@所有人 评估方案");
  await click(".group-invite-all");
  expect(input().value).toBe("@" + lead.name + " 评估方案");
  await click(".group-lineup button:nth-child(2)");
  expect(input().value).toBe("@" + second.name + " 评估方案");
  expect(api.commit).not.toHaveBeenCalled();
});

it("keeps discussion tool-free through a folder change without making the next action permanently read-only", async () => {
  await act(async () => roster([lead, second]));
  await click('[data-strategy="discuss"]');
  await click(".group-folder");
  await click('.group-workspaces [role="menuitemradio"]:nth-of-type(2)');
  expect(screen.querySelector(permission)).toBeNull();
  expect(get(".group-no-tools").title).toMatch(/不会调用/);
  await type("@所有人 修改主页的布局");
  await key("Enter");
  expect(api.commit).toHaveBeenLastCalledWith(expect.objectContaining({
    kind: "chat", strategy: "discuss", execution: { workspace: folders[1]!.key, mode: "readonly" },
  }));
  await click('[data-strategy="auto"]');
  await type("@所有人 核对项目代码");
  expect(get(permission).disabled).toBe(true);
  expect(get(permission).textContent).toBe(uiText("squad.phase.inspect"));
  expect(get(permission).textContent).not.toContain("旧配置");
  expect(get(".group-strategy-hint").textContent).toContain("只读");
  await type("@所有人 修改主页的布局");
  expect(get(permission).disabled).toBe(false);
  await key("Enter");
  expect(api.commit).toHaveBeenLastCalledWith(expect.objectContaining({
    kind: "chat", strategy: "auto", execution: { workspace: folders[1]!.key, mode: "standard" },
  }));
});

it("never restores full access after entering discussion, even for the same recipients", async () => {
  await click(permission);
  await click(mode("full"));
  const confirm = Array.from(document.querySelectorAll("button")).find(button =>
    button.textContent === uiText("ui.permission-confirmation.confirmFullAccess"));
  await act(async () => confirm!.click());
  await click('[data-strategy="discuss"]');
  await click('[data-strategy="review"]');
  await type("检查一下这个方案");
  await key("Enter");
  expect(api.commit).toHaveBeenLastCalledWith(expect.objectContaining({
    strategy: "review", execution: { workspace: folders[0]!.key, mode: "standard" },
  }));
});

it("adds a model in one click, supports @ keyboard selection, and shows provider names and marks rather than routing ids", async () => {
  await click(manage);
  expect(document.querySelectorAll(".group-picker img")).toHaveLength(4);
  expect(get(".group-picker").textContent).not.toMatch(/custom-|预算/);
  for (const name of providers) expect(get(".group-picker").textContent).toContain(name);
  await type("GLM", get<HTMLInputElement>(".group-picker input[type=search]"));
  await click(".group-choices button");
  expect(settings.team?.members.map(member => member.name)).toEqual([lead.name, second.name]);
  expect(api.commit).toHaveBeenCalledExactlyOnceWith({ kind: "members", version: null, members: [lead, second] });
  await click(manage);
  await type("@");
  await key("ArrowDown");
  await key("Enter");
  expect(input().value).toBe("@GLM ");
  await type("@GLM 写下说明");
  expect(get(menu).title).toContain("超算互联网Free / GLM 5.3 Flash");
  await click(send);
  expect(api.commit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "chat", text: "@GLM 写下说明" }));
});

it("invites and addresses a configured model straight from the composer without submitting the draft", async () => {
  await type("帮忙看一下 @Nvi");
  const option = get("[data-invite]");
  expect(option.textContent).toContain("Nvidia");
  expect(option.textContent).toContain("Kimi K3.1 Pro");
  expect(document.querySelector(".group-notice")).toBeNull();
  await key("Enter");
  expect(input().value).toBe("帮忙看一下 @Kimi ");
  expect(api.commit).toHaveBeenCalledExactlyOnceWith({ kind: "members", version: null,
    members: [lead, newMember(choices[0]!, [lead])] });
  expect(get(menu).title).toContain("Nvidia");
  expect(document.querySelector(".group-notice")).toBeNull();
  expect(get(send).disabled).toBe(false);
  await key("Enter");
  expect(api.commit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "chat", text: "帮忙看一下 @Kimi" }));
});

it("preserves edits made while adding a member and leaves a failed invitation unsent", async () => {
  let finish!: () => void;
  api.commit = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  await type("@Kimi");
  await key("Enter");
  await type("继续输入");
  await act(async () => finish());
  expect(input().value).toBe("继续输入");
  api.commit = vi.fn(async () => { throw Error("SQUAD_CONFLICT"); });
  await type("@Kimi");
  await key("Enter");
  expect(get(".group-notice").textContent).toContain(uiText("squad.conflict"));
  expect(input().value).toBe("@Kimi");
  expect(get(send).disabled).toBe(true);
  expect(rows).toHaveLength(0);
});

it("retains the draft and blocks a silently changed recipient, including a change while the tab is inactive", async () => {
  await type("Private draft");
  await act(async () => root.render(render(false)));
  expect(listeners.size).toBe(0);
  roster([second]);
  await act(async () => root.render(render()));
  expect(input().value).toBe("Private draft");
  expect(screen.textContent).toContain(uiText("squad.teamChanged"));
  expect(get(send).disabled).toBe(true);
  await key("Enter");
  expect(api.commit).not.toHaveBeenCalled();
  await click(".group-notice button");
  expect(get(send).disabled).toBe(false);
  await type("@Unknown 整理文档");
  await key("Enter");
  expect(api.commit).not.toHaveBeenCalled();
});

it("keeps stale-audience confirmation in force when quoting history", async () => {
  rows = [{ id: crypto.randomUUID(), createdAt: Date.now(), receipts: [], text: "Earlier user message" }];
  await act(async () => { emit({ kind: "message" }); roster([lead, second]); });
  await type("Personal draft");
  await act(async () => roster([{ ...newMember(choices[0]!, []), name: lead.name }, second]));
  expect(get(send).disabled).toBe(true);
  await act(async () => get(".group-message").focus());
  await click('[aria-label="' + uiText("squad.quote") + '"]');
  expect(get(".group-notice").textContent).toContain(uiText("squad.teamChanged"));
  await key("Enter");
  expect(api.commit).not.toHaveBeenCalled();
});

it("respects audience switches with punctuation and blocks remaining inline group mentions", async () => {
  await act(async () => roster([lead, second]));
  await type("@所有人。请检查项目");
  await click(".group-invite-all");
  expect(input().value).toBe("@" + lead.name + " 请检查项目");
  expect(get(menu).title).not.toContain(second.name);
  await type("请 @所有人 检查项目");
  await click(".group-invite-all");
  expect(get(send).disabled).toBe(true);
  expect(get(".group-notice").textContent).toContain(uiText("squad.teamChanged"));
  await key("Enter");
  expect(api.commit).not.toHaveBeenCalled();
  await type("@" + lead.name + " 请检查项目");
  expect(get(send).disabled).toBe(false);
});

it("cancels pending capture when the composer is hidden by Squad Live", async () => {
  await act(async () => root.render(render(false)));
  const transcribe = vi.fn();
  Object.assign(window.electronAPI, { voiceInput: { configured: async () => true, onConfigured: () => () => {}, transcribe } });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const capture = vi.spyOn(voiceCapture, "startVoiceCapture")
    .mockResolvedValueOnce({ level: () => 0, stop: async () => new ArrayBuffer(64) });
  await act(async () => root.render(render()));
  await click(".voice-input-trigger");
  expect(capture).toHaveBeenCalledOnce();
  await click(".sl-trigger");
  expect(get(".voice-input-trigger").disabled).toBe(true);
  expect(get(".voice-input-trigger").dataset.phase).toBe("idle");
  expect(transcribe).not.toHaveBeenCalled();
});

it("changes the generated nickname with the model but keeps a member's chosen nickname", async () => {
  await click(manage);
  const switcher = '.group-picker-member [aria-label="' + uiText("squad.switchModel") + '"]';
  await click(switcher);
  await click(".group-choices button");
  expect(settings.team?.members[0]?.name).toBe("Kimi");
  await click('.group-picker-member [aria-label="' + uiText("squad.rename", { name: "Kimi" }) + '"]');
  await type("小川", get<HTMLInputElement>(".group-rename input"));
  await click('.group-rename [type="submit"]');
  expect(settings.team?.members[0]?.name).toBe("小川");
  await click(switcher);
  await click(".group-choices button");
  expect(settings.team?.members[0]).toMatchObject({ name: "小川", provider: second.provider });
  expect(get(".group-picker-member").textContent).toContain("超算互联网Free");
});

it("does not revive earlier full access after switching the first recipient away and back", async () => {
  await act(async () => roster([lead, second]));
  await click(permission);
  await click(mode("full"));
  const confirm = Array.from(document.querySelectorAll("button")).find(item =>
    item.textContent === uiText("ui.permission-confirmation.confirmFullAccess"));
  await act(async () => confirm!.click());
  expect(get(permission).textContent).toContain(uiText("ui.ChatInput.fullAccess"));
  await type("@G");
  expect(document.querySelector(".group-recipient-menu")).not.toBeNull();
  expect(document.querySelector(".group-notice")).toBeNull();
  await key("Enter");
  expect(input().value).toBe("@GLM ");
  expect(get(permission).textContent).toContain(uiText("ui.ChatInput.standard"));
  await type("写入内容");
  await key("Enter");
  expect(api.commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    execution: { mode: "standard", workspace: folders[0]!.key },
  }));
});

it("requires confirmation for full access, resets it on project change and sends the selected folder and permission", async () => {
  await click(permission);
  expect(document.querySelectorAll(".permission-mode-option")).toHaveLength(3);
  await click(mode("full"));
  expect(get(permission).textContent).toContain(uiText("ui.ChatInput.standard"));
  const confirm = Array.from(document.querySelectorAll("button")).find(item =>
    item.textContent === uiText("ui.permission-confirmation.confirmFullAccess"));
  await act(async () => confirm!.click());
  expect(get(permission).textContent).toContain(uiText("ui.ChatInput.fullAccess"));
  await click(".group-folder");
  await click('.group-workspaces [role="menuitemradio"]:nth-of-type(2)');
  expect(get(permission).textContent).toContain(uiText("ui.ChatInput.standard"));
  await click(permission);
  await click(mode("auto-review"));
  await type("查看项目");
  await click(send);
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({ execution: { mode: "auto-review", workspace: folders[1]!.key } }));
});

it("keeps a late read-only default until this group explicitly chooses a new mode", async () => {
  await act(async () => useSettingsStore.setState({ chatPermissionMode: "readonly" }));
  expect(get(permission).textContent).toBe("只读（旧配置）");
  await act(async () => useSettingsStore.setState({ chatPermissionMode: "standard" }));
  await click(permission);
  expect(document.querySelector(mode("readonly"))).toBeNull();
  await click(permission);
  await type("查看项目");
  await click(send);
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({ execution: { mode: "readonly", workspace: folders[0]!.key } }));
  await click(permission);
  await click(mode("standard"));
  expect(get(permission).textContent).toBe("标准");
});

it("renders history with Markdown, quotes, folded activity, current provider names and no raw IDs or amounts", async () => {
  const id = crypto.randomUUID();
  rows = [{ id, text: "**已写入**", createdAt: Date.now(), receipts: [],
    speaker: { name: lead.name, role: "lead", model: lead.model, provider: lead.provider, responseModel: "raw-id",
      actions: [{ tool: "write", state: "ok", label: "readme.txt" }] } }];
  await act(async () => { emit({ kind: "message" }); });
  expect(get(".msg-conclusion strong").textContent).toBe("已写入");
  expect(get(".msg-assistant-identity").textContent).toContain("Open Design");
  expect(screen.textContent).not.toMatch(/custom-|raw-id|费用|预算/);
  await click(".execution-process-toggle");
  expect(get(".group-execution").textContent).toContain("readme.txt");
  await act(async () => get(".group-message").focus());
  await click('[aria-label="' + uiText("squad.quote") + '"]');
  expect(input().value).toBe("@" + lead.name + " ");
  expect(get(".mlin-reply-excerpt").textContent).toContain("已写入");
  await type("继续");
  await click(send);
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({ quote: id }));
});

it("shows the failing provider inline and recontacts only that member without restoring full access", async () => {
  const id = crypto.randomUUID();
  rows = [{ id: crypto.randomUUID(), text: "", local: true, createdAt: Date.now(), receipts: [], failure: {
    ...second, runId: id, role: "maker", callId: crypto.randomUUID(), phase: "answer", problem: "request",
    reason: "rate_limit", original: "@所有人 比较两个方案", mode: "full", workspace: folders[0]!.key,
  } }];
  await act(async () => { roster([lead, second]); emit({ kind: "message" }); });
  expect(get(".group-failure").textContent).toContain(uiText("squad.reason.rate_limit"));
  expect(get(".msg-assistant-identity").textContent).toContain("超算互联网Free");
  await click(".group-failure button");
  expect(api.commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: "chat", text: "@" + second.name + " " + uiText("squad.retryReview"), quote: id,
    execution: { workspace: folders[0]!.key, mode: "readonly" },
  }));
});

it("keeps retries in the original workspace, never overwrites a draft and requires explicit send for a failed writer", async () => {
  const runId = crypto.randomUUID();
  rows = [{ id: crypto.randomUUID(), text: "", local: true, createdAt: Date.now(), receipts: [], failure: {
    ...second, runId, role: "maker", callId: crypto.randomUUID(), phase: "execute", problem: "request",
    original: "@所有人 创建说明文件", mode: "full", workspace: folders[1]!.key,
  } }];
  await act(async () => { roster([lead, second]); emit({ kind: "message" }); });
  await click(".group-failure button");
  expect(input().value).toBe("");
  await click(".group-folder");
  await click('.group-workspaces [role="menuitemradio"]:nth-of-type(2)');
  await type("未完成输入");
  await click(".group-failure button");
  expect(input().value).toBe("未完成输入");
  await type("");
  await click('[data-strategy="discuss"]');
  await click(".group-failure button");
  expect(input().value).toContain("@" + second.name + " ");
  expect(get(".mlin-reply-preview").textContent).toContain("创建说明文件");
  expect(api.commit).not.toHaveBeenCalled();
  await key("Enter");
  expect(api.commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    strategy: "discuss", quote: runId, execution: { workspace: folders[1]!.key, mode: "readonly" },
  }));
});

it("can repair the exact failing member from legacy history and keeps interrupted files visible", async () => {
  const id = crypto.randomUUID();
  const action = { tool: "write", label: "index.html", state: "ok" } as const;
  rows = [{ id, text: "@所有人 创建房间", createdAt: Date.now(), receipts: [], turn: {
    id, status: "paused", names: [lead.name, second.name], problem: "request",
    spent: { tokens: 0, usd: 0, unknown: true, estimated: true },
    failures: [{ ...second, role: "maker", callId: crypto.randomUUID(), phase: "answer", problem: "request" }],
  } }, { id: crypto.randomUUID(), text: "", receipts: [], createdAt: Date.now(),
    speaker: { ...lead, role: "lead", actions: [action], interrupted: true },
    files: [{ workspace: folders[0]!.key, path: "index.html", bytes: 42, previewable: true }] }];
  await act(async () => { roster([lead, second]); emit({ kind: "message" }); });
  expect(get(".group-failure").textContent).toContain(uiText("squad.reason.request"));
  expect(get(".msg-assistant-identity").textContent).toContain(second.name);
  expect(get(".squad-file-card").textContent).toContain("index.html");
  expect(get(".execution-process-toggle").textContent).toContain(uiText("squad.interruptedActions", { count: 1 }));
  await click(".group-failure button:nth-child(2)");
  expect(get(".group-picker-member[data-replacing]").textContent).toContain(second.name);
  expect(get<HTMLInputElement>(".group-picker input[type=search]").placeholder).toBe(uiText("squad.searchReplace"));
  expect(api.commit).not.toHaveBeenCalled();
});

it("keeps a coordinator contact suggestion editable until explicitly sent", async () => {
  rows = [{ id: crypto.randomUUID(), text: "请确认", createdAt: Date.now(), receipts: [], speaker: {
    ...lead, role: "lead", contact: { to: second.name, ask: "完成了吗？" },
  } }];
  await act(async () => { roster([lead, second]); emit({ kind: "message" }); });
  await click(".group-contact");
  expect(input().value).toBe("@" + second.name + " 完成了吗？");
  expect(api.commit).not.toHaveBeenCalled();
  await key("Enter");
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({ kind: "chat", text: input().defaultValue || "@" + second.name + " 完成了吗？" }));
});

it("keeps an in-flight quote scoped to the active audience and sends the recipient snapshot", async () => {
  const id = crypto.randomUUID();
  rows = [{ id, text: "@所有人 开始", createdAt: Date.now(), receipts: [], turn: {
    id, names: [lead.name, second.name], status: "running", spent: { tokens: 9, usd: 0, unknown: true, estimated: true },
  } }];
  await act(async () => { roster([lead, second]); emit({ kind: "message" }); });
  await act(async () => get(".group-message").focus());
  await click('[aria-label="' + uiText("squad.quote") + '"]');
  expect(screen.textContent).not.toContain(uiText("squad.teamChanged"));
  await type("换成夜景");
  await key("Enter");
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({
    kind: "interject", runId: id, quote: id, audience: [lead.name, second.name],
  }));
  await type("@" + second.name + " 只问你");
  await key("Enter");
  expect(api.commit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "interject", audience: [second.name] }));
});

it("keeps stop accessible while typing a follow-up, disables permission changes, and displays the streamed draft", async () => {
  const id = crypto.randomUUID();
  rows = [{ id, text: "Go", createdAt: Date.now(), receipts: [], turn: {
    id, names: [lead.name], status: "running", spent: { tokens: 9, usd: 0, unknown: true, estimated: true },
  } }];
  const primaryButton = get(send);
  api.preview = async () => [{ id, text: "还在编辑", name: lead.name }];
  await act(async () => { emit({ kind: "message" }); });
  expect(screen.textContent).toContain("还在编辑");
  expect(get(".send-btn.is-stop")).toBe(primaryButton);
  expect(primaryButton.dataset.running).toBe("true");
  await type("下一条");
  await key("Enter");
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({ kind: "interject", runId: id, delivery: "steer", text: "下一条" }));
  expect(input().value).toBe("");
  await type("排队处理");
  await key("Enter", { ctrlKey: true });
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({ kind: "interject", runId: id, delivery: "queue", text: "排队处理" }));
  await type("草稿");
  expect(get(permission).disabled).toBe(true);
  await click(".send-btn.is-stop");
  expect(api.commit).toHaveBeenLastCalledWith({ kind: "stop", id });
  expect(input().value).toBe("草稿");
});

it.each(["zh-CN", "en"])("labels truncated replies once, including older interruptions, in %s", async locale => {
  await act(async () => { await uiI18n.changeLanguage(locale); roster([lead]); });
  const id = crypto.randomUUID();
  const turn = { id, names: [lead.name], status: "paused", problem: "truncated",
    spent: { tokens: 99, usd: 0, unknown: true, estimated: false } } as const;
  const question = { id, text: "Scene", createdAt: Date.now(), receipts: [] };
  const action = { tool: "ls", label: ".", state: "ok" } as const;
  rows = [{ ...question, turn: { ...turn, names: [lead.name], interruptedActions: [action] } }];
  await act(async () => emit({ kind: "message" }));
  expect(get(".group-issue").textContent).toBe(uiText("squad.outputLimit"));
  await click(".execution-process-toggle");
  expect(get(".group-execution li").dataset.state).toBe("ok");
  const answer: SquadMessage = { id: crypto.randomUUID(), text: "Partial scene", createdAt: Date.now(), receipts: [],
    speaker: { ...lead, role: "lead", truncated: true, actions: [action] } };
  rows = [{ ...question, turn: { ...turn, names: [lead.name], hasTruncatedReply: true } }, answer];
  await act(async () => emit({ kind: "message" }));
  expect(screen.querySelectorAll(".group-issue")).toHaveLength(1);
  expect(get(".group-issue").textContent).toBe(uiText("squad.partialReply"));
  expect(screen.textContent).not.toContain(uiText("squad.noReply"));
  await act(async () => get(".group-message:last-of-type").focus());
  await click('.group-message:last-of-type [aria-label="' + uiText("squad.quote") + '"]');
  expect(input().value).toBe("@" + lead.name + " ");
  expect(get(".mlin-reply-excerpt").textContent).toContain("Partial scene");
  rows = [rows[0]!, { ...answer, text: "" }];
  await act(async () => emit({ kind: "message" }));
  expect(get(".group-issue").textContent).toBe(uiText("squad.outputLimit"));
  expect(screen.querySelector(".group-message:last-of-type .msg-conclusion")).toBeNull();
});

it("retains visible text and a stop control while the model resumes", async () => {
  const id = crypto.randomUUID();
  rows = [{ id, text: "Go", createdAt: Date.now(), receipts: [], turn: {
    id, names: [lead.name], status: "running", spent: { tokens: 9, usd: 0, unknown: true, estimated: true },
  } }];
  api.preview = async () => [{ id, text: "已完成第一步", name: lead.name, continuing: true }];
  await act(async () => emit({ kind: "message" }));
  expect(screen.textContent).toContain("已完成第一步");
  expect(get(".group-thinking").textContent).toBe(uiText("squad.continuing"));
  await click(".send-btn.is-stop");
  expect(api.commit).toHaveBeenCalledExactlyOnceWith({ kind: "stop", id });
});

it("keeps interrupted older messages readable without showing inactive budget settings", async () => {
  const id = crypto.randomUUID();
  rows = [{ id, text: "原消息", createdAt: Date.now(), receipts: [], turn: {
    id, names: [lead.name], status: "paused", problem: "budget", spent: { tokens: 1, usd: 2, unknown: false, estimated: true },
  } }];
  await act(async () => emit({ kind: "message" }));
  expect(screen.textContent).toContain("原消息");
  expect(get(".group-issue").textContent).toBe(uiText("squad.noReply"));
  expect(screen.textContent).not.toMatch(/预算|费用|额度|委派/);
});

it("keeps the selected coordinator independent of mention order and replaces leading names with Chinese punctuation", async () => {
  await act(async () => roster([lead, second]));
  await type("@GLM、@DeepSeek：改一下");
  expect(get(menu).title).toContain(uiText("squad.allHelp", { name: lead.name }));
  await click(menu);
  await click(".group-recipient-menu [role=option]");
  expect(input().value).toBe("@DeepSeek 改一下");
  expect(get(menu).title).not.toContain("GLM");
});

it("jumps from a peer response to the original question without starting a new request", async () => {
  rows = [
    { id: crypto.randomUUID(), text: "@GLM 是哪个文件？", sequence: 7, receipts: [], createdAt: Date.now(),
      speaker: { ...lead, role: "lead", phase: "challenge" } },
    { id: crypto.randomUUID(), text: "在入口文件中", sequence: 8, receipts: [], createdAt: Date.now(),
      speaker: { ...second, role: "maker", phase: "answer", inReplyTo: { name: lead.name, sequence: 7 } } },
  ];
  await act(async () => { roster([lead, second]); emit({ kind: "message" }); });
  expect(get(".group-reply-origin").textContent).toContain(lead.name);
  await click(".group-reply-origin");
  expect(get(".group-message[data-highlighted]").textContent).toContain("是哪个文件");
  expect(api.commit).not.toHaveBeenCalled();
});

it("finds and focuses an earlier question that is outside the loaded page", async () => {
  rows = Array.from({ length: 66 }, (_, index) => ({
    id: crypto.randomUUID(), createdAt: Date.now(), receipts: [], sequence: index + 1, text: "old-item-" + (index + 1),
  }));
  await act(async () => { emit({ kind: "message" }); });
  expect(screen.querySelectorAll(".group-message")).toHaveLength(30);
  await click(".qh-trigger-btn");
  await type("old-item-2", get<HTMLInputElement>("input[placeholder]"));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); });
  const result = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.endsWith("old-item-2"));
  await act(async () => result!.click());
  expect(get("[data-highlighted] .msg-bubble-user").textContent).toBe("old-item-2");
  await click(".new-msg-bubble");
  expect(get(".group-message:last-child").textContent).toContain("old-item-66");
});

it("handles collisions, fullwidth mentions, addresses and email safely", () => {
  expect(newMember(choices[2]!, [lead]).name).toBe(lead.name + "2");
  expect(mentionAt("hi a@b", 6)).toBeUndefined();
  expect(mentionAt("name@work.test", 14)).toBeUndefined();
  for (const example of ["代码 `call @G", "转述 “@G", "```txt\n@G", "引用\n> @G"]) {
    expect(mentionAt(example, example.length)).toBeUndefined();
  }
  expect(addressMember("@A @B hello", "C")).toBe("@C hello");
  expect(addressMember("  ＠甲，@乙：你好", "丙")).toBe("@丙 你好");
  expect(addressMember("给 ＠阿 参考", "阿宏", mentionAt("给 ＠阿 参考", 4))).toBe("给 @阿宏 参考");
});

it("prepares the original quoted goal with the same recipients and waits for explicit send", async () => {
  const id = crypto.randomUUID(), goal = crypto.randomUUID();
  await act(async () => {
    roster([lead,second]);
    rows = [{ id, text: "@所有人 嗯哼", quote: "改造海边房间", receipts: [], createdAt: Date.now(),
      turn: { id, status: "done", names: [lead.name,second.name], quotedGoalId: goal,
        workspace: folders[0]!.key, spent: { tokens: 10, usd: 0, estimated: false, unknown: true } } }];
    emit({ kind: "message" });
  });
  await click(".group-notice button");
  expect(input().value).toBe("@"+lead.name+" @"+second.name+" 执行");
  expect(api.commit).not.toHaveBeenCalled();
  await click(send);
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({ kind:"chat", quote:goal }));
});

it("never offers the initial plan after a queued topic, a local ping or a model change with the same name", async () => {
  const id = crypto.randomUUID();
  const row: SquadMessage = { id, text: "@所有人 只讨论海报", receipts: [], createdAt: Date.now(), groupRunId: id,
    turn: { id, status: "done", strategy: "discuss", names: [lead.name, second.name], audience: [lead, second],
      workspace: folders[0]!.key, spent: { tokens: 23, usd: 0, estimated: false, unknown: true } } };
  await act(async () => { roster([lead, second]); rows = [row]; emit({ kind: "message" }); });
  expect(get(".group-notice button").textContent).toBe(uiText("squad.runPlan"));
  await act(async () => { roster([lead, { ...newMember(choices[0]!, [lead]), name: second.name }]); });
  expect(screen.querySelector(".group-notice button")).toBeNull();
  await act(async () => { roster([lead, second]); rows = [{ ...row, text: "@所有人 你好" }]; emit({ kind: "message" }); });
  expect(screen.querySelector(".group-notice button")).toBeNull();
  await act(async () => {
    rows = [row, { id: crypto.randomUUID(), groupRunId: id, text: "另一个话题", createdAt: Date.now(), receipts: [],
      interjection: { delivery: "queue", status: "sent" } }];
    emit({ kind: "message" });
  });
  expect(screen.querySelector(".group-notice button")).toBeNull();
  expect(screen.textContent).toContain(uiText("squad.strategy.noteQueue"));
});

it("shows live work and folds only intermediate replies, preserving attachments and the final conclusion", async () => {
  const id = crypto.randomUUID();
  const row: SquadMessage = { id, groupRunId: id, text: "@所有人 更新", receipts: [], createdAt: Date.now(),
    turn: { id, status: "running", strategy: "auto", names: [lead.name, second.name], queued: 1,
      active: [{ name: lead.name, phase: "inspect" }, { name: second.name, phase: "inspect" }],
      workspace: folders[0]!.key, spent: { tokens: 42, usd: 0, estimated: false, unknown: true } } };
  await act(async () => { roster([lead, second]); rows = [row]; emit({ kind: "message" }); });
  expect(get(".group-progress").textContent).toContain("并行");
  expect(get(".group-progress").textContent).toContain("1 条排队");
  await click(".group-pause");
  expect(api.commit).toHaveBeenCalledWith(expect.objectContaining({ kind: "interject", delivery: "steer", runId: id, text: "暂停" }));
  const speaker = { ...lead, role: "lead" } as const;
  const entry = { groupRunId: id, receipts: [], createdAt: Date.now() };
  await act(async () => {
    rows = [{ ...row, turn: { ...row.turn!, status: "done" } },
      { ...entry, id: "step1", speaker: { ...speaker, phase: "plan" }, text: "准备分工" },
      { ...entry, id: "step2", speaker: { ...speaker, phase: "execute" }, text: "文件已保存",
        files: [{ workspace: folders[0]!.key, bytes: 10, path: "index.html", previewable: true }] },
      { ...entry, id: "step3", speaker: { ...speaker, phase: "review" }, text: "最终结论" }];
    emit({ kind: "message" });
  });
  await click(".group-round-fold");
  expect(screen.textContent).not.toContain("准备分工");
  expect(screen.textContent).toContain("最终结论");
  expect(screen.textContent).toContain("index.html");
  await click(".group-round-fold");
  expect(screen.textContent).toContain("准备分工");
});
