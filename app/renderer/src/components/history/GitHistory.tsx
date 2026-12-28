import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { HISTORY_PAGE, type HistoryCommit } from "../../../../shared/project-history";
import type { HistoryWorkspace } from "../../../../shared/history-workspaces";
import { uiText as t, useUiLocale } from "../../lib/i18n";
import { motionAllowed } from "../../lib/material-motion";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { Modal } from "../ui/Modal";
import { SelectionIndicator } from "../ui/SelectionIndicator";
import { authorAvatarMeta, formatRelativeCommitTime } from "./history-format";
import {
  graphPaintBounds,
  historyTopology,
  PAD,
  projectHistory,
  projectVerticalHistory,
  stepLane,
  V_ROW,
  viewportTile,
  visibleHistory,
  type GraphViewport,
} from "./history-layout";
import { laneColor, parseCommitRefs } from "./history-refs";
import { HistoryDetailPanel } from "./HistoryDetailPanel";
import { HistoryScope } from "./HistoryScope";
import { HistoryWorkspaces, WorkspaceGlyph } from "./HistoryWorkspaces";
import { GitGraphGuide } from "./GitGraphGuide";
import { useCommitCopy } from "./git-commit-events";
import { useMergeCopy } from "./merge-copy";
import { useGitHistoryData } from "./use-git-history";
import "./git-history.css";
import "./git-merge.css";

export { parseCommitRefs, type CommitRefChip } from "./history-refs";

const PushDialog = lazy(async () => ({ default: (await import("./GitPushDialog")).GitPushDialog }));
const MergePanel = lazy(() => import("./GitMergePanel").then((m) => ({ default: m.GitMergePanel })));

function BranchGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
      <path d="M5.5 4.5v11m0-5.5c4.5 0 9 .5 9-5.5" />
      <circle cx="5.5" cy="4.5" r="2" fill="currentColor" stroke="none" />
      <circle cx="5.5" cy="15.5" r="2" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="4.5" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

function SearchGlyph() {
  return (
    <svg className="gh-search-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <circle cx="7.2" cy="7.2" r="4.5" />
      <path d="m10.7 10.7 3 3" />
    </svg>
  );
}

function GraphViewGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M2.5 8h11M6.5 8c1.5 0 2-3.5 4-3.5h3" />
      <circle cx="3.5" cy="8" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="4.5" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

function ListViewGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <circle cx="3.5" cy="4" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="8" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <path d="M6.8 4h6.7M6.8 8h6.7M6.8 12h4.7" />
    </svg>
  );
}

function HeadTargetGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="4.5" />
      <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" />
    </svg>
  );
}

function RefreshGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
      <path d="M13.5 2.5v2.4h-2.4" />
    </svg>
  );
}

export function GitHistory({
  projectId,
  sessionId,
  initialCommit,
  onClose,
}: {
  projectId: string;
  sessionId?: string;
  initialCommit?: string;
  onClose: () => void;
}) {
  const mt = useMergeCopy();
  const lang = useUiLocale();
  const scroller = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [guide, showGuide] = useState(false);
  const [merge, showMerge] = useState<string>();
  const [manageIssue, setManageIssue] = useState("");
  const [checkingBranch, setCheckingBranch] = useState(false);
  const [spinningRefresh, setSpinningRefresh] = useState(false);
  const [scale, zoom] = useState(1);
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const v = Number.parseFloat(localStorage.getItem("momentum.gitHistory.splitRatio") ?? "48");
      return Number.isFinite(v) ? Math.max(28, Math.min(72, v)) : 48;
    } catch {
      return 48;
    }
  });
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [viewMode, setViewMode] = useState<"graph" | "list">(() => {
    try {
      return localStorage.getItem("momentum.gitHistory.view") === "list" ? "list" : "graph";
    } catch {
      return "graph";
    }
  });

  const switchView = useCallback((mode: "graph" | "list") => {
    setViewMode(mode);
    try {
      localStorage.setItem("momentum.gitHistory.view", mode);
    } catch {
      /* 忽略无痕模式存储限制 */
    }
  }, []);

  const h = useGitHistoryData(projectId, sessionId, initialCommit);
  const pushCopy = useCommitCopy();
  const pushAvailable = typeof window.electronAPI.project.pushPreview === "function";
  const [pushOpen, setPushOpen] = useState(false);
  const [outgoing, setOutgoing] = useState<number | null>(null);
  // The checked-out branch is the push source, not a selected graph node or branch filter.
  useEffect(() => {
    let active = true;
    const api = window.electronAPI.project;
    if (!pushAvailable || !api.pushCount) return;
    void api.pushCount(projectId, sessionId).then(
      count => { if (active) setOutgoing(count); },
      () => { if (active) setOutgoing(null); },
    );
    return () => { active = false; };
  }, [projectId, sessionId, h.epoch, pushAvailable]);

  const topology = useMemo(() => historyTopology(h.data?.commits ?? [], h.data?.head), [h.data]);
  const graph = useMemo(() => projectHistory(topology, scale), [topology, scale]);
  const verticalGraph = useMemo(
    () => (viewMode === "list" ? projectVerticalHistory(topology) : undefined),
    [topology, viewMode],
  );
  const commitsInPage = useMemo(() => new Map((h.data?.commits ?? []).map((c) => [c.id, c])), [h.data]);

  const zoomAnchor = useRef<{ graphX: number; viewX: number } | null>(null);
  const changeZoom = useCallback(
    (delta: number, cursorViewX?: number) => {
      const s = scroller.current;
      if (s) {
        const vx = cursorViewX ?? s.clientWidth / 2;
        zoomAnchor.current = { graphX: (s.scrollLeft + vx - PAD) / scale, viewX: vx };
      }
      zoom((v) => Math.max(0.72, Math.min(1.6, Math.round((v + delta) * 100) / 100)));
    },
    [scale],
  );

  const resetZoom = useCallback(() => {
    const s = scroller.current;
    if (s) {
      const vx = s.clientWidth / 2;
      zoomAnchor.current = { graphX: (s.scrollLeft + vx - PAD) / scale, viewX: vx };
    }
    zoom(1);
  }, [scale]);

  useLayoutEffect(() => {
    const el = scroller.current;
    const anchor = zoomAnchor.current;
    if (el && anchor !== null) {
      el.scrollLeft = Math.max(0, PAD + anchor.graphX * scale - anchor.viewX);
    }
    zoomAnchor.current = null;
  }, [scale]);

  const point = graph.points.find((p) => p.commit.id === h.selected);
  const commit = point?.commit;

  const focusOid = useRef("");
  useLayoutEffect(() => {
    if (!focusOid.current) return;
    const el = scroller.current?.querySelector<HTMLButtonElement>('[data-oid="' + focusOid.current + '"]');
    if (el) {
      el.focus({ preventScroll: true });
      focusOid.current = "";
    }
  }, [h.selected, graph]);

  const wsOpenRef = useRef(h.wsOpen);
  wsOpenRef.current = h.wsOpen;
  const activeKeyRef = useRef(h.activeWorkspace?.key);
  activeKeyRef.current = h.activeWorkspace?.key;
  const byHeadRef = useRef(h.byHead);
  byHeadRef.current = h.byHead;
  const graphRef = useRef(graph);
  graphRef.current = graph;

  const pick = useCallback(
    (id: string) => {
      h.setInspect(true);
      h.choose(id);
      if (!wsOpenRef.current) return;
      const group = byHeadRef.current.get(id);
      if (!group?.length) {
        h.showWorkspaces(false);
        return;
      }
      if (!group.some((w) => w.key === activeKeyRef.current)) {
        h.setWsKey((group.find((w) => w.current) ?? group[0])?.key ?? "");
      }
    },
    [h.setInspect, h.choose, h.showWorkspaces, h.setWsKey],
  );

  const locateHead = useCallback(() => {
    const headId = h.data?.head;
    if (!headId) return;
    if (!commitsInPage.has(headId)) {
      h.selectScope(undefined);
      h.applySearchNow("");
      h.setSkip(0);
      return;
    }
    h.showWorkspaces(false);
    focusOid.current = headId;
    pick(headId);
  }, [h, commitsInPage, pick]);

  const handleRefresh = useCallback(() => {
    setSpinningRefresh(true);
    window.setTimeout(() => setSpinningRefresh(false), 480);
    h.refresh();
  }, [h]);

  // 全局快捷键：/ 搜索、H 回到 HEAD、G/L 切视图、+/-/0 缩放
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (guide || merge || pushOpen) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || activeEl?.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === "h" || e.key === "H") {
        e.preventDefault();
        locateHead();
      } else if (e.key === "g" || e.key === "G") {
        e.preventDefault();
        switchView("graph");
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        switchView("list");
      } else if ((e.key === "+" || e.key === "=") && viewMode === "graph") {
        e.preventDefault();
        changeZoom(0.24);
      } else if (e.key === "-" && viewMode === "graph") {
        e.preventDefault();
        changeZoom(-0.24);
      } else if (e.key === "0" && viewMode === "graph") {
        e.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [guide, merge, pushOpen, locateHead, switchView, viewMode, changeZoom, resetZoom]);

  function manage(selection: { branch?: string; workspaceKey?: string }) {
    const received = !window.dispatchEvent(
      new CustomEvent("momentum:git-manage-workspaces", {
        cancelable: true,
        detail: { projectId, sessionId, ...selection },
      }),
    );
    if (received) onClose();
    else setManageIssue(mt("noManager"));
  }

  async function manageTip(id: string) {
    if (checkingBranch) return;
    setCheckingBranch(true);
    setManageIssue("");
    try {
      const matches = (await window.electronAPI.project.historyBranches(projectId, sessionId)).filter(
        (b) => b.id === id && b.kind !== "remote",
      );
      if (!matches.length) {
        setManageIssue(mt("noLocalTip"));
        return;
      }
      const wanted =
        h.scope?.kind === "local" && matches.some((b) => b.name === h.scope?.name)
          ? h.scope.name
          : matches.length === 1
            ? matches[0]!.name
            : undefined;
      manage({ branch: wanted });
    } catch {
      setManageIssue(t("gitHistory.loadError"));
    } finally {
      setCheckingBranch(false);
    }
  }

  const step = useCallback(
    (id: string, delta: number) => {
      const pts = graphRef.current.points;
      const i = pts.findIndex((p) => p.commit.id === id);
      const target = pts[Math.max(0, Math.min(pts.length - 1, i + delta))];
      if (target) {
        focusOid.current = target.commit.id;
        pick(target.commit.id);
        scroller.current?.querySelector<HTMLButtonElement>('[data-oid="' + target.commit.id + '"]')?.focus({ preventScroll: true });
      }
    },
    [pick],
  );

  const jumpLane = useCallback(
    (id: string, dir: -1 | 1) => {
      const targetId = stepLane(graphRef.current.points, id, dir);
      if (targetId) {
        focusOid.current = targetId;
        pick(targetId);
        scroller.current?.querySelector<HTMLButtonElement>('[data-oid="' + targetId + '"]')?.focus({ preventScroll: true });
      }
    },
    [pick],
  );

  const formatter = useMemo(
    () => new Intl.DateTimeFormat(lang, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    [lang],
  );
  const shortFormatter = useMemo(
    () => new Intl.DateTimeFormat(lang, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    [lang],
  );

  const activeDiffKey = commit && h.openDiffPath ? commit.id + "\0" + h.openDiffPath : null;
  const activeDiff = activeDiffKey && h.fileDiff?.key === activeDiffKey ? h.fileDiff : undefined;

  const splitDragId = useRef<number | null>(null);
  const onSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    splitDragId.current = e.pointerId;
    setDraggingSplit(true);
  };
  const onSplitPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (splitDragId.current !== e.pointerId) return;
    const rect = splitRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;
    const pct = Math.max(28, Math.min(72, ((e.clientY - rect.top) / rect.height) * 100));
    setSplitRatio(Math.round(pct * 10) / 10);
  };
  const onSplitPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (splitDragId.current !== e.pointerId) return;
    splitDragId.current = null;
    setDraggingSplit(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    try {
      localStorage.setItem("momentum.gitHistory.splitRatio", String(splitRatio));
    } catch {
      /* 忽略存储受限 */
    }
  };

  return (
    <Modal onClose={onClose} overlayClassName="gh-overlay">
      <section role="dialog" aria-modal="true" aria-labelledby="gh-title" className="gh-dialog">
        <header className="gh-header">
          <div className="gh-header-main">
            <span className="gh-brand-badge" aria-hidden="true">
              <BranchGlyph />
            </span>
            <div className="gh-header-titles">
              <span className="gh-sr-only">{t("gitHistory.kicker")}</span>
              <h2 id="gh-title">{t("gitHistory.title")}</h2>
              <span className="gh-header-meta">
                <span className="gh-branch-pill">{h.data?.branch ?? t("gitHistory.detached")}</span>
                {!pushAvailable && <span className="gh-readonly-badge" title={mt("intro")}>
                  {t("gitHistory.readonlyTag")}
                </span>}
              </span>
              <span className="gh-sr-only">{mt("intro")}</span>
            </div>
          </div>
          <div className="gm-tools">
            {pushAvailable && (
              <button type="button" className="gm-button" aria-haspopup="dialog" title={pushCopy.cached} onClick={() => setPushOpen(true)}>
                {outgoing === null ? pushCopy.pushReview : pushCopy.outgoing.replace("{n}", String(outgoing))}
              </button>
            )}
            <button className="gm-help" type="button" onClick={() => showGuide(true)} aria-label={mt("guide")} title={mt("guide")}>
              ?
            </button>
            <DialogCloseButton onClick={onClose} />
          </div>
        </header>

        <div ref={splitRef} className="gh-split" style={{ "--gh-split": `${splitRatio}%` } as CSSProperties}>
          <section className="gh-graphbox" aria-label={t("gitHistory.timeline")}>
            <div className="gh-top">
              <span className="gh-heading">{t("gitHistory.timeline")}</span>
              <div className="gh-top-left">
                <HistoryScope
                  projectId={projectId}
                  sessionId={sessionId}
                  epoch={h.epoch}
                  value={h.scope}
                  select={h.selectScope}
                />
                <div className="gh-search">
                  <SearchGlyph />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={h.searchInput}
                    onChange={(e) => h.setSearchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") h.applySearchNow(h.searchInput);
                    }}
                    placeholder={t("gitHistory.searchPlaceholder")}
                    aria-label={t("gitHistory.searchPlaceholder")}
                  />
                  {!h.searchInput && (
                    <span className="gh-search-kbd" aria-hidden="true">
                      /
                    </span>
                  )}
                  {h.searchInput && (
                    <button
                      type="button"
                      className="gh-search-clear"
                      aria-label={t("gitHistory.clearSearch")}
                      onClick={() => h.applySearchNow("")}
                    >
                      ×
                    </button>
                  )}
                </div>
                <div className="gh-view-switch" role="group" aria-label={t("gitHistory.timeline")}>
                  <SelectionIndicator value={viewMode} className="gh-view-indicator" />
                  <button type="button" aria-pressed={viewMode === "graph"} onClick={() => switchView("graph")}>
                    <GraphViewGlyph />
                    <span>{t("gitHistory.viewGraph")}</span>
                  </button>
                  <button type="button" aria-pressed={viewMode === "list"} onClick={() => switchView("list")}>
                    <ListViewGlyph />
                    <span>{t("gitHistory.viewList")}</span>
                  </button>
                </div>
              </div>

              <div className="gh-top-right">
                <button
                  type="button"
                  className="gh-locate-head"
                  disabled={!h.data?.head}
                  data-at-head={!!h.data?.head && h.selected === h.data.head && h.pageStart === 0}
                  title={`${t("gitHistory.locateHead")} (H)`}
                  onClick={locateHead}
                >
                  <HeadTargetGlyph />
                  <span>HEAD</span>
                </button>
                <button
                  type="button"
                  className="gh-ws-toggle"
                  aria-pressed={h.wsOpen}
                  onClick={() => h.showWorkspaces((v) => !v)}
                >
                  <WorkspaceGlyph />
                  <span>{t("ghw.title")}</span>
                  {h.rows && <b>{h.rows.length}</b>}
                </button>
                {viewMode === "graph" && (
                  <div className="gh-zoom">
                    <button type="button" aria-label={t("gitHistory.zoomOut")} disabled={scale <= 0.72} onClick={() => changeZoom(-0.24)}>
                      −
                    </button>
                    <button type="button" className="gh-zoom-reset" title={t("gitHistory.zoomReset")} onClick={resetZoom}>
                      {Math.round(scale * 100)}%
                    </button>
                    <button type="button" aria-label={t("gitHistory.zoomIn")} disabled={scale >= 1.6} onClick={() => changeZoom(0.24)}>
                      +
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="gh-refresh"
                  disabled={h.busy}
                  data-spinning={spinningRefresh || undefined}
                  onClick={handleRefresh}
                >
                  <RefreshGlyph />
                  <span>{t("gitHistory.refresh")}</span>
                </button>
              </div>
            </div>

            {h.drift && <p role="status" className="gh-message">{t("gitHistory.refDrift")}</p>}
            {manageIssue && <p role="status" className="gh-message">{manageIssue}</p>}
            {h.error && <p role="alert" className="gh-message">{h.error}</p>}
            {!h.data && !h.error && <p role="status" className="gh-message">{t("gitHistory.reading")}</p>}
            {h.data && !h.data.commits.length && !h.error && (
              <p className="gh-message">{h.searchQuery ? t("gitHistory.noSearchResults") : t("gitHistory.empty")}</p>
            )}

            {!!h.data?.commits.length && (
              <>
                {viewMode === "list" && verticalGraph ? (
                  <div className="gh-surface-host">
                    <HistoryListSurface
                      scroller={scroller}
                      graph={verticalGraph}
                      selected={h.selected}
                      headOid={h.data.head}
                      byHead={h.byHead}
                      formatter={shortFormatter}
                      fullFormatter={formatter}
                      pick={pick}
                      step={step}
                    />
                  </div>
                ) : (
                  <HistorySurface
                    scroller={scroller}
                    graph={graph}
                    commitsInPage={commitsInPage}
                    scale={scale}
                    pageStart={h.pageStart}
                    selected={h.selected}
                    headOid={h.data.head}
                    byHead={h.byHead}
                    shortFormatter={shortFormatter}
                    pick={pick}
                    step={step}
                    jumpLane={jumpLane}
                    onWheelZoom={changeZoom}
                  />
                )}
                <footer className="gh-caption">
                  <span className="gh-caption-left">
                    <span>
                      {viewMode === "graph" ? t("gitHistory.direction") : t("gitHistory.count", { n: h.data.commits.length })}
                    </span>
                    {h.pageStart > 0 && <span className="gh-clip-note">· {t("gitHistory.newerOffpage")}</span>}
                    {graph.edges.some((e) => e.clipped) && (
                      <span className="gh-caption-legend">
                        <svg width="16" height="6" viewBox="0 0 16 6" aria-hidden="true">
                          <line x1="0" y1="3" x2="16" y2="3" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 3" />
                        </svg>
                        {t("gitHistory.offpageEdge")}
                      </span>
                    )}
                  </span>
                  <span className="gh-caption-right">
                    <span>{t("gitHistory.pageRange", { first: h.pageStart + 1, last: h.pageStart + h.data.commits.length })}</span>
                    {h.pageStart > 0 && (
                      <button
                        className="gh-newer"
                        disabled={h.busy}
                        type="button"
                        onClick={() => h.setSkip(Math.max(0, h.pageStart - HISTORY_PAGE))}
                      >
                        ‹ {t("gitHistory.newer")}
                      </button>
                    )}
                    {h.data.hasMore && (
                      <button
                        className="gh-older"
                        disabled={h.busy}
                        type="button"
                        onClick={() => h.setSkip(h.pageStart + h.data!.commits.length)}
                      >
                        {t("gitHistory.older")} ›
                      </button>
                    )}
                  </span>
                </footer>
              </>
            )}
          </section>

          <div
            className="gh-splitter"
            role="separator"
            aria-orientation="horizontal"
            tabIndex={0}
            data-dragging={draggingSplit || undefined}
            onPointerDown={onSplitPointerDown}
            onPointerMove={onSplitPointerMove}
            onPointerUp={onSplitPointerEnd}
            onPointerCancel={onSplitPointerEnd}
            onLostPointerCapture={onSplitPointerEnd}
            onDoubleClick={() => {
              setSplitRatio(48);
              try {
                localStorage.setItem("momentum.gitHistory.splitRatio", "48");
              } catch {
                /* 忽略存储受限 */
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                setSplitRatio((v) => Math.max(28, Math.min(72, v + (e.key === "ArrowUp" ? -4 : 4))));
              }
            }}
          />

          <div className="gh-lower">
            {h.wsOpen && (
              <HistoryWorkspaces
                onManage={(key) => manage({ workspaceKey: key })}
                onBack={() => h.showWorkspaces(false)}
                sessionId={sessionId}
                rows={h.rows}
                failed={h.wsError}
                active={h.activeWorkspace}
                projectId={projectId}
                epoch={h.epoch}
                inGraph={!!h.activeWorkspace?.head && graph.points.some((p) => p.commit.id === h.activeWorkspace!.head)}
                select={(key) => {
                  h.setWsKey(key);
                  const w = h.rows?.find((r) => r.key === key);
                  if (w?.head && graph.points.some((p) => p.commit.id === w.head)) {
                    h.setInspect(true);
                    h.choose(w.head);
                  }
                }}
                locate={() => {
                  if (!h.activeWorkspace?.head) return;
                  h.setInspect(true);
                  h.choose(h.activeWorkspace.head);
                  h.showWorkspaces(false);
                  scroller.current?.querySelector<HTMLButtonElement>('[data-oid="' + h.activeWorkspace.head + '"]')?.focus({ preventScroll: true });
                }}
              />
            )}

            {!h.wsOpen && commit && !h.inspect && (
              <p role="status" className="gh-inspect-prompt">{t("gitHistory.inspectPrompt")}</p>
            )}

            {!h.wsOpen && commit && h.inspect && (
              <HistoryDetailPanel
                commit={commit}
                commitsInPage={commitsInPage}
                formatter={formatter}
                shortFormatter={shortFormatter}
                branchGlyph={<BranchGlyph />}
                copiedSha={h.copiedSha}
                onCopySha={h.copySha}
                checkingBranch={checkingBranch}
                onMerge={showMerge}
                onManageTip={(oid) => void manageTip(oid)}
                onJumpCommit={(oid) => {
                  focusOid.current = oid;
                  pick(oid);
                }}
                workspaceCount={h.byHead.get(commit.id)?.length ?? 0}
                onJumpWorkspaces={() => {
                  const group = h.byHead.get(commit.id)!;
                  h.setWsKey((group.find((w) => w.current) ?? group[0])?.key ?? "");
                  h.showWorkspaces(true);
                }}
                detail={h.detail}
                detailError={h.detailError}
                fileLimit={h.fileLimit}
                onMoreFiles={() => h.setFileLimit((n) => n + 24)}
                openDiffPath={h.openDiffPath}
                onToggleDiff={h.toggleDiff}
                activeDiff={activeDiff}
              />
            )}
          </div>
        </div>

        {pushOpen && (
          <Suspense fallback={null}>
            <PushDialog projectId={projectId} sessionId={sessionId} onClose={() => setPushOpen(false)} onRefresh={h.refresh} />
          </Suspense>
        )}
        {guide && (
          <Modal onClose={() => showGuide(false)} tier="modal" overlayClassName="gh-overlay">
            <section className="gh-dialog gm-panel gm-guide-panel" role="dialog" aria-modal="true" aria-labelledby="gh-guide-title">
              <header className="gh-header">
                <div className="gh-header-main">
                  <span className="gh-brand-badge" aria-hidden="true">
                    <BranchGlyph />
                  </span>
                  <div className="gh-header-titles">
                    <h2 id="gh-guide-title">{mt("guide")}</h2>
                    <span className="gh-readonly-badge">{t("gitHistory.guideKicker")}</span>
                  </div>
                </div>
                <DialogCloseButton onClick={() => showGuide(false)} />
              </header>
              <GitGraphGuide />
            </section>
          </Modal>
        )}

        {merge && (
          <Suspense fallback={<p role="status" className="gh-message">{mt("loading")}</p>}>
            <MergePanel
              projectId={projectId}
              sessionId={sessionId}
              tip={merge}
              sourceHint={h.scope?.kind === "local" ? h.scope.name : undefined}
              targetHint={h.data?.branch ?? undefined}
              onClose={() => showMerge(undefined)}
              onComplete={(oid) => {
                showMerge(undefined);
                h.locateVersion(oid);
              }}
            />
          </Suspense>
        )}
      </section>
    </Modal>
  );
}

/** 高密度纵向提交列表 + 左侧拓扑图（含固定列头、微头像、相对时间与快捷复制 SHA）。 */
const HistoryListSurface = memo(function HistoryListSurface({
  scroller,
  graph,
  selected,
  headOid,
  byHead,
  formatter,
  fullFormatter,
  pick,
  step,
}: {
  scroller: React.RefObject<HTMLDivElement | null>;
  graph: ReturnType<typeof projectVerticalHistory>;
  selected: string;
  headOid: string | null;
  byHead: Map<string, HistoryWorkspace[]>;
  formatter: Intl.DateTimeFormat;
  fullFormatter: Intl.DateTimeFormat;
  pick: (id: string) => void;
  step: (id: string, n: number) => void;
}) {
  const [copiedOid, setCopiedOid] = useState("");
  const graphWidth = Math.min(200, graph.width);

  function copyRowSha(e: React.MouseEvent, oid: string) {
    e.stopPropagation();
    void navigator.clipboard
      ?.writeText(oid)
      .then(() => {
        setCopiedOid(oid);
        window.setTimeout(() => setCopiedOid((prev) => (prev === oid ? "" : prev)), 1400);
      })
      .catch(() => {});
  }

  return (
    <div ref={scroller} className="gh-list-scroll">
      <div className="gh-list-header" style={{ paddingLeft: graphWidth + 10 }}>
        <span className="gh-list-col-msg">{t("gitHistory.colMessage")}</span>
        <span className="gh-list-col-author">{t("gitHistory.colAuthor")}</span>
        <span className="gh-list-col-date">{t("gitHistory.colDate")}</span>
        <span className="gh-list-col-sha">{t("gitHistory.colSha")}</span>
      </div>
      <div className="gh-list-inner" style={{ minHeight: graph.height }}>
        <svg aria-hidden="true" className="gh-list-svg" width={graphWidth} height={graph.height} viewBox={`0 0 ${graphWidth} ${graph.height}`}>
          {graph.edges.map((e) => (
            <path key={e.child + e.parent} d={e.d} stroke={laneColor(e.lane)} strokeDasharray={e.clipped ? "3 4" : undefined} />
          ))}
          {graph.points.map((p) => {
            const current = p.commit.id === selected;
            const head = p.commit.id === headOid;
            const merge = p.commit.parents.length > 1;
            const col = laneColor(p.lane);
            return (
              <g key={p.commit.id}>
                {head && <circle cx={p.x} cy={p.y} r="8.5" fill="none" stroke={col} strokeWidth="1.3" opacity="0.8" />}
                {current && <circle cx={p.x} cy={p.y} r="8" fill={col} opacity="0.18" />}
                <circle cx={p.x} cy={p.y} r="5" fill={current ? col : "var(--gh-canvas-bg)"} stroke={col} strokeWidth="2.2" />
                {merge && <circle cx={p.x} cy={p.y} r="2" fill={current ? "var(--gh-canvas-bg)" : col} />}
              </g>
            );
          })}
        </svg>
        <div className="gh-list-rows">
          {graph.points.map((p) => {
            const current = p.commit.id === selected;
            const head = p.commit.id === headOid;
            const merge = p.commit.parents.length > 1;
            const chips = parseCommitRefs(p.commit.refs);
            const avatar = authorAvatarMeta(p.commit.author);
            const fullDate = p.commit.date ? fullFormatter.format(new Date(p.commit.date)) : "";
            const relDate = formatRelativeCommitTime(p.commit.date, formatter);
            const isCopied = copiedOid === p.commit.id;
            return (
              <button
                key={p.commit.id}
                type="button"
                data-oid={p.commit.id}
                style={{ height: V_ROW, paddingLeft: graphWidth + 10 }}
                className={"gh-list-row" + (current ? " selected" : "") + (merge ? " merge" : "") + (head ? " head" : "")}
                aria-pressed={current}
                tabIndex={current ? 0 : -1}
                onClick={() => pick(p.commit.id)}
                onKeyDown={(e) => {
                  const n = ({ ArrowDown: 1, ArrowUp: -1, Home: -graph.points.length, End: graph.points.length } as Record<string, number>)[e.key];
                  if (n !== undefined) {
                    e.preventDefault();
                    step(p.commit.id, n);
                  }
                }}
              >
                {chips.length > 0 && (
                  <span className="gh-list-chips" title={p.commit.refs}>
                    {chips.slice(0, 2).map((ch) => (
                      <span key={ch.kind + ":" + ch.label} className={"gh-ref-chip gh-chip-" + ch.kind}>
                        {ch.label}
                      </span>
                    ))}
                    {chips.length > 2 && <span className="gh-ref-more">+{chips.length - 2}</span>}
                  </span>
                )}
                {byHead.has(p.commit.id) && (
                  <span className="gh-list-ws" title={t("ghw.attached", { n: byHead.get(p.commit.id)!.length })}>
                    <WorkspaceGlyph />
                    {byHead.get(p.commit.id)!.length}
                  </span>
                )}
                <span className="gh-list-subject" title={p.commit.subject}>
                  {p.commit.subject || t("gitHistory.noSubject")}
                </span>
                <span className="gh-list-author" title={p.commit.author}>
                  <span className="gh-avatar" style={avatar.style} aria-hidden="true">
                    {avatar.initial}
                  </span>
                  <span className="gh-list-author-name">{p.commit.author}</span>
                </span>
                <span className="gh-list-date" title={fullDate}>
                  {relDate}
                </span>
                <code
                  className="gh-list-sha"
                  data-copied={isCopied}
                  title={t("gitHistory.copySha")}
                  onClick={(e) => copyRowSha(e, p.commit.id)}
                >
                  {isCopied ? t("gitHistory.copied") : p.commit.id.slice(0, 7)}
                </code>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
});

/** 独立承载画布滚动、拖拽平移、血脉高亮与悬浮预览，避免拖动时重渲染外层弹窗。 */
const HistorySurface = memo(function HistorySurface({
  scroller,
  graph,
  commitsInPage,
  scale,
  pageStart,
  selected,
  headOid,
  byHead,
  shortFormatter,
  pick,
  step,
  jumpLane,
  onWheelZoom,
}: {
  scroller: React.RefObject<HTMLDivElement | null>;
  graph: ReturnType<typeof projectHistory>;
  commitsInPage: Map<string, HistoryCommit>;
  scale: number;
  pageStart: number;
  selected: string;
  headOid: string | null;
  byHead: Map<string, HistoryWorkspace[]>;
  shortFormatter: Intl.DateTimeFormat;
  pick: (id: string) => void;
  step: (id: string, n: number) => void;
  jumpLane: (id: string, dir: -1 | 1) => void;
  onWheelZoom: (delta: number, cursorViewX?: number) => void;
}) {
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<number>(0);

  const [hoveredId, setHoveredId] = useState("");
  const [hoverCard, setHoverCard] = useState<{ oid: string; left: number; top: number } | null>(null);
  const [edgeFade, setEdgeFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });

  function clearHoverCard() {
    window.clearTimeout(hoverTimerRef.current);
    setHoverCard(null);
  }

  function finishPan(el: HTMLDivElement, id: number) {
    if (drag.current?.id !== id) return;
    drag.current = null;
    delete el.dataset.panning;
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
  }

  useEffect(() => {
    const stop = () => {
      const el = canvas.current;
      const d = drag.current;
      if (el && d) finishPan(el, d.id);
    };
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("blur", stop);
      window.clearTimeout(hoverTimerRef.current);
      stop();
    };
  }, []);

  const [view, setView] = useState<GraphViewport>({ left: 0, top: 0, width: 1200, height: 340 });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    let last: GraphViewport | undefined;
    const syncFades = () => {
      const left = el.scrollLeft > 8;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 8;
      setEdgeFade((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    const measure = () => {
      frame = 0;
      syncFades();
      const value = viewportTile({ left: el.scrollLeft, top: el.scrollTop, width: el.clientWidth, height: el.clientHeight });
      if (last && last.left === value.left && last.top === value.top && last.width === value.width && last.height === value.height) return;
      last = value;
      setView(value);
    };
    const schedule = () => {
      clearHoverCard();
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener("scroll", schedule, { passive: true });
    const obs = new ResizeObserver(schedule);
    obs.observe(el);
    return () => {
      el.removeEventListener("scroll", schedule);
      obs.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scroller, graph.width]);

  // Ctrl/Meta + 滚轮缩放，Shift + 滚轮横向滚动
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        onWheelZoom(e.deltaY < 0 ? 0.12 : -0.12, e.clientX - rect.left);
      } else if (e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [scroller, onWheelZoom]);

  const paint = graphPaintBounds(graph, view);
  const visible = useMemo(() => visibleHistory(graph, view, selected), [graph, view, selected]);
  const currentPoint = graph.points.find((p) => p.commit.id === selected);
  const px = currentPoint?.x;
  const py = currentPoint?.y;
  const lastRevealed = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    const el = scroller.current;
    const key = pageStart + ":" + selected;
    if (!el || px === undefined || py === undefined) return;
    const reveal = (smooth: boolean) => {
      let nextLeft = el.scrollLeft;
      let nextTop = el.scrollTop;
      if (px - 80 < el.scrollLeft || px + 80 > el.scrollLeft + el.clientWidth) nextLeft = Math.max(0, px - el.clientWidth * 0.72);
      if (py - 32 < el.scrollTop || py + 82 > el.scrollTop + el.clientHeight) nextTop = Math.max(0, py - el.clientHeight * 0.42);
      if (nextLeft !== el.scrollLeft || nextTop !== el.scrollTop) {
        el.scrollTo({ left: nextLeft, top: nextTop, behavior: smooth && motionAllowed(el) ? "smooth" : "auto" });
      }
    };
    if (lastRevealed.current !== key) {
      const hadPrev = lastRevealed.current !== undefined;
      lastRevealed.current = key;
      reveal(hadPrev);
    }
    let width = el.clientWidth;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      const wasInView = px >= el.scrollLeft && px <= el.scrollLeft + width && py >= el.scrollTop && py <= el.scrollTop + height;
      if (wasInView && (el.clientWidth < width || el.clientHeight < height)) reveal(false);
      width = el.clientWidth;
      height = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [scroller, pageStart, selected, px, py]);

  // 计算血脉聚焦关联节点集合
  const focusId = hoveredId || selected;
  const focusMode = hoveredId ? "hover" : selected ? "selected" : undefined;
  const relatedNodes = useMemo(() => {
    const set = new Set<string>();
    if (!focusId) return set;
    set.add(focusId);
    for (const e of graph.edges) {
      if (e.child === focusId) set.add(e.parent);
      if (e.parent === focusId) set.add(e.child);
    }
    return set;
  }, [graph.edges, focusId]);

  const hoverCommit = hoverCard ? commitsInPage.get(hoverCard.oid) : undefined;
  const hoverChips = useMemo(() => (hoverCommit ? parseCommitRefs(hoverCommit.refs) : []), [hoverCommit]);
  const hoverAvatar = useMemo(() => (hoverCommit ? authorAvatarMeta(hoverCommit.author) : null), [hoverCommit]);

  return (
    <div ref={wrapRef} className="gh-surface-host" data-fade-left={edgeFade.left} data-fade-right={edgeFade.right}>
      <div className="gh-edge-fade-left" aria-hidden="true" />
      <div className="gh-edge-fade-right" aria-hidden="true" />
      <div ref={scroller} className="gh-scroll">
        <div
          ref={canvas}
          className="gh-canvas"
          data-focus-mode={focusMode}
          onPointerDown={(e) => {
            const el = scroller.current;
            if (!el || e.pointerType !== "mouse" || e.button !== 0 || !e.isPrimary || (e.target as Element).closest("button")) return;
            clearHoverCard();
            if (drag.current) finishPan(e.currentTarget, drag.current.id);
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
            e.currentTarget.dataset.panning = "true";
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            const el = scroller.current;
            if (!d || !el || d.id !== e.pointerId) return;
            if ((e.buttons & 1) === 0) {
              finishPan(e.currentTarget, e.pointerId);
              return;
            }
            el.scrollLeft = d.left + d.x - e.clientX;
            el.scrollTop = d.top + d.y - e.clientY;
          }}
          onPointerUp={(e) => finishPan(e.currentTarget, e.pointerId)}
          onPointerCancel={(e) => finishPan(e.currentTarget, e.pointerId)}
          onLostPointerCapture={(e) => finishPan(e.currentTarget, e.pointerId)}
          data-count={graph.points.length}
          data-offset={pageStart}
          style={{ width: graph.width, height: graph.height }}
        >
          <div className="gh-paint-tile" style={{ left: paint.left, top: paint.top, width: paint.width, height: paint.height }}>
            <svg
              aria-hidden="true"
              width={paint.width}
              height={paint.height}
              className="gh-lines"
              viewBox={[paint.left, paint.top, paint.width, paint.height].join(" ")}
            >
              {visible.edges.map((e) => {
                const related = !!focusId && (e.child === focusId || e.parent === focusId);
                const col = laneColor(e.lane);
                return (
                  <path
                    key={e.child + e.parent}
                    d={e.d}
                    stroke={col}
                    style={{ color: col }}
                    data-related={related || undefined}
                    strokeDasharray={e.clipped ? "4 5" : undefined}
                  />
                );
              })}
            </svg>
            {visible.points.map((p) => {
              const current = p.commit.id === selected;
              const head = p.commit.id === headOid;
              const merge = p.commit.parents.length > 1;
              const chips = parseCommitRefs(p.commit.refs);
              const related = relatedNodes.has(p.commit.id);
              return (
                <button
                  type="button"
                  data-oid={p.commit.id}
                  data-related={related || undefined}
                  className={"gh-point" + (current ? " selected" : "") + (merge ? " merge" : "") + (head ? " head" : "")}
                  key={p.commit.id}
                  aria-pressed={current}
                  tabIndex={current ? 0 : -1}
                  title={p.commit.subject + " · " + p.commit.id}
                  style={{ left: p.x - paint.left, top: p.y - paint.top, width: Math.min(136, 136 * scale), color: laneColor(p.lane) }}
                  onClick={() => {
                    clearHoverCard();
                    pick(p.commit.id);
                  }}
                  onPointerEnter={(e) => {
                    if (canvas.current?.dataset.panning === "true") return;
                    setHoveredId(p.commit.id);
                    const btn = e.currentTarget;
                    window.clearTimeout(hoverTimerRef.current);
                    hoverTimerRef.current = window.setTimeout(() => {
                      const wrap = wrapRef.current;
                      if (!wrap || canvas.current?.dataset.panning === "true") return;
                      const wr = wrap.getBoundingClientRect();
                      const br = btn.getBoundingClientRect();
                      const cx = Math.max(162, Math.min(wr.width - 162, br.left - wr.left + br.width / 2));
                      const placeBelow = br.top - wr.top < 110;
                      const topPx = placeBelow ? br.bottom - wr.top + 6 : Math.max(8, br.top - wr.top - 102);
                      setHoverCard({ oid: p.commit.id, left: cx, top: topPx });
                    }, 280);
                  }}
                  onPointerLeave={() => {
                    setHoveredId((prev) => (prev === p.commit.id ? "" : prev));
                    clearHoverCard();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                      e.preventDefault();
                      jumpLane(p.commit.id, e.key === "ArrowUp" ? -1 : 1);
                      return;
                    }
                    const n = ({ ArrowLeft: 1, ArrowRight: -1, Home: graph.points.length, End: -graph.points.length } as Record<string, number>)[e.key];
                    if (n !== undefined) {
                      e.preventDefault();
                      step(p.commit.id, n);
                    }
                  }}
                >
                  {chips.length > 0 && (
                    <span className="gh-ref" title={p.commit.refs}>
                      {chips.slice(0, 2).map((ch) => (
                        <span key={ch.kind + ":" + ch.label} className={"gh-ref-chip gh-chip-" + ch.kind}>
                          {ch.label}
                        </span>
                      ))}
                      {chips.length > 2 && <span className="gh-ref-more">+{chips.length - 2}</span>}
                    </span>
                  )}
                  <span className="gh-dot" />
                  {byHead.has(p.commit.id) && (
                    <span
                      className="gh-ws-count"
                      title={t("ghw.attached", { n: byHead.get(p.commit.id)!.length })}
                      aria-label={t("ghw.attached", { n: byHead.get(p.commit.id)!.length })}
                    >
                      <WorkspaceGlyph />
                      {byHead.get(p.commit.id)!.length}
                    </span>
                  )}
                  <span className="gh-node-label">
                    <span className="gh-node-name">{p.commit.subject || p.commit.id.slice(0, 8)}</span>
                    <span className="gh-node-meta">
                      {head ? "HEAD · " : ""}
                      {p.commit.id.slice(0, 7)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {hoverCard && hoverCommit && hoverAvatar && (
        <div className="gh-hover-card" style={{ left: hoverCard.left, top: hoverCard.top }}>
          <p className="gh-hover-card-subject">{hoverCommit.subject || t("gitHistory.noSubject")}</p>
          <div className="gh-hover-card-meta">
            <span className="gh-avatar" style={hoverAvatar.style} aria-hidden="true">
              {hoverAvatar.initial}
            </span>
            <span>{hoverCommit.author}</span>
            <span>·</span>
            <span>{formatRelativeCommitTime(hoverCommit.date, shortFormatter)}</span>
            <code>{hoverCommit.id.slice(0, 7)}</code>
            {byHead.has(hoverCommit.id) && <span>· {t("ghw.attached", { n: byHead.get(hoverCommit.id)!.length })}</span>}
          </div>
          {hoverChips.length > 0 && (
            <div className="gh-hover-card-chips">
              {hoverChips.map((ch) => (
                <span key={ch.kind + ":" + ch.label} className={"gh-ref-chip gh-chip-" + ch.kind}>
                  {ch.label}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
