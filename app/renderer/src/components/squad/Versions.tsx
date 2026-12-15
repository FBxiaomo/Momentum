import { useMemo, useState } from "react";
import { diffLines } from "diff";
import type { SquadTask } from "@shared/squad";
import { uiText } from "../../lib/i18n";
import { CopyText, Failure, Pages, time } from "./Parts";
import { useSquadQuery } from "./state";

export function Comparison({ before, current }: { before: string; current: string }) {
  const diff = useMemo(() => diffLines(before, current, { timeout: 25, maxEditLength: 350 }), [before, current]);
  if (before === current) return <p className="sq-note">{uiText("squad.same")}</p>;
  if (!diff) return <><p className="sq-note">{uiText("squad.largeDiff")}</p><pre className="sq-source">{before}</pre></>;
  return <div className="sq-diff">{diff.map((part, i) => <div key={i} className="sq-text"
    data-diff={part.added ? "add" : part.removed ? "delete" : "keep"}>
    <span aria-hidden="true">{part.added ? "+" : part.removed ? "−" : " "}</span>{part.value}
  </div>)}</div>;
}

function Previous({ task }: { task: SquadTask }) {
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number>();
  const query = useSquadQuery("versions:" + task.id + ":" + task.revision + ":" + page,
    api => api.revisions(task.id, page), change => change.kind === "task" && change.id === task.id);
  if (query.error) return <Failure error={query.error} retry={query.retry} />;
  if (!query.value) return <p role="status">{uiText("squad.loading")}</p>;
  return <>{query.value.items.map(item => <section key={item.revision} className="sq-version-row">
    <div className="sq-meta">v{item.revision - 1} → v{item.revision}　{time(item.createdAt)} · {uiText("squad.scope." + item.scope)}</div>
    {item.question && <div className="sq-text sq-quote">{item.question.text}</div>}
    <p className="sq-text">{item.note}</p>
    {item.previous && <>
      <button type="button" className="sq-link" aria-expanded={selected === item.revision}
        onClick={() => setSelected(value => value === item.revision ? undefined : item.revision)}>
        {uiText(task.result ? "squad.compare" : "squad.previous", { version: item.revision - 1 })}</button>
      {selected === item.revision && <>
        {task.result ? <Comparison before={item.previous} current={task.result} /> : <p className="sq-text">{item.previous}</p>}
        <CopyText text={item.previous} />
      </>}
    </>}
  </section>)}
    <Pages page={page} more={query.value.more} select={setPage} /></>;
}
export function Versions({ task }: { task: SquadTask }) {
  const [show, setShow] = useState(false);
  const last = task.changes.at(-1);
  if (!last) return null;
  return <section className="sq-versions">
    <div className="sq-line"><strong className="sq-grow">v{task.revision} · {uiText("squad.scope." + last.scope)}</strong>
      <button className="sq-link" type="button" aria-expanded={show} onClick={() => setShow(value => !value)}>
        {uiText("squad.versions")}</button></div>
    {last.question && <p className="sq-text sq-quote">{last.question.text}</p>}
    <p className="sq-text">{last.note}</p>
    {last.reference && <div className="sq-meta">{uiText("squad.sharingPrevious")}</div>}
    {show && <Previous task={task} />}
  </section>;
}
