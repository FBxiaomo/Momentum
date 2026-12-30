import { predictionModelKey } from "@shared/composer-prediction";
import { useSettingsStore } from "../stores/settings-store";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

export function logPredictionUi(sessionId: string, state: import("@shared/composer-prediction").PredictionUiEvent) {
  void window.electronAPI?.predictionUi?.(sessionId, state).catch(() => undefined);
}

export function useComposerPrediction(id: string | undefined, sessionId: string, chatRoute: string, blocked: boolean) {
  const modelKey = useSettingsStore(state => predictionModelKey(state.composerPredictionModel));
  const route = JSON.stringify([chatRoute, modelKey]);
  const origin = useRef<{ id: string; route: string; sessionId: string } | undefined>(undefined);
  const [ignored, setIgnored] = useState<string>();
  const [result, setResult] = useState<{ id: string; route: string; sessionId: string; text: string }>();
  const dismiss = useCallback(() => { if (id) setIgnored(id); }, [id]);
  useLayoutEffect(() => {
    if (!id || ignored === id) return;
    if (origin.current?.id !== id) origin.current = { id, route, sessionId };
    if (!modelKey || blocked || document.hidden || origin.current.route !== route || origin.current.sessionId !== sessionId) {
      logPredictionUi(sessionId, document.hidden ? "hidden" : blocked || !modelKey ? "blocked" : "changed");
      dismiss();
      return;
    }
    let active = true;
    let pending = false;
    const api = window.electronAPI;
    const requestId = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      pending = true;
      void api.predictNext({ requestId, sessionId, predictionId: id, modelKey }).then(text => {
        if (!active) return;
        if (text) setResult({ id, route, sessionId, text });
        else dismiss();
      }, () => { if (active) { logPredictionUi(sessionId, "ipcFailed"); dismiss(); } }).finally(() => { pending = false; });
    }, 300);
    const blur = () => { logPredictionUi(sessionId, "background"); dismiss(); };
    const hide = () => { if (document.hidden) blur(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("blur", blur);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("blur", blur);
      // 即使窗口退出导致取消 IPC 失败，旧结果也已失效，主进程另有超时。
      if (pending) void api.cancelPrediction(requestId).catch(() => undefined);
    };
  }, [id, ignored, sessionId, route, modelKey, blocked, dismiss]);
  const text = !blocked && id && id !== ignored && result?.id === id && result.route === route
    && result.sessionId === sessionId ? result.text : "";
  useLayoutEffect(() => {
    if (text) logPredictionUi(sessionId, "shown");
  }, [text, id, sessionId]);
  return { text, dismiss };
}
