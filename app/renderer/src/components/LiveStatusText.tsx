import { useCallback, useLayoutEffect, useReducer, useRef } from "react";

export type LiveStatusPhase = "idle" | "exit";

export interface LiveStatusLayer {
  key: number;
  text: string;
  /** true = 概括阶段词，false = 具体动作短句；共用朱雀仿宋。 */
  serif: boolean;
  phase: LiveStatusPhase;
}

export interface LiveStatusState {
  layers: LiveStatusLayer[];
  nextKey: number;
}

export type LiveStatusAction =
  | { type: "sync"; text: string; serif: boolean }
  | { type: "settle-exit"; key: number };

const asExit = (layer: LiveStatusLayer): LiveStatusLayer =>
  layer.phase === "idle" ? { ...layer, phase: "exit" } : layer;

export function initialLiveStatusState(initial: { text: string; serif: boolean }): LiveStatusState {
  return initial.text
    ? { layers: [{ key: 0, text: initial.text, serif: initial.serif, phase: "idle" }], nextKey: 1 }
    : { layers: [], nextKey: 0 };
}

/** 最多保留正在退出和当前两个状态词。快速回切时复用原节点，CSS 从当前透明度反向。 */
export function liveStatusReducer(state: LiveStatusState, action: LiveStatusAction): LiveStatusState {
  if (action.type === "settle-exit") {
    if (!state.layers.some(layer => layer.key === action.key && layer.phase === "exit")) return state;
    return { ...state, layers: state.layers.filter(layer => layer.key !== action.key) };
  }
  const { text, serif } = action;
  const visible = state.layers.find(layer => layer.phase === "idle");
  if (!text) {
    if (!visible) return state;
    return { ...state, layers: state.layers.map(asExit) };
  }
  const existing = state.layers.find(layer => layer.text === text && layer.serif === serif);
  if (existing?.phase === "idle") return state;
  if (existing) {
    // 回切时只交换状态，不改变 DOM 次序；移动节点会让浏览器重新应用入场样式。
    return {
      ...state,
      layers: state.layers.map(layer => layer === existing ? { ...layer, phase: "idle" } : asExit(layer)),
    };
  }
  const previous = visible ?? state.layers.at(-1);
  return {
    nextKey: state.nextKey + 1,
    layers: [
      ...(previous ? [asExit(previous)] : []),
      { key: state.nextKey, text, serif, phase: "idle" },
    ],
  };
}

function LiveStatusLayer({ layer, onSettleExit }: { layer: LiveStatusLayer; onSettleExit: (key: number) => void }): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (layer.phase !== "exit") return;
    const transitions = document.hidden ? [] : ref.current?.getAnimations?.() ?? [];
    if (!transitions.length) { onSettleExit(layer.key); return; }
    let current = true;
    void Promise.allSettled(transitions.map(animation => animation.finished)).then(() => {
      if (current) onSettleExit(layer.key);
    });
    return () => { current = false; };
  }, [layer.key, layer.phase, onSettleExit]);
  return <span ref={ref} className="chat-live-status-layer" data-accent={layer.serif ? "serif" : "sans"} data-phase={layer.phase} aria-hidden={layer.phase === "exit" || undefined}>{layer.text}</span>;
}

/** 底部头像旁的状态词。 */
export function LiveStatusText({ text, fullText, serif }: { text: string; fullText?: string; serif: boolean }): JSX.Element | null {
  const [state, dispatch] = useReducer(liveStatusReducer, { text, serif }, initialLiveStatusState);
  const settleExit = useCallback((key: number) => dispatch({ type: "settle-exit", key }), []);
  useLayoutEffect(() => { dispatch({ type: "sync", text, serif }); }, [text, serif]);

  if (!state.layers.length) return null;
  return <span className="chat-live-status chat-live-status--layered" role="status" title={fullText ?? text}>
    {state.layers.map(layer => <LiveStatusLayer key={layer.key} layer={layer} onSettleExit={settleExit} />)}
  </span>;
}
