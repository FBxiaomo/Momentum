/** Local Git objects only. Dates and labels are descriptive; edges are actual parent IDs. */
export interface HistoryCommit {
  id: string; parents: string[]; author: string; date: string; subject: string; refs: string;
}
export interface HistoryBranch { name: string; id: string; kind?: 'local' | 'remote' }
export interface ProjectHistory {
  revision?: string;
  head: string | null; branch: string | null; commits: HistoryCommit[]; hasMore: boolean;
}
export interface HistoryFile { path: string; added: number | null; removed: number | null }
export interface HistoryDetail { files: HistoryFile[]; total: number }
export interface HistoryFileDiff { path: string; patch: string; binary: boolean; truncated: boolean }
export const HISTORY_PAGE = 48;
export const HISTORY_LIMIT = 384;
