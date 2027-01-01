import { predictionModelKey } from "@shared/composer-prediction";
import { useSettingsStore } from "../stores/settings-store";
import { motionAllowed, motionTiming } from "./material-motion";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

export function logPredictionUi(sessionId: string, state: import("@shared/composer-prediction").PredictionUiEvent) {
  void window.electronAPI?.predictionUi?.(sessionId, state).catch(() => undefined);
}

interface Prediction {
  sid: string;
  id: string;
  route: string;
  text: string;
  shown: boolean;
}

// 仅随打开的标签保留一条候选。面板可照常回收，建议不写入草稿或会话。
export type PredictionCache = RefObject<Prediction | undefined>;

function subscribeVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

const isVisible = () => !document.hidden;
const noSubscription = () => () => {};

export function useComposerPrediction(id: string | undefined, sessionId: string, chatRoute: string,
  blocked: boolean, active: boolean, draftReady: boolean, cache?: PredictionCache) {
  const modelKey = useSettingsStore(state => predictionModelKey(state.composerPredictionModel));
  const route = JSON.stringify([chatRoute, modelKey]);
  const origin = useRef<{ id: string; route: string; sid: string } | undefined>(cache?.current);
  const [ignored, setIgnored] = useState<string>();
  const [result, setResult] = useState(() => cache?.current?.text ? cache.current : undefined);
  const shown = useRef(result?.shown ? result.id : undefined);
  const predictionLayer = useRef<HTMLDivElement>(null);
  const dismiss = useCallback(() => {
    if (!id) return;
    if (cache?.current?.id === id) cache.current = undefined;
    setIgnored(id);
  }, [cache, id]);

  useLayoutEffect(() => {
    if (!id || ignored === id) return;
    if (origin.current?.id !== id) origin.current = { id, route, sid: sessionId };
    if (!modelKey || blocked || origin.current.route !== route || origin.current.sid !== sessionId) {
      logPredictionUi(sessionId, blocked || !modelKey ? "blocked" : "changed");
      dismiss();
      return;
    }
    if (!draftReady || result?.id === id) return;
    let live = true;
    let pending = false;
    const api = window.electronAPI;
    const requestId = crypto.randomUUID();
    // 防抖交给主进程，避免窗口最小化时渲染进程的计时器被限速。
    void Promise.resolve().then(async () => {
      if (!live) return;
      pending = true;
      const turn = { id, route, sid: sessionId, text: "", shown: false };
      if (cache) cache.current = turn;
      try {
        const text = await api.predictNext({ requestId, sessionId, predictionId: id, modelKey });
        if (!live) return;
        if (!text) { dismiss(); return; }
        const candidate = { ...turn, text };
        if (cache) cache.current = candidate;
        setResult(candidate);
      } catch {
        if (live) { logPredictionUi(sessionId, "ipcFailed"); dismiss(); }
      } finally {
        pending = false;
      }
    });
    return () => {
      live = false;
      if (pending) {
        if (cache?.current?.id === id) cache.current = undefined;
        void api.cancelPrediction(requestId).catch(() => undefined);
      }
    };
  }, [id, ignored, sessionId, route, modelKey, blocked, dismiss, draftReady, cache, result]);

  // 切换标签和窗口只影响展示，不会重发、取消请求或消耗本轮候选。
  const eligible = active && !blocked && draftReady && id && id !== ignored && result?.id === id
    && result.route === route && result.sid === sessionId;
  const visible = useSyncExternalStore(eligible ? subscribeVisibility : noSubscription, isVisible, () => false);
  const text = eligible && visible ? result.text : "";
  useLayoutEffect(() => {
    if (!text || !result || shown.current === result.id) return;
    shown.current = result.id;
    // 只在本轮建议首次到达时显现；标签切回和录音取消后直接恢复原建议。
    const layer = predictionLayer.current;
    if (layer && motionAllowed(layer)) {
      layer.animate([{ opacity: 0.35 }, { opacity: 1 }], motionTiming(layer).effectsFast);
    }
    if (cache) cache.current = { ...result, shown: true };
    logPredictionUi(sessionId, "shown");
  }, [text, result, sessionId, cache]);
  return { text, dismiss, predictionLayer };
}
