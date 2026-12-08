import { useRef } from "react";
import { uiText } from "../../lib/i18n";
import { confirmDialog } from "../ui/ConfirmDialog";

export function confirmRestoreDefaults(): Promise<boolean> {
  return confirmDialog({
    title: uiText("collaboration.restore"),
    message: uiText("settings.restoreDefaultsHint"),
    confirmText: uiText("collaboration.restore"),
    danger: true,
  });
}

export function useDiscardChanges(dirty: boolean): () => Promise<boolean> {
  const pending = useRef(false);
  return async () => {
    if (!dirty) return true;
    if (pending.current) return false;
    pending.current = true;
    try {
      return await confirmDialog({
        title: uiText("settings.unsaved.title"),
        message: uiText("settings.unsaved.message"),
        confirmText: uiText("settings.unsaved.discard"),
        cancelText: uiText("settings.unsaved.keepEditing"),
        danger: true,
      });
    } finally {
      pending.current = false;
    }
  };
}
