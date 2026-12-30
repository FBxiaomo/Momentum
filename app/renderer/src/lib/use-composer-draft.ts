import { useCallback, useLayoutEffect, useRef, useState, type SetStateAction } from "react";
import { toast } from "../components/ui/Toast";
import { uiText } from "./i18n";

export function useComposerDraft(key: string, newConversationKey: string) {
  const [draft, setDraft] = useState({ key, content: { text: "" } });
  const [loadedKey, setLoadedKey] = useState<string>();
  const current = useRef(draft);
  const mounted = useRef(false);
  const saveFailed = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    const previous = current.current;
    const moveFrom = previous.key !== key && previous.key === newConversationKey
      ? previous.key
      : undefined;
    const initial = previous.key === key
      ? previous
      : { key, content: moveFrom ? previous.content : { text: "" } };
    if (initial !== previous) {
      current.current = initial;
      setDraft(initial);
    }

    const storage = window.electronAPI?.composerDrafts;
    if (!storage) { setLoadedKey(key); return; }
    setLoadedKey(undefined);
    let active = true;
    const load = moveFrom ? storage.move(moveFrom, key) : storage.read(key);
    void load.then(text => {
      if (!active) return;
      setLoadedKey(key);
      if (current.current !== initial || text === initial.content.text) return;
      const restored = { key, content: { text } };
      current.current = restored;
      setDraft(restored);
    }, () => {
      if (active) toast(uiText("ui.ChatInput.draftReadFailed"));
    });
    return () => { active = false; };
  }, [key, newConversationKey]);

  const write = useCallback((owner: string, text: string) => {
    if (current.current.content.text === text) return;
    const next = { key: owner, content: { text } };
    current.current = next;
    setLoadedKey(owner);
    setDraft(next);
    void window.electronAPI?.composerDrafts?.save(owner, text).then(() => {
      saveFailed.current = false;
    }, () => {
      if (!mounted.current || saveFailed.current) return;
      saveFailed.current = true;
      toast(uiText("ui.ChatInput.draftSaveFailed"));
    });
  }, []);

  const setText = useCallback((update: SetStateAction<string>) => {
    if (current.current.key !== key) return;
    write(key, typeof update === "function" ? update(current.current.content.text) : update);
  }, [key, write]);

  const captureForSend = useCallback(() => {
    const content = current.current.key === key ? current.current.content : undefined;
    return {
      text: content?.text ?? "",
      clear: () => {
        // 首次发送会换成真实会话 ID，但同一份未编辑的草稿仍可清除。
        if (mounted.current && current.current.content === content) write(current.current.key, "");
      },
    };
  }, [key, write]);

  return [draft.key === key ? draft.content.text : "", setText, captureForSend, loadedKey === key] as const;
}
