import { memo } from "react";

interface ContextUsageIndicatorProps {
  /** 实验室「新版页面」开关：开启时使用层叠上下文切片，关闭时保持原圆环 */
  labsNewUi: boolean;
  compacting: boolean;
  ctxPct: number | null;
  label: string;
  onClick: () => void;
}

export interface ContextSheetStyle {
  transform: string;
  fill: string;
  stroke: string;
  opacity: number;
}

const SHEET_PATH = "M10 0 L18 3.6 L10 7.2 L2 3.6 Z";
const OUTLINE_MIX = "color-mix(in srgb, var(--color-text-primary) 38%, transparent)";

/** 每片代表 25% 容量：当前层按层内占比从浅到深连续加深，满层后点亮上一层；压缩时四片收拢。 */
export function contextSheetStyles(pct: number | null, compacting: boolean): ContextSheetStyle[] {
  const gap = compacting ? 1.55 : 3.2;
  return [0, 1, 2, 3].map((i) => {
    const y = Math.round((6.4 + (1.5 - i) * gap) * 1000) / 1000;
    const transform = `translateY(${y}px)`;
    if (compacting) {
      return {
        transform,
        fill: "color-mix(in srgb, var(--color-accent) 38%, transparent)",
        stroke: "var(--color-accent)",
        opacity: 1,
      };
    }
    const fraction = pct === null ? 0 : Math.min(1, Math.max(0, pct / 25 - i));
    const tone = fraction ? "var(--ctx-sheet-tone)" : "var(--color-accent)";
    return {
      transform,
      fill: `color-mix(in srgb, ${tone} ${9 + 91 * fraction}%, transparent)`,
      stroke: pct === null
        ? "var(--color-text-muted)"
        : `color-mix(in srgb, ${tone} ${100 * fraction}%, ${OUTLINE_MIX})`,
      opacity: pct === null ? (i % 2 ? 0.85 : 0.4) : 1,
    };
  });
}

function ContextStackSheets({ pct, compacting }: { pct: number | null; compacting: boolean }): JSX.Element {
  const sheets = contextSheetStyles(pct, compacting);
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {sheets.map((s, i) => (
        <path key={i} className="ctx-stack-sheet" d={SHEET_PATH} style={s} />
      ))}
    </svg>
  );
}

export const ContextUsageIndicator = memo(function ContextUsageIndicator({
  labsNewUi, compacting, ctxPct, label, onClick,
}: ContextUsageIndicatorProps): JSX.Element {
  if (!labsNewUi) {
    return (
      <button type="button" className="ctx-ring" data-compacting={compacting || undefined} onClick={onClick}
        aria-label={label} aria-haspopup="dialog" aria-busy={compacting || undefined}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="ctx-ring-track" cx="10" cy="10" r="8" />
          <circle className="ctx-ring-fill" cx="10" cy="10" r="8"
            strokeDasharray="50.27" strokeDashoffset={ctxPct === null ? 50.27 : 50.27 * (1 - ctxPct / 100)} />
        </svg>
      </button>
    );
  }

  const tone = ctxPct !== null && ctxPct >= 88 ? "danger" : ctxPct !== null && ctxPct >= 75 ? "warn" : "accent";
  return (
    <button type="button" className="ctx-stack-btn" data-tone={tone} data-compacting={compacting || undefined}
      onClick={onClick} aria-label={label} aria-haspopup="dialog" aria-busy={compacting || undefined}>
      <ContextStackSheets pct={ctxPct} compacting={compacting} />
    </button>
  );
});
