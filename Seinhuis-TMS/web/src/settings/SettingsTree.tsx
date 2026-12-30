// The tree on the left of Settings: nested lists of buttons, not an ARIA tree widget.
import { useState } from 'react';
import { t } from '../i18n/i18n.ts';
import { RowIcon } from './RowIcon.tsx';
import { isNew, pathTo } from './tree.ts';
import type { Row, Selection } from './tree.ts';

interface Props {
  rows: Row[];
  selected: Selection;
  onSelect: (id: Selection) => void;
}

function Rows({ rows, selected, onSelect, unfolded, onFold }: Props & { unfolded: Set<Selection>; onFold: (id: Selection) => void }) {
  return (
    <ul>
      {rows.map((row) => {
        const open = unfolded.has(row.id);
        return (
          <li key={row.id}>
            <div className="tree-row">
              {row.children && (
                <button
                  type="button"
                  className="fold"
                  aria-expanded={open}
                  aria-label={t('foldItems', { name: row.label })}
                  onClick={() => onFold(row.id)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 1l15 11L6 23z" />
                  </svg>
                </button>
              )}
              <button
                type="button"
                className={isNew(row.id) ? 'item new' : 'item'}
                aria-current={row.id === selected ? 'page' : undefined}
                onClick={() => onSelect(row.id)}
              >
                <RowIcon id={row.id} />
                <span>{row.label}</span>
              </button>
            </div>
            {row.children && open && (
              <Rows rows={row.children} selected={selected} onSelect={onSelect} unfolded={unfolded} onFold={onFold} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function SettingsTree({ rows, selected, onSelect, hidden }: Props & { hidden?: boolean }) {
  // All groups start folded, except those above the selected row.
  const [unfolded, setUnfolded] = useState<Set<Selection>>(() => new Set(pathTo(rows, selected).slice(0, -1)));
  // A newly selected row is unfolded to, so its mark can be seen; folding it away again stays possible.
  const [seen, setSeen] = useState(selected);
  if (seen !== selected) {
    setSeen(selected);
    const above = pathTo(rows, selected).slice(0, -1);
    if (above.some((id) => !unfolded.has(id))) setUnfolded(new Set([...unfolded, ...above]));
  }
  const fold = (id: Selection) =>
    setUnfolded((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <nav className="tree" aria-label={t('settingsSections')} hidden={hidden}>
      <Rows rows={rows} selected={selected} onSelect={onSelect} unfolded={unfolded} onFold={fold} />
    </nav>
  );
}
