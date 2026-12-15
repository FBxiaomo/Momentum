import { expect, it } from "vitest";
import { recommendedRoles, squadProfile, type SquadMetric } from "./squad-routing";
import { squadRoles, squadSpend, type SquadRole, type SquadTeam } from "./squad-team";

const budget = { tokens: 50000, usd: null };
const team: SquadTeam = { budget, members: squadRoles.map((role, index) => ({
  role, name: role, provider: role, model: role, budget, route: String(index).repeat(64),
})) };
function attempt(roles: SquadRole[], changes: Partial<SquadMetric> = {}): SquadMetric {
  const routes = roles.map(role => team.members.find(member => member.role === role)!.route);
  return { key: JSON.stringify([roles, routes]), roles, routes, members: roles, attempts: 5, passed: 4, accepted: 3, firstPass: 3,
    elapsed: 5000, failures: 1, revised: 0, interventions: 0, spend: { ...squadSpend([]), usd: 0.1 }, ...changes };
}
it("classifies a brief locally and bounds suggestions by configured members", () => {
  const simple = squadProfile("Rewrite this email");
  expect(simple).toEqual({ type: "writing", level: 1 });
  const complex = squadProfile("1. 调研场景 2. 实现跨文件接口 3. 同时设计 UI 和文案");
  expect(complex.level).toBe(5);
  expect(recommendedRoles(team, complex, []).suggested).toEqual(squadRoles);
  expect(recommendedRoles({ ...team, members: team.members.slice(0,1) }, simple, []).suggested).toEqual(["lead"]);
  expect(squadProfile("Lumière").type).toBe("general");
});
it("excludes stale bindings, undersampled, unreliable and unaccepted routes from automatic runs", () => {
  const profile = squadProfile("write");
  const a = attempt(["lead","maker"]);
  const weak = [{ attempts: 4 }, { passed: 2 }, { accepted: 1 }, { routes: ["stale"] }];
  for (const change of weak) {
    expect(recommendedRoles(team, profile, [a, attempt(["lead","partner"], change)]).auto).toBeUndefined();
  }
});
it("ranks acceptance and quality before cost, then time, with no free assumption for unknown prices", () => {
  const profile = squadProfile("write");
  const a = attempt(["lead","maker"]);
  const b = attempt(["lead","specialist"], { elapsed: 100, spend: { ...squadSpend([]), unknown: true } });
  expect(recommendedRoles(team, profile, [b,a]).auto).toEqual(a.roles);
  expect(recommendedRoles(team, profile, [{ ...b, accepted: 4 },a]).auto).toEqual(b.roles);
  expect(recommendedRoles(team, profile, [{ ...b, spend: a.spend },a]).auto).toEqual(b.roles);
  expect(recommendedRoles(team, profile, [a,attempt(["lead"])]).alternatives).toBeUndefined();
});
