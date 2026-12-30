import { RoundedIcon } from "./ui/RoundedIcon";
import { SubagentActivityIcon, SubagentIcon } from "./ui/SubagentIcon";
import { uiText, useUiLocale } from "../lib/i18n";
import { useEffect, useState } from "react";

/** 委派任务 UI 态（与 AgentProgress 对应,裁剪为渲染所需字段） */
export interface DelegationTaskUi {
  waitingFor?: DelegationProgressEvent["progress"]["waitingFor"];
  index: number;
  agent: string;
  /** 完整任务内容(模板prompt + ## 任务: desc + 详细指令) */
  task: string;
  /** 任务简述(原始 description,折叠行显示) */
  title?: string;
  /** 任务详情(原始 prompt,展开显示) */
  detail?: string;
  status: "pending" | "running" | "completed" | "failed" | "aborted";
}

export interface DelegationUiState {
  delegationId: string;
  chatId?: string;
  /** 触发委派的消息 id（跨批次合并卡以各委派中最新的 triggerMsgId 为锚点,挂在其消息下方） */
  triggerMsgId?: number;
  tasks: DelegationTaskUi[];
  /** 全部任务进入终态 */
  finished: boolean;
  /** 委派开始时间戳(首次进度事件到达时记录,卡片计时用) */
  startedAt: number;
}

/** 耗时格式化:超过 60s 显示「X分Y秒」,否则「Xs」 */
function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? uiText("ui.DelegationProgress.mS", { v0: m, v1: s }) : uiText("ui.DelegationProgress.m", { v0: m });
}

/** 状态图标（内联 SVG,stroke 风格对齐项目规范） */
function StatusIcon({ status }: { status: DelegationTaskUi["status"] }): JSX.Element {
  switch (status) {
    case "running":
      return <SubagentActivityIcon />;
    case "completed":
      return (
        <svg className="text-success shrink-0" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="6.5" />
          <path d="M5 8l2 2 4-4" />
        </svg>
      );
    case "failed":
      return (
        <svg className="text-danger shrink-0" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <circle cx="8" cy="8" r="6.5" />
          <path d="M6 6l4 4M10 6l-4 4" />
        </svg>
      );
    // 中止：双竖线（停止符）——不能用 failed 的红叉（主动停止 ≠ 执行报错），
    // 也不能落到 default 的灰色空心圈（会与 pending 混淆，看起来像没跑过）
    case "aborted":
      return (
        <svg className="text-text-secondary shrink-0" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <circle cx="8" cy="8" r="6.5" />
          <path d="M6.5 6v4M9.5 6v4" />
        </svg>
      );
    default:
      return (
        <svg className="text-text-secondary/60 shrink-0" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="8" cy="8" r="6.5" />
        </svg>
      );
  }
}

/** 子 Agent 委派进度卡片：标题行 + 每任务一行（仅状态图标 + 任务标题,对齐 cc TUI）
 *  接收全部活动委派(跨批次合并)——任务行聚合成一张卡,由调用方负责把卡挂在最新 triggerMsgId 下 */
export function DelegationProgress({ delegations }: { delegations: DelegationUiState[] }): JSX.Element | null {
  useUiLocale();
  const tasks = delegations.flatMap((d) => d.tasks);

  // 全批完成 = 所有委派都结束(任一委派仍在跑 → 整卡保持「执行中」)
  const finished = delegations.every((d) => d.finished);
  const active = delegations.filter(d => !d.finished).flatMap(d => d.tasks);
  const running = active.filter(t => t.status === "running" && !t.waitingFor).length;
  const waiting = active.filter(t => t.status === "pending" || (t.status === "running" && t.waitingFor)).length;
  const done = tasks.filter((t) => t.status === "completed").length;
  const failed = tasks.filter((t) => t.status === "failed").length;
  // 中止与失败分开计数：主动停止 ≠ 执行报错。逐委派汇总——中止 = 明确 aborted + 该委派
  // 结束时仍未跑完的 running 残留（被 stop_agent 中断时任务来不及回写 aborted 就会停在这个状态）
  const aborted = delegations.reduce((sum, d) => sum
    + d.tasks.filter((t) => t.status === "aborted").length
    + (d.finished ? d.tasks.filter((t) => t.status === "running" || t.status === "pending").length : 0), 0);

  // 计时:每秒刷新已耗时(执行中实时走动,完成后定格总耗时)
  // 批计时起点 = 最早委派的 startedAt(新委派并入不重置起点);旧数据/HMR 残留缺字段兜底当前时间
  const startedAt = Math.min(...delegations.map((d) => d.startedAt || Date.now()));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // 全批完成 → 定格总耗时(now 不再更新);执行中每秒走动
    if (finished) {
      setNow(Date.now());
      return;
    }
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt, finished]);

  if (tasks.length === 0) return null;

  return (
    <div className="w-[420px] max-w-full my-2 rounded-[var(--radius-lg)] border border-border bg-surface-elevated overflow-hidden text-xs">
      {/* 标题行 */}
      <div className="flex items-center gap-2 px-3 py-1.5 bg-info-soft">
        {finished ? (
          <StatusIcon status={failed ? "failed" : aborted ? "aborted" : "completed"} />
        ) : (
          <SubagentIcon running className="text-info" />
        )}
        <span className="font-medium text-text-primary">
          {finished ? (
            <>{uiText("ui.DelegationProgress.delegationComplete")}{done} {uiText("ui.DelegationProgress.succeeded")}
              {failed > 0 && uiText("ui.DelegationProgress.failed", { v0: failed })}
              {aborted > 0 && uiText("ui.DelegationProgress.aborted", { v0: aborted })}</>
          ) : uiText("ui.DelegationProgress.counts", { v0: running, v1: waiting })}
        </span>
        <span className="ml-auto flex items-center gap-1 text-text-secondary tabular-nums whitespace-nowrap">
          <RoundedIcon name="clock" size={13} />
          {formatElapsed(now - startedAt)}
        </span>
      </div>
      {/* 任务列表(默认截断,点击展开完整内容) */}
      <div className="py-1">
        {/* key 含 delegationId:不同委派的 index 均为 0/1/2,跨批次合并到同一张卡后必须唯一 */}
        {delegations.map((d) => d.tasks.map((t) => (
          <TitleRow key={`${d.delegationId}-${t.index}`} task={d.finished && (t.status === "running" || t.status === "pending") ? { ...t, status: "aborted" } : t} />
        )))}
      </div>
    </div>
  );
}

/** 任务标题行：默认显示任务简述(description),点击展开显示详情(prompt) */
function TitleRow({ task }: { task: DelegationTaskUi }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  // 折叠显示简述:description 优先,缺失回退 task 首行
  const title = task.title || (task.task.split("\n")[0] ?? "").replace(/^##\s*任务[:：]\s*/, "").slice(0, 60) || task.task.slice(0, 60);
  // 展开显示详情:prompt 优先,缺失回退完整 task
  const detail = task.detail || task.task;
  return (
    <div className="group rounded-[var(--radius-lg)] transition-colors">
      <button type="button" aria-expanded={expanded}
        className="subagent-disclosure flex w-full items-center gap-2 px-3 py-1.5 rounded-[var(--radius-choice)] cursor-pointer text-left"
        onClick={() => setExpanded(!expanded)}
      >
        <StatusIcon status={task.status === "running" && task.waitingFor ? "pending" : task.status} />
        <span className={`flex-1 min-w-0 truncate font-medium ${task.status === "completed" ? "text-text-secondary" : "text-text-primary"}`}>
          {title}
        </span>
        {(task.status === "pending" || (task.status === "running" && task.waitingFor)) && (
          <span className="shrink-0 text-xs text-text-secondary">
            {task.waitingFor === "model" ? uiText("ui.DelegationProgress.model")
              : task.waitingFor === "conflict" ? uiText("ui.DelegationProgress.conflict")
              : task.waitingFor === "dependency" ? uiText("ui.DelegationProgress.dependency")
              : uiText("ui.DelegationProgress.capacity")}
          </span>
        )}
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
          className={`w-3 h-3 shrink-0 text-text-muted transition-transform duration-spatial-fast ease-spatial-fast ${expanded ? "rotate-180" : ""}`}>
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      <div className="md-fold" inert={!expanded} aria-hidden={!expanded}>
        <div>
          <p className="px-3 pb-2 pl-8 text-xs text-text-secondary leading-relaxed whitespace-pre-wrap break-words">{detail}</p>
        </div>
      </div>
    </div>
  );
}
