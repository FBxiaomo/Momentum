import { formatDate } from "../lib/locale-format";
import { uiText, useUiLocale } from "../lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatMessage } from "./chat-utils";

interface QuestionHistoryProps {
  sessionId?: string;
  messages: ChatMessage[];
  /** 消息滚动容器（用于滚动时自动高亮当前阅读位置对应的刻度条） */
  scrollContainer?: HTMLDivElement | null;
  /** 点击提问记录：滚动到对应消息（顶部对齐）并高亮 */
  onJump: (msgId: number) => void;
}

interface QuestionEntry {
  msg: ChatMessage;
  messageIndex: number;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return formatDate(d, { hour: "2-digit", minute: "2-digit" });
  }
  return formatDate(d, { month: "2-digit", day: "2-digit" });
}

/** 历史提问导航：
 *  - 宽屏（workspace 容器 >= 730px）且有历史提问时，在右侧边缘展示 DSH 风格条形刻度导航（悬停预览 + 点击直达 + 滚动同步高亮）；
 *  - 窄屏回退为右上角悬浮图标按钮 + 右侧搜索抽屉（宽屏亦可从条形导航顶部搜索按钮打开抽屉）。 */
export function QuestionHistory({ sessionId, messages, scrollContainer, onJump }: QuestionHistoryProps): JSX.Element {
  useUiLocale();
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState<{ idx: number; top: number; right: number } | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);

  // 会话切换自动关闭并重置状态
  useEffect(() => {
    setOpen(false);
    setHovered(null);
    setActiveId(null);
  }, [sessionId]);

  // Escape 关闭
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  // 搜索关键词（历史输入过滤）
  const [query, setQuery] = useState("");

  // 用户提问（保留原始索引用于匹配虚拟列表 [data-index]）：role=user 且有正文、非系统消息
  const questions = useMemo<QuestionEntry[]>(() => {
    const result: QuestionEntry[] = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m && m.role === "user" && m.text && !m.customType) {
        result.push({ msg: m, messageIndex: i });
      }
    }
    return result;
  }, [messages]);

  // 默认高亮最新一条用户提问；随消息列表变化同步兜底
  const latestId = questions.length > 0 ? questions[questions.length - 1]!.msg.id : null;
  useEffect(() => {
    if (latestId === null) {
      setActiveId(null);
      return;
    }
    setActiveId((prev) => (prev !== null && questions.some((q) => q.msg.id === prev) ? prev : latestId));
  }, [latestId, questions]);

  // 跟随对话滚动同步当前阅读到的提问刻度
  useEffect(() => {
    if (!scrollContainer || questions.length === 0) return;
    let rafId = 0;
    const syncActive = () => {
      rafId = 0;
      const distFromBottom = scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight;
      if (distFromBottom < 24) {
        setActiveId(questions[questions.length - 1]!.msg.id);
        return;
      }
      const containerRect = scrollContainer.getBoundingClientRect();
      const thresholdY = containerRect.top + containerRect.height * 0.35;
      let matched: number | null = null;
      let firstVisible: number | null = null;
      for (const q of questions) {
        const row = scrollContainer.querySelector<HTMLElement>(`[data-index="${q.messageIndex}"]`);
        if (!row) continue;
        const rect = row.getBoundingClientRect();
        if (firstVisible === null && rect.bottom >= containerRect.top) {
          firstVisible = q.msg.id;
        }
        if (rect.top <= thresholdY) {
          matched = q.msg.id;
        }
      }
      const next = matched ?? firstVisible;
      if (next !== null) setActiveId(next);
    };
    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(syncActive);
    };
    scrollContainer.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollContainer.removeEventListener("scroll", onScroll);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [scrollContainer, questions]);

  // 最新在上（抽屉搜索列表）；有搜索词时按正文过滤（大小写不敏感）
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = [...questions].reverse();
    if (!q) return base;
    return base.filter(({ msg }) => (msg.text || "").toLowerCase().includes(q));
  }, [questions, query]);

  // 无蒙版抽屉：点击抽屉外区域关闭
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const railSearchRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (drawerRef.current?.contains(target) || btnRef.current?.contains(target) || railSearchRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // 打开抽屉时聚焦搜索框
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const handleJump = useCallback((id: number) => {
    setActiveId(id);
    setHovered(null);
    setOpen(false);
    onJump(id);
  }, [onJump]);

  const activeIdx = useMemo(() => {
    if (questions.length === 0) return -1;
    const found = questions.findIndex((q) => q.msg.id === activeId);
    return found >= 0 ? found : questions.length - 1;
  }, [questions, activeId]);

  const focusIdx = hovered ? hovered.idx : activeIdx;
  const hoveredQuestion = hovered ? questions[hovered.idx]?.msg : undefined;

  return (
    <>
      {/* 窄屏（或尚无历史提问时）展示右上角悬浮按钮；宽屏有提问时由右侧条形导航接管 */}
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`qh-trigger-btn no-drag absolute top-1 right-[18px] z-float w-8 h-8 rounded-[var(--radius-lg)] flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors${questions.length > 0 ? " has-questions" : ""}`}
        aria-label={uiText("ui.QuestionHistory.searchInputHistory")}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 2C17.5228 2 22 6.47715 22 12C22 17.5228 17.5228 22 12 22C10.298 22 8.69525 21.5748 7.29229 20.8248L2 22L3.17629 16.7097C2.42562 15.3063 2 13.7028 2 12C2 6.47715 6.47715 2 12 2ZM12 4C7.58172 4 4 7.58172 4 12C4 13.3347 4.32563 14.6181 4.93987 15.7664L5.28952 16.4201L4.63445 19.3663L7.58189 18.7118L8.23518 19.061C9.38315 19.6747 10.6659 20 12 20C16.4183 20 20 16.4183 20 12C20 7.58172 16.4183 4 12 4ZM13 7V12H17V14H11V7H13Z" /></svg>
      </button>

      {/* 宽屏右侧 DSH 风格条形历史输入导航（达到 workspace 容器最小宽度时显示） */}
      {questions.length > 0 && (
        <nav
          className="qh-rail no-drag"
          aria-label={uiText("ui.QuestionHistory.searchInputHistory")}
          onMouseLeave={() => setHovered(null)}
        >
          <button
            ref={railSearchRef}
            type="button"
            className="qh-rail-search"
            title={uiText("ui.QuestionHistory.searchInputHistory")}
            aria-label={uiText("ui.QuestionHistory.searchInputHistory")}
            onClick={() => {
              setHovered(null);
              setOpen((v) => !v);
            }}
          >
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.3-4.3" />
            </svg>
          </button>
          <div className="qh-rail-ticks">
            {questions.map(({ msg }, i) => {
              const isCurrent = i === activeIdx;
              const isHovered = hovered?.idx === i;
              const dist = focusIdx >= 0 ? Math.abs(i - focusIdx) : 99;
              const tier = dist === 0 ? "0" : dist <= 3 ? "1" : "2";
              return (
                <button
                  key={msg.id}
                  type="button"
                  className={`qh-tick${isCurrent ? " is-active" : ""}${isHovered ? " is-hovered" : ""}`}
                  data-tier={tier}
                  aria-label={msg.text}
                  onMouseEnter={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHovered({
                      idx: i,
                      top: rect.top + rect.height / 2,
                      right: window.innerWidth - rect.left + 10,
                    });
                  }}
                  onFocus={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHovered({
                      idx: i,
                      top: rect.top + rect.height / 2,
                      right: window.innerWidth - rect.left + 10,
                    });
                  }}
                  onBlur={() => setHovered(null)}
                  onClick={() => handleJump(msg.id)}
                >
                  <span className="qh-tick-bar" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* 悬停刻度时的轻量预览气泡（Portal 到 body，避免被裁剪） */}
      {hovered && hoveredQuestion && !open && createPortal(
        <div
          className="qh-preview-card"
          style={{
            top: Math.max(48, Math.min(hovered.top, window.innerHeight - 64)),
            right: hovered.right,
          }}
          role="tooltip"
        >
          <div className="qh-preview-meta">
            <span>#{hovered.idx + 1}</span>
            <span className="tabular-nums">{formatTime(hoveredQuestion.timestamp)}</span>
          </div>
          <div className="qh-preview-text">{hoveredQuestion.text}</div>
        </div>,
        document.body,
      )}

      {open && createPortal(
        <div
          ref={drawerRef}
          className="em-glass no-drag fixed right-0 top-0 bottom-0 w-[300px] z-dialog flex flex-col rounded-l-[var(--radius-lg)] shadow-2xl motion-drawer-in"
        >
          <div className="shrink-0 px-3 pt-[20px] pb-2">
            <div className="relative h-10 rounded-[var(--radius-lg)] border border-border/60 bg-surface/70 overflow-hidden" onMouseDown={() => inputRef.current?.focus()}>
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={uiText("ui.QuestionHistory.searchInputHistory")}
                onMouseDown={() => inputRef.current?.focus()}
                className="absolute left-0 right-0 top-0.5 bottom-0.5 w-full h-full pl-9 pr-8 bg-transparent border-none outline-none appearance-none text-xs text-text-primary placeholder:text-text-muted"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
                >
                  <svg viewBox="0 0 14 14" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3 3l8 8M11 3L3 11"/></svg>
                </button>
              )}
            </div>
          </div>
          <div
            className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-1"
            style={{
              maskImage: "linear-gradient(to top, transparent 0, black 24px)",
              WebkitMaskImage: "linear-gradient(to top, transparent 0, black 24px)",
            }}
          >
            {list.length === 0 ? (
              <div className="flex items-center justify-center h-full text-xs text-text-muted">{query.trim() ? uiText("ui.QuestionHistory.noMatchingResults") : uiText("ui.QuestionHistory.noInputHistory")}</div>
            ) : (
              list.map(({ msg }) => (
                <button
                  key={msg.id}
                  type="button"
                  onClick={() => handleJump(msg.id)}
                  className="w-full text-left px-3 py-2 rounded-[var(--radius-lg)] hover:bg-surface-hover transition-colors"
                >
                  <div className="text-[length:var(--text-2xs)] text-text-secondary mb-0.5 tabular-nums">{formatTime(msg.timestamp)}</div>
                  <div className="text-xs text-text-primary leading-snug line-clamp-2 break-words">{msg.text}</div>
                </button>
              ))
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
