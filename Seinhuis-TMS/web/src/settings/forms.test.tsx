import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../../../server/src/controller.ts';
import { DRIVER_INFOS } from '../../../server/src/drivers/index.ts';
import type { LightConfig } from '../../../server/src/drivers/types.ts';
import { ItemForm, NewDeviceForm, SignalForm } from './forms.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const hub = { id: 'd1', name: 'Loco hub', driver: 'poweredUp', settings: { hubId: 'h1' } };
const box = { id: 'd2', name: 'Yard box', driver: 'aseries', settings: {} };
const red: LightConfig = { id: 'l1', name: 'Red', deviceId: 'd2', settings: {}, follow: { kind: 'manual' } };

const state: State = {
  config: {
    version: 5,
    plans: [],
    engine: { marginMs: 2000 },
    lights: [red],
    sensors: [],
    signals: [],
    drivers: {},
    devices: [hub, box],
    trains: [],
    switches: [],
    hasPin: false,
  },
  layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [], sensors: [] },
  drivers: [...DRIVER_INFOS],
  devices: {},
  found: {},
  secretsSet: {},
  speeds: {},
  switchPositions: {},
  lights: [],
  signals: [],
  busy: [],
  sensorHits: {},
  engine: { trains: {}, reserved: {} },
  errors: [],
  simulation: null,
};

const form = (name: string) => within(screen.getByRole('form', { name }));
const change = (name: string, label: string, value: string) =>
  fireEvent.change(form(name).getByLabelText(label), { target: { value } });
const submit = (name: string) => fireEvent.submit(screen.getByRole('form', { name }));

describe('onCreated', () => {
  const send = vi.fn();
  const onCreated = vi.fn();
  beforeEach(() => void vi.spyOn(navigator, 'language', 'get').mockReturnValue('en'));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    send.mockReset();
    onCreated.mockReset();
  });

  /** The id of what the one sent command saves. */
  const sentId = (type: string, key: string) => {
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].type).toBe(type);
    return send.mock.calls[0][0][key].id as string;
  };

  it.each([
    ['train', 'New train', 'saveTrain'],
    ['switch', 'New switch', 'saveSwitch'],
  ] as const)('reports the id of a new %s', (role, name, type) => {
    render(<ItemForm role={role} state={state} send={send} onCreated={onCreated} />);
    submit(name);
    expect(onCreated.mock.calls).toEqual([[sentId(type, role)]]);
  });

  it('reports the id of a new signal with a light', () => {
    render(<SignalForm state={state} send={send} onCreated={onCreated} />);
    change('New signal', 'Stop', 'l1');
    submit('New signal');
    expect(onCreated.mock.calls).toEqual([[sentId('saveSignal', 'signal')]]);
  });

  it('reports the id of a new signal without a light, as it is sent', () => {
    render(<SignalForm state={state} send={send} onCreated={onCreated} />);
    submit('New signal');
    expect(onCreated.mock.calls).toEqual([[sentId('saveSignal', 'signal')]]);
  });

  it('reports the id of a new device', () => {
    render(<NewDeviceForm state={state} send={send} onCreated={onCreated} />);
    change('Add device', 'Driver', 'mqtt');
    submit('Add device');
    expect(onCreated.mock.calls).toEqual([[sentId('saveDevice', 'device')]]);
  });

  it('starts a new device with the given driver and its defaults', () => {
    render(<NewDeviceForm state={state} send={send} driver="mqtt" />);
    expect((form('Add device').getByLabelText('Driver') as HTMLSelectElement).value).toBe('mqtt');
    change('Add device', 'Board name', 'b2');
    submit('Add device');
    expect(send.mock.calls).toEqual([
      [{
        type: 'saveDevice',
        device: { id: expect.any(String), name: '', driver: 'mqtt', settings: { board: 'b2', answerMs: 2000 } },
      }],
    ]);
  });
});
