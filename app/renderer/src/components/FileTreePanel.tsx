import { RoundedIcon } from "./ui/RoundedIcon";
import { appText } from "../lib/i18n";
import { uiText, useUiLocale } from "../lib/i18n";
import { useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { useFoldBody } from "./ui/useFoldBody";

/** 文件树目录的 M3 弹簧折叠容器：按需挂载子树，展开走 Default Spatial 弹簧，收起走 Exit 退场 */
function FileTreeFold({ open, children }: { open: boolean; children: ReactNode }): JSX.Element | null {
  const { bodyMounted } = useFoldBody(open, () => {});
  const [animOpen, setAnimOpen] = useState(open);
  useEffect(() => {
    if (!open) {
      setAnimOpen(false);
      return;
    }
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setAnimOpen(true);
      return;
    }
    const id = requestAnimationFrame(() => setAnimOpen(true));
    return () => cancelAnimationFrame(id);
  }, [open, bodyMounted]);
  if (!bodyMounted) return null;
  return (
    <div className="md-fold pt-sessions-fold" inert={!animOpen} aria-hidden={!animOpen}>
      <div className="pt-sessions-fold-inner">{children}</div>
    </div>
  );
}

interface FileTreePanelProps {
  projectPath: string;
  onFileClick?: (filePath: string, fileName: string) => void;
  collapseAllKey?: number;
  /**
   * 静默刷新令牌：值变化即重新读树，但**不清空现有列表**。
   *
   * 侧栏切 tab 不再卸载本组件（切走只是隐藏），原来"切回就等于重新加载"的语义
   * 改由这个令牌补上——否则用户会看到旧的文件列表。
   */
  refreshToken?: number;
  query?: string;
}

export function FileTreePanel({ projectPath, onFileClick, collapseAllKey, refreshToken, query = "" }: FileTreePanelProps): JSX.Element {
  useUiLocale();
  const [files, setFiles] = useState<FileNode[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requestId = useRef(0);
  const loadTree = useCallback(() => {
    const id = ++requestId.current;
    setError(null);
    if (!projectPath) return;
    window.electronAPI.file
      .readTree(projectPath)
      .then(({ nodes, truncated: cut }) => {
        if (id !== requestId.current) return;
        setFiles(nodes); setTruncated(cut);
      })
      .catch((e: unknown) => {
        if (id !== requestId.current) return;
        setError(e instanceof Error ? e.message : uiText("ui.FileTreePanel.couldNotLoadFileTree"));
      });
  }, [projectPath]);

  useEffect(() => {
    // 缓存只属于当前项目；同项目切页刷新直接调 loadTree，不清空现有内容。
    setFiles([]); setTruncated(false); setExpanded(new Set()); setSelectedFile(null);
    loadTree();
    return () => { requestId.current++; };
  }, [loadTree]);

  // 切回「文件」页时的静默刷新：只替换数据，不动 expanded/selected，界面不闪。
  // 依赖只写令牌——之前把 loadTree 也放进依赖，projectPath 变化时会和上面的 effect
  // 各触发一次，等于每次切项目都读两遍树（第二遍纯浪费）。
  const loadRef = useRef(loadTree);
  loadRef.current = loadTree;
  const firstRefresh = useRef(true);
  useEffect(() => {
    if (firstRefresh.current) { firstRefresh.current = false; return; }
    loadRef.current();
  }, [refreshToken]);

  useEffect(() => {
    if (collapseAllKey && collapseAllKey > 0) {
      setExpanded(new Set());
    }
  }, [collapseAllKey]);

  const toggleExpand = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleFileClick = (filePath: string, fileName: string) => {
    setSelectedFile(filePath);
    onFileClick?.(filePath, fileName);
  };

  const needle = query.trim().toLowerCase();
  const filterTree = (nodes: FileNode[]): FileNode[] => nodes.flatMap(node => {
    if (!node.isDirectory) return node.name.toLowerCase().includes(needle) ? [node] : [];
    const children = filterTree(node.children ?? []);
    return children.length ? [{ ...node, children }] : [];
  });
  const visible = needle ? filterTree(files) : files;

  const renderTree = (nodes: FileNode[], depth = 0): JSX.Element[] => {
    return nodes.map((node) => {
      const isExpanded = !!needle || expanded.has(node.path);
      const isSelected = selectedFile === node.path;
      return (
        <div key={node.path}>
          <button
            type="button" title={node.path} aria-expanded={node.isDirectory ? isExpanded : undefined}
            disabled={!!needle && node.isDirectory}
            className={`w-full text-left py-1 flex items-center gap-1.5 transition-colors ${
              isSelected ? "bg-accent-high" : "hover:bg-surface-hover"
            } ${node.modified ? "text-accent" : "text-text-primary"}`}
            style={{ paddingLeft: `${14 + depth * 16}px`, fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }}
            onClick={() => {
              if (node.isDirectory) {
                toggleExpand(node.path);
              } else {
                handleFileClick(node.path, node.name);
              }
            }}
          >
            {node.isDirectory ? (
              <RoundedIcon name={isExpanded ? "folderOpen" : "folder"} size={14} className="shrink-0 text-text-secondary" />
            ) : (
              <RoundedIcon name="file" size={14} className="shrink-0 text-text-muted" />
            )}
            <span className="truncate">{node.name}</span>
            {node.modified && <span className="text-accent text-[length:var(--text-2xs)] font-medium shrink-0 ml-0.5">M</span>}
          </button>
          {node.isDirectory && node.children && (
            <FileTreeFold open={isExpanded}>
              {renderTree(node.children, depth + 1)}
            </FileTreeFold>
          )}
        </div>
      );
    });
  };

  return (
    // 不在这里自建滚动：外层 .sb-content 已经是 overflow-y:auto + scrollbar-gutter: stable，
    // 内层再滚一次会让滚动条落在 `.sb-content` 的右内边距里面，比会话列表的滚动条左 6px。
    <div>
      {error ? (
        <div className="p-4 text-center">
          <p className="text-danger text-sm mb-2">{appText(error)}</p>
          <button
            className="px-3 py-1 text-xs btn-accent rounded-[var(--radius-lg)]"
            onClick={loadTree}
          >
            {uiText("ui.ChatPanel.retry")}</button>
        </div>
      ) : files.length === 0 ? (
        <div className="flex items-center justify-center py-8">
          <p className="text-xs text-text-secondary">{uiText("ui.FileTreePanel.noProjectFiles")}</p>
        </div>
      ) : (
        <>
          {visible.length ? renderTree(visible) : <p className="dock-empty">{uiText("dock.noMatches")}</p>}
          {truncated && (
            <div className="px-3 py-2 text-[length:var(--text-2xs)] text-text-secondary">
              {uiText("ui.FileTreePanel.treeTruncated")}
            </div>
          )}
        </>
      )}
    </div>
  );
}
