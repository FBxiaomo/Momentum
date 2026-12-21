import { describe, expect, it } from "vitest";
import { appText, uiI18n } from "../lib/i18n";
import { retryStatusText, waitDurationText, needsDeferredStop, resolveSendSessionId, shouldSteerSend, stopTarget } from "./chat-utils";

it("shows the reason and countdown without a misleading retry limit while offline", async () => {
  const original = uiI18n.language;
  try {
    await uiI18n.changeLanguage("zh-CN");
    expect(retryStatusText(0, 5, 0, "waitingOutput")).toBe("模型已开始回复，正在思考…");
    expect(retryStatusText(0, 5, 0, "sendingRequest", 30)).toBe("正在连接模型… · 已等待 30 秒");
    expect(retryStatusText(0, 5, 0, "requestSent", 100)).toBe("等待模型响应… · 已等待 1 分 40 秒");
    expect(retryStatusText(0, 5, 0, "waitingHeaders", 45)).toBe("等待模型响应… · 已等待 45 秒");
    expect(retryStatusText(0, 5, 0, "requestSent", 60)).toBe("等待模型响应… · 已等待 1 分钟");
    expect(waitDurationText(0)).toBe("0 秒");
    expect(waitDurationText(59)).toBe("59 秒");
    expect(waitDurationText(100)).toBe("1 分 40 秒");
    expect(waitDurationText(120)).toBe("2 分钟");
    expect(retryStatusText(2, 0, 4300, "offline")).toBe("网络已断开 · 第 2 次重连 · 5 秒后重试");
    expect(retryStatusText(1, 5, 0, "headers")).toBe("等待服务器响应超时 · 第 1 次重试（最多 5 次）");
    expect(retryStatusText(0, 5, 0, "queue")).toBe("等待其他会话释放请求名额");
    expect(appText(retryStatusText(2, 5, 0, "network"))).toBe("连接中断 · 第 2 次重试（最多 5 次）");
    expect(appText("连接中断 · 正在重连 2/5")).toBe("连接中断 · 正在重连 2/5");
    expect(appText("src/pages/foo")).toBe("src/pages/foo");
    expect(appText("2/5")).toBe("2月5日");
    await uiI18n.changeLanguage("en");
    expect(retryStatusText(0, 5, 0, "sendingRequest", 40)).toBe("Connecting to the model… · 40s elapsed");
    expect(retryStatusText(0, 5, 0, "requestSent", 100)).toBe("Waiting for the model… · 1m 40s elapsed");
    expect(retryStatusText(0, 5, 0, "waitingOutput", 45)).toBe("The model started replying, thinking… · 45s elapsed");
    expect(waitDurationText(120)).toBe("2m");
    expect(retryStatusText(1, 5, 2000, "rateLimit")).toBe("Provider rate limit · Retry 1 of 5 · retry in 2s");
  } finally { await uiI18n.changeLanguage(original); }
});

describe("重新生成后立即打断", () => {
  it("新 chatId 尚未返回时不拿旧 id 停止；回包后补发中止并保留提问", () => {
    const intent = {
      awaitingChatId: true,
      preservePromptOnStop: true,
      stopRequested: true,
      abortIssued: false,
    };
    expect(stopTarget("old-chat", intent)).toEqual({ chatId: null, rewind: false });
    expect(needsDeferredStop(intent)).toBe(true);
    intent.abortIssued = true;
    expect(needsDeferredStop(intent)).toBe(false);
  });

  it("新 chatId 已知时直接中止；普通发送沿用无输出撤回", () => {
    expect(stopTarget("new-chat", { awaitingChatId: false, preservePromptOnStop: true }))
      .toEqual({ chatId: "new-chat", rewind: false });
    expect(stopTarget("new-chat", { awaitingChatId: false, preservePromptOnStop: false }))
      .toEqual({ chatId: "new-chat", rewind: true });
  });

  it("旧回合的退出事件不应清掉新回合的待停止请求（同一 chatId 会复用）", () => {
    expect(needsDeferredStop({ stopRequested: true, abortIssued: false })).toBe(true);
  });

  it("撤回成功后的重发不能被残留 busy 状态改送为插话", () => {
    expect(shouldSteerSend({ forceNewTurn: true, busy: true, chatId: "old-chat", existingSession: true })).toBe(false);
    expect(shouldSteerSend({ busy: true, chatId: "old-chat", existingSession: true })).toBe(true);
  });

  it("首条发送回包后旧闭包仍无 existingSid，下一条要接到刚创建的会话", () => {
    const sessionId = resolveSendSessionId(undefined, "created-session", "__new_tab");
    expect(sessionId).toBe("created-session");
    expect(shouldSteerSend({ busy: true, chatId: "chat-1", existingSession: !!sessionId })).toBe(true);
  });
});
