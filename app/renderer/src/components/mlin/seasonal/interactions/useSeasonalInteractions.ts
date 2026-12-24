import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useStatusStore } from "../../../../stores/status-store";
import type { ResolvedScene } from "../types";

const RARE_COOLDOWN_MS = 180_000;
const BURST_DURATION_MS = 720;

export interface SeasonalInteractionState {
  lit: boolean;
  opened: boolean;
  burst: boolean;
  triggerReplay: () => void;
}

/**
 * 岁时彩蛋微互动状态机：
 * - 靠近树时晃动并亮灯（通过被动 pointermove 观察，不拦截输入或增加点击区）
 * - 与伙伴真实落地动画 `mlin-perch-hop` 的 iteration 对齐，触发扬雪/落叶
 * - 订阅既有 `useStatusStore` 任务完成事件（outcome === completed），不读对话内容
 * - 稀有事件（如礼物盒打开）至少 3 分钟冷却且低概率
 * - 跨年瞬间礼花仅可见且真跨年时播一次
 * - 暂停、低动态、不可见时自动停用并清理全部定时器
 */
export function useSeasonalInteractions(options: {
  enabled: boolean;
  paused: boolean;
  reduced: boolean;
  visible: boolean;
  resolved: ResolvedScene;
  stageRef: RefObject<HTMLElement | null>;
  companionRef?: RefObject<HTMLElement | null>;
}): SeasonalInteractionState {
  const { enabled, paused, reduced, visible, resolved, stageRef, companionRef } = options;
  const [lit, setLit] = useState(false);
  const [opened, setOpened] = useState(false);
  const [burst, setBurst] = useState(false);

  const burstTimer = useRef<number | undefined>(undefined);
  const openTimer = useRef<number | undefined>(undefined);
  const lastRareAt = useRef(0);
  const playedNewYear = useRef<string | null>(null);
  const lastCompletedSeq = useRef(-1);

  const triggerBurst = useCallback(() => {
    if (paused || reduced || !visible) return;
    setBurst(false);
    window.clearTimeout(burstTimer.current);
    // 下一帧重启动画以保证单次反馈完整播放
    window.requestAnimationFrame(() => {
      setBurst(true);
      burstTimer.current = window.setTimeout(() => setBurst(false), BURST_DURATION_MS);
    });
  }, [paused, reduced, visible]);

  const triggerRare = useCallback((force = false) => {
    if (paused || reduced || !visible) return;
    const now = Date.now();
    if (!force && now - lastRareAt.current < RARE_COOLDOWN_MS) return;
    lastRareAt.current = now;
    setOpened(true);
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => setOpened(false), 1500);
  }, [paused, reduced, visible]);

  const triggerReplay = useCallback(() => {
    if (reduced) return;
    triggerBurst();
    if (resolved.scene.visual.interactiveTree) {
      setLit(true);
      window.setTimeout(() => setLit(false), 1200);
    }
    if (resolved.scene.visual.extraProp === "gift-box" || resolved.scene.visual.rightProp === "gift-box") {
      triggerRare(true);
    }
  }, [reduced, resolved.scene.visual.extraProp, resolved.scene.visual.interactiveTree, resolved.scene.visual.rightProp, triggerBurst, triggerRare]);

  // 清理定时器
  useEffect(() => () => {
    window.clearTimeout(burstTimer.current);
    window.clearTimeout(openTimer.current);
  }, []);

  // 靠近树时点亮灯光（被动监听，不阻碍指针事件）
  useEffect(() => {
    if (!enabled || paused || reduced || !visible || !resolved.scene.visual.interactiveTree) {
      setLit(false);
      return;
    }
    const onMove = (event: PointerEvent) => {
      const node = stageRef.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      const near =
        event.clientX >= rect.left - 36 &&
        event.clientX <= rect.right + 36 &&
        event.clientY >= rect.top - 42 &&
        event.clientY <= rect.bottom + 28;
      setLit((prev) => (prev === near ? prev : near));
    };
    document.addEventListener("pointermove", onMove, { passive: true });
    return () => document.removeEventListener("pointermove", onMove);
  }, [enabled, paused, reduced, visible, resolved.scene.visual.interactiveTree, stageRef]);

  // 与伙伴跳跃动画相位对齐（animationiteration）
  useEffect(() => {
    const companion = companionRef?.current;
    if (!enabled || paused || reduced || !visible || !companion) return;
    const onIteration = (event: AnimationEvent) => {
      if (event.animationName !== "mlin-perch-hop") return;
      triggerBurst();
      // 低概率触发稀有事件（3 分钟冷却）
      if (Math.random() < 0.08 && (resolved.scene.visual.extraProp === "gift-box" || resolved.scene.visual.rightProp === "gift-box")) {
        triggerRare(false);
      }
    };
    companion.addEventListener("animationiteration", onIteration);
    return () => companion.removeEventListener("animationiteration", onIteration);
  }, [enabled, paused, reduced, visible, companionRef, resolved.scene.visual.extraProp, resolved.scene.visual.rightProp, triggerBurst, triggerRare]);

  // 订阅任务完成事件（outcome === completed）让小花开一次，不读对话内容
  useEffect(() => {
    if (!enabled || paused || reduced || !visible) return;
    return useStatusStore.subscribe((state) => {
      for (const entry of Object.values(state.bySession)) {
        for (const sig of entry.signals) {
          if (sig.id === "outcome" && sig.phase === "completed" && sig.seq > lastCompletedSeq.current) {
            lastCompletedSeq.current = sig.seq;
            triggerBurst();
          }
        }
      }
    });
  }, [enabled, paused, reduced, visible, triggerBurst]);

  // 跨年烟花仅在可见且正在跨年时触发一次
  useEffect(() => {
    if (!enabled || paused || reduced || !visible || !resolved.isNewYearTransition) return;
    const stamp = `${resolved.localYear}-${resolved.localDateKey}`;
    if (playedNewYear.current === stamp) return;
    playedNewYear.current = stamp;
    triggerBurst();
  }, [enabled, paused, reduced, visible, resolved.isNewYearTransition, resolved.localDateKey, resolved.localYear, triggerBurst]);

  return { lit, opened, burst, triggerReplay };
}
