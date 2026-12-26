import { useState } from 'react';
import type { FormEvent } from 'react';
import type { State } from '../../../server/src/controller.ts';
import { t } from '../i18n/i18n.ts';
import type { Send } from '../useServer.ts';
import { TrackEditor, forgetDraft, hasUnsavedDraft, newId } from './TrackEditor.tsx';

type Box = State['config']['boxes'][number];
type Switch = State['config']['switches'][number];
type Train = State['config']['trains'][number];

/** Runs `save` with the fields of the form; a form that adds something is emptied afterwards. */
function submit(save: (fields: FormData) => void, reset = false) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    save(new FormData(event.currentTarget));
    if (reset) event.currentTarget.reset();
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

function NameField({ value }: { value?: string }) {
  return (
    <label>
      {t('name')}
      <input name="name" defaultValue={value} maxLength={40} autoComplete="off" />
    </label>
  );
}

function BoxForm({ box, send }: { box?: Box; send: Send }) {
  const save = (fields: FormData) =>
    send({ type: 'saveBox', box: { id: box?.id ?? newId(), name: String(fields.get('name')), kind: 'aseries' } });
  return (
    <form className="card" aria-label={box?.name || t(box ? 'box' : 'newBox')} onSubmit={submit(save, !box)}>
      {!box && <h3>{t('newBox')}</h3>}
      <NameField value={box?.name} />
      <Buttons onDelete={box && (() => send({ type: 'deleteBox', id: box.id }))} />
    </form>
  );
}

function SwitchForm({ item, boxes, send }: { item?: Switch; boxes: Box[]; send: Send }) {
  const save = (fields: FormData) =>
    send({
      type: 'saveSwitch',
      switch: {
        id: item?.id ?? newId(),
        name: String(fields.get('name')),
        boxId: String(fields.get('boxId')),
        output: fields.get('output') === 'B' ? 'B' : 'A',
        power: Number(fields.get('power')),
        ms: Number(fields.get('ms')),
        straightIsForward: fields.has('straightIsForward'),
      },
    });
  return (
    <form className="card" aria-label={item?.name || t(item ? 'switch' : 'newSwitch')} onSubmit={submit(save, !item)}>
      {!item && <h3>{t('newSwitch')}</h3>}
      <NameField value={item?.name} />
      <div className="row">
        <label>
          {t('box')}
          <select name="boxId" defaultValue={item?.boxId}>
            {boxes.map((box) => (
              <option key={box.id} value={box.id}>
                {box.name || t('box')}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('output')}
          <select name="output" defaultValue={item?.output}>
            <option>A</option>
            <option>B</option>
          </select>
        </label>
      </div>
      <div className="row">
        <label>
          {t('power')}
          <input name="power" type="number" min={1} max={100} required defaultValue={item?.power ?? 60} />
        </label>
        <label>
          {t('runTime')}
          <input name="ms" type="number" min={10} max={2000} required defaultValue={item?.ms ?? 50} />
        </label>
      </div>
      <label className="check">
        <input name="straightIsForward" type="checkbox" defaultChecked={item?.straightIsForward ?? true} />
        {t('straightIsForward')}
      </label>
      <Buttons onDelete={item && (() => send({ type: 'deleteSwitch', id: item.id }))} />
    </form>
  );
}

function TrainForm({ train, hubs, send }: { train?: Train; hubs: State['hubs']; send: Send }) {
  const save = (fields: FormData) =>
    send({
      type: 'saveTrain',
      train: {
        id: train?.id ?? newId(),
        name: String(fields.get('name')),
        hubId: String(fields.get('hubId')),
        port: fields.get('port') === 'B' ? 'B' : 'A',
      },
    });
  // The hub of a saved train stays a choice while it is not found.
  const missing = train && !hubs.some((hub) => hub.id === train.hubId) ? train.hubId : undefined;
  return (
    <form className="card" aria-label={train?.name || t(train ? 'unnamed' : 'newTrain')} onSubmit={submit(save, !train)}>
      {!train && <h3>{t('newTrain')}</h3>}
      <NameField value={train?.name} />
      <div className="row">
        <label>
          {t('hub')}
          {/* The key selects the saved hub again when it is found. */}
          <select key={hubs.map((hub) => hub.id).join()} name="hubId" defaultValue={train?.hubId ?? ''} required>
            {!train && (
              <option value="" disabled>
                {t('chooseHub')}
              </option>
            )}
            {missing !== undefined && <option value={missing}>{`${t('hubNotFound')} (${missing})`}</option>}
            {hubs.map((hub) => (
              <option key={hub.id} value={hub.id}>
                {hub.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('port')}
          <select name="port" defaultValue={train?.port}>
            <option>A</option>
            <option>B</option>
          </select>
        </label>
      </div>
      <Buttons onDelete={train && (() => send({ type: 'deleteTrain', id: train.id }))} />
    </form>
  );
}

function Hardware({ state, send }: { state: State; send: Send }) {
  const { boxes, switches, trains, hasPin } = state.config;
  // The keys hold the whole item, so a change made in another browser shows up in the form.
  return (
    <>
      <h2>{t('boxes')}</h2>
      {boxes.map((box) => (
        <BoxForm key={JSON.stringify(box)} box={box} send={send} />
      ))}
      <BoxForm send={send} />

      <h2>{t('switches')}</h2>
      {switches.map((item) => (
        <SwitchForm key={JSON.stringify(item)} item={item} boxes={boxes} send={send} />
      ))}
      {boxes.length === 0 ? <p>{t('needBox')}</p> : <SwitchForm boxes={boxes} send={send} />}

      <h2>{t('trains')}</h2>
      <div className="card">
        <button type="button" onClick={() => send({ type: 'scanHubs' })}>
          {t('scan')}
        </button>
        <h3>{t('hubs')}</h3>
        {state.hubs.length === 0 && <p>{t('noHubs')}</p>}
        {state.hubs.map((hub) => {
          const busy = state.busy.includes(hub.id);
          return (
            <div className="row" key={hub.id}>
              <span>
                {hub.name} · {t(hub.connected ? 'hubConnected' : 'hubNotConnected')}
              </span>
              {!hub.connected && (
                <button type="button" disabled={busy} onClick={() => send({ type: 'connectHub', hubId: hub.id })}>
                  {t(busy ? 'connecting' : 'connect')}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {trains.map((train) => (
        <TrainForm key={JSON.stringify(train)} train={train} hubs={state.hubs} send={send} />
      ))}
      <TrainForm hubs={state.hubs} send={send} />

      <h2>{t('pin')}</h2>
      <form
        className="card"
        onSubmit={submit((fields) => send({ type: 'setPin', pin: String(fields.get('pin')) }), true)}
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

export function Settings({ state, send, serverError }: { state: State; send: Send; serverError: string | null }) {
  const [tab, setTab] = useState<'general' | 'track'>('general');
  const show = (next: 'general' | 'track') => {
    if (next === tab) return;
    if (tab === 'track' && hasUnsavedDraft()) {
      if (!window.confirm(t('leaveConfirm'))) return;
      forgetDraft();
    }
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
        <Hardware state={state} send={send} />
      ) : (
        <TrackEditor state={state} send={send} serverError={serverError} />
      )}
    </>
  );
}
