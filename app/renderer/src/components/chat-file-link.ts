import { createContext, useCallback, useLayoutEffect, useRef } from "react";
import { chatFileLinkSelector, chatFileTargetSelector, isBrowserFileLink, type ChatFileLinkAction } from "@shared/chat-file-link";
import type { ContextMenuData, ContextMenuItem } from "./ContextMenu";
import { uiText } from "../lib/i18n";
import { toast } from "./ui/Toast";

type PreviewFileLink = (path: string, name: string, line?: number) => void;
type OpenFileLink = (path: string, line?: number, action?: ChatFileLinkAction) => void;

export const ChatFileLinkContext = createContext<OpenFileLink | undefined>(undefined);

export function chatFileLine(file: HTMLElement): number | undefined {
  const line = Number(file.dataset.chatFileLine);
  return Number.isSafeInteger(line) && line > 0 ? line : undefined;
}

/** 菜单打开时固定文件和行号，流式重绘后仍操作用户点中的那一项。 */
export function chatFileMenu(event: React.MouseEvent, open: OpenFileLink): ContextMenuData | undefined {
  const file = event.target instanceof Element ? event.target.closest<HTMLElement>(chatFileTargetSelector) : null;
  const path = file?.dataset.chatFilePath;
  if (!file || !path || !event.currentTarget.contains(file)) return;
  const line = chatFileLine(file);
  const action = (fileAction: ChatFileLinkAction, label: string): ContextMenuItem => ({
    label, fileAction, onClick: () => open(path, line, fileAction),
  });
  const items = [action("open", uiText("chatDelivery.open"))];
  if (isBrowserFileLink(path)) items.push(action("browser", uiText("editor.openInBrowser")));
  items.push(action("reveal", uiText("chatDelivery.reveal")));
  const bounds = file.getBoundingClientRect();
  const keyboard = !event.clientX && !event.clientY;
  return {
    x: keyboard ? bounds.left : event.clientX,
    y: keyboard ? bounds.bottom : event.clientY,
    filePath: path,
    linkBounds: file.matches(chatFileLinkSelector) ? bounds : undefined,
    items,
  };
}

export function useChatFileLinks(project: string, session: string | undefined, active: boolean, preview: PreviewFileLink | undefined) {
  const latest = useRef(0);
  useLayoutEffect(() => () => { latest.current++; }, [project, session, active, preview]);
  const open = useCallback(async (path: string, line?: number, action?: ChatFileLinkAction) => {
    if (!active || !preview) return;
    const click = ++latest.current;
    try {
      const sid = session?.startsWith("__new_") ? undefined : session;
      const result = action
        ? await window.electronAPI.file.openChatFileLink(project, path, sid, action)
        : await window.electronAPI.file.openChatFileLink(project, path, sid);
      if (click !== latest.current) return;
      if (result?.kind === "preview") preview(result.path, result.name, line);
      else if (result?.kind === "error") toast(uiText(`chatFileLink.${result.reason}`));
      else if (!result) toast(uiText("chatFileLink.unavailable"));
    } catch {
      if (click === latest.current) toast(uiText("chatFileLink.unavailable"));
    }
  }, [project,session, active, preview]);
  return project && preview ? open : undefined;
}
