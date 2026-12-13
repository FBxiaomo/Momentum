import { useEffect, useState } from "react";
import { benchmarks, defaults, type Budget, type DeskAction, type DeskState } from "@shared/workbench";
import { uiText, useUiLocale } from "../../lib/i18n";

export function Workbench({ page }: { page: "runs" | "files" }) {
  useUiLocale();
  const [data, setData] = useState<DeskState>();
  const [budget, setBudget] = useState<Budget>(defaults);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const [filter, setFilter] = useState("");
  async function send(request: DeskAction) {
    setBusy(true);
    setMessage("");
    try {
      const state = await window.electronAPI.project.desk(request);
      setData(state);
      setSelected(request.action === "preview" ? request.id : "");
      if (!data || request.action === "save") setBudget(state.budget);
      if (request.action === "save") setMessage(uiText("desk.saved"));
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void send({ action: "load" }); }, []);
  const labels = { minutes: uiText("desk.minutes"), usd: uiText("desk.usd"), tokens: uiText("desk.tokens"), retries: uiText("desk.retries"), repeats: uiText("desk.repeats") };
  const runs = data?.runs.filter(r => (r.model + " " + r.agent + " " + r.status + " " + (r.benchmark?.id ?? "")).toLowerCase().includes(filter.toLowerCase())) ?? [];
  const passed = runs.filter(r => r.status === "passed").length;
  return <fieldset disabled={busy} className="min-w-0 space-y-3 text-sm text-text-primary">
    <div className="flex gap-2 items-center">
      <input className="em-input flex-1 min-w-0 px-2 py-1" value={filter} onChange={e => setFilter(e.target.value)}
        aria-label={uiText(page === "files" ? "desk.fileName" : "desk.filter")}
        placeholder={page === "files" ? (uiText("desk.fileName")) : (uiText("desk.filter"))} />
      <button className="settings-action" onClick={() => void send({ action: "load" })}>{uiText("desk.refresh")}</button>
    </div>
    {message && <p role="status" className="break-words">{message}</p>}
    {data && (page === "runs" ? <>
      <p>{uiText("desk.budgetHint")}</p>
      <div className="grid grid-cols-2 gap-2">{(Object.keys(labels) as (keyof Budget)[]).map(k =>
        <label key={k}>{labels[k]}<input type="number" min="0" step={k === "usd" ? "any" : 1}
          className="em-input w-full px-2 py-1" value={budget[k]} onChange={e => setBudget({ ...budget, [k]: Number(e.target.value) })} /></label>)}</div>
      <button className="settings-action btn-accent" onClick={() => void send({ action: "save", budget })}>{uiText("desk.save")}</button>
      <details>
        <summary className="cursor-pointer">{uiText("desk.benchmarks")}</summary>
        <p>{uiText("desk.help")}</p>
        {benchmarks.map(b => <button className="settings-action" data-tone="quiet" key={b.id} onClick={() => {
          const instruction = uiText("desk.instruction");
          void navigator.clipboard.writeText(instruction + "\n[benchmark:" + b.id + "] " + b.task)
            .then(() => setMessage(uiText("desk.copied"))).catch(error => setMessage(String(error)));
        }}>{uiText("desk.copy")}{b.id}</button>)}
      </details>
      <h3>{uiText("desk.completed")} · {passed}/{runs.length} ·
        {uiText("desk.verified")}{runs.filter(r => r.verified).length} · ${runs.reduce((sum, r) => sum + r.usd, 0).toFixed(4)}</h3>
      {runs.map((r, i) => <div key={i} className="border-t py-2 break-words">
        {new Date(r.at).toLocaleString()} · {r.agent} · {r.model} · {r.status} {r.verified && "✓"}
        {r.benchmark && <strong> · {r.benchmark.id} {r.benchmark.pass ? (uiText("desk.correct")) : (uiText("desk.incorrect"))}</strong>}
        <p className="text-text-secondary">{(r.ms / 1000).toFixed(1)}s · {r.tokens} tokens · {r.requests} {uiText("desk.requests")} · ${r.usd.toFixed(5)}</p>
      </div>)}
    </> : <>
      <p>{uiText("desk.filesHint")}</p>
      <button className="settings-action btn-accent" onClick={() => void send({ action: "add" })}>{uiText("desk.add")}</button>
      {data.files.filter(f => f.name.toLowerCase().includes(filter.toLowerCase())).map(f => <div key={f.id} className="border-t py-2">
        <strong className="break-all">{f.name} · v{f.version}</strong>
        <p>{new Date(f.at).toLocaleString()} · {f.size.toLocaleString()} B</p>
        <div className="mt-2 flex flex-wrap gap-2">
        {(["preview", "export", "remove"] as const).map((action, i) => <button key={action} className="settings-action" data-tone={action === "remove" ? "danger" : undefined}
          onClick={() => void send({ action, id: f.id })}>{[uiText("desk.compare"), uiText("desk.export"), uiText("common.delete")][i]}</button>)}
        </div>
        {selected === f.id && <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{data.preview}</pre>}
      </div>)}
    </>)}
  </fieldset>;
}
