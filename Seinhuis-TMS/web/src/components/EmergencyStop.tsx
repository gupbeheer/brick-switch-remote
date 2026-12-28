import { useEffect } from 'react';
import type { Send } from '../useServer.ts';
import { t } from '../i18n/i18n.ts';

/** Whether the space bar is needed to type here. A speed slider is an input, but not for typing. */
function isTyping(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && target.type !== 'range';
}

export function EmergencyStop({ send }: { send: Send }) {
  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.code !== 'Space' || isTyping(event.target)) return;
      // Also on keyup, or the focused button would still be pressed and could move something.
      event.preventDefault();
      if (event.type === 'keydown' && !event.repeat) send({ type: 'stopAll' });
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [send]);

  return (
    <button type="button" className="stop" onClick={() => send({ type: 'stopAll' })}>
      {t('emergencyStop')}
    </button>
  );
}
