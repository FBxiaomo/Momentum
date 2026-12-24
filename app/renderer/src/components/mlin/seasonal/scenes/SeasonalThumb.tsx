import { SceneProp } from "../assets/SceneProp";
import type { SceneMeta } from "../types";

/** 预览列表使用的纯静态缩略图（零动画、零定时器、极低开销）。 */
export function SeasonalThumb({ scene, year = 2026 }: { scene: SceneMeta; year?: number }): JSX.Element {
  const { leftProp, rightProp } = scene.visual;
  return (
    <span className="sm-preview-thumb" aria-hidden="true">
      {leftProp !== "none" && <SceneProp id={leftProp} size={20} year={year} />}
      {rightProp !== "none" && <SceneProp id={rightProp} size={14} year={year} />}
    </span>
  );
}
