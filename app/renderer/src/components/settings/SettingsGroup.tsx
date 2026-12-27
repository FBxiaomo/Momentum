import { useId, type ReactNode } from "react";

/** A labelled set of related rows. The controls, not their surrounding labels, own each action. */
export function SettingsGroup({ title, description, children }: { title: string; description?: string; children: ReactNode }): JSX.Element {
  const id = useId();
  return (
    <section className="settings-group" aria-labelledby={id}>
      <h3 id={id} className="settings-group-title">{title}</h3>
      {description&&<p className="settings-group-description">{description}</p>}
      <div className="settings-group-body">{children}</div>
    </section>
  );
}
