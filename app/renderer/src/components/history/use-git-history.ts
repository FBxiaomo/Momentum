import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HISTORY_PAGE, type HistoryDetail, type ProjectHistory } from "../../../../shared/project-history";
import type { HistoryWorkspace } from "../../../../shared/history-workspaces";
import { uiText as t } from "../../lib/i18n";
import { preferredHistorySelection } from "./history-layout";
import type { FileDiffState } from "./HistoryDetailPanel";

export type HistoryScopeValue = { id: string; name: string; kind?: "local" | "remote" | "commit" };

const validOid = (value?: string) => typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);

/** 封装 Git 历史弹窗的数据读取、分页、搜索、详情、文件 Diff 与工作区状态。 */
export function useGitHistoryData(projectId: string, sessionId?: string, initialCommit?: string) {
  const [skip, setSkip] = useState(0);
  const [pageStart, setPageStart] = useState(0);
  const revision = useRef<string | undefined>(undefined);
  const [drift, setDrift] = useState(false);
  const [scope, setScope] = useState<HistoryScopeValue>();
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [epoch, reload] = useState(0);

  const [data, setData] = useState<ProjectHistory>();
  const [selected, choose] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [inspect, setInspect] = useState(true);

  const [detailResult, setDetail] = useState<{ oid: string; value: HistoryDetail }>();
  const [detailError, setDetailError] = useState(false);
  const [fileLimit, setFileLimit] = useState(24);
  const [copiedSha, setCopiedSha] = useState(false);
  const [openDiffPath, setOpenDiffPath] = useState<string | null>(null);
  const [fileDiff, setFileDiff] = useState<FileDiffState>();

  const [rows, setRows] = useState<HistoryWorkspace[]>();
  const [wsError, setWsError] = useState(false);
  const [wsOpen, showWorkspaces] = useState(false);
  const [wsKey, setWsKey] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = searchInput.trim();
      setSearchQuery((prev) => {
        if (prev !== next) {
          setSkip(0);
          revision.current = undefined;
          setDrift(false);
        }
        return next;
      });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const applySearchNow = useCallback((value: string) => {
    const next = value.trim();
    setSearchInput(value);
    setSearchQuery((prev) => {
      if (prev !== next) {
        setSkip(0);
        revision.current = undefined;
        setDrift(false);
      }
      return next;
    });
  }, []);

  const locateVersion = useCallback((oid: string) => {
    if (!validOid(oid)) return;
    setScope({ id: oid, name: oid.slice(0, 10), kind: "commit" });
    setSearchInput("");
    setSearchQuery("");
    choose(oid);
    setSkip(0);
    revision.current = undefined;
    setDrift(false);
    setInspect(true);
    showWorkspaces(false);
    reload((n) => n + 1);
  }, []);

  useEffect(() => {
    if (initialCommit) locateVersion(initialCommit);
  }, [initialCommit, locateVersion]);

  useEffect(() => {
    const saved = (e: Event) => {
      const d = (e as CustomEvent<{ projectId?: string }>).detail;
      if (d?.projectId === projectId) reload((n) => n + 1);
    };
    window.addEventListener("momentum:git-committed", saved);
    return () => window.removeEventListener("momentum:git-committed", saved);
  }, [projectId]);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError("");
    window.electronAPI.project
      .history(projectId, HISTORY_PAGE, skip, scope?.id, sessionId, searchQuery || undefined)
      .then((v) => {
        if (!live) return;
        if (skip > 0 && revision.current && v.revision && revision.current !== v.revision) {
          setDrift(true);
          setSkip(0);
          return;
        }
        revision.current = v.revision;
        setData(v);
        setPageStart(skip);
        choose((old) => preferredHistorySelection(v.commits, old, scope?.id ?? v.head));
      })
      .catch(() => {
        if (live) setError(t("gitHistory.loadError"));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, skip, scope?.id, epoch, sessionId, searchQuery]);

  useEffect(() => {
    let live = true;
    setDetail(undefined);
    setDetailError(false);
    setFileLimit(24);
    setOpenDiffPath(null);
    setFileDiff(undefined);
    setCopiedSha(false);
    if (inspect && selected) {
      window.electronAPI.project
        .historyDetail(projectId, selected, sessionId)
        .then((v) => {
          if (live) setDetail({ oid: selected, value: v });
        })
        .catch(() => {
          if (live) setDetailError(true);
        });
    }
    return () => {
      live = false;
    };
  }, [projectId, selected, epoch, inspect, sessionId]);

  useEffect(() => {
    if (!openDiffPath || !selected || !inspect) return;
    const key = selected + "\0" + openDiffPath;
    if (fileDiff?.key === key && (fileDiff.value || fileDiff.error)) return;
    const fetchDiff = window.electronAPI.project.historyFileDiff;
    if (!fetchDiff) {
      setFileDiff({ key, error: true });
      return;
    }
    let live = true;
    setFileDiff({ key });
    fetchDiff(projectId, selected, openDiffPath, sessionId)
      .then((value) => {
        if (live) setFileDiff({ key, value });
      })
      .catch(() => {
        if (live) setFileDiff({ key, error: true });
      });
    return () => {
      live = false;
    };
  }, [projectId, selected, openDiffPath, inspect, sessionId, fileDiff]);

  useEffect(() => {
    let live = true;
    setWsError(false);
    setRows(undefined);
    window.electronAPI.project
      .historyWorkspaces(projectId, sessionId)
      .then((v) => {
        if (live) setRows(v);
      })
      .catch(() => {
        if (live) setWsError(true);
      });
    return () => {
      live = false;
    };
  }, [projectId, epoch, sessionId]);

  const byHead = useMemo(() => {
    const groups = new Map<string, HistoryWorkspace[]>();
    for (const w of rows ?? []) {
      if (!w.head) continue;
      const list = groups.get(w.head) ?? [];
      list.push(w);
      groups.set(w.head, list);
    }
    return groups;
  }, [rows]);

  const activeWorkspace = rows?.find((w) => w.key === wsKey) ?? rows?.find((w) => w.current) ?? rows?.[0];
  const detail = detailResult?.oid === selected && inspect ? detailResult.value : undefined;

  const copySha = useCallback((sha: string) => {
    void navigator.clipboard
      ?.writeText(sha)
      .then(() => {
        setCopiedSha(true);
        window.setTimeout(() => setCopiedSha(false), 1500);
      })
      .catch(() => {});
  }, []);

  const selectScope = useCallback(
    (v?: HistoryScopeValue) => {
      setInspect(true);
      if (v?.id === scope?.id && skip === 0) {
        setScope(v);
        return;
      }
      setScope(v);
      setSkip(0);
      setDrift(false);
      revision.current = undefined;
      setData(undefined);
      choose("");
      showWorkspaces(false);
    },
    [scope?.id, skip],
  );

  const refresh = useCallback(() => {
    setInspect(true);
    setDrift(false);
    setSkip(0);
    reload((v) => v + 1);
  }, []);

  const toggleDiff = useCallback((filePath: string) => {
    setOpenDiffPath((prev) => (prev === filePath ? null : filePath));
  }, []);

  return {
    skip,
    setSkip,
    pageStart,
    drift,
    scope,
    selectScope,
    searchInput,
    setSearchInput,
    searchQuery,
    applySearchNow,
    epoch,
    refresh,
    data,
    selected,
    choose,
    error,
    busy,
    inspect,
    setInspect,
    detail,
    detailError,
    fileLimit,
    setFileLimit,
    copiedSha,
    copySha,
    openDiffPath,
    toggleDiff,
    fileDiff,
    rows,
    wsError,
    wsOpen,
    showWorkspaces,
    wsKey,
    setWsKey,
    byHead,
    activeWorkspace,
    locateVersion,
  };
}
