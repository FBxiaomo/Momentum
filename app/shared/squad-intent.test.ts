import { expect, it } from "vitest";
import { addressedByName, groupIntent } from "./squad-intent";
import { groupRoster, squadRecipients } from "./squad-team";

it.each([
  ["@所有人", "empty"], ["＠所有人，", "empty"], ["@执行者 哈喽", "greet"], ["再呼叫一下执行者", "contact"],
  ["@所有人 发给我", "deliver"], ["把可运行的文件链接发给我", "deliver"], ["@所有人 可以直接运行的文件", "deliver"],
  ["给我场景/index.html", "deliver"], ["只要文件", "deliver"], ["别聊了", "quiet"], ["先停一下", "pause"],
  ["不用验证了", "skipChecks"], ["停止", "stop"], ["继续", "resume"], ["换个人做", "handoff"],
  ["不用讨论了", "quiet"], ["先别聊了", "quiet"], ["让执行者回答一下", "contact"],
  ["@所有人 你们怎么看？", "opinion"], ["直接执行", "direct"], ["@all send me the file", "deliver"],
  ["帮我制作一个可以直接运行的文件", "normal"], ["写一个index.html", "normal"], ["不要发给我", "normal"],
  ["把“别聊了”翻译成英文", "normal"], ["检查文件", "normal"], ["查看场景/index.html 的代码", "normal"],
  ["重新设计网页", "normal"], ["创建文件后把链接发给我", "normal"], ["把网页入口文件发给我", "deliver"],
  ["@执行者 你怎么不说话", "greet"], ["别聊了，直接把可运行的文件发给我", "deliver"],
  ["查一下这里有什么问题（先不修改）", "opinion"], ["@所有人 执行", "direct"],
  ["给我截图", "deliver"], ["把报告.pdf发给我", "deliver"], ["再发我", "deliver"],
  ["send me report.pdf", "deliver"], ["send me a screenshot", "deliver"], ["send it again", "deliver"],
  ['send me "scene 1.png"', "deliver"], ["how about send me a screenshot", "deliver"],
  ["把文件改成index.html", "normal"], ["生成截图", "normal"], ["运行run.cmd", "normal"],
  ["帮我运行项目", "normal"], ["直接运行网页", "normal"],
  ["https://example.com/file.html", "normal"], ["检查文件后发给我", "normal"],
])("routes %s as %s", (text, intent) => { expect(groupIntent(text!)).toBe(intent); });

it("routes natural requests to one exact nickname without expanding mentions or quoted text", () => {
  const team = groupRoster(["负责人", "执行者", "执行者2"].map((name, i) => ({
    name, model: name, provider: name, route: String(i).repeat(64),
  })));
  expect(squadRecipients(team, "再呼叫一下执行者").members).toEqual([team.members[1]]);
  expect(squadRecipients(team, "让执行者2回答一下").members).toEqual([team.members[2]]);
  expect(squadRecipients(team, "再呼叫一下执行者3").members).toEqual([]);
  expect(squadRecipients(team, "@负责人 联系执行者").members).toEqual([team.members[0]]);
  expect(addressedByName(team.members, "我想知道执行者怎么样")).toBeUndefined();
  expect(addressedByName(team.members, "再呼叫一下执行者3")).toBeUndefined();
});
