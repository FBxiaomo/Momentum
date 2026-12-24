import { useId } from "react";
import type { ScenePropId } from "../types";
import { renderNatureProp, type PropRenderOptions } from "./props-nature";
import { renderFestivalProp } from "./props-festival";
import { renderFunProp } from "./props-fun";

interface ScenePropProps extends PropRenderOptions {
  id: ScenePropId;
  size: number;
  className?: string;
}

/** 统一原创 SVG 物件渲染器（使用 useId 隔离实例内部 ID，纯静态无副作用）。 */
export function SceneProp({ id, size, className, ...opts }: ScenePropProps): JSX.Element | null {
  const uid = useId();
  if (id === "none") return null;
  const merged: PropRenderOptions = { ...opts, uid };
  const node = renderNatureProp(id, merged) ?? renderFestivalProp(id, merged) ?? renderFunProp(id, merged);
  if (!node) return null;
  return (
    <svg
      className={className ? `sm-prop ${className}` : "sm-prop"}
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {node}
    </svg>
  );
}
