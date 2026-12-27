import { useEffect, useMemo, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { formatLocalDateKey } from "@shared/seasonal-moments";
import { useSettingsStore } from "../../../../stores/settings-store";
import { isBot, isCat, isDog, type PetId } from "../../cats/cat-state";
import { resolveActiveScene } from "../calendar/resolver";
import { useSeasonalInteractions } from "../interactions/useSeasonalInteractions";
import { SeasonalSceneLayer, resolvedToLayerProps } from "./SeasonalSceneLayer";
import { usePageVisible, usePrefersReducedMotion, useSeasonalClock } from "./useSeasonalClock";
import { useSeasonalLayout } from "./useSeasonalLayout";
import "../seasonal.css";

interface SeasonalDockOverlayProps {
  /** 是否可见且已停靠 */
  active: boolean;
  /** 伙伴是否处于悬停/聚焦/菜单/换装/动作中（优先让出动画权） */
  paused: boolean;
  /** 当前伙伴尺寸 */
  companionSize: number;
  /** 当前伙伴 ID（用于外围差异化反馈，绝不修改五官） */
  companionStyle: PetId;
  /** 伙伴 DOM 引用（对齐 mlin-perch-hop 落地事件） */
  companionRef: RefObject<HTMLElement | null>;
}

/** 停靠在会话输入框上沿的岁时彩蛋装饰层（仅在开启、可见且停靠时挂载）。 */
export function SeasonalDockOverlay({
  active,
  paused,
  companionSize,
  companionStyle,
  companionRef,
}: SeasonalDockOverlayProps): JSX.Element | null {
  const settings = useSettingsStore((s) => s.labsSeasonalMoments);
  const updateSeasonal = useSettingsStore((s) => s.updateLabsSeasonalMoments);
  const enabled = active && settings.enabled;
  const now = useSeasonalClock(enabled);
  const reduced = usePrefersReducedMotion(settings.reducedMotion);
  const pageVisible = usePageVisible();
  const stageRef = useRef<HTMLDivElement>(null);

  // 首次真实启用且未记录启用日期时记录当前日期（不追溯编造）
  useEffect(() => {
    if (settings.enabled && !settings.firstEnabledDate) {
      const today = formatLocalDateKey(new Date());
      void updateSeasonal((cur) => (cur.firstEnabledDate ? cur : { ...cur, firstEnabledDate: today }));
    }
  }, [settings.enabled, settings.firstEnabledDate, updateSeasonal]);

  const box = useSeasonalLayout(enabled, companionSize);

  const locale = typeof navigator !== "undefined" ? navigator.language : undefined;
  const resolved = useMemo(
    () => resolveActiveScene({ now, settings, locale }),
    [now, settings, locale],
  );

  const effectivePaused = paused || !pageVisible;
  const interactions = useSeasonalInteractions({
    enabled: enabled && Boolean(box),
    paused: effectivePaused,
    reduced,
    visible: pageVisible,
    resolved,
    stageRef,
    companionRef,
  });

  if (!enabled || !box) return null;

  const partnerCue = isCat(companionStyle)
    ? "cat"
    : isDog(companionStyle)
      ? "dog"
      : isBot(companionStyle)
        ? "bot"
        : "mai";

  const layerProps = resolvedToLayerProps(resolved);

  return createPortal(
    <div
      ref={stageRef}
      className="sm-dock-layer"
      data-narrow={box.narrow || undefined}
      style={{
        left: `${box.left}px`,
        bottom: `${box.bottom}px`,
        width: `${box.width}px`,
        height: "56px",
      }}
      aria-hidden="true"
    >
      <SeasonalSceneLayer
        {...layerProps}
        richness={settings.richness}
        stageWidth={box.width}
        reduced={reduced}
        paused={effectivePaused}
        narrow={box.narrow}
        lit={interactions.lit}
        opened={interactions.opened}
        burst={interactions.burst}
        partnerCue={partnerCue}
      />
    </div>,
    document.body,
  );
}
