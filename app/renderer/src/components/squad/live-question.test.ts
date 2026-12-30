// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SquadApi } from "@shared/squad";
import type { SquadTurn } from "@shared/squad-team";
import { LiveQuestion, useQuestionDraft } from "./LiveQuestion";
import { liveText } from "./live-model";
import SquadPage from "./SquadPage";

const question = { id: crypto.randomUUID(), from: "A", text: "选择布局", options: ["列表", "网格"] };
const turn: SquadTurn = {
  id: crypto.randomUUID(), names: ["A", "B"], status: "running", question, waiting: true,
  spent: { tokens: 1, usd: 0, estimated: false, unknown: false },
};
const commit = vi.fn<SquadApi["commit"]>();
let root: Root, container: HTMLDivElement;

function Room({ active, shown, view }: { active?: SquadTurn; shown?: SquadTurn; view: string }) {
  const draft = useQuestionDraft(active);
  // 两个入口分别挂载表单，切换时会卸载之前的表单。
  return shown ? createElement(LiveQuestion, { key: view, turn: shown, draft }) : null;
}
async function show(active?: SquadTurn, view = "chat", shown = active) {
  await act(async () => root.render(createElement(Room, { active, shown, view })));
}
const input = () => container.querySelector<HTMLInputElement>(".sl-question input")!;
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(selector = '[type="submit"]') {
  await act(async () => container.querySelector<HTMLButtonElement>(selector)!.click());
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  commit.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("electronAPI", { squad: { commit } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("retains the answer through the actual chat progress and return buttons", async () => {
  const squad: Partial<SquadApi> = {
    commit, onChanged: () => () => {},
    catalog: async () => [], workspaces: async () => [], preview: async () => [],
    settings: async () => ({ team: null, version: null }),
    history: async () => ({ runs: [], more: false, spent: turn.spent, byRole: {} }),
    room: async () => ({ items: [{ id: turn.id, text: "调整布局", createdAt: 1, receipts: [], turn }], more: false }),
  };
  vi.stubGlobal("electronAPI", { squad });
  await act(async () => root.render(createElement(SquadPage, { active: true, onProject: vi.fn() })));
  await type("列表");
  await click(".group-progress-open");
  expect(container.querySelector(".sl-page .sl-question")).not.toBeNull();
  expect(input().value).toBe("列表");
  await type("短列表");
  await click(".sl-page header > .sl-line:last-child > button:last-child");
  expect(container.querySelector(".sl-page")).toBeNull();
  expect(input().value).toBe("短列表");
  expect(commit).not.toHaveBeenCalled();
});

it("keeps an unsent answer across both views, hides it in history and clears it after submission", async () => {
  await show(turn);
  await type("两栏");
  await show(structuredClone(turn), "live");
  expect(input().value).toBe("两栏");
  await type("两栏网格");
  await show(turn, "history", { ...turn, id: crypto.randomUUID() });
  expect(container.querySelector("form")).toBeNull();
  await show(turn, "history", { ...turn, status: "done" });
  expect(container.querySelector("form")).toBeNull();
  await show(turn);
  expect(input().value).toBe("两栏网格");
  expect(commit).not.toHaveBeenCalled();
  await click();
  expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: "interject", delivery: "steer", runId: turn.id, audience: turn.names,
    answerTo: question.id, text: liveText("pick") + "两栏网格",
  }));
  await show(turn, "live");
  expect(container.querySelector("input")).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toBe(liveText("sent"));
  await show({ ...turn, question: undefined });
  await show(turn);
  expect(input().value).toBe("");
});

it("discards the previous answer whenever the run, topic, audience or question snapshot changes", async () => {
  const changes: (SquadTurn | undefined)[] = [
    { ...turn, id: crypto.randomUUID() }, { ...turn, names: ["A"] },
    { ...turn, currentTopic: { id: "next", text: "新任务" } },
    { ...turn, question: { ...question, id: crypto.randomUUID() } },
    { ...turn, question: { ...question, text: "选择主题" } },
    { ...turn, question: { ...question, options: ["单栏"] } },
    { ...turn, question: { ...question, from: "B" } },
    { ...turn, question: undefined }, { ...turn, status: "done" }, undefined,
  ];
  await show(turn);
  for (const next of changes) {
    await type("仅限当前问题");
    await show(next);
    if (next?.question && next.status === "running") expect(input().value).toBe("");
    else expect(container.querySelector("form")).toBeNull();
    await show(turn);
    expect(input().value).toBe("");
  }
  await type("离开后丢弃");
  await act(async () => root.render(null));
  await show(turn);
  expect(input().value).toBe("");
  expect(commit).not.toHaveBeenCalled();
});

it("retains the draft on failure and lets the user retry with an option in the other view", async () => {
  commit.mockRejectedValueOnce(Error("SQUAD_CONFLICT"));
  await show(turn);
  await type("窄屏用列表");
  await click();
  await show(turn, "live");
  expect(input().value).toBe("窄屏用列表");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await click('[type="button"]');
  expect(commit).toHaveBeenLastCalledWith(expect.objectContaining({
    answerTo: question.id, text: liveText("pick") + "列表",
  }));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector("input")).toBeNull();
});

it.each([true, false])("shares pending state and ignores an old response after a new question (success %s)", async ok => {
  let finish!: () => void;
  commit.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    finish = () => ok ? resolve() : reject(Error("SQUAD_CONFLICT"));
  }));
  await show(turn);
  await type("列表");
  await click();
  await show(turn, "live");
  expect(input().disabled).toBe(true);
  await click('[type="button"]');
  expect(commit).toHaveBeenCalledOnce();
  const next = { ...turn, question: { ...question, id: crypto.randomUUID() } };
  await show(next);
  expect(input().disabled).toBe(false);
  await type("新答复");
  await act(async () => finish());
  expect(input().value).toBe("新答复");
  expect(container.querySelector('[role="alert"],[role="status"]')).toBeNull();
  await click();
  expect(commit).toHaveBeenLastCalledWith(expect.objectContaining({ answerTo: next.question.id }));
});
