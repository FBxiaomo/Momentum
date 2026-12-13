export type Budget = { minutes: number; usd: number; tokens: number; retries: number; repeats: number };
export const defaults: Budget = { minutes: 0, usd: 0, tokens: 0, retries: 0, repeats: 0 };
export const benchmarks = [
  { id: "boundary", task: "Review this function for a zero-based array of length n: function valid(i,n){return i>=0 && i<=n}. For n=4, give the smallest nonnegative integer falsely accepted. Return only the integer.", expected: "4" },
  { id: "dependency", task: "Tasks D depends on B and C, B depends on A, C depends on A, E is independent. A failed. Which tasks are skipped transitively? Return only comma-separated uppercase letters in alphabetical order.", expected: "B,C,D" },
  { id: "async", task: "Trace JavaScript execution: console.log(1); setTimeout(()=>console.log(2),0); Promise.resolve().then(()=>console.log(3)); console.log(4). Return only the digits in order without spaces.", expected: "1432" },
] as const;
export function grade(task: string, output: string) {
  const test = benchmarks.find(b => task.trim() === "[benchmark:" + b.id + "] " + b.task);
  if (test) return { id: test.id, pass: output.trim() === test.expected };
}
export type Evaluation = { benchmark?: ReturnType<typeof grade>; at: number; agent: string; model: string; status: string; tokens: number; usd: number; ms: number; verified: boolean; requests: number };
export type Delivery = { id: string; name: string; at: number; size: number; hash: string; version: number };
export type DeskState = { budget: Budget; runs: Evaluation[]; files: Delivery[]; preview?: string };
export type DeskAction = { action: "load" | "add" } | { action: "save"; budget: Budget } | { action: "export" | "preview" | "remove"; id: string };
