import { useLayoutEffect, useRef, type ReactNode } from "react";
import { animateSharedAxis, motionAllowed } from "../../lib/material-motion";

/** Visited steps retain their forms and preview state. Only the active pane accepts input. */
export function CreationStepViewport({ step, pages, onTransitionChange }: {
  step: number;
  onTransitionChange?: (transitioning: boolean) => void;
  pages: Array<{ id: number; content: ReactNode }>;
}): JSX.Element {
  const visited = useRef(new Set<number>());
  const panes = useRef(new Map<number, HTMLDivElement>());
  const previous = useRef(step);
  const current = useRef(step);
  current.current = step;
  visited.current.add(step);

  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = step;
    if (from === step) return;
    const outgoing = panes.current.get(from), incoming = panes.current.get(step);
    if (!outgoing || !incoming) return;
    const restoreFocus = outgoing.contains(document.activeElement);
    const focusHeading = () => {
      if (restoreFocus) incoming.closest('.creation-wizard-main')?.querySelector<HTMLElement>('.creation-wizard-step-title')?.focus({ preventScroll: true });
    };
    if (!motionAllowed(incoming)) {
      outgoing.hidden = true;
      focusHeading();
      return;
    }
    onTransitionChange?.(true);
    outgoing.hidden = false;
    let cancelled = false;
    const stop = animateSharedAxis({
      viewport: incoming.parentElement!,
      outgoing,
      incoming,
      direction: step > from ? 1 : -1,
      onSettled: () => {
        outgoing.hidden = Number(outgoing.dataset.step) !== current.current;
        if (!cancelled) focusHeading();
        onTransitionChange?.(false);
      },
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [step, onTransitionChange]);

  return <div className="creation-step-viewport">
    {pages.filter(page => visited.current.has(page.id)).map(page => <div
      key={page.id}
      ref={node => { if (node) panes.current.set(page.id, node); else panes.current.delete(page.id); }}
      data-step={page.id}
      className="creation-wizard-pane settings-body"
      hidden={page.id !== step}
      inert={page.id !== step}
      aria-hidden={page.id !== step}
    >{page.content}</div>)}
  </div>;
}
