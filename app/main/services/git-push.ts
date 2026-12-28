import { execFile } from "node:child_process";
import { isDeepStrictEqual, promisify } from "node:util";
import { stat } from "node:fs/promises";
import type { GitPushPreview } from "../../shared/git-push";
import { gitReadOnly } from "./project-history";
import { withGitMutationLock } from "./git-commit-lock";
import { reserveGitWorkspace } from "./git-workbench-reservations";
import { gitOperationInProgress } from "./git-commit";
import { sanitizeInheritedEnvironment } from "./permission/env-sanitizer";

const run = promisify(execFile);
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const MAX_COMMITS = 500;
type Reader = Awaited<ReturnType<typeof gitReadOnly>>;
type Check = () => Promise<void>;
type Transport = typeof transport;

async function branchInfo(read: Reader) {
  const ref = (await read("symbolic-ref", "-q", "HEAD").catch(() => "")).trimEnd();
  if (!ref.startsWith("refs/heads/")) throw Error("GIT_PUSH_DETACHED");
  const format = "%(refname)%09%(objectname)%09%(upstream:remotename)%09%(upstream:remoteref)%09%(upstream)%09%(push:remotename)";
  const row = (await read("for-each-ref", `--format=${format}`, ref)).split("\n").find(line => line.startsWith(ref + "\t"));
  const [, head, remote, merge, tracking, pushRemote] = row?.split("\t") ?? [];
  if (!head || !remote || !merge?.startsWith("refs/heads/") || !tracking) throw Error("GIT_PUSH_NO_UPSTREAM");
  if (!oid.test(head) || !/^[a-z0-9_][a-z0-9_.-]*$/i.test(remote) || (pushRemote && pushRemote !== remote) ||
      !tracking.startsWith(`refs/remotes/${remote}/`) || /[\p{Cc}\p{Cf}]/u.test(ref + merge)) throw Error("GIT_PUSH_UNSUPPORTED");
  return { branch: ref.slice(11), target: merge.slice(11), remote, head, tracking };
}

// Toolbar reads only local tracking refs. Never contact a remote on mount or focus.
export async function countOutgoing(root: string, git = "git"): Promise<number | null> {
  const read = await gitReadOnly(root, git);
  const { head, tracking } = await branchInfo(read);
  const n = Number(await read("rev-list", "--count", `${tracking}..${head}`));
  return Number.isSafeInteger(n) ? n : null;
}

async function getRoute(read: Reader) {
  const { branch, target, remote, head, tracking } = await branchInfo(read);
  const [fetchUrl, pushUrl, mirror, rewrites] = await Promise.all([
    read("remote", "get-url", "--all", remote), read("remote", "get-url", "--push", "--all", remote),
    read("config", "--type=bool", "--default=false", "--get", `remote.${remote}.mirror`),
    read("config", "--name-only", "--get-regexp", "^url\\..*\\.(pushinsteadof|insteadof)$").catch(e => {
      if (e.code === 1) return "";
      throw e;
    }),
  ]);
  const destination = pushUrl.replace(/\r?\n$/, "");
  // A single explicit endpoint, no embedded secrets, custom helpers or URL rewriting.
  if (pushUrl !== fetchUrl || mirror.trim() !== "false" || rewrites || /[\s\p{Cc}\p{Cf}?#%\\]/u.test(destination) ||
      !/^(?:https:\/\/[\w.-]+(?::\d+)?\/|ssh:\/\/(?:git@)?[\w.-]+(?::\d+)?\/|git@[\w.-]+:)[\w./~-]+$/i.test(destination)) {
    throw Error("GIT_PUSH_UNSUPPORTED");
  }
  const admin = (await read("rev-parse", "--absolute-git-dir")).trimEnd();
  if (await gitOperationInProgress(admin)) throw Error("GIT_PUSH_IN_PROGRESS");
  const grafts = (await read("rev-parse", "--path-format=absolute", "--git-path", "info/grafts")).trimEnd();
  if (await stat(grafts).catch(e => { if (e.code !== "ENOENT") throw e; })) throw Error("GIT_PUSH_UNSUPPORTED");
  return { branch, target, remote, head, destination, tracking };
}

async function transport(read: Reader, git: string, args: string[], sending: boolean) {
  const env = sanitizeInheritedEnvironment(process.env, { scope: "strict", stripUnsafeExecution: true });
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  Object.assign(env, { GIT_ALLOW_PROTOCOL: "ssh:https", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes", GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" });
  try {
    const child = run(git, ["--no-pager", "-c", "http.followRedirects=false", "-c", "core.fsmonitor=false", ...args], {
      cwd: read.cwd, env, windowsHide: true, timeout: sending ? 120_000 : 30_000, maxBuffer: 1024 * 1024, encoding: "utf8",
    });
    child.child.stdin?.end();
    return (await child).stdout;
  } catch (err) {
    const { stdout, stderr } = err as { stdout?: string; stderr?: string };
    if (/authentication failed|permission denied|could not read username|host key verification failed|returned error: (401|403)/i.test(stderr ?? "")) throw Error("GIT_PUSH_AUTH");
    if (sending && /^!\t/m.test(stdout ?? "")) throw Error("GIT_PUSH_REJECTED");
    throw Error(sending ? "GIT_PUSH_UNKNOWN" : "GIT_PUSH_REMOTE");
  }
}

async function inspect(read: Reader, git: string, check: Check, expected?: GitPushPreview, network: Transport = transport): Promise<GitPushPreview> {
  const { tracking: _tracking, ...route } = await getRoute(read);
  if (expected && (expected.destination !== route.destination || expected.remote !== route.remote || expected.branch !== route.branch ||
      expected.head !== route.head || expected.target !== route.target)) throw Error("GIT_PUSH_STALE");
  await check();
  const ref = `refs/heads/${route.target}`;
  const row = await network(read, git, ["ls-remote", "--refs", "--", route.destination, ref], false);
  const [base, name] = row.trimEnd().split("\t");
  if (!row.trim()) throw Error("GIT_PUSH_TARGET_MISSING");
  if (name !== ref || !base || !oid.test(base)) throw Error("GIT_PUSH_REMOTE");
  if (expected && expected.base !== base) throw Error("GIT_PUSH_STALE");
  const preview: GitPushPreview = { ...route, base, state: "synced", commits: [] };
  if (base === route.head) return preview;
  // Do not fetch behind the user's back. An unknown remote tip cannot be safely integrated here.
  const counts = await read("--no-replace-objects", "rev-list", "--left-right", "--count", `${base}...${route.head}`).catch(() => "");
  if (!/^\d+\s+\d+$/.test(counts.trim())) throw Error("GIT_PUSH_NEEDS_FETCH");
  const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
  if (behind) return { ...preview, state: ahead ? "diverged" : "behind" };
  if (!ahead || ahead > MAX_COMMITS) throw Error("GIT_PUSH_TOO_LARGE");
  const list = await read("--no-replace-objects", "log", "--no-decorate", "--no-notes", "--format=%H%x09%s", `${base}..${route.head}`);
  const commits = list.replace(/\n$/, "").split("\n").map(line => {
    const [id, ...title] = line.split("\t");
    if (!oid.test(id)) throw Error("GIT_PUSH_UNSUPPORTED");
    return { id, subject: title.join(" ").replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 300) };
  });
  if (commits.length !== ahead) throw Error("GIT_PUSH_STALE");
  return { ...preview, commits, state: "ready" };
}

export async function previewPush(root: string, git = "git", check: Check = async () => {}, network: Transport = transport) {
  const read = await gitReadOnly(root, git);
  const result = await inspect(read, git, check, undefined, network);
  await check();
  return result;
}

export async function confirmPush(root: string, preview: GitPushPreview, git = "git", check: Check = async () => {}, network: Transport = transport) {
  if (preview?.state !== "ready") throw Error("GIT_PUSH_STALE");
  const release = reserveGitWorkspace(root, "git-only");
  try {
    await withGitMutationLock(root, async () => {
      const read = await gitReadOnly(root, git);
      const current = await inspect(read, git, check, preview, network);
      if (!isDeepStrictEqual(current, preview)) throw Error("GIT_PUSH_STALE");
      for (const name of ["pre-push", "reference-transaction"]) {
        const hook = (await read("rev-parse", "--path-format=absolute", "--git-path", `hooks/${name}`)).trimEnd();
        if (await stat(hook).catch(e => { if (e.code !== "ENOENT") throw e; })) throw Error("GIT_PUSH_UNSUPPORTED");
      }
      const route = await getRoute(read);
      if (route.head !== current.head || route.branch !== current.branch || route.remote !== current.remote ||
          route.target !== current.target || route.destination !== current.destination) throw Error("GIT_PUSH_STALE");
      await check();
      // inspect proved base is an ancestor. The lease is a compare-and-swap guard:
      // reject any changed/deleted target, including a rewind that plain push would accept.
      const ref = `refs/heads/${current.target}`;
      const previous = (await read("rev-parse", "--verify", route.tracking).catch(() => "")).trimEnd();
      const result = await network(read, git, ["-c", "push.pushOption=", "push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
        `--force-with-lease=${ref}:${current.base}`, "--", current.destination, `${current.head}:${ref}`], true);
      const rows = result.split("\n").filter(line => /^.\t/.test(line));
      if (rows.length !== 1 || !/^[ =]\t/.test(rows[0]) || !rows[0].split("\t")[1]?.endsWith(`:${ref}`)) throw Error("GIT_PUSH_UNKNOWN");
      // A push to a pinned URL does not update the remote-tracking ref automatically.
      // Never overwrite a tracking ref another Git process already changed.
      if (!previous || oid.test(previous)) await read("update-ref", route.tracking, current.head,
        previous || "0".repeat(current.head.length)).catch(() => {});
    }, git);
  } finally { release(); }
}
