import type { ReactNode } from "react";

export type ChannelIcon = "phone" | "browser" | "wechat";
export type ChannelStatusTone = "accent" | "success" | "muted";

const STATUS_TONE: Record<ChannelStatusTone, string> = {
  accent: "bg-accent-soft text-accent",
  success: "bg-success-soft text-success",
  muted: "bg-surface-hover text-text-muted",
};

const ICON_ATTRS = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

function ChannelIconGlyph({ name }: { name: ChannelIcon }): JSX.Element {
  if (name === "phone") {
    return (
      <svg {...ICON_ATTRS}>
        <rect x="6" y="2" width="12" height="20" rx="2.5" />
        <path d="M11 18.5h2" />
      </svg>
    );
  }
  if (name === "browser") {
    return (
      <svg {...ICON_ATTRS}>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18" />
        <path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18" />
      </svg>
    );
  }
  return (
    <svg {...ICON_ATTRS}>
      <path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 20l1.1-5.2A8.5 8.5 0 1 1 21 11.5Z" />
    </svg>
  );
}

interface ChannelCardProps {
  icon: ChannelIcon;
  title: string;
  description: string;
  status?: string;
  statusTone?: ChannelStatusTone;
  trailing?: ReactNode;
  children?: ReactNode;
}

/** 「连接手机」里的方式卡片：图标、名称、一句说明与单一操作，细节收进高级设置。 */
export function ChannelCard({
  icon,
  title,
  description,
  status,
  statusTone = "accent",
  trailing,
  children,
}: ChannelCardProps): JSX.Element {
  return (
    <div data-channel={icon} className="rounded-[var(--radius-lg)] border border-border bg-surface-alt p-3 space-y-2">
      <div className="flex items-start gap-2.5">
        <span className="w-8 h-8 rounded-[10px] bg-accent-soft text-accent flex items-center justify-center shrink-0">
          <ChannelIconGlyph name={icon} />
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-xs font-medium text-text-primary truncate">{title}</span>
            {status && (
              <span className={`text-[length:var(--text-3xs)] px-1.5 py-px rounded-full shrink-0 ${STATUS_TONE[statusTone]}`}>
                {status}
              </span>
            )}
          </div>
          <div className="text-[length:var(--text-2xs)] text-text-muted leading-relaxed mt-0.5">{description}</div>
        </div>
        {trailing && <div className="shrink-0 flex items-center">{trailing}</div>}
      </div>
      {children}
    </div>
  );
}
