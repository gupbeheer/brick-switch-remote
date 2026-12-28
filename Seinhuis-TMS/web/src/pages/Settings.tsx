import { useState } from 'react';
import type { State } from '../../../server/src/controller.ts';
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

export function Settings({ state, send, serverError, connected = true }: Props) {
  const [selected, setSelected] = useState<Selection>('hardware');
  /** The item a New form sent, to select once the server has it. */
  const [pending, setPending] = useState<Selection | null>(null);
  const [commands, setCommands] = useState(0);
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
  const select = (id: Selection) => {
    if (visible === 'drawing' && id !== 'drawing' && !mayLeaveEditor()) return;
    setPending(null);
    setSelected(id);
  };

  // Every form stays mounted, so typed edits survive moving to another row; only the editor is not.
  return (
    <div className="settings">
      <SettingsTree rows={rows} selected={visible} onSelect={select} />
      <div className="settings-item">
        <Replies value={{ commands, serverError }}>
          {flat(rows).map((row) =>
            row.id === 'drawing' && visible !== 'drawing' ? null : (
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
