/**
 * 子进程环境变量凭据清洗（Credential Isolation）。
 *
 * 目标：防止主进程继承自宿主 shell / 注册表 / Momentum 自身的模型供应商密钥、OAuth 令牌、
 * 云与仓库凭据在启动 bash、PowerShell、MCP、依赖安装、git clone、环境探测或运行面板子进程时
 * 被隐式透传给不可信代码。
 *
 * 两档隔离口径：
 * - `provider`：剥离 AI 模型供应商密钥与 Momentum / Pi 引擎内部变量（所有子进程一律生效，含完全访问与运行面板）。
 * - `strict`：在 `provider` 基础上，额外剥离云平台、代码托管、包仓库、数据库与通用敏感后缀凭据
 *   （用于标准/只读模式、MCP 默认继承、skill 克隆、环境探测与内部沙盒 worker）。
 *
 * 注意：仅清洗“隐式继承的宿主 `process.env`”；用户在单个 MCP server `config.env` 等处
 * 显式声明的 `additions` 仍只过滤代码注入类变量（`UNSAFE_INHERITED_ENV`），避免误伤显式配置的服务器凭据。
 */

export type CredentialIsolationScope = "strict" | "provider";

/** 会改变动态加载器、shell 启动或运行时行为的危险继承变量（代码注入防线） */
export const UNSAFE_INHERITED_ENV: ReadonlySet<string> = new Set([
  "BASH_ENV", "ENV", "ZDOTDIR", "PROMPT_COMMAND", "SHELLOPTS",
  "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS", "RUBYOPT", "PERL5OPT", "PYTHONSTARTUP",
  "GIT_EXEC_PATH", "GIT_SSH_COMMAND", "GIT_TEMPLATE_DIR",
  "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "ELECTRON_RUN_AS_NODE",
]);

/** 明确安全的常规运行环境变量白名单：不受通用敏感正则误伤（例如 SSH_AUTH_SOCK、PATHEXT、WT_SESSION） */
const SAFE_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  "SSH_AUTH_SOCK", "SSH_AGENT_PID", "GPG_AGENT_INFO",
  "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS",
  "XDG_SESSION_TYPE", "XDG_SESSION_ID", "XDG_SESSION_CLASS", "XDG_SESSION_DESKTOP",
  "TERM_SESSION_ID", "WT_SESSION", "SESSIONNAME", "SESSION_MANAGER",
  "PATH", "PATHEXT", "COLORTERM", "FORCE_COLOR", "NO_COLOR", "CI", "TZ",
  "LANG", "LC_ALL", "LC_CTYPE", "TERM", "SHELL",
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR",
  "COMSPEC", "SYSTEMROOT", "WINDIR", "PROGRAMFILES", "PROGRAMFILES(X86)",
  "COMMONPROGRAMFILES", "PUBLIC", "HOMEDRIVE", "HOMEPATH",
  "USER", "USERNAME", "LOGNAME", "HOSTNAME", "COMPUTERNAME",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
]);

/** AI 供应商密钥与 Momentum / Pi 引擎内部变量（provider 与 strict 两档一律从继承环境剥离） */
const PROVIDER_CREDENTIAL_ENV_NAMES: ReadonlySet<string> = new Set([
  // Anthropic / OpenAI / Codex / Azure OpenAI
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "OPENAI_API_KEY", "OPENAI_ADMIN_KEY", "AZURE_OPENAI_API_KEY", "CODEX_API_KEY",
  // Google / DeepSeek / OpenRouter / xAI / 主流模型供应商（对齐 @earendil-works/pi-ai env-api-keys）
  "DEEPSEEK_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_CLOUD_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENROUTER_API_KEY", "XAI_API_KEY", "GROQ_API_KEY", "CEREBRAS_API_KEY", "MISTRAL_API_KEY",
  "TOGETHER_API_KEY", "FIREWORKS_API_KEY", "NVIDIA_API_KEY", "BASETEN_API_KEY", "META_API_KEY",
  "AI_GATEWAY_API_KEY", "CLOUDFLARE_API_KEY", "TYPESAFE_API_KEY", "RADIUS_API_KEY", "ANT_LING_API_KEY",
  // 国内及多平台模型预设
  "KIMI_API_KEY", "MOONSHOT_API_KEY", "MINIMAX_API_KEY", "MINIMAX_CN_API_KEY",
  "ZAI_API_KEY", "ZAI_CODING_CN_API_KEY", "OPENCODE_API_KEY", "DASHSCOPE_API_KEY",
  "QWEN_TOKEN_PLAN_API_KEY", "QWEN_TOKEN_PLAN_CN_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_API_KEY", "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY", "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
  "XIAOMI_API_KEY", "XIAOMI_TOKEN_PLAN_CN_API_KEY", "XIAOMI_TOKEN_PLAN_AMS_API_KEY", "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  "MIMO_API_KEY",
  // Copilot / HuggingFace / 联网搜索
  "COPILOT_GITHUB_TOKEN", "HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "TAVILY_API_KEY",
  // Momentum / Pi 引擎内部凭据定位变量
  "PI_CODING_AGENT_DIR", "PI_OAUTH_CALLBACK_HOST", "MOMENTUM_HOME",
]);

const PROVIDER_CREDENTIAL_ENV_PATTERN =
  /^(?:ANTHROPIC|OPENAI|DEEPSEEK|GEMINI|OPENROUTER|XAI|XIAOMI|MIMO|KIMI|MOONSHOT|MINIMAX|ZAI|QWEN_TOKEN_PLAN|TAVILY|OPENCODE|DASHSCOPE)_(?:[A-Z0-9_]+_)?(?:API_KEY|AUTH_TOKEN|OAUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|SECRET_KEY|TOKEN|KEY)$/;

/** 云服务、代码托管、包仓库与常见敏感凭据（strict 档额外剥离） */
const STRICT_CREDENTIAL_ENV_NAMES: ReadonlySet<string> = new Set([
  // AWS / GCP / Azure / 国内云
  "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_SECURITY_TOKEN",
  "AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_SHARED_CREDENTIALS_FILE",
  "GOOGLE_APPLICATION_CREDENTIALS", "CLOUDSDK_AUTH_ACCESS_TOKEN",
  "AZURE_CLIENT_SECRET", "AZURE_STORAGE_KEY", "AZURE_STORAGE_SAS_TOKEN", "AZURE_STORAGE_CONNECTION_STRING",
  "ALIBABA_CLOUD_ACCESS_KEY_ID", "ALIBABA_CLOUD_ACCESS_KEY_SECRET", "ALICLOUD_ACCESS_KEY", "ALICLOUD_SECRET_KEY",
  "TENCENTCLOUD_SECRET_ID", "TENCENTCLOUD_SECRET_KEY",
  "CLOUDFLARE_API_TOKEN", "CF_API_TOKEN", "CF_API_KEY", "DIGITALOCEAN_ACCESS_TOKEN", "DO_API_TOKEN",
  "VERCEL_TOKEN", "NETLIFY_AUTH_TOKEN", "FLY_API_TOKEN", "HEROKU_API_KEY", "RAILWAY_TOKEN",
  "RENDER_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ACCESS_TOKEN", "FIREBASE_TOKEN",
  // Git / 代码托管
  "GITHUB_TOKEN", "GH_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN",
  "GITLAB_TOKEN", "GITLAB_PRIVATE_TOKEN", "GL_TOKEN", "BITBUCKET_TOKEN", "BITBUCKET_APP_PASSWORD",
  // 包管理器与容器 / 集群
  "NPM_TOKEN", "NODE_AUTH_TOKEN", "YARN_NPM_AUTH_TOKEN", "PNPM_AUTH_TOKEN",
  "PYPI_API_TOKEN", "TWINE_PASSWORD", "CARGO_REGISTRY_TOKEN", "NUGET_API_KEY",
  "GEM_HOST_API_KEY", "COMPOSER_AUTH",
  "DOCKER_PASSWORD", "DOCKER_AUTH_CONFIG", "KUBECONFIG",
  // 常见第三方服务
  "SLACK_TOKEN", "SLACK_BOT_TOKEN", "DISCORD_TOKEN", "TELEGRAM_BOT_TOKEN",
  "STRIPE_SECRET_KEY", "STRIPE_API_KEY", "TWILIO_AUTH_TOKEN", "SENDGRID_API_KEY",
  "SENTRY_AUTH_TOKEN", "DATADOG_API_KEY", "DD_API_KEY", "DD_APP_KEY",
]);

const STRICT_CREDENTIAL_ENV_PATTERNS: readonly RegExp[] = [
  /(?:^|_)(?:API_KEY|API_SECRET|API_TOKEN|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|BEARER_TOKEN|OAUTH_TOKEN|ID_TOKEN|SECRET_KEY|ACCESS_KEY_SECRET|CLIENT_SECRET|PRIVATE_KEY|SIGNING_KEY|ENCRYPTION_KEY|MASTER_KEY|SESSION_SECRET|WEBHOOK_SECRET|APP_SECRET|JWT_SECRET|DB_PASSWORD|DATABASE_PASSWORD|PGPASSWORD|MYSQL_PWD|REDIS_PASSWORD|PASSWD|PASSWORD|CREDENTIAL|CREDENTIALS|PAT)$/,
  /^NPM_CONFIG_.*_AUTHTOKEN$/,
  /^CARGO_REGISTRIES_.*_TOKEN$/,
];

export function isUnsafeExecutionEnvName(name: string): boolean {
  return UNSAFE_INHERITED_ENV.has(name.toUpperCase());
}

export function isProviderCredentialEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  if (SAFE_ENV_ALLOWLIST.has(upper)) return false;
  return PROVIDER_CREDENTIAL_ENV_NAMES.has(upper) || PROVIDER_CREDENTIAL_ENV_PATTERN.test(upper);
}

export function isCredentialEnvName(name: string, scope: CredentialIsolationScope = "strict"): boolean {
  const upper = name.toUpperCase();
  if (SAFE_ENV_ALLOWLIST.has(upper)) return false;
  if (isProviderCredentialEnvName(upper)) return true;
  if (scope === "provider") return false;
  if (STRICT_CREDENTIAL_ENV_NAMES.has(upper)) return true;
  return STRICT_CREDENTIAL_ENV_PATTERNS.some((pattern) => pattern.test(upper));
}

/** Keep lookup order and collapse Windows PATH entries that differ only in case. */
export function mergeWindowsPath(...paths: (string | undefined)[]): string {
  const seen = new Set<string>();
  return paths.flatMap(value => value?.split(";") ?? []).filter(directory => {
    const key = directory.toLowerCase();
    if (!directory || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join(";");
}

/** Windows treats these keys as aliases, even when the copied JS object does not. */
export function normalizeWindowsPath(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...environment };
  const aliases: string[] = [];
  for (const [name, value] of Object.entries(result)) {
    if (name === "PATH" || name.toUpperCase() !== "PATH") continue;
    if (value !== undefined) aliases.push(value);
    delete result[name];
  }
  if (result.PATH !== undefined || aliases.length > 0) {
    result.PATH = mergeWindowsPath(result.PATH, ...aliases);
  }
  return result;
}

/** 仅剔除会改变程序加载/执行路径的危险环境变量（保留显式配置的业务/MCP 凭据） */
export function stripUnsafeExecutionEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && !isUnsafeExecutionEnvName(key)) result[key] = value;
  }
  return process.platform === "win32" ? normalizeWindowsPath(result) : result;
}

export interface SanitizeEnvironmentOptions {
  /** 凭据清洗强度：默认 strict（全部凭据）；provider 仅清洗 AI 供应商与 Momentum 内部凭据 */
  scope?: CredentialIsolationScope;
  /** 是否同时剔除 UNSAFE_INHERITED_ENV（如 NODE_OPTIONS / LD_PRELOAD / BASH_ENV），默认 false */
  stripUnsafeExecution?: boolean;
  /** 额外需要剔除的变量名（大小写不敏感） */
  extraDeny?: readonly string[];
}

/** 清洗隐式继承的宿主环境变量，防止凭据（及可选的危险加载变量）泄露给子进程 */
export function sanitizeInheritedEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  opts: SanitizeEnvironmentOptions = {},
): NodeJS.ProcessEnv {
  const scope = opts.scope ?? "strict";
  const stripUnsafe = opts.stripUnsafeExecution ?? false;
  const extra = opts.extraDeny?.length ? new Set(opts.extraDeny.map((name) => name.toUpperCase())) : undefined;
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (extra?.has(upper)) continue;
    if (stripUnsafe && UNSAFE_INHERITED_ENV.has(upper)) continue;
    if (isCredentialEnvName(upper, scope)) continue;
    result[key] = value;
  }
  return process.platform === "win32" ? normalizeWindowsPath(result) : result;
}

/** 诊断辅助：返回会被清洗掉的凭据变量名（只返回键名，绝不暴露值） */
export function collectSanitizedCredentialNames(
  source: NodeJS.ProcessEnv = process.env,
  scope: CredentialIsolationScope = "strict",
): string[] {
  return Object.entries(source)
    .filter(([key, value]) => value !== undefined && isCredentialEnvName(key, scope))
    .map(([key]) => key)
    .sort();
}
