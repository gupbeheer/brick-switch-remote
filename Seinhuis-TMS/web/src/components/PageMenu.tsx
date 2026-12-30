import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/i18n.ts';

export type Page = 'drive' | 'settings';

/** The button with three lines, and the pages under it while it is open. */
export function PageMenu({ page, onChoose }: { page: Page; onChoose: (page: Page) => void }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent): void {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      setOpen(false);
      toggle.current?.focus();
    }
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="page-menu" ref={menu}>
      <button ref={toggle} type="button" aria-label={t('menu')} aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h18M3 12h18M3 18h18" />
        </svg>
      </button>
      {open && (
        <nav aria-label={t('menu')}>
          {(['drive', 'settings'] as const).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={page === name}
              onClick={() => {
                setOpen(false);
                onChoose(name);
              }}
            >
              {t(name)}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
