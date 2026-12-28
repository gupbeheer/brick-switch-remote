import { useState, useSyncExternalStore } from 'react';
import type { State } from '../../../server/src/controller.ts';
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

export function Settings({ state, send, serverError, connected = true }: Props) {
  const [selected, setSelected] = useState<Selection>('hardware');
  /** The item a New form sent, to select once the server has it. */
  const [pending, setPending] = useState<Selection | null>(null);
  const [commands, setCommands] = useState(0);
  /** On a narrow screen: the item instead of the tree. */
  const [showItem, setShowItem] = useState(false);
  /** On a wide screen: the tree folded away beside the drawing. */
  const [listHidden, setListHidden] = useState(false);
  const narrow = useNarrow();
  const counted: Send = (message) => {
    setCommands((count) => count + 1);
    send(message);
  };

  const rows = settingsRows(state);
  if (pending !== null && findRow(rows, pending)) {
    setSelected(pending);
    setPending(null);
  }
  // A deleted item, or one the server has not sent yet, shows its group.
  const visible = shown(rows, selected);
  const itemShown = !narrow || showItem;
  const treeShown = narrow ? !showItem : !(listHidden && visible === 'drawing');
  const select = (id: Selection) => {
    if (visible === 'drawing' && id !== 'drawing' && !mayLeaveEditor()) return;
    if (id !== 'drawing') setListHidden(false);
    setPending(null);
    setSelected(id);
    setShowItem(true);
  };
  const back = () => {
    if (visible === 'drawing' && !mayLeaveEditor()) return;
    setPending(null);
    setListHidden(false);
    setShowItem(false);
  };

  // Every form stays mounted, so typed edits survive moving to another row; only the editor is not.
  // What is not shown is hidden rather than left out, so a change of width mounts nothing anew.
  return (
    <div className={treeShown && itemShown ? 'settings' : 'settings single'}>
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
