import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { uiText } from '../../lib/i18n';
import { motionAllowed } from '../../lib/material-motion';
import { useSettingsStore } from '../../stores/settings-store';
import { LightField } from './LightField';
import { TypewriterGreeting } from '../ui/TypewriterGreeting';

interface Props {
  visible: boolean;
  sent: boolean;
  active: boolean;
  session: string;
  text: string;
  inset: number;
  onNewProject?: () => void;
}

/** Keep only the outgoing welcome surface mounted. The conversation renders immediately. */
export function WelcomeStage({ visible, sent, active, session, text, inset, onNewProject }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const enabled = useSettingsStore(s => s.performanceProfile.tier !== 'lite');
  const [held, setHeld] = useState<{ session: string; text: string; withAction: boolean } | null>(null);
  const tide = useRef<typeof import('./tide') | null>(null);
  const eligible = enabled && active;
  const exiting = !visible && sent && eligible && !!held;
  const withAction = !!onNewProject;

  useEffect(() => {
    if (!visible || !eligible || !stage.current || !motionAllowed(stage.current)) return;
    let disposed = false;
    void import('./tide').then(module => { if (!disposed) tide.current = module; }).catch(() => {
      // A failed optional chunk must never block the first message.
    });
    return () => { disposed = true; };
  }, [visible, eligible]);

  useLayoutEffect(() => {
    if (visible && eligible) setHeld({ session, text, withAction });
    else if (!exiting) setHeld(null);
  }, [visible, eligible, session, text, withAction, exiting]);

  useLayoutEffect(() => {
    if (!exiting) return;
    const el = stage.current;
    const art = el?.querySelector<HTMLCanvasElement>('canvas[data-field]');
    const finish = () => setHeld(null);
    if (!el || !art || document.hidden || !motionAllowed(el) || !tide.current) return finish();
    return tide.current.sinkField(el, art, finish);
  }, [exiting]);

  if (!visible && !exiting) return null;
  return <div ref={stage} className="chat-empty-brand-stage" style={{ paddingBottom: inset }}
    aria-hidden={exiting || undefined} data-field-exit={exiting || undefined}>
    <LightField size={88} session={exiting ? held.session : session} active={active} />
    <TypewriterGreeting text={exiting ? held.text : text} />
    {(exiting ? held.withAction : withAction) && (
      <div className="creation-welcome" inert={exiting}>
        <p>{uiText("creation.welcome.description")}</p>
        <button type="button" className="creation-welcome-action btn-accent" onClick={onNewProject}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M3 8h10M8 3v10" /></svg>
          {uiText("creation.welcome.action")}
        </button>
      </div>
    )}
  </div>;
}
