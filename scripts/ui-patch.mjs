#!/usr/bin/env node
// 仅签名本地构建产物。远端写操作单独放在 ui-patch.yml 中，签名步骤不执行补丁源码。
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const feed = "refs/remotes/origin/ui-patches";
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });

/** 比对完整树，不只检查最后一次提交，重命名也需检查旧路径。 */
function checkSource(tag, source) {
  if (!/^v(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-rc\.[1-9]\d*)?$/.test(tag)
    || !/^[a-f0-9]{40}$/.test(source)) throw Error("Expected a release tag and full commit SHA");
  const base = "refs/tags/" + tag;
  git("merge-base", "--is-ancestor", base, source);
  const branches = git("for-each-ref", "--format=%(refname)", "--contains", source, "refs/remotes/origin/");
  if (!/^refs\/remotes\/origin\/(?:main$|ui-fix\/.+)/m.test(branches)) {
    throw Error("Push the source to main or a ui-fix/* branch before requesting a patch");
  }
  const baseVersion = tag.slice(1);
  if (JSON.parse(git("show", base + ":package.json")).version !== baseVersion ||
    !git("ls-tree", base, "--", "app/main/services/ui-patch-store.ts").startsWith("100644 blob ")) {
    throw Error("The release tag must match a patch-capable desktop package");
  }
  const changes = git("diff", "--name-only", "--no-renames", "-z", base, source, "--").split("\0").filter(Boolean);
  for (const file of changes) {
    if (!/^app\/renderer\/(?:src|public)\/.+\.(?:ts|tsx|js|json|css|png|svg|webp|avif|ico|gif|ttf|woff2?|txt|jpe?g)$/.test(file)
      || /\/\.|\/fonts\/sart-sans\//i.test(file)) throw Error("Non-UI change requires a full release");
  }
  if (!changes.some(file => !/\.(?:test\.tsx?|d\.ts)$/.test(file))) throw Error("No UI change");
  for (const entry of git("ls-tree", "-rz", source, "--", "app/renderer").split("\0")) {
    if (entry && !entry.startsWith("100644 blob ") && !entry.startsWith("100755 blob ")) {
      throw Error("Renderer symlinks and submodules are not allowed");
    }
  }
  return { channel: baseVersion.includes("-rc.") ? "rc" : "stable", baseVersion };
}

async function stage(tag, source, dist, output, secret) {
  const { parseUiPatchManifest, parseUiPatchEnvelope, UI_PATCH_FILE_LIMIT } = await import("../app/shared/ui-patch-manifest.ts");
  const { channel, baseVersion } = checkSource(tag, source);
  if (!secret || !process.env.UI_PATCH_PUBLIC_KEY?.trim()) throw Error("Missing UI patch signing key or public key");
  const privateKey = createPrivateKey({ key: Buffer.from(secret, "base64"), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey);
  if (publicKey.asymmetricKeyType !== "ed25519" ||
    publicKey.export({ format: "der", type: "spki" }).toString("base64") !== process.env.UI_PATCH_PUBLIC_KEY?.trim()) {
    throw Error("UI patch signing key does not match UI_PATCH_PUBLIC_KEY");
  }
  const latest = [channel, baseVersion, "latest.json"].join("/");
  let revision = 1;
  if (git("for-each-ref", "--format=%(refname)", feed).trim() === feed && git("ls-tree", feed, "--", latest)) {
    const { payload, signature } = parseUiPatchEnvelope(git("show", feed + ":" + latest));
    if (!verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64"))) {
      throw Error("Previous UI patch signature mismatch");
    }
    const previous = parseUiPatchManifest(payload);
    if (previous.channel !== channel || previous.baseVersion !== baseVersion) throw Error("Previous patch does not match base");
    revision = previous.revision + 1;
  }

  if (!fs.lstatSync(dist).isDirectory()) throw Error("Expected a renderer output directory");
  fs.mkdirSync(output);
  const blobs = path.join(output, "blobs");
  fs.mkdirSync(blobs);
  const files = [];
  const seen = new Set();
  for (const name of fs.readdirSync(dist, { recursive: true }).sort()) {
    const file = path.join(dist, name);
    const info = fs.lstatSync(file);
    if (info.isDirectory()) continue;
    if (!info.isFile() || info.size > UI_PATCH_FILE_LIMIT) throw Error("Invalid renderer asset or size");
    const bytes = fs.readFileSync(file);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    files.push({ path: name.split(path.sep).join("/"), size: bytes.length, sha256 });
    if (!seen.has(sha256)) fs.writeFileSync(path.join(blobs, sha256), bytes, { flag: "wx" });
    seen.add(sha256);
  }
  const payload = JSON.stringify({ schema: 1, channel, baseVersion, revision, files });
  parseUiPatchManifest(payload);
  const signature = sign(null, Buffer.from(payload), privateKey).toString("base64");
  const envelope = JSON.stringify({ payload, signature });
  parseUiPatchEnvelope(envelope);
  const manifest = path.join(output, latest);
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, envelope, { flag: "wx" });
  console.log("Staged", channel, baseVersion, "patch", revision, "with", seen.size, "unique UI assets");
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, ...args] = process.argv.slice(2);
  const secret = process.env.UI_PATCH_PRIVATE_KEY;
  delete process.env.UI_PATCH_PRIVATE_KEY;
  if (command === "check" && args.length === 2) checkSource(...args);
  else if (command === "stage" && args.length === 4) await stage(...args, secret);
  else throw Error("Expected check <base-tag> <source-sha> or stage <base-tag> <source-sha> <dist> <output>");
}
