import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";

const guide = path.resolve("scripts/release-download-guide.cjs");
const repo = "FBxiaomo/Momentum";
const sha = "a".repeat(40);
const digest = (text: string) => "sha256:" + createHash("sha256").update(text).digest("hex");
const apk = { size: 10, digest: digest("signed-apk"), state: "uploaded" };
let cwd: string;
beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), "g07-review-")); });
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

function fixture(rc: boolean, joint: boolean) {
  const version = rc ? "1.10.0-rc.3" : "1.10.0";
  const tag = "v" + version;
  const prefix = rc ? "rc" : "latest";
  const directory = path.join(cwd, "dist-electron");
  fs.mkdirSync(directory);
  fs.mkdirSync(path.join(cwd, "android"));
  fs.writeFileSync(path.join(cwd, "android/release-version.txt"), joint ? tag + "\n" : "v1.10.0-rc.1");
  const assets: { name: string; state: string; size: number; digest: string }[] = [];
  function asset(name: string, data = name) {
    fs.writeFileSync(path.join(directory, name), data);
    assets.push({ name, state: "uploaded", size: Buffer.byteLength(data), digest: digest(data) });
  }
  for (const arch of ["x64", "arm64"]) {
    for (const ext of ["exe", "zip", "exe.blockmap"]) asset("Momentum-windows-" + arch + "." + ext);
    for (const ext of ["zip", "dmg", "zip.blockmap", "dmg.blockmap"]) asset("Momentum-macOS-" + arch + "." + ext);
    asset("Momentum-linux-" + arch + ".tar.gz");
    asset("Momentum-linux-" + (arch === "x64" ? "x86_64" : arch) + ".AppImage");
    asset("Momentum-linux-" + (arch === "x64" ? "amd64" : arch) + ".deb");
  }
  for (const [suffix, target] of [["", "windows-x64.exe"], ["-mac", "macOS-arm64.zip"], ["-linux", "linux-x86_64.AppImage"]]) {
    asset(prefix + suffix + ".yml", "version: " + version + "\npath: Momentum-" + target + "\n");
  }
  const env = { ...process.env, GITHUB_REF_NAME: tag, GITHUB_REPOSITORY: repo, CHANGELOG_NOTES: "本次变更。", SOURCE: sha,
    GITHUB_ACTOR: "operator", FINALIZE_RUN: "", APK_RECEIPT: "" };
  const options = { cwd, env, encoding: "utf8", stdio: "pipe" } as const;
  execFileSync(process.execPath, [guide], options);
  const body = fs.readFileSync(path.join(cwd, "release-notes.md"), "utf8");
  expect(body.match(/\/releases\/download\//g)).toHaveLength(joint ? 15 : 14);
  const release = { id: 42, draft: true, prerelease: rc, tag_name: tag, body };
  const run = { id: 111, head_sha: sha, head_branch: tag, event: "push", status: "completed", conclusion: "success",
    path: ".github/workflows/release.yml", repository: { full_name: repo } };
  const receipt = joint ? apk.size + ":" + apk.digest.slice(7) : "";
  const approval = { state: "approved", user: { login: "reviewer" }, environments: [{ name: "release-approval" }],
    comment: ["publish", tag, sha, "111", "42", receipt].filter(Boolean).join(" ") };
  const snapshot = { release, assets, run, approvals: [approval], latest: "v1.8.0" };
  const android = { name: "Momentum-" + version + ".apk", ...apk };
  function check(mode = "--review") {
    return JSON.parse(execFileSync(process.execPath, [guide, mode], { ...options, input: JSON.stringify(snapshot) }));
  }
  function authorize() {
    env.FINALIZE_RUN = "111";
    env.APK_RECEIPT = receipt;
  }
  return { snapshot, authorize, android, check, approval };
}

it("桌面 RC 自动预发布，拒绝意外 APK、同名冲突和公开版重跑", () => {
  const { snapshot, android, check } = fixture(true, false);
  expect(check()).toEqual({ decision: "prerelease", missing: [] });
  snapshot.assets.push(android);
  expect(() => check()).toThrow(/Unexpected/);
  snapshot.assets.pop();
  snapshot.assets.push(snapshot.assets[0]);
  expect(() => check("--preflight")).toThrow(/Duplicate/);
  snapshot.assets.pop();
  snapshot.release.draft = false;
  expect(() => check("--preflight")).toThrow(/draft/);
});

it.each([true, false])("联合发布 rc=%s 等待独立 APK 复核，缺失、错包和伪摘要均拒绝", rc => {
  const { snapshot, android, authorize, check } = fixture(rc, true);
  expect(check().decision).toBe("draft");
  authorize();
  expect(() => check()).toThrow(/APK/);
  snapshot.assets.push({ ...android, name: "other.apk" });
  expect(() => check()).toThrow(/Unexpected/);
  snapshot.assets.pop();
  snapshot.assets.push({ ...android, digest: digest("different!") });
  expect(() => check()).toThrow(/APK/);
  snapshot.assets.pop();
  snapshot.assets.push(android);
  expect(check().decision).toBe(rc ? "prerelease" : "latest");
});

it("正式版默认草稿，未获准、来源错、同人审批、较旧版本和错误草稿均不能设 Latest", () => {
  const { snapshot, authorize, check, approval } = fixture(false, false);
  expect(check().decision).toBe("draft");
  authorize();
  expect(check().decision).toBe("latest");
  snapshot.run.head_sha = "b".repeat(40);
  expect(() => check()).toThrow(/source/);
  snapshot.run.head_sha = sha;
  snapshot.latest = "v1.11.0";
  expect(() => check()).toThrow(/Latest/);
  snapshot.latest = "v1.8.0";
  snapshot.release.id++;
  expect(() => check()).toThrow(/approval/);
  snapshot.release.id--;
  approval.user.login = "operator";
  expect(() => check()).toThrow(/approval/);
  snapshot.approvals = [];
  expect(() => check()).toThrow(/approval/);
});

it("失败重跑仅补缺，拒绝错误摘要、大小和上传中附件", () => {
  const { snapshot, check } = fixture(true, false);
  const asset = snapshot.assets.pop()!;
  expect(() => check()).toThrow(/Missing/);
  expect(check("--preflight")).toEqual({ decision: "draft", missing: [asset.name] });
  snapshot.assets.push(asset);
  expect(check().decision).toBe("prerelease");
  for (const change of [{ size: 0 }, { size: asset.size + 1 }, { digest: digest("wrong") }, { state: "starter" }]) {
    snapshot.assets[snapshot.assets.length - 1] = { ...asset, ...change };
    expect(() => check("--preflight")).toThrow(/mismatch/);
  }
});

it("来源运行失败、工作流不匹配、正文漂移和审批环境不符均停止", () => {
  const { snapshot, authorize, check, approval } = fixture(false, false);
  authorize();
  const original = { ...snapshot.run };
  for (const change of [{ conclusion: "failure" }, { path: "other.yml" }, { event: "pull_request" },
    { head_branch: "main" }, { id: 112 }, { repository: { full_name: "other/Momentum" } }]) {
    snapshot.run = { ...original, ...change };
    expect(() => check()).toThrow(/source/);
  }
  snapshot.run = original;
  approval.environments = [{ name: "github-pages" }];
  expect(() => check()).toThrow(/approval/);
  snapshot.release.body += "changed";
  expect(() => check()).toThrow(/draft/);
});

it("工作流仅从审批入口收尾，按 ID 公开并读回，禁用强制覆盖", () => {
  const yaml = fs.readFileSync(".github/workflows/release.yml", "utf8");
  const workflow = parse(yaml);
  expect(workflow.jobs.approve.environment).toBe("release-approval");
  expect(workflow.jobs.approve.if).toContain("workflow_dispatch");
  expect(workflow.jobs.publish.if).toContain("needs.approve.result == 'success'");
  expect(workflow.jobs.publish.if).toContain("!startsWith(github.ref, 'refs/heads/qa/android-apk-')");
  expect(workflow.jobs.build.if).toContain("!inputs.finalize_run");
  expect(yaml).toContain("FETCH_HEAD^{commit}");
  expect(yaml).toContain("/approvals");
  expect(yaml).toContain(".workflow_run.head_sha == $sha");
  expect(yaml).toContain('"$FINALIZER" == reviewed');
  expect(yaml).toContain("files == ($a[0] | files)");
  expect(yaml).toContain("make_latest=");
  expect(yaml).toContain("/releases/latest");
  expect(yaml).not.toMatch(/--clobber|--force|softprops\/action-gh-release/);
});
