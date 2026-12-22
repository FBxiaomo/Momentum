const { build } = require("../package.json");

const skillNames = [
  "code-review", "creation-guide", "creation-flow-intent", "creation-flow-features",
  "creation-flow-prototype", "creation-flow-techspec", "creation-flow-cost", "dev-docs", "momentum-guide", "ponytail",
  "ponytail-audit", "ponytail-review", "project-run", "software-health",
  "untrusted-source-check",
];

const arch = process.argv.includes("--arm64") ? "arm64" : process.argv.includes("--x64") ? "x64" : process.arch;
const otherArch = arch === "arm64" ? "x64" : "arm64";
const sandboxVendor = "node_modules/@anthropic-ai/sandbox-runtime/vendor";
const platform = process.argv.includes("--win") ? "win32" : process.argv.includes("--mac") ? "darwin"
  : process.argv.includes("--linux") ? "linux" : process.platform;
const sandboxFilters = [
  `!${sandboxVendor}/{seccomp,srt-win}/${otherArch}/**`,
  ...(platform === "linux" ? [] : [`!${sandboxVendor}/seccomp/**`]),
  ...(platform === "win32" ? [] : [`!${sandboxVendor}/srt-win/**`]),
];

module.exports = {
  ...build,
  appId: "com.momentum.lite",
  productName: "Momentum Lite",
  executableName: "momentum-lite",
  extraMetadata: { name: "momentum-lite" },
  directories: { ...build.directories, output: "dist-electron-lite" },
  files: [
    ...build.files,
    "!app/main/dist/chat-diagram-worker.cjs",
    ...sandboxFilters,
    "!node_modules/{exceljs,mammoth,pdf-parse,@napi-rs/canvas*,pdfjs-dist}/**",
  ],
  asarUnpack: build.asarUnpack.filter(file => file !== "app/main/dist/chat-diagram-worker.cjs"),
  extraResources: build.extraResources
    .filter(resource => !["em-html-editor", "em-mobile-web", "visual-design"].includes(resource.to))
    .map(resource => resource.to === "skills"
      ? { ...resource, filter: skillNames.map(name => `${name}/**/*`) } : resource),
  beforePack: null,
  win: { ...build.win, extraResources: [], artifactName: "Momentum-Lite-windows-${arch}.${ext}" },
  mac: { ...build.mac, artifactName: "Momentum-Lite-macOS-${arch}.${ext}" },
  linux: { ...build.linux, artifactName: "Momentum-Lite-linux-${arch}.${ext}" },
  nsis: { ...build.nsis, uninstallDisplayName: "Momentum Lite ${version}" },
};
