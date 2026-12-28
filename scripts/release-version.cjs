// Read-only release planner. Never publish or alter a tag here.
const semver = require("semver");
const { execFileSync } = require("node:child_process");
function plan(mode, target, current, tags) {
  if (!["rc", "stable"].includes(mode) || !semver.valid(current)) throw Error("Invalid channel or version");
  const stable = tags.filter(t => /^v\d+\.\d+\.\d+$/.test(t) && semver.valid(t)).sort(semver.rcompare)[0];
  if (!stable) throw Error("No stable tag found");
  const rc = tags.filter(t => /^v\d+\.\d+\.\d+-rc\.[1-9]\d*$/.test(t) && semver.valid(t)).sort(semver.rcompare);
  const open = [current, ...rc].filter(t => semver.gt(t, stable)).sort(semver.rcompare)[0];
  const base = ["patch", "minor", "major"].includes(target)
    ? open ? semver.valid(open).split("-")[0] : semver.inc(stable, target)
    : target;
  if (!/^\d+\.\d+\.\d+$/.test(base) || !semver.valid(base) || !semver.gt(base, stable)) throw Error("Invalid or released target");
  if (mode === "stable") return base;
  const latest = rc.find(t => t.startsWith("v" + base + "-rc."));
  const next = latest ? Number(semver.prerelease(latest)[1]) + 1 : 1;
  if (!Number.isSafeInteger(next)) throw Error("Invalid RC number");
  return base + "-rc." + next;
}
module.exports = { plan };
if (require.main === module) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim().split(/\r?\n/);
  const tags = [...git("tag", "--list", "v*"), ...git("ls-remote", "--tags", "--refs", "origin", "v*").map(x => x.split("refs/tags/")[1])];
  console.log(plan(process.argv[2], process.argv[3], require("../package.json").version, tags));
}
