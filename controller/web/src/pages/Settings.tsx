import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { State } from '../../../server/src/controller.ts';
import { defaults } from '../../../server/src/drivers/fields.ts';
import type { DeviceConfig, DriverInfo, Role, Settings as Values, TrainConfig } from '../../../server/src/drivers/types.ts';
import { DeviceActions, DeviceStatusLine } from '../components/Device.tsx';
import { FieldsForm } from '../components/FieldsForm.tsx';
import { t } from '../i18n/i18n.ts';
import type { Send } from '../useServer.ts';
import { TrackEditor, mayLeaveEditor, newId } from './TrackEditor.tsx';

/** Runs `save` instead of sending the form to the server as a page load. */
function submit(save: () => void) {
  return (event: FormEvent) => {
    event.preventDefault();
    save();
  };
}

function Buttons({ onDelete }: { onDelete?: () => void }) {
  return (
    <div className="row">
      <button type="submit">{t(onDelete ? 'save' : 'add')}</button>
      {onDelete && (
        <button type="button" onClick={onDelete}>
          {t('delete')}
        </button>
      )}
    </div>
  );
}

function NameField({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  return (
    <label>
      {t('name')}
      <input value={value} onChange={({ target }) => onChange(target.value)} maxLength={40} autoComplete="off" />
    </label>
  );
}

const driverName = (id: string) => t(`drivers.${id}.name`);

interface DeviceProps {
  device: DeviceConfig;
  driver: DriverInfo;
  state: State;
  send: Send;
}

function DeviceForm({ device, driver, state, send }: DeviceProps) {
  const [name, setName] = useState(device.name);
  const [settings, setSettings] = useState(device.settings);
  return (
    <form
      className="card"
      aria-label={device.name || t('device')}
      onSubmit={submit(() => send({ type: 'saveDevice', device: { ...device, name, settings } }))}
    >
      <DeviceStatusLine device={device} state={state} />
      <div className="row">
        <DeviceActions device={device} state={state} send={send} />
      </div>
      <NameField value={name} onChange={setName} />
      <FieldsForm
        driver={driver.id}
        fields={driver.deviceFields}
        value={settings}
        found={state.found[driver.id]}
        onChange={setSettings}
      />
      <Buttons onDelete={() => send({ type: 'deleteDevice', id: device.id })} />
    </form>
  );
}

function NewDeviceForm({ state, send }: { state: State; send: Send }) {
  const [draft, setDraft] = useState<{ driver: string; name: string; settings: Values } | null>(null);
  const driver = state.drivers.find((item) => item.id === draft?.driver);
  const save = () => {
    if (!draft) return;
    send({ type: 'saveDevice', device: { id: newId(), ...draft } });
    setDraft(null);
  };
  const choose = (id: string) => {
    const next = state.drivers.find((item) => item.id === id)!;
    setDraft({ driver: id, name: draft?.name ?? '', settings: defaults(next.deviceFields) });
  };
  return (
    <form className="card" aria-label={t('addDevice')} onSubmit={submit(save)}>
      <h3>{t('addDevice')}</h3>
      <label>
        {t('driver')}
        <select value={draft?.driver ?? ''} onChange={({ target }) => choose(target.value)} required>
          <option value="" disabled>
            {t('choose')}
          </option>
          {state.drivers.map((item) => (
            <option key={item.id} value={item.id}>
              {driverName(item.id)}
            </option>
          ))}
        </select>
      </label>
      {draft && driver && (
        <>
          <NameField value={draft.name} onChange={(name) => setDraft({ ...draft, name })} />
          <FieldsForm
            driver={driver.id}
            fields={driver.deviceFields}
            value={draft.settings}
            found={state.found[driver.id]}
            onChange={(settings) => setDraft({ ...draft, settings })}
          />
          <Buttons />
        </>
      )}
    </form>
  );
}

function Devices({ state, send }: { state: State; send: Send }) {
  return (
    <>
      <h2>{t('devices')}</h2>
      {state.drivers.map((driver) => {
        const devices = state.config.devices.filter((device) => device.driver === driver.id);
        // A driver with actions is shown without devices too: a hub has to be found before it can be added.
        if (devices.length === 0 && driver.driverActions.length === 0) return null;
        const found = state.found[driver.id] ?? [];
        return (
          <section key={driver.id}>
            <h3>{driverName(driver.id)}</h3>
            {driver.driverActions.length > 0 && (
              <div className="row">
                {driver.driverActions.map((action) => (
                  <button
                    key={action}
                    type="button"
                    onClick={() => send({ type: 'driverAction', driver: driver.id, action })}
                  >
                    {t(`drivers.${driver.id}.actions.${action}`)}
                  </button>
                ))}
              </div>
            )}
            {found.length > 0 && <p>{t('found', { names: found.map((item) => item.name).join(', ') })}</p>}
            {devices.map((device) => (
              <DeviceForm key={JSON.stringify(device)} device={device} driver={driver} state={state} send={send} />
            ))}
          </section>
        );
      })}
      <NewDeviceForm state={state} send={send} />
    </>
  );
}

interface DriverSettingsProps {
  driver: DriverInfo;
  state: State;
  send: Send;
  serverError: string | null;
  connected: boolean;
}

function DriverSettingsForm({ driver, state, send, serverError, connected }: DriverSettingsProps) {
  const saved = state.config.drivers[driver.id] ?? {};
  const [settings, setSettings] = useState(saved);
  /** The save that the server may still refuse: what was typed, and the state it was sent in. */
  const [sent, setSent] = useState<{ typed: Values; at: State; accepted: boolean } | null>(null);

  // The server answers a refused save with an error and an accepted one with a new state. A state
  // for something else can come first, so a later error still brings the typed text back.
  if (sent && serverError !== null) {
    setSettings(sent.typed);
    setSent(null);
  } else if (sent && !connected) {
    setSent(null);
  } else if (sent && !sent.accepted && state !== sent.at) {
    // A typed secret must not stay in the page.
    setSettings(saved);
    setSent({ ...sent, accepted: true });
  }

  const save = () => {
    send({ type: 'saveDriverSettings', driver: driver.id, settings });
    setSent({ typed: settings, at: state, accepted: false });
  };
  const change = (next: Values) => {
    setSent(null);
    // Clear works at once, like removing the PIN.
    if (Object.values(next).includes(null as never)) {
      send({ type: 'saveDriverSettings', driver: driver.id, settings: next });
      setSettings(saved);
    } else setSettings(next);
  };
  return (
    <form className="card" aria-label={driverName(driver.id)} onSubmit={submit(save)}>
      <h3>{driverName(driver.id)}</h3>
      <FieldsForm
        driver={driver.id}
        fields={driver.driverFields}
        value={settings}
        found={state.found[driver.id]}
        secretsSet={state.secretsSet[driver.id]}
        onChange={change}
      />
      <div className="row">
        <button type="submit">{t('save')}</button>
      </div>
    </form>
  );
}

const fieldsOf = (driver: DriverInfo, role: Role) => (role === 'train' ? driver.trainFields : driver.switchFields);

interface ItemProps {
  role: Role;
  /** Absent for the form that adds one. */
  item?: TrainConfig;
  state: State;
  send: Send;
}

/** A train or a switch: a device whose driver has the role, and that driver's fields. */
function ItemForm({ role, item, state, send }: ItemProps) {
  const [name, setName] = useState(item?.name ?? '');
  const [deviceId, setDeviceId] = useState(item?.deviceId);
  /** The settings as edited, and the driver they are for. */
  const [edited, setEdited] = useState<{ driver: string; settings: Values } | null>(() => {
    const driver = state.config.devices.find((device) => device.id === item?.deviceId)?.driver;
    return item && driver ? { driver, settings: item.settings } : null;
  });

  const devices = state.config.devices.filter((device) =>
    state.drivers.some((driver) => driver.id === device.driver && driver.roles.includes(role)),
  );
  const device = devices.find((other) => other.id === deviceId) ?? devices[0];
  if (!device) return item ? null : <p>{t('needDevice')}</p>;
  const driver = state.drivers.find((other) => other.id === device.driver)!;
  const fields = fieldsOf(driver, role);
  // Another driver has other settings, so they start at its defaults.
  const settings = edited?.driver === driver.id ? edited.settings : defaults(fields);

  const save = () => {
    const next = { id: item?.id ?? newId(), name, deviceId: device.id, settings };
    send(role === 'train' ? { type: 'saveTrain', train: next } : { type: 'saveSwitch', switch: next });
    if (item) return;
    setName('');
    setDeviceId(undefined);
    setEdited(null);
  };
  const remove = () => send({ type: role === 'train' ? 'deleteTrain' : 'deleteSwitch', id: item!.id });
  const title = role === 'train' ? 'newTrain' : 'newSwitch';
  const fallback = item ? (role === 'train' ? 'unnamed' : 'switch') : title;

  return (
    <form className="card" aria-label={item?.name || t(fallback)} onSubmit={submit(save)}>
      {!item && <h3>{t(title)}</h3>}
      <NameField value={name} onChange={setName} />
      <label>
        {t('device')}
        <select value={device.id} onChange={({ target }) => setDeviceId(target.value)}>
          {devices.map((other) => (
            <option key={other.id} value={other.id}>
              {other.name || driverName(other.driver)}
            </option>
          ))}
        </select>
      </label>
      <FieldsForm
        driver={driver.id}
        fields={fields}
        value={settings}
        found={state.found[driver.id]}
        onChange={(next) => setEdited({ driver: driver.id, settings: next })}
      />
      <Buttons onDelete={item && remove} />
    </form>
  );
}

function Items({ role, title, state, send }: { role: Role; title: ReactNode; state: State; send: Send }) {
  const items = role === 'train' ? state.config.trains : state.config.switches;
  return (
    <>
      <h2>{title}</h2>
      {items.map((item) => (
        <ItemForm key={JSON.stringify(item)} role={role} item={item} state={state} send={send} />
      ))}
      <ItemForm role={role} state={state} send={send} />
    </>
  );
}

function Hardware({ state, send, serverError, connected = true }: Props) {
  const { hasPin } = state.config;
  // The keys hold the whole item, so a change made in another browser shows up in the form.
  return (
    <>
      <Devices state={state} send={send} />

      {state.drivers.some((driver) => driver.driverFields.length > 0) && <h2>{t('driverSettings')}</h2>}
      {state.drivers
        .filter((driver) => driver.driverFields.length > 0)
        .map((driver) => (
          <DriverSettingsForm
            key={JSON.stringify([driver.id, state.config.drivers[driver.id], state.secretsSet[driver.id]])}
            driver={driver}
            state={state}
            send={send}
            serverError={serverError}
            connected={connected}
          />
        ))}

      <Items role="switch" title={t('switches')} state={state} send={send} />
      <Items role="train" title={t('trains')} state={state} send={send} />

      <h2>{t('pin')}</h2>
      <form
        className="card"
        onSubmit={(event) => {
          event.preventDefault();
          send({ type: 'setPin', pin: String(new FormData(event.currentTarget).get('pin')) });
          event.currentTarget.reset();
        }}
      >
        <p>{t(hasPin ? 'pinSet' : 'noPin')}</p>
        <label>
          {t('pin')}
          <input name="pin" type="password" inputMode="numeric" pattern="\d{4,8}" autoComplete="new-password" required />
        </label>
        <p>{t('pinHelp')}</p>
        <div className="row">
          <button type="submit">{t('save')}</button>
          {hasPin && (
            <button type="button" onClick={() => send({ type: 'setPin', pin: null })}>
              {t('removePin')}
            </button>
          )}
        </div>
      </form>
    </>
  );
}

interface Props {
  state: State;
  send: Send;
  serverError: string | null;
  connected?: boolean;
}

export function Settings({ state, send, serverError, connected }: Props) {
  const [tab, setTab] = useState<'general' | 'track'>('general');
  const show = (next: 'general' | 'track') => {
    if (next === tab || (tab === 'track' && !mayLeaveEditor())) return;
    setTab(next);
  };

  return (
    <>
      <nav aria-label={t('settings')}>
        {(['general', 'track'] as const).map((name) => (
          <button key={name} type="button" aria-pressed={tab === name} onClick={() => show(name)}>
            {t(name === 'general' ? 'tabGeneral' : 'tabTrack')}
          </button>
        ))}
      </nav>
      {tab === 'general' ? (
        <Hardware state={state} send={send} serverError={serverError} connected={connected} />
      ) : (
        <TrackEditor state={state} send={send} serverError={serverError} connected={connected} />
      )}
    </>
  );
}
