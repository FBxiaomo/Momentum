import { useSyncExternalStore } from "react";
import "./sidebar-session-loading-dots.css";

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
const visible = () => !document.hidden;

function RunningDots() {
  const foreground = useSyncExternalStore(subscribeVisibility, visible, () => false);
  return (
    <span className="sidebar-session-loading-dots" data-session-loading-dots=""
      data-motion-paused={foreground ? undefined : ""} aria-hidden="true">
      <i /><i /><i />
    </span>
  );
}

/** Fits inside the row's existing leading inset; idle sessions reserve no extra space. */
export function SidebarSessionLoadingDots({running}: {running: boolean}) {
  return running ? <RunningDots /> : null;
}