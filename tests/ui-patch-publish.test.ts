import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";
import { parseUiPatchEnvelope, parseUiPatchManifest } from "../app/shared/ui-patch-manifest";
import { setup } from "../scripts/setup-ui-patch-signing.mjs";

const cli = resolve(import.meta.dirname, "../scripts/ui-patch.mjs");
const tag = "v1.2.3-rc.1";
let dir: string;
const env = { ...process.env, GIT_AUTHOR_NAME: "UI", GIT_COMMITTER_NAME: "UI",
  GIT_AUTHOR_EMAIL: "ui@example.test", GIT_COMMITTER_EMAIL: "ui@example.test" };
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
function write(file: string, value: string) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), value);
}
function commit(file: string, text: string, extra: string[] = []) {
  write(file, text);
  git("add", "--", file, ...extra);
  git("commit", "--no-gpg-sign", "-qm", "fixture");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return git("rev-parse", "HEAD");
}
function run(args: string[], keys: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--experimental-strip-types", cli, ...args], {
    cwd: dir, env: { ...env, ...keys }, encoding: "utf8",
  });
}
function sourceFor(baseTag = tag) {
  write("package.json", JSON.stringify({ version: baseTag.slice(1) }));
  commit("app/main/services/ui-patch-store.ts", "export {};", ["package.json"]);
  git("update-ref", "refs/tags/" + baseTag, "HEAD");
  return commit("app/renderer/src/App.tsx", "export const title = 'ok';");
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "momentum-ui-patch-"));
  git("init", "-q");
  git("config", "core.autocrlf", "false");
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));

function ephemeralKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    UI_PATCH_PRIVATE_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    UI_PATCH_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

it("只向受限环境的标准输入传入签名密钥，不替换已有配置", () => {
  let published = "", derived = "", branch = "other";
  const fake = (args: string[], input?: string) => {
    if (args[0] === "secret") {
      expect(args).toEqual(["secret", "set", "UI_PATCH_PRIVATE_KEY", "--repo", "FBxiaomo/Momentum", "--env", "ui-patch-signing"]);
      const key = createPrivateKey({ key: Buffer.from(input!, "base64"), format: "der", type: "pkcs8" });
      derived = createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
      return "";
    }
    if (args[1] === "--paginate") {
      if (args[2].endsWith("/ui-patch-signing/secrets") && derived) return "UI_PATCH_PRIVATE_KEY";
      if (args[2].endsWith("/actions/variables") && published) return "UI_PATCH_PUBLIC_KEY";
      return "";
    }
    if (args[1] === "--method") {
      if (args[3].endsWith("/actions/variables")) published = JSON.parse(input!).value;
      return "";
    }
    if (args[1].endsWith("/UI_PATCH_PUBLIC_KEY")) return JSON.stringify({ value: published });
    if (args[1].endsWith("/deployment-branch-policies")) {
      return JSON.stringify({ total_count: 1, branch_policies: [{ name: branch, type: "branch" }] });
    }
    if (args[1].endsWith("/ui-patch-signing")) return JSON.stringify({ deployment_branch_policy: { custom_branch_policies: true } });
    return JSON.stringify({ full_name: "FBxiaomo/Momentum", permissions: { admin: true }, default_branch: "main" });
  };
  expect(() => setup(fake)).toThrow(/main branch only/);
  expect(derived).toBe("");
  branch = "main";
  setup(fake);
  expect(published).toBeTruthy();
  expect(published).toBe(derived);
  expect(() => setup(fake)).toThrow(/Refusing to replace/);
  expect(readdirSync(dir)).toEqual([".git"]);
});

// Windows 需为临时仓库启动多次 Git 和 Node 进程，冷启动可能超过普通单测时限。
it.each([tag, "v1.2.3"])("桌面包 %s 对应独立频道，按哈希复用内容并验证上版签名后递增", { timeout: 90_000 }, baseTag => {
  const commitId = sourceFor(baseTag);
  const keys = ephemeralKeys();
  const command = ["stage", baseTag, commitId, "dist"];
  write("dist/index.html", "<main>Momentum</main>");
  write("dist/assets/a.js", "console.log('测试')");
  write("dist/assets/b.js", "console.log('测试')");
  const first = run([...command, "patch1"], keys);
  expect(first.stderr).not.toContain(keys.UI_PATCH_PRIVATE_KEY);
  expect(first.status, first.stderr).toBe(0);
  const channel = baseTag === tag ? "rc" : "stable";
  const latest = channel + "/" + baseTag.slice(1) + "/latest.json";
  function manifest(dirName: string) {
    const raw = readFileSync(join(dir, dirName, latest), "utf8");
    const { payload, signature } = parseUiPatchEnvelope(raw);
    const publicKeyObject = createPublicKey({ format: "der", type: "spki", key: Buffer.from(keys.UI_PATCH_PUBLIC_KEY, "base64") });
    expect(verify(null, Buffer.from(payload), publicKeyObject, Buffer.from(signature, "base64"))).toBe(true);
    const data = parseUiPatchManifest(payload);
    expect([data.channel, data.baseVersion]).toEqual([channel, baseTag.slice(1)]);
    expect(data.files).toHaveLength(3);
    expect(new Set(data.files.map(f => f.sha256)).size).toBe(2);
    expect(readdirSync(join(dir, dirName, "blobs"))).toHaveLength(2);
    for (const file of data.files) {
      const bytes = readFileSync(join(dir, dirName, "blobs", file.sha256));
      expect(bytes.length).toBe(file.size);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
    }
    return { raw, revision: data.revision };
  }
  const { raw, revision } = manifest("patch1");
  expect(revision).toBe(1);
  commit(latest, raw);
  git("update-ref", "refs/remotes/origin/ui-patches", "HEAD");
  expect(run([...command, "patch2"], keys).status).toBe(0);
  expect(manifest("patch2").revision).toBe(2);
  commit(latest, raw.replace("index.html", "other.html"));
  git("update-ref", "refs/remotes/origin/ui-patches", "HEAD");
  expect(run([...command, "patch3"], keys).stderr).toContain("signature mismatch");
});

it("拒绝旧基线、未推送的来源、夹带宿主变动的提交和构建配置", { timeout: 60_000 }, () => {
  const old = commit("package.json", JSON.stringify({ version: "1.0.0" }));
  git("update-ref", "refs/tags/v1.0.0", old);
  const ui = sourceFor();
  expect(run(["check", "v1.0.0", ui]).stderr).toContain("patch-capable");
  git("update-ref", "refs/remotes/origin/main", old);
  expect(run(["check", tag, ui]).stderr).toContain("Push the source");
  git("update-ref", "refs/remotes/origin/ui-fix/doc", ui);
  expect(run(["check", tag, ui]).status).toBe(0);
  const config = commit("app/renderer/vite.config.ts", "export default {}");
  expect(run(["check", tag, config]).stderr).toContain("full release");
  commit("app/main/index.ts", "export {}");
  const mixed = commit("app/renderer/src/style.css", ".ok {}");
  expect(run(["check", tag, mixed]).stderr).toContain("full release");
});

it("拒绝错误的签名密钥和私有字体", { timeout: 60_000 }, () => {
  const source = sourceFor();
  const keys = ephemeralKeys();
  const command = ["stage", tag, source, "dist", "stage"];
  const other = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");
  expect(run(command, { ...keys, UI_PATCH_PUBLIC_KEY: other }).stderr).toContain("does not match");
  write("dist/index.html", "<main>UI</main>");
  write("dist/fonts/sart-sans/private.ttf", "private");
  expect(run(command, keys).stderr).toContain("Invalid UI patch file");
});

it("发布任务仅手动执行，构建步骤无签名权，只有最终提交写入独立分支", () => {
  const workflow = parse(readFileSync(resolve(import.meta.dirname, "../.github/workflows/ui-patch.yml"), "utf8"));
  expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
  expect(workflow.permissions.contents).toBe("read");
  expect(workflow.jobs.build.if).toContain("refs/heads/main");
  expect(JSON.stringify(workflow.jobs.build)).not.toContain("secrets.");
  expect(workflow.jobs.publish.needs).toBe("build");
  expect(workflow.jobs.publish.environment).toBe("ui-patch-signing");
  const steps = workflow.jobs.publish.steps;
  expect(steps.filter((s: { env?: Record<string, string> }) => s.env?.UI_PATCH_PRIVATE_KEY)).toHaveLength(1);
  expect(steps.at(-1).run).toContain('git push origin "$commit:refs/heads/ui-patches"');
  expect(JSON.stringify(steps)).not.toMatch(/--force|gh release|npm ci|git tag/);
});
