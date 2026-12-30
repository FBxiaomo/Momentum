import { uiText } from "./i18n";

// 菜单只提供这三档。历史只读值仍按原权限执行，不能通过菜单重新选入。
export const permissionChoices = ["standard", "auto-review", "full"] as const;
export type PermissionChoice = typeof permissionChoices[number];
export type PermissionMode = PermissionChoice | "readonly";

export function permissionLabel(mode: PermissionMode): string {
  switch (mode) {
    case "readonly": return uiText("permission.legacyReadOnly");
    case "standard": return uiText("ui.ChatInput.standard");
    case "auto-review": return uiText("ui.ChatInput.autoReview");
    case "full": return uiText("ui.ChatInput.fullAccess");
  }
}

export function permissionDescription(mode: PermissionMode): string {
  switch (mode) {
    case "readonly": return uiText("permission.legacyNotice");
    case "standard": return uiText(globalThis.window?.electronAPI?.platform === "win32" ? "permission.windowsStandardExecution" : "permission.standardTip");
    case "auto-review": return uiText("ui.ChatInput.autoReviewTip");
    case "full": return uiText("permission.fullTip");
  }
}
