export interface SessionEntry {
  sessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinnedAt?: number;
  archivedAt?: number;
}

export interface SessionActivity {
  projectId: string;
  sessionId: string;
  updatedAt: number;
  // Only a confirmed new session may insert a missing row.
  initialTitle?: string;
}

export function applySessionActivity(rows: SessionEntry[], activity: SessionActivity): SessionEntry[] {
  const { sessionId, updatedAt, initialTitle } = activity;
  const index = rows.findIndex(row => row.sessionId === sessionId);
  const previous = rows[index];
  if (!previous && !initialTitle) return rows;
  if (previous && previous.updatedAt >= updatedAt) return rows;
  const next = rows.slice();
  const row = previous
    ? { ...previous, updatedAt }
    : { sessionId, title: initialTitle!, createdAt: updatedAt, updatedAt };
  if (previous?.pinnedAt) {
    next[index] = row;
  } else {
    if (previous) next.splice(index, 1);
    const position = next.findIndex(item => !item.pinnedAt && item.updatedAt <= updatedAt);
    next.splice(position < 0 ? next.length : position, 0, row);
  }
  return next;
}
