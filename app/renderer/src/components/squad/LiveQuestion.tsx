import { useRef, useState } from "react";
import type { SquadTurn } from "@shared/squad-team";
import { RoundedIcon } from "../ui/RoundedIcon";
import { liveText } from "./live-model";
import { squadError } from "./state";

function questionKey(turn?: SquadTurn) {
  const question = turn?.question;
  if (!question || turn?.status !== "running") return;
  return JSON.stringify([turn.id, turn.currentTopic?.id, turn.names, question.id, question.from, question.text, question.options]);
}

interface Answer {
  key?: string;
  answer: string;
  busy?: boolean;
  sent?: boolean;
  error?: string;
}

// 聊天和协作现场共用当前问题的答复。切换问题时同步丢弃旧值，避免把旧草稿带入新表单。
export function useQuestionDraft(turn?: SquadTurn) {
  const key = questionKey(turn);
  const [draft, setDraft] = useState<Answer>({ key, answer: "" });
  const pending = useRef<Answer | undefined>(undefined);
  if (draft.key !== key) setDraft({ key, answer: "" });
  const setAnswer = (answer: string) => setDraft({ ...draft, answer });
  const submit = async (text: string) => {
    if (!turn?.question || !key || !text.trim() || draft.busy || draft.sent || pending.current === draft) return;
    pending.current = draft;
    const sending = { key, answer: draft.answer, busy: true };
    setDraft(sending);
    try {
      await window.electronAPI.squad.commit({ kind: "interject", delivery: "steer", runId: turn.id, audience: turn.names,
        id: crypto.randomUUID(), answerTo: turn.question.id, text: liveText("pick") + text.trim() });
      // 旧请求的回执可能晚于下一道问题，不能清空或覆盖新答复。
      setDraft(current => current === sending ? { key, answer: "", sent: true } : current);
    } catch (error) {
      setDraft(current => current === sending ? { key, answer: draft.answer, error: squadError(error) } : current);
    } finally {
      if (pending.current === draft) pending.current = undefined;
    }
  };
  return { ...draft, setAnswer, submit };
}

export function LiveQuestion({ turn, draft }: { turn: SquadTurn; draft?: ReturnType<typeof useQuestionDraft> }) {
  const local = useQuestionDraft(draft ? undefined : turn);
  const { key, answer, setAnswer, submit, sent, busy, error } = draft ?? local;
  const question = turn.question;
  if (!question || !key || key !== questionKey(turn)) return null;
  return <form key={key} className="sl-question" onSubmit={event => { event.preventDefault(); void submit(answer); }}>
    <div className="sl-line sl-prompt"><RoundedIcon name="chat" /><strong>{question.from} · {liveText("select")}</strong>
      <span>{question.text}</span></div>
    {sent ? <span role="status">{liveText("sent")}</span> : <>
      {!!question.options.length && <div className="sl-line">{question.options.map((option, index) =>
        <button type="button" key={index} disabled={busy} onClick={() => void submit(option)}>{option}</button>)}</div>}
      <div className="sl-line sl-answer"><input value={answer} disabled={busy} placeholder={liveText("answer")} aria-label={liveText("answer")}
        maxLength={23000} onChange={e => setAnswer(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} />
        <button type="submit" disabled={!answer.trim() || busy}>{liveText("reply")}</button></div>
      {error && <div role="alert">{error}</div>}
    </>}
  </form>;
}
