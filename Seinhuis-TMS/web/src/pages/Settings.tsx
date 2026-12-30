import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { State } from '../../../server/src/controller.ts';
import { headerBottom } from '../header.ts';
import { t } from '../i18n/i18n.ts';
import { Replies } from '../settings/forms.tsx';
import { Panel } from '../settings/panels.tsx';
import { SettingsTree } from '../settings/SettingsTree.tsx';
import { findRow, settingsRows, shown } from '../settings/tree.ts';
import type { Row, Selection } from '../settings/tree.ts';
import type { Send } from '../useServer.ts';
import { mayLeaveEditor } from './TrackEditor.tsx';

interface Props {
  state: State;
  send: Send;
  serverError: string | null;
  connected?: boolean;
  /** Opens at the plan of this train. Read only at the start. */
  planOf?: string | null;
}

const flat = (rows: Row[]): Row[] => rows.flatMap((row) => [row, ...flat(row.children ?? [])]);

const NARROW = '(max-width: 699px)';

function watchNarrow(changed: () => void) {
  const query = window.matchMedia?.(NARROW);
  query?.addEventListener('change', changed);
  return () => query?.removeEventListener('change', changed);
}

/** Whether there is room for only one of the tree and the item. */
export function useNarrow(): boolean {
  return useSyncExternalStore(watchNarrow, () => window.matchMedia?.(NARROW).matches ?? false);
}

/** Brings the start of what a choice or Back shows into view, and on a narrow screen the focus with it. */
function follow(page: HTMLElement, to: 'item' | 'tree', narrow: boolean) {
  if (to === 'tree') {
    const row = page.querySelector<HTMLElement>('.tree [aria-current="page"]');
    row?.focus({ preventScroll: true });
    // Not 'nearest', which can leave the row under the sticky header.
    row?.scrollIntoView?.({ block: 'center' });
    return;
  }
  const item = page.querySelector<HTMLElement>('.settings-item')!;
  // Its Back button; what was chosen is hidden now.
  if (narrow) item.querySelector('button')?.focus({ preventScroll: true });
  if (item.getBoundingClientRect().top < headerBottom()) window.scrollTo({ top: 0 });
}

export function Settings({ state, send, serverError, connected = true, planOf = null }: Props) {
  const [selected, setSelected] = useState<Selection>(planOf === null ? 'hardware' : `train:${planOf}`);
  /** The item a New form sent, to select once the server has it. */
  const [pending, setPending] = useState<Selection | null>(null);
  const [commands, setCommands] = useState(0);
  /** On a narrow screen: the item instead of the tree. */
  const [showItem, setShowItem] = useState(planOf !== null);
  /** On a wide screen: the tree folded away beside the drawing. */
  const [listHidden, setListHidden] = useState(false);
  const narrow = useNarrow();
  /** What the last choice or Back shows; a new object each time, so choosing the same row counts too. */
  const [moved, setMoved] = useState<{ to: 'item' | 'tree' } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (moved) follow(page.current!, moved.to, narrow);
    // Only after a choice, not when the width changes.
  }, [moved]);
  useLayoutEffect(() => {
    const plan = planOf === null ? null : page.current!.querySelector<HTMLElement>(`[data-plan="${CSS.escape(planOf)}"]`);
    if (!plan) return;
    plan.focus({ preventScroll: true });
    // Below the sticky header.
    window.scrollTo({ top: plan.getBoundingClientRect().top + window.scrollY - headerBottom() - 8 });
    // Only when Settings opens.
  }, []);
  const counted: Send = (message) => {
    setCommands((count) => count + 1);
    send(message);
  };

  const rows = settingsRows(state);
  if (pending !== null && findRow(rows, pending)) {
    setSelected(pending);
    setPending(null);
    setMoved({ to: 'item' });
  }
  /** The rows as they were when the selection last had one, to know what was above a deleted item. */
  const before = useRef(rows);
  if (findRow(rows, selected)) before.current = rows;
  // A deleted item shows the row that was above it.
  const visible = shown(rows, selected, before.current);
  const itemShown = !narrow || showItem;
  const treeShown = narrow ? !showItem : !(listHidden && visible === 'drawing');
  const select = (id: Selection) => {
    if (visible === 'drawing' && id !== 'drawing' && !mayLeaveEditor()) return;
    if (id !== 'drawing') setListHidden(false);
    setPending(null);
    setSelected(id);
    setShowItem(true);
    setMoved({ to: 'item' });
  };
  const back = () => {
    if (visible === 'drawing' && !mayLeaveEditor()) return;
    setPending(null);
    setListHidden(false);
    setShowItem(false);
    setMoved({ to: 'tree' });
  };

  // Every form stays mounted, so typed edits survive moving to another row; only the editor is not.
  // What is not shown is hidden rather than left out, so a change of width mounts nothing anew.
  return (
    <div ref={page} className={treeShown && itemShown ? 'settings' : 'settings single'}>
      <SettingsTree rows={rows} selected={visible} onSelect={select} hidden={!treeShown} />
      <div className="settings-item" hidden={!itemShown}>
        {narrow ? (
          <button type="button" onClick={back}>
            {t('back')}
          </button>
        ) : (
          visible === 'drawing' && (
            <button type="button" onClick={() => setListHidden(!listHidden)}>
              {t(listHidden ? 'showList' : 'hideList')}
            </button>
          )
        )}
        <Replies value={{ commands, serverError }}>
          {flat(rows).map((row) =>
            row.id === 'drawing' && !(visible === 'drawing' && itemShown) ? null : (
              <div key={row.id} hidden={row.id !== visible}>
                <Panel
                  row={row}
                  state={state}
                  send={counted}
                  serverError={serverError}
                  connected={connected}
                  commands={commands}
                  onSelect={select}
                  onCreated={setPending}
                />
              </div>
            ),
          )}
        </Replies>
      </div>
    </div>
  );
}
