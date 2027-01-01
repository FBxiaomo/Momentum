import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { useUiPatchBlocker } from "../lib/ui-patch-state";
import { RoundedIcon } from "./ui/RoundedIcon";

type Entry = { text: string; kind: "out" | "err" | "cmd" | "status" };
const ansi = new RegExp(String.fromCharCode(27) + "\\[[0-9;?]*[ -/]*[@-~]", "g");

export function ProjectTerminal({ project, active, onRunning }: {
  project: string; active: boolean; onRunning: (running: boolean) => void;
}) {
  useUiLocale();
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  useUiPatchBlocker(!!command || running);
  const [lines, setLines] = useState<Entry[]>([]);
  const run = useRef<string | null>(null);
  const history = useRef<string[]>([]);
  const position = useRef(0);
  const draft = useRef("");
  const pending = useRef<Entry[]>([]);
  const frame = useRef(0);
  const follow = useRef(true);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  function append(kind: Entry["kind"], text: string) {
    pending.current.push({ kind, text: text.slice(-8192).replace(ansi, "").replace(/\r$/, "") });
    if (pending.current.length > 1500) pending.current = pending.current.slice(-1000);
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const batch = pending.current;
      pending.current = [];
      setLines(current => [...current, ...batch].slice(-1000));
    });
  }

  useEffect(() => {
    const shell = window.electronAPI.shell;
    const offOut = shell.onStdout(({ line, runId }) => { if (runId === run.current) append("out", line); });
    const offErr = shell.onStderr(({ line, runId }) => { if (runId === run.current) append("err", line); });
    return () => {
      offOut();
      offErr();
      cancelAnimationFrame(frame.current);
      if (run.current) void shell.cancel(run.current).catch(() => {});
      run.current = null;
      onRunning(false);
    };
  }, [project, onRunning]);

  useLayoutEffect(() => {
    if (active && follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [active, lines]);

  const execute = async () => {
    const text = command.trim();
    if (!text || run.current) return;
    const id = crypto.randomUUID();
    run.current = id;
    follow.current = true;
    onRunning(true);
    setRunning(true);
    setCommand("");
    history.current = [...history.current.filter(v => v !== text), text].slice(-60);
    position.current = history.current.length;
    draft.current = "";
    append("cmd", "› " + text);
    try {
      const result = await window.electronAPI.shell.exec(project, text, id);
      if (run.current !== id) return;
      if (result.cancelled) append("status", uiText("dock.stopped"));
      else append(result.code === 0 ? "status" : "err", uiText("dock.exit", { v0: result.code ?? "—" }));
    } catch (error) {
      if (run.current === id) append("err", appText(error instanceof Error ? error.message : String(error)));
    } finally {
      if (run.current === id) {
        run.current = null;
        setRunning(false);
        onRunning(false);
      }
    }
  };

  const cancel = () => {
    if (run.current) void window.electronAPI.shell.cancel(run.current).catch(error => append("err", String(error)));
  };
  return <>
    <div className="dock-tools">
      <RoundedIcon name="folderOpen" size={15} /><span className="truncate flex-1" title={project}>{project}</span>
      <button type="button" title={uiText("dock.clear")} aria-label={uiText("dock.clear")}
        onClick={() => { pending.current = []; setLines([]); }}><RoundedIcon name="trash" size={15} /></button>
    </div>
    <div className="dock-console" onKeyDown={e => {
      if (e.ctrlKey && e.key === "c" && !window.getSelection()?.toString() && running
        && input.current?.selectionStart === input.current?.selectionEnd) { e.preventDefault(); cancel(); }
    }}>
      <div className="dock-log" tabIndex={0} ref={log} role="log" aria-label={uiText("dock.terminal")}
        onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36; }}>
        {!lines.length && <p>{uiText("dock.commandHint")}</p>}
        {lines.map((line, i) => <div key={i} data-kind={line.kind}>{line.text}</div>)}
      </div>
      <form className="dock-prompt" onSubmit={e => { e.preventDefault(); void execute(); }}>
        <span aria-hidden="true">›</span>
        <input ref={input} spellCheck={false} autoComplete="off" value={command} maxLength={32768}
          aria-label={uiText("dock.command")} placeholder={uiText(running ? "dock.running" : "dock.command")}
          onChange={e => { setCommand(e.target.value); position.current = history.current.length; }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
            e.preventDefault();
            if (position.current === history.current.length) draft.current = command;
            position.current = Math.max(0, Math.min(history.current.length, position.current + (e.key === "ArrowUp" ? -1 : 1)));
            setCommand(history.current[position.current] ?? draft.current);
          }} />
        {running ? <button type="button" aria-label={uiText("dock.stop")} title={uiText("dock.stop")} onClick={cancel}>
          <RoundedIcon name="stop" size={16} /></button> :
          <button type="submit" aria-label={uiText("dock.run")} title={uiText("dock.run")} disabled={!command.trim()}>
            <RoundedIcon name="play" size={16} /></button>}
      </form>
    </div>
  </>;
}
