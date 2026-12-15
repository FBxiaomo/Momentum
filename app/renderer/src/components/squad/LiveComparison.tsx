import { useEffect, useState } from "react";
import type { SquadImageRef, SquadMessage } from "@shared/squad";
import { liveText, type LiveEvent } from "./live-model";
import "./live-comparison.css";

type Picture = { path: string; ref: SquadImageRef };
function Frame({ picture, clip }: { picture: Picture; clip?: number }) {
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify(picture.ref);
  useEffect(() => {
    let active = true;
    void window.electronAPI.squad.image(JSON.parse(key)).then(
      data => { if (active) setSrc(data); },
      () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [key]);
  if (failed) return <span className="sl-image-error" role="alert">{liveText("imageError")}</span>;
  return src ? <img draggable={false} alt={picture.path} src={src} onError={() => setFailed(true)}
    style={clip === undefined ? undefined : { clipPath: "inset(0 " + (100 - clip) + "% 0 0)" }} /> : null;
}

export function LiveComparison({ delivered, events }: { delivered: SquadMessage[]; events: LiveEvent[] }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(50);
  const [paths, setPaths] = useState<string[]>([]);
  const pictures = new Map<string, Picture>();
  const add = (path: string, ref: SquadImageRef) => {
    if (/\.(?:png|jpe?g)$/i.test(path)) pictures.set(path, { path, ref });
  };
  for (const { action } of [...events].reverse()) {
    if (action?.state === "ok" && action.path && action.id) add(action.path, { actionId: action.id });
  }
  for (const item of delivered) item.files?.forEach((file, index) => add(file.path, { messageId: item.id, index }));
  if (!pictures.size) return null;
  const files = [...pictures.values()];
  const first = pictures.get(paths[0]!) ?? files[0]!;
  const second = pictures.get(paths[1]!) ?? files[files.length - 1]!;
  const compare = pictures.size > 1;
  const toggle = () => {
    setPaths([first.path, second.path]);
    setOpen(!open);
  };
  return <section className="sl-compare">
    <div className="sl-line">
      <button className="sl-button" aria-expanded={open} onClick={toggle}>
        {liveText(open ? "hideImage" : compare ? "compare" : "picture")} · {pictures.size}</button>
      {open && <small>{liveText("imageNote")}</small>}
    </div>
    {open && <>
      {compare && <div className="sl-line">
        {[first, second].map((picture, i) => <label key={i}>{liveText(i ? "right" : "left")}
          <select value={picture.path} onChange={event => {
            const next = [first.path, second.path];
            if (event.target.value === next[1 - i]) next.reverse();
            else next[i] = event.target.value;
            setPaths(next);
          }}>
            {files.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
          </select></label>)}
      </div>}
      <div className="sl-images">
        {compare && <Frame key={"r:" + JSON.stringify(second.ref)} picture={second} />}
        <Frame key={"l:" + JSON.stringify(first.ref)} picture={first} clip={compare ? position : undefined} />
        {compare && <>
          <span aria-hidden="true" style={{ left: position + "%" }} />
          <input aria-label={liveText("slider")} type="range" min={0} max={100} value={position}
            onChange={event => setPosition(Number(event.target.value))} />
        </>}
      </div>
    </>}
  </section>;
}
