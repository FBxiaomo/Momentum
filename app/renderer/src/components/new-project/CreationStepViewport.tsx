import { useLayoutEffect, useRef, type ReactNode } from "react";
import { animateSharedAxis } from "../../lib/material-motion";

/** Visited steps retain their forms and preview state. Only the active pane accepts input. */
export function CreationStepViewport({ step, pages }: {
  step: number;
  pages: Array<{ id: number; content: ReactNode }>;
}): JSX.Element {
  const visited = useRef(new Set<number>());
  const panes = useRef(new Map<number, HTMLDivElement>());
  const previous = useRef(step);
  const endAxis = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => endAxis.current?.(), []);
  const current = useRef(step);
  current.current = step;
  visited.current.add(step);

  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = step;
    if (from === step) return;
    const outgoing = panes.current.get(from), incoming = panes.current.get(step);
    if (!outgoing || !incoming) return;
    // Move focus before animating. A later click in the new form must keep its focus.
    incoming.closest(".creation-wizard")?.querySelector<HTMLElement>(".creation-wizard-step-title")?.focus({ preventScroll: true });
    outgoing.hidden = false;
    endAxis.current = animateSharedAxis({
      viewport: incoming.parentElement!,
      outgoing,
      incoming,
      direction: step > from ? 1 : -1,
      onSettled: () => {
        outgoing.hidden = Number(outgoing.dataset.step) !== current.current;
      },
    });
  }, [step]);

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
