import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { HistoryCommit, HistoryDetail, HistoryFileDiff } from "../../../../shared/project-history";
import { uiText as t } from "../../lib/i18n";
import {
  authorAvatarMeta,
  computeDiffBarSlots,
  formatRelativeCommitTime,
  parseConvCommit,
  parseUnifiedDiffLines,
  splitFilePath,
} from "./history-format";
import { parseCommitRefs } from "./history-refs";
import { useMergeCopy } from "./merge-copy";
import { WorkspaceGlyph } from "./HistoryWorkspaces";

export type FileDiffState = {
  key: string;
  value?: HistoryFileDiff;
  error?: boolean;
};

function ChevronRight() {
  return (
    <svg className="gh-file-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 4.5 3.5 3.5L6 11.5" />
    </svg>
  );
}

function CopyGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
    </svg>
  );
}

function CheckGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m3.5 8.5 3 3 6-6.5" />
    </svg>
  );
}

function EyeGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z" />
      <circle cx="8" cy="8" r="1.8" />
    </svg>
  );
}

/** 单文件只读 unified diff 视图（含双列行号、元信息头折叠与路径复制）。 */
function CommitFileDiffView({
  filePath,
  diff,
  showMeta,
  onToggleMeta,
}: {
  filePath: string;
  diff?: FileDiffState;
  showMeta: boolean;
  onToggleMeta: () => void;
}) {
  const [copiedPath, setCopiedPath] = useState(false);

  if (!diff || (!diff.value && !diff.error)) {
    return (
      <div className="gh-file-diff-fold">
        <div className="gh-file-diff">
          <p role="status">{t("gitHistory.reading")}</p>
        </div>
      </div>
    );
  }
  if (diff.error) {
    return (
      <div className="gh-file-diff-fold">
        <div className="gh-file-diff">
          <p role="alert">{t("gitHistory.diffError")}</p>
        </div>
      </div>
    );
  }
  const v = diff.value!;
  if (v.binary) {
    return (
      <div className="gh-file-diff-fold">
        <div className="gh-file-diff">
          <p>{t("gitHistory.diffBinary")}</p>
        </div>
      </div>
    );
  }
  if (!v.patch.trim()) {
    return (
      <div className="gh-file-diff-fold">
        <div className="gh-file-diff">
          <p>{t("gitHistory.diffEmpty")}</p>
        </div>
      </div>
    );
  }

  const rows = parseUnifiedDiffLines(v.patch, showMeta);

  function handleCopyPath() {
    void navigator.clipboard
      ?.writeText(filePath)
      .then(() => {
        setCopiedPath(true);
        window.setTimeout(() => setCopiedPath(false), 1400);
      })
      .catch(() => {});
  }

  return (
    <div className="gh-file-diff-fold">
      <div className="gh-file-diff">
        <div className="gh-diff-toolbar">
          <span className="gh-diff-toolbar-path" title={filePath}>
            {filePath}
          </span>
          <span className="gh-diff-toolbar-actions">
            <button type="button" className="gh-diff-mini-btn" onClick={onToggleMeta}>
              {showMeta ? t("gitHistory.hideMeta") : t("gitHistory.showMeta")}
            </button>
            <button type="button" className="gh-diff-mini-btn" onClick={handleCopyPath}>
              {copiedPath ? t("gitHistory.copied") : t("gitHistory.copyPath")}
            </button>
          </span>
        </div>
        <pre className="gh-diff-code" tabIndex={0}>
          {rows.map((row, i) => (
            <span key={i} className={row.cls ? "gh-dl " + row.cls : "gh-dl"}>
              <span className="gh-dl-num">{row.oldNum}</span>
              <span className="gh-dl-num">{row.newNum}</span>
              <span className="gh-dl-text">{row.text}</span>
            </span>
          ))}
        </pre>
        {v.truncated && <small>{t("gitHistory.diffTruncated")}</small>}
      </div>
    </div>
  );
}

interface HistoryDetailPanelProps {
  commit: HistoryCommit;
  commitsInPage: Map<string, HistoryCommit>;
  formatter: Intl.DateTimeFormat;
  shortFormatter: Intl.DateTimeFormat;
  branchGlyph: ReactNode;
  copiedSha: boolean;
  onCopySha: (sha: string) => void;
  checkingBranch: boolean;
  onMerge: (oid: string) => void;
  onManageTip: (oid: string) => void;
  onJumpCommit: (oid: string) => void;
  workspaceCount: number;
  onJumpWorkspaces: () => void;
  detail?: HistoryDetail;
  detailError: boolean;
  fileLimit: number;
  onMoreFiles: () => void;
  openDiffPath: string | null;
  onToggleDiff: (filePath: string) => void;
  activeDiff?: FileDiffState;
}

/** 提交详情与文件变更检查面板（36/64 分栏，单层清晰滚动）。 */
export function HistoryDetailPanel({
  commit,
  commitsInPage,
  formatter,
  shortFormatter,
  branchGlyph,
  copiedSha,
  onCopySha,
  checkingBranch,
  onMerge,
  onManageTip,
  onJumpCommit,
  workspaceCount,
  onJumpWorkspaces,
  detail,
  detailError,
  fileLimit,
  onMoreFiles,
  openDiffPath,
  onToggleDiff,
  activeDiff,
}: HistoryDetailPanelProps) {
  const mt = useMergeCopy();
  const [fileFilter, setFileFilter] = useState("");
  const [showDiffMeta, setShowDiffMeta] = useState(false);

  useEffect(() => {
    setFileFilter("");
  }, [commit.id]);

  const refChips = useMemo(() => parseCommitRefs(commit.refs), [commit.refs]);
  const conv = useMemo(() => parseConvCommit(commit.subject), [commit.subject]);
  const avatar = useMemo(() => authorAvatarMeta(commit.author), [commit.author]);

  const { totalAdded, totalRemoved, visibleFiles } = useMemo(() => {
    const files = detail?.files ?? [];
    let added = 0;
    let removed = 0;
    for (const f of files) {
      if (f.added) added += f.added;
      if (f.removed) removed += f.removed;
    }
    const q = fileFilter.trim().toLowerCase();
    return {
      totalAdded: added,
      totalRemoved: removed,
      visibleFiles: q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files,
    };
  }, [detail, fileFilter]);

  const relTime = formatRelativeCommitTime(commit.date, shortFormatter);

  return (
    <section className="gh-detail" aria-label={t("gitHistory.inspector")}>
      <div className="gh-summary">
        <div className="gh-commit-head">
          <span className="gh-commit-head-left">
            {conv && (
              <span className="gh-conv-badge" data-type={conv.type}>
                {conv.scope ? `${conv.type}(${conv.scope})` : conv.type}
              </span>
            )}
            <p className="gh-kicker">{t("gitHistory.commitKicker", { sha: commit.id.slice(0, 8) })}</p>
          </span>
          <button
            type="button"
            className="gh-copy-sha"
            data-copied={copiedSha}
            onClick={() => onCopySha(commit.id)}
            title={commit.id}
          >
            {copiedSha ? <CheckGlyph /> : <CopyGlyph />}
            <span>{copiedSha ? t("gitHistory.copied") : t("gitHistory.copySha")}</span>
          </button>
        </div>

        <h3>{commit.subject || t("gitHistory.noSubject")}</h3>

        <div className="gh-author-row">
          <span className="gh-avatar gh-avatar-md" style={avatar.style} aria-hidden="true">
            {avatar.initial}
          </span>
          <p className="gh-meta">
            {commit.author} · {commit.date ? formatter.format(new Date(commit.date)) : ""}
            {relTime ? ` (${relTime})` : ""}
          </p>
        </div>

        {(refChips.length > 0 || commit.parents.length > 1) && (
          <div className="gh-tags">
            {refChips.map((chip) => (
              <span key={chip.kind + ":" + chip.label} className={"gh-chip gh-chip-" + chip.kind} title={chip.label}>
                {chip.label}
              </span>
            ))}
            {commit.parents.length > 1 && (
              <span className="gh-chip gh-chip-merge">{t("gitHistory.merge", { n: commit.parents.length })}</span>
            )}
          </div>
        )}

        {commit.parents.length > 0 && (
          <div className="gh-parents">
            <span className="gh-parents-label">{t("gitHistory.parents")}</span>
            {commit.parents.map((pid) => {
              const target = commitsInPage.get(pid);
              return (
                <button
                  key={pid}
                  type="button"
                  className="gh-parent-chip"
                  disabled={!target}
                  title={target ? `${target.subject} (${pid.slice(0, 8)})` : t("gitHistory.parentOffpage")}
                  onClick={() => target && onJumpCommit(pid)}
                >
                  ↵ {pid.slice(0, 7)}
                </button>
              );
            })}
          </div>
        )}

        {(commit.refs || workspaceCount > 0) && (
          <div className="gh-summary-actions">
            {commit.refs && (
              <button className="gm-button gh-merge-start" type="button" onClick={() => onMerge(commit.id)}>
                {branchGlyph}
                {mt("merge")}
              </button>
            )}
            {commit.refs && (
              <button type="button" className="gm-quiet" disabled={checkingBranch} onClick={() => onManageTip(commit.id)}>
                {mt("manageBranch")}
              </button>
            )}
            {workspaceCount > 0 && (
              <button type="button" className="gh-ws-jump" onClick={onJumpWorkspaces}>
                <WorkspaceGlyph />
                {t("ghw.attached", { n: workspaceCount })}
              </button>
            )}
          </div>
        )}

        <p className="gh-readonly">
          <EyeGlyph />
          <span>{mt("viewHint")}</span>
        </p>
      </div>

      <div className="gh-files">
        <div className="gh-files-head">
          <span className="gh-files-head-left">
            <span>{t("gitHistory.files")}</span>
            {detail && <b>{detail.total}</b>}
            {detail && (totalAdded > 0 || totalRemoved > 0) && (
              <span className="gh-files-totals">
                <span className="gh-stat-add">+{totalAdded}</span>
                <span className="gh-stat-del">−{totalRemoved}</span>
              </span>
            )}
          </span>
          {detail && detail.files.length >= 5 && (
            <input
              type="text"
              className="gh-file-filter"
              value={fileFilter}
              onChange={(e) => setFileFilter(e.target.value)}
              placeholder={t("gitHistory.filterFiles")}
              aria-label={t("gitHistory.filterFiles")}
            />
          )}
        </div>
        {commit.parents.length > 1 && <p className="gh-files-subnote">{t("gitHistory.firstParent")}</p>}
        <div className="gh-files-scroll">
          {detailError ? (
            <p role="alert">{t("gitHistory.detailError")}</p>
          ) : !detail ? (
            <p role="status">{t("gitHistory.reading")}</p>
          ) : !detail.total ? (
            <p>{t("gitHistory.noFiles")}</p>
          ) : !visibleFiles.length ? (
            <p>{t("gitHistory.noMatchingFiles")}</p>
          ) : (
            <ul>
              {visibleFiles.slice(0, fileLimit).map((f) => {
                const expanded = openDiffPath === f.path;
                const sp = splitFilePath(f.path);
                const slots = computeDiffBarSlots(f.added, f.removed);
                return (
                  <li key={f.path} className={expanded ? "gh-file-expanded" : undefined}>
                    <button
                      type="button"
                      className="gh-file-row"
                      aria-expanded={expanded}
                      onClick={() => onToggleDiff(f.path)}
                      title={expanded ? t("gitHistory.hideDiff") : t("gitHistory.viewDiff")}
                    >
                      <span className="gh-file-row-left">
                        <ChevronRight />
                        <span className="gh-file-path" title={f.path}>
                          <span className="gh-file-dir">{sp.dir}</span>
                          <span className="gh-file-name">{sp.name}</span>
                        </span>
                      </span>
                      <span className="gh-file-stats">
                        {f.added === null ? (
                          <em className="gh-binary-tag">{t("gitHistory.binary")}</em>
                        ) : (
                          <>
                            <em>
                              <i>+{f.added}</i>−{f.removed}
                            </em>
                            {slots && (
                              <span className="gh-diffbar" aria-hidden="true">
                                {Array.from({ length: slots.add }, (_, idx) => (
                                  <span key={`a${idx}`} className="is-add" />
                                ))}
                                {Array.from({ length: slots.del }, (_, idx) => (
                                  <span key={`d${idx}`} className="is-del" />
                                ))}
                                {Array.from({ length: slots.empty }, (_, idx) => (
                                  <span key={`e${idx}`} />
                                ))}
                              </span>
                            )}
                          </>
                        )}
                      </span>
                    </button>
                    {expanded && (
                      <CommitFileDiffView
                        filePath={f.path}
                        diff={activeDiff}
                        showMeta={showDiffMeta}
                        onToggleMeta={() => setShowDiffMeta((v) => !v)}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {detail && visibleFiles.length > fileLimit && (
            <button type="button" className="gh-files-more" onClick={onMoreFiles}>
              {t("gitHistory.moreFiles", { shown: fileLimit, n: visibleFiles.length })}
            </button>
          )}
          {detail && detail.total > detail.files.length && (
            <small>{t("gitHistory.fileLimit", { n: detail.files.length })}</small>
          )}
        </div>
      </div>
    </section>
  );
}
