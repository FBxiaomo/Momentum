import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { uiI18n } from "../lib/i18n";
import { DelegationProgress, type DelegationTaskUi } from "./DelegationProgress";

it("counts model waiters separately from executing agents across batches", async () => {
  await uiI18n.changeLanguage("zh-CN");
  const task = (index: number, status: DelegationTaskUi["status"], waitingFor?: DelegationTaskUi["waitingFor"]) =>
    ({ index, agent: "builder", task: "skin", status, waitingFor });
  const html = renderToStaticMarkup(createElement(DelegationProgress, { delegations: [
    { delegationId: "a", finished: false, startedAt: Date.now(), tasks: [
      task(0, "running"), task(1, "running", "model"), task(2, "pending", "conflict"),
      task(3, "pending", "dependency"), task(4, "pending", "capacity"), task(5, "failed"),
    ] },
    { delegationId: "b", finished: true, startedAt: Date.now(), tasks: [task(0, "pending")] },
  ] }));
  expect(html).toContain("1 执行中 · 4 等待");
  for (const reason of ["等待模型名额", "等待写入范围释放", "等待前置任务", "等待执行名额"])
    expect(html).toContain(reason);
});
