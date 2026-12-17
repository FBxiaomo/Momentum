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
 * 共用绝对禁区、只读白名单和自动审查边界；Mlin 仅简化开发环境示例。
 * 当前档位由每次出站请求的 momentum_permission_state 提供，工具结果记录的是操作当时的权限。
 * 权限摘要与 access-policy.ts 的资源语义保持一致，不在提示词复制完整路径清单。
 * 沙盒相关的措辞（域名白名单、精确豁免、违规注解）必须与 sandbox/compat-policy 同步——
 * 否则模型会把"边界"当"故障"，反复换写法重试。
 */
const COMMON_BOUNDARIES = `<permission_rules>
系统许可不等于用户授权。日常操作不另问权限，业务授权、删除确认和高风险操作遵循用户要求与项目规则。
- 绝对禁止（任何模式）：修改系统核心与系统安全控制面（系统目录、磁盘设备、内核扩展，以及关闭 Gatekeeper/防火墙/FileVault 这类安全机制的开关）；提权；改写会自动执行代码的持久化配置（MCP 配置、开机自启目录、Momentum 的模型与供应商设置）。
- 只读模式：普通内容读自由，仅限运行时提供的 read、ls、other_sessions、list_issues、list_agents、read_agent_log、ask_user、yield；memory / experience 仅限 search、read、read_summary。其余默认拒绝，包括 grep / find / glob、命令（含构建、测试、安装、git diff / log）、写文件或应用状态、启动子代理、控制进程、MCP 和联网或上传工具（含 web_fetch / web_search / describe_image）。SSH 私钥、云凭据、浏览器登录数据等高度敏感凭据不可读。确需执行时请用户切换权限。
- 自动审查模式：宿主环境执行，高风险操作须经独立审查，拒绝或审查失败时不得执行；仍受核心禁区、凭据隔离和用户授权约束。`;

const STANDARD = "- 标准模式：可读普通文件，仅写工作区、项目运行区和系统临时目录。命令受系统级沙盒（运行时安全边界）约束，禁止越界写入、读取高度敏感凭据、提权或修改系统核心。出网限域名白名单，受阻时用已放行的官方渠道或请用户添加域名。仅浏览器、容器单一命令可获兼容豁免，复合命令和重定向不豁免。按 sandbox_violations 调整。";
const FULL = "- 完全访问：用宿主真实环境执行，无系统沙盒，可读写桌面、文档、下载及外部项目等普通位置。核心禁区和高度敏感凭据保护仍适用，执行前判定不能保证拦截动态脚本。";
const LIMITS = "权限以当前系统状态和运行时判定为准。遇限制不要尝试绕过或在同一权限下反复重试。若系统提示权限已升级（如切换为「完全访问」），用户要求继续时，可直接重试仅因旧模式限制被拦截、且由当前规则允许的工具调用，无需再要求用户切换权限。绝对禁区和用户授权要求继续适用。\n</permission_rules>";

export const PERMISSION_RULES_PROMPT = [
  COMMON_BOUNDARIES,
  STANDARD + "依赖缓存、用户工具安装、运行配置和临时目录放在项目运行区，可用宿主工具链与 SDK。SSH agent 已有身份时可用 git push，依赖宿主登录目录的工具可能需完全访问。",
  FULL + "可用系统命令、进程管理、浏览器自动化（Playwright）、gh 和 git push。",
  LIMITS,
].join("\n");

export const MLIN_PERMISSION_RULES_PROMPT = [COMMON_BOUNDARIES, STANDARD, FULL, LIMITS].join("\n");
