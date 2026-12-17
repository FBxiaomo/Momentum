import { useEffect, useState } from "react";
import type { UpdateSnapshot } from "@shared/app-update";

export function useAppUpdate(): UpdateSnapshot {
  const [snapshot, setSnapshot] = useState<UpdateSnapshot>({ offer: null, visible: false });
  useEffect(() => {
    const app = window.electronAPI?.app;
    let fresh = true;
    const off = app?.onUpdateStatus?.(value => {
      fresh = false;
      setSnapshot(value);
    });
    app?.getUpdateState?.().then(value => {
      if (fresh) setSnapshot(value);
    }).catch(() => {});
    return () => {
      fresh = false;
      off?.();
    };
  }, []);
  return snapshot;
}
