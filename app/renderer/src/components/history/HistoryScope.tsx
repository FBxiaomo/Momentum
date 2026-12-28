import { useEffect, useMemo, useRef, useState } from "react";
import { uiText as t } from "../../lib/i18n";
import { useMergeCopy } from "./merge-copy";

type Branch = { id: string; name: string; kind?: "local" | "remote" | "commit" };
const kind = (b: Branch) => b.kind ?? "local";

type Props = { projectId: string; sessionId?: string; epoch: number; value?: Branch; select: (branch?: Branch) => void };
const BATCH = 24;

function ChevronDown() {
  return (
    <svg className="gh-scope-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
    </svg>
  );
}

function CheckMark() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m3.5 8.5 3 3 6-6.5" />
    </svg>
  );
}

/** 按需加载本地与远端引用目录，采用锚定浮层避免撑高工具栏引起画布跳动。 */
export function HistoryScope({ projectId, sessionId, epoch, value, select }: Props) {
  const mt = useMergeCopy();
  const label = (b: Branch) =>
    b.kind === "commit" ? mt("exactCommit") : t(kind(b) === "remote" ? "gitHistory.remoteBranch" : "gitHistory.localBranch");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(BATCH);
  const [catalog, setCatalog] = useState<{ key: string; items: Branch[] }>();
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const key = projectId + ":" + (sessionId ?? "") + ":" + epoch;
  const branches = catalog?.key === key ? catalog.items : undefined;

  useEffect(() => {
    if (!open || branches) return;
    let live = true;
    setFailed(false);
    window.electronAPI.project
      .historyBranches(projectId, sessionId)
      .then((items) => {
        if (live) setCatalog({ key, items });
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [open, branches, projectId, sessionId, key]);

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const results = useMemo(() => {
    const filter = query.trim().toLowerCase();
    return (branches ?? []).filter((b) => b.name.toLowerCase().includes(filter));
  }, [branches, query]);

  const shown = results.slice(0, limit);
  const locals = shown.filter((b) => kind(b) !== "remote");
  const remotes = shown.filter((b) => kind(b) === "remote");

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function choose(branch?: Branch) {
    select(branch);
    close();
  }

  function renderBranchItem(b: Branch) {
    const pressed = !!value && value.name === b.name && kind(value) === kind(b);
    return (
      <button
        type="button"
        className="gh-scope-item"
        key={kind(b) + ":" + b.name}
        data-tip={b.id}
        data-kind={kind(b)}
        title={b.name + " (" + label(b) + ")"}
        aria-pressed={pressed}
        onClick={() => choose(b)}
      >
        <span className="gh-scope-item-main">
          <span className="gh-scope-dot" aria-hidden="true" />
          <span className="gh-scope-name">{b.name}</span>
        </span>
        <small className="gh-scope-kind">{pressed ? <CheckMark /> : label(b)}</small>
      </button>
    );
  }

  return (
    <div
      className="gh-scope"
      ref={root}
      data-overlay-escape={open ? "true" : undefined}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className={"gh-scope-toggle" + (value ? " active" : "")}
        aria-expanded={open}
        aria-controls="gh-scope-panel"
        title={value ? value.name + " (" + label(value) + ")" : t("gitHistory.allRefs")}
        onClick={() => {
          setQuery("");
          setLimit(BATCH);
          setOpen((v) => !v);
        }}
      >
        <span>{value ? value.name + " · " + label(value) : t("gitHistory.allRefs")}</span>
        <ChevronDown />
      </button>
      {open && (
        <section id="gh-scope-panel" className="gh-scope-panel" aria-label={t("gitHistory.branches")}>
          <div className="gh-scope-search">
            <input
              className="gh-scope-input"
              ref={input}
              value={query}
              aria-label={t("gitHistory.branchSearch")}
              placeholder={t("gitHistory.branchSearch")}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(BATCH);
              }}
            />
            <button type="button" className="gh-scope-all" onClick={() => choose()}>
              {t("gitHistory.allRefs")}
            </button>
          </div>
          <p aria-live="polite">
            {failed
              ? t("gitHistory.loadError")
              : !branches
                ? t("gitHistory.reading")
                : t("gitHistory.branchMatches", { n: results.length, total: branches.length })}
          </p>
          {!!results.length && (
            <div className="gh-scope-results">
              {locals.length > 0 && (
                <>
                  {remotes.length > 0 && <div className="gh-scope-group-label">{t("gitHistory.localGroup")}</div>}
                  {locals.map(renderBranchItem)}
                </>
              )}
              {remotes.length > 0 && (
                <>
                  {locals.length > 0 && <div className="gh-scope-group-label">{t("gitHistory.remoteGroup")}</div>}
                  {remotes.map(renderBranchItem)}
                </>
              )}
              {results.length > limit && (
                <button type="button" className="gh-scope-more" onClick={() => setLimit((n) => n + BATCH)}>
                  {t("gitHistory.moreBranches")}
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
