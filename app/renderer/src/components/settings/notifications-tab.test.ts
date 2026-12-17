/** 通知设置页：分组标题、四项设置与默认值都要出现在实际渲染结果里。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../stores/settings-store", () => {
  const state = {
    notificationTurnComplete: "unfocused",
    setNotificationTurnComplete: (): void => { /* 静态渲染不触发 */ },
    notificationPermission: true,
    setNotificationPermission: (): void => { /* 静态渲染不触发 */ },
    notificationQuestion: true,
    setNotificationQuestion: (): void => { /* 静态渲染不触发 */ },
    notificationSound: "default",
    setNotificationSound: (): void => { /* 静态渲染不触发 */ },
  };
  return { useSettingsStore: (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state) };
});

const { NotificationsTab } = await import("./NotificationsTab");

const countOf = (html: string, needle: string): number => html.split(needle).length - 1;

describe("通知设置页", () => {
  const html = renderToStaticMarkup(createElement(NotificationsTab));

  it("渲染「桌面通知」分组与四项设置", () => {
    expect(html).toContain("桌面通知");
    expect(html).toContain("轮次完成通知");
    expect(html).toContain("设置模型回复或任务完成后何时提醒你");
    expect(html).toContain("启用权限通知");
    expect(html).toContain("当对话串需要你批准工具或命令时显示提醒");
    expect(html).toContain("启用问题通知");
    expect(html).toContain("当Agent向你提问或等待补充信息时显示提醒");
    expect(html).toContain("通知提示音");
    expect(html).toContain("任务完成、请求权限和提问时的提示音");
  });

  it("默认选中「仅在未聚焦时」与「默认」音色，两个通知开关默认开启", () => {
    expect(html).toContain("仅在未聚焦时");
    expect(html).toContain("默认");
    expect(countOf(html, 'role="switch"')).toBe(2);
    expect(countOf(html, 'aria-checked="true"')).toBe(2);
  });
});
