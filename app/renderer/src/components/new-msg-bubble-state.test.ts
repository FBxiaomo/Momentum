import { describe, expect, it } from "vitest";
import { newMsgBubbleEmergeOffset, newMsgBubbleState } from "./chat-utils";

describe("回到底部气泡三态", () => {
  it("思考/执行中（busy）且未读已清除 → running", () => {
    expect(newMsgBubbleState(false, true)).toBe("running");
  });

  it("输出结束未回底（showNewMsg）→ unread", () => {
    expect(newMsgBubbleState(true, false)).toBe("unread");
  });

  it("未读优先：胶囊展示期间新回合开始仍保持 unread，不抢回圆形态", () => {
    expect(newMsgBubbleState(true, true)).toBe("unread");
  });

  it("既未运行也无未读 → idle 静止圆", () => {
    expect(newMsgBubbleState(false, false)).toBe("idle");
  });
});

describe("气泡出现起点下沉量", () => {
  it("28px 圆按钮：下沉 44px，顶边落到卡片顶下方 4px（整颗被卡片遮住）", () => {
    expect(newMsgBubbleEmergeOffset(28)).toBe(44);
  });

  it("卡片上方还有提示行时按偏移加深，仍然被遮住", () => {
    expect(newMsgBubbleEmergeOffset(28, 30)).toBe(74);
  });

  it("卡片顶与输入容器顶对齐（负偏移当 0）", () => {
    expect(newMsgBubbleEmergeOffset(28, -10)).toBe(44);
  });
});
