// Production readers used by the isolated Electron QA host; no fake version data.
export { registerHistoryIpc } from "../../app/main/services/project-history-ipc";
export { locateWorkspace, inspectManagedWorkspace } from "../../app/main/services/project-workspace-lifecycle";
export { readGitCommitCount } from "../../app/main/services/git-commit";