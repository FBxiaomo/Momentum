import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Icon } from './icons';

/** A native modal keeps the bottom navigation out of the focus order and restores the opener. */
export function SheetDialog({ title, onDismiss, children }: {
  title: string;
  onDismiss: () => void;
  children: ReactNode;
}): React.ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const sheet = ref.current!;
    if (typeof sheet.showModal === 'function') {
      sheet.showModal();
      return () => sheet.close();
    }
    // Older embedded browsers lack showModal. Keep the visible close button and Escape.
    const opener = document.activeElement;
    sheet.setAttribute('open', '');
    sheet.querySelector('button')?.focus();
    return () => { if (opener instanceof HTMLElement) opener.focus(); };
  }, []);
  return (
    <dialog ref={ref} className="sheet-backdrop" aria-label={title} aria-modal="true"
      onClick={event => { if (event.target === event.currentTarget) onDismiss(); }}
      onCancel={event => { event.preventDefault(); onDismiss(); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onDismiss();
        }
      }}>
      {children}
    </dialog>
  );
}

export function SheetClose({ onClick }: { onClick: () => void }): React.ReactElement {
  return <button type="button" className="sheet-close" aria-label="关闭" onClick={onClick}>
    <Icon name="close" size={18} />
  </button>;
}
