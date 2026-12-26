import { fields } from './engine.js';

const remaining: typeof fields.presets = [];
const sessions = new Map<string, typeof fields.presets[number]>();
let last: string | undefined;

export function fieldForSession(session: string) {
  const existing = sessions.get(session);
  if (existing) return existing;
  if (!remaining.length) {
    remaining.push(...fields.presets);
    for (let i = remaining.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [remaining[i], remaining[j]] = [remaining[j]!, remaining[i]!];
    }
    if (remaining.at(-1)?.id === last) remaining.reverse();
  }
  const next = remaining.pop()!;
  last = next.id;
  if (sessions.size >= 128) sessions.delete(sessions.keys().next().value!);
  sessions.set(session, next);
  return next;
}
