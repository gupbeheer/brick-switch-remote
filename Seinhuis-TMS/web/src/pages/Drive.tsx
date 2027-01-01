import { useEffect, useReducer, useRef, useState } from 'react';
import type { State } from '../../../server/src/controller.ts';
import type { DeviceConfig, Step, Timing } from '../../../server/src/drivers/types.ts';
import { isTyping } from '../components/EmergencyStop.tsx';
import { DeviceActions, DeviceStatusLine } from '../components/Device.tsx';
import { timingCells, timingKey } from '../../../server/src/engine/estimate.ts';
import { cellLabel } from '../../../server/src/layout/geometry.ts';
import { ASPECTS } from '../../../server/src/lights.ts';
import { deviceName, findDevice, isReady } from '../device.ts';
import { t } from '../i18n/i18n.ts';
import { serverText } from '../i18n/serverText.ts';
import { DriveTrack } from '../track/DriveTrack.tsx';
import { TRAIN_COLORS } from '../track/TrackDrawing.tsx';
import type { Send } from '../useServer.ts';

type Train = State['config']['trains'][number];

/** Follows the server, except while the user is moving it. */
function SpeedSlider(props: { label: string; speed: number; disabled: boolean; onSpeed: (percent: number) => void }) {
  const [value, setValue] = useState(props.speed);
  const moving = useRef(false);
  useEffect(() => {
    if (!moving.current) setValue(props.speed);
  }, [props.speed]);
  const release = () => {
    moving.current = false;
  };

  return (
    <>
      <p>{t('speedValue', { percent: value })}</p>
      <input
        type="range"
        min={-100}
        max={100}
        aria-label={props.label}
        value={value}
        disabled={props.disabled}
        onChange={(event) => {
          moving.current = true;
          setValue(event.target.valueAsNumber);
          props.onSpeed(event.target.valueAsNumber);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyUp={release}
        onBlur={release}
      />
    </>
  );
}

const driverOf = (state: State, device: DeviceConfig) => state.drivers.find(({ id }) => id === device.driver)!;

/** Whether the device is set to something its driver has not found, such as a hub after a restart. */
function notFound(state: State, device: DeviceConfig): boolean {
  const found = state.found[device.driver] ?? [];
  return driverOf(state, device).deviceFields.some(
    (field) => field.type === 'found' && !found.some(({ id }) => id === device.settings[field.key]),
  );
}

type EngineTrain = State['engine']['trains'][string];

const IDLE: EngineTrain = {
  place: null, at: null, run: 'idle', step: null, waiting: null, manualSwitch: null, backwards: false,
  lost: null, suggestion: null,
};
const engineOf = (state: State, trainId: string): EngineTrain => state.engine.trains[trainId] ?? IDLE;

/** What a step of a plan does, as text. */
function actionText(state: State, step: Step): string {
  if (step.kind === 'wait') return t('drive.stepWait', { seconds: step.seconds });
  if (step.kind === 'reverse') return t('drive.stepReverse');
  const block = state.layout.blocks.find((item) => item.id === step.blockId);
  return t('drive.stepDriveTo', { block: block?.name || t('unnamed') });
}

/** The current step of a running plan, as text. */
function stepText(state: State, trainId: string, step: number | null): string | null {
  if (step === null) return null;
  const current = state.config.plans.find((plan) => plan.trainId === trainId)?.steps[step];
  if (!current) return null;
  return t('drive.step', { number: step + 1, action: actionText(state, current) });
}

/** By place on the keyboard: a press in time matters, and a mouse is slow. Not Stop: a slip would end the run. */
const CALIBRATION_KEYS: Record<string, 'passing' | 'atStop'> = {
  Digit1: 'passing', Numpad1: 'passing', Digit2: 'atStop', Numpad2: 'atStop',
};

/** Marks the calibration of this train by key; with null the keys are off. */
function useCalibrationKeys(trainId: string | null, send: Send): void {
  useEffect(() => {
    if (trainId === null) return;
    function onKey(event: KeyboardEvent): void {
      const mark = CALIBRATION_KEYS[event.code];
      if (!mark || event.repeat || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      event.preventDefault();
      send({ type: 'calibrate', trainId: trainId!, mark });
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [trainId, send]);
}

interface EngineProps {
  train: Train;
  state: State;
  send: Send;
  placing: boolean;
  /** Whether the calibration keys work for this train. */
  keys: boolean;
  onPlace: () => void;
  /** Opens the plan of this train in Settings. */
  onPlan: () => void;
  /** The `timingKey` of the time whose squares are lit, if it is one of this train. */
  lit: string | null;
  onGrid: (action: GridAction) => void;
}

const SUMMARY_STYLE = { minHeight: 44, display: 'list-item', alignContent: 'center', cursor: 'pointer' } as const;

/** The steps of the train's plan, with the one that runs in bold. */
function Plan({ train, state }: { train: Train; state: State }) {
  const plan = state.config.plans.find((item) => item.trainId === train.id);
  if (!plan) return null;
  const { step: current } = engineOf(state, train.id);
  return (
    <details>
      <summary style={SUMMARY_STYLE}>{t('drive.plan')}</summary>
      <ol style={{ margin: 0 }}>
        {plan.steps.map((step, index) => {
          const text = actionText(state, step);
          return (
            <li key={index} aria-current={index === current ? 'step' : undefined}>
              {index === current ? <strong>{text}</strong> : text}
            </li>
          );
        })}
      </ol>
      {plan.repeat && <p>{t('repeat')}</p>}
    </details>
  );
}

/** How much a press changes a time: a few centimetres on the track at most. */
const ADJUST_MS = 50;
const TIMING_KINDS: readonly Timing['kind'][] = ['stop', 'start', 'block'];

/** The square of a port key "x,y,point", as a person reads it. */
function squareOf(port: string | null): string {
  const [x, y] = (port ?? '').split(',').map(Number);
  return cellLabel({ x, y });
}

/** The train's times, to make them longer or shorter by hand; also while a plan runs. */
function Times({ train, state, send, lit, onGrid }: Pick<EngineProps, 'train' | 'state' | 'send' | 'lit' | 'onGrid'>) {
  const trainId = train.id;
  const [open, setOpen] = useState(false);
  // A time of a block that is no longer drawn is not used.
  const rows = state.layout.blocks.flatMap((block) =>
    TIMING_KINDS.flatMap((kind) =>
      train.timings.filter((timing) => timing.blockId === block.id && timing.kind === kind).map((timing) => ({ block, timing })),
    ),
  );
  const shown = open && rows.length > 0;
  // Also closed when they disappear, such as when a calibration starts.
  useEffect(() => {
    if (!shown) return;
    onGrid({ trainId, open: true });
    return () => onGrid({ trainId, open: false });
  }, [shown, trainId, onGrid]);
  if (rows.length === 0) return null;
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary style={SUMMARY_STYLE}>{t('drive.times')}</summary>
      <p>{t('drive.timesHelp')}</p>
      <p>{t('drive.squares')}</p>
      {rows.map(({ block, timing }) => {
        const { blockId, kind, from, to, ms } = timing;
        const key = timingKey(timing);
        const label = t(`drive.time.${kind}`, { block: block.name || t('unnamed'), from: squareOf(from), to: squareOf(to) });
        const adjust = (byMs: number) => () =>
          send({ type: 'adjustTiming', trainId: train.id, timing: { blockId, kind, from, to }, byMs });
        return (
          <div key={key} className="line" role="group" aria-label={label}>
            <button
              type="button"
              aria-pressed={lit === key}
              style={{ flex: '1 1 8rem', textAlign: 'left' }}
              onClick={() => onGrid({ trainId, light: lit === key ? null : key })}
            >
              {label}
            </button>
            <button type="button" aria-label={t('drive.shorter')} onClick={adjust(-ADJUST_MS)}>
              −
            </button>
            <span style={{ minWidth: '4rem', textAlign: 'center' }}>{t('drive.seconds', { seconds: (ms / 1000).toFixed(2) })}</span>
            <button type="button" aria-label={t('drive.longer')} onClick={adjust(ADJUST_MS)}>
              +
            </button>
          </div>
        );
      })}
    </details>
  );
}

/** Placing the train, running its plan and calibrating it. */
function EngineControls({ train, state, send, placing, keys, onPlace, onPlan, lit, onGrid }: EngineProps) {
  const engine = engineOf(state, train.id);
  const { run, place, manualSwitch, lost, suggestion } = engine;
  const trainId = train.id;
  const idle = run === 'idle';
  const placed = idle && place !== null;
  const step = stepText(state, trainId, engine.step);
  const button = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick}>
      {t(label)}
    </button>
  );
  const sensorName = (sensorId: string) =>
    state.config.sensors.find((sensor) => sensor.id === sensorId)?.name || sensorId;
  const name = train.name || t('unnamed');
  const remove = () => {
    // A lost train's blocks are released wherever it is, so the user has to look first.
    if (lost && !window.confirm(t('drive.removeLostConfirm', { name }))) return;
    send({ type: 'unplaceTrain', trainId });
  };
  const calibrate = (mark: 'start' | 'passing' | 'atStop' | 'stop') => () =>
    send({ type: 'calibrate', trainId, mark });

  return (
    <>
      {lost && <p>{t('drive.lost', { name, sensor: sensorName(lost.sensorId) })}</p>}
      {train.timingsStale && <p>{t('drive.recalibrate')}</p>}
      {suggestion && (
        <>
          <p>
            {t(suggestion.ratio > 1 ? 'drive.suggestionSlower' : 'drive.suggestionFaster', {
              name,
              n: Math.round(Math.abs(suggestion.ratio - 1) * 100),
              from: sensorName(suggestion.from),
              to: sensorName(suggestion.to),
            })}
          </p>
          <div className="row">
            {button('drive.adjustTimes', () => send({ type: 'acceptSuggestion', trainId }))}
            {button('dismiss', () => send({ type: 'dismissSuggestion', trainId }))}
          </div>
        </>
      )}
      {step && <p>{step}</p>}
      {engine.waiting && <p>{serverText(engine.waiting)}</p>}
      {manualSwitch && (
        <>
          <p>
            {t('drive.throwByHand', { position: t(manualSwitch.position).toLowerCase() })}
          </p>
          <div className="row">{button('drive.done', () => send({ type: 'confirmManualSwitch', trainId }))}</div>
        </>
      )}
      {placing && <p>{t('drive.tapStopPoint')}</p>}
      <div className="row">
        {(idle || placing || lost) && (
          <button type="button" aria-pressed={placing} onClick={onPlace}>
            {t('drive.place')}
          </button>
        )}
        {(placed || lost) && button('remove', remove)}
        {placed &&
          state.config.plans.some((plan) => plan.trainId === trainId) &&
          button('drive.start', () => send({ type: 'startPlan', trainId }))}
        {run === 'plan' && button('drive.pause', () => send({ type: 'pausePlan', trainId }))}
        {run === 'paused' && (
          // A lost train has to be placed first.
          <button type="button" disabled={lost !== null} onClick={() => send({ type: 'resumePlan', trainId })}>
            {t('drive.resume')}
          </button>
        )}
        {(run === 'plan' || run === 'paused') && button('stop', () => send({ type: 'stopPlan', trainId }))}
        {placed && button('drive.calibrate', calibrate('start'))}
        {run === 'calibrating' && (
          <>
            {button('drive.passing', calibrate('passing'))}
            {button('drive.atStop', calibrate('atStop'))}
            {button('stop', calibrate('stop'))}
          </>
        )}
      </div>
      {keys && <p>{t('drive.calibrationKeys')}</p>}
      <div className="row">
        <button type="button" onClick={onPlan}>
          {t(state.config.plans.some((plan) => plan.trainId === trainId) ? 'drive.editPlan' : 'newPlan', { name })}
        </button>
      </div>
      <Plan train={train} state={state} />
      {run !== 'calibrating' && <Times train={train} state={state} send={send} lit={lit} onGrid={onGrid} />}
    </>
  );
}

function TrainCard({ stops, ...engineProps }: EngineProps & { stops: number }) {
  const { train, state, send } = engineProps;
  // A plan or calibration drives the train: the server refuses a speed set by hand.
  const idle = engineOf(state, train.id).run === 'idle';
  // The colour of the train in the drawing.
  const color = TRAIN_COLORS[state.config.trains.findIndex(({ id }) => id === train.id) % TRAIN_COLORS.length];
  const device = findDevice(state, train.deviceId)!;
  const driver = driverOf(state, device);
  const ready = isReady(state, device.id);
  const name = train.name || t('unnamed');
  // Counted up by the Stop button, like `stops` by the emergency stop.
  const [stopped, setStopped] = useState(0);
  // A device that also has switches has its buttons in the list of devices.
  const actions = !ready && !driver.roles.includes('switch') && !notFound(state, device);

  return (
    <div className="card">
      <h3>
        <span
          aria-hidden="true"
          style={{
            display: 'inline-block',
            width: '0.8em',
            height: '0.8em',
            marginRight: '0.4em',
            borderRadius: '50%',
            backgroundColor: color,
          }}
        />
        {name}
      </h3>
      <DeviceStatusLine device={device} state={state} />
      {!ready && <p>{t('drive.deviceNotReady', { name: deviceName(device) })}</p>}
      {/* A new slider after a stop ends a drag in progress, which would start the train again. */}
      <SpeedSlider
        key={`${stops}:${stopped}`}
        label={t('speed', { name })}
        speed={state.speeds[train.id] ?? 0}
        disabled={!ready || !idle}
        onSpeed={(percent) => send({ type: 'setSpeed', trainId: train.id, percent })}
      />
      <div className="row">
        {idle && (
          <button
            type="button"
            onClick={() => {
              setStopped(stopped + 1);
              send({ type: 'setSpeed', trainId: train.id, percent: 0 });
            }}
          >
            {t('stop')}
          </button>
        )}
        {actions && <DeviceActions device={device} state={state} send={send} />}
      </div>
      <EngineControls {...engineProps} />
    </div>
  );
}

type Light = State['lights'][number];
type Signal = State['signals'][number];

/** A toggle for a manual light; otherwise what switches it: a signal, a switch or a train. */
function LightRow({ light, state, send }: { light: Light; state: State; send: Send }) {
  const name = light.name || t('light');
  const signal = state.config.signals.find((item) => Object.values(item.lights).includes(light.id));
  const { follow } = light;

  function control() {
    if (signal) return <p>{t('inSignal', { name: signal.name || t('signal') })}</p>;
    if (follow.kind !== 'manual') {
      const followed =
        follow.kind === 'switch'
          ? state.config.switches.find((item) => item.id === follow.switchId)
          : state.config.trains.find((item) => item.id === follow.trainId);
      return <p>{t('follows', { name: followed?.name || t('unnamed') })}</p>;
    }
    return (
      <button
        type="button"
        aria-pressed={light.on}
        disabled={!light.ready}
        onClick={() => send({ type: 'setLight', lightId: light.id, on: !light.on })}
      >
        {t('on')}
      </button>
    );
  }

  return (
    <div className="line" role="group" aria-label={name}>
      <h3>{name}</h3>
      {control()}
    </div>
  );
}

/** The aspect of a signal, with a button per aspect it offers when it is manual. */
function SignalRow({ signal, state, send }: { signal: Signal; state: State; send: Send }) {
  const name = signal.name || t('signal');
  const { lights } = state.config.signals.find((item) => item.id === signal.id)!;
  // Stop and go always, caution only with a light, as in nextAspect.
  const offered = ASPECTS.filter((aspect) => aspect !== 'caution' || lights.caution !== undefined);

  return (
    <div className="line" role="group" aria-label={name}>
      <h3>{name}</h3>
      <p>
        {t('aspect')}: {t(`aspect.${signal.aspect}`)}
      </p>
      {signal.mode === 'manual' &&
        offered.map((aspect) => (
          <button
            key={aspect}
            type="button"
            aria-pressed={signal.aspect === aspect}
            onClick={() => send({ type: 'setSignal', signalId: signal.id, aspect })}
          >
            {t(`aspect.${aspect}`)}
          </button>
        ))}
    </div>
  );
}

interface Grid {
  /** `auto`: on for as long as any times are open. */
  shown: 'on' | 'off' | 'auto';
  /** How many trains have their times open. */
  open: number;
  /** The time whose squares are lit, by its `timingKey`. */
  lit: { trainId: string; key: string } | null;
}

/** The button, a time tapped, or the times of a train opened or closed. */
type GridAction = 'toggle' | { trainId: string; light: string | null } | { trainId: string; open: boolean };

function gridReducer(grid: Grid, action: GridAction): Grid {
  const { shown, open, lit } = grid;
  if (action === 'toggle') return { ...grid, shown: shown === 'off' ? 'on' : 'off' };
  const { trainId } = action;
  if ('light' in action) return { ...grid, lit: action.light === null ? null : { trainId, key: action.light } };
  if (action.open) return { ...grid, shown: shown === 'off' ? 'auto' : shown, open: open + 1 };
  return {
    shown: shown === 'auto' && open === 1 ? 'off' : shown,
    open: open - 1,
    lit: lit?.trainId === trainId ? null : lit,
  };
}

interface DriveProps {
  state: State;
  send: Send;
  stops: number;
  /** When `state` came in, on `performance.now()`. */
  receivedAt: number;
  /** Opens the plan of a train in Settings. */
  onPlan?: (trainId: string) => void;
}

export function Drive({ state, send, stops, receivedAt, onPlan }: DriveProps) {
  // The times name squares by their number, so the grid shows with them.
  const [grid, changeGrid] = useReducer(gridReducer, { shown: 'off', open: 0, lit: null });
  const { devices, switches, trains } = state.config;
  const litTiming = trains
    .find(({ id }) => id === grid.lit?.trainId)
    ?.timings.find((timing) => timingKey(timing) === grid.lit?.key);
  /** The train being placed, with where it stood when placing began. */
  const [placing, setPlacing] = useState<{ trainId: string; from: string | null } | null>(null);
  const placeOf = (trainId: string) => {
    const { place } = engineOf(state, trainId);
    return place ? `${place.blockId},${place.x},${place.y},${place.toward}` : null;
  };
  // Placing lasts until the server shows the train at a new place, so a refusal does not end it.
  if (placing) {
    const now = placeOf(placing.trainId);
    if ((now !== null && now !== placing.from) || !trains.some(({ id }) => id === placing.trainId)) setPlacing(null);
  }
  // With two trains calibrating, a key would not say which one it is for.
  const calibrating = trains.filter(({ id }) => engineOf(state, id).run === 'calibrating');
  const keysFor = calibrating.length === 1 ? calibrating[0].id : null;
  useCalibrationKeys(keysFor, send);
  // Drivers that have to look for a train's device before it can be connected.
  const searching = state.drivers.filter(
    (driver) =>
      driver.driverActions.length > 0 &&
      trains.some((train) => {
        const device = findDevice(state, train.deviceId)!;
        return device.driver === driver.id && !isReady(state, device.id) && notFound(state, device);
      }),
  );
  // Devices of switches, such as boxes to pair.
  const switching = devices.filter((device) => {
    const driver = driverOf(state, device);
    return driver.roles.includes('switch') && driver.deviceActions.length > 0;
  });

  // Switches in the drawing are thrown there; the others need a card to stay reachable.
  const unlinked = switches.filter((item) => !state.layout.cells.some((cell) => cell.switchId === item.id));

  return (
    <>
      <DriveTrack
        state={state}
        send={send}
        receivedAt={receivedAt}
        placing={placing?.trainId ?? null}
        grid={grid.shown !== 'off'}
        onGrid={() => changeGrid('toggle')}
        marked={litTiming && { key: `${grid.lit!.trainId} ${grid.lit!.key}`, cells: timingCells(state.layout, litTiming) }}
      />

      <h2>{t('trains')}</h2>
      {trains.length === 0 && <p>{t('noTrains')}</p>}
      {searching.map((driver) => (
        <p key={driver.id}>
          {driver.driverActions.map((action) => (
            <button key={action} type="button" onClick={() => send({ type: 'driverAction', driver: driver.id, action })}>
              {t(`drivers.${driver.id}.actions.${action}`)}
            </button>
          ))}
        </p>
      ))}
      {trains.map((train) => (
        <TrainCard
          key={train.id}
          train={train}
          state={state}
          send={send}
          stops={stops}
          placing={placing?.trainId === train.id}
          keys={keysFor === train.id}
          onPlan={() => onPlan?.(train.id)}
          lit={grid.lit?.trainId === train.id ? grid.lit.key : null}
          onGrid={changeGrid}
          onPlace={() =>
            setPlacing(placing?.trainId === train.id ? null : { trainId: train.id, from: placeOf(train.id) })
          }
        />
      ))}

      {(switches.length === 0 || unlinked.length > 0) && <h2>{t('switches')}</h2>}
      {switches.length === 0 && <p>{t('noSwitches')}</p>}
      {unlinked.map((item) => {
        const name = item.name || t('switch');
        const now = state.switchPositions[item.id] ?? null;
        const busy = state.busy.includes(item.id);
        // Pushing a switch to where it already is can break a gear, so first ask how it is now.
        const asking = now === null && !busy;
        const disabled = busy || (!asking && !isReady(state, item.deviceId));
        return (
          <div className="card" key={item.id} role="group" aria-label={name}>
            <h3>{name}</h3>
            <div className="row">
              {(['straight', 'turn'] as const).map((position) => (
                <button
                  key={position}
                  type="button"
                  aria-pressed={now === position}
                  // Settings has buttons that throw it either way.
                  disabled={disabled || now === position}
                  onClick={() => send({ type: asking ? 'setSwitchPosition' : 'throwSwitch', switchId: item.id, position })}
                >
                  {t(asking ? `drive.now.${position}` : position)}
                </button>
              ))}
            </div>
            {/* Below the buttons, so that they stay in place when it goes. */}
            {asking && <p>{t('drive.howIsItNow')}</p>}
          </div>
        );
      })}

      {state.lights.length > 0 && (
        <>
          <h2>{t('lights')}</h2>
          <div className="card">
            {state.lights.map((light) => (
              <LightRow key={light.id} light={light} state={state} send={send} />
            ))}
          </div>
        </>
      )}

      {state.signals.length > 0 && (
        <>
          <h2>{t('signals')}</h2>
          <div className="card">
            {state.signals.map((signal) => (
              <SignalRow key={signal.id} signal={signal} state={state} send={send} />
            ))}
          </div>
        </>
      )}

      {switching.length > 0 && <h2>{t('devices')}</h2>}
      {switching.map((device) => (
        <div className="card" key={device.id} role="group" aria-label={deviceName(device)}>
          <h3>{deviceName(device)}</h3>
          <DeviceStatusLine device={device} state={state} />
          <div className="row">
            <DeviceActions device={device} state={state} send={send} />
          </div>
        </div>
      ))}
    </>
  );
}
