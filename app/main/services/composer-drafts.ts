import { promises as io } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import path from "node:path";
import { emHome } from "../utils/paths";
import { atomicWrite, readText } from "./native-config-storage";

export function createComposerDraftStore(directory = path.join(emHome(), "electron", "composer-drafts")) {
  const fileFor = (key: string) =>
    path.join(directory, createHash("sha256").update(key).digest("hex") + ".txt");
  const read = (key: string) => readText(fileFor(key)) ?? "";

  return {
    read,
    async persist(key: string, text: string) {
      const file = fileFor(key);
      if (!text) return io.rm(file, { force: true });
      await io.mkdir(directory, { recursive: true, mode: 0o700 });
      const temp = file + "." + randomUUID() + ".tmp";
      try {
        await io.writeFile(temp, text, { flag: "wx", mode: 0o600, flush: true });
        await io.rename(temp, file);
      } finally { await io.rm(temp, { force: true }); }
    },
    save(key: string, text: string): void {
      const file = fileFor(key);
      if (text) atomicWrite(file, text);
      else rmSync(file, { force: true });
    },
    move(from: string, to: string): string {
      const destination = fileFor(to);
      const existing = readText(destination);
      if (existing !== null) return existing;
      try {
        renameSync(fileFor(from), destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
      return read(to);
    },
  };
}

// A read, clear or key migration is a barrier. Later edits cannot overtake it.
export function queueDrafts(store = createComposerDraftStore()) {
  let tail = Promise.resolve();
  const pending = new Map<string, { text: string; start: number; timer?: NodeJS.Timeout;
    done: Promise<void>; resolve: () => void; reject: (error: unknown) => void }>();
  function serialize<T>(work: () => T | Promise<T>) {
    const result = tail.then(work);
    tail = result.then(() => {}, () => {});
    return result;
  }
  function commit(key: string) {
    const item = pending.get(key);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(key);
    void serialize(() => store.persist(key, item.text)).then(item.resolve, item.reject);
  }
  return {
    save(key: string, text: string) {
      let item = pending.get(key);
      if (!item) {
        let resolve!: () => void, reject!: (reason: unknown) => void;
        const done = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
        item = { text, start: Date.now(), done, resolve, reject };
        pending.set(key, item);
      }
      item.text = text;
      clearTimeout(item.timer);
      if (!text) commit(key);
      else item.timer = setTimeout(() => commit(key), Math.max(0, Math.min(300, 2000 - (Date.now() - item.start))));
      return item.done;
    },
    read(key: string) {
      commit(key);
      return serialize(() => store.read(key));
    },
    move(from: string, to: string) {
      commit(from);
      commit(to);
      return serialize(() => store.move(from, to));
    },
    flush() {
      for (const key of pending.keys()) commit(key);
      return tail;
    },
  };
}
export const composerDrafts = queueDrafts();
