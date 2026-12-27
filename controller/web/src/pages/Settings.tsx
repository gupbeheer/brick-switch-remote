import { createContext, useContext, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { State } from '../../../server/src/controller.ts';
import { defaults, sensorFieldsOf } from '../../../server/src/drivers/fields.ts';
import type {
  Aspect, Condition, DeviceConfig, DriverInfo, Follow, LightConfig, PlanConfig, Settings as Values, SignalConfig, Step,
  SensorConfig, SwitchConfig, TrainConfig,
} from '../../../server/src/drivers/types.ts';
import { estimateTimings, timingKey, withEstimate } from '../../../server/src/engine/estimate.ts';
import { DEFAULT_CLASS_SPEEDS, SPEED_CLASSES } from '../../../server/src/layout/geometry.ts';
import { ASPECTS } from '../../../server/src/lights.ts';
import { DeviceActions, DeviceStatusLine, fittingActions } from '../components/Device.tsx';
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

/** The commands the tab has sent, and the server's refusal of the last one. */
const Replies = createContext<{ commands: number; serverError: string | null }>({ commands: 0, serverError: null });

/**
 * The server's refusal of the save that a form sent, shown by that form as it may be far below
 * the banner at the top. An error after another command is about that one.
 */
function useRefusal() {
  const { commands, serverError } = useContext(Replies);
  const [mine, setMine] = useState<number | null>(null);
  const refusal = mine === commands && serverError !== null && (
    <p className="alert" role="alert">
      {t('serverError', { message: serverError })}
    </p>
  );
  /** To be called along with the send. */
  const sentSave = () => setMine(commands + 1);
  return [refusal, sentSave] as const;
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
  const [refusal, sentSave] = useRefusal();
  const save = () => {
    send({ type: 'saveDevice', device: { ...device, name, settings } });
    sentSave();
  };
  return (
    <form className="card" aria-label={device.name || t('device')} onSubmit={submit(save)}>
      <DeviceStatusLine device={device} state={state} />
      {fittingActions(state, device).length > 0 && (
        <div className="row">
          <DeviceActions device={device} state={state} send={send} />
        </div>
      )}
      <NameField value={name} onChange={setName} />
      <FieldsForm
        driver={driver.id}
        fields={driver.deviceFields}
        value={settings}
        found={state.found[driver.id]}
        onChange={setSettings}
      />
      <Buttons onDelete={() => send({ type: 'deleteDevice', id: device.id })} />
      {refusal}
    </form>
  );
}

function NewDeviceForm({ state, send }: { state: State; send: Send }) {
  const [draft, setDraft] = useState<{ driver: string; name: string; settings: Values } | null>(null);
  const driver = state.drivers.find((item) => item.id === draft?.driver);
  const [refusal, sentSave] = useRefusal();
  const save = () => {
    if (!draft) return;
    send({ type: 'saveDevice', device: { id: newId(), ...draft } });
    sentSave();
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
      {refusal}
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
  /** How many commands the tab has sent. */
  commands: number;
  serverError: string | null;
  connected: boolean;
}

function DriverSettingsForm({ driver, state, send, commands, serverError, connected }: DriverSettingsProps) {
  const saved = state.config.drivers[driver.id] ?? {};
  const [settings, setSettings] = useState(saved);
  /** The save that is not answered yet: what may be put back, and when it was sent. */
  const [sent, setSent] = useState<{ typed: Values | null; at: State; command: number } | null>(null);

  // The server answers a refused save with an error and an accepted one with a new state.
  if (sent && !connected) {
    setSent(null);
  } else if (sent && state !== sent.at && (serverError === null || !sent.typed)) {
    // A typed secret must not stay in the page.
    setSettings(saved);
    setSent(null);
  } else if (sent?.typed && commands !== sent.command) {
    // A later error may be about that other command.
    setSent({ ...sent, typed: null });
  } else if (sent?.typed && serverError !== null) {
    setSettings(sent.typed);
    setSent(null);
  }

  const save = () => {
    send({ type: 'saveDriverSettings', driver: driver.id, settings });
    setSent({ typed: settings, at: state, command: commands + 1 });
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

/** A switch in a position, or a train that moves or stands still: what a light or a rule looks at. */
interface Target {
  kind: 'switch' | 'train';
  id: string;
  state: string;
}

const STATES = { switch: ['straight', 'turn'], train: ['moving', 'stopped'] } as const;
const kindLabel = { switch: 'followSwitch', train: 'followTrain' } as const;

const targetsOf = (state: State, kind: Target['kind']) =>
  kind === 'switch' ? state.config.switches : state.config.trains;

/** The first switch or train of the kind, in its first state. */
const firstTarget = (state: State, kind: Target['kind']): Target => ({
  kind,
  id: targetsOf(state, kind)[0].id,
  state: STATES[kind][0],
});

/** A condition on a switch or train. */
type TargetCondition = Exclude<Condition, { kind: 'block' }>;

const toCondition = ({ kind, id, state }: Target) =>
  (kind === 'switch' ? { kind, switchId: id, position: state } : { kind, trainId: id, state }) as TargetCondition;

const fromCondition = (condition: TargetCondition): Target =>
  condition.kind === 'switch'
    ? { kind: 'switch', id: condition.switchId, state: condition.position }
    : { kind: 'train', id: condition.trainId, state: condition.state };

/** The choice of a switch or train, and of its state. */
function TargetFields({ target, state, onChange }: { target: Target; state: State; onChange: (next: Target) => void }) {
  return (
    <>
      <label>
        {t(kindLabel[target.kind])}
        <select value={target.id} onChange={(event) => onChange({ ...target, id: event.target.value })}>
          {targetsOf(state, target.kind).map((item) => (
            <option key={item.id} value={item.id}>
              {item.name || t(target.kind === 'switch' ? 'switch' : 'unnamed')}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('state')}
        <select value={target.state} onChange={(event) => onChange({ ...target, state: event.target.value })}>
          {STATES[target.kind].map((value) => (
            <option key={value} value={value}>
              {t(value)}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

/** The options for a kind of target; a kind without any cannot be chosen. */
function KindOptions({ state }: { state: State }) {
  return (['switch', 'train'] as const).map((kind) => (
    <option key={kind} value={kind} disabled={targetsOf(state, kind).length === 0}>
      {t(kindLabel[kind])}
    </option>
  ));
}

function FollowField({ follow, state, onChange }: { follow: Follow; state: State; onChange: (next: Follow) => void }) {
  const toFollow = ({ kind, id, state: onWhen }: Target) =>
    (kind === 'switch' ? { kind, switchId: id, onWhen } : { kind, trainId: id, onWhen }) as Follow;
  const target: Target | null =
    follow.kind === 'switch'
      ? { kind: 'switch', id: follow.switchId, state: follow.onWhen }
      : follow.kind === 'train'
        ? { kind: 'train', id: follow.trainId, state: follow.onWhen }
        : null;
  return (
    <>
      <label>
        {t('follow')}
        <select
          value={follow.kind}
          onChange={(event) => {
            const kind = event.target.value as Follow['kind'];
            onChange(kind === 'manual' ? { kind } : toFollow(firstTarget(state, kind)));
          }}
        >
          <option value="manual">{t('followManual')}</option>
          <KindOptions state={state} />
        </select>
      </label>
      {target && <TargetFields target={target} state={state} onChange={(next) => onChange(toFollow(next))} />}
    </>
  );
}

const ITEMS = {
  train: { fields: (driver: DriverInfo) => driver.trainFields, list: 'trains', title: 'newTrain', unnamed: 'unnamed' },
  switch: { fields: (driver: DriverInfo) => driver.switchFields, list: 'switches', title: 'newSwitch', unnamed: 'switch' },
  light: { fields: (driver: DriverInfo) => driver.lightFields, list: 'lights', title: 'newLight', unnamed: 'light' },
  sensor: { fields: sensorFieldsOf, list: 'sensors', title: 'newSensor', unnamed: 'sensor' },
} as const;

/** The roles that have a list on this page. */
type ItemRole = keyof typeof ITEMS;

const SPEED_LABELS = { fast: 'speedFast', normal: 'speedNormal', slow: 'speedSlow', crawl: 'speedCrawl' } as const;

interface ItemProps {
  role: ItemRole;
  /** Absent for the form that adds one. */
  item?: TrainConfig | SwitchConfig | LightConfig | SensorConfig;
  state: State;
  send: Send;
  /** Shown after the form, told whether the class speeds have unsaved edits. */
  after?: (speedsEdited: boolean) => ReactNode;
}

/** A train, switch, light or sensor: a device whose driver has the role, and that driver's fields. */
function ItemForm({ role, item, state, send, after }: ItemProps) {
  const [name, setName] = useState(item?.name ?? '');
  const [deviceId, setDeviceId] = useState(item?.deviceId);
  const [follow, setFollow] = useState<Follow>(item && 'follow' in item ? item.follow : { kind: 'manual' });
  /** The settings as edited, and the driver they are for. */
  const [edited, setEdited] = useState<{ driver: string; settings: Values } | null>(() => {
    const driver = state.config.devices.find((device) => device.id === item?.deviceId)?.driver;
    return item && driver ? { driver, settings: item.settings } : null;
  });

  const [refusal, sentSave] = useRefusal();
  const [speeds, setSpeeds] = useState(item && 'classSpeeds' in item ? item.classSpeeds : DEFAULT_CLASS_SPEEDS);

  const devices = state.config.devices.filter((device) =>
    state.drivers.some((driver) => driver.id === device.driver && driver.roles.includes(role)),
  );
  const device = devices.find((other) => other.id === deviceId) ?? devices[0];
  // The estimate needs no device: it stays for a train whose device fits no driver here.
  if (!device) return item ? <>{after?.(false)}</> : <p>{t('needDevice')}</p>;
  const driver = state.drivers.find((other) => other.id === device.driver)!;
  const fields = ITEMS[role].fields(driver);
  // Another driver has other settings, so they start at its defaults.
  const settings = edited?.driver === driver.id ? edited.settings : defaults(fields);

  const save = () => {
    const next = { id: item?.id ?? newId(), name, deviceId: device.id, settings };
    if (role === 'train') {
      // The form has no fields for the measured times.
      const { timings, timingsStale } = item && 'timings' in item ? item : { timings: [], timingsStale: false };
      send({ type: 'saveTrain', train: { ...next, classSpeeds: speeds, timings, timingsStale } });
    } else if (role === 'switch') send({ type: 'saveSwitch', switch: next });
    else if (role === 'light') send({ type: 'saveLight', light: { ...next, follow } });
    else send({ type: 'saveSensor', sensor: next });
    sentSave();
    if (item) return;
    setName('');
    setDeviceId(undefined);
    setEdited(null);
    setFollow({ kind: 'manual' });
    setSpeeds(DEFAULT_CLASS_SPEEDS);
  };
  const remove = () => {
    const type = (
      { train: 'deleteTrain', switch: 'deleteSwitch', light: 'deleteLight', sensor: 'deleteSensor' } as const
    )[role];
    send({ type, id: item!.id });
  };
  const { title, unnamed } = ITEMS[role];
  const fallback = item ? unnamed : title;
  // Its signal switches a light in a signal, so it follows nothing.
  const signal = role === 'light' && item ? state.config.signals.find((other) => Object.values(other.lights).includes(item.id)) : undefined;
  const speedsEdited = !!item && 'classSpeeds' in item && SPEED_CLASSES.some((speed) => speeds[speed] !== item.classSpeeds[speed]);

  return (
    <>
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
          labels={role === 'sensor' ? 'sensorFields' : 'fields'}
          fields={fields}
          value={settings}
          found={state.found[driver.id]}
          onChange={(next) => setEdited({ driver: driver.id, settings: next })}
        />
        {role === 'train' && (
          <fieldset>
            <legend>{t('classSpeeds')}</legend>
            {SPEED_CLASSES.map((speed) => (
              <label key={speed}>
                {t(SPEED_LABELS[speed])}
                <input
                  type="number"
                  min={1}
                  max={100}
                  required
                  value={speeds[speed] || ''}
                  onChange={({ target }) => setSpeeds({ ...speeds, [speed]: Number(target.value) })}
                />
              </label>
            ))}
          </fieldset>
        )}
        {role === 'light' &&
          (signal ? (
            <p>{t('inSignal', { name: signal.name || t('signal') })}</p>
          ) : (
            <FollowField follow={follow} state={state} onChange={setFollow} />
          ))}
        <Buttons onDelete={item && remove} />
        {refusal}
      </form>
      {after?.(speedsEdited)}
    </>
  );
}

const DEFAULT_CELLS_PER_SECOND = '2';
const cellsKey = (trainId: string) => `seinhuis-tms.cellsPerSecond.${trainId}`;
/** The range the server takes. */
const isCellsPerSecond = (text: string) => Number(text) >= 0.1 && Number(text) <= 20;

// A browser that blocks storage throws; the value is then only not remembered.
function storedCells(trainId: string): string {
  try {
    const stored = localStorage.getItem(cellsKey(trainId));
    return stored !== null && isCellsPerSecond(stored) ? stored : DEFAULT_CELLS_PER_SECOND;
  } catch {
    return DEFAULT_CELLS_PER_SECOND;
  }
}

function storeCells(trainId: string, text: string): void {
  try {
    if (isCellsPerSecond(text)) localStorage.setItem(cellsKey(trainId), text);
  } catch {
    // Not remembered.
  }
}

/** The train's estimated times, in a form that compares in any order. */
function estimatedTimes(timings: TrainConfig['timings']): string {
  return JSON.stringify(timings.filter((timing) => timing.estimated).map((timing) => [timingKey(timing), timing.ms]).sort());
}

/** Test mode only: estimates a train's times from the drawing, at its saved class speeds. */
function EstimateForm({ train, state, send, speedsEdited }: { train: TrainConfig; state: State; send: Send; speedsEdited: boolean }) {
  const [cells, setCells] = useState(() => storedCells(train.id));
  const [refusal, sentSave] = useRefusal();
  /**
   * The latest estimate sent: the state then, and the estimated times it gives, worked out here
   * as the server does. Its result is in once the train has those times; until then another
   * change (such as another train's estimate) shows nothing.
   */
  const [sent, setSent] = useState<{ at: State; times: string; count: number } | null>(null);
  const done = sent !== null && state !== sent.at && !refusal && !speedsEdited
    && state.layout.version === sent.at.layout.version && estimatedTimes(train.timings) === sent.times;
  const title = t('estimateFor', { name: train.name || t('unnamed') });
  const hintId = `estimate-hint-${train.id}`;
  // Times are per block: without blocks there is nothing to estimate.
  const reason = state.layout.blocks.length === 0 ? t('drawBlocksFirst') : speedsEdited ? t('saveSpeedsFirst') : null;
  const estimate = () => {
    // Enter in the field submits a form whose button is disabled too.
    if (reason !== null) return;
    const expected = withEstimate(train.timings, estimateTimings(state.layout, train.classSpeeds, Number(cells)));
    send({ type: 'estimateTimings', trainId: train.id, cellsPerSecond: Number(cells) });
    sentSave();
    setSent({ at: state, times: estimatedTimes(expected), count: expected.filter((timing) => timing.estimated).length });
  };
  return (
    <form className="card" aria-label={title} onSubmit={submit(estimate)}>
      <h3>{title}</h3>
      <label>
        {t('cellsPerSecond')}
        <input
          type="number"
          min={0.1}
          max={20}
          step="any"
          required
          value={cells}
          onChange={({ target }) => {
            setCells(target.value);
            storeCells(train.id, target.value);
            setSent(null);
          }}
        />
      </label>
      <div className="row">
        <button type="submit" disabled={reason !== null} aria-describedby={reason !== null ? hintId : undefined}>
          {t('estimateTimes')}
        </button>
      </div>
      {reason !== null && <p id={hintId}>{reason}</p>}
      {done && (
        <p role="status">
          {sent.count === 0 ? t('noTimesEstimated') : t(sent.count === 1 ? 'timeEstimated' : 'timesEstimated', { count: sent.count })}
        </p>
      )}
      {refusal}
    </form>
  );
}

/**
 * Test mode only: how much slower or faster the simulated train runs than its times. The server
 * counts slower as positive; the page shows and takes it as a speed, so slower is negative.
 */
function SpeedErrorForm({ train, state, send }: { train: TrainConfig; state: State; send: Send }) {
  // 0 - x, as -x would give -0.
  const current = 0 - (state.engine.trains[train.id]?.speedError ?? 0);
  /** What the user typed; null while the input follows the server. */
  const [draft, setDraft] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [refusal, sentSave] = useRefusal();
  // What was sent is in.
  if (sent && draft !== null && Number(draft) === current) setDraft(null);
  const value = draft ?? String(current);
  const save = () => {
    send({ type: 'setSpeedError', trainId: train.id, percent: 0 - Number(value) });
    sentSave();
    setSent(true);
  };
  const hintId = `speed-error-hint-${train.id}`;
  return (
    <form
      className="card"
      aria-label={`${train.name || t('unnamed')}: ${t('speedErrorPercent')}`}
      onSubmit={submit(save)}
    >
      <h3>{current === 0 ? t('runsOnTime') : t(current < 0 ? 'runsSlower' : 'runsFaster', { n: Math.abs(current) })}</h3>
      <label>
        {t('speedErrorPercent')}
        <input
          type="number"
          min={-50}
          max={50}
          step={5}
          required
          aria-describedby={hintId}
          value={value}
          onChange={({ target }) => {
            setDraft(target.value);
            setSent(false);
          }}
        />
      </label>
      <p id={hintId}>{t('speedErrorHint')}</p>
      <div className="row">
        <button type="submit">{t('apply')}</button>
      </div>
      {refusal}
    </form>
  );
}

/**
 * A form starts again when its item changes on the server, but not for new times: an estimate
 * must not throw away unsaved edits.
 */
function formKey(item: TrainConfig | SwitchConfig | LightConfig | SensorConfig): string {
  if (!('timings' in item)) return JSON.stringify(item);
  const { timings: _timings, timingsStale: _stale, ...rest } = item;
  return JSON.stringify(rest);
}

function Items({ role, title, state, send }: { role: ItemRole; title: ReactNode; state: State; send: Send }) {
  const items = state.config[ITEMS[role].list];
  return (
    <>
      <h2>{title}</h2>
      {items.map((item) => (
        <ItemForm
          key={formKey(item)}
          role={role}
          item={item}
          state={state}
          send={send}
          after={state.simulation && role === 'train'
            ? (speedsEdited) => (
              <>
                <EstimateForm train={item as TrainConfig} state={state} send={send} speedsEdited={speedsEdited} />
                <SpeedErrorForm train={item as TrainConfig} state={state} send={send} />
              </>
            )
            : undefined}
        />
      ))}
      <ItemForm role={role} state={state} send={send} />
    </>
  );
}

type Rule = SignalConfig['rules'][number];

interface RuleProps {
  number: number;
  rule: Rule;
  state: State;
  onChange: (next: Rule) => void;
  onRemove: () => void;
}

/** The choice of a block, also one that the layout no longer has. */
function BlockSelect({ blockId, state, onChange }: { blockId: string; state: State; onChange: (id: string) => void }) {
  return (
    <label>
      {t('block')}
      <select value={blockId} onChange={({ target }) => onChange(target.value)}>
        {!state.layout.blocks.some((block) => block.id === blockId) && <option value={blockId}>{t('notFound')}</option>}
        {state.layout.blocks.map((block) => (
          <option key={block.id} value={block.id}>
            {block.name}
          </option>
        ))}
      </select>
    </label>
  );
}

type BlockCondition = Extract<Condition, { kind: 'block' }>;

const firstBlockCondition = (state: State): BlockCondition => ({
  kind: 'block',
  blockId: state.layout.blocks[0].id,
  state: 'reserved',
});

/** One rule of an auto signal: the aspect it shows when all of its conditions hold. */
function RuleFields({ number, rule, state, onChange, onRemove }: RuleProps) {
  const kind = (['switch', 'train'] as const).find((name) => targetsOf(state, name).length > 0);
  const hasBlocks = state.layout.blocks.length > 0;
  const set = (index: number, condition: Condition) =>
    onChange({ ...rule, when: rule.when.map((old, i) => (i === index ? condition : old)) });
  const add = () =>
    onChange({
      ...rule,
      when: [...rule.when, kind ? toCondition(firstTarget(state, kind)) : firstBlockCondition(state)],
    });
  return (
    <fieldset className="card">
      <legend>{t('rule', { number })}</legend>
      <label>
        {t('aspect')}
        <select value={rule.aspect} onChange={({ target }) => onChange({ ...rule, aspect: target.value as Aspect })}>
          {ASPECTS.map((aspect) => (
            <option key={aspect} value={aspect}>
              {t(`aspect.${aspect}`)}
            </option>
          ))}
        </select>
      </label>
      {rule.when.map((condition, index) => (
        <fieldset key={index}>
          <legend>{t('conditionNumber', { number: index + 1 })}</legend>
          <div className="row">
            <label>
              {t('condition')}
              <select
                value={condition.kind}
                onChange={(event) => {
                  const next = event.target.value as Condition['kind'];
                  set(index, next === 'block' ? firstBlockCondition(state) : toCondition(firstTarget(state, next)));
                }}
              >
                <KindOptions state={state} />
                <option value="block" disabled={!hasBlocks}>
                  {t('block')}
                </option>
              </select>
            </label>
            {condition.kind === 'block' ? (
              <>
                <BlockSelect
                  blockId={condition.blockId}
                  state={state}
                  onChange={(blockId) => set(index, { ...condition, blockId })}
                />
                <label>
                  {t('state')}
                  <select
                    value={condition.state}
                    onChange={({ target }) =>
                      set(index, { ...condition, state: target.value as BlockCondition['state'] })
                    }
                  >
                    <option value="reserved">{t('reserved')}</option>
                    <option value="free">{t('free')}</option>
                  </select>
                </label>
              </>
            ) : (
              <TargetFields
                target={fromCondition(condition)}
                state={state}
                onChange={(next) => set(index, toCondition(next))}
              />
            )}
            <button type="button" onClick={() => onChange({ ...rule, when: rule.when.filter((_, i) => i !== index) })}>
              {t('remove')}
            </button>
          </div>
        </fieldset>
      ))}
      <div className="row">
        <button type="button" disabled={!kind && !hasBlocks} onClick={add}>
          {t('addCondition')}
        </button>
        <button type="button" onClick={onRemove}>
          {t('removeRule')}
        </button>
      </div>
    </fieldset>
  );
}

const newSignal = (): Omit<SignalConfig, 'id'> => ({ name: '', lights: {}, mode: 'manual', rules: [] });

/** A signal: a light per aspect, and in auto mode the rules that choose the aspect. */
function SignalForm({ item, state, send }: { item?: SignalConfig; state: State; send: Send }) {
  const [draft, setDraft] = useState(() => item ?? { id: '', ...newSignal() });
  const set = (changes: Partial<SignalConfig>) => setDraft((old) => ({ ...old, ...changes }));

  // A light that follows something, or shows an aspect of another signal, is not free.
  const taken = new Set(
    state.config.signals.filter((other) => other.id !== item?.id).flatMap((other) => Object.values(other.lights)),
  );
  const free = state.config.lights.filter((light) => light.follow.kind === 'manual' && !taken.has(light.id));

  const setLight = (aspect: Aspect, lightId: string) => {
    const lights = { ...draft.lights, [aspect]: lightId };
    if (!lightId) delete lights[aspect];
    set({ lights });
  };
  const setRule = (index: number, rule: Rule) =>
    set({ rules: draft.rules.map((old, i) => (i === index ? rule : old)) });
  const [refusal, sentSave] = useRefusal();

  const save = () => {
    send({ type: 'saveSignal', signal: { ...draft, id: item?.id ?? newId() } });
    sentSave();
    // The server refuses a signal without a light; keep what was typed then.
    if (!item && Object.keys(draft.lights).length > 0) setDraft({ id: '', ...newSignal() });
  };

  return (
    <form
      className="card"
      aria-label={item ? item.name || t('signal') : t('newSignal')}
      onSubmit={submit(save)}
    >
      {!item && <h3>{t('newSignal')}</h3>}
      <NameField value={draft.name} onChange={(name) => set({ name })} />
      {ASPECTS.map((aspect) => (
        <label key={aspect}>
          {t(`aspect.${aspect}`)}
          <select value={draft.lights[aspect] ?? ''} onChange={({ target }) => setLight(aspect, target.value)}>
            <option value="">{t('none')}</option>
            {free
              // One light shows one aspect.
              .filter((light) => ASPECTS.every((other) => other === aspect || draft.lights[other] !== light.id))
              .map((light) => (
                <option key={light.id} value={light.id}>
                  {light.name || t('light')}
                </option>
              ))}
          </select>
        </label>
      ))}
      <div className="row" role="radiogroup" aria-label={t('signal')}>
        {(['manual', 'auto'] as const).map((mode) => (
          <label className="check" key={mode}>
            <input type="radio" name="mode" checked={draft.mode === mode} onChange={() => set({ mode })} />
            {t(mode === 'manual' ? 'signalManual' : 'signalAuto')}
          </label>
        ))}
      </div>
      {draft.mode === 'auto' && (
        <fieldset>
          <legend>{t('rules')}</legend>
          {draft.rules.map((rule, index) => (
            <RuleFields
              key={index}
              number={index + 1}
              rule={rule}
              state={state}
              onChange={(next) => setRule(index, next)}
              onRemove={() => set({ rules: draft.rules.filter((_, i) => i !== index) })}
            />
          ))}
          <div className="row">
            <button type="button" onClick={() => set({ rules: [...draft.rules, { aspect: 'stop', when: [] }] })}>
              {t('addRule')}
            </button>
          </div>
        </fieldset>
      )}
      <Buttons onDelete={item && (() => send({ type: 'deleteSignal', id: item.id }))} />
      {refusal}
    </form>
  );
}

function Signals({ state, send }: { state: State; send: Send }) {
  return (
    <>
      <h2>{t('signals')}</h2>
      {state.config.signals.map((item) => (
        <SignalForm key={JSON.stringify(item)} item={item} state={state} send={send} />
      ))}
      <SignalForm state={state} send={send} />
    </>
  );
}

const STEP_LABELS = { driveTo: 'planDriveTo', wait: 'planWait', reverse: 'planReverse' } as const;
const DEFAULT_WAIT_SECONDS = 10;

const newStep = (state: State, kind: Step['kind']): Step => {
  if (kind === 'driveTo') return { kind, blockId: state.layout.blocks[0].id };
  return kind === 'wait' ? { kind, seconds: DEFAULT_WAIT_SECONDS } : { kind };
};

interface StepProps {
  step: Step;
  state: State;
  onChange: (next: Step) => void;
}

function StepFields({ step, state, onChange }: StepProps) {
  return (
    <>
      <label>
        {t('planAction')}
        <select value={step.kind} onChange={({ target }) => onChange(newStep(state, target.value as Step['kind']))}>
          {(['driveTo', 'wait', 'reverse'] as const).map((kind) => (
            <option key={kind} value={kind} disabled={kind === 'driveTo' && state.layout.blocks.length === 0}>
              {t(STEP_LABELS[kind])}
            </option>
          ))}
        </select>
      </label>
      {step.kind === 'driveTo' && (
        <BlockSelect blockId={step.blockId} state={state} onChange={(blockId) => onChange({ ...step, blockId })} />
      )}
      {step.kind === 'wait' && (
        <label>
          {t('seconds')}
          <input
            type="number"
            min={1}
            max={3600}
            required
            value={step.seconds || ''}
            onChange={({ target }) => onChange({ ...step, seconds: Number(target.value) })}
          />
        </label>
      )}
    </>
  );
}

/** The plan of one train, or the button that starts one. */
function PlanForm({ train, plan, state, send }: { train: TrainConfig; plan?: PlanConfig; state: State; send: Send }) {
  const [draft, setDraft] = useState(plan);
  const [refusal, sentSave] = useRefusal();
  const name = train.name || t('unnamed');
  if (!draft) {
    return (
      <div className="row">
        <button type="button" onClick={() => setDraft({ trainId: train.id, steps: [], repeat: false })}>
          {t('newPlan', { name })}
        </button>
      </div>
    );
  }
  const { steps } = draft;
  const setSteps = (next: Step[]) => setDraft({ ...draft, steps: next });
  const move = (from: number, to: number) => {
    const next = [...steps];
    next.splice(to, 0, ...next.splice(from, 1));
    setSteps(next);
  };
  const save = () => {
    send({ type: 'savePlan', plan: draft });
    sentSave();
  };
  const remove = () => {
    send({ type: 'deletePlan', trainId: train.id });
    sentSave();
  };
  return (
    <form className="card" aria-label={t('planFor', { name })} onSubmit={submit(save)}>
      <h3>{t('planFor', { name })}</h3>
      {steps.map((step, index) => (
        <fieldset key={index}>
          <legend>{t('stepNumber', { number: index + 1 })}</legend>
          <div className="row">
            <StepFields
              step={step}
              state={state}
              onChange={(next) => setSteps(steps.map((old, i) => (i === index ? next : old)))}
            />
            <button type="button" disabled={index === 0} onClick={() => move(index, index - 1)}>
              {t('moveUp')}
            </button>
            <button type="button" disabled={index === steps.length - 1} onClick={() => move(index, index + 1)}>
              {t('moveDown')}
            </button>
            <button type="button" onClick={() => setSteps(steps.filter((_, i) => i !== index))}>
              {t('remove')}
            </button>
          </div>
        </fieldset>
      ))}
      <div className="row">
        <button
          type="button"
          onClick={() => setSteps([...steps, newStep(state, state.layout.blocks.length > 0 ? 'driveTo' : 'wait')])}
        >
          {t('addStep')}
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={draft.repeat} onChange={({ target }) => setDraft({ ...draft, repeat: target.checked })} />
        {t('repeat')}
      </label>
      <div className="row">
        <button type="submit">{t('save')}</button>
        {plan && (
          <button type="button" onClick={remove}>
            {t('delete')}
          </button>
        )}
      </div>
      {refusal}
    </form>
  );
}

function Plans({ state, send }: { state: State; send: Send }) {
  if (state.config.trains.length === 0) return null;
  return (
    <>
      <h2>{t('plans')}</h2>
      {state.config.trains.map((train) => {
        const plan = state.config.plans.find((other) => other.trainId === train.id);
        return <PlanForm key={JSON.stringify([train.id, plan])} train={train} plan={plan} state={state} send={send} />;
      })}
    </>
  );
}

function MarginForm({ marginMs, send }: { marginMs: number; send: Send }) {
  const [seconds, setSeconds] = useState(String(marginMs / 1000));
  const [refusal, sentSave] = useRefusal();
  const save = () => {
    send({ type: 'saveEngineSettings', marginMs: Math.round(Number(seconds) * 1000) });
    sentSave();
  };
  return (
    <form className="card" aria-label={t('safetyMargin')} onSubmit={submit(save)}>
      <label>
        {t('safetyMarginSeconds')}
        <input
          type="number"
          min={0}
          max={10}
          step={0.1}
          required
          value={seconds}
          onChange={({ target }) => setSeconds(target.value)}
        />
      </label>
      <div className="row">
        <button type="submit">{t('save')}</button>
      </div>
      {refusal}
    </form>
  );
}

function Hardware({ state, send, serverError, connected = true }: Props) {
  const { hasPin } = state.config;
  const [commands, setCommands] = useState(0);
  const counted: Send = (message) => {
    setCommands((count) => count + 1);
    send(message);
  };
  // The keys hold the whole item, so a change made in another browser shows up in the form.
  return (
    <Replies value={{ commands, serverError }}>
      <Devices state={state} send={counted} />

      {state.drivers.some((driver) => driver.driverFields.length > 0) && <h2>{t('driverSettings')}</h2>}
      {state.drivers
        .filter((driver) => driver.driverFields.length > 0)
        .map((driver) => (
          <DriverSettingsForm
            key={JSON.stringify([driver.id, state.config.drivers[driver.id], state.secretsSet[driver.id]])}
            driver={driver}
            state={state}
            send={counted}
            commands={commands}
            serverError={serverError}
            connected={connected}
          />
        ))}

      <Items role="switch" title={t('switches')} state={state} send={counted} />
      <Items role="train" title={t('trains')} state={state} send={counted} />
      <Items role="light" title={t('lights')} state={state} send={counted} />
      <Items role="sensor" title={t('sensors')} state={state} send={counted} />
      <Signals state={state} send={counted} />
      <Plans state={state} send={counted} />

      <h2>{t('safetyMargin')}</h2>
      <MarginForm key={state.config.engine.marginMs} marginMs={state.config.engine.marginMs} send={counted} />

      <h2>{t('pin')}</h2>
      <form
        className="card"
        onSubmit={(event) => {
          event.preventDefault();
          counted({ type: 'setPin', pin: String(new FormData(event.currentTarget).get('pin')) });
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
            <button type="button" onClick={() => counted({ type: 'setPin', pin: null })}>
              {t('removePin')}
            </button>
          )}
        </div>
      </form>
    </Replies>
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
