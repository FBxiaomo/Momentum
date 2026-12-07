import { broadcast } from "../ipc-broadcast";
import type { MemoryUserAnswer } from "../memory/source";

/** 挂起的 ask_user 请求：工具 execute 等待用户回答（回合暂停） */
export interface PendingAsk {
  resolve: (text: string, answers?: MemoryUserAnswer[]) => void;
  sessionId: string;
  questions: Array<{ id: string; question: string; options?: Array<{ value: string; label: string }> }>;
  allowCustom: boolean;
  createdAt: number;
}

const pendingAsks = new Map<string, PendingAsk>();

export function getPendingAskSnapshots(sessionId?: string): Array<{
  requestId: string;
  sessionId: string;
  questions: PendingAsk["questions"];
  allowCustom: boolean;
  createdAt: number;
}> {
  return [...pendingAsks.entries()]
    .filter(([, ask]) => !sessionId || ask.sessionId === sessionId)
    .map(([requestId, ask]) => ({
      requestId,
      sessionId: ask.sessionId,
      questions: ask.questions,
      allowCustom: ask.allowCustom,
      createdAt: ask.createdAt,
    }));
}

/** 响应 ask_user（IPC handler 调用）。answers 为 null/空 = 用户取消。
 *  返回 requestId 对应 sessionId（前端按此过滤），未找到返回 null */
export function respondAsk(requestId: string, answers: Array<{ questionId: string; values: string[] }> | null): string | null {
  const pending = pendingAsks.get(requestId);
  if (!pending) return null;
  pendingAsks.delete(requestId);
  if (!answers || answers.length === 0) {
    pending.resolve("（用户取消了提问，未作答）");
  } else {
    // 格式化:每题「问题行 + 回答行」上下排列、无标题——展开区/结果简洁可读;
    // 回答把机器 value 映射回人看 label(此前只显示机器 value 且压成一行)
    const byQ = new Map(pending.questions.map((q) => [q.id, q]));
    const userAnswers: MemoryUserAnswer[] = [];
    const blocks = answers.map((a) => {
      const q = byQ.get(a.questionId);
      const qText = q?.question ?? a.questionId;
      const chosen = a.values.map((v) => {
        const opt = q?.options?.find((o) => o.value === v);
        return opt ? `${opt.label}(${v})` : v;
      }).join("、");
      userAnswers.push({ question: qText, answer: chosen });
      return `${qText}\n${chosen}`;
    });
    pending.resolve(blocks.join("\n\n"), userAnswers);
  }
  broadcast("agent:ask-closed", { requestId });
  return pending.sessionId;
}

/** 清理某会话的全部挂起 ask（会话关闭兜底；正常路径走 abort 信号） */
export function clearPendingAsks(sessionId: string): void {
  for (const [id, p] of pendingAsks) {
    if (p.sessionId !== sessionId) continue;
    pendingAsks.delete(id);
    p.resolve("（提问已取消：会话已关闭）");
    broadcast("agent:ask-closed", { requestId: id });
  }
}

export async function waitForPendingAsk(options: {
  requestId: string;
  sessionId: string;
  questions: Array<Record<string, unknown>>;
  allowCustom: boolean;
  createdAt: number;
  signal?: AbortSignal;
}): Promise<{ answer: string; userAnswers?: MemoryUserAnswer[] }> {
  const { requestId, sessionId, questions, allowCustom, createdAt, signal } = options;
  let userAnswers: MemoryUserAnswer[] | undefined;
  const answer = await new Promise<string>((resolve) => {
    if (signal?.aborted) { resolve("（提问已取消）"); return; }
    const onAbort = () => {
      if (!pendingAsks.has(requestId)) return;
      pendingAsks.delete(requestId);
      resolve("（提问已取消）");
      broadcast("agent:ask-closed", { requestId });
    };
    // 正常响应路径解除 abort 监听——长会话多次提问不累积监听器
    const wrappedResolve = (text: string, answers?: MemoryUserAnswer[]) => {
      signal?.removeEventListener("abort", onAbort);
      userAnswers = answers;
      resolve(text);
    };
    pendingAsks.set(requestId, {
      sessionId,
      resolve: wrappedResolve,
      allowCustom,
      createdAt,
      questions: questions.map((q) => ({
        id: String(q.id),
        question: String(q.question),
        // 选项表:answer 格式化时把机器 value 映射回人看的 label(展开区/结果可读性)
        options: Array.isArray(q.options)
          ? (q.options as Array<Record<string, unknown>>).map((o) => ({
              value: String(o.value ?? ""),
              label: String(o.label ?? o.value ?? ""),
            }))
          : [],
      })),
    });
    // run 级 signal：用户打断 / killChat 时 abort → 取消挂起并通知前端关闭卡片
    signal?.addEventListener("abort", onAbort, { once: true });
    // 先登记 pending，再广播；新终端收到事件后立即拉快照也不会错过问题。
    broadcast("agent:ask-request", {
      requestId,
      sessionId,
      questions,
      allowCustom,
      createdAt,
    });
  });
  return { answer, userAnswers };
}