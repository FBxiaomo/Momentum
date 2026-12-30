// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SquadApi } from "@shared/squad";
import { groupFocuses, groupRoster, squadOperation, type GroupMember, type SquadModel } from "@shared/squad-team";
import { uiI18n, uiText } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { groupChoices, newMember, roomMembers } from "./group-members";
import { MemberPicker } from "./TeamDialog";

const catalog = ["Atlas", "Nova", "Orchid", "Ember", "Nova Ultra"].map((modelName, i): SquadModel => ({
  provider: "custom-" + (1200000 + i), model: "physical-" + i, modelName, host: "fixture.invalid", priced: false,
  route: String(i).repeat(64),
}));
const data = { current: catalog[0]!.provider, configs: Object.fromEntries(catalog.map((model, i) => [model.provider, {
  id: model.provider, name: "Desk " + i, model: model.model, models: [model.model], presetId: "custom", apiKey: "", createdAt: i,
}])) };
const choices = groupChoices(catalog, data);
const lead = newMember(choices[0]!, []);
const second: GroupMember = { ...newMember(choices[1]!, [lead]), focus: "review" };
const props = () => ({
  members: [lead, second], version: crypto.randomUUID(), choices, busy: false, close: vi.fn(), onProviders: vi.fn(), select: vi.fn(),
  anchor: { current: document.createElement("button") },
});
let options: ComponentProps<typeof MemberPicker>;
let root: Root, container: HTMLDivElement;
const commit = vi.fn<SquadApi["commit"]>();
function get<T extends HTMLElement = HTMLButtonElement>(selector: string) {
  const element = document.querySelector<T>(".team-picker " + selector);
  expect(element, selector).not.toBeNull();
  return element!;
}
async function click(selector: string) { await act(async () => get(selector).click()); }
async function key(target: HTMLElement, key: string, extra?: KeyboardEventInit) {
  await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra })); });
}
async function type(target: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function show(next: Partial<typeof options> = {}) {
  options = { ...options, ...next };
  await act(async () => root.render(createElement(MemberPicker, options)));
}
const search = () => get<HTMLInputElement>('input[type="search"]');
const name = () => get<HTMLInputElement>(".team-name input");
const save = '.group-rename [type="submit"]';
const switcher = '.team-actions [aria-label="' + uiText("squad.switchModel") + '"]';
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  useSettingsStore.setState({ apiProviders: data });
  container = document.createElement("div");
  root = createRoot(container);
  options = props();
  document.body.append(container, options.anchor.current!);
  vi.stubGlobal("electronAPI", { squad: { commit } });
  commit.mockReset().mockImplementation(async command => {
    const parsed = squadOperation.parse(command);
    if (parsed.kind !== "members" || parsed.version !== options.version) throw Error("SQUAD_CONFLICT");
    const settings = { team: groupRoster(parsed.members), version: crypto.randomUUID() };
    options = { ...options, members: roomMembers(settings, options.choices, data), version: settings.version };
    root.render(createElement(MemberPicker, options));
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  options.anchor.current?.remove();
  vi.unstubAllGlobals();
});

it("identifies the lead, makes changing the lead explicit and only addresses the group on request", async () => {
  await show();
  expect(get(".group-picker-member .provider-current").textContent).toBe(uiText("squad.team.lead"));
  expect(get(".team-hint").textContent).toBe(uiText("squad.team.together"));
  await click(".group-picker-all");
  expect(options.select).toHaveBeenCalledExactlyOnceWith("all");
  expect(commit).not.toHaveBeenCalled();
  const version = options.version;
  await click('.team-actions [title="' + uiText("squad.team.makeLead", { name: second.name }) + '"]');
  expect(commit).toHaveBeenCalledExactlyOnceWith({ kind: "members", version, members: [second, lead] });
  expect(get(".group-picker-member .team-edit").textContent).toBe(uiText("squad.focus.review"));
  expect(options.members).toStrictEqual([second, lead]);
});

it("round-trips focus through the saved roster, survives switching model and can return to automatic", async () => {
  await show();
  await click(".team-edit");
  expect(get(save).disabled).toBe(true);
  expect(get("[data-editing] .group-model-detail").textContent).toBe(choices[0]!.display.label);
  const focusOptions = [...document.querySelectorAll<HTMLInputElement>(".team-focus input")];
  expect(focusOptions.map(field => field.value)).toEqual(["auto", ...groupFocuses]);
  expect(focusOptions[0]!.checked).toBe(true);
  await click('.team-focus input[value="design"]');
  expect(get(save).disabled).toBe(false);
  await click(save);
  expect(options.members).toEqual([{ ...lead, focus: "design" }, second]);
  await click(switcher);
  await click(".group-choices button");
  expect(options.members[0]).toEqual({ ...newMember(choices[2]!, [second]), focus: "design" });
  await click(".team-edit");
  expect(get<HTMLInputElement>('.team-focus input[value="design"]').checked).toBe(true);
  await click('.team-focus input[value="auto"]');
  await click(save);
  expect(options.members[0]!.focus).toBeUndefined();
  expect(options.members[1]).toEqual(second);
  expect(commit).toHaveBeenCalledTimes(3);
});

it("blocks duplicate and reserved nicknames and preserves both edited fields for a failed save", async () => {
  await show();
  await click(".team-edit");
  for (const value of ["", "novA", "All", "所有人", "separate words"]) {
    await type(name(), value);
    expect(get(save).disabled).toBe(true);
    expect(name().getAttribute("aria-invalid")).toBe("true");
  }
  expect(commit).not.toHaveBeenCalled();
  await type(name(), "  杏  ");
  await click('.team-focus input[value="implement"]');
  commit.mockRejectedValueOnce(Error("SQUAD_BUSY"));
  await click(save);
  expect(get('[role="alert"]').textContent).toContain(uiText("squad.issue.busy"));
  expect(name().value.trim()).toBe("杏");
  expect(get<HTMLInputElement>('.team-focus input[value="implement"]').checked).toBe(true);
  await click(save);
  expect(options.members).toEqual([{ ...lead, name: "杏", focus: "implement" }, second]);
  expect(document.querySelector(".team-picker [role=alert]")).toBeNull();
});

it("explicitly confirms removing the lead, can go back without losing edits and protects the last member", async () => {
  await show();
  await click(".team-edit");
  await type(name(), "改名");
  await click(".group-rename .team-danger");
  expect(get(".team-removal").textContent).toContain(second.name);
  await key(get(".team-removal .team-button"), "Escape");
  expect(name().value).toBe("改名");
  expect(commit).not.toHaveBeenCalled();
  await click(".group-rename .team-danger");
  await click(".team-removal .team-danger");
  expect(options.members).toEqual([second]);
  expect(document.querySelector(".team-picker .group-picker-all")).toBeNull();
  await click(".team-edit");
  expect(document.querySelector(".team-picker .team-danger")).toBeNull();
});

it("does not turn a stale replacement into an invitation or apply a stale edit to a new team", async () => {
  await show({ initialReplace: second.route });
  expect(get("[data-replacing]").textContent).toContain(second.name);
  await type(search(), "Orchid");
  await show({ members: [lead], version: crypto.randomUUID() });
  expect(get(".team-stale").textContent).toContain(uiText("squad.conflict"));
  expect(document.querySelector(".team-picker .group-choices")).toBeNull();
  await click(".team-stale button");
  await click(".team-edit");
  await type(name(), "草稿");
  await show({ members: [{ ...lead, name: "新昵称" }], version: crypto.randomUUID() });
  expect(get(save).disabled).toBe(true);
  await click(".team-stale button");
  expect(get(".group-picker-member").textContent).toContain("新昵称");
  expect(commit).not.toHaveBeenCalled();
});

it("repairs an unavailable model without discarding a person's name or focus", async () => {
  const offline = { ...second, name: "小满" };
  await show({ members: [offline, lead], choices: choices.filter(choice => choice.route !== second.route), initialReplace: offline.route });
  expect(get("[data-replacing] .text-danger").textContent).toContain(uiText("pi.unavailable"));
  await type(search(), "Orchid");
  await key(search(), "Enter");
  expect(options.members).toEqual([{ ...newMember(choices[2]!, [lead]), name: offline.name, focus: offline.focus }, lead]);
});

it("pages large catalogs, searches across provider and model, and avoids accidental selection during IME", async () => {
  const large = Array.from({ length: 64 }, (_, i) => ({ ...catalog[0]!, model: "model-" + i, modelName: "Comet " + i,
    route: (i + 1).toString(16).padStart(64, "0") }));
  await show({ members: [], version: null, choices: groupChoices(large, data) });
  expect(get(".team-hint").textContent).toBe(uiText("squad.team.first"));
  expect(document.querySelectorAll(".group-choices .group-model-row")).toHaveLength(24);
  await click(".team-more");
  expect(document.querySelectorAll(".group-choices .group-model-row")).toHaveLength(48);
  expect(document.activeElement).toBe(document.querySelectorAll(".group-choices .group-model-row")[24]);
  await type(search(), " 61   desk COMET ");
  expect(document.querySelectorAll(".group-choices .group-model-row")).toHaveLength(1);
  await key(search(), "ArrowDown");
  expect(document.activeElement).toBe(get(".group-choices button"));
  await key(get(".group-choices button"), "ArrowUp");
  expect(document.activeElement).toBe(search());
  await key(search(), "Enter", { isComposing: true });
  expect(commit).not.toHaveBeenCalled();
  await key(search(), "Enter");
  expect(options.members[0]?.model).toBe("model-61");
  expect(search().value).toBe("");
});

it("locks configuration during a turn and permits switching at capacity once it ends", async () => {
  const full = [...options.members, newMember(choices[2]!, []), newMember(choices[3]!, [])];
  await show({ members: full, busy: true });
  expect(get('[role="status"]').textContent).toBe(uiText("squad.waitForReply"));
  expect(get(".team-edit").disabled).toBe(true);
  expect(get(switcher).disabled).toBe(true);
  expect(document.querySelector(".team-picker .group-choices")).toBeNull();
  await show({ busy: false });
  expect(get(".group-picker-note").textContent).toBe(uiText("squad.team.full"));
  await click(switcher);
  await type(search(), "Nova");
  await key(search(), "Escape");
  expect(search().value).toBe("");
  expect(get("[data-replacing]").textContent).toContain(lead.name);
  await key(search(), "Escape");
  expect(document.querySelector(".team-picker [data-replacing]")).toBeNull();
  expect(commit).not.toHaveBeenCalled();
  await key(get(".team-edit"), "Escape");
  expect(options.close).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(options.anchor.current);
});

it.each([
  { locale: "en", leadLabel: "Lead", focus: ["Auto", "Research", "Design", "Build", "Review"] },
  { locale: "zh-CN", leadLabel: "主持", focus: ["自动", "调研", "设计", "实现", "复核"] },
])("shows the full member identity and role choices in $locale", async ({ locale, leadLabel, focus }) => {
  await uiI18n.changeLanguage(locale);
  const long = { ...lead, name: "A".repeat(20) };
  const items = groupChoices([{ ...catalog[0]!, modelName: "Very long model name ".repeat(12) }, ...catalog.slice(1)], data);
  await show({ members: [long, second], choices: items });
  const row = get(".group-picker-member .group-model-row");
  expect(row.title).toBe(long.name + "\n" + items[0]!.display.label);
  expect(row.textContent).toContain(leadLabel);
  expect(row.textContent).not.toContain("custom-");
  await click(".team-edit");
  expect(Array.from(document.querySelectorAll(".team-focus label"), label => label.textContent)).toEqual(focus);
  expect(name().value).toBe(long.name);
  expect(get("[data-editing]").textContent).not.toMatch(/squad\.|\{\{/u);
});
