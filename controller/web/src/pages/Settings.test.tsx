import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../../../server/src/controller.ts';
import { DRIVER_INFOS } from '../../../server/src/drivers/index.ts';
import { Settings } from './Settings.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const hub = { id: 'd1', name: 'Loco hub', driver: 'poweredUp', settings: { hubId: 'h1' } };
const box = { id: 'd2', name: 'Yard box', driver: 'aseries', settings: {} };
const board = { id: 'd3', name: 'Station board', driver: 'mqtt', settings: { board: 'b1', answerMs: 2000 } };
const points = {
  id: 's1', name: 'Yard entry', deviceId: 'd2', settings: { output: 'B', power: 80, ms: 90, straightIsForward: false },
};

function state(changes: Partial<State> = {}): State {
  return {
    config: {
      version: 2,
      drivers: { mqtt: { boardPassword: '' } },
      devices: [hub, box, board],
      trains: [],
      switches: [points],
      hasPin: false,
    },
    layout: { version: 0, width: 8, height: 6, cells: [], blocks: [] },
    drivers: [...DRIVER_INFOS],
    devices: {
      d1: { ready: false, status: 'disconnected', battery: 55 },
      d2: { ready: true, status: 'paired' },
      d3: { ready: false, status: 'offline' },
    },
    found: { poweredUp: [{ id: 'h1', name: 'Red hub' }] },
    secretsSet: { mqtt: [] },
    speeds: {},
    switchPositions: {},
    busy: [],
    errors: [],
    ...changes,
  };
}

function settings(changes?: Partial<State>) {
  const send = vi.fn();
  render(<Settings state={state(changes)} send={send} serverError={null} />);
  return send;
}

const form = (name: string) => within(screen.getByRole('form', { name }));
const change = (scope: ReturnType<typeof form>, label: string, value: string) =>
  fireEvent.change(scope.getByLabelText(label), { target: { value } });
const field = (name: string, label: string) => form(name).getByLabelText(label) as HTMLInputElement;
const submit = (name: string) => fireEvent.submit(screen.getByRole('form', { name }));

describe('Settings hardware', () => {
  beforeEach(() => void vi.spyOn(navigator, 'language', 'get').mockReturnValue('en'));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('asks for the driver, then adds a device with its defaults and what was typed', () => {
    const send = settings();
    expect(form('Add device').queryByLabelText('Name')).toBeNull();
    change(form('Add device'), 'Driver', 'mqtt');
    change(form('Add device'), 'Name', 'Depot board');
    change(form('Add device'), 'Board name', 'b2');
    submit('Add device');
    expect(send.mock.calls).toEqual([
      [{
        type: 'saveDevice',
        device: { id: expect.any(String), name: 'Depot board', driver: 'mqtt', settings: { board: 'b2', answerMs: 2000 } },
      }],
    ]);
    // Emptied for the next one.
    expect(form('Add device').queryByLabelText('Name')).toBeNull();
  });

  it('saves and deletes a device', () => {
    const send = settings();
    change(form('Station board'), 'Answer time (ms)', '3000');
    submit('Station board');
    fireEvent.click(form('Station board').getByRole('button', { name: 'Delete' }));
    expect(send.mock.calls).toEqual([
      [{ type: 'saveDevice', device: { ...board, settings: { board: 'b1', answerMs: 3000 } } }],
      [{ type: 'deleteDevice', id: 'd3' }],
    ]);
  });

  it.each([
    ['en', 'Loco hub', 'Not connected · Battery 55%', 'Connect', 'Yard box', 'Paired', 'Pair', 'Station board', 'Offline'],
    ['nl', 'Loco hub', 'Niet verbonden · Batterij 55%', 'Verbinden', 'Yard box', 'Gekoppeld', 'Koppelen', 'Station board', 'Offline'],
  ])('shows the status and actions of each device (%s)', (language, a, aStatus, aAction, b, bStatus, bAction, c, cStatus) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    const send = settings();
    expect(form(a).getByText(aStatus)).toBeTruthy();
    expect(form(b).getByText(bStatus)).toBeTruthy();
    expect(form(c).getByText(cStatus)).toBeTruthy();
    fireEvent.click(form(a).getByRole('button', { name: aAction }));
    fireEvent.click(form(b).getByRole('button', { name: bAction }));
    expect(send.mock.calls).toEqual([
      [{ type: 'deviceAction', deviceId: 'd1', action: 'connect' }],
      [{ type: 'deviceAction', deviceId: 'd2', action: 'pair' }],
    ]);
  });

  it('disables the actions of a busy device', () => {
    settings({ busy: ['d1'] });
    expect((form('Loco hub').getByRole('button', { name: 'Connect' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('scans for hubs, also before there is a device', () => {
    const send = settings({ config: { ...state().config, devices: [], switches: [] } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan for hubs' }));
    expect(send.mock.calls).toEqual([[{ type: 'driverAction', driver: 'poweredUp', action: 'scan' }]]);
    expect(screen.getByText('Found: Red hub')).toBeTruthy();
    expect(screen.getAllByText('Add a device first.')).toHaveLength(2);
  });

  const devicesOf = (name: string) =>
    [...(field(name, 'Device') as unknown as HTMLSelectElement).options].map((option) => option.textContent);

  it('offers a switch or train only devices whose driver has that role', () => {
    settings();
    expect(devicesOf('New switch')).toEqual(['Yard box', 'Station board']);
    expect(devicesOf('Yard entry')).toEqual(['Yard box', 'Station board']);
    expect(devicesOf('New train')).toEqual(['Loco hub', 'Yard box']);
  });

  it('adds a train with the defaults of its driver', () => {
    const send = settings();
    change(form('New train'), 'Name', 'Cargo');
    change(form('New train'), 'Device', 'd2');
    fireEvent.click(form('New train').getByRole('checkbox', { name: 'Reverse' }));
    submit('New train');
    expect(send).toHaveBeenCalledWith({
      type: 'saveTrain',
      train: { id: expect.any(String), name: 'Cargo', deviceId: 'd2', settings: { output: 'A', reverse: true } },
    });
    expect(field('New train', 'Name').value).toBe('');
  });

  it('resets the settings of a switch that moves to another driver', () => {
    const send = settings();
    expect(field('Yard entry', 'Power (%)').value).toBe('80');
    change(form('Yard entry'), 'Device', 'd3');
    expect(form('Yard entry').queryByLabelText('Power (%)')).toBeNull();
    submit('Yard entry');
    change(form('Yard entry'), 'Device', 'd2');
    submit('Yard entry');
    expect(send.mock.calls).toEqual([
      [{ type: 'saveSwitch', switch: { ...points, deviceId: 'd3', settings: { index: 0 } } }],
      [{ type: 'saveSwitch', switch: points }],
    ]);
  });

  it('keeps the settings of a switch that moves to a device of the same driver', () => {
    const second = { ...box, id: 'd4', name: 'Second box' };
    const send = settings({ config: { ...state().config, devices: [box, second] } });
    change(form('Yard entry'), 'Device', 'd4');
    submit('Yard entry');
    fireEvent.click(form('Yard entry').getByRole('button', { name: 'Delete' }));
    expect(send.mock.calls).toEqual([
      [{ type: 'saveSwitch', switch: { ...points, deviceId: 'd4' } }],
      [{ type: 'deleteSwitch', id: 's1' }],
    ]);
  });

  it('sets and clears the board password', () => {
    const send = settings({ secretsSet: { mqtt: ['boardPassword'] } });
    change(form('MQTT board'), 'Board password', 'correct horse');
    submit('MQTT board');
    expect(field('MQTT board', 'Board password').value).toBe('');
    fireEvent.click(form('MQTT board').getByRole('button', { name: 'Clear' }));
    expect(send.mock.calls).toEqual([
      [{ type: 'saveDriverSettings', driver: 'mqtt', settings: { boardPassword: 'correct horse' } }],
      [{ type: 'saveDriverSettings', driver: 'mqtt', settings: { boardPassword: null } }],
    ]);
  });
});
