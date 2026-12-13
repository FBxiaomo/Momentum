import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { emHome, resolveHome } from "../utils/paths";
import { defaults, type Budget, type DeskState, type Evaluation } from "../../shared/workbench";

export function validateBudget(input: Budget) {
  const result = { ...defaults };
  for (const key of Object.keys(result) as (keyof Budget)[]) {
    const v = input[key];
    if (!Number.isFinite(v) || v < 0 || v > (key === "minutes" ? 35000 : 1e9) ||
        (key !== "usd" && !Number.isInteger(v))) throw Error("Invalid budget: " + key);
    result[key] = v;
  }
  return result;
}

export class Meter {
  controller = new AbortController();
  tokens = 0;
  usd = 0;
  requests = 0;
  retries = 0;
  reason = "";
  private previous = "";
  private count = 0;
  private timer?: NodeJS.Timeout;
  constructor(private limits: Budget) {
    if (limits.minutes) this.timer = setTimeout(() => this.stop("minutes"), limits.minutes * 60000);
  }
  dispose() { clearTimeout(this.timer); }
  private stop(reason: string) {
    if (!this.reason) {
      this.reason = "Budget exceeded: " + reason;
      this.controller.abort();
    }
  }
  charge(tokens: number, cost: number) {
    this.requests++;
    this.tokens += tokens;
    this.usd += cost;
    if (this.limits.tokens && this.tokens >= this.limits.tokens) this.stop("tokens");
    if (this.limits.usd && this.usd >= this.limits.usd) this.stop("USD");
  }
  retry() { if (this.limits.retries && ++this.retries > this.limits.retries) this.stop("retries"); }
  tool(name: string, args: unknown) {
    if (!this.limits.repeats) return;
    const key = createHash("sha256").update(JSON.stringify([name, args])).digest("hex");
    this.count = this.previous === key ? this.count + 1 : 1;
    this.previous = key;
    if (this.count > this.limits.repeats) this.stop("repeated tool calls");
  }
}

export function desk(project: string, home = emHome()) {
  const root = path.resolve(resolveHome(project));
  const dir = path.join(home, "workbench", createHash("sha256").update(root).digest("hex"));
  const index = path.join(dir, "index.json");
  function load(): DeskState {
    if (!fs.existsSync(index)) return { budget: { ...defaults }, runs: [], files: [] };
    return JSON.parse(fs.readFileSync(index, "utf8"));
  }
  function save(state: DeskState) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = index + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, index);
    return state;
  }
  function snapshot(id: string) {
    if (!/^[0-9a-f-]{36}$/.test(id) || !load().files.some(f => f.id === id)) throw Error("Unknown version");
    return path.join(dir, id);
  }
  return {
    load, snapshot,
    budget: (budget: Budget) => save({ ...load(), budget: validateBudget(budget) }),
    log(run: Evaluation) {
      const state = load();
      state.runs = [run, ...state.runs].slice(0, 100);
      save(state);
    },
    async add(source: string) {
      const name = path.basename(source);
      const stat = await fs.promises.lstat(source);
      if (!stat.isFile() || stat.size > 128 * 1024 * 1024) throw Error("Select a regular file up to 128 MiB");
      await fs.promises.mkdir(dir, { recursive: true });
      const id = randomUUID();
      const target = path.join(dir, id);
      try {
        await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL);
        const digest = createHash("sha256");
        for await (const chunk of fs.createReadStream(target)) digest.update(chunk);
        const hash = digest.digest("hex");
        const state = load();
        const last = state.files.find(f => f.name === name);
        if (last?.hash === hash) { fs.unlinkSync(target); return state; }
        state.files.unshift({ id, name, hash, version: (last?.version ?? 0) + 1, size: fs.statSync(target).size, at: Date.now() });
        return save(state);
      } catch (error) { await fs.promises.unlink(target).catch(() => {}); throw error; }
    },
    remove(id: string) {
      const file = snapshot(id);
      const state = load();
      state.files = state.files.filter(f => f.id !== id);
      save(state);
      fs.rmSync(file, { force: true });
      return state;
    },
    preview(id: string) {
      const file = snapshot(id);
      const state = load();
      const item = state.files.find(f => f.id === id)!;
      const previous = state.files.find(f => f.name === item.name && f.version < item.version);
      const read = (filename: string) => {
        const buffer = Buffer.alloc(32768);
        const fd = fs.openSync(filename, "r");
        try { return buffer.subarray(0, fs.readSync(fd, buffer)).toString("utf8"); }
        finally { fs.closeSync(fd); }
      };
      const content = read(file);
      let preview = "SHA-256 " + item.hash;
      if (previous) preview += "\nv" + previous.version + " → v" + item.version + "  Δ " + (item.size - previous.size) + " B";
      if (/\.(md|txt|csv|json|html?|css|js|tsx?|xml|svg|log|py)$/i.test(item.name)) {
        const old = previous ? read(snapshot(previous.id)).split("\n") : [];
        const rows = content.split("\n");
        const lines = [];
        for (let i = 0; i < Math.max(rows.length, old.length); i++) {
          if (old[i] === rows[i] || !previous) lines.push("  " + rows[i]);
          else {
            if (old[i] !== undefined) lines.push("- " + old[i]);
            if (rows[i] !== undefined) lines.push("+ " + rows[i]);
          }
        }
        preview += "\n" + lines.join("\n");
      }
      return { ...state, preview };
    },
  };
}
