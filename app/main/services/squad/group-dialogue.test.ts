import { expect, it } from "vitest";
import { groupRoster, type GroupTask } from "../../../shared/squad-team";
import { coordinationTools, groupInstructions, groupReply, type GroupBrief } from "./group-dialogue";
import { inputBytes } from "./models";
import { chatInput, peerUpdatesPayload, userUpdatesPayload } from "./protocol";

const members = groupRoster(["主持", "设计", "核对"].map((name, i) => ({
  name, provider: "provider", model: "model" + i, route: String(i).repeat(64),
}))).members;
const lead = members[0]!;
const brief: GroupBrief = {
  phase: "plan", strategy: "auto", participants: members.map(({ name, model }, i) => ({
    name, model, coordinator: i === 0, capabilities: ["text"], focus: (["implement", "design", "review"] as const)[i],
  })),
  progress: [], allowQuestion: false, allowAssignment: true, allowUser: true, dispatchRequired: true,
};
const assign = 'SQUAD {"assign":[{"to":"设计","task":"改对齐"},{"to":"核对","task":"核对窄屏","after":["设计"],"readonly":true}]}';

it("exposes native assignments for a targeted revision with the same checks as a text proposal", () => {
  const review: GroupBrief = { ...brief, phase: "review", strategy: "review", dispatchRequired: false };
  expect(coordinationTools(review).map(tool => tool.name)).toEqual(["assign_tasks"]);
  expect(groupReply(assign, review, lead)).toMatchObject({
    text: "@设计 改对齐\n\n@核对 核对窄屏",
    directive: { assign: [{ to: "设计" }, { after: ["设计"], readonly: true }] },
  });
  expect(() => groupReply(assign, { ...review, unavailable: ["核对"] }, lead)).toThrow("SQUAD_MEMBER");
  expect(() => groupReply(assign.replace('["设计"]', '["核对"]'), review, lead)).toThrow("SQUAD_CYCLE");
  expect(coordinationTools({ ...review, strategy: undefined })).toEqual([]);
});

it.each([
  { strategy: "discuss" }, { direction: "opinion" }, { direction: "greeting" }, { direction: "skipChecks" },
  { phase: "challenge" }, { phase: "final" },
] as const)("rejects stale dispatch and user-choice flags for %j", settings => {
  const current = { ...brief, ...settings };
  expect(coordinationTools(current)).toEqual([]);
  expect(groupInstructions(current)).not.toMatch(/assign_tasks|ask_user|Dispatch the authorized/i);
  expect(() => groupReply(assign, current, lead)).toThrow("SQUAD_PROTOCOL");
  expect(() => groupReply('SQUAD {"askUser":"确定吗"}', current, lead)).toThrow("SQUAD_PROTOCOL");
});

it("only permits a review to link a repair to a matching blocked task once", () => {
  const review: GroupBrief = { ...brief, phase: "review", tasks: [
    { number: 1, name: "设计", task: "实现主题", status: "blocked", after: [] },
    { number: 2, name: "核对", task: "核对布局", status: "done", after: [] },
  ] };
  const task = { to: "主持", task: "实现主题", retryOf: 1 };
  const command = (parts: unknown[]) => "SQUAD " + JSON.stringify({ assign: parts });
  expect(groupReply(command([task]), review, lead).directive).toEqual({ assign: [task] });
  expect(() => groupReply(command([task]), { ...review, phase: "plan" }, lead)).toThrow("SQUAD_PROTOCOL");
  expect(() => groupReply(command([{ ...task, retryOf: 2 }]), review, lead)).toThrow("SQUAD_PROTOCOL");
  expect(() => groupReply(command([{ ...task, retryOf: 3 }]), review, lead)).toThrow("SQUAD_PROTOCOL");
  expect(() => groupReply(command([{ ...task, readonly: true }]), review, lead)).toThrow("SQUAD_PROTOCOL");
  expect(() => groupReply(command([task, { ...task, to: "设计" }]), review, lead)).toThrow("SQUAD_PROTOCOL");
});

it("distinguishes an independent contribution from a decision on conflicting advice", () => {
  const opinion: GroupBrief = { ...brief, direction: "opinion", strategy: "review" };
  const design = groupInstructions({ ...opinion, phase: "discuss" }, "设计");
  const critic = groupInstructions({ ...opinion, phase: "challenge" }, "核对");
  const decision = groupInstructions(opinion, "主持");
  expect(design).toMatch(/workflow.*usability/);
  expect(critic).toMatch(/failure case.*evidence.*regressions/i);
  expect(decision).toContain("Resolve competing proposals");
  expect(decision).not.toContain("only your own view");
  expect(decision).toContain("Keep private messages");
});

it("asks a solo reviewer for a complete fresh result, without presenting a second reviewer", () => {
  const instructions = groupInstructions({ ...brief, phase: "challenge", strategy: "review",
    participants: brief.participants.slice(0, 1), permission: "readonly" }, "主持");
  expect(instructions).toContain("same model");
  expect(instructions).toMatch(/self-contained final answer.*verifiable support.*corrected claims.*unresolved gaps/);
  expect(instructions).toContain("Do not edit");
  expect(instructions).not.toContain("assign_tasks");
  expect(coordinationTools({ ...brief, dispatchRequired: false, allowUser: false })).toEqual([]);
});

it("fits conflicting feedback, the worker's evidence, the latest goal and a large quote without sending local IDs", () => {
  const text = "开头" + "🛠海浪".repeat(12_000) + "结尾";
  const source = [
    { name: "设计", phase: "discuss" as const, text: "已经被新答复取代" },
    { name: "设计", phase: "execute" as const, text: "已改窄屏布局", id: "private-call" },
    { name: "核对", phase: "challenge" as const, text: "反例：按钮挡住底栏" },
    { name: "设计", phase: "answer" as const, text: "需要核对手机截图" },
    { name: "核对", phase: "answer" as const, text },
  ];
  const task: GroupTask = { id: "private-task", name: "设计", task: "开始" + "检查".repeat(1200) + "验收",
    after: ["主持"], status: "blocked", reason: "noEvidence", evidence: { read: 1, write: 0, command: 0 } };
  const current: GroupBrief = {
    ...brief, strategy: "review", phase: "review", tasks: [task], dispatchRequired: false,
    progress: [{ name: "设计", phase: "execute", operations: [
      { tool: "write", state: "ok", path: "app/page.ts" },
      ...Array.from({ length: 11 }, () => ({ tool: "read", state: "ok", path: "路径".repeat(110) })),
    ] }],
  };
  const result = chatInput(lead, "继续，保证可点击", {
    selected: { id: "private-quote", text },
    history: [{ id: "private-goal", text: "修好窄屏", answer: "待验证" }], replies: source,
  }, { contextWindow: 9200, maxTokens: 4096 }, { mode: "readonly", cwd: "." }, current);
  expect(inputBytes(result.input)).toBeLessThanOrEqual(6900);
  expect(result.includedPeerIndexes).toEqual([1, 2, 3, 4]);
  expect(result.inputs).toEqual(["private-goal"]);
  expect(result.input.body).not.toMatch(/private-|已经被新答复取代|�|\\ud[89ab][\da-f]{2}/iu);
  expect(JSON.parse(result.input.body)).toMatchObject({
    question: "继续，保证可点击",
    group: {
      tasks: [{ name: "设计", status: "blocked", after: ["主持"], evidence: task.evidence, reason: "noEvidence",
        task: expect.stringMatching(/^开始[\s\S]+excerpt[\s\S]+验收$/) }],
      progress: [{ operations: expect.arrayContaining([{ tool: "write", state: "ok", path: "app/page.ts" }]) }],
    },
    context: {
      selected: { text: expect.stringMatching(/^开头[\s\S]+excerpt[\s\S]+结尾$/) },
      history: [{ text: "修好窄屏" }],
      replies: [
        { phase: "execute", text: "已改窄屏布局" }, { phase: "challenge", text: "反例：按钮挡住底栏" },
        { phase: "answer", text: "需要核对手机截图" }, { phase: "answer", text: expect.stringContaining("excerpt") },
      ],
    },
  });
  expect(source[4]!.text).toBe(text);
  expect(task.task).not.toContain("excerpt");
});

it("sends only visible peer updates within a bounded fraction of the receiving tool conversation", () => {
  const peers = [
    { name: "主持", text: "" },
    { name: "核对", text: "保留按钮", phase: "challenge" as const, file: "private-value" },
    { name: "设计", text: "首行\n" + "日落🌊".repeat(10_000) + "尾声" },
  ];
  for (const contextWindow of [4096, 8192, 32768, 131072]) {
    const { body, includedPeerIndexes } = peerUpdatesPayload(peers, contextWindow);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(Math.min(8192, contextWindow / 8));
    expect(includedPeerIndexes).toEqual([1, 2]);
    expect(body).toMatch(/保留按钮.*首行.*excerpt.*尾声/);
    expect(body).not.toMatch(/private-value|�|\\ud[89ab][\da-f]{2}/iu);
  }
  expect(peerUpdatesPayload(peers, 128)).toEqual({ body: "", includedPeerIndexes: [] });
  expect(peerUpdatesPayload([], 8192)).toEqual({ body: "", includedPeerIndexes: [] });
});

it("bounds live quotes while preserving user corrections verbatim and hiding delivery metadata", () => {
  const update = "修正" + "现在只检查".repeat(100) + "，不要写文件";
  const first = { id: "private-note", text: update, quoted: "开头" + "⛰️海浪".repeat(10000) + "结尾" };
  const payload = userUpdatesPayload([first, { text: "参考这个", quoted: "短文" }, { text: "还有这一条" }], 4096);
  expect(payload).not.toMatch(/private-note|�|\\ud[89ab][\da-f]{2}/iu);
  expect(JSON.parse(payload)).toEqual({ userUpdates: [
    { text: update, quoted: expect.stringMatching(/^开头[\s\S]+excerpt[\s\S]+结尾$/) },
    { text: "参考这个", quoted: "短文" }, { text: "还有这一条" },
  ] });
  expect(first.quoted).not.toContain("excerpt");
  expect(Buffer.byteLength(payload)).toBeLessThan(Buffer.byteLength(update) + 640);
});
