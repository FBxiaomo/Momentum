import { useState } from "react";
import type { SquadTurn } from "@shared/squad-team";
import { RoundedIcon } from "../ui/RoundedIcon";
import { liveText } from "./live-model";
import { useSquadAction } from "./state";

export function LiveQuestion({ turn }: { turn: SquadTurn }) {
  const [answer, setAnswer] = useState("");
  const [sent, setSent] = useState("");
  const action = useSquadAction();
  const question = turn.question;
  if (!question) return null;
  const key = JSON.stringify([turn.id, question]);
  const submit = async (text: string) => {
    if (!text.trim() || action.busy || sent === key) return;
    if (await action.commit({ kind: "interject", delivery: "steer", runId: turn.id, audience: turn.names,
      id: crypto.randomUUID(), answerTo: question.id, text: liveText("pick") + text.trim() })) {
      setSent(key);
      setAnswer("");
    }
  };
  return <form className="sl-question" onSubmit={event => { event.preventDefault(); void submit(answer); }}>
    <div className="sl-line sl-prompt"><RoundedIcon name="chat" /><strong>{question.from} · {liveText("select")}</strong>
      <span>{question.text}</span></div>
    {sent === key ? <span role="status">{liveText("sent")}</span> : <>
      {!!question.options.length && <div className="sl-line">{question.options.map((option, index) =>
        <button type="button" key={index} disabled={action.busy} onClick={() => void submit(option)}>{option}</button>)}</div>}
      <div className="sl-line sl-answer"><input value={answer} placeholder={liveText("answer")} aria-label={liveText("answer")}
        maxLength={23000} onChange={e => setAnswer(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} />
        <button type="submit" disabled={!answer.trim() || action.busy}>{liveText("reply")}</button></div>
      {action.error && <div role="alert">{action.error}</div>}
    </>}
  </form>;
}
