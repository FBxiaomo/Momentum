import { RoundedIcon } from "./ui/RoundedIcon";
import { formatDate } from "../lib/locale-format";
import { uiText, useUiLocale } from "../lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatMessage } from "./chat-utils";

interface QuestionHistoryProps {
  action?: React.ReactNode;
  /** 长群聊按需搜索，滚动刻度仍然只跟踪当前页。 */
  searchHistory?: (query: string, page: number) => Promise<{ items: Pick<ChatMessage, "id" | "text" | "timestamp">[]; more: boolean }>;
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
 *  - 项目会话始终将历史和项目工具放在右上角，其他页面宽屏时由刻度导航提供搜索入口。 */
export function QuestionHistory({ action, sessionId, messages, scrollContainer, onJump, searchHistory }: QuestionHistoryProps): JSX.Element {
  useUiLocale();
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState<{ idx: number; top: number; right: number } | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  // 虚拟列表校正位置时可能触发多次 scroll，短回复或接近底部时不能覆盖刚选中的刻度。
  const jumpUntil = useRef(0);

  // 会话切换自动关闭并重置状态
  useEffect(() => {
    setOpen(false);
    setHovered(null);
    setActiveId(null);
    jumpUntil.current = 0;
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
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<NonNullable<typeof searchHistory>>> | "failed">();
  useEffect(() => {
    if (!open || !searchHistory) return;
    let current = true;
    setResult(undefined);
    const timer = setTimeout(() => {
      void searchHistory(query, page).then(value => { if (current) setResult(value); },
        () => { if (current) setResult("failed"); });
    }, query ? 120 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [searchHistory, open, query, page, messages]);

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

  // The drawer keeps the complete list. The edge rail is a navigation overview,
  // so cap its DOM size for long sessions while retaining the original index.
  const railQuestions = useMemo(() => {
    if (questions.length <= 120) return questions.map((entry, idx) => ({ ...entry, idx }));
    const selected = new Set<number>();
    for (let i = 0; i < 120; i++) selected.add(Math.round(i * (questions.length - 1) / 119));
    const current = questions.findIndex(({ msg }) => msg.id === activeId);
    if (current >= 0) {
      selected.add(current);
      if (selected.size > 120) selected.delete(Math.round((current / Math.max(1, questions.length - 1)) * 119));
    }
    return [...selected].sort((a, b) => a - b).map(idx => ({ ...questions[idx]!, idx }));
  }, [questions, activeId]);
  const questionIndexById = useMemo(() => new Map(questions.map((entry, idx) => [entry.msg.id, idx])), [questions]);
  const hasQuestions = questions.length > 0;
  // 通过 ref 读取最新提问列表，避免流式更新时反复解绑重绑滚动容器的 5 个事件监听器
  const questionsRef = useRef(questions);
  const questionIndexByIdRef = useRef(questionIndexById);
  questionsRef.current = questions;
  questionIndexByIdRef.current = questionIndexById;

  // 默认高亮最新一条用户提问；随消息列表变化同步兜底
  const latestId = questions.length > 0 ? questions[questions.length - 1]!.msg.id : null;
  useEffect(() => {
    if (latestId === null) {
      setActiveId(null);
      return;
    }
    setActiveId((prev) => (prev !== null && questions.some((q) => q.msg.id === prev) ? prev : latestId));
  }, [latestId, questions, sessionId]);

  // 跟随对话滚动同步当前阅读到的提问刻度
  useEffect(() => {
    if (!scrollContainer || !hasQuestions) return;
    let rafId = 0;
    const syncActive = () => {
      rafId = 0;
      if (performance.now() < jumpUntil.current) return;
      const currentQuestions = questionsRef.current;
      const currentIndexById = questionIndexByIdRef.current;
      if (currentQuestions.length === 0) return;
      const distFromBottom = scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight;
      if (distFromBottom < 24) {
        setActiveId(currentQuestions[currentQuestions.length - 1]!.msg.id);
        return;
      }
      const containerRect = scrollContainer.getBoundingClientRect();
      const thresholdY = containerRect.top + containerRect.height * 0.35;
      let matched: number | null = null;
      let firstVisible: number | null = null;
      for (const row of scrollContainer.querySelectorAll<HTMLElement>("[data-reader-row]")) {
        const id = Number(row.dataset.readerRow);
        const questionIndex = currentIndexById.get(id);
        if (questionIndex === undefined) continue;
        if (!row) continue;
        const rect = row.getBoundingClientRect();
        if (firstVisible === null && rect.bottom >= containerRect.top) {
          firstVisible = currentQuestions[questionIndex]!.msg.id;
        }
        if (rect.top <= thresholdY) {
          matched = currentQuestions[questionIndex]!.msg.id;
        }
      }
      const next = matched ?? firstVisible;
      if (next !== null) setActiveId(next);
    };
    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(syncActive);
    };
    const resumeTracking = () => { jumpUntil.current = 0; };
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const type of inputs) scrollContainer.addEventListener(type, resumeTracking, { passive: true });
    scrollContainer.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      for (const type of inputs) scrollContainer.removeEventListener(type, resumeTracking);
      scrollContainer.removeEventListener("scroll", onScroll);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [scrollContainer, hasQuestions]);

  // 最新在上（抽屉搜索列表）；抽屉关闭时短路返回空数组，避免流式更新期间反复复制与反转列表
  const list = useMemo(() => {
    if (!open) return [];
    if (searchHistory) return result && result !== "failed" ? result.items : [];
    const q = query.trim().toLowerCase();
    const base = questions.map(item => item.msg).reverse();
    if (!q) return base;
    return base.filter(msg => (msg.text || "").toLowerCase().includes(q));
  }, [open, questions, query, searchHistory, result]);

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
    jumpUntil.current = performance.now() + 1200;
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
      <div className="qh-actions" data-paired={action ? "" : undefined}>
        <button
          ref={btnRef}
          title={uiText("ui.QuestionHistory.searchInputHistory")}
          aria-expanded={open}
          type="button"
          onClick={() => setOpen((v) => !v)}
          className={`qh-trigger-btn no-drag w-8 h-8 rounded-[var(--radius-lg)] flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors${questions.length > 0 ? " has-questions" : ""}`}
          aria-label={uiText("ui.QuestionHistory.searchInputHistory")}
        >
          <RoundedIcon name="chatHistory" size={17} />
        </button>
        {action}
      </div>

      {/* 宽屏右侧 DSH 风格条形历史输入导航（达到 workspace 容器最小宽度时显示） */}
      {questions.length > 0 && (
        <nav
          className="qh-rail no-drag"
          aria-label={uiText("ui.QuestionHistory.searchInputHistory")}
          onMouseLeave={() => setHovered(null)}
        >
          <button
            ref={railSearchRef}
            hidden={!!action}
            type="button"
            className="qh-rail-search"
            title={uiText("ui.QuestionHistory.searchInputHistory")}
            aria-label={uiText("ui.QuestionHistory.searchInputHistory")}
            onClick={() => {
              setHovered(null);
              setOpen((v) => !v);
            }}
          >
            <RoundedIcon name="search" size={13} />
          </button>
          <div className="qh-rail-ticks">
            {railQuestions.map(({ msg, idx }) => {
              const isCurrent = idx === activeIdx;
              const isHovered = hovered?.idx === idx;
              const dist = focusIdx >= 0 ? Math.abs(idx - focusIdx) : 99;
              const tier = dist === 0 ? "0" : dist <= 3 ? "1" : "2";
              return (
                <button
                  key={msg.id}
                  type="button"
                  className={`qh-tick${isCurrent ? " is-active" : ""}${isHovered ? " is-hovered" : ""}`}
                  data-tier={tier}
                  aria-current={isCurrent ? "location" : undefined}
                  aria-label={msg.text}
                  onMouseEnter={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHovered({
                       idx,
                      top: rect.top + rect.height / 2,
                      right: window.innerWidth - rect.left + 10,
                    });
                  }}
                  onFocus={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHovered({
                       idx,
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
          className="em-glass no-drag fixed right-0 top-0 bottom-0 w-[300px] z-dialog flex flex-col rounded-l-[var(--labs-radius-overlay)] shadow-2xl motion-drawer-in"
        >
          <div className="shrink-0 px-3 pt-[20px] pb-2">
            <div className="relative h-10 rounded-[var(--radius-lg)] border border-border/60 bg-surface/70 overflow-hidden" onMouseDown={() => inputRef.current?.focus()}>
              <RoundedIcon name="search" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
              <input
                ref={inputRef}
                value={query}
                maxLength={searchHistory ? 300 : undefined}
                onChange={(e) => { setPage(0); setQuery(e.target.value); }}
                placeholder={uiText("ui.QuestionHistory.searchInputHistory")}
                onMouseDown={() => inputRef.current?.focus()}
                className="absolute left-0 right-0 top-0.5 bottom-0.5 w-full h-full pl-9 pr-8 bg-transparent border-none outline-none appearance-none text-xs text-text-primary placeholder:text-text-muted"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => { setPage(0); setQuery(""); }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
                >
                  <RoundedIcon name="close" size={12} />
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
            {searchHistory && (!result || result === "failed") ? (
              <div className="flex items-center justify-center h-full text-xs text-text-muted" role="status">
                {uiText(result === "failed" ? "squad.failed" : "squad.loading")}
              </div>
            ) : list.length === 0 ? (
              <div className="flex items-center justify-center h-full text-xs text-text-muted">{query.trim() ? uiText("ui.QuestionHistory.noMatchingResults") : uiText("ui.QuestionHistory.noInputHistory")}</div>
            ) : (
              list.map(msg => (
                <button
                  key={msg.id}
                  type="button"
                  onClick={() => handleJump(msg.id)}
                  className="w-full text-left px-3 py-2 rounded-[var(--radius-choice)] hover:bg-surface-hover transition-colors"
                >
                  <div className="text-[length:var(--text-2xs)] text-text-secondary mb-0.5 tabular-nums">{formatTime(msg.timestamp)}</div>
                  <div className="text-xs text-text-primary leading-snug line-clamp-2 break-words">{msg.text}</div>
                </button>
              ))
            )}
          </div>
          {searchHistory && result && result !== "failed" && (page > 0 || result.more) &&
            <div className="group-pages">
              {page > 0 && <button type="button" onClick={() => setPage(page - 1)}>{uiText("squad.newer")}</button>}
              {result.more && <button type="button" onClick={() => setPage(page + 1)}>{uiText("squad.older")}</button>}
            </div>}
        </div>,
        document.body,
      )}
    </>
  );
}
