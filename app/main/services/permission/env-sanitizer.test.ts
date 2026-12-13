import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectSanitizedCredentialNames,
  isCredentialEnvName,
  isProviderCredentialEnvName,
  sanitizeInheritedEnvironment,
  stripUnsafeExecutionEnv,
} from "./env-sanitizer";
import { createExecutionContext } from "./execution-context";
import { cleanEnv } from "../provisioning/probe";

describe("子进程凭据环境变量清洗（Credential Isolation）", () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of tempRoots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  function makeWorkspaceFixture(): { workspace: string; runtimes: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-cred-iso-"));
    tempRoots.push(root);
    const workspace = path.join(root, "workspace");
    const runtimes = path.join(root, "runtimes");
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(runtimes, { recursive: true, mode: 0o700 });
    return { workspace, runtimes };
  }

  it("provider 档精确剥离 AI 供应商密钥与 Momentum/Pi 引擎变量，但保留普通云与 CLI 凭据", () => {
    const source: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant-secret",
      openai_api_key: "sk-openai-secret",
      DEEPSEEK_API_KEY: "sk-deepseek",
      GEMINI_API_KEY: "AIza-secret",
      XIAOMI_TOKEN_PLAN_CN_API_KEY: "mimo-secret",
      TAVILY_API_KEY: "tvly-secret",
      PI_CODING_AGENT_DIR: "/home/user/.momentum/agent",
      MOMENTUM_HOME: "/home/user/.momentum",
      GH_TOKEN: "ghp_cli_token",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
      SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
      HTTP_PROXY: "http://127.0.0.1:7890",
    };

    const cleaned = sanitizeInheritedEnvironment(source, { scope: "provider" });

    expect(cleaned.ANTHROPIC_API_KEY).toBeUndefined();
    expect(cleaned.openai_api_key).toBeUndefined();
    expect(cleaned.DEEPSEEK_API_KEY).toBeUndefined();
    expect(cleaned.GEMINI_API_KEY).toBeUndefined();
    expect(cleaned.XIAOMI_TOKEN_PLAN_CN_API_KEY).toBeUndefined();
    expect(cleaned.TAVILY_API_KEY).toBeUndefined();
    expect(cleaned.PI_CODING_AGENT_DIR).toBeUndefined();
    expect(cleaned.MOMENTUM_HOME).toBeUndefined();

    expect(cleaned.GH_TOKEN).toBe("ghp_cli_token");
    expect(cleaned.AWS_SECRET_ACCESS_KEY).toBe("aws-secret");
    expect(cleaned.SSH_AUTH_SOCK).toBe("/tmp/ssh-agent.sock");
    expect(cleaned.HTTP_PROXY).toBe("http://127.0.0.1:7890");
    expect(cleaned.PATH).toBe("/usr/bin");
  });

  it("strict 档同时剥离云平台、代码托管、包仓库、通用后缀凭据与危险加载变量，且不误伤安全变量", () => {
    const source: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      PATHEXT: ".COM;.EXE;.BAT",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      SSH_AGENT_PID: "1234",
      WT_SESSION: "wt-1",
      SESSIONNAME: "Console",
      JAVA_HOME: "/opt/jdk",
      PUBLIC_KEY: "ssh-ed25519 AAAA",
      // 应被清洗的各类凭据
      OPENAI_API_KEY: "sk-1",
      AWS_ACCESS_KEY_ID: "AKIA123",
      AWS_SECRET_ACCESS_KEY: "secret",
      GOOGLE_APPLICATION_CREDENTIALS: "/creds/gcp.json",
      GITHUB_TOKEN: "ghp_123",
      GH_TOKEN: "gho_123",
      NPM_TOKEN: "npm_123",
      NPM_CONFIG_REGISTRY_AUTHTOKEN: "npm_auth",
      PYPI_API_TOKEN: "pypi-123",
      CARGO_REGISTRY_TOKEN: "cio-123",
      KUBECONFIG: "/home/u/.kube/config",
      STRIPE_SECRET_KEY: "sk_live_123",
      MY_SERVICE_API_KEY: "svc-key",
      CUSTOM_DB_PASSWORD: "db-pass",
      INTERNAL_ACCESS_TOKEN: "tok",
      MY_ORG_PAT: "pat-val",
      // 应被 stripUnsafeExecution 清洗的变量
      NODE_OPTIONS: "--require /evil.js",
      LD_PRELOAD: "/evil.so",
    };

    const cleaned = sanitizeInheritedEnvironment(source, { scope: "strict", stripUnsafeExecution: true });

    expect(cleaned.PATH).toBe("/usr/bin");
    expect(cleaned.PATHEXT).toBe(".COM;.EXE;.BAT");
    expect(cleaned.SSH_AUTH_SOCK).toBe("/tmp/agent.sock");
    expect(cleaned.SSH_AGENT_PID).toBe("1234");
    expect(cleaned.WT_SESSION).toBe("wt-1");
    expect(cleaned.SESSIONNAME).toBe("Console");
    expect(cleaned.JAVA_HOME).toBe("/opt/jdk");
    expect(cleaned.PUBLIC_KEY).toBe("ssh-ed25519 AAAA");

    for (const removed of [
      "OPENAI_API_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "GOOGLE_APPLICATION_CREDENTIALS",
      "GITHUB_TOKEN", "GH_TOKEN", "NPM_TOKEN", "NPM_CONFIG_REGISTRY_AUTHTOKEN", "PYPI_API_TOKEN",
      "CARGO_REGISTRY_TOKEN", "KUBECONFIG", "STRIPE_SECRET_KEY", "MY_SERVICE_API_KEY",
      "CUSTOM_DB_PASSWORD", "INTERNAL_ACCESS_TOKEN", "MY_ORG_PAT", "NODE_OPTIONS", "LD_PRELOAD",
    ]) {
      expect(cleaned[removed], removed).toBeUndefined();
    }

    expect(collectSanitizedCredentialNames(source, "strict")).toContain("MY_SERVICE_API_KEY");
    expect(isProviderCredentialEnvName("ANTHROPIC_AUTH_TOKEN")).toBe(true);
    expect(isCredentialEnvName("SSH_AUTH_SOCK", "strict")).toBe(false);
    expect(stripUnsafeExecutionEnv({ BASH_ENV: "/x", GITHUB_TOKEN: "keep" })).toEqual({ GITHUB_TOKEN: "keep" });
  });

  it("createExecutionContext 在 standard 档清洗宿主凭据，但保留 MCP additions 显式配置的凭据", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-host");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "aws-host-secret");
    vi.stubEnv("GITHUB_TOKEN", "ghp-host-token");
    vi.stubEnv("NODE_OPTIONS", "--require host-evil");
    const { workspace, runtimes } = makeWorkspaceFixture();

    const bashContext = createExecutionContext(workspace, "standard", {}, runtimes);
    expect(bashContext.environment.ANTHROPIC_API_KEY).toBeUndefined();
    expect(bashContext.environment.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(bashContext.environment.GITHUB_TOKEN).toBeUndefined();
    expect(bashContext.environment.NODE_OPTIONS).toBeUndefined();

    // 单个 MCP server 显式传入的 config.env（additions）应保留其自有凭据，但仍拦代码注入变量
    const mcpContext = createExecutionContext(
      workspace,
      "standard",
      { GITHUB_TOKEN: "ghp-mcp-scoped", NODE_OPTIONS: "--require mcp-evil" },
      runtimes,
    );
    expect(mcpContext.environment.GITHUB_TOKEN).toBe("ghp-mcp-scoped");
    expect(mcpContext.environment.ANTHROPIC_API_KEY).toBeUndefined();
    expect(mcpContext.environment.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(mcpContext.environment.NODE_OPTIONS).toBeUndefined();
  });

  it("createExecutionContext 在 full 档仍清洗 AI 供应商密钥，但保留用户真实 CLI 凭据", () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-openai-host");
    vi.stubEnv("DEEPSEEK_API_KEY", "sk-ds-host");
    vi.stubEnv("TAVILY_API_KEY", "tvly-host");
    vi.stubEnv("GH_TOKEN", "gho-user-cli");
    vi.stubEnv("AWS_ACCESS_KEY_ID", "AKIA-USER");
    const { workspace, runtimes } = makeWorkspaceFixture();

    const fullContext = createExecutionContext(workspace, "full", {}, runtimes);
    expect(fullContext.environment.OPENAI_API_KEY).toBeUndefined();
    expect(fullContext.environment.DEEPSEEK_API_KEY).toBeUndefined();
    expect(fullContext.environment.TAVILY_API_KEY).toBeUndefined();
    expect(fullContext.environment.GH_TOKEN).toBe("gho-user-cli");
    expect(fullContext.environment.AWS_ACCESS_KEY_ID).toBe("AKIA-USER");
  });

  it("provisioning cleanEnv 同时剥离凭据、污染变量与 NODE_ENV", () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-host");
    vi.stubEnv("NPM_TOKEN", "npm-host");
    vi.stubEnv("NODE_OPTIONS", "--max-old-space-size=4096");
    vi.stubEnv("NODE_ENV", "production");

    const env = cleanEnv();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.NPM_TOKEN).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.NODE_ENV).toBeUndefined();
  });
});
