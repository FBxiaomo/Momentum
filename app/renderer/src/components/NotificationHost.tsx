import { useEffect } from "react";
import { uiText } from "../lib/i18n";
import { subscribeChatStream } from "../lib/chat-stream";
import { dispatchNotification } from "../lib/notifications";

/**
 * 全局通知宿主（挂在 App 上，随窗口常驻，不依赖具体项目页/会话页）。
 *
 * 三个真实业务节点：
 * 1. 回合完成——`agent:stream` 的 `turn_end`，只认 `outcome === "completed"`（手动取消/失败不提醒），
 *    并排除 worker/evaluator 这些后台子会话；
 * 2. 需要用户批准——Pi 扩展的交互式确认（`pi-extension:prompt`，扩展在工具流程里问你「行不行」）；
 * 3. Agent 提问/等补充信息——`ask_user` 发起的 `agent:ask-request`。
 *
 * 是否真的弹通知、弹什么音色由主进程按设置裁决（见 services/desktop-notify.ts），
 * 这里只负责把事件翻译成带标题/正文的提醒请求。
 */
export function NotificationHost(): JSX.Element | null {
  useEffect(() => subscribeChatStream((event) => {
    if (event.type !== "turn_end" || event.outcome !== "completed") return;
    // worker/evaluator 是后台子会话，它们的回合结束不是「主会话回复完成」
    if (event.source === "worker" || event.source === "evaluator") return;
    dispatchNotification({
      // 同一条广播会送到每个窗口，key 只需在各窗口间一致 + 短时内不重复：
      // 回合本身不会在 2s 内结束两次，这已足够区分相邻回合
      key: `turn:${event.sessionId ?? ""}:${event.chatId ?? event.runId}`,
      kind: "turn",
      title: uiText("ui.NotificationHost.turnTitle"),
      body: uiText("ui.NotificationHost.turnBody"),
    });
  }), []);

  useEffect(() => window.electronAPI.piExtension.onPrompt((request) => {
    dispatchNotification({
      key: `prompt:${request.id}`,
      kind: "permission",
      title: uiText("ui.NotificationHost.permissionTitle"),
      body: request.title,
    });
  }), []);

  useEffect(() => window.electronAPI.agent.onAskRequest((data: unknown) => {
    const request = data as { requestId?: string; questions?: Array<{ question?: string }> } | null;
    if (!request?.requestId) return;
    const question = request.questions?.[0]?.question;
    dispatchNotification({
      key: `ask:${request.requestId}`,
      kind: "question",
      title: uiText("ui.NotificationHost.questionTitle"),
      body: typeof question === "string" ? question : undefined,
    });
  }), []);

  return null;
}
