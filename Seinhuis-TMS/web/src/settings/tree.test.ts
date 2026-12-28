import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../../../server/src/controller.ts';
import { DRIVER_INFOS } from '../../../server/src/drivers/index.ts';
import { DEFAULT_CLASS_SPEEDS } from '../../../server/src/layout/geometry.ts';
import { findRow, groupOf, isNew, settingsRows, shown, type Row } from './tree.ts';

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

const ids = (rows: Row[] | undefined) => rows?.map(({ id }) => id);
const labels = (rows: Row[] | undefined) => rows?.map(({ label }) => label);
const under = (rows: Row[], id: string) => findRow(rows, id)?.children;

/** A state with one item of each kind, named or not. */
function filled(name = '') {
  const { config } = state();
  return state({
    config: {
      ...config,
      devices: [hub, { ...box, name: '' }, board],
      switches: [points, { ...points, id: 's2', name: '' }],
      lights: [{ id: 'l1', name, deviceId: 'd2', settings: {}, follow: { kind: 'manual' } }],
      signals: [{ id: 'g1', name, lights: {}, mode: 'manual', rules: [] }],
      sensors: [{ id: 'n1', name, deviceId: 'd3', settings: {} }],
      trains: [{ id: 't1', name, deviceId: 'd1', settings: {}, classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false }],
    },
  });
}

describe('settings tree', () => {
  let language: ReturnType<typeof vi.spyOn>;
  beforeEach(() => void (language = vi.spyOn(navigator, 'language', 'get').mockReturnValue('en')));
  afterEach(() => void vi.restoreAllMocks());

  it('has the four top rows', () => {
    const rows = settingsRows(state());
    expect(ids(rows)).toEqual(['hardware', 'layout', 'trains', 'system']);
    expect(labels(rows)).toEqual(['Hardware', 'Layout', 'Trains', 'System']);
  });

  it('has a row per driver with its devices and New device', () => {
    const rows = settingsRows(filled());
    expect(ids(under(rows, 'hardware'))).toEqual(DRIVER_INFOS.map(({ id }) => `driver:${id}`));
    expect(ids(under(rows, 'driver:poweredUp'))).toEqual(['device:d1', 'newDevice:poweredUp']);
    expect(labels(under(rows, 'driver:poweredUp'))).toEqual(['Loco hub', 'New device']);
    expect(labels(under(rows, 'driver:aseries'))).toEqual(['A Series box', 'New device']);
    expect(findRow(rows, 'driver:mqtt')?.label).toBe('MQTT board');
  });

  it('has the layout groups with their items and a New row', () => {
    const rows = settingsRows(filled());
    expect(ids(under(rows, 'layout'))).toEqual(['drawing', 'switches', 'lights', 'signals', 'sensors']);
    expect(labels(under(rows, 'layout'))).toEqual(['Drawing', 'Switches', 'Lights', 'Signals', 'Sensors']);
    expect(ids(under(rows, 'switches'))).toEqual(['switch:s1', 'switch:s2', 'newSwitch']);
    expect(labels(under(rows, 'switches'))).toEqual(['Yard entry', 'Switch', 'New switch']);
    expect(ids(under(rows, 'lights'))).toEqual(['light:l1', 'newLight']);
    expect(labels(under(rows, 'lights'))).toEqual(['Light', 'New light']);
    expect(ids(under(rows, 'signals'))).toEqual(['signal:g1', 'newSignal']);
    expect(labels(under(rows, 'signals'))).toEqual(['Signal', 'New signal']);
    expect(ids(under(rows, 'sensors'))).toEqual(['sensor:n1', 'newSensor']);
    expect(labels(under(rows, 'sensors'))).toEqual(['Sensor', 'New sensor']);
    expect(findRow(rows, 'drawing')?.children).toBeUndefined();
  });

  it('tells the rows that add an item from the items', () => {
    const all = (rows: Row[]): string[] => rows.flatMap(({ id, children }) => [id, ...all(children ?? [])]);
    expect(all(settingsRows(filled())).filter(isNew)).toEqual([
      ...DRIVER_INFOS.map(({ id }) => `newDevice:${id}`), 'newSwitch', 'newLight', 'newSignal', 'newSensor', 'newTrain',
    ]);
  });

  it('labels named items by their name', () => {
    const rows = settingsRows(filled('Kept'));
    for (const id of ['light:l1', 'signal:g1', 'sensor:n1', 'train:t1']) expect(findRow(rows, id)?.label).toBe('Kept');
  });

  it('has the trains and the system rows', () => {
    const rows = settingsRows(filled());
    expect(ids(under(rows, 'trains'))).toEqual(['train:t1', 'newTrain']);
    expect(labels(under(rows, 'trains'))).toEqual(['Unnamed', 'New train']);
    expect(ids(under(rows, 'system'))).toEqual(['margin', 'pin']);
    expect(labels(under(rows, 'system'))).toEqual(['Safety margin', 'PIN']);
  });

  it('knows the group of every kind of id', () => {
    const groups = {
      'device:d1': 'hardware', 'driver:mqtt': 'hardware', 'newDevice:mqtt': 'driver:mqtt',
      'switch:s1': 'switches', newSwitch: 'switches', 'light:l1': 'lights', newLight: 'lights',
      'signal:g1': 'signals', newSignal: 'signals', 'sensor:n1': 'sensors', newSensor: 'sensors',
      drawing: 'layout', switches: 'layout', lights: 'layout', signals: 'layout', sensors: 'layout',
      'train:t1': 'trains', newTrain: 'trains', margin: 'system', pin: 'system',
      hardware: 'hardware', layout: 'layout', trains: 'trains', system: 'system',
    };
    for (const [id, group] of Object.entries(groups)) expect([id, groupOf(id)]).toEqual([id, group]);
  });

  it('shows the group of an id that has no row', () => {
    const rows = settingsRows(filled());
    expect(shown(rows, 'switch:gone')).toBe('switches');
    expect(shown(rows, 'device:gone')).toBe('hardware');
    expect(shown(rows, 'newDevice:nope')).toBe('hardware');
    expect(shown(rows, 'train:t1')).toBe('train:t1');
  });

  it('shows the parent a gone row had before, if that is still there', () => {
    const before = settingsRows(filled());
    const { config } = state();
    const rows = settingsRows(state({ config: { ...config, devices: [box, board], switches: [] } }));
    expect(shown(rows, 'device:d1', before)).toBe('driver:poweredUp');
    expect(shown(rows, 'switch:s1', before)).toBe('switches');
    expect(shown(rows, 'device:d2', before)).toBe('device:d2');
    expect(shown(rows, 'device:never', before)).toBe('hardware');
    const noDriver = settingsRows(state({ drivers: [], config: { ...config, devices: [] } }));
    expect(shown(noDriver, 'device:d1', before)).toBe('hardware');
  });

  it('shows Hardware for an id of no known kind', () => {
    const rows = settingsRows(state());
    expect(shown(rows, 'nonsense')).toBe('hardware');
    expect(shown(rows, 'nonsense:x')).toBe('hardware');
  });

  it('has Dutch labels', () => {
    language.mockReturnValue('nl');
    const rows = settingsRows(state());
    expect(findRow(rows, 'layout')?.label).toBe('Baan');
    expect(findRow(rows, 'system')?.label).toBe('Systeem');
    expect(findRow(rows, 'drawing')?.label).toBe('Tekening');
    expect(findRow(rows, 'newDevice:mqtt')?.label).toBe('Nieuw apparaat');
  });
});
