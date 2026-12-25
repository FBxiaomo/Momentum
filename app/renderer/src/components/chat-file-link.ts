import { createContext, useCallback, useLayoutEffect, useRef } from "react";
import { uiText } from "../lib/i18n";
import { toast } from "./ui/Toast";

type PreviewFileLink = (path: string, name: string, line?: number) => void;
type OpenFileLink = (path: string, line?: number) => void;

export const ChatFileLinkContext = createContext<OpenFileLink | undefined>(undefined);

export function useChatFileLinks(project: string, session: string | undefined, active: boolean, preview: PreviewFileLink | undefined) {
  const latest = useRef(0);
  useLayoutEffect(() => () => { latest.current++; }, [project, session, active, preview]);
  const open = useCallback(async (path: string, line?: number) => {
    if (!active || !preview) return;
    const click = ++latest.current;
    try {
      const result = await window.electronAPI.file.openChatFileLink(project, path,session?.startsWith("__new_")?undefined:session);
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
