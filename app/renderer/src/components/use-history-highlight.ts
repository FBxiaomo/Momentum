import { useCallback, useEffect, useState } from "react";

/** A repeat jump extends the current cue without restarting its entrance. */
export function useHistoryHighlight<Id extends number | string>(scope: string | number) {
  const [selection, setSelection] = useState<{ id: Id; scope: string | number }>();
  const highlight = useCallback((id: Id) => setSelection({ id, scope }), [scope]);
  useEffect(() => {
    if (!selection) return;
    if (selection.scope !== scope) {
      setSelection(undefined);
      return;
    }
    const timer = setTimeout(() => setSelection(undefined), 950);
    return () => clearTimeout(timer);
  }, [selection, scope]);
  return [selection?.scope === scope ? selection.id : undefined, highlight] as const;
}
