import { useEffect, useRef, useState, type ReactNode } from "react";
import { botDesign, type BotDesign } from "@shared/mlin-bot";
import { uiText } from "../../../lib/i18n";
import { setCharacterStyle, useCatId } from "../../../stores/mlin-launcher-layout";
import { toast } from "../../ui/Toast";
import { Modal } from "../../ui/Modal";
import { useLayerPresence } from "../../ui/use-layer-presence";
import { CatVisual } from "./CatVisual";
import { BotVisual } from "./BotVisual";
import { CAT_GESTURES, DEFAULT_BOT, GESTURES, isCat, PET_IDS, type CatId, type PetId } from "./cat-state";
import { removeBot, saveBot, useBots, type SavedBot } from "./bot-store";
import "./cat-stage.css";

const label = (key: string) => uiText("mlin.bot." + key);
const previewId = "bot-00000000-0000-4000-8000-000000000000";
const previews = ["idle", "thinking", "replying", "done"] as const;
function choose(id: PetId) {
  try { setCharacterStyle(id); }
  catch { toast(uiText("ui.Mlin.layoutSaveFailed")); }
}

function PartnerPreview({ id }: { id: CatId | typeof DEFAULT_BOT }) {
  const [step, setStep] = useState(-1);
  const moves = id !== DEFAULT_BOT ? CAT_GESTURES : ["wink", "pet", "play", "love", ...GESTURES.filter(move =>
    !["wink", "pet", "play", "love"].includes(move))] as const;
  const title = uiText("mlin.cat.touch", { v0: uiText("mlin.cat." + id) });
  return <button type="button" className={id === DEFAULT_BOT ? "mlin-mai-preview" : "mlin-kitten-preview"} aria-label={title} title={title}
    onClick={() => setStep(value => (value + 1) % moves.length)}>
    <CatVisual cat={id} size={124} gesture={moves[step]} />
  </button>;
}

export function PartnerDialog({ open, onClose, title, model, children }: {
  open: boolean; onClose: () => void; title: string; model?: string; children?: ReactNode;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const presence = useLayerPresence(open ? true : null, overlay);
  if (!presence.value) return null;
  return <Modal open={open} overlayRef={overlay} onClose={onClose} overlayClassName="bg-black/35 p-4">
    <section role="dialog" aria-modal="true" aria-label={title} className="mlin-cat-picker">
      <button type="button" className="mlin-picker-close" aria-label={uiText("common.close")} onClick={onClose}>×</button>
      <PartnerPicker key={presence.cycle} model={model} active={open} />
      {children}
    </section>
  </Modal>;
}

export function PartnerPicker({ model, compact = false, active = true }: { model?: string; compact?: boolean; active?: boolean }) {
  const bots = useBots();
  const selected = useCatId();
  const current = bots.find(item => item.id === selected);
  const [editing, setEditing] = useState<SavedBot | "new" | null>(null);
  if (editing) return <BotEditor existing={editing === "new" ? undefined : editing}
    model={model} active={active} back={() => setEditing(null)} />;
  return <div className="mlin-partners">
    {!compact && <div className="mlin-partner-current">
      {selected === DEFAULT_BOT || isCat(selected)
        ? <PartnerPreview key={selected} id={selected} /> : <CatVisual cat={selected} size={124} />}
      <h2>{current?.design.name ?? uiText("mlin.cat." + selected)}</h2>
    </div>}
    <div className="mlin-partner-label"><h3>BOT</h3>
      <button type="button" className="mlin-bot-add" aria-label={label("add")} title={label("add")}
        onClick={() => setEditing("new")}>+</button>
      {!bots.length && <button type="button" className="mlin-bot-hint" onClick={() => setEditing("new")}>{label("empty")}</button>}
      {current && <button type="button" className="mlin-bot-edit" onClick={() => setEditing(current)}>{label("edit")}</button>}
    </div>
    <div className="mlin-picker-options mlin-bot-options">
      <button type="button" aria-pressed={selected === DEFAULT_BOT} onClick={() => choose(DEFAULT_BOT)}>
        <CatVisual cat={DEFAULT_BOT} size="100%" still /><span>{uiText("mlin.cat.mai")}</span>
      </button>
      {bots.map(({ id, design }) => <button key={id} type="button" aria-pressed={selected === id}
        title={design.name} onClick={() => choose(id)}>
        <BotVisual cat={id} design={design} size="100%" still /><span>{design.name}</span>
      </button>)}
    </div>
    <div className="mlin-partner-label mlin-zoo-label"><h3>ZOO</h3></div>
    <div className="mlin-picker-options">
      {PET_IDS.map(id => <button key={id} type="button" aria-pressed={selected === id} onClick={() => choose(id)}>
        <CatVisual cat={id} size="100%" still />
        <span>{uiText("mlin.cat." + id)}</span>
      </button>)}
    </div>
  </div>;
}

function BotEditor({ existing, model, back, active }: { existing?: SavedBot; model?: string; back: () => void; active: boolean }) {
  const [design, setDesign] = useState(existing?.design);
  const [name, setName] = useState(existing?.design.name ?? "");
  const [previous, setPrevious] = useState<BotDesign>();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [activity, setActivity] = useState<typeof previews[number]>("idle");
  const request = useRef<string | null>(null);
  const selected = useCatId();
  function cancel() {
    const id = request.current;
    request.current = null;
    if (id) void window.electronAPI?.mlin?.cancelBot(id).catch(() => {});
  }
  // 关闭即取消生成，不等退场画面卸载。
  useEffect(() => active ? cancel : undefined, [active]);
  async function generate() {
    if (!prompt.trim() || request.current) return;
    const requestId = crypto.randomUUID();
    request.current = requestId;
    setBusy(true);
    setError("");
    try {
      const prior = design && { ...design, name: name.trim() || design.name };
      const response = await window.electronAPI.mlin.generateBot({ requestId, model, prompt: prompt.trim(), previous: prior });
      if (request.current !== requestId) return;
      const parsed = botDesign.safeParse(response);
      if (!parsed.success) throw new Error("BOT_INVALID_DESIGN");
      setPrevious(prior);
      setDesign(parsed.data);
      setName(parsed.data.name);
      setPrompt("");
      setActivity("idle");
    } catch (reason) {
      if (request.current !== requestId) return;
      const message = String(reason);
      setError(label(message.includes("BOT_NO_MODEL") ? "noModel" : message.includes("BOT_INVALID_DESIGN") ? "invalid" : "failed"));
    } finally {
      if (request.current === requestId) { request.current = null; setBusy(false); }
    }
  }
  function save() {
    if (!design || !name.trim() || busy) return;
    try {
      setCharacterStyle(saveBot({ ...design, name: name.trim() }, existing?.id));
      back();
    } catch { setError(uiText("ui.Mlin.layoutSaveFailed")); }
  }
  function discard() {
    if (!existing) return;
    try {
      if (selected === existing.id) setCharacterStyle(DEFAULT_BOT);
      removeBot(existing.id);
      back();
    } catch { setError(uiText("ui.Mlin.layoutSaveFailed")); }
  }
  return <div className="mlin-bot-editor">
    <header><button type="button" onClick={back}>‹ {label("back")}</button>
      <h3>{label(existing ? "title" : "add")}</h3></header>
    {design && <>
      <div className="mlin-bot-preview">
        <BotVisual cat={existing?.id ?? previewId} design={design} size={164} activity={activity} />
        <div role="group" aria-label={label("preview")}>{previews.map(value =>
          <button key={value} type="button" aria-pressed={value === activity} onClick={() => setActivity(value)}>{label(value)}</button>)}</div>
      </div>
      <label>{label("name")}<input value={name} maxLength={24} disabled={busy} onChange={event => setName(event.target.value)} /></label>
    </>}
    <label>{label(design ? "refine" : "prompt")}
      <textarea autoFocus rows={design ? 3 : 5} maxLength={1200} value={prompt} disabled={busy}
        onChange={event => setPrompt(event.target.value)} placeholder={label(design ? "change" : "example")}
        onKeyDown={event => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault(); void generate();
          }
        }} />
    </label>
    <small>{label("privacy")}</small>
    {error && <p role="alert">{error}</p>}
    <div className="mlin-bot-actions">
      {busy ? <><span role="status">{label("busy")}</span><button type="button" onClick={() => { cancel(); setBusy(false); }}>{label("cancel")}</button></> :
        <>
          {previous && <button type="button" onClick={() => { setDesign(previous); setName(previous.name); setPrevious(undefined); }}>{label("undo")}</button>}
          <button type="button" className={design ? "" : "primary"} disabled={!prompt.trim()} onClick={generate}>{label(design ? "update" : "generate")}</button>
          {design && <button type="button" className="primary" disabled={!name.trim()} onClick={save}>{label("save")}</button>}
        </>}
    </div>
    {existing && !busy && <div className="mlin-bot-remove">
      {confirm ? <><span>{label("sure")}</span><button type="button" onClick={() => setConfirm(false)}>{label("no")}</button>
        <button type="button" onClick={discard}>{label("yes")}</button></> :
        <button type="button" onClick={() => setConfirm(true)}>{label("remove")}</button>}
    </div>}
  </div>;
}
