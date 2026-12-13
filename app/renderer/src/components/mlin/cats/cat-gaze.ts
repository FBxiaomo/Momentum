/** SVG units; only respond to a nearby pointer, and never follow it around the whole window. */
export function catLook(x: number, y: number, box: {left:number; top:number; width:number; height:number}): [number, number] {
  if (!(box.width > 0 && box.height > 0) || !Number.isFinite(x+y)) return [0, 0];
  const dx = (x - box.left - box.width / 2) / box.width;
  const dy = (y - box.top - box.height * .42) / box.width;
  const distance = Math.hypot(dx, dy);
  if (distance < .01 || distance >= 2.7) return [0, 0];
  const reach = Math.min(1, distance / .52) * Math.min(1, (2.7 - distance) / 1.3);
  return [2.3 * dx / distance * reach, 1.6 * dy / distance * reach];
}
