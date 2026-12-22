import fs from "node:fs";
import path from "node:path";
import { emHome } from "../utils/paths";
import runtime from "../../shared/windows-runtime.json";
import toolchain from "../../shared/windows-toolchain.json";
import mxc from "../../../resources/windows-mxc/package.json";

export const LITE_WINDOWS_REVISION = [runtime.version, toolchain.node.version, mxc.dependencies["@microsoft/mxc-sdk"], mxc.dependencies.koffi].join("_");
export const LITE_WINDOWS_REQUIRED = [
  "windows-mxc/package.json",
  "windows-toolchain/node/node.exe",
  "windows-toolchain/git/cmd/git.exe",
  "windows-runtime/manifest.json",
  "windows-runtime/portable-git.7z.exe",
  "windows-runtime/7za.exe",
];
export const LITE_WINDOWS_HINT = "liteComponents.required";

export function liteWindowsRoot(): string {
  return path.join(emHome(), "runtime-tools", `lite-windows-${process.arch}`);
}

export function liteWindowsInstalled(root = liteWindowsRoot()): boolean {
  try {
    if (fs.realpathSync.native(root).toLowerCase() !== path.resolve(root).toLowerCase()) return false;
    return fs.readFileSync(path.join(root, ".ready"), "utf8") === LITE_WINDOWS_REVISION
      && LITE_WINDOWS_REQUIRED.every(file => fs.lstatSync(path.join(root, file)).isFile());
  } catch { return false; }
}
