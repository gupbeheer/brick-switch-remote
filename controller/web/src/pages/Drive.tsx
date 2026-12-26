import { useEffect, useRef, useState } from 'react';
import type { State } from '../../../server/src/controller.ts';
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

function TrainCard({ train, state, send, stops }: { train: Train; state: State; send: Send; stops: number }) {
  const hub = state.hubs.find(({ id }) => id === train.hubId);
  const busy = state.busy.includes(train.hubId);
  const name = train.name || t('unnamed');
  // Counted up by the Stop button, like `stops` by the emergency stop.
  const [stopped, setStopped] = useState(0);

  return (
    <div className="card">
      <h3>{name}</h3>
      <p>
        {t(!hub ? 'hubNotFound' : hub.connected ? 'hubConnected' : 'hubNotConnected')}
        {hub?.battery != null && ` · ${t('battery', { percent: hub.battery })}`}
      </p>
      {/* A new slider after a stop ends a drag in progress, which would start the train again. */}
      <SpeedSlider
        key={`${stops}:${stopped}`}
        label={t('speed', { name })}
        speed={state.speeds[train.id] ?? 0}
        disabled={!hub?.connected}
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
        {hub && !hub.connected && (
          <button type="button" disabled={busy} onClick={() => send({ type: 'connectHub', hubId: hub.id })}>
            {t(busy ? 'connecting' : 'connect')}
          </button>
        )}
      </div>
    </div>
  );
}

export function Drive({ state, send, stops }: { state: State; send: Send; stops: number }) {
  const { boxes, switches, trains } = state.config;
  // After a restart of the server the hubs have to be found again.
  const missingHub = trains.some((train) => !state.hubs.some((hub) => hub.id === train.hubId));

  // Switches in the drawing are thrown there; the others need a card to stay reachable.
  const unlinked = switches.filter((item) => !state.layout.cells.some((cell) => cell.switchId === item.id));

  return (
    <>
      <DriveTrack state={state} send={send} />

      <h2>{t('trains')}</h2>
      {trains.length === 0 && <p>{t('noTrains')}</p>}
      {missingHub && (
        <p>
          <button type="button" onClick={() => send({ type: 'scanHubs' })}>
            {t('scan')}
          </button>
        </p>
      )}
      {trains.map((train) => (
        <TrainCard key={train.id} train={train} state={state} send={send} stops={stops} />
      ))}

      {(switches.length === 0 || unlinked.length > 0) && <h2>{t('switches')}</h2>}
      {switches.length === 0 && <p>{t('noSwitches')}</p>}
      {unlinked.map((item) => {
        const name = item.name || t('switch');
        const disabled = !state.pairedBoxes.includes(item.boxId) || state.busy.includes(item.id);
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

      <h2>{t('boxes')}</h2>
      {boxes.length === 0 && <p>{t('noBoxes')}</p>}
      {boxes.map((box) => {
        const paired = state.pairedBoxes.includes(box.id);
        const busy = state.busy.includes(box.id);
        return (
          <div className="card" key={box.id} role="group" aria-label={box.name || t('box')}>
            <h3>{box.name || t('box')}</h3>
            <p>{t(paired ? 'paired' : 'notPaired')}</p>
            <div className="row">
              <button type="button" disabled={busy} onClick={() => send({ type: 'pairBox', boxId: box.id })}>
                {t(busy ? 'pairing' : paired ? 'pairAgain' : 'pair')}
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}
