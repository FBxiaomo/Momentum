import "./subagent.css";

/** Also used inside the 24-unit ToolIcon canvas. */
export function SubagentGlyph() {
  return (
    <g strokeWidth="2.1">
      <path d="M11.3 7.8 9.65 4.5" />
      <circle cx="9.1" cy="3.6" r="1.85" fill="currentColor" stroke="none" className="subagent-beacon" />
      <path d="M3.5 13.75c0-4.1 2-6 6.3-6h4.4c4.3 0 6.3 1.9 6.3 6v.85c0 4.2-2.15 6.1-6.3 6.1H9.8c-4.15 0-6.3-1.9-6.3-6.1Z"
        fill="currentColor" fillOpacity=".09" />
      <path d="M1.5 13v2.4M22.5 13v2.4" />
      <path d="M9 13v2.4M15 13v2.4" strokeWidth="2.45" className="subagent-eyes" />
    </g>
  );
}

export function SubagentIcon({ size = 18, running = false, className = "" }: {
  size?: number;
  running?: boolean;
  className?: string;
}) {
  return (
    <svg className={`subagent-icon ${className}`} data-running={running} aria-hidden="true" focusable="false"
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      <SubagentGlyph />
    </svg>
  );
}

export function SubagentActivityIcon() {
  return (
    <svg className="subagent-activity" width="14" height="14" viewBox="0 0 14 14" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M3 5.5v3" /><path d="M7 3v8" /><path d="M11 4.5v5" />
    </svg>
  );
}
