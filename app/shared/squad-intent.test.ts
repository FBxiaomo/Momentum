import { expect, it } from "vitest";
import { addressedByName, groupExecutionRequested, groupInspectionRequested, groupIntent, inspectionFiles, shareInspectionFiles } from "./squad-intent";
import { groupRoster, groupTargets, squadRecipients } from "./squad-team";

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
  ["帮我写一封会议邀请邮件", "opinion"], ["@all Write an email to the team", "opinion"],
  ["@所有人 检查项目，但不要读取任何文件", "opinion"], ["Review the project, do not use tools", "opinion"],
  ["写一份产品文案并保存到文件", "normal"], ["Create an email template file", "normal"],
  ["给我截图", "deliver"], ["把报告.pdf发给我", "deliver"], ["再发我", "deliver"],
  ["send me report.pdf", "deliver"], ["send me a screenshot", "deliver"], ["send it again", "deliver"],
  ['send me "scene 1.png"', "deliver"], ["how about send me a screenshot", "deliver"],
  ["把文件改成index.html", "normal"], ["生成截图", "normal"], ["运行run.cmd", "normal"],
  ["帮我运行项目", "normal"], ["直接运行网页", "normal"],
  ["https://example.com/file.html", "normal"], ["检查文件后发给我", "normal"],
])("routes %s as %s", (text, intent) => { expect(groupIntent(text!)).toBe(intent); });

it.each([
  ["@所有人 审查项目代码并查找边界问题", true],
  ["@all Inspect the code in src/features.ts", true],
  ["@all review these changes", true],
  ["请核对项目里的接口实现", true],
  ["@所有人 只讨论如何审查这个项目", false],
  ["@所有人 请审查这个项目的代码，但不要修改任何文件", true],
  ["Review the code in report.ts, do not edit files", true],
  ["不要改动文件，不用读取本地代码，只讨论审查思路", false],
  ["只讨论审查项目文件的方案", false],
  ["检查项目代码，但不要调用工具", false],
  ["@所有人 帮我核对src/入口.ts", true],
  ["@所有人 审查并修改代码", false],
  ["Check and fix the project", false],
  ["@所有人 帮我运行测试，检查文件是否生成", false],
  ["@all discuss the project", false],
  ["我想听听建议", false],
] as const)("chooses the read-only workspace inspection path for %s only when requested", (text, expected) => {
  expect(groupInspectionRequested(text)).toBe(expected);
});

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
  const example = "@执行者 解释 “给 @所有人 发送” 和 `call @执行者2`\n> @所有人 转述\n```txt\n@所有人\n```";
  expect(squadRecipients(team, example).members).toEqual([team.members[1]]);
  expect(groupTargets(team.members, example)).toEqual([team.members[1]]);
  expect(groupTargets(team.members, "看看这段：\n> @执行者 回答")).toEqual(team.members);
  expect(squadRecipients(team, example + "\n@负责人 一起看").members).toEqual([team.members[1], team.members[0]]);
});

it("splits named workspace files without repeating paths or implicitly resolving external examples", () => {
  const request = "审查项目代码 `src/甲.ts`、b.ts、./c.ts 和 src\\d.ts。再看 b.ts。";
  expect(shareInspectionFiles(request, 2)).toEqual([["src/甲.ts", "c.ts"], ["b.ts", "src/d.ts"]]);
  expect(shareInspectionFiles("请每位成员都" + request, 2)).toBeUndefined();
  expect(shareInspectionFiles("核对项目文件 alpha.md、b.csv、c.txt 和 d.tsv。请报告每个冲突，核对每位讲者的时间。", 2))
    .toEqual([["alpha.md", "c.txt"], ["b.csv", "d.tsv"]]);
  expect(shareInspectionFiles("请每个人都核对 a.ts、b.ts 并独立报告", 2)).toBeUndefined();
  expect(shareInspectionFiles("审查 a.ts", 2)).toBeUndefined();
  expect(inspectionFiles("@所有人 帮我审查src/入口.ts")).toEqual(["src/入口.ts"]);
  expect(inspectionFiles("检查 https://example.invalid/a.ts /outside/b.ts ../other.ts \n```\n c.ts\n```\n d.ts")).toEqual(["d.ts"]);
  expect(inspectionFiles(Array.from({ length: 24 }, (_, i) => i + ".ts").join(" "))).toEqual([]);
});

it.each([
  ["@所有人 创建一份开放时间公告，先确认周日的安排，再检查是否写全。", true],
  ["把按钮改为紫色并验证是否可用", true],
  ["@all Implement shortcuts, then check how they work", true],
  ["检查项目是否需要修改代码", false],
  ["先不要执行，检查是否需要修改", false],
  ["你们觉得是否应该创建新的文件？", false],
  ["How should we implement shortcuts?", false],
] as const)("distinguishes an action from an open question in %s", (text, expected) => {
  expect(groupExecutionRequested(text)).toBe(expected);
});
