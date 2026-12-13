import { useTranslation } from "react-i18next";
import { t, uiI18n } from "../lib/i18n";
import { useState, useEffect, useRef } from "react";
import { getWorkspaceDir } from "../lib/getWorkspaceDir";

interface SessionBarProps {
  projectPath: string;
  onSessionClick?: (sessionId: string) => void;
  onNewSession?: () => void;
  refreshKey?: number;
  /** 归档会话恢复成功回调(触发主列表刷新) */
  onRestored?: () => void;
}

interface ArchivedSession {
  sessionId: string;
  title: string;
  updatedAt: number;
  pinnedAt?: number;
  archivedAt?: number;
}

/** 归档时间显示:今天 HH:MM / 昨天 / M月D日 / YYYY年M月D日 */
function fmtArchiveTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (startOfDay === startOfToday) {
    return t("sessions.today", { time: d.toLocaleTimeString(uiI18n.language, { hour: "2-digit", minute: "2-digit", hour12: false }) });
  }
  if (startOfDay === startOfToday - 86400000) return t("sessions.yesterday");
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(uiI18n.language, { month: "long", day: "numeric" });
  return d.toLocaleDateString(uiI18n.language, { year: "numeric", month: "long", day: "numeric" });
}

/** 会话功能条:归档 + 新建 平级(各自展开自己的列表) */
export function SessionBar(props: SessionBarProps): JSX.Element {
  const { t } = useTranslation();
  const { projectPath, onNewSession, onSessionClick, refreshKey, onRestored } = props;
  const [showArchive, setShowArchive] = useState(false);
  const [archived, setArchived] = useState<ArchivedSession[]>([]);
  const barRef = useRef<HTMLDivElement>(null);
  const archiveButton = useRef<HTMLButtonElement>(null);

  // 加载归档会话(复用 conv.list 返回的 archivedAt 过滤)
  const loadArchived = () => {
    const path = projectPath || getWorkspaceDir();
    window.electronAPI.conv.list(path).then((sessions) => {
      setArchived((sessions as ArchivedSession[]).filter((s) => s.archivedAt));
    }).catch(() => setArchived([]));
  };
  useEffect(() => { loadArchived(); }, [projectPath, refreshKey]);

  // 恢复归档会话:取消归档标记 + 移除列表 + 通知主列表刷新
  const handleRestore = async (sessionId: string) => {
    await window.electronAPI.conv.unarchiveSession(sessionId);
    setArchived((prev) => prev.filter((s) => s.sessionId !== sessionId));
    onRestored?.();
  };

  // 点击外部关闭
  useEffect(() => {
    if (!showArchive) return;
    const onClick = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setShowArchive(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [showArchive]);

  return (
    <div ref={barRef} className="sb-label flex items-center justify-between"
      onKeyDown={event => {
        if (event.key !== "Escape" || !showArchive) return;
        event.preventDefault();
        setShowArchive(false);
        archiveButton.current?.focus();
      }} style={{ padding: "var(--s3) var(--s2) var(--s1)" }}>
      {/* 归档按钮(仅时钟图标) */}
      <button
        ref={archiveButton}
        type="button"
        aria-label={t("ui.SessionHistory.archive")}
        className="sb-menu-btn"
        aria-expanded={showArchive}
        onClick={() => { setShowArchive(!showArchive); }}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      </button>

      {/* 新建会话 */}
      <button
        className="sb-menu-btn" type="button" aria-label={t("ui.App.newSession")}
        onClick={() => { onNewSession?.(); setShowArchive(false); }}
      >
        {/* 圆角气泡 + 加号。图形几乎填满 viewBox（墨迹占 90%，原方角气泡仅 82%），
            同尺寸下会明显更大，故显示尺寸收一档到 14px：墨迹 12.60px，与旁边归档图标一致 */}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="w-[14px] h-[14px]">
          <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />
          <path d="M8 12h8" />
          <path d="M12 8v8" />
        </svg>
      </button>

      {/* 归档列表:浮层底色 + 行圆角块(标题 + 下方时间 + 悬停恢复) */}
      {showArchive && (
        <div className="md-menu absolute top-full left-3 right-3 mt-1 max-h-48 overflow-y-auto z-dropdown">
          {archived.length > 0 ? (
            archived.map((s) => (
              <div
                key={s.sessionId}
                className="group flex items-center gap-1"
              >
                <button type="button" className="md-menu-item min-w-0 flex-1"
                  onClick={() => { onSessionClick?.(s.sessionId); setShowArchive(false); }}>
                  <span className="min-w-0 leading-tight">
                    <span className="block text-xs truncate">{s.title}</span>
                    <span className="block text-[length:var(--text-2xs)] text-text-secondary mt-0.5">{s.archivedAt ? fmtArchiveTime(s.archivedAt) : ""}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="shrink-0 px-1.5 py-0.5 rounded-[var(--radius-lg)] text-[length:var(--text-11)] text-text-secondary border border-border/50 bg-surface/60 hover:text-text-primary hover:bg-surface-hover motion-effects-fast opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                 
                  onClick={(e) => { e.stopPropagation(); handleRestore(s.sessionId); }}
                >
                  {t("sessions.restore")}
                </button>
              </div>
            ))
          ) : (
            <div className="px-3 py-2 text-[length:var(--text-11)] text-text-secondary text-center">{t("sessions.noArchives")}</div>
          )}
        </div>
      )}
    </div>
  );
}
