/** 会话创建时注入稳定的工作区信息和权限边界。 */
import { existsSync } from "node:fs";
import path from "node:path";

/** 是否 git 仓库(检测 .git 目录) */
function isGitRepo(projectPath: string): boolean {
  try {
    return existsSync(path.join(projectPath, ".git"));
  } catch {
    return false;
  }
}

/** 平台显示名 */
function platformLabel(): string {
  if (process.platform === "darwin") return "macOS";
  if (process.platform === "win32") return "Windows";
  if (process.platform === "linux") return "Linux";
  return process.platform;
}

/**
 * # 项目环境 段 — 会话内稳定真相(工作目录/git/平台),快照式注入。
 * 借鉴 cc computeSimpleEnvInfo:只放稳定值,变化细节不在此。
 */
export function buildProjectEnvSection(projectPath: string): string {
  return [
    "\n## 项目环境",
    `- 工作目录: ${projectPath}`,
    `- 是否 Git 仓库: ${isGitRepo(projectPath) ? "是" : "否"}`,
    `- 平台: ${platformLabel()}`,
  ].join("\n");
}

// project-profile.json 由项目创建与设计服务维护，不作为常驻系统指令读取。

/**
 * 权限边界提示词段（主会话与子 Agent 共用）。
 * 只写不随档位变化的绝对禁区与通用边界；当前档位不再写进提示词，由运行时拦截和工具结果告知。
 * 权限摘要与 access-policy.ts 的资源语义保持一致，不在提示词复制完整路径清单。
 */
export const PERMISSION_RULES_PROMPT = `<permission_rules>
系统许可不等于用户授权。日常操作不另问权限，业务授权、删除确认和高风险操作遵循用户要求与项目规则。
- 绝对禁止（任何模式）：修改系统核心与系统安全控制面（系统目录、磁盘设备、内核扩展，以及关闭 Gatekeeper/防火墙/FileVault 这类安全机制的开关）；提权；改写会自动执行代码的持久化配置（MCP 配置、开机自启目录、Momentum 的模型与供应商设置）。
- 权限以运行时判定为准：被拒绝时结果已说明原因、操作和目标，按原因调整即可；高度敏感凭据（SSH 私钥、云凭据、浏览器登录数据等）的读取与外泄同样以运行时判定为准。不要尝试绕过，也不要在同一条件下反复重试。条件变化（如用户已切换权限）后可重试此前被拒的调用。绝对禁区和用户授权要求继续适用。
</permission_rules>`;
