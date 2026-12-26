import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motionAllowed } from '../../lib/material-motion';
import { useSettingsStore } from '../../stores/settings-store';
import { MomentumBrandGlow } from '../MomentumBrandGlow';
import { TypewriterGreeting } from '../ui/TypewriterGreeting';

interface Props {
  visible: boolean;
  sent: boolean;
  active: boolean;
  session: string;
  text: string;
  inset: number;
}

/** Keep only the outgoing welcome surface mounted. The conversation renders immediately. */
export function WelcomeStage({ visible, sent, active, session, text, inset }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const enabled = useSettingsStore(s => s.labsNewUi && s.performanceProfile.tier !== 'lite');
  const [held, setHeld] = useState<{ session: string; text: string } | null>(null);
  const tide = useRef<typeof import('./tide') | null>(null);
  const eligible = enabled && active;
  const exiting = !visible && sent && eligible && !!held;

  useEffect(() => {
    if (!visible || !eligible || !stage.current || !motionAllowed(stage.current)) return;
    let disposed = false;
    void import('./tide').then(module => { if (!disposed) tide.current = module; }).catch(() => {
      // A failed optional chunk must never block the first message.
    });
    return () => { disposed = true; };
  }, [visible, eligible]);

  useLayoutEffect(() => {
    if (visible && eligible) setHeld({ session, text });
    else if (!exiting) setHeld(null);
  }, [visible, eligible, session, text, exiting]);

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
    <MomentumBrandGlow session={exiting ? held.session : session} active={active} />
    <TypewriterGreeting text={exiting ? held.text : text} />
  </div>;
}
