const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const directory = "dist-electron";
const tag = process.env.GITHUB_REF_NAME;
const repository = process.env.GITHUB_REPOSITORY;
const notes = process.env.CHANGELOG_NOTES;
if (!/^v\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(tag ?? "") || !repository || !notes) {
  throw new Error("Missing release tag, repository, or changelog");
}

const expected = new Set();
function requireAsset(name) {
  expected.add(name);
  const stat = fs.statSync(path.join(directory, name), { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) throw new Error(`Missing or empty release asset: ${name}`);
}
function link(name, label) {
  requireAsset(name);
  return `[${label}](https://github.com/${repository}/releases/download/${tag}/${name})`;
}
function downloads(system, arch) {
  const product = "Momentum";
  const base = `${product}-${system}-${arch}`;
  switch (system) {
    case "windows":
      return [link(`${base}.exe`, "安装包"), link(`${base}.zip`, "便携版")].join(" · ");
    case "macOS":
      return [link(`${base}.dmg`, "安装包"), link(`${base}.zip`, "ZIP")].join(" · ");
    case "linux": {
      const appImageArch = arch === "x64" ? "x86_64" : arch;
      const debArch = arch === "x64" ? "amd64" : arch;
      return [link(`${product}-linux-${appImageArch}.AppImage`, "AppImage"), link(`${product}-linux-${debArch}.deb`, "DEB"), link(`${base}.tar.gz`, "tar.gz")].join(" · ");
    }
  }
}

const rows = [
  ["Windows", "windows", "x64", "x64（Intel / AMD）"],
  ["Windows", "windows", "arm64", "ARM64"],
  ["macOS", "macOS", "arm64", "Apple 芯片"],
  ["macOS", "macOS", "x64", "Intel 芯片"],
  ["Linux", "linux", "x64", "x64（Intel / AMD）"],
  ["Linux", "linux", "arm64", "ARM64"],
];
const marker = fs.existsSync("android/release-version.txt") ? fs.readFileSync("android/release-version.txt", "utf8").trim() : "";
if (marker && !/^v\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(marker)) throw Error("Invalid Android release marker");
const joint = marker === tag;
const guide = [
  "## 下载安装",
  "",
  ...(joint
    ? [`**Android** [下载 Momentum ${tag.slice(1)} APK](https://github.com/${repository}/releases/download/${tag}/Momentum-${tag.slice(1)}.apk)`, ""]
    : []),
  "Windows 版内置 MXC 沙箱。Git 和 Node.js 优先使用本机工具，缺少时按需下载。",
  "原 Lite 用户请退出旧应用，手动下载下表中对应平台的 Momentum。确认项目和会话可用后再卸载旧版。",
  "",
  "| 系统 | 处理器 | 下载 |",
  "| --- | --- | --- |",
  ...rows.map(([label, system, arch, cpu]) => `| ${label} | ${cpu} | ${downloads(system, arch)} |`),
  "",
];

for (const arch of ["x64", "arm64"]) {
  requireAsset(`Momentum-windows-${arch}.exe.blockmap`);
  requireAsset(`Momentum-macOS-${arch}.dmg.blockmap`);
  requireAsset(`Momentum-macOS-${arch}.zip.blockmap`);
}
const channel = tag.includes("-rc.") ? "rc" : "latest";
for (const [manifest, target] of [
  [channel + ".yml", /^Momentum-windows-x64\.exe$/],
  [channel + "-linux.yml", /^Momentum-linux-(?:x86_64\.AppImage|amd64\.deb|x64\.tar\.gz)$/],
  [channel + "-mac.yml", /^Momentum-macOS-arm64\.(?:zip|dmg)$/],
]) {
  requireAsset(manifest);
  const yaml = fs.readFileSync(path.join(directory, manifest), "utf8");
  const version = yaml.match(/^version:\s*(\S+)/m)?.[1];
  const asset = yaml.match(/^path:\s*([\w.-]+)\s*$/m)?.[1];
  if (version !== tag.slice(1) || !asset || !expected.has(asset) || !target.test(asset)) {
    throw new Error(`Invalid legacy update manifest: ${manifest}`);
  }
  requireAsset(asset);
}
for (const file of fs.readdirSync(directory)) {
  if (!expected.has(file)) throw new Error(`Unexpected release asset: ${file}`);
}

const body = `${guide.join("\n")}\n${notes.trim()}\n`;
fs.writeFileSync("release-notes.md", body);

// 只核对快照并输出决策。脚本不持有发布权限，也不修改远端。
async function review({ release, assets, run, approvals, latest }, preflight) {
  const rc = channel === "rc";
  const { SOURCE: source, FINALIZE_RUN: runId, APK_RECEIPT: receipt } = process.env;
  if (!Number.isSafeInteger(release?.id) || release.id <= 0 || release.tag_name !== tag || release.draft !== true ||
      release.prerelease !== rc || release.body?.replace(/\r\n/g, "\n").trim() !== body.trim() || !Array.isArray(assets)) {
    throw Error("Expected the matching unpublished draft and release notes");
  }
  const apkName = "Momentum-" + tag.slice(1) + ".apk";
  const seen = new Set();
  let apk;
  for (const asset of assets) {
    const { name, state, size, digest } = asset;
    if (seen.has(name)) throw Error("Duplicate asset: " + name);
    seen.add(name);
    if (state !== "uploaded" || !Number.isSafeInteger(size) || size <= 0 || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
      throw Error("Asset metadata mismatch: " + name);
    }
    if (joint && name === apkName) {
      if (size > 96 * 1024 * 1024) throw Error("APK exceeds client limit");
      apk = size + ":" + digest.slice(7);
      continue;
    }
    if (!expected.has(name)) throw Error("Unexpected release asset: " + name);
    const file = path.join(directory, name);
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (size !== fs.statSync(file).size || digest !== "sha256:" + hash.digest("hex")) throw Error("Asset mismatch: " + name);
  }
  const missing = [...expected].filter(name => !seen.has(name));
  if (preflight) return { decision: "draft", missing };
  if (missing.length) throw Error("Missing desktop assets: " + missing.join(", "));
  if (!runId) {
    if (receipt) throw Error("Unexpected APK receipt");
    return { decision: rc && !joint ? "prerelease" : "draft", missing };
  }
  if (!/^[1-9]\d*$/.test(runId) || !/^[a-f0-9]{40}$/.test(source) || String(run?.id) !== runId ||
      run.repository?.full_name !== repository || run.path !== ".github/workflows/release.yml" ||
      !["push", "workflow_dispatch"].includes(run.event) || run.head_branch !== tag || run.head_sha !== source ||
      run.status !== "completed" || run.conclusion !== "success") throw Error("Invalid build source");
  if (joint ? !apk || apk !== receipt : !!receipt) throw Error("Missing or unverified APK receipt");
  // 审批备注绑定本次草稿、构建和独立复核的 APK。环境缺少审批规则时不能默认放行。
  const confirmation = ["publish", tag, source, runId, release.id, receipt].filter(Boolean).join(" ");
  if (!process.env.GITHUB_ACTOR || !Array.isArray(approvals) || !approvals.some(a => a.state === "approved" &&
      a.user?.login && a.user.login.toLowerCase() !== process.env.GITHUB_ACTOR.toLowerCase() &&
      a.environments?.some(e => e.name === "release-approval") && a.comment?.trim() === confirmation)) {
    throw Error("Missing independent release approval");
  }
  if (!rc) {
    if (!/^v\d+\.\d+\.\d+$/.test(latest)) throw Error("Unknown Latest");
    const previous = latest.slice(1).split(".").map(n => BigInt(n));
    const delta = tag.slice(1).split(".").map((n, i) => BigInt(n) - previous[i]).find(n => n !== 0n);
    if (!delta || delta < 0n) throw Error("Cannot replace Latest with an older or equal version");
  }
  return { decision: rc ? "prerelease" : "latest", missing };
}
if (process.argv[2]) {
  if (!["--preflight", "--review"].includes(process.argv[2])) throw Error("Unknown release review mode");
  review(JSON.parse(fs.readFileSync(0, "utf8")), process.argv[2] === "--preflight")
    .then(result => process.stdout.write(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
