import { uiText as t } from "../../lib/i18n";
import { useMergeCopy, type MergeLabel } from "./merge-copy";

function MiniGraph({ mode }: { mode: number }) {
  const line =
    mode === 0
      ? "M8 28 H124"
      : mode === 1
        ? "M8 28 H124"
        : mode === 2
          ? "M8 28 H44 C54 28 54 12 66 12 H80 C93 12 91 28 108 28 H124"
          : "M8 28 H45 C57 28 58 13 69 13 H95";
  return (
    <svg aria-hidden="true" width="132" height="47" viewBox="0 0 132 47" className="gm-mini">
      <path d="M8 28 H124" stroke="var(--gh-teal)" fill="none" strokeWidth="2.2" strokeLinecap="round" />
      <path d={line} stroke={mode >= 2 ? "var(--gh-blue)" : "var(--gh-teal)"} fill="none" strokeWidth="2.2" strokeLinecap="round" />
      {[16, 46, 78, 108].map((x) => (
        <circle
          key={x}
          cx={x}
          cy={28}
          r={4}
          stroke={x === 108 && mode === 2 ? "var(--gh-violet)" : "var(--gh-teal)"}
          strokeWidth="2.2"
          fill="var(--gh-surface-sub)"
        />
      ))}
      {mode >= 2 && <circle cx={76} cy={mode === 2 ? 12 : 13} r={4} stroke="var(--gh-blue)" strokeWidth="2.2" fill="var(--gh-surface-sub)" />}
      {mode === 0 && <circle cx={108} cy={28} r={8} stroke="var(--gh-violet)" strokeWidth="1.5" fill="none" />}
      {mode === 1 && (
        <>
          <rect x="64" y="4" width="28" height="12" rx="4" fill="none" stroke="var(--gh-blue)" strokeWidth="1.5" />
          <path d="M78 16v7" stroke="var(--gh-blue)" strokeWidth="1.5" />
        </>
      )}
    </svg>
  );
}

const sections: Array<[MergeLabel, MergeLabel]> = [
  ["legend", "legendBody"],
  ["guidesave", "saveBody"],
  ["guidemerge", "mergeBody"],
  ["guideai", "aiBody"],
];

export function GitGraphGuide() {
  const tr = useMergeCopy();
  const shortcuts: Array<[string, string[]]> = [
    [t("gitHistory.kbdNav"), ["←", "→"]],
    [t("gitHistory.kbdLane"), ["↑", "↓"]],
    [t("gitHistory.kbdSearch"), ["/"]],
    [t("gitHistory.kbdHead"), ["H"]],
    [t("gitHistory.kbdView"), ["G", "L"]],
    [t("gitHistory.kbdZoom"), ["+", "−", "0"]],
  ];

  return (
    <section className="gm-guide">
      <p className="gm-lead">{tr("guideIntro")}</p>
      <div className="gm-guide-grid">
        {sections.map(([title, body], i) => (
          <article key={title}>
            <MiniGraph mode={i} />
            <h3>{tr(title)}</h3>
            <p>{tr(body)}</p>
          </article>
        ))}
      </div>
      <details className="gm-base" open>
        <summary>{t("gitHistory.shortcutsTitle")}</summary>
        <div className="gm-kbd-grid">
          {shortcuts.map(([label, keys]) => (
            <div key={label} className="gm-kbd-item">
              <span>{label}</span>
              <span className="gm-kbd-keys">
                {keys.map((k) => (
                  <kbd key={k} className="gm-kbd">
                    {k}
                  </kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
        <p>{tr("toolsBody")}</p>
      </details>
    </section>
  );
}
