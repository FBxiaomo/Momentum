import { memo, useMemo, useState } from "react";
import type { SquadSpend } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { formatDate } from "../../lib/locale-format";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../../lib/markdown";
import { RoundedIcon } from "../ui/RoundedIcon";

export function time(value: number) {
  return formatDate(new Date(value), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
export function cost(spend: SquadSpend) {
  const tokens = (spend.estimated ? "≈ " : "") + spend.tokens.toLocaleString() + " tokens";
  return tokens + " · " + (spend.unknown ? uiText("squad.noPrice") : "≈ $" + spend.usd.toFixed(spend.usd < 0.01 ? 5 : 3));
}
export function Failure({ error, retry }: { error: string; retry: () => void }) {
  return <div role="alert" className="sq-line">{error}
    <button type="button" className="settings-action" onClick={retry}>{uiText("squad.retry")}</button></div>;
}
export function Pages({ page, more, select }: { page: number; more: boolean; select: (page: number) => void }) {
  if (!page && !more) return null;
  return <div className="sq-line sq-pages">
    <button className="settings-action" type="button" disabled={!more} onClick={() => select(page + 1)}>{uiText("squad.older")}</button>
    <button className="settings-action" type="button" disabled={!page} onClick={() => select(page - 1)}>{uiText("squad.newer")}</button>
  </div>;
}

export const SquadText = memo(function SquadText({ text }: { text: string }) {
  const inner = useMemo(() => ({ __html: renderMarkdownToHtml(text, { textOnly: true }) }), [text]);
  return <div className="selectable sq-rich"><div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={inner} /></div>;
});

export function CopyText({ text }: { text: string }) {
  const [state, setState] = useState("copy");
  return <button type="button" className="sq-link" onClick={async () => {
    try { await navigator.clipboard.writeText(text); setState("copied"); }
    catch { setState("copyFailed"); }
  }} onBlur={() => setState("copy")}>
    <RoundedIcon name={state === "copied" ? "check" : "copy"} size={14} />{uiText("squad." + state)}
  </button>;
}
