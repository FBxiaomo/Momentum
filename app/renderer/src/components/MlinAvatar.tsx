import type { ReactNode } from "react";
import { CatVisual } from "./mlin/cats/CatVisual";
import { DEFAULT_BOT, type PetId, type PetGesture } from "./mlin/cats/cat-state";

export function MlinAvatar({ size, style = DEFAULT_BOT, companion = false, gesture, badge }: {
  size: number; style?: PetId; companion?: boolean; gesture?: PetGesture; badge?: ReactNode;
}) {
  return <span aria-hidden="true" className={companion ? "mlin-companion" : "mlin-avatar"}
    style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
    <CatVisual cat={style} size={size} gesture={gesture} still={!companion && !gesture} />
    {badge}
  </span>;
}
