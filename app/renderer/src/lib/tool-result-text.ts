import { protectionRule, toolPresentation, type ToolPresentation } from "@shared/tool-presentation";
import { appText, uiText, uiI18n } from "./i18n";

/** Keep the existing quiet handling for background system protection. */
export function isQuietSystemProtectionBlock(content: string | undefined, isError: boolean | undefined, presentation?: ToolPresentation): boolean {
  return !!isError && /^core\.(?:protected_write|credential_read|privileged_operation)$/.test(protectionRule(content, presentation) ?? "");
}

export function isFullAccessRequiredBlock(content: string | undefined, isError: boolean | undefined, presentation?: ToolPresentation): boolean {
  return !!isError && protectionRule(content, presentation) === "standard.write_scope";
}

export function toolResultText(content: string, presentation?: ToolPresentation, isError = false): string {
  const block = presentation ?? toolPresentation(content, undefined, isError);
  if (block?.kind !== "permission_denied") return content;
  const mode = block.mode === "readonly" ? uiText("ui.ChatInput.readOnly")
    : block.mode === "auto-review" || block.mode === "auto_review" ? uiText("ui.ChatInput.autoReview")
    : block.mode === "full" ? uiText("ui.ChatInput.fullAccess")
    : block.mode === "standard" ? uiText("ui.ChatInput.standard") : appText(block.mode) || "—";
  const detail = appText(block.detail);
  const explanation = uiI18n.language === "en" && /\p{Script=Han}/u.test(detail)
    ? uiText("permission.denied") : detail;
  return [
    uiText("permission.blocked", { detail: explanation }),
    uiText("permission.mode", { value: mode }),
    uiText("permission.operation", { value: block.operation }),
    uiText("permission.target", { value: block.target }),
    uiText("permission.rule", { value: block.rule }),
    uiText("permission.phase"),
  ].join("\n");
}
