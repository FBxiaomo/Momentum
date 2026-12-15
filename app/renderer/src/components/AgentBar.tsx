import { uiText, useUiLocale } from "../lib/i18n";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useDelegationStore, type RunningTaskInfo } from "../stores/delegation-store";
import { SubagentProcessView } from "./SubagentProcessView";
import { ComposerPopover } from "./ui/ComposerPopover";
import { RoundedIcon } from "./ui/RoundedIcon";
import { SubagentActivityIcon, SubagentIcon } from "./ui/SubagentIcon";
import { captureContainerOrigin, type ContainerOrigin } from "../lib/container-transform";

/** 当前会话的子 Agent 入口，支持查看执行过程和单独停止任务。 */
export function AgentBar({ sessionId }: { sessionId?: string }): JSX.Element | null {
  useUiLocale();
  // selector 返回原始数组(稳定引用)——filter 产生新数组会导致 zustand 无限重渲染
  const allTasks = useDelegationStore((s) => s.agentTasks);
  // 按发起会话过滤——委派是主会话发起的,其他会话 tab 不显示委派胶囊(跨会话污染)
  const agentTasks = useMemo(
    () => allTasks.filter((t) => !t.sessionId || t.sessionId === sessionId),
    [allTasks, sessionId],
  );
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // 查看中的子 Agent(弹层;任务从列表移除后弹层保持打开,running 转 false)
  const [viewing, setViewing] = useState<{ delegationId: string; index: number; title: string; origin: ContainerOrigin } | null>(null);

  // 任务全部结束时收起浮层,避免下次展开时残留
  useEffect(() => {
    if (agentTasks.length === 0) setExpanded(false);
  }, [agentTasks.length]);

  useEffect(() => {
    if (expanded && triggerRef.current?.matches(":focus-visible")) {
      panelRef.current?.querySelector("button")?.focus();
    }
  }, [expanded]);

  // 仅在存在运行中的子 Agent 时显示
  if (agentTasks.length === 0) return null;

  const stopTask = (task: RunningTaskInfo): void => {
    window.electronAPI.agent.stopDelegation(task.delegationId, task.index).catch(() => {});
  };
  const viewingRunning = viewing
    ? agentTasks.some((t) => t.delegationId === viewing.delegationId && t.index === viewing.index)
    : false;

  const label = uiText("ui.AgentBar.runningAgents", { count: agentTasks.length });
  return (
    <div className="shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={expanded}
        aria-haspopup="dialog"
        aria-controls={expanded ? panelId : undefined}
        aria-label={label}
        title={expanded ? undefined : label}
        onClick={() => setExpanded((v) => !v)}
        className="subagent-trigger"
      >
        <SubagentIcon running />
        <span key={agentTasks.length}>{agentTasks.length}</span>
      </button>

      {expanded && (
        <ComposerPopover anchor={triggerRef} panel={panelRef} id={panelId} aria-label={label}
          className="subagent-panel text-xs"
          onDismiss={reason => {
            setExpanded(false);
            if (reason === "escape") triggerRef.current?.focus();
          }}>
          <div className="flex items-center gap-2 px-2 py-1.5 text-text-secondary font-medium">
            <SubagentIcon size={16} className="text-info" />
            {label}
          </div>
          <div className="max-h-[190px] overflow-y-auto">
            {agentTasks.map((task) => (
              <div key={`${task.delegationId}-${task.index}`} className="subagent-row md-transform-origin">
                <button
                  type="button"
                  title={task.title}
                  aria-label={`${uiText("messages.viewSubagentActivity")} · ${task.title}`}
                  onClick={event => {
                    const trigger = event.currentTarget;
                    const origin = captureContainerOrigin(trigger.parentElement ?? trigger, task.title, triggerRef.current);
                    setViewing({ delegationId: task.delegationId, index: task.index, title: task.title, origin });
                    setExpanded(false);
                  }}
                  className="subagent-view"
                >
                  <SubagentActivityIcon />
                  <span className="truncate">{task.title}</span>
                </button>
                <button
                  type="button"
                  aria-label={`${uiText("messages.stopSubagent")} · ${task.title}`}
                  onClick={() => stopTask(task)}
                  className="subagent-stop"
                >
                  <RoundedIcon name="stop" size={12} />
                  {uiText("ui.AgentBar.stop")}
                </button>
              </div>
            ))}
          </div>
        </ComposerPopover>
      )}

      {/* 子 Agent 过程查看弹层 */}
      {viewing && (
        <SubagentProcessView
          delegationId={viewing.delegationId}
          index={viewing.index}
          title={viewing.title}
          transformOrigin={viewing.origin}
          running={viewingRunning}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}
