import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { isDeepStrictEqual } from "node:util";
import type { GitPushPreview } from "../../shared/git-push";
import { confirmPush, countOutgoing, previewPush } from "./git-push";

export function registerGitPushIpc(
  ipc: Pick<IpcMain, "handle">,
  resolve: (event: IpcMainInvokeEvent, id: unknown, session?: unknown, passive?: boolean) => Promise<string>,
  git: () => string | undefined,
  removing: (root: string) => boolean,
) {
  // A renderer cannot invent a preview or reuse one in a different window/session.
  const reviews = new WeakMap<Electron.WebContents, { id: unknown; session: unknown; root: string; preview?: GitPushPreview }>();
  ipc.handle("project:push-count", async (event, id: unknown, session?: unknown) => {
    const root = await resolve(event, id, session, true);
    return countOutgoing(root, git()).catch(() => null);
  });
  function guard(event: IpcMainInvokeEvent, id: unknown, session: unknown, root: string) {
    return async () => {
      if (event.sender.isDestroyed() || await resolve(event, id, session) !== root) throw Error("GIT_PUSH_STALE");
      if (removing(root)) throw Error("GIT_BUSY");
    };
  }
  ipc.handle("project:push-preview", async (event, id: unknown, session?: unknown) => {
    const root = await resolve(event, id, session);
    const review = { id, session, root };
    reviews.set(event.sender, review);
    const preview = await previewPush(root, git(), guard(event, id, session, root));
    if (reviews.get(event.sender) !== review) throw Error("GIT_PUSH_STALE");
    if (preview.state === "ready") reviews.set(event.sender, { ...review, preview });
    return preview;
  });
  ipc.handle("project:push-confirm", async (event, id: unknown, requested: unknown, session?: unknown) => {
    const review = reviews.get(event.sender);
    if (!review?.preview || review.id !== id || review.session !== session || !isDeepStrictEqual(review.preview, requested)) {
      throw Error("GIT_PUSH_STALE");
    }
    reviews.delete(event.sender);
    const check = guard(event, id, session, review.root);
    await check();
    await confirmPush(review.root, review.preview, git(), check);
  });
}
