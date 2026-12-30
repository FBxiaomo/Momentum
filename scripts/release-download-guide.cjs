const fs = require("node:fs");
const path = require("node:path");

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
const guide = [
  "## 下载安装",
  "",
  ...(fs.existsSync("android/release-version.txt") && fs.readFileSync("android/release-version.txt", "utf8").trim() === tag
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

fs.writeFileSync("release-notes.md", `${guide.join("\n")}\n${notes.trim()}\n`);
