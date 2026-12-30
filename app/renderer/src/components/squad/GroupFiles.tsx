import { useState } from "react";
import type { GroupFile, GroupFileAction, SquadMessage } from "@shared/squad";
import { uiText } from "../../lib/i18n";
import { RoundedIcon } from "../ui/RoundedIcon";
import { toast } from "../ui/Toast";
import "./group-files.css";

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

function FileCard({ file, messageId, index }: { file: GroupFile; messageId: string; index: number }) {
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const name = file.path.split("/").at(-1)!;
  const folder = file.path.slice(0, -name.length);
  const perform = async (action: GroupFileAction) => {
    if (busy) return;
    setBusy(true);
    try {
      await window.electronAPI.squad.fileAction(messageId, index, action);
      setUnavailable(false);
      if (action === "copy") toast(uiText("squad.copied"));
    } catch {
      setUnavailable(true);
    } finally { setBusy(false); }
  };
  return <li className="squad-file-card">
    <span className="squad-file-icon"><RoundedIcon name="document" size={18} /></span>
    <div className="min-w-0" title={file.path}>
      <strong className="truncate block">{name}</strong>
      <div className="squad-file-info">{folder && <span className="truncate">{folder}</span>}<span>{size(file.bytes)}</span></div>
    </div>
    <div className="squad-file-controls">
      {file.previewable && <button type="button" disabled={busy} className="squad-file-preview"
        aria-label={uiText("squad.file.preview") + " " + name} onClick={() => void perform("preview")}>
        <RoundedIcon name="external" size={14} />{uiText("squad.file.preview")}
      </button>}
      {(["reveal", "copy"] as const).map(action => <button type="button" key={action} disabled={busy}
        title={uiText("squad.file." + action)} aria-label={uiText("squad.file." + action) + " " + name}
        onClick={() => void perform(action)}>
        <RoundedIcon name={action === "reveal" ? "folderOpen" : "copy"} size={16} />
      </button>)}
    </div>
    {unavailable && <span role="alert">{uiText("squad.file.unavailable")}</span>}
  </li>;
}

export function GroupFiles({ files, messageId }: { files?: GroupFile[]; messageId: string }) {
  if (!files?.length) return null;
  return <ul className="squad-file-list">
    {files.map((file, index) => <FileCard key={file.path} file={file} messageId={messageId} index={index} />)}
  </ul>;
}

// 同一相对路径的存档会打开最新文件。汇总区只展示最后一次交付，保留原消息的附件索引。
export function DeliveredFiles({ messages }: { messages: SquadMessage[] }) {
  const latest = new Map<string, { file: GroupFile; messageId: string; index: number }>();
  for (const message of messages) message.files?.forEach((file, index) => {
    latest.set(file.workspace + "/" + file.path, { file, messageId: message.id, index });
  });
  if (!latest.size) return null;
  return <ul className="squad-file-list">
    {Array.from(latest, ([key, props]) => <FileCard key={key + props.messageId} {...props} />)}
  </ul>;
}
