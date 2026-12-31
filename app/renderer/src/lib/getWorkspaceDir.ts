import { useSettingsStore } from "../stores/settings-store";

/** 获取 workspace 目录路径（无项目时 fallback） */
export function getWorkspaceDir(defaultProjectDir = useSettingsStore.getState().defaultProjectDir): string {
  const base = defaultProjectDir || "~/MomentumProject";
  return `${base.replace(/\/$/, "")}/workspace`;
}
