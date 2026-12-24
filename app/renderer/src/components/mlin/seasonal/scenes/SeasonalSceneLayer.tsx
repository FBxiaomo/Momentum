import type { CSSProperties } from "react";
import type { SeasonalRichness } from "@shared/seasonal-moments";
import { SceneProp } from "../assets/SceneProp";
import { AmbientParticles } from "../effects/AmbientParticles";
import { GroundTrim } from "../effects/GroundTrim";
import type { ResolvedScene, SceneMeta } from "../types";

export interface SeasonalSceneLayerProps {
  scene: SceneMeta;
  /** 动态年份（元旦气球等） */
  year?: number;
  /** 春节分日/周年数 */
  variantDay?: number;
  /** 丰富度 */
  richness: SeasonalRichness;
  /** 舞台总宽（CSS px） */
  stageWidth: number;
  /** 舞台高度（CSS px） */
  stageHeight?: number;
  /** 是否处于减少动态模式 */
  reduced: boolean;
  /** 是否暂停（悬停、聚焦、菜单、窗口隐藏、伙伴忙碌） */
  paused: boolean;
  /** 是否窄窗降级（隐藏副物件、减少粒子） */
  narrow?: boolean;
  /** 树灯靠近点亮 */
  lit?: boolean;
  /** 礼物盒打开（稀有互动） */
  opened?: boolean;
  /** 落地/任务完成脉冲 */
  burst?: boolean;
  /** 伙伴类型微反馈样式（仅外围） */
  partnerCue?: "cat" | "dog" | "mai" | "bot" | null;
}

const BURST_DOTS: ReadonlyArray<{ bx: string; by: string }> = [
  { bx: "-16px", by: "-14px" },
  { bx: "-8px", by: "-18px" },
  { bx: "8px", by: "-17px" },
  { bx: "16px", by: "-13px" },
];

/** 依据丰富度与舞台宽度计算可安全展示的元素配额（严守留白与遮挡上限）。 */
export function computeVisualBudget(
  richness: SeasonalRichness,
  stageWidth: number,
  narrow: boolean,
  hasQuiet: boolean,
): { showLeft: boolean; showRight: boolean; showExtra: boolean; showGround: boolean; particles: number; mainSize: number; subSize: number } {
  if (stageWidth < 72) {
    return { showLeft: false, showRight: false, showExtra: false, showGround: false, particles: 0, mainSize: 0, subSize: 0 };
  }
  const compact = narrow || stageWidth < 170;
  const mainSize = compact ? 22 : Math.min(32, Math.max(24, Math.round(stageWidth * 0.14)));
  const subSize = compact ? 14 : Math.min(20, Math.max(15, Math.round(stageWidth * 0.085)));

  if (richness === "minimal") {
    return { showLeft: true, showRight: false, showExtra: false, showGround: false, particles: 0, mainSize, subSize: 0 };
  }
  const baseParticles = richness === "rich" ? 8 : hasQuiet ? 3 : 5;
  return {
    showLeft: true,
    showRight: !compact,
    showExtra: richness === "rich" && !compact && stageWidth >= 210,
    showGround: !compact || stageWidth >= 110,
    particles: compact ? Math.min(2, baseParticles) : baseParticles,
    mainSize,
    subSize,
  };
}

/** 运行态与预览态共用的核心场景渲染器。 */
export function SeasonalSceneLayer({
  scene,
  year = 2026,
  variantDay = 0,
  richness,
  stageWidth,
  stageHeight = 56,
  reduced,
  paused,
  narrow = false,
  lit = false,
  opened = false,
  burst = false,
  partnerCue = null,
}: SeasonalSceneLayerProps): JSX.Element | null {
  const { visual } = scene;
  const budget = computeVisualBudget(richness, stageWidth, narrow, Boolean(visual.quiet));
  if (!budget.showLeft && !budget.showGround) return null;

  const propOpts = { year, variantDay, lit, opened };

  return (
    <div
      className="sm-stage"
      data-scene-id={scene.id}
      data-reduced={reduced ? "true" : undefined}
      data-paused={paused ? "true" : undefined}
      data-burst={burst ? "true" : undefined}
      style={{ width: `${stageWidth}px`, height: `${stageHeight}px` }}
      aria-hidden="true"
    >
      <AmbientParticles kind={visual.particle} count={budget.particles} reduced={reduced || paused} />

      {budget.showGround && <GroundTrim kind={visual.ground} width={stageWidth} />}

      {budget.showLeft && visual.leftProp !== "none" && (
        <span className="sm-prop-slot sm-prop-left">
          <SceneProp id={visual.leftProp} size={budget.mainSize} {...propOpts} />
        </span>
      )}

      {budget.showRight && visual.rightProp !== "none" && (
        <span className="sm-prop-slot sm-prop-right">
          <SceneProp id={visual.rightProp} size={budget.subSize} {...propOpts} />
        </span>
      )}

      {budget.showExtra && visual.extraProp && visual.extraProp !== "none" && (
        <span className="sm-prop-slot sm-prop-extra">
          <SceneProp id={visual.extraProp} size={Math.max(12, budget.subSize - 2)} {...propOpts} />
        </span>
      )}

      {burst && !reduced && (
        <span className="sm-burst" aria-hidden="true">
          {BURST_DOTS.map((dot, idx) => (
            <span
              key={idx}
              className="sm-burst-dot"
              style={{
                background: visual.particle === "petal" || visual.particle === "heart" ? "#e8a5ad" : visual.particle === "leaf" ? "#d98b4e" : "#faf8f2",
                "--sm-bx": dot.bx,
                "--sm-by": dot.by,
              } as CSSProperties}
            />
          ))}
        </span>
      )}

      {partnerCue && burst && !reduced && (
        <span
          className="sm-partner-cue"
          data-active="true"
          style={{ right: "44px", top: "4px" }}
          aria-hidden="true"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            {partnerCue === "cat" && <circle cx="6" cy="6" r="2.2" fill="#e8a5ad" />}
            {partnerCue === "dog" && <circle cx="6" cy="6" r="2.2" fill="#faf8f2" stroke="#9cc5dc" strokeWidth="1" />}
            {partnerCue === "mai" && <path d="M6 1V11M1 6H11" stroke="#9cc5dc" strokeWidth="1.4" strokeLinecap="round" />}
            {partnerCue === "bot" && <path d="M6 1L7.3 4.7L11 6L7.3 7.3L6 11L4.7 7.3L1 6L4.7 4.7Z" fill="#efc05f" />}
          </svg>
        </span>
      )}
    </div>
  );
}

/** 从解析结果构建预览/运行态渲染器的辅助属性 */
export function resolvedToLayerProps(resolved: ResolvedScene): Pick<SeasonalSceneLayerProps, "scene" | "year" | "variantDay"> {
  return {
    scene: resolved.scene,
    year: resolved.localYear,
    variantDay: resolved.variantDay,
  };
}
