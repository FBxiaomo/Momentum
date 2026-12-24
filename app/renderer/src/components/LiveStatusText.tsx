import { useCallback, useEffect, useReducer } from "react";
import { M3_SPRINGS } from "../motion/tokens";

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

/**
 * 底部状态词的进出场状态：新词入栈（CSS @starting-style 播放擦除入场），旧词先标记退场，
 * 退场过渡结束后再移除；换词时新旧层同在，由遮罩方向让新词从左侧擦入、旧词从左侧擦除。
 */
export function liveStatusReducer(state: LiveStatusState, action: LiveStatusAction): LiveStatusState {
  if (action.type === "settle-exit") {
    if (!state.layers.some(layer => layer.key === action.key && layer.phase === "exit")) return state;
    return { ...state, layers: state.layers.filter(layer => layer.key !== action.key) };
  }
  const { text, serif } = action;
  const visible = state.layers.filter(layer => layer.phase === "idle");
  if (!text) {
    if (!visible.length) return state;
    return { ...state, layers: state.layers.map(asExit) };
  }
  if (visible.some(layer => layer.text === text && layer.serif === serif)) return state;
  return {
    nextKey: state.nextKey + 1,
    layers: [
      ...state.layers.map(asExit),
      { key: state.nextKey, text, serif, phase: "idle" },
    ],
  };
}

function LiveStatusLayer({ layer, onSettleExit }: { layer: LiveStatusLayer; onSettleExit: (key: number) => void }): JSX.Element {
  useEffect(() => {
    if (layer.phase !== "exit") return;
    // 等退场过渡走完再卸载；略留余量，避免最后一帧前节点被移除。
    const timer = window.setTimeout(() => onSettleExit(layer.key), M3_SPRINGS.exit.durationMs + 48);
    return () => window.clearTimeout(timer);
  }, [layer.key, layer.phase, onSettleExit]);
  return <span className="chat-live-status-layer" data-accent={layer.serif ? "serif" : "sans"} data-phase={layer.phase} aria-hidden={layer.phase === "exit" || undefined}>{layer.text}</span>;
}

/** 底部头像旁的状态词；实验室新版页面下分层叠加，以模糊擦除方式出现、换词与离场。 */
export function LiveStatusText({ text, fullText, serif, animated }: { text: string; fullText?: string; serif: boolean; animated: boolean }): JSX.Element | null {
  const [state, dispatch] = useReducer(liveStatusReducer, { text, serif }, initialLiveStatusState);
  const settleExit = useCallback((key: number) => dispatch({ type: "settle-exit", key }), []);
  useEffect(() => { dispatch({ type: "sync", text, serif }); }, [text, serif]);
  if (!animated) return text ? <span className="chat-live-status" role="status" title={fullText ?? text}>{text}</span> : null;
  if (!state.layers.length) return null;
  return <span className="chat-live-status chat-live-status--layered" role="status" title={fullText ?? text}>
    {state.layers.map(layer => <LiveStatusLayer key={layer.key} layer={layer} onSettleExit={settleExit} />)}
  </span>;
}
