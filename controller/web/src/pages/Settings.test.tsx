import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLASS_SPEEDS } from '../../../server/src/layout/geometry.ts';
import type { State } from '../../../server/src/controller.ts';
import { DRIVER_INFOS } from '../../../server/src/drivers/index.ts';
import type { LightConfig, PlanConfig, SignalConfig, TrainConfig } from '../../../server/src/drivers/types.ts';
import { estimateTimings } from '../../../server/src/engine/estimate.ts';
import { Settings } from './Settings.tsx';

// The page works out what an estimate gives, to know when its result is in; the tests choose that.
vi.mock('../../../server/src/engine/estimate.ts', async (importActual) => {
  const actual = await importActual<typeof import('../../../server/src/engine/estimate.ts')>();
  return { ...actual, estimateTimings: vi.fn(() => []) };
});
const estimate = vi.mocked(estimateTimings);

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
      version: 5,
      plans: [],
      engine: { marginMs: 2000 },
      lights: [],
      sensors: [],
      signals: [],
      drivers: { mqtt: { boardPassword: '' } },
      devices: [hub, box, board],
      trains: [],
      switches: [points],
      hasPin: false,
    },
    layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [], sensors: [] },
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
    sensorHits: {},
    engine: { trains: {}, reserved: {} },
    errors: [],
    simulation: null,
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
    expect(screen.getAllByText('Add a device first.')).toHaveLength(4);
  });

  const devicesOf = (name: string) =>
    [...(field(name, 'Device') as unknown as HTMLSelectElement).options].map((option) => option.textContent);

  it('offers a switch or train only devices whose driver has that role', () => {
    settings();
    expect(devicesOf('New switch')).toEqual(['Yard box', 'Station board']);
    expect(devicesOf('Yard entry')).toEqual(['Yard box', 'Station board']);
    expect(devicesOf('New train')).toEqual(['Loco hub', 'Yard box']);
  });

  it('adds a sensor on a device whose driver has the role', () => {
    const send = settings();
    expect(devicesOf('New sensor')).toEqual(['Station board']);
    expect(field('New sensor', 'Ignore repeats within (ms)').value).toBe('2000');
    expect(field('New sensor', 'Sensor number').value).toBe('0');
    change(form('New sensor'), 'Name', 'Gate');
    submit('New sensor');
    expect(send.mock.calls).toEqual([
      [{
        type: 'saveSensor',
        sensor: { id: expect.any(String), name: 'Gate', deviceId: 'd3', settings: { debounceMs: 2000, index: 0 } },
      }],
    ]);
    expect(field('New sensor', 'Name').value).toBe('');
  });

  it('deletes a sensor', () => {
    const gate = { id: 'n1', name: 'Gate', deviceId: 'd3', settings: { debounceMs: 2000, index: 3 } };
    const send = settings({ config: { ...state().config, sensors: [gate] } });
    submit('Gate');
    fireEvent.click(form('Gate').getByRole('button', { name: 'Delete' }));
    expect(send.mock.calls).toEqual([
      [{ type: 'saveSensor', sensor: gate }],
      [{ type: 'deleteSensor', id: 'n1' }],
    ]);
  });

  it('adds a train with the defaults of its driver', () => {
    const send = settings();
    change(form('New train'), 'Name', 'Cargo');
    change(form('New train'), 'Device', 'd2');
    fireEvent.click(form('New train').getByRole('checkbox', { name: 'Reverse' }));
    submit('New train');
    expect(send).toHaveBeenCalledWith({
      type: 'saveTrain',
      train: {
        id: expect.any(String), name: 'Cargo', deviceId: 'd2', settings: { output: 'A', reverse: true },
        classSpeeds: { fast: 80, normal: 60, slow: 40, crawl: 25 }, timings: [], timingsStale: false,
      },
    });
    expect(field('New train', 'Name').value).toBe('');
  });

  it('keeps the class speeds and calibration of a train that is saved again', () => {
    const train: TrainConfig = {
      id: 't1', name: 'Cargo', deviceId: 'd1', settings: { port: 'A' },
      classSpeeds: { fast: 100, normal: 50, slow: 30, crawl: 10 },
      timings: [{ blockId: 'b1', kind: 'stop', from: '1,2,6', to: null, ms: 4200 }],
      timingsStale: true,
    };
    const send = settings({ config: { ...state().config, trains: [train] } });
    submit('Cargo');
    expect(send.mock.calls).toEqual([[{ type: 'saveTrain', train }]]);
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

describe('Settings refusals', () => {
  beforeEach(() => void vi.spyOn(navigator, 'language', 'get').mockReturnValue('en'));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const lamp: LightConfig = { id: 'l1', name: 'Lamp', deviceId: 'd2', settings: {}, follow: { kind: 'manual' } };
  const entry: SignalConfig = { id: 'g1', name: 'Entry', lights: { stop: 'l1' }, mode: 'manual', rules: [] };
  const shown = () => {
    const base = state();
    return state({ config: { ...base.config, lights: [lamp], signals: [entry] } });
  };
  function page(initial: State) {
    const send = vi.fn();
    const view = (next: State, error: string | null) => <Settings state={next} send={send} serverError={error} />;
    const { rerender } = render(view(initial, null));
    return (error: string | null, next = initial) => rerender(view(next, error));
  }
  const alerts = () => screen.queryAllByRole('alert');
  const only = (name: string) => {
    expect(alerts()).toHaveLength(1);
    expect(form(name).getByRole('alert').textContent).toContain('refused!');
  };

  it.each(['Loco hub', 'Yard entry', 'New switch', 'New train', 'Lamp', 'New light', 'Entry', 'New signal'])(
    'shows the refusal of a save under the form %s',
    (name) => {
      const answer = page(shown());
      submit(name);
      expect(alerts()).toHaveLength(0);
      // Something else can change before the reply.
      answer(null, shown());
      answer('refused!', shown());
      only(name);
      // Dismissed at the top, or gone with the next command.
      answer(null);
      expect(alerts()).toHaveLength(0);
    },
  );

  it('shows the refusal under the form that adds a device, emptied as it is', () => {
    const answer = page(shown());
    change(form('Add device'), 'Driver', 'mqtt');
    change(form('Add device'), 'Board name', 'b2');
    submit('Add device');
    answer('refused!');
    only('Add device');
  });

  it('does not show the refusal of a later command under a form', () => {
    const answer = page(shown());
    submit('Lamp');
    fireEvent.click(form('Loco hub').getByRole('button', { name: 'Connect' }));
    answer('refused!');
    expect(alerts()).toHaveLength(0);
  });

  it('shows no old error under a form that sent nothing', () => {
    render(<Settings state={shown()} send={vi.fn()} serverError="refused!" />);
    expect(alerts()).toHaveLength(0);
  });
});

describe('Settings lights and signals', () => {
  beforeEach(() => void vi.spyOn(navigator, 'language', 'get').mockReturnValue('en'));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const lamp = (id: string, name: string, follow: LightConfig['follow'] = { kind: 'manual' }): LightConfig => ({
    id, name, deviceId: 'd2', settings: { output: 'A', power: 100 }, follow,
  });
  const red = lamp('l1', 'Red');
  const green = lamp('l2', 'Green');
  const shed = lamp('l3', 'Shed', { kind: 'switch', switchId: 's1', onWhen: 'turn' });
  const yellow = lamp('l4', 'Yellow');
  const entry: SignalConfig = { id: 'g1', name: 'Entry', lights: { stop: 'l4' }, mode: 'manual', rules: [] };
  const train = {
    id: 't1', name: 'Cargo', deviceId: 'd1', settings: { port: 'A' },
    classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
  };
  const configured = (): Partial<State> => ({
    config: { ...state().config, trains: [train], lights: [red, green, shed, yellow], signals: [entry] },
  });
  const options = (scope: ReturnType<typeof form>, label: string) =>
    [...(scope.getByLabelText(label) as HTMLSelectElement).options].map((option) => option.textContent);
  const group = (scope: ReturnType<typeof form>, name: string) => within(scope.getByRole('group', { name }));
  const click = (scope: ReturnType<typeof form>, name: string) => fireEvent.click(scope.getByRole('button', { name }));

  it('lists the lights and offers a new one only devices with the light role', () => {
    settings(configured());
    for (const name of ['Red', 'Green', 'Shed']) expect(form(name)).toBeTruthy();
    expect(options(form('New light'), 'Device')).toEqual(['Yard box']);
    expect(options(form('New light'), 'Output')).toEqual(['A', 'B']);
    expect(field('New light', 'Power (%)').value).toBe('100');
    expect(field('Shed', 'Follow').value).toBe('switch');
    expect(field('Shed', 'State').value).toBe('turn');
  });

  it('adds a light that follows a switch', () => {
    const send = settings({ config: { ...state().config, switches: [{ ...points, id: 'w1' }] } });
    change(form('New light'), 'Name', 'Depot');
    change(form('New light'), 'Follow', 'switch');
    expect(options(form('New light'), 'Switch')).toEqual(['Yard entry']);
    expect(options(form('New light'), 'State')).toEqual(['Straight', 'Turn']);
    change(form('New light'), 'State', 'turn');
    submit('New light');
    expect(send.mock.calls).toEqual([[{
      type: 'saveLight',
      light: {
        id: expect.any(String), name: 'Depot', deviceId: 'd2', settings: { output: 'A', power: 100 },
        follow: { kind: 'switch', switchId: 'w1', onWhen: 'turn' },
      },
    }]]);
    expect(field('New light', 'Follow').value).toBe('manual');
  });

  it('saves a light that follows a train, and deletes a light', () => {
    const send = settings(configured());
    change(form('Red'), 'Follow', 'train');
    expect(options(form('Red'), 'Train')).toEqual(['Cargo']);
    expect(options(form('Red'), 'State')).toEqual(['Moving', 'Stopped']);
    change(form('Red'), 'State', 'stopped');
    submit('Red');
    click(form('Red'), 'Delete');
    expect(send.mock.calls).toEqual([
      [{ type: 'saveLight', light: { ...red, follow: { kind: 'train', trainId: 't1', onWhen: 'stopped' } } }],
      [{ type: 'deleteLight', id: 'l1' }],
    ]);
  });

  it('offers no Follow for a light in a signal, and names the signal', () => {
    const send = settings(configured());
    expect(form('Yellow').queryByLabelText('Follow')).toBeNull();
    expect(form('Yellow').getByText('in signal Entry')).toBeTruthy();
    expect(form('Red').getByLabelText('Follow')).toBeTruthy();
    submit('Yellow');
    expect(send.mock.calls).toEqual([[{ type: 'saveLight', light: yellow }]]);
  });

  it('offers a signal only free lights', () => {
    settings(configured());
    // Shed follows a switch and Yellow is in another signal.
    for (const aspect of ['Stop', 'Go', 'Caution']) {
      expect(options(form('New signal'), aspect)).toEqual(['None', 'Red', 'Green']);
    }
    expect(options(form('Entry'), 'Stop')).toEqual(['None', 'Red', 'Green', 'Yellow']);
    change(form('New signal'), 'Stop', 'l1');
    expect(options(form('New signal'), 'Go')).toEqual(['None', 'Green']);
  });

  it('adds an auto signal with the chosen lights and rules', () => {
    const send = settings(configured());
    change(form('New signal'), 'Name', 'Exit');
    change(form('New signal'), 'Stop', 'l1');
    change(form('New signal'), 'Go', 'l2');
    expect(form('New signal').queryByRole('button', { name: 'Add rule' })).toBeNull();
    fireEvent.click(form('New signal').getByRole('radio', { name: 'Auto' }));
    click(form('New signal'), 'Add rule');
    const rule = () => group(form('New signal'), 'Rule 1');
    change(rule(), 'Aspect', 'go');
    click(rule(), 'Add condition');
    click(rule(), 'Add condition');
    click(rule(), 'Add condition');
    change(group(rule(), 'Condition 1'), 'State', 'turn');
    change(group(rule(), 'Condition 2'), 'Condition', 'train');
    change(group(rule(), 'Condition 2'), 'State', 'stopped');
    click(group(rule(), 'Condition 3'), 'Remove');
    click(form('New signal'), 'Add rule');
    click(form('New signal'), 'Add rule');
    click(group(form('New signal'), 'Rule 3'), 'Remove rule');
    submit('New signal');
    expect(send.mock.calls).toEqual([[{
      type: 'saveSignal',
      signal: {
        id: expect.any(String), name: 'Exit', lights: { stop: 'l1', go: 'l2' }, mode: 'auto',
        rules: [
          {
            aspect: 'go',
            when: [
              { kind: 'switch', switchId: 's1', position: 'turn' },
              { kind: 'train', trainId: 't1', state: 'stopped' },
            ],
          },
          { aspect: 'stop', when: [] },
        ],
      },
    }]]);
  });

  it('saves and deletes a signal, and drops a light set to none', () => {
    const send = settings(configured());
    change(form('Entry'), 'Go', 'l2');
    change(form('Entry'), 'Stop', '');
    submit('Entry');
    click(form('Entry'), 'Delete');
    expect(send.mock.calls).toEqual([
      [{ type: 'saveSignal', signal: { ...entry, lights: { go: 'l2' } } }],
      [{ type: 'deleteSignal', id: 'g1' }],
    ]);
  });

  it('has Dutch labels', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    settings(configured());
    expect(screen.getByRole('heading', { name: 'Lampen' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Seinen' })).toBeTruthy();
    expect(options(form('Nieuwe lamp'), 'Volgt')).toEqual(['Handmatig', 'Wissel', 'Trein']);
    expect(form('Nieuw sein').getByRole('radio', { name: 'Automatisch' })).toBeTruthy();
  });
});

describe('Settings class speeds, plans, margin and block rules', () => {
  beforeEach(() => void vi.spyOn(navigator, 'language', 'get').mockReturnValue('en'));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const train: TrainConfig = {
    id: 't1', name: 'Cargo', deviceId: 'd1', settings: { port: 'A' },
    classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
  };
  const block = (id: string, name: string) => ({ id, name, color: '#000', speedClass: 'normal' as const, cells: [], stopPoints: [] });
  const configured = (plans: PlanConfig[] = []): Partial<State> => ({
    config: { ...state().config, trains: [train], plans },
    layout: { ...state().layout, blocks: [block('b1', 'Station'), block('b2', 'Yard')] },
  });
  const click = (scope: ReturnType<typeof form>, name: string) => fireEvent.click(scope.getByRole('button', { name }));
  const step = (number: number) => within(form('Plan for Cargo').getByRole('group', { name: `Step ${number}` }));

  it('saves the class speeds with the train', () => {
    const send = settings(configured());
    expect(field('Cargo', 'Fast').value).toBe('80');
    change(form('Cargo'), 'Fast', '90');
    change(form('Cargo'), 'Normal', '70');
    change(form('Cargo'), 'Slow', '45');
    change(form('Cargo'), 'Crawl', '20');
    submit('Cargo');
    expect(send.mock.calls).toEqual([
      [{ type: 'saveTrain', train: { ...train, classSpeeds: { fast: 90, normal: 70, slow: 45, crawl: 20 } } }],
    ]);
    const crawl = field('Cargo', 'Crawl');
    expect([crawl.min, crawl.max, crawl.required]).toEqual(['1', '100', true]);
  });

  it('builds a plan of three steps and saves it', () => {
    const send = settings(configured());
    fireEvent.click(screen.getByRole('button', { name: 'New plan for Cargo' }));
    for (let i = 0; i < 3; i++) click(form('Plan for Cargo'), 'Add step');
    fireEvent.change(step(1).getByLabelText('Block'), { target: { value: 'b2' } });
    fireEvent.change(step(2).getByLabelText('Action'), { target: { value: 'wait' } });
    fireEvent.change(step(2).getByLabelText('Seconds'), { target: { value: '30' } });
    fireEvent.change(step(3).getByLabelText('Action'), { target: { value: 'reverse' } });
    fireEvent.click(form('Plan for Cargo').getByRole('checkbox', { name: 'Repeat' }));
    submit('Plan for Cargo');
    expect(send.mock.calls).toEqual([[{
      type: 'savePlan',
      plan: {
        trainId: 't1',
        steps: [{ kind: 'driveTo', blockId: 'b2' }, { kind: 'wait', seconds: 30 }, { kind: 'reverse' }],
        repeat: true,
      },
    }]]);
  });

  const plan: PlanConfig = {
    trainId: 't1',
    steps: [{ kind: 'driveTo', blockId: 'b1' }, { kind: 'wait', seconds: 5 }, { kind: 'reverse' }],
    repeat: false,
  };

  it('moves and removes steps', () => {
    const send = settings(configured([plan]));
    expect(screen.queryByRole('button', { name: 'New plan for Cargo' })).toBeNull();
    expect((step(1).getByRole('button', { name: 'Move up' }) as HTMLButtonElement).disabled).toBe(true);
    expect((step(3).getByRole('button', { name: 'Move down' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(step(1).getByRole('button', { name: 'Move down' }));
    fireEvent.click(step(3).getByRole('button', { name: 'Move up' }));
    submit('Plan for Cargo');
    fireEvent.click(step(1).getByRole('button', { name: 'Remove' }));
    submit('Plan for Cargo');
    const [drive, wait, reverse] = plan.steps;
    expect(send.mock.calls).toEqual([
      [{ type: 'savePlan', plan: { ...plan, steps: [wait, reverse, drive] } }],
      [{ type: 'savePlan', plan: { ...plan, steps: [reverse, drive] } }],
    ]);
  });

  it('deletes a plan and shows a refusal under it', () => {
    const send = vi.fn();
    const shown = state(configured([plan]));
    const { rerender } = render(<Settings state={shown} send={send} serverError={null} />);
    click(form('Plan for Cargo'), 'Delete');
    expect(send.mock.calls).toEqual([[{ type: 'deletePlan', trainId: 't1' }]]);
    rerender(<Settings state={shown} send={send} serverError="stop the plan first" />);
    expect(form('Plan for Cargo').getByRole('alert').textContent).toContain('stop the plan first');
  });

  it('sends the safety margin in milliseconds', () => {
    const send = settings();
    expect(field('Safety margin', 'Safety margin (s)').value).toBe('2');
    change(form('Safety margin'), 'Safety margin (s)', '2.5');
    submit('Safety margin');
    expect(send.mock.calls).toEqual([[{ type: 'saveEngineSettings', marginMs: 2500 }]]);
  });

  it('sends a block condition', () => {
    const entry: SignalConfig = { id: 'g1', name: 'Entry', lights: {}, mode: 'auto', rules: [{ aspect: 'stop', when: [] }] };
    const changes = configured();
    const send = settings({ ...changes, config: { ...changes.config!, switches: [], trains: [], signals: [entry] } });
    const rule = () => within(form('Entry').getByRole('group', { name: 'Rule 1' }));
    fireEvent.click(rule().getByRole('button', { name: 'Add condition' }));
    fireEvent.change(rule().getByLabelText('Block'), { target: { value: 'b2' } });
    fireEvent.change(rule().getByLabelText('State'), { target: { value: 'free' } });
    submit('Entry');
    expect(send.mock.calls).toEqual([[{
      type: 'saveSignal',
      signal: { ...entry, rules: [{ aspect: 'stop', when: [{ kind: 'block', blockId: 'b2', state: 'free' }] }] },
    }]]);
  });

  it('changes a switch condition into a block condition', () => {
    const entry: SignalConfig = {
      id: 'g1', name: 'Entry', lights: {}, mode: 'auto',
      rules: [{ aspect: 'stop', when: [{ kind: 'switch', switchId: 's1', position: 'turn' }] }],
    };
    const changes = configured();
    const send = settings({ ...changes, config: { ...changes.config!, signals: [entry] } });
    change(form('Entry'), 'Condition', 'block');
    submit('Entry');
    expect(send.mock.calls[0][0].signal.rules[0].when).toEqual([{ kind: 'block', blockId: 'b1', state: 'reserved' }]);
  });
});

describe('Settings in test mode', () => {
  const stored = new Map<string, string>();
  const cargo: TrainConfig = {
    id: 't1', name: 'Cargo', deviceId: 'd1', settings: { port: 'A' },
    classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
  };
  const yard = { id: 'b1', name: 'Yard', color: '#e6194b', speedClass: 'normal' as const, cells: [], stopPoints: [] };
  const testMode = {
    config: { ...state().config, trains: [cargo] },
    layout: { ...state().layout, blocks: [yard] },
    simulation: { speedUp: 1 as const },
  };
  const CELLS = 'Cells per second at 100%';
  const ESTIMATE = 'Estimate times from the drawing';

  beforeEach(() => {
    estimate.mockReturnValue([]);
    stored.clear();
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en');
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const SPEED_ERROR = 'Cargo: Speed error in test mode (%)';
  const SPEED_INPUT = 'Speed error in test mode (%)';
  // The server's percent is positive for a slower train; the page shows it the other way round.
  const withSpeedError = (speedError: number) => ({
    ...testMode,
    engine: {
      reserved: {},
      trains: {
        t1: {
          place: null, at: null, run: 'idle' as const, step: null, waiting: null, manualSwitch: null,
          backwards: false, lost: null, suggestion: null, speedError,
        },
      },
    },
  });
  const speedInput = () => field(SPEED_ERROR, SPEED_INPUT);
  const speedText = () => form(SPEED_ERROR).getByRole('heading').textContent;

  it('shows the speed error only in test mode and sends setSpeedError', () => {
    settings({ config: testMode.config });
    expect(screen.queryByLabelText(SPEED_INPUT)).toBeNull();
    cleanup();

    const send = vi.fn();
    const before = state(withSpeedError(10));
    const { rerender } = render(<Settings state={before} send={send} serverError={null} />);
    expect(speedText()).toBe('Runs 10% slower than its times');
    expect([speedInput().value, speedInput().min, speedInput().max, speedInput().step]).toEqual(['-10', '-50', '50', '5']);
    expect(form(SPEED_ERROR).getByText('Negative means slower.')).toBeTruthy();
    change(form(SPEED_ERROR), SPEED_INPUT, '-20');
    submit(SPEED_ERROR);
    expect(send.mock.calls).toEqual([[{ type: 'setSpeedError', trainId: 't1', percent: 20 }]]);
    rerender(<Settings state={before} send={send} serverError="only in test mode" />);
    expect(form(SPEED_ERROR).getByRole('alert').textContent).toBe('Error: only in test mode');
    expect(speedInput().value).toBe('-20');
  });

  it.each([
    ['en', -15, 'Runs 15% faster than its times', '15'],
    ['en', 0, 'Runs on its times', '0'],
    ['nl', 10, 'Rijdt 10% langzamer dan zijn tijden', '-10'],
    ['nl', -10, 'Rijdt 10% sneller dan zijn tijden', '10'],
    ['nl', 0, 'Rijdt volgens zijn tijden', '0'],
  ])('says in %s how a train with speed error %i runs', (language, speedError, text, value) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    settings(withSpeedError(speedError));
    const name = language === 'nl' ? 'Snelheidsafwijking in testmodus (%)' : SPEED_INPUT;
    expect(form(`Cargo: ${name}`).getByRole('heading').textContent).toBe(text);
    expect(field(`Cargo: ${name}`, name).value).toBe(value);
  });

  it('follows a speed error from the server, but not over what is being typed', () => {
    const send = vi.fn();
    const view = (speedError: number) => <Settings state={state(withSpeedError(speedError))} send={send} serverError={null} />;
    const { rerender } = render(view(0));
    rerender(view(10));
    expect(speedInput().value).toBe('-10');
    change(form(SPEED_ERROR), SPEED_INPUT, '-30');
    rerender(view(5));
    expect(speedInput().value).toBe('-30');
    expect(speedText()).toBe('Runs 5% slower than its times');
    // Once what was typed is in, it follows again.
    submit(SPEED_ERROR);
    rerender(view(30));
    rerender(view(-25));
    expect(speedInput().value).toBe('25');
  });

  it('offers no estimate on real hardware', () => {
    settings({ config: testMode.config });
    expect(screen.queryByLabelText(CELLS)).toBeNull();
    expect(screen.queryByRole('button', { name: ESTIMATE })).toBeNull();
  });

  it('estimates the times of a train, at 2 cells per second unless changed', () => {
    const send = settings(testMode);
    expect(field('Estimate for Cargo', CELLS).value).toBe('2');
    submit('Estimate for Cargo');
    change(form('Estimate for Cargo'), CELLS, '3.5');
    fireEvent.click(form('Estimate for Cargo').getByRole('button', { name: ESTIMATE }));
    expect(send.mock.calls).toEqual([
      [{ type: 'estimateTimings', trainId: 't1', cellsPerSecond: 2 }],
      [{ type: 'estimateTimings', trainId: 't1', cellsPerSecond: 3.5 }],
    ]);
  });

  it('remembers the cells per second of each train', () => {
    const two = { ...testMode, config: { ...testMode.config, trains: [cargo, { ...cargo, id: 't2', name: 'Mail' }] } };
    settings(two);
    change(form('Estimate for Cargo'), CELLS, '4');
    // Not a number the server takes: the last good one stays.
    change(form('Estimate for Cargo'), CELLS, '');
    cleanup();
    settings(two);
    expect(field('Estimate for Cargo', CELLS).value).toBe('4');
    expect(field('Estimate for Mail', CELLS).value).toBe('2');
  });

  it('works when the browser blocks storage', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    const send = settings(testMode);
    change(form('Estimate for Cargo'), CELLS, '5');
    submit('Estimate for Cargo');
    expect(send.mock.calls).toEqual([[{ type: 'estimateTimings', trainId: 't1', cellsPerSecond: 5 }]]);
  });

  it('shows a refusal under the estimate that was refused', () => {
    const send = vi.fn();
    const shown = state(testMode);
    const { rerender } = render(<Settings state={shown} send={send} serverError={null} />);
    submit('Estimate for Cargo');
    rerender(<Settings state={shown} send={send} serverError="no such train" />);
    expect(form('Estimate for Cargo').getByRole('alert').textContent).toBe('Error: no such train');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  const estimated = { blockId: 'b1', kind: 'block', from: '1,2,6', to: '4,2,2', ms: 4000, estimated: true } as const;
  const withTimings = (train: TrainConfig) => ({ ...testMode, config: { ...testMode.config, trains: [train] } });

  it('keeps unsaved edits of the train when an estimate changes its times', () => {
    const send = vi.fn();
    const { rerender } = render(<Settings state={state(testMode)} send={send} serverError={null} />);
    change(form('Cargo'), 'Name', 'Freight');
    rerender(<Settings state={state(withTimings({ ...cargo, timings: [estimated], timingsStale: true }))} send={send} serverError={null} />);
    expect(field('Cargo', 'Name').value).toBe('Freight');
  });

  it('sends the times it has now when the train is saved after an estimate', () => {
    const send = vi.fn();
    const { rerender } = render(<Settings state={state(testMode)} send={send} serverError={null} />);
    rerender(<Settings state={state(withTimings({ ...cargo, timings: [estimated] }))} send={send} serverError={null} />);
    submit('Cargo');
    expect(send.mock.calls.at(-1)![0].train.timings).toEqual([estimated]);
  });

  it('asks to save unsaved class speeds before estimating', () => {
    settings(testMode);
    const button = () => form('Estimate for Cargo').getByRole('button', { name: ESTIMATE }) as HTMLButtonElement;
    expect(button().disabled).toBe(false);
    expect(form('Estimate for Cargo').queryByText('Save the class speeds first.')).toBeNull();
    change(form('Cargo'), 'Fast', '33');
    expect(button().disabled).toBe(true);
    expect(form('Estimate for Cargo').getByText('Save the class speeds first.')).toBeTruthy();
    change(form('Cargo'), 'Fast', String(DEFAULT_CLASS_SPEEDS.fast));
    expect(button().disabled).toBe(false);
  });

  it('estimates again once the new class speeds are saved', () => {
    const send = vi.fn();
    const { rerender } = render(<Settings state={state(testMode)} send={send} serverError={null} />);
    change(form('Cargo'), 'Fast', '33');
    const classSpeeds = { ...DEFAULT_CLASS_SPEEDS, fast: 33 };
    rerender(<Settings state={state(withTimings({ ...cargo, classSpeeds }))} send={send} serverError={null} />);
    expect((form('Estimate for Cargo').getByRole('button', { name: ESTIMATE }) as HTMLButtonElement).disabled).toBe(false);
  });

  const { estimated: _estimated, ...measuredTime } = { ...estimated, from: '3,2,6' };
  const times = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ ...estimated, from: `${i + 1},2,6` }));

  it('says how many times the train has estimated once the estimate is in', () => {
    estimate.mockReturnValue(times(12));
    const send = vi.fn();
    const { rerender } = render(<Settings state={state(testMode)} send={send} serverError={null} />);
    submit('Estimate for Cargo');
    expect(form('Estimate for Cargo').queryByRole('status')).toBeNull();
    const after = state(withTimings({ ...cargo, timings: [measuredTime, ...times(12)] }));
    rerender(<Settings state={after} send={send} serverError={null} />);
    expect(form('Estimate for Cargo').getByRole('status').textContent).toBe('12 times estimated');
  });

  it.each([[0, 'No times estimated'], [1, '1 time estimated']])('says %i times as "%s"', (count, text) => {
    estimate.mockReturnValue(times(count));
    const send = vi.fn();
    const { rerender } = render(<Settings state={state(testMode)} send={send} serverError={null} />);
    submit('Estimate for Cargo');
    rerender(<Settings state={state(withTimings({ ...cargo, timings: times(count) }))} send={send} serverError={null} />);
    expect(form('Estimate for Cargo').getByRole('status').textContent).toBe(text);
  });

  it('shows no result for a refused estimate', () => {
    const send = vi.fn();
    const shown = state(testMode);
    const { rerender } = render(<Settings state={shown} send={send} serverError={null} />);
    submit('Estimate for Cargo');
    rerender(<Settings state={shown} send={send} serverError="no such train" />);
    rerender(<Settings state={state(testMode)} send={send} serverError="no such train" />);
    expect(form('Estimate for Cargo').queryByRole('status')).toBeNull();
  });

  it('shows no earlier count while the latest estimate is not in', () => {
    estimate.mockReturnValue(times(5));
    const send = vi.fn();
    const { rerender } = render(<Settings state={state(withTimings({ ...cargo, timings: times(3) }))} send={send} serverError={null} />);
    submit('Estimate for Cargo');
    // Another change comes in first, such as another train's estimate.
    const other = { ...cargo, id: 't2', name: 'Mail', timings: times(7) };
    const first = { ...testMode, config: { ...testMode.config, trains: [{ ...cargo, timings: times(3) }, other] } };
    rerender(<Settings state={state(first)} send={send} serverError={null} />);
    expect(form('Estimate for Cargo').queryByRole('status')).toBeNull();
    expect(form('Estimate for Mail').queryByRole('status')).toBeNull();
    const after = { ...first, config: { ...first.config, trains: [{ ...cargo, timings: times(5) }, other] } };
    rerender(<Settings state={state(after)} send={send} serverError={null} />);
    expect(form('Estimate for Cargo').getByRole('status').textContent).toBe('5 times estimated');
    expect(form('Estimate for Mail').queryByRole('status')).toBeNull();
  });

  it('works out the estimate from the drawing, the saved class speeds and the cells per second', () => {
    settings(testMode);
    change(form('Estimate for Cargo'), CELLS, '3');
    submit('Estimate for Cargo');
    expect(estimate).toHaveBeenLastCalledWith(testMode.layout, DEFAULT_CLASS_SPEEDS, 3);
  });

  it('clears the result when the class speeds or the drawing change', () => {
    estimate.mockReturnValue(times(2));
    const send = vi.fn();
    const { rerender } = render(<Settings state={state(testMode)} send={send} serverError={null} />);
    submit('Estimate for Cargo');
    const after = state(withTimings({ ...cargo, timings: times(2) }));
    rerender(<Settings state={after} send={send} serverError={null} />);
    expect(form('Estimate for Cargo').getByRole('status')).toBeTruthy();
    change(form('Cargo'), 'Fast', '33');
    expect(form('Estimate for Cargo').queryByRole('status')).toBeNull();
    change(form('Cargo'), 'Fast', String(DEFAULT_CLASS_SPEEDS.fast));
    expect(form('Estimate for Cargo').getByRole('status')).toBeTruthy();
    rerender(<Settings state={{ ...after, layout: { ...after.layout, version: 1 } }} send={send} serverError={null} />);
    expect(form('Estimate for Cargo').queryByRole('status')).toBeNull();
  });

  it('offers the estimate for a train whose device fits no train driver here', () => {
    const send = settings({ ...testMode, drivers: DRIVER_INFOS.filter((driver) => !driver.roles.includes('train')) });
    expect(screen.queryByRole('form', { name: 'Cargo' })).toBeNull();
    submit('Estimate for Cargo');
    expect(send.mock.calls).toEqual([[{ type: 'estimateTimings', trainId: 't1', cellsPerSecond: 2 }]]);
  });

  it('says why there is nothing to estimate in a drawing without blocks', () => {
    const send = settings({ ...testMode, layout: state().layout });
    const button = form('Estimate for Cargo').getByRole('button', { name: ESTIMATE }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(form('Estimate for Cargo').getByText('Draw blocks first: times are estimated per block.')).toBeTruthy();
    submit('Estimate for Cargo');
    expect(send).not.toHaveBeenCalled();
  });

  it('shows no result before an estimate', () => {
    settings(withTimings({ ...cargo, timings: times(3) }));
    expect(form('Estimate for Cargo').queryByRole('status')).toBeNull();
  });

  it('is in Dutch too', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    settings(testMode);
    const estimate = form('Schatting voor Cargo');
    expect(estimate.getByLabelText('Vakken per seconde bij 100%')).toBeTruthy();
    expect(estimate.getByRole('button', { name: 'Tijden schatten uit de tekening' })).toBeTruthy();
    change(form('Cargo'), 'Snel', '33');
    expect(estimate.getByText('Sla eerst de snelheden per klasse op.')).toBeTruthy();
    cleanup();
    settings({ ...testMode, layout: state().layout });
    expect(form('Schatting voor Cargo').getByText('Teken eerst blokken: tijden worden per blok geschat.')).toBeTruthy();
  });

  it('gives the result in Dutch too', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    const send = vi.fn();
    const { rerender } = render(<Settings state={state(testMode)} send={send} serverError={null} />);
    estimate.mockReturnValue(times(12));
    submit('Schatting voor Cargo');
    rerender(<Settings state={state(withTimings({ ...cargo, timings: times(12) }))} send={send} serverError={null} />);
    expect(form('Schatting voor Cargo').getByRole('status').textContent).toBe('12 tijden geschat');
    for (const [count, text] of [[0, 'Geen tijden geschat'], [1, '1 tijd geschat']] as const) {
      estimate.mockReturnValue(times(count));
      submit('Schatting voor Cargo');
      rerender(<Settings state={state(withTimings({ ...cargo, timings: times(count) }))} send={send} serverError={null} />);
      expect(form('Schatting voor Cargo').getByRole('status').textContent).toBe(text);
    }
  });
});
