/**
 * 运行时 Dock 图标（仅 macOS）：跟随应用的实际主题（亮/暗）切换。
 * appicon-{light,dark}.png 由 scripts/gen-appicon.py 从 assets/icon.svg 生成。
 */
import path from "node:path";
import { app, nativeImage } from "electron";

type EffectiveTheme = "light" | "dark";

/** 运行时 Dock 图标绝对路径。
 *  打包后由 electron-builder 的 extraResources 输出到 asar 外的 Resources/ 根，
 *  与项目其它运行时资源（template / skills / em-html-editor）同一口径：
 *  路径基准统一是 process.resourcesPath；dev 下取项目根的 assets/。 */
function getDockIconPath(theme: EffectiveTheme): string {
  const fileName = `appicon-${theme}.png`;
  return app.isPackaged
    ? path.join(process.resourcesPath, fileName)
    : path.join(__dirname, "..", "..", "..", "assets", fileName);
}

/** 按当前生效主题切换 Dock 图标；非 macOS 平台安全跳过（app.dock 仅 macOS 存在）。
 *  注意：应用**有窗口之前**调用它不会立刻改变可见的 Dock 图标（macOS 在 JS 执行前已用 bundle 图标
 *  画好了启动阶段的 tile，首次可见重绘发生在窗口出现后）——2026-09-12 本机实测结论。 */
export function applyDockIcon(theme: EffectiveTheme): void {
  if (process.platform !== "darwin" || !app.dock) return;
  const iconPath = getDockIconPath(theme);
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    // 图标文件缺失/损坏只影响 Dock 展示，不阻断主题切换本身——记日志后放弃本次切换
    console.error(`[appearance] Dock 图标读取失败，已跳过切换: ${iconPath}`);
    return;
  }
  app.dock.setIcon(icon);
}
