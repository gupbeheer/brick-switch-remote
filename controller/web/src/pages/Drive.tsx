import { useEffect, useRef, useState } from 'react';
import type { State } from '../../../server/src/controller.ts';
import type { DeviceConfig } from '../../../server/src/drivers/types.ts';
import { DeviceActions, DeviceStatusLine } from '../components/Device.tsx';
import { ASPECTS } from '../../../server/src/lights.ts';
import { deviceName, findDevice, isReady } from '../device.ts';
import { t } from '../i18n/i18n.ts';
import { DriveTrack } from '../track/DriveTrack.tsx';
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

function TrainCard({ train, state, send, stops }: { train: Train; state: State; send: Send; stops: number }) {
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
      <h3>{name}</h3>
      <DeviceStatusLine device={device} state={state} />
      {!ready && <p>{t('drive.deviceNotReady', { name: deviceName(device) })}</p>}
      {/* A new slider after a stop ends a drag in progress, which would start the train again. */}
      <SpeedSlider
        key={`${stops}:${stopped}`}
        label={t('speed', { name })}
        speed={state.speeds[train.id] ?? 0}
        disabled={!ready}
        onSpeed={(percent) => send({ type: 'setSpeed', trainId: train.id, percent })}
      />
      <div className="row">
        <button
          type="button"
          onClick={() => {
            setStopped(stopped + 1);
            send({ type: 'setSpeed', trainId: train.id, percent: 0 });
          }}
        >
          {t('stop')}
        </button>
        {actions && <DeviceActions device={device} state={state} send={send} />}
      </div>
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
      <div className="row">
        <button
          type="button"
          aria-pressed={light.on}
          disabled={!light.ready}
          onClick={() => send({ type: 'setLight', lightId: light.id, on: !light.on })}
        >
          {t('on')}
        </button>
      </div>
    );
  }

  return (
    <div className="row" role="group" aria-label={name}>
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
    <div role="group" aria-label={name}>
      <div className="row">
        <h3>{name}</h3>
        <p>
          {t('aspect')}: {t(`aspect.${signal.aspect}`)}
        </p>
      </div>
      {signal.mode === 'manual' && (
        <div className="row">
          {offered.map((aspect) => (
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
      )}
    </div>
  );
}

export function Drive({ state, send, stops }: { state: State; send: Send; stops: number }) {
  const { devices, switches, trains } = state.config;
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
      <DriveTrack state={state} send={send} />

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
        <TrainCard key={train.id} train={train} state={state} send={send} stops={stops} />
      ))}

      {(switches.length === 0 || unlinked.length > 0) && <h2>{t('switches')}</h2>}
      {switches.length === 0 && <p>{t('noSwitches')}</p>}
      {unlinked.map((item) => {
        const name = item.name || t('switch');
        const disabled = !isReady(state, item.deviceId) || state.busy.includes(item.id);
        return (
          <div className="card" key={item.id} role="group" aria-label={name}>
            <h3>{name}</h3>
            <div className="row">
              {(['straight', 'turn'] as const).map((position) => (
                <button
                  key={position}
                  type="button"
                  aria-pressed={state.switchPositions[item.id] === position}
                  disabled={disabled}
                  onClick={() => send({ type: 'throwSwitch', switchId: item.id, position })}
                >
                  {t(position)}
                </button>
              ))}
            </div>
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
