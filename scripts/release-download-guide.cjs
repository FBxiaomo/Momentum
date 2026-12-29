const fs = require("node:fs");
const path = require("node:path");

const directory = "dist-electron";
const tag = process.env.GITHUB_REF_NAME;
const repository = process.env.GITHUB_REPOSITORY;
const notes = process.env.CHANGELOG_NOTES;
if (!/^v\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(tag ?? "") || !repository || !notes) {
  throw new Error("Missing release tag, repository, or changelog");
}

function requireAsset(name) {
  const stat = fs.statSync(path.join(directory, name), { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) throw new Error(`Missing or empty release asset: ${name}`);
}
function link(name, label) {
  requireAsset(name);
  return `[${label}](https://github.com/${repository}/releases/download/${tag}/${name})`;
}
function edition(product, system, arch) {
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
const lite = process.env.BUILD_LITE !== "false";
const guide = [
  "## 下载安装",
  "",
  "- **完整版 Momentum** 适合需要代码编辑器、网页预览和完整工具链的用户。",
  ...(lite ? ["- **轻量版 Momentum Lite** 适合用 AI 辅助编程、希望节省磁盘空间的用户。Windows 开发组件可在应用中按需安装。"] : []),
  "",
  lite ? "| 系统 | 处理器 | 完整版 | 轻量版 |" : "| 系统 | 处理器 | 完整版 |",
  lite ? "| --- | --- | --- | --- |" : "| --- | --- | --- |",
  ...rows.map(([label, system, arch, cpu]) => {
    const columns = [label, cpu, edition("Momentum", system, arch)];
    if (lite) columns.push(edition("Momentum-Lite", system, arch));
    return "| " + columns.join(" | ") + " |";
  }),
  "",
];

if (lite) {
  for (const arch of ["x64", "arm64"]) requireAsset(`Momentum-Lite-component-windows-${arch}.zip`);
} else if (fs.readdirSync(directory).some(name => name.startsWith("Momentum-Lite-"))) {
  throw new Error("Unexpected Lite artifact in a full-only release");
}
const channel = tag.includes("-rc.") ? "rc" : "latest";
for (const manifest of [channel + ".yml", channel + "-linux.yml", channel + "-mac.yml"]) {
  requireAsset(manifest);
  const yaml = fs.readFileSync(path.join(directory, manifest), "utf8");
  const version = yaml.match(/^version:\s*(\S+)/m)?.[1];
  const asset = yaml.match(/^path:\s*([\w.-]+)\s*$/m)?.[1];
  if (version !== tag.slice(1) || !asset) throw new Error(`Invalid legacy update manifest: ${manifest}`);
  requireAsset(asset);
}

fs.writeFileSync("release-notes.md", `${guide.join("\n")}\n${notes.trim()}\n`);
