import { useSyncExternalStore } from "react";
import { RoundedIcon } from "./ui/RoundedIcon";
import { useIndicatorTransition } from "./ui/useIndicatorTransition";
import "./sidebar-session-loading-dots.css";

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
const visible = () => !document.hidden;

function RunningDots({ naming }: { naming: boolean }) {
  const foreground = useSyncExternalStore(subscribeVisibility, visible, () => false);
  return (
    <span className="sidebar-session-loading-dots" data-session-loading-dots={naming ? "naming" : "reply"}
      data-motion-paused={foreground ? undefined : ""} aria-hidden="true">
      <i /><i /><i />
    </span>
  );
}

/** 状态与会话图标共用标题前的留白，切换时不移动文字或置顶标记。 */
export function SidebarSessionLoadingDots({ running, naming = false }: { running: boolean; naming?: boolean }) {
  const { ref, shown, exiting } = useIndicatorTransition(naming ? "naming" : running ? "reply" : null);
  if (!shown) return <RoundedIcon name="chat" size={14} className="pt-session-icon" />;
  return (
    <span key={shown} ref={ref} className="activity-indicator sidebar-session-indicator"
      data-mode={shown} data-exiting={exiting ? "" : undefined} aria-hidden="true">
      <RunningDots naming={shown === "naming"} />
    </span>
  );
}
