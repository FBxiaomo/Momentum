import {describe,expect,it} from "vitest";
import {mlinReleaseProgress,planMlinRelease,type PointerSample} from "./mlin-launcher-inertia";

const p=(x:number,y:number,t:number):PointerSample=>({x,y,t});
const distance=(run:NonNullable<ReturnType<typeof planMlinRelease>>)=>Math.hypot(run.dx,run.dy);
describe("floating Mlin release",()=>{
  it("glides in the final direction without privileging either axis",()=>{
    const east=planMlinRelease([p(0,0,0),p(12,0,16)],p(24,0,32))!;
    const diagonal=planMlinRelease([p(0,0,0),p(12/Math.SQRT2,-12/Math.SQRT2,16)],p(24/Math.SQRT2,-24/Math.SQRT2,32))!;
    expect(east.dx).toBeGreaterThan(1);expect(east.dy).toBe(0);
    expect(diagonal.dx).toBeCloseTo(-diagonal.dy);expect(distance(diagonal)).toBeCloseTo(distance(east));expect(diagonal.durationMs).toBe(east.durationMs);
  });
  it("bounds even very fast flicks radially and keeps duration short",()=>{
    const run=planMlinRelease([p(0,0,0)],p(50000,50000,10))!;
    expect(distance(run)).toBeLessThanOrEqual(44.0000001);expect(run.durationMs).toBeLessThanOrEqual(150);
  });
  it("does not glide on stationary, tiny, slow or stale input",()=>{
    for(const [a,b] of [[p(0,0,0),p(0,0,20)],[p(0,0,0),p(.2,.1,10)],[p(0,0,0),p(3,0,60)],[p(0,0,0),p(80,0,200)]] as const){
      expect(planMlinRelease([a],b)).toBeNull();
    }
    expect(planMlinRelease([p(0,0,0),p(16,0,16),p(16,0,48)],p(16,0,80))).toBeNull();
  });
  it("fades with a brief stop and follows a last-moment reversal",()=>{
    const a=[p(0,0,0),p(16,0,16),p(32,0,32)];
    expect(distance(planMlinRelease(a,p(32,0,50))!)).toBeLessThan(distance(planMlinRelease(a,p(32,0,32))!));
    expect(planMlinRelease(a,p(22,0,44))!.dx).toBeLessThan(0);
  });
  it("is stable across sample rates and duplicate pointer-up timestamps",()=>{
    const a=planMlinRelease([p(0,0,0),p(10,0,10),p(20,0,20)],p(20,0,20));
    expect(a).toEqual(planMlinRelease([p(0,0,0)],p(20,0,20)));
    expect(planMlinRelease([p(0,0,8)],p(12,0,8))).toBeNull();
  });
  it("rejects malformed or backwards samples",()=>{
    expect(planMlinRelease([],p(0,0,1))).toBeNull();
    expect(planMlinRelease([p(NaN,0,0)],p(10,0,10))).toBeNull();
    expect(planMlinRelease([p(0,0,8)],p(10,0,7))).toBeNull();
    expect(planMlinRelease([p(0,0,0)],p(10,Infinity,7))).toBeNull();
  });
  it("clamps progress, never overshoots and decelerates to a flat landing",()=>{
    expect(mlinReleaseProgress(-1)).toBe(0);expect(mlinReleaseProgress(2)).toBe(1);expect(mlinReleaseProgress(NaN)).toBe(0);
    const curve=Array.from({length:101},(_,i)=>mlinReleaseProgress(i/100));
    const steps=curve.slice(1).map((n,i)=>n-(curve[i] ?? n));
    expect(steps.every(n=>n>=0)).toBe(true);expect(steps.every((n,i)=>!i || n<=(steps[i-1] ?? n)+1e-12)).toBe(true);
    expect(steps.at(-1)).toBeLessThan(.00001);expect(curve.at(-1)).toBe(1);
  });
});