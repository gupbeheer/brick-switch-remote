// What the right side of Settings shows for each row of the tree.
import type { State } from '../../../server/src/controller.ts';
import type { TrainConfig } from '../../../server/src/drivers/types.ts';
import { isReady } from '../device.ts';
import { t } from '../i18n/i18n.ts';
import { TrackEditor } from '../pages/TrackEditor.tsx';
import type { Send } from '../useServer.ts';
import {
  DeviceForm, DriverSettingsForm, EstimateForm, ITEMS, ItemForm, MarginForm, NewDeviceForm, PinForm, PlanForm,
  SignalForm, SpeedErrorForm, formKey,
} from './forms.tsx';
import type { ItemRole } from './forms.tsx';
import { RowIcon } from './RowIcon.tsx';
import { driverName, isNew } from './tree.ts';
import type { Row, Selection } from './tree.ts';

export interface PanelProps {
  row: Row;
  state: State;
  send: Send;
  serverError: string | null;
  connected: boolean;
  /** How many commands Settings has sent. */
  commands: number;
  onSelect: (id: Selection) => void;
  /** A New form sent an item with this selection id. */
  onCreated: (id: Selection) => void;
}

/** The rows under a row, as buttons, as in the tree. */
function Links({ rows, onSelect }: { rows: Row[]; onSelect: (id: Selection) => void }) {
  return (
    <ul className="links">
      {rows.map((row) => (
        <li key={row.id}>
          <button type="button" className={isNew(row.id) ? 'item new' : 'item'} onClick={() => onSelect(row.id)}>
            <RowIcon id={row.id} />
            <span>{row.label}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const ROLES: Record<string, ItemRole> = { switch: 'switch', light: 'light', sensor: 'sensor', train: 'train' };
const NEW_ROLES: Record<string, ItemRole> = { newSwitch: 'switch', newLight: 'light', newSensor: 'sensor', newTrain: 'train' };

/** Throws a switch either way, also to where it should already be: the Drive page only offers the other way. */
function SwitchTest({ id, state, send }: { id: string; state: State; send: Send }) {
  const item = state.config.switches.find((other) => other.id === id)!;
  const disabled = !isReady(state, item.deviceId) || state.busy.includes(id);
  return (
    <div className="card">
      <p>{t('testSwitchHelp')}</p>
      <div className="row">
        {(['straight', 'turn'] as const).map((position) => (
          <button
            key={position}
            type="button"
            disabled={disabled}
            onClick={() => send({ type: 'throwSwitch', switchId: id, position })}
          >
            {t(position === 'straight' ? 'testStraight' : 'testTurn')}
          </button>
        ))}
      </div>
    </div>
  );
}

function Item({ role, id, state, send }: { role: ItemRole; id: string; state: State; send: Send }) {
  const item = (state.config[ITEMS[role].list] as { id: string }[]).find((other) => other.id === id) as
    | Parameters<typeof formKey>[0]
    | undefined;
  if (!item) return null;
  const train = role === 'train' ? (item as TrainConfig) : undefined;
  const plan = train && state.config.plans.find((other) => other.trainId === train.id);
  return (
    <>
      <ItemForm
        key={formKey(item)}
        role={role}
        item={item}
        state={state}
        send={send}
        after={state.simulation && train
          ? (speedsEdited) => (
            <>
              <EstimateForm train={train} state={state} send={send} speedsEdited={speedsEdited} />
              <SpeedErrorForm train={train} state={state} send={send} />
            </>
          )
          : undefined}
      />
      {role === 'switch' && <SwitchTest id={id} state={state} send={send} />}
      {train && (
        // The Drive page links to it.
        <div data-plan={train.id} tabIndex={-1}>
          <PlanForm key={JSON.stringify([train.id, plan])} train={train} plan={plan} state={state} send={send} />
        </div>
      )}
    </>
  );
}

function Driver({ id, row, state, send, serverError, connected, commands, onSelect }: PanelProps & { id: string }) {
  const driver = state.drivers.find((other) => other.id === id);
  if (!driver) return null;
  const found = state.found[driver.id] ?? [];
  return (
    <>
      {driver.driverActions.length > 0 && (
        <div className="row">
          {driver.driverActions.map((action) => (
            <button key={action} type="button" onClick={() => send({ type: 'driverAction', driver: driver.id, action })}>
              {t(`drivers.${driver.id}.actions.${action}`)}
            </button>
          ))}
        </div>
      )}
      {found.length > 0 && <p>{t('found', { names: found.map((item) => item.name).join(', ') })}</p>}
      {driver.driverFields.length > 0 && (
        // The key holds the saved settings, so a change made in another browser shows up in the form.
        <DriverSettingsForm
          key={JSON.stringify([state.config.drivers[driver.id], state.secretsSet[driver.id]])}
          driver={driver}
          state={state}
          send={send}
          commands={commands}
          serverError={serverError}
          connected={connected}
        />
      )}
      <Links rows={row.children ?? []} onSelect={onSelect} />
    </>
  );
}

/** The heading says which row is shown; the forms of an existing item have none. */
export function Panel(props: PanelProps) {
  return (
    <>
      <h2>{props.row.label}</h2>
      <Body {...props} />
    </>
  );
}

function Body(props: PanelProps) {
  const { row, state, send, serverError, connected, onSelect, onCreated } = props;
  const [kind, id = ''] = row.id.split(':');
  // The keys hold the whole item, so a change made in another browser shows up in the form.
  switch (kind) {
    case 'driver':
      return <Driver {...props} id={id} />;
    case 'device': {
      const device = state.config.devices.find((other) => other.id === id);
      const driver = state.drivers.find((other) => other.id === device?.driver);
      return device && driver
        ? <DeviceForm key={JSON.stringify(device)} device={device} driver={driver} state={state} send={send} />
        : null;
    }
    case 'newDevice':
      // It reads its driver only when it starts.
      return <NewDeviceForm key={id} driver={id} state={state} send={send} onCreated={(made) => onCreated(`device:${made}`)} />;
    case 'switch':
    case 'light':
    case 'sensor':
    case 'train':
      return <Item role={ROLES[kind]!} id={id} state={state} send={send} />;
    case 'newSwitch':
    case 'newLight':
    case 'newSensor':
    case 'newTrain': {
      const role = NEW_ROLES[kind]!;
      return <ItemForm role={role} state={state} send={send} onCreated={(made) => onCreated(`${role}:${made}`)} />;
    }
    case 'signal': {
      const item = state.config.signals.find((other) => other.id === id);
      return item ? <SignalForm key={JSON.stringify(item)} item={item} state={state} send={send} /> : null;
    }
    case 'newSignal':
      return <SignalForm state={state} send={send} onCreated={(made) => onCreated(`signal:${made}`)} />;
    case 'drawing':
      return <TrackEditor state={state} send={send} serverError={serverError} connected={connected} />;
    case 'margin':
      return <MarginForm key={state.config.engine.marginMs} marginMs={state.config.engine.marginMs} send={send} />;
    case 'pin':
      return <PinForm hasPin={state.config.hasPin} send={send} />;
    default:
      // An overview: Hardware, Layout, Trains, System, or a group of items.
      return (
        <>
          <Links rows={row.children ?? []} onSelect={onSelect} />
          {/* A device can be added here too, before choosing its driver. */}
          {kind === 'hardware' && (
            <NewDeviceForm state={state} send={send} onCreated={(made) => onCreated(`device:${made}`)} />
          )}
        </>
      );
  }
}
