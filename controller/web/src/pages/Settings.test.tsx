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
      version: 3,
      lights: [],
      signals: [],
      drivers: { mqtt: { boardPassword: '' } },
      devices: [hub, box, board],
      trains: [],
      switches: [points],
      hasPin: false,
    },
    layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [] },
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
    lights: [],
    signals: [],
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
    ['en', 'Loco hub', 'Not connected · Battery 55%', 'Connect', 'Yard box', 'Paired', 'Pair again', 'Station board', 'Offline'],
    ['nl', 'Loco hub', 'Niet verbonden · Batterij 55%', 'Verbinden', 'Yard box', 'Gekoppeld', 'Opnieuw koppelen', 'Station board', 'Offline'],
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

  it('offers no Connect for a connected hub', () => {
    settings({ devices: { ...state().devices, d1: { ready: true, status: 'connected' } } });
    expect(form('Loco hub').queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it.each([
    ['en', 'Connecting…', 'Pairing…'],
    ['nl', 'Verbinden…', 'Koppelen…'],
  ])('shows that the action of a busy device is running (%s)', (language, connecting, pairing) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    settings({ busy: ['d1', 'd2'] });
    for (const [device, name] of [['Loco hub', connecting], ['Yard box', pairing]] as const) {
      expect((form(device).getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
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

  const page = (send: () => void, shown: State, serverError: string | null = null, connected = true) => (
    <Settings state={shown} send={send} serverError={serverError} connected={connected} />
  );
  const set = { secretsSet: { mqtt: ['boardPassword'] } };
  const password = () => field('MQTT board', 'Board password').value;
  const typePassword = (value: string) => {
    change(form('MQTT board'), 'Board password', value);
    submit('MQTT board');
  };

  it('clears a typed password only when the server has accepted it', () => {
    const send = vi.fn();
    const first = state(set);
    const { rerender } = render(page(send, first));
    typePassword('correct horse');
    expect(send.mock.calls).toEqual([
      [{ type: 'saveDriverSettings', driver: 'mqtt', settings: { boardPassword: 'correct horse' } }],
    ]);
    expect(password()).toBe('correct horse');
    rerender(page(send, first));
    expect(password()).toBe('correct horse');
    rerender(page(send, state(set)));
    expect(password()).toBe('');
  });

  it('keeps a typed password that the server refuses', () => {
    const send = vi.fn();
    const first = state(set);
    const { rerender } = render(page(send, first));
    typePassword('short');
    rerender(page(send, first, 'password too short'));
    expect(password()).toBe('short');
    // A later state says nothing about the refused save.
    rerender(page(send, state(set), 'password too short'));
    expect(password()).toBe('short');
  });

  it('keeps the field empty when another command is refused after an accepted save', () => {
    const send = vi.fn();
    const { rerender } = render(page(send, state(set)));
    typePassword('correct horse');
    const accepted = state(set);
    rerender(page(send, accepted));
    fireEvent.click(form('Loco hub').getByRole('button', { name: 'Connect' }));
    rerender(page(send, accepted, 'no such hub'));
    expect(password()).toBe('');
  });

  it('does not put the password back for an error after another command', () => {
    const send = vi.fn();
    const first = state(set);
    const { rerender } = render(page(send, first));
    typePassword('correct horse');
    fireEvent.click(form('Loco hub').getByRole('button', { name: 'Connect' }));
    // The other command can be refused before the save is answered.
    rerender(page(send, first, 'no such hub'));
    rerender(page(send, state(set), 'no such hub'));
    expect(password()).toBe('');
  });

  it('keeps a typed password when the connection is lost before the answer', () => {
    const send = vi.fn();
    const first = state(set);
    const { rerender } = render(page(send, first));
    typePassword('correct horse');
    rerender(page(send, first, null, false));
    rerender(page(send, state(set)));
    expect(password()).toBe('correct horse');
  });

  it.each([
    ['en', 'MQTT board', 'Clear', 'Clear board password? Whatever uses it will have to log in again.'],
    ['nl', 'MQTT-bord', 'Wissen', 'Bordwachtwoord wissen? Alles wat het gebruikt, moet opnieuw inloggen.'],
  ])('asks before clearing the board password (%s)', (language, name, button, question) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const send = settings(set);
    fireEvent.click(form(name).getByRole('button', { name: button }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(form(name).getByRole('button', { name: button }));
    expect(confirm.mock.calls).toEqual([[question], [question]]);
    expect(send.mock.calls).toEqual([
      [{ type: 'saveDriverSettings', driver: 'mqtt', settings: { boardPassword: null } }],
    ]);
  });

  it('has no row for actions on a device without them', () => {
    settings({ devices: { ...state().devices, d1: { ready: true, status: 'connected' } } });
    const empty = (name: string) =>
      [...screen.getByRole('form', { name }).querySelectorAll('.row')].filter((row) => !row.firstChild);
    expect(empty('Station board')).toEqual([]);
    expect(empty('Loco hub')).toEqual([]);
  });

  it('does not add a board without a board name', () => {
    const send = settings();
    change(form('Add device'), 'Driver', 'mqtt');
    const name = field('Add device', 'Board name');
    expect([name.required, name.validity.valueMissing]).toEqual([true, true]);
    fireEvent.click(form('Add device').getByRole('button', { name: 'Add' }));
    expect(send).not.toHaveBeenCalled();
    change(form('Add device'), 'Board name', 'b2');
    fireEvent.click(form('Add device').getByRole('button', { name: 'Add' }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not require a secret, which keeps its value when empty', () => {
    settings(set);
    expect(field('MQTT board', 'Board password').required).toBe(false);
  });
});
