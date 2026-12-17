import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { GroupExecution, GroupMember } from "../../../shared/squad-team";
import { GroupWorkspaces } from "./group-workspace";
import { SquadRuntime } from "./runtime";
import { SquadStore } from "./store";
import { autoReviewService } from "../permission/auto-review";

vi.mock("electron", () => ({ app: { isPackaged: false }, net: { isOnline: () => true } }));
let root: string, home: string, cwd: string, manager: ModelRuntime, server: Server;
let db: SquadStore, runtime: SquadRuntime, directories: GroupWorkspaces, members: GroupMember[];
let projectExists = true;
let beforeReply: () => void;
type Request = { model: string; max_completion_tokens?: number; max_tokens?: number;
  tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] };
type Response = string | { name: string; args: Record<string, unknown> };
const requests: Request[] = [];
const replies: (Response | { cut: Response })[] = [];
const write = (file: string, content: string): Response => ({ name: "write", args: { path: file, content } });

beforeAll(async () => {
  const parent = path.resolve("temp/tests");
  mkdirSync(parent, { recursive: true });
  root = mkdtempSync(path.join(parent, "squad-agent-"));
  home = path.join(root, "isolated");
  vi.stubEnv("MOMENTUM_HOME", home);
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const request = JSON.parse(raw) as Request;
    requests.push(request);
    const next = replies.shift() ?? "Finished";
    const limited = typeof next !== "string" && "cut" in next;
    const reply = limited ? next.cut : next;
    const call = typeof reply !== "string";
    beforeReply();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const packet = (delta: object, finish: string | null) => res.write("data: " + JSON.stringify({
      id: "stub", object: "chat.completion.chunk", created: 1, model: request.model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 } } : {}),
    }) + "\n\n");
    packet({ role: "assistant", ...(call ? { tool_calls: [{ index: 0, id: "call_" + requests.length,
      type: "function", function: { name: reply.name, arguments: JSON.stringify(reply.args) } }] } : { content: reply }) }, null);
    packet({}, limited ? "length" : call ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("missing listener");
  const modelsPath = path.join(root, "models.json");
  writeFileSync(modelsPath, JSON.stringify({ providers: { "custom-12345": {
    api: "openai-completions", baseUrl: "http://127.0.0.1:" + address.port + "/v1", apiKey: "fixture-key",
    models: ["writer", "reader", "artist"].map(id => ({ id, name: "Display " + id, contextWindow: 64000,
      maxTokens: id === "writer" ? 32768 : 8192, input: ["text"], reasoning: false })),
  } } }));
  manager = await ModelRuntime.create({ modelsPath, authPath: path.join(root, "auth.json"),
    modelsStorePath: path.join(root, "cache.json"), allowModelNetwork: false });
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  if (root) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  requests.length = replies.length = 0;
  cwd = mkdtempSync(path.join(root, "project-"));
  beforeReply = () => {};
  projectExists = true;
  const project = () => ({ id: "registered", name: "Test", path: cwd, exists: projectExists });
  directories = new GroupWorkspaces({ get: project, list: () => [project()] }, () => path.join(cwd, "local"));
  db = new SquadStore(":memory:", async () => null, () => {});
  runtime = new SquadRuntime(db, async () => ({ runtime: manager, current: () => true }), () => {}, 5000, undefined, directories);
  members = (await runtime.catalog()).filter(item => item.provider === "custom-12345" && item.model !== "artist").map(({ provider, model, route }) =>
    ({ provider, model, route, name: model }));
  expect(members).toHaveLength(2);
  members.sort((a, b) => b.name.localeCompare(a.name));
});
afterEach(() => { runtime.close(); vi.restoreAllMocks(); });

async function send(mode: GroupExecution["mode"], text = "Make the file.", index = 1) {
  const id = randomUUID();
  const settings = db.ledger.settings();
  const execution = { mode, workspace: directories.list()[index]!.key };
  await runtime.commit({ kind: "chat", version: settings.version, initial: settings.team ? undefined : members, id, text, execution });
  const turn = () => db.room(0).items.find(item => item.id === id)?.turn;
  await vi.waitFor(() => expect(turn()?.status).not.toBe("running"), { timeout: 12000, interval: 20 });
  return turn()!;
}
function tools(index = 0) { return requests[index]?.tools?.map(item => item.function.name) ?? []; }
function transcript(index: number) { return JSON.stringify(requests[index]?.messages ?? []); }

it("serves the existing page for the exact screenshot requests without invoking a model or generating scripts", async () => {
  const scene = path.join(cwd, "场景");
  mkdirSync(scene);
  writeFileSync(path.join(scene, "index.html"), "existing");
  for (const text of ["把可运行的文件链接发给我", "@所有人 发给我", "@所有人 可以直接运行的文件", "只要文件"]) {
    const turn = await send("standard", text);
    expect(turn.status).toBe("done");
    expect(db.room(0).items.at(-1)).toMatchObject({ local: true, files: [{ path: "场景/index.html", previewable: true }] });
  }
  await send("standard", "@所有人");
  expect(db.room(0).items.at(-1)?.text).toContain("想让成员做什么");
  expect(requests).toHaveLength(0);
  expect(existsSync(path.join(scene, "run.cmd"))).toBe(false);
  expect(existsSync(path.join(cwd, "_run_check"))).toBe(false);
});

it("interrupts an in-flight proposal and delivers an existing page without continuing the debate", async () => {
  writeFileSync(path.join(cwd, "index.html"), "existing");
  beforeReply = () => {
    if (requests.length === 2) {
      void interrupt("@所有人 可以直接运行的文件");
      void interrupt("别聊了");
    }
  };
  replies.push("Discuss", "Obsolete answer", assign("Create a launcher"));
  const turn = await send("standard", "@所有人 make the scene");
  expect(turn.status).toBe("done");
  expect(requests).toHaveLength(2);
  const rows = db.room(0).items;
  expect(rows.filter(row => row.interjection).map(row => row.interjection?.status)).toEqual(["applied", "applied"]);
  expect(rows.at(-1)?.files?.[0]?.path).toBe("index.html");
  expect(rows.some(row => row.text === "Obsolete answer")).toBe(false);
});

it("routes a natural call to the requested person and keeps pings and opinions tool free", async () => {
  members[0]!.name = "负责人";
  members[1]!.name = "执行者";
  replies.push("我在", "你好", "第一种", "第二种");
  await send("standard", "再呼叫一下执行者");
  await send("standard", "@执行者 哈喽");
  await send("standard", "@所有人 你们怎么看");
  expect(requests).toHaveLength(4);
  expect(requests.slice(0, 2).every(request => request.model === "reader")).toBe(true);
  expect(requests.every(request => !request.tools?.length)).toBe(true);
});

it("attaches only verified successful writes to the worker message", async () => {
  replies.push(write("index.html", "<h1>ready</h1>"), "Done");
  await send("standard", "Build a scene");
  expect(db.room(0).items.at(-1)?.files).toMatchObject([{ path: "index.html", previewable: true }]);
});

it("repeats the actual last card, scopes lookup to the selected workspace and never invents an entry point", async () => {
  mkdirSync(path.join(cwd, "scene"));
  writeFileSync(path.join(cwd, "scene/index.html"), "existing");
  writeFileSync(path.join(cwd, "scene/报告.pdf"), "existing");
  writeFileSync(path.join(cwd, "scene/glow.png"), "existing");
  for (const [text, expected] of [
    ["把报告.pdf发给我", "scene/报告.pdf"], ["@所有人 发给我", "scene/报告.pdf"],
    ["send me a screenshot", "scene/glow.png"], ["再发我", "scene/glow.png"],
    ["别聊了，直接把可运行的文件发给我", "scene/index.html"],
  ]) {
    await send("standard", text);
    expect(db.room(0).items.at(-1)?.files?.[0]?.path).toBe(expected);
  }
  await send("standard", "把报告.pdf发给我", 0);
  expect(db.room(0).items.at(-1)?.files).toBeUndefined();
  expect(db.room(0).items.at(-1)?.text).toContain("没找到");
  expect(requests).toHaveLength(0);
});

it("uses the failed request for a runnable file when a short follow-up could otherwise return a screenshot", async () => {
  const id = randomUUID();
  const workspace = directories.list()[1]!.key;
  writeFileSync(path.join(cwd, "glow.png"), "existing");
  writeFileSync(path.join(cwd, "index.html"), "existing");
  await runtime.commit({ kind: "members", members, version: null });
  const version = db.ledger.settings().version!;
  db.ledger.start({ id, version, taskId: null, roles: ["lead"], revision: 1, text: "把可运行的文件链接发给我",
    execution: { mode: "standard", workspace } });
  const callId = randomUUID();
  db.ledger.reserve(id, { id: callId, role: "lead", step: "chat", startedAt: Date.now(), inputs: [],
    actions: [{ tool: "read", state: "ok", label: "glow.png" }],
    usage: { input: 0, output: 0, cached: 0, usd: null, estimated: true } });
  db.ledger.finish(id, "request");
  await send("standard", "@所有人 发给我");
  expect(db.room(0).items.at(-1)?.files?.[0]?.path).toBe("index.html");
  expect(requests).toHaveLength(0);
});

it("shares verified progress after the assigned worker stalls, without sending private tool output or marking work complete", async () => {
  const duplicate = write("scene.html", "PRIVATE_PAYLOAD");
  replies.push(...propose("Make the page"), duplicate, duplicate, duplicate, duplicate, duplicate, "Review complete");
  const turn = await send("standard", "@all Make the scene");
  expect(turn.status).toBe("paused");
  expect(turn.problem).toBe("request");
  const row = db.room(0).items.find(item => item.failure);
  expect(row?.failure).toMatchObject({ name: "reader", phase: "execute", reason: "no_progress" });
  expect(row?.files).toMatchObject([{ path: "scene.html" }]);
  const review = requests.at(-1)!;
  expect(review.model).toBe("writer");
  expect(JSON.parse(review.messages.at(-1)!.content).group.progress).toMatchObject([
    { name: "reader", incomplete: true, files: ["scene.html"] },
  ]);
  expect(JSON.stringify(review.messages)).not.toContain("PRIVATE_PAYLOAD");
});

it("can act on an agreed plan without another debate but does not expose a private goal to a new audience", async () => {
  await send("standard", "@all 执行");
  expect(requests).toHaveLength(0);
  replies.push("Private idea");
  await send("standard", "@writer 只讨论私人方案");
  await send("standard", "@all 执行");
  expect(requests).toHaveLength(1);
  replies.push("Use daylight", "Soft lights", assign("Implement"), write("scene.html", "done"), "Ready", "Checked");
  await send("standard", "@所有人 只讨论场景布局");
  expect(requests.slice(1).every(request => !request.tools?.length)).toBe(true);
  expect((await send("standard", "@所有人 执行")).status).toBe("done");
  expect(requests.map(request => request.model).slice(-4)).toEqual(["writer", "reader", "reader", "writer"]);
  expect(transcript(3)).toContain("只讨论场景布局");
  expect(transcript(4)).not.toContain("私人方案");
  expect(readFileSync(path.join(cwd, "scene.html"), "utf8")).toBe("done");
});

it("checks the selected project without rescanning unrelated folders or reusing a moved project", () => {
  const item = { id: "p", path: cwd, name: "First", exists: true };
  const list = vi.fn(() => [item]);
  const base = vi.fn(() => path.join(cwd, "base"));
  const picker = new GroupWorkspaces({ get: () => item, list }, base);
  const key = picker.list()[1]!.key;
  const selected = picker.resolve(key);
  selected.check();
  selected.ensure();
  expect(list).toHaveBeenCalledTimes(1);
  expect(base).toHaveBeenCalledTimes(1);
  item.path = mkdtempSync(path.join(root, "moved-"));
  expect(selected.check).toThrow("SQUAD_WORKSPACE");
  expect(() => picker.resolve(key)).toThrow("SQUAD_WORKSPACE");
  expect(picker.list()[1]!.key).not.toBe(key);
});

it("does not replace an existing file with the default group directory or offer a private app data folder", () => {
  const local = directories.list()[0]!;
  mkdirSync(path.dirname(local.path), { recursive: true });
  writeFileSync(local.path, "keep");
  expect(() => directories.resolve(local.key)).toThrow("SQUAD_WORKSPACE");
  expect(directories.list().map(item => item.projectId)).toEqual(["registered"]);
  expect(readFileSync(local.path, "utf8")).toBe("keep");
  mkdirSync(home, { recursive: true });
  const privateRoot = { id: "private", path: home, name: "Private", exists: true };
  const picker = new GroupWorkspaces({ get: () => privateRoot, list: () => [privateRoot] }, () => home);
  expect(picker.list()).toEqual([]);
});

const assign = (task: string, to = "reader") => "SQUAD " + JSON.stringify({ assign: [{ to, task }] });
const propose = (task: string) => ["Let's discuss", "Use daylight", assign(task)];

it("repairs a verbal promise with native dispatch, including a coordinator task and dependent verification", async () => {
  replies.push("Discuss", "Use daylight", "我来修改文件，之后请 reader 验证。",
    { name: "assign_tasks", args: { assign: [
      { to: "reader", task: "Inspect result", after: ["writer"], readonly: true },
      { to: "writer", task: "Implement" },
    ] } }, write("base.txt", "ready"), "Saved", { name: "read", args: { path: "base.txt" } }, "Verified", "Reviewed");
  expect((await send("standard", "@all 修改项目文件")).status).toBe("done");
  expect(tools(3)).toContain("assign_tasks");
  expect(requests[4]?.model).toBe("writer");
  expect(requests[6]?.model).toBe("reader");
  expect(tools(6)).not.toContain("write");
  expect(readFileSync(path.join(cwd, "base.txt"), "utf8")).toBe("ready");
  expect(db.room(0).items[0]?.turn?.tasks).toMatchObject([
    { name: "reader", status: "done", after: ["writer"] }, { name: "writer", status: "done" },
  ]);
});

it("does not silently finish when a second promise still lacks a real dispatch", async () => {
  replies.push("Discuss", "Proposal", "I will implement it", "I will start now");
  const turn = await send("standard", "@all Implement the page");
  expect(turn.status).toBe("paused");
  expect(turn.problem).toBe("uncertain");
  expect(db.room(0).items.at(-1)?.local).toBe(true);
  expect(requests).toHaveLength(4);
});

it("waits for the actual user before resuming the worker and records their choice", async () => {
  replies.push(...propose("Implement"),
    { name: "ask_user", args: { askUser: "Which material?", options: ["Oak", "Birch"] } },
    write("desk.txt", "oak"), "Desk ready", "Reviewed");
  const completion = send("standard", "@all Create a desk");
  await vi.waitFor(() => expect(runtime.room(0).items[0]?.turn?.question).toMatchObject({
    from: "reader", text: "Which material?", options: ["Oak", "Birch"],
  }), { timeout: 5000 });
  expect(existsSync(path.join(cwd, "desk.txt"))).toBe(false);
  const pending = runtime.room(0).items[0]!.turn!;
  const answer = { kind: "interject", runId: pending.id, id: randomUUID(), delivery: "steer", text: "选择：Oak" };
  await expect(runtime.commit({ ...answer, answerTo: randomUUID() })).rejects.toThrow("SQUAD_CONFLICT");
  await runtime.commit({ ...answer, answerTo: pending.question!.id });
  expect((await completion).status).toBe("done");
  expect(transcript(4)).toContain("选择：Oak");
  expect(readFileSync(path.join(cwd, "desk.txt"), "utf8")).toBe("oak");
});

it("rejects a cyclic plan before any tools can be run", async () => {
  replies.push("Discuss", "Proposal", 'SQUAD {"assign":[{"to":"reader","task":"A","after":["writer"]},{"to":"writer","task":"B","after":["reader"]}]}');
  expect((await send("standard", "@all Implement the page")).problem).toBe("cycle");
  expect(requests).toHaveLength(3);
});

it("blocks dependent tasks when a worker merely reads the file and promises changes", async () => {
  writeFileSync(path.join(cwd, "old.txt"), "old");
  replies.push("Discuss", "Proposal", 'SQUAD {"assign":[{"to":"reader","task":"Modify old.txt"},{"to":"writer","task":"Verify","readonly":true,"after":["reader"]}]}',
    { name: "read", args: { path: "old.txt" } }, "Will update", "End");
  const turn = await send("standard", "@all 修改文件");
  expect(turn.tasks?.map(task => task.status)).toEqual(["blocked", "blocked"]);
  expect(turn.problem).toBe("uncertain");
  expect(requests).toHaveLength(6);
  expect(readFileSync(path.join(cwd, "old.txt"), "utf8")).toBe("old");
});

it("continues independent tasks during a user question and resumes only after the answer", async () => {
  replies.push("Discuss", "Proposal", 'SQUAD {"assign":[{"to":"reader","task":"Desk"},{"to":"writer","task":"Sea"}]}',
    'SQUAD {"askUser":"Desk material?"}', write("sea.txt", "sea"), "Sea done", write("desk.txt", "oak"), "Desk ready", "Reviewed");
  const completion = send("standard", "@all Create a scene");
  await vi.waitFor(() => expect(existsSync(path.join(cwd, "sea.txt"))).toBe(true), { timeout: 5000 });
  expect(existsSync(path.join(cwd, "desk.txt"))).toBe(false);
  await interrupt("Oak");
  expect((await completion).tasks?.map(task => task.status)).toEqual(["done", "done"]);
  expect(readFileSync(path.join(cwd, "desk.txt"), "utf8")).toBe("oak");
});

function interrupt(text: string, delivery: "steer" | "queue" = "steer") {
  const runId = db.room(0).items.find(row => row.turn?.status === "running")!.id;
  return runtime.commit({ kind: "interject", runId, id: randomUUID(), text, delivery });
}

it("blocks a stale pending write, consumes live steering before the next request and runs a queued follow-up last", async () => {
  beforeReply = () => {
    if (requests.length === 1) {
      void interrupt("Change the color to blue");
      void interrupt("Now add the clouds", "queue");
    }
  };
  replies.push(write("red.txt", "wrong"), write("blue.txt", "updated"), "Blue complete", "Clouds complete");
  expect((await send("standard", "Make the sky red")).status).toBe("done");
  expect(requests).toHaveLength(4);
  expect(existsSync(path.join(cwd, "red.txt"))).toBe(false);
  expect(readFileSync(path.join(cwd, "blue.txt"), "utf8")).toBe("updated");
  expect(transcript(1)).toContain("Change the color to blue");
  expect(transcript(1).match(/Change the color to blue/g)).toHaveLength(1);
  expect(transcript(2)).not.toContain("Now add the clouds");
  expect(transcript(3)).toContain("Now add the clouds");
  expect(transcript(3)).toContain("Blue complete");
  const rows = db.room(0).items;
  expect(rows.slice(1, 3).map(row => row.interjection?.status)).toEqual(["sent", "sent"]);
  expect(rows.at(-1)?.text).toBe("Clouds complete");
});

it("routes a real question to a peer, returns the answer to its author and performs a single review-driven revision", async () => {
  const marker = randomUUID();
  replies.push("Choose a layout", 'SQUAD {"ask":"Which light?","to":"writer"}', marker,
    "I will use this choice", assign("Implement"), write("light.txt", "day"), "Day done",
    assign("Correct the missing dusk setting"), write("light.txt", "day and dusk"), "Corrected", "Reviewed");
  expect((await send("standard", "@all Implement the light")).status).toBe("done");
  expect(requests).toHaveLength(11);
  expect(transcript(2)).toContain("Which light?");
  expect(JSON.parse(requests[2]!.messages.at(-1)!.content).group.question).toEqual({ from: "reader", text: "Which light?" });
  expect(transcript(3)).toContain(marker);
  expect(requests[3]?.model).toBe("reader");
  expect(transcript(4)).toContain("I will use this choice");
  expect(transcript(8)).toContain("Correct the missing dusk setting");
  expect(tools(7)).not.toContain("write");
  expect(tools(10)).not.toContain("write");
  expect(transcript(10)).toContain("Corrected");
  expect(readFileSync(path.join(cwd, "light.txt"), "utf8")).toBe("day and dusk");
  expect(db.room(0).items.map(item => item.text).join(" ")).not.toContain("SQUAD {");
});

it("consults two peers independently and hands off sequentially with the previous operation status", async () => {
  const artist = (await runtime.catalog()).find(item => item.model === "artist")!;
  members.push({ name: "artist", route: artist.route, provider: artist.provider, model: artist.model });
  replies.push("Proposals please", "Opinion one", "Opinion two",
    'SQUAD {"assign":[{"to":"artist","task":"Colors"},{"to":"reader","task":"Lighting"}]}',
    write("colors.txt", "orange"), "Colors ready", write("lighting.txt", "sunset"), "Light ready", "Reviewed");
  expect((await send("standard", "@all work together")).status).toBe("done");
  expect(requests.slice(1, 3).map(item => item.model).sort()).toEqual(["artist", "reader"]);
  expect(transcript(2)).not.toContain("Opinion one");
  expect(transcript(3)).toContain("Opinion one");
  expect(transcript(3)).toContain("Opinion two");
  expect(requests[4]?.model).toBe("artist");
  expect(requests[6]?.model).toBe("reader");
  expect(transcript(6)).toContain("Colors ready");
  expect(transcript(6)).toContain("operations");
  expect(transcript(6)).not.toContain("orange");
  expect(transcript(8)).toContain("Light ready");
});

it("sends a directed interjection to a finished participant before the decision, without leaking the raw note", async () => {
  const secret = randomUUID();
  beforeReply = () => { if (requests.length === 2) void interrupt("@writer " + secret); };
  replies.push("Discuss", "An opinion", "New decision");
  expect((await send("standard", "@all discuss this")).status).toBe("done");
  expect(requests).toHaveLength(3);
  expect(transcript(1)).not.toContain(secret);
  expect(transcript(2)).toContain(secret);
  expect(requests[2]?.model).toBe("writer");
  expect(db.room(0).items.find(item => item.interjection)?.interjection?.status).toBe("sent");
});

it("rejects unauthorized dispatches without giving a participant tools", async () => {
  replies.push("Discuss", "Idea", assign("Change files", "absent"), write("unauthorized.txt", "wrong"));
  expect((await send("standard", "@all work")).problem).toBe("member");
  expect(requests.every(item => !item.tools?.length)).toBe(true);
  expect(existsSync(path.join(cwd, "unauthorized.txt"))).toBe(false);
});

it("reconsiders an obsolete dispatch if a new objection arrives during the decision", async () => {
  beforeReply = () => { if (requests.length === 3) void interrupt("@reader Do not use the old layout"); };
  replies.push(...propose("Obsolete"), "I object to this layout", assign("Use the new layout"),
    write("layout.txt", "new"), "Updated", "Reviewed");
  expect((await send("standard", "@all change the layout")).status).toBe("done");
  expect(tools(3)).toEqual([]);
  expect(transcript(3)).toContain("Do not use the old layout");
  expect(transcript(4)).toContain("I object to this layout");
  expect(transcript(4)).not.toContain("Do not use the old layout");
  expect(tools(5)).toContain("write");
  expect(transcript(5)).toContain("Use the new layout");
  expect(readFileSync(path.join(cwd, "layout.txt"), "utf8")).toBe("new");
});

it("blocks the old plan when another member receives a correction while a write is pending", async () => {
  beforeReply = () => { if (requests.length === 4) void interrupt("@writer Drop the rain effect"); };
  replies.push(...propose("Add rain"), write("rain.txt", "bad"), "Paused", "No rain required");
  expect((await send("standard", "@all change the weather")).status).toBe("done");
  expect(existsSync(path.join(cwd, "rain.txt"))).toBe(false);
  expect(transcript(4)).toContain("redirected");
  expect(transcript(4)).not.toContain("Drop the rain effect");
  expect(transcript(5)).toContain("Drop the rain effect");
  expect(transcript(5)).toContain("Paused");
});

it("does not restart a stale tool phase when the user redirects the coordinator during a worker question", async () => {
  beforeReply = () => { if (requests.length === 5) void interrupt("@writer Cancel the file"); };
  replies.push(...propose("Create the file"), 'SQUAD {"to":"writer","ask":"Which folder?"}',
    "Use the root", "Cancel acknowledged", "Nothing written");
  expect((await send("standard", "@all create a file")).status).toBe("done");
  expect(transcript(5)).toContain("Cancel the file");
  expect(requests.slice(4).every(item => item.model === "writer")).toBe(true);
  expect(requests.slice(4).every((_, i) => !tools(i + 4).includes("write"))).toBe(true);
  expect(db.room(0).items.at(-1)?.speaker?.phase).toBe("review");
});

it("never treats code samples, public nicknames or truncated control data as a dispatch", async () => {
  replies.push("Discuss", "Idea", "Example\n```\n" + assign("Demo") + "\n```\n@reader example");
  expect((await send("standard", "@all discuss")).status).toBe("done");
  expect(requests.every(item => !item.tools?.length)).toBe(true);
  const broken = assign("Unfinished");
  replies.push("Discuss", "Idea", { cut: broken }, { cut: broken });
  expect((await send("standard", "@all discuss")).problem).toBe("truncated");
  expect(requests.every(item => !item.tools?.length)).toBe(true);
  expect(db.room(0).items.at(-1)?.text).toBe("");
});

it("does not let the coordinator elevate a read-only assignment or issue writes during review", async () => {
  replies.push(...propose("Read only"), write("wrong.txt", "wrong"), "Blocked", write("also-wrong.txt", "wrong"), "Checked");
  expect((await send("readonly", "@all inspect")).status).toBe("done");
  expect(requests.every(item => !item.tools?.some(tool => tool.function.name === "write"))).toBe(true);
  expect(existsSync(path.join(cwd, "wrong.txt"))).toBe(false);
  expect(existsSync(path.join(cwd, "also-wrong.txt"))).toBe(false);
});

it("collects real proposals before delegating, then returns worker evidence to a read-only coordinator", async () => {
  const marker = randomUUID();
  replies.push(...propose("Create the file"), write("hello.txt", marker), { name: "read", args: { path: "hello.txt" } },
    "Verified", "Reviewed");
  const turn = await send("standard", "@reader @writer Make it");
  expect(turn.problem).toBeFalsy();
  expect(requests.map(item => item.model)).toEqual(["writer", "reader", "writer", "reader", "reader", "reader", "writer"]);
  expect([tools(), tools(1)]).toEqual([[], []]);
  expect(tools(2)).not.toContain("write");
  expect(transcript(1)).toContain("Let's discuss");
  expect(transcript(2)).toContain("Use daylight");
  expect(transcript(3)).toContain("Create the file");
  expect(tools(3)).toContain("write");
  expect(readFileSync(path.join(cwd, "hello.txt"), "utf8")).toBe(marker);
  expect(transcript(5)).toContain(marker);
  expect(tools(6).sort()).toEqual(["find", "grep", "ls", "read"]);
  expect(JSON.parse(requests[6]!.messages.at(-1)!.content).group.permission).toBe("readonly");
  expect(requests[6]?.messages[0]?.content).toContain("cannot change files or run commands");
  expect(transcript(6)).toContain("Verified");
  expect(transcript(6)).toContain("progress");
  expect(transcript(6)).not.toContain(marker);
  const rows = db.room(0).items;
  expect(rows.slice(1).map(row => row.speaker?.phase)).toEqual(["open", "discuss", "plan", "execute", "review"]);
  expect(rows[3]?.text).toBe("@reader Create the file");
  expect(rows[4]?.speaker).toMatchObject({ modelName: "Display reader", actions: [
    { tool: "write", state: "ok" }, { tool: "read", state: "ok" },
  ] });
  expect(JSON.stringify(rows)).not.toContain(marker);
  expect(turn.spent.tokens).toBe(7 * 58);
}, 20000);

it("continues both the worker and the reviewer, keeps tool results private and charges each request once", async () => {
  const secret = randomUUID();
  replies.push(...propose("Make scene"), write("scene.js", secret), { cut: "海边房间已" }, "写好。", { cut: "建议" }, "增加日落。");
  const turn = await send("standard", "@all Make a room");
  expect(turn.status).toBe("done");
  expect(turn.spent.tokens).toBe(8 * 58);
  expect(requests.map(item => item.max_completion_tokens ?? item.max_tokens))
    .toEqual([32768, 8192, 32768, 8192, 8192, 8192, 32768, 32768]);
  expect(transcript(5)).toContain("海边房间已");
  expect(transcript(5)).toContain(secret);
  expect(transcript(5).match(/Make a room/g)).toHaveLength(1);
  expect(transcript(6)).toContain("海边房间已写好。");
  expect(transcript(7)).not.toContain(secret);
  expect(tools(7)).not.toContain("write");
  const rows = db.room(0).items;
  expect(rows.slice(-2).map(row => row.text)).toEqual(["海边房间已写好。", "建议增加日落。"]);
  expect(rows[4]?.speaker?.actions).toMatchObject([{ tool: "write", label: "scene.js", state: "ok",
    startedAt: expect.any(Number), endedAt: expect.any(Number), path: "scene.js",
    change: { added: 1, removed: 0, created: true } }]);
  expect(JSON.stringify(rows)).not.toContain(secret);
  expect(readFileSync(path.join(cwd, "scene.js"), "utf8")).toBe(secret);
});

it("does not execute salvaged tool arguments or replay successful writes on continuation", async () => {
  const first = write("first.txt", "ok");
  replies.push(first, { cut: write("wrong.txt", "partial") }, first, write("correct.txt", "whole"), "Done");
  expect((await send("standard")).status).toBe("done");
  expect(existsSync(path.join(cwd, "wrong.txt"))).toBe(false);
  expect(readFileSync(path.join(cwd, "correct.txt"), "utf8")).toBe("whole");
  expect(transcript(2)).toContain("was not executed");
  expect(transcript(3)).toContain("already succeeded");
  expect(db.room(0).items[1]?.speaker?.actions?.filter(item => item.state === "ok").map(item => item.label))
    .toEqual(["first.txt", "correct.txt"]);
});

it("keeps a bounded incomplete reply with its own actions and allows later members to answer independently", async () => {
  replies.push(...propose("Create the file"), write("first.txt", "done"), { cut: "Private draft " }, { cut: "part two " }, { cut: "part three" }, "My answer");
  const turn = await send("standard", "@all build the scene");
  expect(turn).toMatchObject({ status: "paused", problem: "truncated", hasTruncatedReply: true, spent: { tokens: 464 } });
  expect(turn.interruptedActions).toEqual([]);
  expect(requests).toHaveLength(8);
  expect(tools(7)).not.toContain("write");
  expect(transcript(7)).toContain("build the scene");
  expect(transcript(7)).not.toContain("Private draft");
  expect(JSON.parse(requests[7]!.messages.at(-1)!.content).group.progress.at(-1)?.incomplete).toBe(true);
  const rows = db.room(0).items;
  expect(rows[4]).toMatchObject({ text: "Private draft part two part three",
    speaker: { truncated: true, actions: [{ tool: "write", state: "ok" }] } });
  expect(rows[5]?.text).toBe("My answer");
  await send("standard", "@writer follow up");
  expect(transcript(8)).toContain("My answer");
  expect(transcript(8)).not.toContain("Private draft");
  await send("standard", "@reader continue");
  expect(transcript(9)).toContain("Private draft");
  expect(transcript(9)).toContain("build the scene");
  expect(requests[9]?.messages.at(-1)?.content).toContain('"incomplete":true');
  await send("standard", "@reader continue", 0);
  expect(transcript(10)).not.toContain("Private draft");
});

it("keeps Markdown line breaks and drops repeated content without treating a stalled reply as complete", async () => {
  const line = "    first line of code, with the original indent\n";
  replies.push({ cut: "Code\n" + line }, line + "    second line");
  expect((await send("readonly")).status).toBe("done");
  expect(db.room(0).items.at(-1)?.text).toBe("Code\n" + line + "    second line");
  replies.push({ cut: "The same draft" }, "The same draft");
  expect((await send("readonly")).problem).toBe("truncated");
  expect(db.room(0).items.at(-1)?.text).toBe("The same draft");
  expect(requests).toHaveLength(4);
});

it.each([false, true])("keeps the full text beyond 48k characters, including continuations (%s)", async resume => {
  const prefix = "a".repeat(47999) + "🌊" + "b".repeat(12000);
  if (resume) replies.push({ cut: prefix }, "End");
  else replies.push(prefix + "End");
  expect((await send("readonly")).status).toBe("done");
  expect(db.room(0).items.at(-1)?.text).toBe(prefix + "End");
  expect(requests).toHaveLength(resume ? 2 : 1);
});

it("re-prompts once after a cutoff without visible text, never inventing a successful answer", async () => {
  replies.push({ cut: "" }, "Recovered");
  expect((await send("readonly")).status).toBe("done");
  expect(requests[1]?.messages.some(item => item.role === "assistant")).toBe(false);
  replies.push({ cut: "" }, { cut: "" });
  expect((await send("readonly")).problem).toBe("truncated");
  expect(requests).toHaveLength(4);
  expect(db.room(0).items.at(-1)).toMatchObject({ text: "", speaker: { truncated: true } });
});

it("resumes from a silent cutoff following two successful directory checks instead of starting over", async () => {
  replies.push({ name: "ls", args: { path: "." } }, { name: "find", args: { path: ".", pattern: "*.js" } },
    { cut: "" }, write("scene.js", "export const light = true;"), "Created scene", "Review");
  const turn = await send("standard", "Create the scene");
  expect(turn.status).toBe("done");
  expect(requests[3]?.messages.filter(item => item.role === "tool")).toHaveLength(2);
  expect(db.room(0).items[1]?.speaker?.actions).toMatchObject([
    { tool: "ls", state: "ok" }, { tool: "find", state: "ok" }, { tool: "write", state: "ok" },
  ]);
  expect(readFileSync(path.join(cwd, "scene.js"), "utf8")).toBe("export const light = true;");
  expect(db.room(0).items.at(-1)?.text).toBe("Created scene");
});

it("stops before a continuation can write or move on to another member", async () => {
  beforeReply = () => {
    if (requests.length === 2) void runtime.commit({ kind: "stop", id: db.room(0).items[0]!.id });
  };
  replies.push({ cut: "Starting" }, write("late.txt", "wrong"), "Never sent");
  expect((await send("standard", "@all make it")).problem).toBe("stopped");
  expect(requests).toHaveLength(2);
  expect(existsSync(path.join(cwd, "late.txt"))).toBe(false);
  expect(db.room(0).items).toHaveLength(1);
});

it("does not expose write or command tools or execute a fabricated call in read-only mode", async () => {
  replies.push(write("blocked.txt", "wrong"), "Blocked");
  const turn = await send("readonly");
  expect(turn.problem).toBeFalsy();
  expect(tools().sort()).toEqual(["find", "grep", "ls", "read"]);
  expect(existsSync(path.join(cwd, "blocked.txt"))).toBe(false);
  expect(db.room(0).items[1]?.speaker?.actions?.[0]?.state).toBe("failed");
});
it("does not authorize an outside write and lets the model see the refusal", async () => {
  replies.push(write("../other.txt", "wrong"), "Denied");
  expect((await send("standard")).status).toBe("done");
  expect(existsSync(path.join(root, "other.txt"))).toBe(false);
  expect(transcript(1)).toMatch(/standard.write_scope|工作区/);
  expect(db.room(0).items[1]?.speaker?.actions?.[0]?.state).toBe("failed");
});

it("does not pass file contents outside the selected directory to group readers", async () => {
  const marker = randomUUID();
  writeFileSync(path.join(root, "private-test.txt"), marker);
  replies.push({ name: "read", args: { path: "@../private-test.txt" } }, "Not available");
  expect((await send("readonly", "Read a file")).status).toBe("done");
  expect(transcript(1)).not.toContain(marker);
  expect(db.room(0).items[1]?.speaker?.actions).toMatchObject([{ tool: "read", state: "failed" }]);
});
it("never silently changes workspace after project removal and never accepts a raw path", async () => {
  await expect(runtime.commit({ kind: "chat", id: randomUUID(), version: null, initial: members, text: "hi",
    execution: { mode: "standard", workspace: cwd } })).rejects.toThrow();
  expect(requests).toEqual([]);
  beforeReply = () => { projectExists = false; };
  replies.push(write("wrong.txt", "wrong"));
  expect((await send("standard")).problem).toBe("workspace");
  expect(existsSync(path.join(cwd, "wrong.txt"))).toBe(false);
});
it("uses the current group goal for auto-review and enforces its decision", async () => {
  const review = vi.spyOn(autoReviewService, "decide").mockResolvedValue({ allow: false, reason: "no" });
  replies.push(write("../no.txt", "must not write"), "Rejected");
  expect((await send("auto-review", "Review this specific request")).status).toBe("done");
  expect(review).toHaveBeenCalledWith(expect.objectContaining({ rule: "standard.write_scope", mode: "auto-review" }),
    { userGoal: "Review this specific request" }, "call_1");
  expect(existsSync(path.join(root, "no.txt"))).toBe(false);
});
it("runs an approved native command and leaves a rejected command unexecuted", async () => {
  const review = vi.spyOn(autoReviewService, "decide").mockResolvedValueOnce({ allow: true, reason: "export" })
    .mockResolvedValue({ allow: false, reason: "denied" });
  const name = process.platform === "win32" ? "powershell" : "bash";
  const action = (file: string) => ({ name, args: { command: process.platform === "win32"
    ? "Set-Content -LiteralPath '../" + file + "' -Value approved -Encoding ascii"
    : "echo approved > ../" + file, description: "Export a test file" } });
  replies.push(action("ok.txt"), action("denied.txt"), "Done");
  expect((await send("auto-review", "Export ok.txt only")).status).toBe("done");
  expect(review).toHaveBeenCalledTimes(2);
  expect(readFileSync(path.join(root, "ok.txt"), "utf8").trim()).toBe("approved");
  expect(existsSync(path.join(root, "denied.txt"))).toBe(false);
});
it("honors full mode only for the requested turn and restores the read-only boundary afterwards", async () => {
  replies.push(write("../allowed.txt", "first"), "Written", write("../allowed.txt", "second"), "Blocked");
  expect((await send("full")).status).toBe("done");
  expect((await send("readonly")).status).toBe("done");
  expect(readFileSync(path.join(root, "allowed.txt"), "utf8")).toBe("first");
});
it("executes a foreground command through the host wrapper and forwards its actual output", async () => {
  const name = process.platform === "win32" ? "powershell" : "bash";
  const command = process.platform === "win32" ? "Write-Output (17 * 23)" : "echo $((17 * 23))";
  replies.push({ name, args: { command, description: "Compute a number" } }, "Done");
  expect((await send("full")).status).toBe("done");
  expect(transcript(1)).toContain("391");
  expect(db.room(0).items[1]?.speaker?.actions).toMatchObject([{ tool: name, label: "Compute a number", state: "ok" }]);
});
it("does not rerun a successful command with a different description after a cutoff and a read", async () => {
  const name = process.platform === "win32" ? "powershell" : "bash";
  const command = process.platform === "win32" ? "Write-Output (17 * 23)" : "echo $((17 * 23))";
  replies.push({ name, args: { command, description: "Compute once" } }, { cut: "Partial" },
    { name: "ls", args: { path: "." } }, { name, args: { command, description: "Same operation" } }, "Finished");
  expect((await send("full")).status).toBe("done");
  expect(transcript(4)).toContain("already succeeded");
  expect(db.room(0).items[1]?.speaker?.actions?.map(item => item.state)).toEqual(["ok", "ok", "failed"]);
});
it("separates history by workspace, uses a private default directory and never writes a Pi project session", async () => {
  const marker = randomUUID();
  replies.push("First answer", write("note.txt", "abc"), "Done");
  expect((await send("readonly", marker)).status).toBe("done");
  expect((await send("standard", "Write in group", 0)).status).toBe("done");
  expect(transcript(1)).not.toContain(marker);
  expect(readFileSync(path.join(directories.list()[0]!.path, "note.txt"), "utf8")).toBe("abc");
  expect(existsSync(path.join(cwd, "note.txt"))).toBe(false);
  expect(existsSync(path.join(cwd, ".momentum"))).toBe(false);
});
it("revokes permission before a late tool call when the user stops", async () => {
  beforeReply = () => {
    const turn = db.room(0).items[0]!.turn!;
    void runtime.commit({ kind: "stop", id: turn.id });
  };
  replies.push(write("late.txt", "wrong"));
  expect((await send("standard")).problem).toBe("stopped");
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(existsSync(path.join(cwd, "late.txt"))).toBe(false);
  expect(requests).toHaveLength(1);
});

it("does not repeat a successful write even without a cutoff and stops a loop before exhausting its turn", async () => {
  const duplicate = write("once.txt", "one");
  replies.push(duplicate, duplicate, duplicate, duplicate, duplicate, write("late.txt", "must not run"));
  const turn = await send("standard", "Create a note once");
  expect(turn.status).toBe("paused");
  expect(requests).toHaveLength(5);
  expect(transcript(2)).toContain("already succeeded");
  expect(readFileSync(path.join(cwd, "once.txt"), "utf8")).toBe("one");
  expect(existsSync(path.join(cwd, "late.txt"))).toBe(false);
});

it("cleans up its own unmodified probe but keeps unrelated workspace content", async () => {
  let folder = "";
  beforeReply = () => {
    if (requests.length !== 1) return;
    folder = JSON.stringify(requests[0]?.tools).match(/\.squad-check-[\da-f-]+/u)?.[0] ?? "";
    replies.push(write(folder + "/probe.js", "temporary"), "Tested");
  };
  replies.push({ name: "ls", args: { path: "." } });
  writeFileSync(path.join(cwd, "probe.js"), "existing");
  const turn = await send("standard", "Check the result");
  expect(turn.status).toBe("done");
  expect(folder).not.toBe("");
  expect(db.room(0).items.at(-1)?.speaker?.actions?.at(-1)).toMatchObject({ tool: "write", state: "ok" });
  expect(existsSync(path.join(cwd, folder))).toBe(false);
  expect(readFileSync(path.join(cwd, "probe.js"), "utf8")).toBe("existing");
});

it("does not silently drop an informal room request or turn an ambiguous promise into consent", async () => {
  replies.push("讨论", "建议", "我这边先落第一步的基线和相机活动范围，完了再开并行。");
  const first = await send("standard", "@所有人 房间有点小，窗外的细节也不够");
  expect(first.problem).toBe("uncertain");
  expect(requests).toHaveLength(3);
  expect(requests.every(item => !item.tools?.some(t => t.function.name === "write"))).toBe(true);
  replies.push("讨论", "同意", "我先来改", assign("放大房间"), write("room.txt", "large"), "完成", "已核对");
  expect((await send("standard", "@所有人 把房间放大点")).status).toBe("done");
  expect(readFileSync(path.join(cwd,"room.txt"), "utf8")).toBe("large");
  expect(transcript(9)).toContain("room.txt");
});

it("keeps an explicit no-edit restriction in the middle of a request tool-free", async () => {
  replies.push("稍微加宽", "可以调低雾密度");
  await send("standard", "@所有人 先看看，先不要动文件，给我一个方案");
  expect(requests).toHaveLength(2);
  expect(requests.every(row => !row.tools?.length)).toBe(true);
});
