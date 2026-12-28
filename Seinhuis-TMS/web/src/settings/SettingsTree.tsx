// The tree on the left of Settings: nested lists of buttons, not an ARIA tree widget.
import { useState } from 'react';
import { t } from '../i18n/i18n.ts';
import type { Row, Selection } from './tree.ts';

interface Props {
  rows: Row[];
  selected: Selection;
  onSelect: (id: Selection) => void;
}

function Rows({ rows, selected, onSelect, folded, onFold }: Props & { folded: Set<Selection>; onFold: (id: Selection) => void }) {
  return (
    <ul>
      {rows.map((row) => {
        const open = !folded.has(row.id);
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
                  <span aria-hidden="true">{open ? '▾' : '▸'}</span>
                </button>
              )}
              <button type="button" aria-current={row.id === selected ? 'page' : undefined} onClick={() => onSelect(row.id)}>
                {row.label}
              </button>
            </div>
            {row.children && open && (
              <Rows rows={row.children} selected={selected} onSelect={onSelect} folded={folded} onFold={onFold} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function SettingsTree({ rows, selected, onSelect }: Props) {
  // All groups start open.
  const [folded, setFolded] = useState<Set<Selection>>(() => new Set());
  const fold = (id: Selection) =>
    setFolded((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <nav className="tree" aria-label={t('settingsSections')}>
      <Rows rows={rows} selected={selected} onSelect={onSelect} folded={folded} onFold={fold} />
    </nav>
  );
}
