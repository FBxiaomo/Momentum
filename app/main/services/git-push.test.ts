import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { confirmPush, countOutgoing, previewPush } from "./git-push";

it("reviews the exact fast-forward range, rejects stale confirmation, and pushes only the reviewed tip", async () => {
  const temp = mkdtempSync(path.join(tmpdir(), "momentum-push-"));
  const remote = path.join(temp, "remote.git"), root = path.join(temp, "work");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(temp, "no-global-config") },
  }).trimEnd();
  const destination = "https://example.invalid/project/repo.git";
  try {
    git(temp, "init", "--bare", "-b", "main", remote);
    git(temp, "init", "-b", "main", root);
    git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.invalid");
    git(root, "config", "commit.gpgSign", "false");
    const commit = (subject: string) => {
      writeFileSync(path.join(root, "code.txt"), subject);
      git(root, "add", "code.txt"); git(root, "commit", "-m", subject);
      return git(root, "rev-parse", "HEAD");
    };
    const original = commit("base");
    git(root, "remote", "add", "origin", remote);
    git(root, "push", "-u", "origin", "main");
    git(root, "remote", "set-url", "origin", destination);
    const earlier = commit("earlier work"), latest = commit("current change");
    writeFileSync(path.join(root, "code.txt"), "uncommitted change");
    const network = vi.fn(async (_read: unknown, _git: string, args: string[], _sending: boolean) => {
      expect(args).toContain(destination);
      return git(root, ...args.map(arg => arg === destination ? remote : arg));
    });
    expect(await countOutgoing(root)).toBe(2);
    expect(network).not.toHaveBeenCalled();
    const preview = await previewPush(root, "git", undefined, network);
    expect(preview).toMatchObject({ branch: "main", remote: "origin", target: "main", head: latest, base: original, state: "ready",
      commits: [{ id: latest, subject: "current change" }, { id: earlier, subject: "earlier work" }] });
    expect(git(remote, "rev-parse", "HEAD")).toBe(original);
    await expect(confirmPush(root, { ...preview, commits: [] }, "git", undefined, network)).rejects.toThrow("GIT_PUSH_STALE");
    const race = vi.fn(async (read: unknown, binary: string, args: string[], sending: boolean) => {
      if (sending) {
        git(root, "push", remote, `${earlier}:refs/heads/main`);
        // Even a new remote tip that is an ancestor of the proposal must invalidate the confirmation.
        expect(() => git(root, ...args.map(arg => arg === destination ? remote : arg))).toThrow();
        throw Error("GIT_PUSH_REJECTED");
      }
      return network(read, binary, args, sending);
    });
    await expect(confirmPush(root, preview, "git", undefined, race)).rejects.toThrow("GIT_PUSH_REJECTED");
    expect(git(remote, "rev-parse", "HEAD")).toBe(earlier);
    const refreshed = await previewPush(root, "git", undefined, network);
    expect(refreshed.commits).toEqual([{ id: latest, subject: "current change" }]);
    await confirmPush(root, refreshed, "git", undefined, network);
    expect(git(remote, "rev-parse", "HEAD")).toBe(latest);
    expect(git(remote, "show", "HEAD:code.txt")).toBe("current change");
    expect(network.mock.calls.filter(([, , args]) => args.includes("push"))).toHaveLength(1);
    expect(await countOutgoing(root)).toBe(0);
    expect(await previewPush(root, "git", undefined, network)).toMatchObject({ state: "synced", commits: [] });
    await expect(confirmPush(root, preview, "git", undefined, network)).rejects.toThrow("GIT_PUSH_STALE");
  } finally { rmSync(temp, { recursive: true, force: true }); }
}, 60_000);
