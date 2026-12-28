import { link, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  convertV1, DEFAULT_CLASS_SPEEDS, DEFAULT_MARGIN_MS, emptyConfig, loadConfig, parseConfig, saveConfig,
  type Config,
} from './config.ts';
import { DRIVER_INFOS } from './drivers/index.ts';
import { MQTT_INFO } from './drivers/mqtt/info.ts';
import type { DriverInfo } from './drivers/types.ts';

const switchSettings = { output: 'A', power: 60, ms: 50, straightIsForward: true };

/** What a train has before it is calibrated. */
const uncalibrated = () => ({
  classSpeeds: { fast: 80, normal: 60, slow: 40, crawl: 25 },
  timings: [],
  timingsStale: false,
});

const sample = (): Config => ({
  version: 5,
  drivers: { mqtt: { boardPassword: 'secret-password' } },
  devices: [
    { id: 'box1', name: 'Yard', driver: 'aseries', settings: {} },
    { id: 'hub1', name: 'Hub', driver: 'poweredUp', settings: { hubId: 'AA:BB' } },
    { id: 'esp1', name: 'Board', driver: 'mqtt', settings: { board: 'yard-1', answerMs: 2000 } },
  ],
  trains: [
    { id: 't1', name: 'Cargo', deviceId: 'hub1', settings: { port: 'B' }, ...uncalibrated() },
    { id: 't2', name: 'Shunter', deviceId: 'box1', settings: { output: 'B', reverse: false }, ...uncalibrated() },
  ],
  switches: [
    { id: 's1', name: 'Siding', deviceId: 'box1', settings: { ...switchSettings } },
    { id: 's2', name: 'Depot', deviceId: 'esp1', settings: { index: 3 } },
  ],
  lights: [],
  sensors: [],
  signals: [],
  plans: [],
  engine: { marginMs: 2000 },
  pin: '1234',
});

const parse = (json: unknown, old?: Config) => parseConfig(json, DRIVER_INFOS, old);

const withSwitch = (change: Record<string, unknown>): unknown => ({
  ...sample(),
  switches: [{ ...sample().switches[0], ...change }],
});

const partOne = () => ({
  boxes: [
    { id: 'box1', name: 'Yard', kind: 'aseries' },
    { id: 'box2', name: 'Station', kind: 'aseries' },
  ],
  switches: [
    { id: 's1', name: 'One', boxId: 'box1', output: 'A', power: 60, ms: 50, straightIsForward: true },
    { id: 's2', name: 'Two', boxId: 'box1', output: 'B', power: 100, ms: 120, straightIsForward: false },
    { id: 's3', name: 'Three', boxId: 'box2', output: 'A', power: 35, ms: 10, straightIsForward: true },
  ],
  trains: [
    { id: 't1', name: 'Cargo', hubId: 'AA:BB', port: 'A' },
    { id: 't2', name: 'Mail', hubId: 'AA:BB', port: 'B' },
    { id: 't3', name: 'Express', hubId: 'CC:DD', port: 'B' },
  ],
  pin: '1234',
});

const converted = (): Config => ({
  version: 5,
  drivers: { mqtt: { boardPassword: '' } },
  devices: [
    { id: 'box1', name: 'Yard', driver: 'aseries', settings: {} },
    { id: 'box2', name: 'Station', driver: 'aseries', settings: {} },
    { id: 'hub-1', name: 'AA:BB', driver: 'poweredUp', settings: { hubId: 'AA:BB' } },
    { id: 'hub-2', name: 'CC:DD', driver: 'poweredUp', settings: { hubId: 'CC:DD' } },
  ],
  trains: [
    { id: 't1', name: 'Cargo', deviceId: 'hub-1', settings: { port: 'A' }, ...uncalibrated() },
    { id: 't2', name: 'Mail', deviceId: 'hub-1', settings: { port: 'B' }, ...uncalibrated() },
    { id: 't3', name: 'Express', deviceId: 'hub-2', settings: { port: 'B' }, ...uncalibrated() },
  ],
  switches: [
    { id: 's1', name: 'One', deviceId: 'box1', settings: { output: 'A', power: 60, ms: 50, straightIsForward: true } },
    { id: 's2', name: 'Two', deviceId: 'box1', settings: { output: 'B', power: 100, ms: 120, straightIsForward: false } },
    { id: 's3', name: 'Three', deviceId: 'box2', settings: { output: 'A', power: 35, ms: 10, straightIsForward: true } },
  ],
  lights: [],
  sensors: [],
  signals: [],
  plans: [],
  engine: { marginMs: 2000 },
  pin: '1234',
});

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tms-config-'));
  path = join(dir, 'config.json');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('parseConfig', () => {
  it('accepts a valid config', () => {
    expect(parse(sample())).toEqual(sample());
  });

  it('fills in the driver settings of an empty config', () => {
    expect(parse(emptyConfig())).toEqual({ ...emptyConfig(), drivers: { mqtt: { boardPassword: '' } } });
  });

  it.each([
    [{ settings: { ...switchSettings, output: 'E' } }, 'switches[0].settings.output: must be A or B or C or D'],
    [{ settings: { ...switchSettings, power: 0 } }, 'switches[0].settings.power: must be 1 to 100'],
    [{ settings: { ...switchSettings, ms: 2001 } }, 'switches[0].settings.ms'],
    [{ settings: { ...switchSettings, ms: 50.5 } }, 'switches[0].settings.ms: must be a multiple of 1'],
    [{ settings: null }, 'switches[0].settings'],
    [{ deviceId: 'nope' }, 'switches[0].deviceId: no such device'],
    [{ deviceId: 'hub1' }, 'switches[0].deviceId: driver poweredUp has no switches'],
  ])('rejects a switch with %o, naming the field', (change, message) => {
    expect(() => parse(withSwitch(change))).toThrow(message);
  });

  it.each([
    [null, 'config'],
    [{ ...sample(), version: 6 }, 'version'],
    [{ ...sample(), sensors: undefined }, 'sensors'],
    [{ ...sample(), lights: undefined }, 'lights'],
    [{ ...sample(), signals: {} }, 'signals'],
    [{ ...sample(), drivers: [] }, 'drivers'],
    [{ ...sample(), drivers: { nope: {} } }, 'drivers.nope: unknown driver'],
    [{ ...sample(), drivers: { mqtt: { boardPassword: 'short' } } }, 'drivers.mqtt.boardPassword'],
    [{ ...sample(), devices: {} }, 'devices'],
    [{ ...sample(), devices: [{ ...sample().devices[0], id: '' }] }, 'devices[0].id'],
    [{ ...sample(), devices: [{ ...sample().devices[0], driver: 'other' }] }, 'devices[0].driver: unknown driver'],
    [{ ...sample(), devices: [{ ...sample().devices[1], settings: {} }] }, 'devices[0].settings.hubId'],
    [{ ...sample(), trains: [{ ...sample().trains[0], settings: { port: 'C' } }] }, 'trains[0].settings.port'],
    [{ ...sample(), trains: [{ ...sample().trains[0], deviceId: 5 }] }, 'trains[0].deviceId'],
    [{ ...sample(), trains: [{ ...sample().trains[0], deviceId: 'esp1' }] }, 'driver mqtt has no trains'],
    [{ ...sample(), pin: '123' }, 'pin'],
    [{ ...sample(), pin: '123456789' }, 'pin'],
    [{ ...sample(), pin: '12a4' }, 'pin'],
    [{ ...sample(), pin: 1234 }, 'pin'],
  ])('rejects %o, naming the field', (json, message) => {
    expect(() => parse(json)).toThrow(message);
  });

  it.each(['devices', 'switches', 'trains'] as const)('rejects a duplicate id among %s', (key) => {
    const item = sample()[key][0];
    expect(() => parse({ ...sample(), [key]: [item, item] })).toThrow(`${key}[1].id: duplicate`);
  });

  it('allows the same id in different lists', () => {
    const config = { ...sample(), trains: [{ ...sample().trains[0], id: 's1' }] };
    expect(parse(config)).toEqual(config);
  });

  it('keeps the old secret for "" and clears it for null', () => {
    const blanked = { ...sample(), drivers: { mqtt: { boardPassword: '' } } };
    expect(parse(blanked, sample()).drivers).toEqual(sample().drivers);
    expect(parse({ ...sample(), drivers: {} }, sample()).drivers).toEqual(sample().drivers);
    const cleared = { ...sample(), drivers: { mqtt: { boardPassword: null } } };
    expect(parse(cleared, sample()).drivers).toEqual({ mqtt: { boardPassword: '' } });
  });

  it('trims names and limits them to 40 characters', () => {
    const config = parse(withSwitch({ name: `  ${'x'.repeat(50)}  ` }));
    expect(config.switches[0].name).toBe('x'.repeat(40));
  });

  it('does not cut an emoji in half', () => {
    const config = parse(withSwitch({ name: '🚂'.repeat(41) }));
    expect(config.switches[0].name).toBe('🚂'.repeat(40));
  });

  it('drops unknown fields', () => {
    const config = parse(withSwitch({ extra: 1, settings: { ...switchSettings, extra: 1 } }));
    expect(config.switches).toEqual([sample().switches[0]]);
  });
});

const light = (id: string, more: Record<string, unknown> = {}) => ({
  id, name: 'Station', deviceId: 'box1', settings: {}, follow: { kind: 'manual' }, ...more,
});

const signal = (more: Record<string, unknown> = {}) => ({
  id: 's1',
  name: 'S1',
  lights: { stop: 'l1', go: 'l2' },
  mode: 'auto',
  rules: [{ aspect: 'go', when: [{ kind: 'switch', switchId: 's1', position: 'straight' }] }],
  ...more,
});

const withSignals = (...signals: unknown[]): unknown => ({
  ...sample(),
  lights: [light('l1'), light('l2'), light('l3', { follow: { kind: 'train', trainId: 't1', onWhen: 'moving' } })],
  signals,
});

describe('parseConfig lights', () => {
  const withLight = (more: Record<string, unknown>): unknown => ({ ...sample(), lights: [light('l1', more)] });

  it('parses a light and fills in the settings of its driver', () => {
    expect(parse(withLight({})).lights).toEqual([light('l1', { settings: { output: 'A', power: 100 } })]);
  });

  it.each([
    { kind: 'switch', switchId: 's1', onWhen: 'straight' },
    { kind: 'switch', switchId: 's2', onWhen: 'turn' },
    { kind: 'train', trainId: 't1', onWhen: 'moving' },
    { kind: 'train', trainId: 't2', onWhen: 'stopped' },
  ])('keeps follow %o', (follow) => {
    expect(parse(withLight({ follow: { ...follow, extra: 1 } })).lights[0]!.follow).toStrictEqual(follow);
  });

  it.each([
    [{ deviceId: 'hub1' }, 'lights[0].deviceId: driver poweredUp has no lights'],
    [{ deviceId: 'esp1' }, 'lights[0].deviceId: driver mqtt has no lights'],
    [{ deviceId: 'nope' }, 'lights[0].deviceId: no such device'],
    [{ id: '' }, 'lights[0].id'],
    [{ name: 5 }, 'lights[0].name'],
    [{ follow: undefined }, 'lights[0].follow'],
    [{ follow: { kind: 'timer' } }, 'lights[0].follow.kind'],
    [{ follow: { kind: 'switch', switchId: 'nope', onWhen: 'turn' } }, 'lights[0].follow.switchId: no such switch'],
    [{ follow: { kind: 'train', trainId: 'nope', onWhen: 'moving' } }, 'lights[0].follow.trainId: no such train'],
    [{ follow: { kind: 'switch', switchId: 's1', onWhen: 'moving' } }, 'lights[0].follow.onWhen'],
    [{ follow: { kind: 'train', trainId: 't1', onWhen: 'turn' } }, 'lights[0].follow.onWhen'],
  ])('rejects a light with %o, naming the field', (change, message) => {
    expect(() => parse(withLight(change))).toThrow(`invalid config: ${message}`);
  });

  it('rejects a light setting out of range', () => {
    expect(() => parse(withLight({ settings: { power: 101 } }))).toThrow('lights[0].settings.power: must be 1 to 100');
  });

  it('rejects a duplicate light id', () => {
    expect(() => parse({ ...sample(), lights: [light('l1'), light('l1')] })).toThrow('lights[1].id: duplicate');
  });
});

describe('parseConfig signals', () => {
  it('parses a signal', () => {
    expect(parse(withSignals(signal())).signals).toStrictEqual([signal()]);
  });

  it('accepts a manual signal with rules and keeps them', () => {
    const manual = signal({
      mode: 'manual',
      lights: { stop: 'l1' },
      rules: [{ aspect: 'caution', when: [{ kind: 'train', trainId: 't1', state: 'stopped' }] }],
    });
    expect(parse(withSignals(manual)).signals).toStrictEqual([manual]);
  });

  it('keeps a rule without conditions, which always holds', () => {
    const fallback = signal({ rules: [{ aspect: 'caution', when: [] }] });
    expect(parse(withSignals(fallback)).signals).toStrictEqual([fallback]);
  });

  const rule = (condition: unknown) => ({ rules: [{ aspect: 'go', when: [condition] }] });

  it.each([
    [{ id: '' }, 'signals[0].id'],
    [{ name: null }, 'signals[0].name'],
    [{ lights: {} }, 'signals[0].lights: at least one light'],
    [{ lights: [] }, 'signals[0].lights'],
    [{ lights: { slow: 'l1' } }, 'signals[0].lights.slow: unknown aspect'],
    [JSON.parse('{ "lights": { "__proto__": "l1" } }'), 'signals[0].lights.__proto__: unknown aspect'],
    [{ lights: { stop: 'nope' } }, 'signals[0].lights.stop: no such light'],
    [{ lights: { stop: 'l1', go: 'l1' } }, 'signals[0].lights.go: already in signal S1'],
    [{ lights: { stop: 'l3' } }, 'signals[0].lights.stop: light follows something'],
    [{ mode: 'off' }, 'signals[0].mode'],
    [{ rules: {} }, 'signals[0].rules'],
    [{ rules: [null] }, 'signals[0].rules[0]'],
    [{ rules: [{ aspect: 'slow', when: [] }] }, 'signals[0].rules[0].aspect'],
    [{ rules: [{ aspect: 'go' }] }, 'signals[0].rules[0].when'],
    [rule(null), 'signals[0].rules[0].when[0]'],
    [rule({ kind: 'blockFree', blockId: 'b' }), 'signals[0].rules[0].when[0].kind'],
    [rule({ kind: 'switch', switchId: 'nope', position: 'turn' }), 'signals[0].rules[0].when[0].switchId: no such switch'],
    [rule({ kind: 'switch', switchId: 's1', position: 'curved' }), 'signals[0].rules[0].when[0].position'],
    [rule({ kind: 'train', trainId: 'nope', state: 'moving' }), 'signals[0].rules[0].when[0].trainId: no such train'],
    [rule({ kind: 'train', trainId: 't1', state: 'turn' }), 'signals[0].rules[0].when[0].state'],
  ])('rejects a signal with %o, naming the field', (change, message) => {
    expect(() => parse(withSignals(signal(change)))).toThrow(`invalid config: ${message}`);
  });

  it('refuses one light in two signals', () => {
    const other = signal({ id: 's2', name: 'S2', lights: { stop: 'l2' } });
    expect(() => parse(withSignals(signal(), other))).toThrow('signals[1].lights.stop: already in signal S1');
  });

  it('rejects a duplicate signal id', () => {
    expect(() => parse(withSignals(signal({ lights: { stop: 'l1' } }), signal({ lights: { stop: 'l2' } }))))
      .toThrow('signals[1].id: duplicate');
  });

  it.each([2, 3, 4])('refuses version %i, which only loadConfig converts', (version) => {
    expect(() => parse({ ...sample(), version })).toThrow('invalid config: version');
  });

  it.each(['reserved', 'free'])('keeps a condition on a block being %s', (state) => {
    const when = { kind: 'block', blockId: 'b1', state };
    expect(parse(withSignals(signal(rule({ ...when, extra: 1 })))).signals[0]!.rules[0]!.when).toStrictEqual([when]);
  });

  it.each([
    [{ kind: 'block', blockId: '', state: 'reserved' }, 'signals[0].rules[0].when[0].blockId'],
    [{ kind: 'block', blockId: 'b1', state: 'busy' }, 'signals[0].rules[0].when[0].state'],
  ])('rejects the condition %o', (condition, message) => {
    expect(() => parse(withSignals(signal(rule(condition))))).toThrow(`invalid config: ${message}`);
  });

  it('refuses a block as something a light follows', () => {
    const lights = [light('l1', { follow: { kind: 'block', blockId: 'b1', onWhen: 'free' } })];
    expect(() => parse({ ...sample(), lights })).toThrow('lights[0].follow.kind');
  });
});

describe('parseConfig sensors', () => {
  const sensorInfo: DriverInfo = {
    ...MQTT_INFO,
    roles: ['switch', 'sensor'],
    sensorFields: [{ key: 'index', type: 'number', min: 0, max: 31, step: 1, default: 0 }],
  };
  const infos = DRIVER_INFOS.map((info) => (info.id === 'mqtt' ? sensorInfo : info));
  const sensor = (more: Record<string, unknown> = {}) => ({
    id: 'g1', name: 'Gate', deviceId: 'esp1', settings: { index: 3 }, ...more,
  });
  const withSensors = (...sensors: unknown[]): unknown => ({ ...sample(), sensors });

  it('parses a version 5 config with sensors', () => {
    const config = parseConfig(withSensors(sensor()), infos);
    expect(config.sensors).toStrictEqual([sensor({ settings: { debounceMs: 2000, index: 3 } })]);
    expect(parseConfig(JSON.parse(JSON.stringify(config)), infos)).toStrictEqual(config);
  });

  it.each([200, 10000])('accepts a debounce of %i ms', (debounceMs) => {
    const config = parseConfig(withSensors(sensor({ settings: { debounceMs } })), infos);
    expect(config.sensors[0]!.settings).toEqual({ debounceMs, index: 0 });
  });

  it.each([100, 10001, 250])('refuses bad sensors: a debounce of %i ms', (debounceMs) => {
    expect(() => parseConfig(withSensors(sensor({ settings: { debounceMs } })), infos))
      .toThrow('sensors[0].settings.debounceMs');
  });

  it('refuses bad sensors: a device whose driver has none, and a duplicate id', () => {
    expect(() => parseConfig(withSensors(sensor({ deviceId: 'box1' })), infos))
      .toThrow('sensors[0].deviceId: driver aseries has no sensors');
    expect(() => parseConfig(withSensors(sensor(), sensor()), infos)).toThrow('sensors[1].id: duplicate');
  });
});

describe('parseConfig plans, engine and train fields', () => {
  const timing = { blockId: 'b1', kind: 'block', from: '1,2,6', to: '4,2,2', ms: 4200 };
  const plan = {
    trainId: 't1',
    steps: [{ kind: 'driveTo', blockId: 'b1' }, { kind: 'wait', seconds: 5 }, { kind: 'reverse' }],
    repeat: true,
  };
  const withTrain = (more: Record<string, unknown>): unknown => ({
    ...sample(),
    trains: [{ ...sample().trains[0], ...more }],
  });
  const withPlans = (...plans: unknown[]): unknown => ({ ...sample(), plans });

  it('parses a version 4 config with plans, engine and train fields', () => {
    const train = {
      ...sample().trains[0],
      classSpeeds: { fast: 100, normal: 50, slow: 30, crawl: 1 },
      timings: [
        timing,
        { blockId: 'b1', kind: 'stop', from: '1,2,6', to: null, ms: 1 },
        { blockId: 'b1', kind: 'start', from: '3,2,2', to: '4,2,0', ms: 900 },
        { blockId: 'b1', kind: 'start', from: '3,2,6', to: '4,2,0', ms: 700, estimated: true },
      ],
      timingsStale: true,
    };
    const config = { ...sample(), trains: [train], plans: [plan], engine: { marginMs: 3000 } };
    expect(parse(config)).toStrictEqual({ ...config, drivers: parse(config).drivers });
  });

  it('drops unknown fields', () => {
    const json = {
      ...sample(),
      trains: [{
        ...sample().trains[0],
        classSpeeds: { ...DEFAULT_CLASS_SPEEDS, warp: 100 },
        timings: [{ ...timing, extra: 1 }],
      }],
      plans: [{ ...plan, extra: 1, steps: [{ kind: 'reverse', seconds: 5 }] }],
      engine: { marginMs: 0, extra: 1 },
    };
    const config = parse(json);
    expect(config.trains[0]!.classSpeeds).toStrictEqual(DEFAULT_CLASS_SPEEDS);
    expect(config.trains[0]!.timings).toStrictEqual([timing]);
    expect(config.plans).toStrictEqual([{ trainId: 't1', steps: [{ kind: 'reverse' }], repeat: true }]);
    expect(config.engine).toStrictEqual({ marginMs: 0 });
  });

  it('keeps an estimated time as estimated, and reads estimated false as measured', () => {
    const config = parse(withTrain({ timings: [{ ...timing, estimated: true }, { ...timing, from: '3,2,6', estimated: false }] }));
    expect(config.trains[0]!.timings).toStrictEqual([{ ...timing, estimated: true }, { ...timing, from: '3,2,6' }]);
  });

  it('fills train defaults', () => {
    const { classSpeeds: _speeds, timings: _timings, timingsStale: _stale, ...bare } = sample().trains[0]!;
    const { plans: _plans, engine: _engine, ...rest } = sample();
    const config = parse({ ...rest, trains: [bare] });
    expect(config.trains[0]).toStrictEqual({ ...bare, ...uncalibrated() });
    expect(config.trains[0]!.classSpeeds).toEqual(DEFAULT_CLASS_SPEEDS);
    expect(config.trains[0]!.classSpeeds).not.toBe(DEFAULT_CLASS_SPEEDS);
    expect(config.engine).toStrictEqual({ marginMs: DEFAULT_MARGIN_MS });
    expect(config.plans).toStrictEqual([]);
  });

  it.each([
    [{ classSpeeds: null }, 'trains[0].classSpeeds'],
    [{ classSpeeds: { ...DEFAULT_CLASS_SPEEDS, fast: 0 } }, 'trains[0].classSpeeds.fast'],
    [{ classSpeeds: { ...DEFAULT_CLASS_SPEEDS, normal: 101 } }, 'trains[0].classSpeeds.normal'],
    [{ classSpeeds: { ...DEFAULT_CLASS_SPEEDS, slow: 50.5 } }, 'trains[0].classSpeeds.slow'],
    [{ classSpeeds: { fast: 80, normal: 60, slow: 40 } }, 'trains[0].classSpeeds.crawl'],
    [{ timings: {} }, 'trains[0].timings'],
    [{ timings: [null] }, 'trains[0].timings[0]'],
    [{ timings: [{ ...timing, blockId: '' }] }, 'trains[0].timings[0].blockId'],
    [{ timings: [{ ...timing, kind: 'pass' }] }, 'trains[0].timings[0].kind'],
    [{ timings: [{ ...timing, kind: 'stop' }] }, 'trains[0].timings[0].to'],
    [{ timings: [{ ...timing, to: null }] }, 'trains[0].timings[0].to'],
    [{ timings: [{ ...timing, kind: 'start', to: null }] }, 'trains[0].timings[0].to'],
    [{ timings: [{ ...timing, from: '1,2' }] }, 'trains[0].timings[0].from'],
    [{ timings: [{ ...timing, from: '1,2,8' }] }, 'trains[0].timings[0].from'],
    [{ timings: [{ ...timing, from: '1.5,2,6' }] }, 'trains[0].timings[0].from'],
    [{ timings: [{ ...timing, from: ['1,2,6'] }] }, 'trains[0].timings[0].from'],
    [{ timings: [{ ...timing, to: '1,2,6,0' }] }, 'trains[0].timings[0].to'],
    [{ timings: [{ ...timing, ms: 0 }] }, 'trains[0].timings[0].ms'],
    [{ timings: [{ ...timing, ms: -5 }] }, 'trains[0].timings[0].ms'],
    [{ timings: [{ ...timing, ms: 1.5 }] }, 'trains[0].timings[0].ms'],
    [{ timings: [{ ...timing, estimated: 'yes' }] }, 'trains[0].timings[0].estimated'],
    [{ timings: [{ ...timing, estimated: null }] }, 'trains[0].timings[0].estimated'],
    [{ timingsStale: 'yes' }, 'trains[0].timingsStale'],
  ])('refuses bad values: a train with %o', (change, message) => {
    expect(() => parse(withTrain(change))).toThrow(`invalid config: ${message}`);
  });

  it.each([-1, 10001, 1.5, '2000', undefined])('refuses a margin of %s', (marginMs) => {
    expect(() => parse({ ...sample(), engine: { marginMs } })).toThrow('invalid config: engine.marginMs');
  });

  it.each([0, 10000])('accepts a margin of %i', (marginMs) => {
    expect(parse({ ...sample(), engine: { marginMs } }).engine.marginMs).toBe(marginMs);
  });

  it.each([1, 3600])('accepts a wait of %i s', (seconds) => {
    const steps = [{ kind: 'wait', seconds }];
    expect(parse(withPlans({ ...plan, steps })).plans[0]!.steps).toStrictEqual(steps);
  });

  const step = (value: unknown) => ({ steps: [value] });

  it.each([
    [step({ kind: 'wait', seconds: 0 }), 'plans[0].steps[0].seconds'],
    [step({ kind: 'wait', seconds: 3601 }), 'plans[0].steps[0].seconds'],
    [step({ kind: 'wait', seconds: 1.5 }), 'plans[0].steps[0].seconds'],
    [step({ kind: 'jump' }), 'plans[0].steps[0].kind'],
    [step({ kind: 'driveTo', blockId: '' }), 'plans[0].steps[0].blockId'],
    [step(null), 'plans[0].steps[0]'],
    [{ steps: {} }, 'plans[0].steps'],
    [{ trainId: 'nope' }, 'plans[0].trainId: no such train'],
    [{ repeat: 1 }, 'plans[0].repeat'],
  ])('refuses bad values: a plan with %o', (change, message) => {
    expect(() => parse(withPlans({ ...plan, ...change }))).toThrow(`invalid config: ${message}`);
  });

  it('refuses two plans for one train', () => {
    expect(() => parse(withPlans(plan, plan))).toThrow('invalid config: plans[1].trainId: duplicate');
  });

  it('refuses plans that are no list', () => {
    expect(() => parse({ ...sample(), plans: {} })).toThrow('invalid config: plans');
  });
});

describe('convertV1', () => {
  it('turns boxes and hubs into devices', () => {
    expect(parse(convertV1(partOne()))).toEqual(converted());
  });

  it('keeps every part 1 pulse as it is', () => {
    const json = partOne();
    json.switches[0].power = 33;
    json.switches[0].ms = 15;
    expect(parse(convertV1(json)).switches[0].settings).toMatchObject({ power: 33, ms: 15 });
  });

  it('does not reuse a box id for a hub', () => {
    const json = partOne();
    json.boxes[1].id = 'hub-1';
    json.switches[2].boxId = 'hub-1';
    expect(convertV1(json).devices.map((device) => device.id)).toEqual(['box1', 'hub-1', 'hub-2', 'hub-3']);
  });

  it.each([
    [null, 'config'],
    [sample(), 'version'],
    [{ ...partOne(), boxes: [] }, 'switches[0].boxId'],
    [{ ...partOne(), trains: [{ ...partOne().trains[0], port: 'C' }] }, 'trains[0].port'],
  ])('refuses %o, which is not a part 1 config', (json, message) => {
    expect(() => convertV1(json)).toThrow(message);
  });
});

describe('loadConfig and saveConfig', () => {
  const load = () => loadConfig(path, DRIVER_INFOS);
  const save = (config: Config) => saveConfig(path, config, DRIVER_INFOS);

  it('gives an empty config for a missing file', async () => {
    expect(await load()).toEqual({ config: emptyConfig(), warning: null });
  });

  it('converts a part 1 file and keeps a copy of it', async () => {
    const original = JSON.stringify(partOne());
    await writeFile(path, original);
    expect(await load()).toEqual({ config: converted(), warning: null });
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'config.v1.json.bak']);
    expect(await readFile(join(dir, 'config.v1.json.bak'), 'utf8')).toBe(original);
    expect((await stat(join(dir, 'config.v1.json.bak'))).mode & 0o777).toBe(0o600);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(converted());
  });

  it('converts a part 1 file only once', async () => {
    await writeFile(path, JSON.stringify(partOne()));
    await load();
    await rm(join(dir, 'config.v1.json.bak'));
    expect((await load()).config).toEqual(converted());
    expect(await readdir(dir)).toEqual(['config.json']);
  });

  it.each(['{ not json', '{"boxes": 1}', '{"version": 4}', '{"version": 5}', '{"version": 6}', 'null'])(
    'backs up an unusable file containing %s',
    async (content) => {
      await writeFile(path, content);
      const { config, warning } = await load();
      expect(config).toEqual(emptyConfig());
      expect(warning).toContain('config.json.bak');
      expect(await readdir(dir)).toEqual(['config.json.bak']);
      expect(await readFile(`${path}.bak`, 'utf8')).toBe(content);
    },
  );

  it('never overwrites an earlier backup', async () => {
    const contents = ['first', 'second', 'third'];
    const names = ['config.json.bak', 'config.json.bak.1', 'config.json.bak.2'];
    for (const [i, content] of contents.entries()) {
      await writeFile(path, content);
      expect((await load()).warning).toContain(`moved to ${join(dir, names[i]!)} (`);
    }
    expect((await readdir(dir)).sort()).toEqual(names);
    for (const [i, content] of contents.entries()) expect(await readFile(join(dir, names[i]!), 'utf8')).toBe(content);
  });

  it('keeps the file contents out of the warning', async () => {
    await writeFile(path, '{"pin": "8642" oops');
    expect((await load()).warning).not.toContain('8642');
  });

  it('passes on other read errors', async () => {
    await expect(loadConfig(dir, DRIVER_INFOS)).rejects.toThrow('EISDIR');
  });

  const versionFour = () => {
    const { sensors: _sensors, ...rest } = sample();
    return { ...rest, version: 4 };
  };

  const versionThree = () => {
    const { plans: _plans, engine: _engine, ...rest } = versionFour();
    const trains = rest.trains.map(({ classSpeeds: _s, timings: _t, timingsStale: _st, ...train }) => train);
    return { ...rest, version: 3, trains, switches: [sample().switches[0]] };
  };

  const versionTwo = () => {
    const { lights: _lights, signals: _signals, ...rest } = versionThree();
    return { ...rest, version: 2 };
  };

  it('converts version 4 on load', async () => {
    const original = JSON.stringify(versionFour());
    await writeFile(path, original);
    expect(await load()).toEqual({ config: sample(), warning: null });
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'config.v4.json.bak']);
    expect(await readFile(join(dir, 'config.v4.json.bak'), 'utf8')).toBe(original);
    expect((await stat(join(dir, 'config.v4.json.bak'))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(sample());
  });

  it('keeps an earlier version 4 copy', async () => {
    await writeFile(join(dir, 'config.v4.json.bak'), 'earlier');
    await writeFile(path, JSON.stringify(versionFour()));
    await load();
    expect(await readFile(join(dir, 'config.v4.json.bak'), 'utf8')).toBe('earlier');
    expect(await readFile(join(dir, 'config.v4.json.bak.1'), 'utf8')).toBe(JSON.stringify(versionFour()));
  });

  it('moves an unusable version 4 file aside without converting it', async () => {
    await writeFile(path, JSON.stringify({ ...versionFour(), devices: {} }));
    expect((await load()).warning).toContain('config.json.bak');
    expect(await readdir(dir)).toEqual(['config.json.bak']);
  });

  it('converts version 3 on load', async () => {
    const original = JSON.stringify(versionThree());
    await writeFile(path, original);
    const expected = { ...sample(), switches: [sample().switches[0]] };
    expect(await load()).toEqual({ config: expected, warning: null });
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'config.v3.json.bak']);
    expect(await readFile(join(dir, 'config.v3.json.bak'), 'utf8')).toBe(original);
    expect((await stat(join(dir, 'config.v3.json.bak'))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(expected);
  });

  it('keeps an earlier version 3 copy', async () => {
    await writeFile(join(dir, 'config.v3.json.bak'), 'earlier');
    await writeFile(path, JSON.stringify(versionThree()));
    await load();
    expect(await readFile(join(dir, 'config.v3.json.bak'), 'utf8')).toBe('earlier');
    expect(await readFile(join(dir, 'config.v3.json.bak.1'), 'utf8')).toBe(JSON.stringify(versionThree()));
  });

  it('moves an unusable version 3 file aside without converting it', async () => {
    await writeFile(path, JSON.stringify({ ...versionThree(), devices: {} }));
    expect((await load()).warning).toContain('config.json.bak');
    expect(await readdir(dir)).toEqual(['config.json.bak']);
  });

  it('converts a version 2 file and keeps a copy of it', async () => {
    const original = JSON.stringify(versionTwo());
    await writeFile(path, original);
    const expected = { ...sample(), switches: [sample().switches[0]] };
    expect(await load()).toEqual({ config: expected, warning: null });
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'config.v2.json.bak']);
    expect(await readFile(join(dir, 'config.v2.json.bak'), 'utf8')).toBe(original);
    expect((await stat(join(dir, 'config.v2.json.bak'))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(expected);
  });

  it('keeps an earlier version 2 copy', async () => {
    await writeFile(join(dir, 'config.v2.json.bak'), 'earlier');
    await writeFile(path, JSON.stringify(versionTwo()));
    await load();
    expect(await readFile(join(dir, 'config.v2.json.bak'), 'utf8')).toBe('earlier');
    expect(await readFile(join(dir, 'config.v2.json.bak.1'), 'utf8')).toBe(JSON.stringify(versionTwo()));
  });

  it('moves an unusable version 2 file aside without converting it', async () => {
    await writeFile(path, JSON.stringify({ ...versionTwo(), devices: {} }));
    expect((await load()).warning).toContain('config.json.bak');
    expect(await readdir(dir)).toEqual(['config.json.bak']);
  });

  it('round-trips', async () => {
    await save(sample());
    expect(await load()).toEqual({ config: sample(), warning: null });
  });

  it('round-trips an estimated time', async () => {
    const estimated = { blockId: 'b1', kind: 'block', from: '1,2,6', to: '4,2,2', ms: 4200, estimated: true } as const;
    const config = { ...sample(), trains: sample().trains.map((t) => ({ ...t, timings: [estimated] })) };
    await save(config);
    expect((await load()).config.trains[0]!.timings).toStrictEqual([estimated]);
  });

  it('replaces the file by renaming a temporary file', async () => {
    await writeFile(path, 'old');
    await link(path, join(dir, 'old-link'));
    await save(sample());
    // Writing in place would have changed the linked file too.
    expect(await readFile(join(dir, 'old-link'), 'utf8')).toBe('old');
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'old-link']);
  });

  it('writes nothing for an invalid config', async () => {
    await save(sample());
    const before = await readFile(path, 'utf8');
    await expect(save({ ...sample(), devices: [] })).rejects.toThrow('trains[0].deviceId');
    expect(await readFile(path, 'utf8')).toBe(before);
    expect(await readdir(dir)).toEqual(['config.json']);
  });

  it('saves the normalised config', async () => {
    const config = sample();
    config.switches[0].name = '  Siding  ';
    await save(config);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(sample());
  });

  it('survives saves that overlap', async () => {
    await Promise.all([save(sample()), save(sample())]);
    expect((await load()).config).toEqual(sample());
    expect(await readdir(dir)).toEqual(['config.json']);
  });
});
