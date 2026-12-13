import { describe, expect, it } from "vitest";
import { catLook } from "./cat-gaze";
const box = {left:10,top:30,width:100,height:80};
const cx=60, cy=30+80*.42;
describe("Mlin's local gaze", () => {
  it("rests at center, beyond reach and before layout", () => {
    expect(catLook(cx,cy,box)).toEqual([0,0]);
    expect(catLook(cx+400,cy,box)).toEqual([0,0]);
    expect(catLook(cx,cy,{...box,width:0})).toEqual([0,0]);
  });
  it("eases in nearby, attenuates outside and never overtravels", () => {
    const x = (distance: number) => catLook(cx+distance,cy,box)[0];
    expect(x(10)).toBeGreaterThan(0);
    expect(x(10)).toBeLessThan(x(80));
    expect(x(250)).toBeLessThan(x(80));
    for(let d=-280;d<280;d+=11) {
      const [a,b]=catLook(cx+d,cy+d*.3,box);
      expect(Math.abs(a)).toBeLessThanOrEqual(2.30001);
      expect(Math.abs(b)).toBeLessThanOrEqual(1.60001);
    }
  });
  it("preserves direction across compact and expanded render sizes", () => {
    const s = {left:0,top:0,width:60,height:48};
    const [smallX,smallY]=catLook(30-18,48*.42+6,s), [largeX,largeY]=catLook(cx-30,cy+10,box);
    expect(smallX).toBeCloseTo(largeX,9);
    expect(smallY).toBeCloseTo(largeY,9);
  });
});
