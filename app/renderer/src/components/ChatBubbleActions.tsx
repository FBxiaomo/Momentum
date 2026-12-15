import { RoundedIcon } from "./ui/RoundedIcon";
import { uiText, useUiLocale } from "../lib/i18n";
import { useState, type ReactNode } from "react";
import { usePinStore } from "../stores/pin-store";

/** 气泡复制按钮：复制整条文本 */
function CopyBubbleBtn({ text }: { text: string }): JSX.Element {
  useUiLocale();
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };
  return (
    <button
      onClick={handleCopy}
      aria-label={uiText("common.copy")}
      title={uiText("common.copy")}

      className="flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors"
    >
      {copied ? (
        <RoundedIcon name="check" size={14} />
      ) : (
        <RoundedIcon name="copy" size={14} />
      )}
    </button>
  );
}

/** 气泡钉住按钮：把整条文本钉为便签；
    已钉状态由 store 驱动（同内容便签存在即显示勾，任何入口钉住/删除都联动） */
function PinBubbleBtn({ text, onPin, sid }: { text: string; onPin: (text: string) => void; sid: string }): JSX.Element {
  useUiLocale();
  const pinned = usePinStore((s) => (s.pinsBySession[sid] || []).some((p) => p.content === text));
  const handlePin = () => {
    if (!text.trim()) return;
    onPin(text);
  };
  return (
    <button
      onClick={handlePin}
      aria-label={uiText("ui.ChatPanel.pin")}
      title={uiText("ui.ChatPanel.pin")}

      className="flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors"
    >
      {pinned ? (
        <RoundedIcon name="check" size={14} />
      ) : (
        <RoundedIcon name="pin" size={14} />
      )}
    </button>
  );
}

/** 气泡重新生成按钮：撤回这条回答的提问后用原文重发（语义/顺序见 ChatPanel.handleRegenerate）；
    不可用时置灰并把原因放进 title（同 user 气泡的编辑入口） */
function RegenerateBubbleBtn({ disabledReason, onClick }: { disabledReason?: string; onClick: () => void }): JSX.Element {
  useUiLocale();
  return (
    <button
      onClick={onClick}
      disabled={!!disabledReason}
      title={disabledReason ?? uiText("ui.ChatBubbleActions.regenerate")}
      aria-label={uiText("ui.ChatBubbleActions.regenerateThisResponse")}
      className={`flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary transition-colors ${disabledReason ? "opacity-40 cursor-not-allowed" : "hover:text-text-primary hover:bg-surface-hover"}`}
    >
      <RoundedIcon name="retry" size={14} />
    </button>
  );
}

function EditBubbleBtn({ disabledReason, onClick }: { disabledReason?: string; onClick: () => void }): JSX.Element {
  useUiLocale();
  return <button type="button" onClick={onClick} disabled={!!disabledReason}
    title={disabledReason ?? uiText("ui.ChatPanel.editAndResend")} aria-label={uiText("ui.ChatPanel.editMessage2")}
    className={`flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary transition-colors ${disabledReason ? "opacity-40 cursor-not-allowed" : "hover:text-text-primary hover:bg-surface-hover"}`}>
    <RoundedIcon name="edit" size={14} />
  </button>;
}

/** 按消息类型提供操作，悬停或键盘聚焦时显示。 */
export function BubbleActions({ text, pin, visible, regenerate, edit, fork, reply, metadata, inline = false }: {
  text: string;
  visible: boolean;
  pin?: { sid: string; onPin: (text: string) => void };
  metadata?: ReactNode;
  /** 重新生成入口：只有 assistant 气泡传（undefined = 不渲染该按钮）；不可用时置灰 + title 说明原因 */
  regenerate?: { disabledReason?: string; onClick: () => void };
  edit?: { disabledReason?: string; onClick: () => void };
  fork?: () => void;
  reply?: { label: string; onClick: () => void };
  /** 用户气泡的复制、编辑共用一行；其它气泡在正文下方独占操作行。 */
  inline?: boolean;
}): JSX.Element {
  return (
    <div inert={!visible} className={`${inline ? "shrink-0" : "mt-1"} flex items-center ${metadata ? "bubble-actions-with-meta" : ""} transition-opacity duration-effects-fast ease-effects-fast ${visible ? "opacity-100" : "opacity-0 pointer-events-none"}`}>
      <div className="flex items-center shrink-0">
        <CopyBubbleBtn text={text} />
        {reply && <button type="button" onClick={reply.onClick} title={reply.label} aria-label={reply.label}
          className="flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors">
          <RoundedIcon name="chat" size={14} />
        </button>}
        {pin && <PinBubbleBtn text={text} {...pin} />}
        {edit && <EditBubbleBtn disabledReason={edit.disabledReason} onClick={edit.onClick} />}
        {regenerate && <RegenerateBubbleBtn disabledReason={regenerate.disabledReason} onClick={regenerate.onClick} />}
        {fork && <button type="button" onClick={fork}
          title={uiText("ui.ChatPanel.branchFromHere")} aria-label={uiText("ui.ChatPanel.branchFromHere")}
          className="flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors">
          <RoundedIcon name="branch" size={14} />
        </button>}
      </div>
      {metadata}
    </div>
  );
}

// ── 群聊角色头像色板(同一角色固定颜色,需求 4) ─────
const GROUP_AVATAR_COLORS = ["#6366f1", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16"];
export function roleColor(role: string): string {
  let h = 0;
  for (let i = 0; i < role.length; i++) h = (h * 31 + role.charCodeAt(i)) >>> 0;
  return GROUP_AVATAR_COLORS[h % GROUP_AVATAR_COLORS.length]!;
}

// ── Doc Icon ────────────────────────────────────────
export function DocIcon({ name }: { name: string }): JSX.Element {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  const codeExts = new Set(["html","htm","css","scss","ts","tsx","js","jsx","py","rs","go","java","c","cpp","h","hpp","cs","rb","php","swift","kt","scala","sh","bash","zsh","vue","svelte","sql","r","dart","lua","zig","elm","hs","clj","fs","fsx","rkt","scm","ss"]);
  const dataExts = new Set(["csv","xls","xlsx","ods","tsv"]);
  const configExts = new Set(["env","gitignore","dockerfile","cfg","ini","conf","toml","yml","yaml","json","xml","makefile","cmake","gradle","lock","editorconfig","prettierrc","eslintrc"]);
  const docExts = new Set(["md","markdown","txt","pdf","doc","docx","pages","rst","tex","log"]);
  const kind = docExts.has(ext) ? "doc" : codeExts.has(ext) ? "code" : dataExts.has(ext) ? "data" : configExts.has(ext) ? "config" : "other";
  return (
    <svg viewBox="0 0 24 24" fill="none" className="w-8 h-8 shrink-0" aria-hidden="true" focusable="false"
      style={{ color: `var(--color-file-${kind}-stroke)` }} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="2" width="18" height="20" rx="4.5" strokeWidth="1.2" fill={`var(--color-file-${kind}-bg)`} />
      {kind === "doc" && <text x="12" y="12.4" dominantBaseline="central" textAnchor="middle" fill="currentColor" stroke="none"
        fontSize="6.6" fontWeight="700" fontFamily="system-ui">{ext === "pdf" ? "PDF" : "DOC"}</text>}
      {kind === "code" && <path d="M9 9.4 6.6 12 9 14.6m6-5.2 2.4 2.6-2.4 2.6m-2-6.8-2 8.4" />}
      {kind === "data" && <><rect x="6.7" y="7.2" width="10.6" height="9.6" rx="1.9" /><path d="M7 11h10m-6 0v5.5" /></>}
      {kind === "config" && <><path d="M6.9 9h2m3.4 0h4.8m-10.2 6h4.8m3.4 0h2" /><circle cx="10.6" cy="9" r="1.7" /><circle cx="13.4" cy="15" r="1.7" /></>}
      {kind === "other" && <path d="M7.8 8h8.4m-8.4 4h8.4m-8.4 4h5" />}
    </svg>
  );
}
