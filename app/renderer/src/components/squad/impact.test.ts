import { expect, it } from "vitest";
import type { SquadTask } from "@shared/squad";
import type { SquadCall, SquadRole, SquadRun } from "@shared/squad-team";
import { revisionImpact } from "./impact";

const work: SquadTask["reusable"] = {
  roles: ["lead","maker","specialist","partner"],
  parts: { maker: "asset", specialist: "illumination", partner: "finish" },
  members: { maker: "建筑", specialist: "灯光", partner: "美术" },
};
function example() {
  const call = (role: SquadRole, id: string, step: SquadCall["step"], inputs: string[] = []): SquadCall =>
    ({ id, role, step, inputs, startedAt: 1, endedAt: 2 });
  const calls: SquadCall[] = [
    call("lead", "plan", "plan"), call("maker", "asset", "produce", ["plan"]),
    call("maker","decision","answer"), call("specialist","illumination","produce",["plan","decision"]),
    { ...call("partner","finish","produce",["plan"]), manifests: [{ id: "illumination", role: "specialist", files: [] }] },
  ];
  return [{ calls, files: [{ callId: "asset", name: "Shop.obj" }, { callId: "illumination", name: "Light.mtl" }] }] as SquadRun[];
}
it("uses explicit references and follows real dependencies transitively, leaving independent work intact", () => {
  expect(revisionImpact(work, example(), "调整 @灯光 的亮度")?.keep).toEqual(["maker"]);
  expect(revisionImpact(work, example(), "调整 LIGHT.MTL")?.redo).toEqual(["specialist","partner"]);
  expect(revisionImpact(work, example(), "Replace shop.obj")?.keep).toEqual([]);
  expect(revisionImpact(work, example(), "＠美术 调整颜色")?.keep).toEqual(["maker","specialist"]);
});
it("avoids inferring independence from missing history, an email address or ordinary prose", () => {
  expect(revisionImpact(work, [], "@美术 改颜色")).toBeUndefined();
  expect(revisionImpact(work, example(), "x@美术.test")).toBeUndefined();
  expect(revisionImpact(work, example(), "换一个美术风格")).toBeUndefined();
});
