import { afterEach, expect, it, vi } from "vitest";
import { MlinMobileAssistant } from "../mobile";
import { MlinCoordinationStore } from "../store";
import { MlinCoordinationProjection } from "../projection";

const stores: MlinCoordinationStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
const phone = () => ({ name: "test", challenge: "abcdef", authorized: true });
function fixture() {
  const store = new MlinCoordinationStore({ dbFile: ":memory:" });
  stores.push(store);
  const projection = new MlinCoordinationProjection({ getProjects: () =>
    [{ id: "project", name: "shengmo", path: "/fixture" }] });
  const list = vi.spyOn(projection, "listSessions").mockResolvedValue({
    status: "ok", complete: true, scope: "partial", projectRef: "prj_0123456789ab", displayName: "shengmo",
    unarchivedCount: 2, runningCount: 1, waitingCount: 0, items: [], observedAt: 123, snapshotVersion: "one", truncated: false,
  });
  const text = vi.fn(async (prompt: string, _valid: () => boolean, previous?: { question: string; answer: string }) =>
    (previous?.question ?? "") + prompt);
  const confirm = vi.fn(async () => true);
  return { assistant: new MlinMobileAssistant({ store, projection, confirm, text }), store, list, confirm, text };
}

it("两部同名手机和重新连接的手机均不共享历史、授权和项目选择", async () => {
  const { assistant, list, text, store } = fixture();
  const a = phone(), b = phone();
  await assistant.run("private", () => true, a);
  expect(await assistant.run("followup", () => true, a)).toBe("privatefollowup");
  expect(await assistant.run("other", () => true, b)).toBe("other");
  expect(await assistant.run("other", () => true, { ...a })).toBe("other");
  const count = await assistant.run("shengmo 有几个会话", () => true, a);
  expect(count).toContain("2 条未归档");
  expect(count).toContain("1 条运行");
  expect(await assistant.run("这个项目有几个会话", () => true, b)).not.toContain("shengmo");
  expect(list).toHaveBeenCalledTimes(1);
  expect(text).toHaveBeenCalledTimes(4);
  expect(store.getSummary().activeGrantCount).toBe(0);
  expect(JSON.stringify(store.listRecentAudit())).not.toMatch(/private|shengmo|abcdef/);
});

it("拒绝、撤权或连接替换后不查询，不向模型退回项目问题", async () => {
  const f = fixture();
  const ask = "shengmo 有几个会话";
  f.confirm.mockResolvedValueOnce(false);
  expect(await f.assistant.run(ask, () => true, phone())).toContain("未允许");
  f.confirm.mockImplementationOnce(async () => { f.store.revokeAll("desktop-window"); return true; });
  await expect(f.assistant.run(ask, () => true, phone())).rejects.toThrow();
  let connected = true;
  f.confirm.mockImplementationOnce(async () => { connected = false; return true; });
  await expect(f.assistant.run(ask, () => connected, phone())).rejects.toThrow();
  expect(f.list).not.toHaveBeenCalled();
  expect(f.text).not.toHaveBeenCalled();
});

it("只读回执途中断线时撤销临时许可并丢弃结果", async () => {
  const f = fixture();
  let connected = true;
  const original = f.list.getMockImplementation()!;
  f.list.mockImplementationOnce(async args => { connected = false; return original(args); });
  await expect(f.assistant.run("shengmo 有几个会话", () => connected, phone())).rejects.toThrow();
  expect(f.store.getSummary().activeGrantCount).toBe(0);
});
