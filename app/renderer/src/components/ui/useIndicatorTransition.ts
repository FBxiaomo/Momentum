import { useLayoutEffect, useRef, useState } from "react";
import "./indicator-transition.css";

/** Wait only for the wrapper's exit. Its children can animate indefinitely. */
export function useIndicatorTransition<T extends string>(requested: T | null) {
  const [shown, setShown] = useState(requested);
  const ref = useRef<HTMLSpanElement>(null);
  const exiting = shown !== null && shown !== requested;
  useLayoutEffect(() => {
    if (shown === requested) return;
    const node = ref.current;
    const transitions = node && !document.hidden && !node.closest("[inert], [hidden]")
      ? node.getAnimations?.() ?? [] : [];
    if (!transitions.length) {
      setShown(requested);
      return;
    }
    let current = true;
    void Promise.allSettled(transitions.map(animation => animation.finished)).then(() => {
      if (current) setShown(requested);
    });
    return () => { current = false; };
  }, [requested, shown]);
  return { ref, shown, exiting };
}
