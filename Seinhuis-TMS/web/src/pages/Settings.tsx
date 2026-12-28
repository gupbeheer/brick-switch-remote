import { useState } from 'react';
import type { ReactNode } from 'react';
import type { State } from '../../../server/src/controller.ts';
import type { TrainConfig } from '../../../server/src/drivers/types.ts';
import { t } from '../i18n/i18n.ts';
import {
  DeviceForm, DriverSettingsForm, EstimateForm, ITEMS, ItemForm, MarginForm, NewDeviceForm, PinForm, PlanForm, Replies,
  SignalForm, SpeedErrorForm, formKey,
} from '../settings/forms.tsx';
import type { ItemRole } from '../settings/forms.tsx';
import { driverName } from '../settings/tree.ts';
import type { Send } from '../useServer.ts';
import { TrackEditor, mayLeaveEditor } from './TrackEditor.tsx';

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
      <PinForm hasPin={hasPin} send={counted} />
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
