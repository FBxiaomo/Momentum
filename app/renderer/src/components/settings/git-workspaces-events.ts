export interface WorkspaceManagementRequest {
  projectId: string;
  sessionId?: string;
  workspaceKey?: string;
  branch?: string;
}

export type WorkspaceManagementOpener = (request: WorkspaceManagementRequest) => boolean;
export const WORKSPACES_CHANGED = "momentum:git-workspaces-changed";
export const WORKSPACE_MANAGEMENT_REQUEST = "momentum:git-manage-workspaces";

export type WorkspaceManagementChange = Pick<WorkspaceManagementRequest, "projectId" | "workspaceKey" | "branch">;

export function notifyWorkspaceManagementChange(change: WorkspaceManagementChange) {
  window.dispatchEvent(new CustomEvent(WORKSPACES_CHANGED, { detail: change }));
}
