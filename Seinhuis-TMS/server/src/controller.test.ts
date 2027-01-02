import { timingSafeEqual } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLASS_SPEEDS, emptyConfig, parseConfig } from './config.ts';
import type { Config } from './config.ts';
import { Controller } from './controller.ts';
import type { Position, State } from './controller.ts';
import { ASERIES_INFO } from './drivers/aseries/info.ts';
import { ASeriesDriver } from './drivers/aseries/driver.ts';
import { MqttDriver } from './drivers/mqtt/driver.ts';
import { MQTT_INFO } from './drivers/mqtt/info.ts';
import { POWERED_UP_INFO } from './drivers/poweredUp/info.ts';
import { PoweredUpDriver } from './drivers/poweredUp/driver.ts';
import type {
  Aspect, DeviceStatus, Driver, DriverConfig, DriverInfo, Follow, LightConfig, PlanConfig, SensorConfig, SignalConfig,
  SwitchConfig, Timing, TrainConfig,
} from './drivers/types.ts';
import { estimateTimings } from './engine/estimate.ts';
import { findRoute, placeKey, portKey, type Place } from './engine/graph.ts';
import { FakeClock } from './engine/positions.ts';
import { Engine } from './engine/engine.ts';
import { ScaledClock } from './engine/scaledClock.ts';
import { SensorSimulation } from './drivers/simulated/simulation.ts';
import { FakeAdvertiser } from './hardware/advertiser.ts';
import { PAIRING, STOP, packet } from './hardware/aSeries.ts';
import { FakeHubs } from './hardware/hubs.ts';
import { PacketQueue } from './hardware/packetQueue.ts';
import { paths, type Block, type Cell, type Hand, type Layout, type Point } from './layout/geometry.ts';
import { emptyLayout } from './layout/layout.ts';

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

vi.mock('./engine/estimate.ts', async (original) => {
  const actual = await original<typeof import('./engine/estimate.ts')>();
  return { ...actual, estimateTimings: vi.fn(actual.estimateTimings) };
});

type Fault = { message: string; stopAll?: boolean };

class FakeDriver implements Driver {
  readonly info: DriverInfo;
  /** Commands in the order they came, with the config the driver had then. */
  calls: unknown[][] = [];
  configs: DriverConfig[] = [];
  notReady = new Set<string>();
  found: { id: string; name: string }[] = [];
  refusal: string | null = null;
  checked: DriverConfig[] = [];
  onSetSpeed: () => Promise<void> = async () => {};
  onThrow: () => Promise<void> = async () => {};
  onStopAll: () => Promise<void> = async () => {};
  onAction: () => Promise<void> = async () => {};
  onStart: () => Promise<void> = async () => {};
  onSetLight: (light: LightConfig, on: boolean) => Promise<void> = async () => {};
  /** The light configs that setLight got, in order. */
  sentLights: LightConfig[] = [];
  closed = false;
  changed: () => void = () => {};
  positioned: (switchId: string, position: Position | null) => void = () => {};
  fault: (fault: Fault) => void = () => {};

  constructor(info: DriverInfo) {
    this.info = info;
  }

  get config(): DriverConfig {
    return this.configs.at(-1)!;
  }

  start(): Promise<void> {
    return this.onStart();
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  check(config: DriverConfig): string | null {
    this.checked.push(config);
    return this.refusal;
  }

  configure(config: DriverConfig): void {
    this.configs.push(config);
    this.calls.push(['configure']);
  }

  status(): { devices: Record<string, DeviceStatus>; found: { id: string; name: string }[] } {
    const devices = Object.fromEntries(
      this.config.devices.map(({ id }) => {
        const ready = !this.notReady.has(id);
        return [id, { ready, status: ready ? 'online' : 'offline' }];
      }),
    );
    return { devices, found: this.found };
  }

  deviceAction(deviceId: string, action: string): Promise<void> {
    this.calls.push(['deviceAction', deviceId, action]);
    return this.onAction();
  }

  driverAction(action: string): Promise<void> {
    this.calls.push(['driverAction', action]);
    return this.onAction();
  }

  setSpeed(train: TrainConfig, percent: number): Promise<void> {
    this.calls.push(['setSpeed', train.id, percent, train.deviceId, train.settings]);
    return this.onSetSpeed();
  }

  throwSwitch(item: SwitchConfig, position: Position): Promise<void> {
    this.calls.push(['throwSwitch', item.id, position]);
    return this.onThrow();
  }

  setLight(light: LightConfig, on: boolean): Promise<void> {
    this.calls.push(['setLight', light.id, on]);
    this.sentLights.push(light);
    return this.onSetLight(light, on);
  }

  stopAll(): Promise<void> {
    this.calls.push(['stopAll']);
    return this.onStopAll();
  }

  onChange(cb: () => void): void {
    this.changed = cb;
  }

  onPosition(cb: (switchId: string, position: Position | null) => void): void {
    this.positioned = cb;
  }

  onFault(cb: (fault: Fault) => void): void {
    this.fault = cb;
  }

  /** The commands without the configure calls. */
  get commands(): unknown[][] {
    return this.calls.filter(([name]) => name !== 'configure');
  }
}

const HUB = { id: 'h1', name: 'Hub one', driver: 'poweredUp', settings: { hubId: 'x1' } };
const BOX = { id: 'b1', name: 'Box', driver: 'aseries', settings: {} };
const BOARD = { id: 'm1', name: 'Board', driver: 'mqtt', settings: { board: 'yard', answerMs: 2000 } };

const train = (id: string, deviceId: string, settings: TrainConfig['settings']): TrainConfig => ({
  id, name: id, deviceId, settings, classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
});
const pulse = (output: 'A' | 'B', more: SwitchConfig['settings'] = {}) => ({
  output, power: 60, ms: 50, straightIsForward: true, ...more,
});

function testConfig(): Config {
  return {
    ...emptyConfig(),
    drivers: { mqtt: { boardPassword: '' } },
    devices: [HUB, BOX, BOARD],
    trains: [train('t1', 'h1', { port: 'A' }), train('t2', 'b1', { output: 'B', reverse: false })],
    switches: [
      { id: 's1', name: 'Yard', deviceId: 'b1', settings: pulse('A') },
      { id: 's2', name: 'Shed', deviceId: 'm1', settings: { index: 0 } },
    ],
  };
}

let hubs: FakeDriver;
let boxes: FakeDriver;
let boards: FakeDriver;
let saved: Config[];
let save: (c: Config) => Promise<void>;
let controller: Controller;
let savedLayouts: Layout[];
let saveLayout: (l: Layout) => Promise<void>;

function build(
  options: {
    config?: Config; layout?: Layout; layoutWarning?: string; drivers?: Driver[]; clock?: FakeClock;
    simulation?: { clock: ScaledClock; hit?: (sensorId: string) => void };
  } = {},
): Controller {
  return new Controller({
    clock: options.clock,
    simulation: options.simulation,
    drivers: options.drivers ?? [hubs, boxes, boards],
    config: options.config ?? testConfig(),
    save: (c) => save(c),
    layout: options.layout ?? emptyLayout(),
    saveLayout: (l) => saveLayout(l),
    layoutWarning: options.layoutWarning,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  hubs = new FakeDriver(POWERED_UP_INFO);
  boxes = new FakeDriver(ASERIES_INFO);
  boards = new FakeDriver(MQTT_INFO);
  saved = [];
  save = async (c) => void saved.push(c);
  savedLayouts = [];
  saveLayout = async (l) => void savedLayouts.push(l);
  controller = build();
});

afterEach(() => {
  vi.useRealTimers();
});

const never = () => new Promise<void>(() => {});
const fail = (message: string) => async () => {
  throw new Error(message);
};

describe('drivers', () => {
  it('are configured with their own part of the config', () => {
    expect(hubs.config).toEqual({ settings: {}, devices: [HUB], trains: [testConfig().trains[0]], switches: [], lights: [], sensors: [] });
    expect(boxes.config.trains.map(({ id }) => id)).toEqual(['t2']);
    expect(boxes.config.switches.map(({ id }) => id)).toEqual(['s1']);
    expect(boards.config).toMatchObject({ settings: { boardPassword: '' }, devices: [BOARD] });
    expect(boards.config.switches.map(({ id }) => id)).toEqual(['s2']);
  });

  it('are part of the state, with their devices and found items', () => {
    hubs.found = [{ id: 'x1', name: 'HUB' }];
    boards.notReady.add('m1');
    const state = controller.state();
    expect(state.drivers).toEqual([POWERED_UP_INFO, ASERIES_INFO, MQTT_INFO]);
    expect(state.devices).toEqual({
      h1: { ready: true, status: 'online' },
      b1: { ready: true, status: 'online' },
      m1: { ready: false, status: 'offline' },
    });
    expect(state.found).toEqual({ poweredUp: [{ id: 'x1', name: 'HUB' }], aseries: [], mqtt: [] });
  });

  it('send a new state on a change', () => {
    const changes = vi.fn();
    controller.onChange(changes);
    boards.notReady.add('m1');
    boards.changed();
    expect((changes.mock.lastCall![0] as State).devices.m1!.ready).toBe(false);
  });

  it('set a switch position on their own', () => {
    const changes = vi.fn();
    controller.onChange(changes);
    boards.positioned('s2', 'turn');
    expect((changes.mock.lastCall![0] as State).switchPositions.s2).toBe('turn');
    boards.positioned('s2', null);
    expect(controller.state().switchPositions.s2).toBeNull();
    boards.positioned('gone', 'turn');
    expect(controller.state().switchPositions).toEqual({ s2: null });
  });

  it('report a fault, and stop everything when it asks for that', async () => {
    await controller.setSpeed('t1', 40);
    hubs.fault({ message: 'could not stop hub one: no answer' });
    expect(controller.state().errors).toEqual(['could not stop hub one: no answer']);
    expect(boxes.commands).toEqual([]);
    boxes.fault({ message: 'box lost', stopAll: true });
    await vi.advanceTimersByTimeAsync(0);
    for (const driver of [hubs, boxes, boards]) expect(driver.commands.at(-1)).toEqual(['stopAll']);
    expect(controller.state().errors).toEqual(['could not stop hub one: no answer', 'box lost']);
    expect(controller.state().speeds).toEqual({ t1: 0, t2: 0 });
  });

  it('start all, also when one fails', async () => {
    const started = vi.fn(async () => {});
    hubs.onStart = fail('no radio');
    boards.onStart = started;
    await controller.start();
    expect(started).toHaveBeenCalled();
    expect(controller.state().errors).toEqual(['poweredUp: no radio']);
  });

  it('close all, also when one fails', async () => {
    vi.spyOn(hubs, 'close').mockRejectedValue(new Error('broken'));
    await controller.close();
    expect(boards.closed).toBe(true);
  });
});

describe('setSpeed', () => {
  it('gives the driver of the train the clamped speed', async () => {
    await controller.setSpeed('t1', 150);
    expect(hubs.commands).toEqual([['setSpeed', 't1', 100, 'h1', { port: 'A' }]]);
    expect(boxes.commands).toEqual([]);
    expect(controller.state().speeds.t1).toBe(100);
  });

  it.each([NaN, Infinity])('rejects a speed of %s', async (percent) => {
    await controller.setSpeed('t1', percent);
    expect(hubs.commands).toEqual([]);
    expect(controller.state().errors).toEqual(['invalid speed']);
  });

  it('reports an unknown train', async () => {
    await controller.setSpeed('nope', 10);
    expect(controller.state().errors).toEqual(['unknown train']);
  });

  it('refuses when the device is not ready', async () => {
    hubs.notReady.add('h1');
    await controller.setSpeed('t1', 10);
    expect(hubs.commands).toEqual([]);
    expect(controller.state().errors).toEqual(['Hub one is not ready']);
    expect(controller.state().speeds.t1).toBeUndefined();
  });

  it('records no speed when the driver fails', async () => {
    hubs.onSetSpeed = fail('no motor on port A');
    await controller.setSpeed('t1', 10);
    expect(controller.state().errors).toEqual(['no motor on port A']);
    expect(controller.state().speeds.t1).toBeUndefined();
  });

  it('does not record a speed that stopAll overtook', async () => {
    let finish = () => {};
    hubs.onSetSpeed = () => new Promise<void>((resolve) => (finish = resolve));
    const speeding = controller.setSpeed('t1', 50);
    await controller.stopAll();
    finish();
    await speeding;
    expect(controller.state().speeds.t1).toBe(0);
  });
});

describe('setSwitchPosition', () => {
  it('records an unknown position without running the motor, also while the device is not ready', () => {
    const changes = vi.fn();
    controller.onChange(changes);
    boxes.notReady.add('b1');
    controller.setSwitchPosition('s1', 'turn');
    expect((changes.mock.lastCall![0] as State).switchPositions.s1).toBe('turn');
    expect(boxes.commands).toEqual([]);
    expect(controller.state().errors).toEqual([]);
  });

  it('leaves a known position alone', () => {
    boards.positioned('s2', 'straight');
    controller.setSwitchPosition('s2', 'turn');
    expect(controller.state().switchPositions.s2).toBe('straight');
  });

  it('records nothing while the switch is being thrown', async () => {
    let finish = () => {};
    boards.onThrow = () => new Promise<void>((resolve) => (finish = resolve));
    const throwing = controller.throwSwitch('s2', 'turn');
    controller.setSwitchPosition('s2', 'straight');
    expect(controller.state().switchPositions.s2).toBeNull();
    finish();
    await throwing;
  });

  it('refuses an unknown switch and an unknown position', () => {
    controller.setSwitchPosition('nope', 'turn');
    controller.setSwitchPosition('s1', 'left' as 'turn');
    expect(controller.state().errors).toEqual(['unknown switch', 'invalid position']);
  });
});

describe('throwSwitch', () => {
  it('is unknown while the driver throws and the position once it is done', async () => {
    boards.positioned('s2', 'straight');
    let finish = () => {};
    boards.onThrow = () => new Promise<void>((resolve) => (finish = resolve));
    const throwing = controller.throwSwitch('s2', 'turn');
    expect(boards.commands).toEqual([['throwSwitch', 's2', 'turn']]);
    expect(controller.state().switchPositions.s2).toBeNull();
    expect(controller.state().busy).toEqual(['s2']);
    finish();
    await throwing;
    expect(controller.state().switchPositions.s2).toBe('turn');
    expect(controller.state().busy).toEqual([]);
  });

  it('is unknown when the driver fails', async () => {
    boards.onThrow = async () => {
      boards.positioned('s2', 'straight');
      throw new Error('Shed did not answer');
    };
    await controller.throwSwitch('s2', 'turn');
    expect(controller.state().switchPositions.s2).toBeNull();
    expect(controller.state().errors).toEqual(['Shed did not answer']);
  });

  it('refuses an unknown switch, an unknown position and a device that is not ready', async () => {
    boxes.notReady.add('b1');
    await controller.throwSwitch('nope', 'turn');
    await controller.throwSwitch('s1', 'left' as 'turn');
    await controller.throwSwitch('s1', 'turn');
    expect(boxes.commands).toEqual([]);
    expect(controller.state().errors).toEqual(['unknown switch', 'invalid position', 'Box is not ready']);
  });

  it('reports no error for a throw that stopAll cancelled', async () => {
    let cancel = () => {};
    boxes.onThrow = () => new Promise<void>((_, reject) => (cancel = () => reject(new Error('cancelled'))));
    const throwing = controller.throwSwitch('s1', 'turn');
    await controller.stopAll();
    cancel();
    await throwing;
    expect(controller.state().errors).toEqual([]);
    expect(controller.state().switchPositions.s1).toBeNull();
  });
});

describe('requestSwitch', () => {
  it('throws a switch whose position is known', async () => {
    boards.positioned('s2', 'straight');
    await controller.requestSwitch('s2', 'turn');
    expect(boards.commands).toEqual([['throwSwitch', 's2', 'turn']]);
    expect(controller.state().switchPositions.s2).toBe('turn');
  });

  it('does not run the motor of a switch that is already there', async () => {
    controller.setSwitchPosition('s1', 'turn');
    await controller.requestSwitch('s1', 'turn');
    expect(boxes.commands).toEqual([]);
  });

  it('refuses while the position is unknown, and says so only to the caller', async () => {
    await expect(controller.requestSwitch('s1', 'turn')).rejects.toThrow('the position of Yard is unknown, set it on the page first');
    expect(boxes.commands).toEqual([]);
    expect(controller.state().errors).toEqual([]);
  });

  it('refuses while the switch is being thrown', async () => {
    let finish = () => {};
    boards.onThrow = () => new Promise<void>((resolve) => (finish = resolve));
    const throwing = controller.throwSwitch('s2', 'turn');
    await expect(controller.requestSwitch('s2', 'straight')).rejects.toThrow('Shed is being thrown');
    finish();
    await throwing;
    expect(boards.commands).toHaveLength(1);
  });

  it('rejects with the reason of a refusal or a failure', async () => {
    controller.setSwitchPosition('s1', 'straight');
    controller.setSwitchPosition('s2', 'straight');
    boxes.notReady.add('b1');
    await expect(controller.requestSwitch('s1', 'turn')).rejects.toThrow('Box is not ready');
    await expect(controller.requestSwitch('nope', 'turn')).rejects.toThrow('unknown switch');
    boards.onThrow = fail('Shed did not answer');
    await expect(controller.requestSwitch('s2', 'turn')).rejects.toThrow('Shed did not answer');
    expect(controller.state().switchPositions.s2).toBeNull();
  });
});

describe('actions', () => {
  it('are passed to the driver, with the device busy while they run', async () => {
    let finish = () => {};
    boxes.onAction = () => new Promise<void>((resolve) => (finish = resolve));
    const pairing = controller.deviceAction('b1', 'pair');
    expect(controller.state().busy).toEqual(['b1']);
    finish();
    await pairing;
    expect(boxes.commands).toEqual([['deviceAction', 'b1', 'pair']]);
    expect(controller.state().busy).toEqual([]);
    hubs.onAction = async () => {};
    await controller.driverAction('poweredUp', 'scan');
    expect(hubs.commands).toEqual([['driverAction', 'scan']]);
  });

  it('are refused when unknown, and report their failure', async () => {
    await controller.deviceAction('nope', 'pair');
    await controller.deviceAction('b1', 'connect');
    await controller.driverAction('nope', 'scan');
    await controller.driverAction('aseries', 'scan');
    expect([...boxes.commands, ...hubs.commands]).toEqual([]);
    hubs.onAction = fail('unknown hub');
    await controller.deviceAction('h1', 'connect');
    expect(controller.state().errors).toEqual([
      'unknown device', 'unknown action', 'unknown driver', 'unknown action', 'unknown hub',
    ]);
    expect(controller.state().busy).toEqual([]);
  });
});

describe('stopAll', () => {
  it('stops every driver, sets every speed to 0 and empties busy', async () => {
    await controller.setSpeed('t1', 40);
    boxes.onAction = never;
    void controller.deviceAction('b1', 'pair');
    await controller.stopAll();
    for (const driver of [hubs, boxes, boards]) expect(driver.commands.at(-1)).toEqual(['stopAll']);
    expect(controller.state()).toMatchObject({ busy: [], errors: [], speeds: { t1: 0, t2: 0 } });
  });

  it('does not wait more than 1 s for a driver that hangs, and names it', async () => {
    hubs.onStopAll = never;
    let done = false;
    const stopping = controller.stopAll().then(() => (done = true));
    // At once: the others do not wait for the hanging one.
    expect(boxes.commands).toEqual([['stopAll']]);
    expect(boards.commands).toEqual([['stopAll']]);
    expect(controller.state().speeds).toEqual({ t1: 0, t2: 0 });
    await vi.advanceTimersByTimeAsync(1199);
    expect(done).toBe(true);
    await stopping;
    expect(controller.state().errors).toEqual(['could not stop poweredUp: no answer']);
  });

  it('reports a driver that fails and still stops the others', async () => {
    hubs.onStopAll = () => {
      throw new Error('broken');
    };
    boxes.onStopAll = fail('advertise failed');
    await controller.stopAll();
    expect(boards.commands).toEqual([['stopAll']]);
    expect(controller.state().errors).toEqual([
      'could not stop poweredUp: broken', 'could not stop aseries: advertise failed',
    ]);
  });
});

describe('config edits', () => {
  it('saves a new train, configures its driver and notifies', async () => {
    const changes = vi.fn();
    controller.onChange(changes);
    await controller.saveTrain(train('t3', 'h1', { port: 'B' }));
    expect(saved[0]!.trains).toHaveLength(3);
    expect(hubs.config.trains.map(({ id }) => id)).toEqual(['t1', 't3']);
    expect((changes.mock.lastCall![0] as State).config.trains).toHaveLength(3);
  });

  const edits: [string, () => Promise<void>][] = [
    ['saveDevice', () => controller.saveDevice({ ...BOX, id: 'b2' })],
    ['deleteDevice', () => controller.deleteDevice('h9')],
    ['saveTrain', () => controller.saveTrain(train('t3', 'h1', { port: 'B' }))],
    ['deleteTrain', () => controller.deleteTrain('t1')],
    ['saveSwitch', () => controller.saveSwitch({ id: 's3', name: 'New', deviceId: 'b1', settings: pulse('A') })],
    ['deleteSwitch', () => controller.deleteSwitch('s1')],
    ['saveDriverSettings', () => controller.saveDriverSettings('mqtt', { boardPassword: 'abcdefgh' })],
    ['setPin', () => controller.setPin('1234')],
  ];

  it.each(edits)('%s is refused by the check of a driver, which is named', async (_, edit) => {
    // The new config is checked first; the current one has no problem.
    vi.spyOn(boards, 'check').mockReturnValueOnce('board yard is used twice');
    const before = controller.state();
    const configured = boards.configs.length;
    await expect(edit()).rejects.toThrow('mqtt: board yard is used twice');
    expect(saved).toEqual([]);
    expect(boards.configs).toHaveLength(configured);
    expect(controller.state()).toEqual(before);
  });

  it.each(edits)('%s runs every check on the new part and then configures', async (_, edit) => {
    const counts = () => [hubs, boxes, boards].map((d) => [d.checked.length, d.configs.length]);
    const before = counts();
    await edit();
    expect(counts()).toEqual(before.map(([checked, configs]) => [checked! + 1, configs! + 1]));
    expect(boards.checked.at(-1)).toEqual(boards.config);
    expect(saved).toHaveLength(1);
  });

  it('reports a saved config that a driver check refuses', () => {
    boards.refusal = 'board yard is used twice';
    expect(build().state().errors).toEqual(['mqtt: board yard is used twice']);
  });

  it('accepts edits that leave a problem of the saved config as it was, and refuses new ones', async () => {
    const config = testConfig();
    config.devices.push({ ...BOARD, id: 'm2' });
    const mqtt = new MqttDriver({ url: 'mqtt://127.0.0.1:1', username: '', password: '' });
    const broken = build({ config, drivers: [hubs, boxes, mqtt] });
    const errors = ['mqtt: board yard is used twice'];
    expect(broken.state().errors).toEqual(errors);

    await broken.setPin('1234');
    await broken.saveSwitch({ id: 's3', name: 'New', deviceId: 'm1', settings: { index: 1 } });
    await broken.saveDevice({ ...BOARD, id: 'm3', settings: { ...BOARD.settings, board: 'shed' } });
    expect(saved).toHaveLength(3);

    await expect(broken.saveDevice({ ...BOARD, id: 'm4', settings: { ...BOARD.settings, board: 'shed' } })).rejects.toThrow(
      /^mqtt: board shed is used twice$/,
    );
    expect(saved).toHaveLength(3);
    expect(broken.state().errors).toEqual(errors);
  });

  it('keeps both of two edits made at once', async () => {
    await Promise.all([
      controller.saveDevice({ ...BOX, id: 'b2' }),
      controller.saveDevice({ ...BOX, id: 'b3' }),
    ]);
    expect(saved.at(-1)!.devices.map(({ id }) => id)).toEqual(['h1', 'b1', 'm1', 'b2', 'b3']);
  });

  it('refuses to delete a device that has trains, switches, lights or sensors', async () => {
    for (const id of ['h1', 'b1', 'm1']) {
      await expect(controller.deleteDevice(id)).rejects.toThrow('device still has trains, switches, lights or sensors');
    }
    expect(saved).toEqual([]);
    await controller.deleteSwitch('s2');
    await controller.deleteDevice('m1');
    expect(controller.state().config.devices.map(({ id }) => id)).toEqual(['h1', 'b1']);
    expect(boards.config.devices).toEqual([]);
  });

  it('refuses to delete a device that has only lights', async () => {
    const lit = { id: 'l1', name: 'Lamp', deviceId: 'b2', settings: { output: 'B', power: 100 }, follow: { kind: 'manual' as const } };
    controller = build({ config: { ...testConfig(), devices: [...testConfig().devices, { ...BOX, id: 'b2' }], lights: [lit] } });
    await expect(controller.deleteDevice('b2')).rejects.toThrow('device still has trains, switches, lights or sensors');
    expect(saved).toEqual([]);
    expect(controller.state().config.devices.map(({ id }) => id)).toContain('b2');
  });

  it('rejects an invalid switch and saves nothing', async () => {
    const bad = { id: 's1', name: 'Yard', deviceId: 'b1', settings: pulse('A', { power: 0 }) };
    await expect(controller.saveSwitch(bad)).rejects.toThrow('power');
    await expect(controller.saveDevice({ ...BOX, driver: 'nope' })).rejects.toThrow('unknown driver');
    await expect(controller.saveDriverSettings('nope', {})).rejects.toThrow('unknown driver');
    expect(saved).toEqual([]);
    expect(controller.state().config.switches[0]!.settings.power).toBe(60);
  });

  it('keeps the old config when saving fails, and stops nothing', async () => {
    await controller.setSpeed('t1', 40);
    save = fail('disk full');
    await expect(controller.deleteTrain('t1')).rejects.toThrow('disk full');
    expect(controller.state().config.trains).toHaveLength(2);
    expect(controller.state().speeds).toEqual({ t1: 40 });
    expect(hubs.commands).toHaveLength(1);
    save = async () => {};
    await controller.deleteTrain('t2');
    expect(controller.state().config.trains.map(({ id }) => id)).toEqual(['t1']);
  });

  const stopped = (driver: FakeDriver) => driver.calls.slice(-2);

  it.each<[string, () => Promise<void>]>([
    ['is deleted', () => controller.deleteTrain('t1')],
    ['gets another port', () => controller.saveTrain(train('t1', 'h1', { port: 'B' }))],
    ['moves to another device', () => controller.saveTrain(train('t1', 'b1', { output: 'A' }))],
    ['is on a device that changes', () => controller.saveDevice({ ...HUB, settings: { hubId: 'x2' } })],
  ])('stops a train with its old config, before configure, when it %s', async (_, edit) => {
    await controller.setSpeed('t1', 40);
    hubs.calls = [];
    await edit();
    expect(hubs.calls).toEqual([['setSpeed', 't1', 0, 'h1', { port: 'A' }], ['configure']]);
    expect(controller.state().speeds).toEqual({});
  });

  it('stops nothing for a change of a name', async () => {
    await controller.setSpeed('t1', 40);
    hubs.calls = [];
    await controller.saveTrain({ ...train('t1', 'h1', { port: 'A' }), name: 'Red' });
    await controller.saveDevice({ ...HUB, name: 'Other' });
    expect(hubs.commands).toEqual([]);
    expect(controller.state().speeds).toEqual({ t1: 40 });
    expect(stopped(hubs)).toEqual([['configure'], ['configure']]);
  });

  it('sends no stop to a device that is not ready and has no running train', async () => {
    hubs.notReady.add('h1');
    await controller.deleteTrain('t1');
    expect(hubs.commands).toEqual([]);
  });

  it('reports a failed stop of the old train, and keeps the change', async () => {
    hubs.onSetSpeed = fail('no motor on port A');
    await controller.deleteTrain('t1');
    expect(controller.state().errors).toEqual(['no motor on port A']);
    expect(controller.state().config.trains.map(({ id }) => id)).toEqual(['t2']);
  });

  it('does not hold up other edits while a stop hangs', async () => {
    hubs.onSetSpeed = never;
    void controller.deleteTrain('t1');
    await controller.setPin('1234');
    expect(saved).toHaveLength(2);
  });

  it('forgets the position of a switch that is wired differently', async () => {
    await controller.throwSwitch('s1', 'turn');
    await controller.saveSwitch({ id: 's1', name: 'Renamed', deviceId: 'b1', settings: pulse('A') });
    expect(controller.state().switchPositions.s1).toBe('turn');
    await controller.saveSwitch({ id: 's1', name: 'Yard', deviceId: 'b1', settings: pulse('B') });
    expect(controller.state().switchPositions.s1).toBeNull();
    await controller.deleteSwitch('s1');
    expect(controller.state().switchPositions).toEqual({});
  });
});

describe('switch position after a change', () => {
  const save = (more: SwitchConfig['settings'], deviceId = 'b1') =>
    controller.saveSwitch({ id: 's1', name: 'Yard', deviceId, settings: pulse('A', more) });

  beforeEach(async () => {
    await controller.saveDevice({ ...BOX, id: 'b2' });
    await controller.throwSwitch('s1', 'turn');
  });

  it.each<[string, SwitchConfig['settings']]>([
    ['power', { power: 80 }],
    ['pulse time', { ms: 120 }],
    ['power and pulse time', { power: 80, ms: 120 }],
  ])('is kept when only tuning changes: %s', async (_, more) => {
    await save(more);
    expect(controller.state().switchPositions.s1).toBe('turn');
  });

  it.each<[string, SwitchConfig['settings'], string?]>([
    ['the direction', { straightIsForward: false }],
    ['the output, along with tuning', { output: 'B', power: 80 }],
    ['the device, along with tuning', { ms: 120 }, 'b2'],
  ])('is unknown when more changes: %s', async (_, more, deviceId) => {
    await save(more, deviceId);
    expect(controller.state().switchPositions.s1).toBeNull();
  });
});

describe('secrets', () => {
  it('are blanked in the state, kept by "" and cleared by null', async () => {
    await controller.saveDriverSettings('mqtt', { boardPassword: 'abcdefgh' });
    expect(saved.at(-1)!.drivers.mqtt).toEqual({ boardPassword: 'abcdefgh' });
    expect(boards.config.settings).toEqual({ boardPassword: 'abcdefgh' });
    expect(controller.state().config.drivers.mqtt!.boardPassword).toBe('');
    expect(controller.state().secretsSet.mqtt).toContain('boardPassword');
    expect(JSON.stringify(controller.state())).not.toContain('abcdefgh');

    await controller.saveDriverSettings('mqtt', { boardPassword: '' });
    await controller.saveDevice({ ...BOARD, name: 'Other' });
    expect(saved.at(-1)!.drivers.mqtt).toEqual({ boardPassword: 'abcdefgh' });

    await controller.saveDriverSettings('mqtt', { boardPassword: null as unknown as string });
    expect(saved.at(-1)!.drivers.mqtt).toEqual({ boardPassword: '' });
    expect(controller.state().secretsSet.mqtt).toEqual([]);
  });

  it('are blanked in devices, trains and switches too', () => {
    const key = { key: 'key', type: 'text' as const, pattern: '.*', maxLength: 64, default: '', secret: true };
    const info: DriverInfo = {
      ...ASERIES_INFO, id: 'locked', deviceFields: [key], trainFields: [key], switchFields: [key],
    };
    const config: Config = {
      ...emptyConfig(),
      devices: [{ id: 'd', name: 'D', driver: 'locked', settings: { key: 'device-secret' } }],
      trains: [train('t', 'd', { key: 'train-secret' })],
      switches: [{ id: 's', name: 'S', deviceId: 'd', settings: { key: 'switch-secret' } }],
    };
    const state = build({ config, drivers: [new FakeDriver(info)] }).state();
    expect(JSON.stringify(state)).not.toContain('-secret');
  });

  it('are not named in the error for a refused one', async () => {
    const error = await controller.saveDriverSettings('mqtt', { boardPassword: 'short' }).catch((e: Error) => e.message);
    expect(error).toContain('boardPassword');
    expect(error).not.toContain('short');
  });
});

describe('pin', () => {
  it('accepts anything when no PIN is set', () => {
    expect(controller.checkPin('')).toBe(true);
  });

  it('compares in constant time and never exposes the PIN', async () => {
    await controller.setPin('1234');
    expect(controller.checkPin('1234')).toBe(true);
    expect(controller.checkPin('1235')).toBe(false);
    expect(controller.checkPin('12345')).toBe(false);
    expect(controller.checkPin(undefined as unknown as string)).toBe(false);
    expect(timingSafeEqual).toHaveBeenCalled();
    expect(controller.state().config.hasPin).toBe(true);
    expect(controller.state().config).not.toHaveProperty('pin');
    expect(JSON.stringify(controller.state())).not.toContain('1234');
  });

  it('rejects an invalid PIN and can remove it', async () => {
    await expect(controller.setPin('12')).rejects.toThrow('pin');
    await controller.setPin('1234');
    await controller.setPin(null);
    expect(controller.state().config.hasPin).toBe(false);
  });
});

describe('errors', () => {
  it('keeps the last 20 errors and can dismiss one', async () => {
    for (let i = 0; i < 20; i++) await controller.setSpeed('t1', NaN);
    await controller.setSpeed('nope', 1);
    expect(controller.state().errors).toHaveLength(20);
    expect(controller.state().errors.at(-1)).toBe('unknown train');
    controller.dismissError(-1);
    controller.dismissError(19);
    expect(controller.state().errors).toHaveLength(19);
    expect(controller.state().errors).not.toContain('unknown train');
  });

  it('starts from an empty config', () => {
    const state = build({ config: emptyConfig() }).state();
    expect(state.config.hasPin).toBe(false);
    expect(state.config.drivers).toEqual({ mqtt: { boardPassword: '' } });
  });
});

describe('with the A Series and Powered Up drivers', () => {
  let radio: FakeAdvertiser;
  let motors: FakeHubs;

  beforeEach(async () => {
    radio = new FakeAdvertiser();
    motors = new FakeHubs();
    controller = build({ drivers: [new PoweredUpDriver(motors), new ASeriesDriver(new PacketQueue(radio)), boards] });
    motors.add({ id: 'x1', name: 'Red hub', connected: true, battery: 90 });
    motors.add({ id: 'x2', name: 'Spare', connected: true, battery: 90 });
    const pairing = controller.deviceAction('b1', 'pair');
    await vi.advanceTimersByTimeAsync(3500);
    await pairing;
  });

  it('pairs a box and pulses a switch', async () => {
    expect(radio.sent.map((s) => s.uuids)).toEqual([PAIRING, STOP]);
    radio.sent = [];
    const throwing = controller.throwSwitch('s1', 'turn');
    await vi.advanceTimersByTimeAsync(50);
    await throwing;
    expect(radio.sent.map((s) => s.uuids)).toEqual([packet(-60, 0), STOP]);
    expect(controller.state().switchPositions.s1).toBe('turn');
  });

  it('stops everything when a hub disconnects', async () => {
    await controller.setSpeed('t1', 40);
    await controller.setSpeed('t2', 40);
    motors.drop('x1');
    await vi.advanceTimersByTimeAsync(0);
    expect(radio.sent.at(-1)!.uuids).toEqual(STOP);
    expect(controller.state().errors).toEqual(['hub disconnected: Red hub']);
    expect(controller.state().speeds).toEqual({ t1: 0, t2: 0 });
  });

  it('stops the motor on the old hub when its device gets another one', async () => {
    await controller.setSpeed('t1', 40);
    await controller.saveDevice({ ...HUB, settings: { hubId: 'x2' } });
    expect(motors.power.get('x1/A')).toBe(0);
    expect(motors.power.has('x2/A')).toBe(false);
    expect(controller.state().errors).toEqual([]);
  });

  it('stops the old output of a train that moves', async () => {
    await controller.setSpeed('t2', 40);
    await controller.saveTrain(train('t2', 'h1', { port: 'B' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(radio.sent.at(-1)!.uuids).toEqual(STOP);
    expect(controller.state().errors).toEqual([]);
  });
});

describe('layout', () => {
  const manual = (manualPosition: Cell['manualPosition']): Cell => (
    { x: 2, y: 3, kind: 'manualSwitch', rotation: 0, hand: 'left', manualPosition }
  );
  const linked: Cell = { x: 1, y: 1, kind: 'switch', rotation: 0, hand: 'right', switchId: 's1' };
  const unlinked: Cell = { x: 1, y: 1, kind: 'switch', rotation: 0, hand: 'right' };
  const layout = (...cells: Cell[]): Layout => ({ ...emptyLayout(), cells });

  it('is part of the state', () => {
    const initial = layout(linked);
    expect(build({ layout: initial }).state().layout).toEqual(initial);
  });

  it('saves with the next version and notifies', async () => {
    const changes = vi.fn();
    controller.onChange(changes);
    await controller.saveLayout(layout(linked), 0);
    expect(savedLayouts).toEqual([{ ...layout(linked), version: 1 }]);
    expect((changes.mock.lastCall![0] as State).layout.version).toBe(1);
  });

  it('refuses a save on an old version, also when both are made at once', async () => {
    const first = controller.saveLayout(layout(linked), 0);
    await expect(controller.saveLayout(layout(), 0)).rejects.toThrow('the layout was changed elsewhere');
    await first;
    await expect(controller.saveLayout(layout(), 0)).rejects.toThrow('the layout was changed elsewhere');
    expect(controller.state().layout).toEqual({ ...layout(linked), version: 1 });
    expect(savedLayouts).toHaveLength(1);
  });

  it('rejects an invalid layout and saves nothing', async () => {
    await expect(controller.saveLayout({ ...layout(), width: 2 }, 0)).rejects.toThrow('width');
    await expect(controller.saveLayout(null, 0)).rejects.toThrow('layout');
    await expect(controller.saveLayout(layout({ ...linked, switchId: 'gone' }), 0)).rejects.toThrow('no such switch');
    expect(savedLayouts).toEqual([]);
    expect(controller.state().layout).toEqual(emptyLayout());
  });

  it('keeps the old layout when saving fails', async () => {
    saveLayout = fail('disk full');
    await expect(controller.saveLayout(layout(linked), 0)).rejects.toThrow('disk full');
    expect(controller.state().layout).toEqual(emptyLayout());
  });

  it('keeps the manual positions of the server, not those of the draft', async () => {
    controller = build({ layout: layout(manual('straight')) });
    const added: Cell = { ...manual('turn'), x: 4 };
    await controller.saveLayout(layout(manual('turn'), added), 0);
    expect(controller.state().layout.cells.map((cell) => cell.manualPosition)).toEqual(['straight', null]);
    expect(savedLayouts[0]!.cells).toEqual(controller.state().layout.cells);
  });

  it('starts a manual switch that replaces another symbol as unknown', async () => {
    controller = build({ layout: layout({ x: 2, y: 3, kind: 'straight', rotation: 0 }) });
    await controller.saveLayout(layout(manual('turn')), 0);
    expect(controller.state().layout.cells[0]!.manualPosition).toBeNull();
  });

  it('sets a manual switch, keeps the version and sends nothing', async () => {
    controller = build({ layout: layout(manual(null)) });
    const changes = vi.fn();
    controller.onChange(changes);
    await controller.setManualSwitch(2, 3, 'turn');
    expect(savedLayouts).toEqual([layout(manual('turn'))]);
    expect((changes.mock.lastCall![0] as State).layout).toEqual(layout(manual('turn')));
    expect([...hubs.commands, ...boxes.commands, ...boards.commands]).toEqual([]);
  });

  it('rejects setting anything but a manual switch', async () => {
    controller = build({ layout: layout(linked) });
    await expect(controller.setManualSwitch(1, 1, 'turn')).rejects.toThrow('no manual switch there');
    await expect(controller.setManualSwitch(2, 3, 'turn')).rejects.toThrow('no manual switch there');
    expect(savedLayouts).toEqual([]);
  });

  it('rejects an unknown manual position', async () => {
    controller = build({ layout: layout(manual(null)) });
    await expect(controller.setManualSwitch(2, 3, 'left' as 'turn')).rejects.toThrow('manualPosition');
    expect(savedLayouts).toEqual([]);
  });

  it('refuses to delete a switch while a cell links to it', async () => {
    await controller.saveLayout(layout(linked), 0);
    await expect(controller.deleteSwitch('s1')).rejects.toThrow('switch is used in the track layout');
    expect(saved).toEqual([]);
    await controller.saveLayout(layout(unlinked), 1);
    await controller.deleteSwitch('s1');
    expect(controller.state().config.switches.map(({ id }) => id)).toEqual(['s2']);
  });

  it('does not let a delete and a link made at once leave a dangling link', async () => {
    const linking = controller.saveLayout(layout(linked), 0);
    await expect(controller.deleteSwitch('s1')).rejects.toThrow('switch is used in the track layout');
    await linking;
  });

  it('starts with the layout warning as an error', () => {
    expect(build({ layoutWarning: 'layout.json was corrupt' }).state().errors).toEqual(['layout.json was corrupt']);
  });
});

const lamp = (id: string, follow: Follow = { kind: 'manual' }, more: Partial<LightConfig> = {}): LightConfig => ({
  id, name: `Lamp ${id}`, deviceId: 'b1', settings: { output: 'B', power: 100 }, follow, ...more,
});
const signal = (more: Partial<SignalConfig> = {}): SignalConfig => ({
  id: 'g1', name: 'Home', lights: { stop: 'red', go: 'green' }, mode: 'manual', rules: [], ...more,
});
const withLights = (lights: LightConfig[], signals: SignalConfig[] = []): Config => ({ ...testConfig(), lights, signals });
/** The setLight calls a driver got. */
const lit = (driver: FakeDriver = boxes) => driver.commands.filter(([name]) => name === 'setLight');
const lightOf = (id: string) => controller.state().lights.find((light) => light.id === id)!;
const aspectOf = (id: string) => controller.state().signals.find((item) => item.id === id)!.aspect;

describe('lights', () => {
  it('are part of the state, all off at start, and in the part of their driver', () => {
    const follow: Follow = { kind: 'train', trainId: 't1', onWhen: 'moving' };
    controller = build({ config: withLights([lamp('l1'), lamp('l2', follow)]) });
    boxes.notReady.add('b1');
    expect(controller.state().lights).toEqual([
      { id: 'l1', name: 'Lamp l1', on: false, follow: { kind: 'manual' }, ready: false },
      { id: 'l2', name: 'Lamp l2', on: false, follow, ready: false },
    ]);
    expect(controller.state().config.lights.map(({ id }) => id)).toEqual(['l1', 'l2']);
    expect(boxes.config.lights.map(({ id }) => id)).toEqual(['l1', 'l2']);
    expect(hubs.config.lights).toEqual([]);
    expect(lit()).toEqual([]);
  });

  it('switches a manual light', async () => {
    controller = build({ config: withLights([lamp('l1')]) });
    await controller.setLight('l1', true);
    expect(lit()).toEqual([['setLight', 'l1', true]]);
    expect(lightOf('l1').on).toBe(true);
    await controller.setLight('l1', false);
    expect(lightOf('l1').on).toBe(false);
  });

  it('keeps a manual light as it was when the driver fails, and tries again on the next tap', async () => {
    controller = build({ config: withLights([lamp('l1')]) });
    boxes.onSetLight = fail('box not paired');
    await controller.setLight('l1', true);
    expect(lightOf('l1').on).toBe(false);
    expect(controller.state().errors).toEqual(['box not paired']);
    boxes.onSetLight = async () => {};
    await controller.setLight('l1', true);
    expect(lit()).toHaveLength(2);
    expect(lightOf('l1').on).toBe(true);
  });

  it('refuses an unknown light and a light that is not ready', async () => {
    controller = build({ config: withLights([lamp('l1')]) });
    boxes.notReady.add('b1');
    await controller.setLight('nope', true);
    await controller.setLight('l1', true);
    expect(lit()).toEqual([]);
    expect(controller.state().errors).toEqual(['unknown light', 'Box is not ready']);
  });

  it('refuses a following light by hand', async () => {
    controller = build({
      config: withLights([
        lamp('l1', { kind: 'switch', switchId: 's1', onWhen: 'turn' }),
        lamp('l2', { kind: 'train', trainId: 't1', onWhen: 'moving' }),
      ]),
    });
    await controller.setLight('l1', true);
    await controller.setLight('l2', true);
    expect(lit()).toEqual([]);
    expect(controller.state().errors).toEqual(['this light follows Yard', 'this light follows t1']);
  });

  it('refuses a light in a signal by hand', async () => {
    controller = build({ config: withLights([lamp('red'), lamp('green')], [signal()]) });
    await vi.advanceTimersByTimeAsync(0);
    boxes.calls = [];
    await controller.setLight('green', true);
    expect(lit()).toEqual([]);
    expect(controller.state().errors).toEqual(['this light belongs to Home']);
  });

  it('follows a switch, and sends only a changed result', async () => {
    controller = build({ config: withLights([lamp('l1', { kind: 'switch', switchId: 's1', onWhen: 'turn' })]) });
    await controller.throwSwitch('s1', 'turn');
    expect(lit()).toEqual([['setLight', 'l1', true]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(lightOf('l1').on).toBe(true);
    boxes.positioned('s1', null);
    expect(lit()).toEqual([['setLight', 'l1', true], ['setLight', 'l1', false]]);
    await vi.advanceTimersByTimeAsync(0);
    boxes.positioned('s1', null);
    boxes.positioned('s1', 'straight');
    expect(lit()).toHaveLength(2);
    expect(lightOf('l1').on).toBe(false);
  });

  it('follows a train', async () => {
    controller = build({ config: withLights([lamp('l1', { kind: 'train', trainId: 't1', onWhen: 'moving' })]) });
    await controller.setSpeed('t1', 30);
    expect(lit()).toEqual([['setLight', 'l1', true]]);
    await controller.stopAll();
    expect(lit()).toEqual([['setLight', 'l1', true], ['setLight', 'l1', false]]);
  });

  it('waits for the device', async () => {
    boxes.notReady.add('b1');
    controller = build({ config: withLights([lamp('l1', { kind: 'switch', switchId: 's2', onWhen: 'turn' })]) });
    boards.positioned('s2', 'turn');
    expect(lit()).toEqual([]);
    boxes.notReady.delete('b1');
    boxes.changed();
    boxes.changed();
    expect(lit()).toEqual([['setLight', 'l1', true]]);
  });

  it('sends the results for one light in order, one after the other', async () => {
    controller = build({ config: withLights([lamp('l1', { kind: 'switch', switchId: 's2', onWhen: 'turn' })]) });
    let finish = () => {};
    boxes.onSetLight = () => new Promise<void>((resolve) => (finish = resolve));
    boards.positioned('s2', 'turn');
    boards.positioned('s2', 'straight');
    expect(lit()).toEqual([['setLight', 'l1', true]]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(lit()).toEqual([['setLight', 'l1', true], ['setLight', 'l1', false]]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(lightOf('l1').on).toBe(false);
  });

  it('reports a failed result once and tries again only when the result changes', async () => {
    controller = build({ config: withLights([lamp('l1', { kind: 'switch', switchId: 's2', onWhen: 'turn' })]) });
    boxes.onSetLight = fail('box not paired');
    boards.positioned('s2', 'turn');
    await vi.advanceTimersByTimeAsync(0);
    boxes.changed();
    boards.positioned('s2', 'turn');
    await vi.advanceTimersByTimeAsync(0);
    expect(lit()).toHaveLength(1);
    expect(controller.state().errors).toEqual(['box not paired']);
    boxes.onSetLight = async () => {};
    boards.positioned('s2', 'straight');
    boards.positioned('s2', 'turn');
    await vi.advanceTimersByTimeAsync(0);
    expect(lightOf('l1').on).toBe(true);
  });

  it.each<[string, () => Promise<void>]>([
    ['the light is deleted', () => controller.deleteLight('l1')],
    ['lightsOff runs', () => controller.lightsOff()],
  ])('drops the commands queued behind one in flight when %s', async (_, end) => {
    controller = build({ config: withLights([lamp('l1', { kind: 'switch', switchId: 's2', onWhen: 'turn' })]) });
    let finish = () => {};
    boxes.onSetLight = () => new Promise<void>((resolve) => (finish = resolve));
    boards.positioned('s2', 'turn');
    boards.positioned('s2', 'straight');
    boards.positioned('s2', 'turn');
    const first = finish;
    boxes.onSetLight = async () => {};
    await end();
    first();
    await vi.advanceTimersByTimeAsync(0);
    expect(lit()).toEqual([['setLight', 'l1', true], ['setLight', 'l1', false]]);
  });

  it('sends a light again after stopAll cancelled it, without another event', async () => {
    controller = build({ config: withLights([lamp('l1', { kind: 'switch', switchId: 's2', onWhen: 'turn' })]) });
    let cancel = () => {};
    boxes.onSetLight = () => new Promise<void>((_, reject) => (cancel = () => reject(new Error('cancelled'))));
    boards.positioned('s2', 'turn');
    boxes.onStopAll = async () => cancel();
    await controller.stopAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(lit()).toEqual([['setLight', 'l1', true], ['setLight', 'l1', true]]);
    expect(controller.state().errors).toEqual([]);
  });

  it('takes a cancelled result as no error, and tries again on the next sync', async () => {
    controller = build({ config: withLights([lamp('l1', { kind: 'switch', switchId: 's2', onWhen: 'turn' })]) });
    boxes.onSetLight = fail('cancelled');
    boards.positioned('s2', 'turn');
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.state().errors).toEqual([]);
    expect(lightOf('l1').on).toBe(false);
    boxes.onSetLight = async () => {};
    boxes.changed();
    await vi.advanceTimersByTimeAsync(0);
    expect(lit()).toHaveLength(2);
    expect(lightOf('l1').on).toBe(true);
  });
});

describe('signals', () => {
  it('start at stop and step with the old light off before the new one goes on', async () => {
    controller = build({ config: withLights([lamp('red'), lamp('green')], [signal()]) });
    expect(controller.state().signals).toEqual([{ id: 'g1', name: 'Home', aspect: 'stop', mode: 'manual' }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(lit()).toEqual([['setLight', 'red', true]]);
    let finish = () => {};
    boxes.onSetLight = (light) => (light.id === 'red' ? new Promise<void>((resolve) => (finish = resolve)) : Promise.resolve());
    const setting = controller.setSignal('g1', 'go');
    await vi.advanceTimersByTimeAsync(0);
    expect(lit().slice(1)).toEqual([['setLight', 'red', false]]);
    finish();
    await setting;
    expect(lit().slice(1)).toEqual([['setLight', 'red', false], ['setLight', 'green', true]]);
    expect(aspectOf('g1')).toBe('go');
    expect([lightOf('red').on, lightOf('green').on]).toEqual([false, true]);
  });

  it('refuses caution without a caution light, an auto signal, an unknown signal and aspect', async () => {
    controller = build({
      config: withLights(
        [lamp('red'), lamp('green'), lamp('red2')],
        [signal(), signal({ id: 'g2', name: 'Far', lights: { stop: 'red2' }, mode: 'auto' })],
      ),
    });
    await controller.setSignal('g1', 'caution');
    await controller.setSignal('g2', 'go');
    await controller.setSignal('nope', 'go');
    await controller.setSignal('g1', 'left' as Aspect);
    expect(controller.state().errors).toEqual([
      'signal has no caution light', 'signal is automatic', 'unknown signal', 'invalid aspect',
    ]);
    expect(aspectOf('g1')).toBe('stop');
  });

  it('with one light shows stop with it on and go with it off', async () => {
    controller = build({ config: withLights([lamp('red')], [signal({ lights: { stop: 'red' } })]) });
    await vi.advanceTimersByTimeAsync(0);
    expect(lightOf('red').on).toBe(true);
    await controller.setSignal('g1', 'go');
    expect(lit()).toEqual([['setLight', 'red', true], ['setLight', 'red', false]]);
    expect(lightOf('red').on).toBe(false);
  });

  it('auto: follow their rules, old light off first', async () => {
    const rules = [{ aspect: 'go' as const, when: [{ kind: 'switch' as const, switchId: 's1', position: 'straight' as const }] }];
    controller = build({ config: withLights([lamp('red'), lamp('green')], [signal({ mode: 'auto', rules })]) });
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.state().signals).toEqual([{ id: 'g1', name: 'Home', aspect: 'stop', mode: 'auto' }]);
    await controller.throwSwitch('s1', 'straight');
    await vi.advanceTimersByTimeAsync(0);
    expect(aspectOf('g1')).toBe('go');
    expect(lit()).toEqual([['setLight', 'red', true], ['setLight', 'red', false], ['setLight', 'green', true]]);
  });

  it('stopAll sets manual signals to stop and leaves auto signals and plain lights', async () => {
    controller = build({
      config: withLights(
        [lamp('red'), lamp('green'), lamp('red2'), lamp('green2'), lamp('plain')],
        [
          signal(),
          signal({ id: 'g2', name: 'Far', lights: { stop: 'red2', go: 'green2' }, mode: 'auto', rules: [{ aspect: 'go', when: [] }] }),
        ],
      ),
    });
    await controller.setSignal('g1', 'go');
    await controller.setLight('plain', true);
    await vi.advanceTimersByTimeAsync(0);
    await controller.stopAll();
    await vi.advanceTimersByTimeAsync(0);
    expect([aspectOf('g1'), aspectOf('g2')]).toEqual(['stop', 'go']);
    const on = controller.state().lights.filter((light) => light.on).map(({ id }) => id);
    expect(on).toEqual(['red', 'green2', 'plain']);
  });
});

describe('light and signal edits', () => {
  it('save and delete lights and signals', async () => {
    await controller.saveLight(lamp('l1'));
    await controller.saveLight(lamp('l2'));
    await controller.saveSignal(signal({ lights: { stop: 'l1' } }));
    expect(saved.at(-1)!.signals.map(({ id }) => id)).toEqual(['g1']);
    expect(boxes.config.lights.map(({ id }) => id)).toEqual(['l1', 'l2']);
    await controller.deleteSignal('g1');
    await controller.deleteLight('l1');
    expect(controller.state().config.lights.map(({ id }) => id)).toEqual(['l2']);
    expect(controller.state().signals).toEqual([]);
  });

  it('refuse to delete what a light follows or a signal uses', async () => {
    const train = { kind: 'train' as const, trainId: 't2', state: 'moving' as const };
    controller = build({
      config: withLights(
        [lamp('l1', { kind: 'switch', switchId: 's1', onWhen: 'turn' }), lamp('l2', { kind: 'train', trainId: 't1', onWhen: 'moving' }), lamp('red')],
        [signal({ lights: { stop: 'red' }, mode: 'auto', rules: [{ aspect: 'go', when: [{ kind: 'switch', switchId: 's2', position: 'turn' }, train] }] })],
      ),
    });
    await expect(controller.deleteSwitch('s1')).rejects.toThrow('light Lamp l1 follows this');
    await expect(controller.deleteTrain('t1')).rejects.toThrow('light Lamp l2 follows this');
    await expect(controller.deleteSwitch('s2')).rejects.toThrow('signal Home uses this');
    await expect(controller.deleteTrain('t2')).rejects.toThrow('signal Home uses this');
    await expect(controller.deleteLight('red')).rejects.toThrow('signal Home uses this');
    expect(saved).toEqual([]);
  });

  it('refuse to delete a light or signal in the track layout', async () => {
    const layout: Layout = {
      ...emptyLayout(),
      cells: [{ x: 1, y: 1, kind: 'straight', rotation: 0 }],
      lamps: [{ x: 0, y: 0, lightId: 'l1' }],
      signals: [{ x: 1, y: 1, signalId: 'g1', toward: 2 }],
    };
    controller = build({ config: withLights([lamp('l1'), lamp('red'), lamp('green')], [signal()]), layout });
    await expect(controller.deleteLight('l1')).rejects.toThrow('light is used in the track layout');
    await expect(controller.deleteSignal('g1')).rejects.toThrow('signal is used in the track layout');
    expect(saved).toEqual([]);
  });

  it('refuse a layout with an unknown light or signal', async () => {
    controller = build({ config: withLights([lamp('l1'), lamp('red'), lamp('green')], [signal()]) });
    const cells: Cell[] = [{ x: 1, y: 1, kind: 'straight', rotation: 0 }];
    await expect(controller.saveLayout({ ...emptyLayout(), lamps: [{ x: 0, y: 0, lightId: 'gone' }] }, 0)).rejects.toThrow('no such light');
    await expect(
      controller.saveLayout({ ...emptyLayout(), cells, signals: [{ x: 1, y: 1, signalId: 'gone', toward: 2 }] }, 0),
    ).rejects.toThrow('no such signal');
    await controller.saveLayout({ ...emptyLayout(), cells, lamps: [{ x: 0, y: 0, lightId: 'l1' }], signals: [{ x: 1, y: 1, signalId: 'g1', toward: 2 }] }, 0);
    expect(savedLayouts).toHaveLength(1);
  });

  it('refuse a layout with a sensor, naming it as Settings does', async () => {
    const sensors = [
      { id: 'n1', name: 'Gate', deviceId: 'm1', settings: { debounceMs: 2000 } },
      { id: 'n2', name: '', deviceId: 'm1', settings: { debounceMs: 2000 } },
    ];
    // No real driver has sensors yet.
    const sensing = new FakeDriver({ ...MQTT_INFO, roles: [...MQTT_INFO.roles, 'sensor'] });
    controller = build({ config: { ...testConfig(), sensors }, drivers: [hubs, boxes, sensing] });
    const layout = (sensorId: string): Layout => ({ ...emptyLayout(), sensors: [{ x: 1, y: 1, sensorId }] });
    for (const [sensorId, message] of [
      ['n1', 'sensor Gate at 2, 2 is not on plain track in a block'],
      ['n2', 'sensor n2 at 2, 2 is not on plain track in a block'],
      ['gone', 'sensor gone is not in Settings'],
    ]) {
      await expect(controller.saveLayout(layout(sensorId!), 0)).rejects.toThrow(message);
    }
    expect(savedLayouts).toEqual([]);
  });

  it('take a layout that names a light or signal that is gone without harm', async () => {
    const layout: Layout = {
      ...emptyLayout(),
      cells: [{ x: 1, y: 1, kind: 'straight', rotation: 0 }],
      lamps: [{ x: 0, y: 0, lightId: 'gone' }],
      signals: [{ x: 1, y: 1, signalId: 'gone', toward: 2 }],
    };
    controller = build({ layout });
    expect(controller.state().layout).toEqual(layout);
    await controller.setLight('gone', true);
    await controller.setSignal('gone', 'go');
    expect(controller.state().errors).toEqual(['unknown light', 'unknown signal']);
    await controller.saveLight(lamp('l1'));
    await controller.deleteLight('l1');
    expect(saved).toHaveLength(2);
  });

  it('switches a light off with its old config, before configure, when it is deleted', async () => {
    controller = build({ config: withLights([lamp('l1')]) });
    await controller.setLight('l1', true);
    boxes.calls = [];
    boxes.sentLights = [];
    await controller.deleteLight('l1');
    expect(boxes.calls).toEqual([['setLight', 'l1', false], ['configure']]);
    expect(boxes.sentLights).toEqual([lamp('l1')]);
    expect(controller.state().lights).toEqual([]);
  });

  it.each<[string, LightConfig]>([
    ['another output', lamp('l1', { kind: 'manual' }, { settings: { output: 'A', power: 100 } })],
    ['another device', lamp('l1', { kind: 'manual' }, { deviceId: 'b2' })],
  ])('moves a manual light that is on to %s: off with the old config, then on with the new', async (_, moved) => {
    controller = build({ config: { ...withLights([lamp('l1')]), devices: [...testConfig().devices, { ...BOX, id: 'b2' }] } });
    await controller.setLight('l1', true);
    boxes.calls = [];
    boxes.sentLights = [];
    await controller.saveLight(moved);
    expect(boxes.calls).toEqual([['setLight', 'l1', false], ['configure'], ['setLight', 'l1', true]]);
    expect(boxes.sentLights).toEqual([lamp('l1'), moved]);
    expect(lightOf('l1').on).toBe(true);
  });

  it('leaves a manual light that is off off when it moves', async () => {
    controller = build({ config: withLights([lamp('l1')]) });
    await controller.saveLight(lamp('l1', { kind: 'manual' }, { settings: { output: 'A', power: 100 } }));
    expect(lit()).toEqual([]);
    expect(lightOf('l1').on).toBe(false);
  });

  it('resyncs a following light that moves, and does not keep it on by hand', async () => {
    const follow: Follow = { kind: 'switch', switchId: 's1', onWhen: 'turn' };
    controller = build({ config: withLights([lamp('l1', follow)]) });
    await controller.throwSwitch('s1', 'turn');
    await vi.advanceTimersByTimeAsync(0);
    boxes.calls = [];
    await controller.saveLight(lamp('l1', follow, { settings: { output: 'A', power: 100 } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(lit()).toEqual([['setLight', 'l1', false], ['setLight', 'l1', true]]);
    expect(lightOf('l1').on).toBe(true);
  });

  it('syncs a light whose follow changes right away', async () => {
    controller = build({ config: withLights([lamp('l1')]) });
    await controller.setLight('l1', true);
    boxes.calls = [];
    await controller.saveLight(lamp('l1', { kind: 'switch', switchId: 's1', onWhen: 'turn' }));
    expect(boxes.calls).toEqual([['configure'], ['setLight', 'l1', false]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(lightOf('l1').on).toBe(false);
  });

  it('keeps a light on for a change of power alone, and leaves the new power to configure', async () => {
    controller = build({ config: withLights([lamp('l1')]) });
    await controller.setLight('l1', true);
    boxes.calls = [];
    await controller.saveLight(lamp('l1', { kind: 'manual' }, { settings: { output: 'B', power: 40 } }));
    expect(boxes.calls).toEqual([['configure']]);
    expect(boxes.config.lights[0]!.settings.power).toBe(40);
    expect(lightOf('l1').on).toBe(true);
  });
});

describe('lights with the A Series driver', () => {
  let radio: FakeAdvertiser;
  const sent = () => radio.sent.map((s) => s.uuids);

  beforeEach(async () => {
    radio = new FakeAdvertiser();
    // Without the train on B, so the light has that output to itself.
    const config = { ...withLights([lamp('l1')]), trains: [testConfig().trains[0]!] };
    controller = build({ config, drivers: [hubs, new ASeriesDriver(new PacketQueue(radio)), boards] });
    const pairing = controller.deviceAction('b1', 'pair');
    await vi.advanceTimersByTimeAsync(3500);
    await pairing;
    await controller.setLight('l1', true);
    radio.sent = [];
  });

  it('puts a new power of a lit light on the air at once', async () => {
    await controller.saveLight(lamp('l1', { kind: 'manual' }, { settings: { output: 'B', power: 40 } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toEqual([packet(0, 40)]);
    expect(lightOf('l1').on).toBe(true);
    expect(controller.state().errors).toEqual([]);
  });

  it('does not let a light change that stop all cancelled reach the box', async () => {
    const throwing = controller.throwSwitch('s1', 'turn');
    await vi.advanceTimersByTimeAsync(10);
    const off = controller.setLight('l1', false);
    await controller.stopAll();
    await off;
    await throwing;
    await vi.advanceTimersByTimeAsync(100);
    expect(sent().at(-1)).toEqual(packet(0, 100));
    expect(lightOf('l1').on).toBe(true);
    expect(controller.state().errors).toEqual([]);
  });
});

describe('lightsOff', () => {
  it('turns every light off and keeps them off', async () => {
    controller = build({ config: withLights([lamp('l1'), lamp('l2')]) });
    await controller.setLight('l1', true);
    await controller.setLight('l2', true);
    boxes.calls = [];
    await controller.lightsOff();
    expect(lit()).toEqual([['setLight', 'l1', false], ['setLight', 'l2', false]]);
    expect(controller.state().lights.filter((light) => light.on)).toEqual([]);
    boxes.changed();
    expect(lit()).toHaveLength(2);
  });

  it('does not wait more than about 1 s for a driver that hangs', async () => {
    controller = build({ config: withLights([lamp('l1'), lamp('l2')]) });
    await controller.setLight('l1', true);
    boxes.onSetLight = never;
    let done = false;
    const off = controller.lightsOff().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1199);
    expect(done).toBe(true);
    await off;
  });
});

// --- the engine ---

/** A straight or curve joining points a and b. */
function piece(x: number, y: number, a: Point, b: Point): Cell {
  for (const kind of ['straight', 'curve'] as const) {
    for (let rotation = 0; rotation < 8; rotation++) {
      const cell: Cell = { x, y, kind, rotation: rotation as Point };
      const [{ from, to }] = paths(cell);
      if ((from === a && to === b) || (from === b && to === a)) return cell;
    }
  }
  throw new Error(`no piece ${a}-${b}`);
}

const switchCell = (x: number, y: number, rotation: Point, hand: Hand, switchId: string): Cell =>
  ({ x, y, kind: 'switch', rotation, hand, switchId });

function block(id: string, name: string, cells: Array<[number, number]>, stops: Array<[number, number, Point]>): Block {
  return {
    id, name, color: '#e6194b', speedClass: 'normal',
    cells: cells.map(([x, y]) => ({ x, y })),
    stopPoints: stops.map(([x, y, toward]) => ({ x, y, toward })),
  };
}

/** A loop with a passing siding between switches s1 at (2,1) and s2 at (6,1). */
function siding(): Layout {
  return {
    version: 1, width: 16, height: 16, lamps: [], signals: [], sensors: [],
    cells: [
      switchCell(2, 1, 0, 'right', 's1'),
      switchCell(6, 1, 4, 'left', 's2'),
      ...([
        [3, 1, 6, 2], [4, 1, 6, 2], [5, 1, 6, 2],
        [3, 2, 7, 2], [4, 2, 6, 2], [5, 2, 6, 1],
        [7, 1, 6, 3], [8, 2, 7, 4], [8, 3, 0, 5], [7, 4, 1, 6],
        [6, 4, 2, 6], [5, 4, 2, 6], [4, 4, 2, 6], [3, 4, 2, 6], [2, 4, 2, 6],
        [1, 4, 2, 7], [0, 3, 3, 0], [0, 2, 4, 1], [1, 1, 5, 2],
      ] as Array<[number, number, Point, Point]>).map((p) => piece(...p)),
    ],
    blocks: [
      block('home', 'Home', [[6, 4], [5, 4], [4, 4], [3, 4], [2, 4], [1, 4], [0, 3], [0, 2], [1, 1], [2, 1]], [[4, 4, 6]]),
      block('main', 'Main', [[3, 1], [4, 1], [5, 1]], [[4, 1, 2]]),
      block('siding', 'Siding', [[3, 2], [4, 2], [5, 2]], [[4, 2, 2]]),
      block('east', 'East', [[6, 1], [7, 1], [8, 2], [8, 3], [7, 4]], [[8, 2, 4]]),
    ],
  };
}

/** The siding layout with s1 replaced by a manual switch of unknown position. */
function manualSiding(): Layout {
  const base = siding();
  return {
    ...base,
    cells: base.cells.map((cell): Cell => (cell.switchId === 's1'
      ? { x: 2, y: 1, kind: 'manualSwitch', rotation: 0, hand: 'right', manualPosition: null }
      : cell)),
  };
}

const HOME: Place = { blockId: 'home', x: 4, y: 4, toward: 6 };

/** Times for the route from `from` to `to`: 1000 ms to leave, 2000 ms per block, 1500 ms to stop. */
function timingsFor(layout: Layout, from: Place, to: string): Timing[] {
  const route = findRoute(layout, from, to);
  if ('error' in route) throw new Error(route.error);
  return route.steps.map(({ blockId, wayIn, wayOut }, i): Timing => {
    if (i === 0) return { blockId, kind: 'start', from: placeKey(from), to: portKey(wayOut!), ms: 1000 };
    if (wayOut) return { blockId, kind: 'block', from: portKey(wayIn!), to: portKey(wayOut), ms: 2000 };
    return { blockId, kind: 'stop', from: portKey(wayIn!), to: null, ms: 1500 };
  });
}

describe('engine', () => {
  let clock: FakeClock;
  const toMain: PlanConfig = { trainId: 't1', steps: [{ kind: 'driveTo', blockId: 'main' }], repeat: false };
  const speedsOf = (driver: FakeDriver = hubs) =>
    driver.commands.filter(([name]) => name === 'setSpeed').map(([, , percent]) => percent);
  const runOf = (trainId: string) => controller.state().engine.trains[trainId]!.run;

  function engineConfig(layout: Layout = siding(), more: Partial<Config> = {}): Config {
    const config = testConfig();
    return {
      ...config,
      trains: config.trains.map((t) => (t.id === 't1' ? { ...t, timings: timingsFor(layout, HOME, 'main') } : t)),
      ...more,
    };
  }

  function buildEngine(layout: Layout = siding(), more: Partial<Config> = {}): Controller {
    controller = build({ config: engineConfig(layout, more), layout, clock });
    return controller;
  }

  /** Places t1 at home and starts its plan to main; resolves once the switches are thrown. */
  async function runPlan(): Promise<void> {
    controller.placeTrain('t1', 'home', 4, 4, 6);
    await controller.savePlan(toMain);
    for (const id of ['s1', 's2']) controller.setSwitchPosition(id, 'turn');
    controller.startPlan('t1');
    await vi.advanceTimersByTimeAsync(0);
  }

  beforeEach(() => {
    clock = new FakeClock();
  });

  it('is part of the state', () => {
    buildEngine();
    const idle = {
      place: null, at: null, run: 'idle', step: null, waiting: null, manualSwitch: null, backwards: false,
      lost: null, suggestion: null,
    };
    expect(controller.state().engine).toEqual({ trains: { t1: idle, t2: idle }, reserved: {} });
  });

  it('places and unplaces a train, and refuses an unknown train', async () => {
    buildEngine();
    controller.placeTrain('t1', 'home', 4, 4, 6);
    expect(controller.state().engine.trains.t1!.place).toEqual(HOME);
    expect(controller.state().engine.reserved).toEqual({ home: 't1' });
    controller.unplaceTrain('t1');
    expect(controller.state().engine.reserved).toEqual({});
    expect(() => controller.startPlan('nope')).toThrow('no such train');
    expect(() => controller.placeTrain('nope', 'home', 4, 4, 6)).toThrow('no such train');
    await expect(controller.calibrate('nope', 'start')).rejects.toThrow('no such train');
    await expect(controller.confirmManualSwitch('nope')).rejects.toThrow('no such train');
    await expect(controller.stopPlan('nope')).rejects.toThrow('no such train');
    await expect(controller.deletePlan('nope')).rejects.toThrow('no such train');
  });

  it('keeps the engine going when a listener throws', () => {
    buildEngine();
    controller.onChange(() => {
      throw new Error('socket gone');
    });
    expect(() => controller.placeTrain('t1', 'home', 4, 4, 6)).not.toThrow();
    expect(controller.state().engine.reserved).toEqual({ home: 't1' });
  });

  it('turns an auto signal with a block rule to go when a placed train reserves the block', async () => {
    const auto = signal({ mode: 'auto', rules: [{ aspect: 'go', when: [{ kind: 'block', blockId: 'home', state: 'reserved' }] }] });
    buildEngine(siding(), { lights: [lamp('red'), lamp('green')], signals: [auto] });
    await vi.advanceTimersByTimeAsync(0);
    expect(aspectOf('g1')).toBe('stop');
    controller.placeTrain('t1', 'home', 4, 4, 6);
    expect(aspectOf('g1')).toBe('go');
    await vi.advanceTimersByTimeAsync(0);
    expect([lightOf('red').on, lightOf('green').on]).toEqual([false, true]);
    controller.unplaceTrain('t1');
    expect(aspectOf('g1')).toBe('stop');
  });

  describe('a signal that follows the route', () => {
    const byRoute = signal({ mode: 'route', lights: { stop: 'red', go: 'green', caution: 'yellow' } });
    const lamps = [lamp('red'), lamp('green'), lamp('yellow')];
    const onTrack = (x = 1, y = 1, toward: Point = 2): Layout =>
      ({ ...siding(), signals: [{ x, y, signalId: 'g1', toward }] });
    const settle = () => vi.advanceTimersByTimeAsync(0);
    /** The aspects seen from now until the train stands still, without repeats. */
    async function ride(): Promise<Aspect[]> {
      const seen = [aspectOf('g1')!];
      for (let i = 0; i < 100 && runOf('t1') !== 'idle'; i++) {
        clock.advance(50);
        await settle();
        if (seen.at(-1) !== aspectOf('g1')) seen.push(aspectOf('g1')!);
      }
      expect(controller.state().engine.trains.t1!.place?.blockId).not.toBe('home');
      return seen;
    }
    /** As `runPlan`, to the siding: over the turn of s1. */
    async function toSiding(layout: Layout): Promise<void> {
      const config = engineConfig(layout, { lights: lamps, signals: [byRoute] });
      config.trains[0]!.timings = timingsFor(layout, HOME, 'siding');
      controller = build({ config, layout, clock });
      controller.placeTrain('t1', 'home', 4, 4, 6);
      await controller.savePlan({ ...toMain, steps: [{ kind: 'driveTo', blockId: 'siding' }] });
      for (const id of ['s1', 's2']) controller.setSwitchPosition(id, 'straight');
      controller.startPlan('t1');
      await settle();
    }

    it('shows go from departure until the train passes, and then stop', async () => {
      buildEngine(onTrack(), { lights: lamps, signals: [byRoute] });
      await settle();
      expect(aspectOf('g1')).toBe('stop');
      controller.placeTrain('t1', 'home', 4, 4, 6);
      expect(aspectOf('g1')).toBe('stop');
      await controller.savePlan(toMain);
      for (const id of ['s1', 's2']) controller.setSwitchPosition(id, 'turn');
      controller.startPlan('t1');
      await settle();
      expect(aspectOf('g1')).toBe('go');
      expect([lightOf('red').on, lightOf('green').on]).toEqual([false, true]);
      // It leaves home after 1000 ms; the signal is one cell before the end of it.
      clock.advance(700);
      expect(aspectOf('g1')).toBe('go');
      clock.advance(290);
      await settle();
      expect(aspectOf('g1')).toBe('stop');
      expect([lightOf('red').on, lightOf('green').on]).toEqual([true, false]);
      expect(await ride()).toEqual(['stop']);
    });

    it('shows caution when the block after the next one is held', async () => {
      buildEngine(onTrack(), { lights: lamps, signals: [byRoute] });
      controller.placeTrain('t2', 'east', 8, 2, 4);
      await runPlan();
      expect(aspectOf('g1')).toBe('caution');
      controller.unplaceTrain('t2');
      expect(aspectOf('g1')).toBe('go');
      expect(await ride()).toEqual(['go', 'stop']);
    });

    it('shows caution over the turn of a switch', async () => {
      await toSiding(onTrack());
      expect(await ride()).toEqual(['caution', 'stop']);
    });

    it('shows go instead of caution without a caution light', async () => {
      buildEngine(onTrack(), { lights: lamps, signals: [{ ...byRoute, lights: { stop: 'red', go: 'green' } }] });
      controller.placeTrain('t2', 'east', 8, 2, 4);
      await runPlan();
      expect(aspectOf('g1')).toBe('go');
    });

    it.each([
      ['for the other direction', onTrack(1, 1, 5)],
      ['off the route', onTrack(7, 1, 3)],
      ['where the train stops', onTrack(4, 1, 2)],
      ['not in the drawing', siding()],
    ])('stays at stop when it is %s', async (_, layout) => {
      buildEngine(layout, { lights: lamps, signals: [byRoute] });
      await runPlan();
      expect(await ride()).toEqual(['stop']);
    });

    it('shows stop at once when everything stops', async () => {
      buildEngine(onTrack(), { lights: lamps, signals: [byRoute] });
      await runPlan();
      expect(aspectOf('g1')).not.toBe('stop');
      await controller.stopAll();
      expect(aspectOf('g1')).toBe('stop');
    });

    it('cannot be set by hand', async () => {
      buildEngine(onTrack(), { lights: lamps, signals: [byRoute] });
      await controller.setSignal('g1', 'go');
      expect(controller.state().errors).toContain('signal is automatic');
      expect(aspectOf('g1')).toBe('stop');
    });
  });

  it('runs a plan: throws the switches and drives with the class speeds', async () => {
    buildEngine();
    await runPlan();
    expect(boxes.commands).toContainEqual(['throwSwitch', 's1', 'straight']);
    expect(runOf('t1')).toBe('plan');
    clock.advance(1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(speedsOf().at(-1)).toBe(60);
    expect(controller.state().speeds.t1).toBe(60);
  });

  describe('handDriven', () => {
    /** Runs t1's plan to main until its last command, the 0 at the stop, is sent. */
    async function arrive(): Promise<void> {
      await runPlan();
      for (let i = 0; i < 40 && runOf('t1') !== 'idle'; i++) {
        clock.advance(100);
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(controller.state().engine.trains.t1!.place?.blockId).toBe('main');
      expect(speedsOf().at(-1)).toBe(0);
    }

    it('counts a speed from the slider until a 0 or a stop takes over', async () => {
      buildEngine();
      expect(controller.handDriven('t1')).toBe(false);
      await controller.setSpeed('t1', 30);
      expect(controller.handDriven('t1')).toBe(true);
      await controller.setSpeed('t1', 0);
      expect(controller.handDriven('t1')).toBe(false);
      await controller.setSpeed('t1', -30);
      expect(controller.handDriven('t1')).toBe(true);
      await controller.stopAll();
      expect(controller.handDriven('t1')).toBe(false);
    });

    it('counts from when the command is queued, not when the driver is done', async () => {
      buildEngine();
      let finish!: () => void;
      hubs.onSetSpeed = () => new Promise<void>((resolve) => (finish = resolve));
      const sent = controller.setSpeed('t1', 30);
      expect(controller.handDriven('t1')).toBe(true);
      expect(controller.state().speeds.t1).toBeUndefined();
      finish();
      await sent;
    });

    it("is false once the engine drives, while the engine's 0 resolves late", async () => {
      buildEngine();
      await controller.setSpeed('t1', 30);
      expect(controller.handDriven('t1')).toBe(true);
      let finish: (() => void) | null = null;
      hubs.onSetSpeed = async () => {
        if (hubs.calls.at(-1)![2] === 0) await new Promise<void>((resolve) => (finish = resolve));
      };
      await arrive();
      expect(finish).not.toBeNull();
      // The 0 is not confirmed yet: the confirmed speed still shows the train moving.
      expect(controller.state().speeds.t1).not.toBe(0);
      expect(controller.handDriven('t1')).toBe(false);
      finish!();
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.handDriven('t1')).toBe(false);
    });

    it("is false when the engine's 0 fails", async () => {
      buildEngine();
      await controller.setSpeed('t1', 30);
      hubs.onSetSpeed = async () => {
        if (hubs.calls.at(-1)![2] === 0) throw new Error('hub gone');
      };
      await arrive();
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.state().errors.some((e) => e.includes('hub gone'))).toBe(true);
      expect(controller.state().speeds.t1).not.toBe(0);
      expect(controller.handDriven('t1')).toBe(false);
    });
  });

  it('locks the slider while a plan runs', async () => {
    buildEngine();
    await runPlan();
    const before = speedsOf().length;
    await controller.setSpeed('t1', 30);
    expect(controller.state().errors).toContain('t1 runs a plan');
    expect(speedsOf()).toHaveLength(before);
    await controller.stopPlan('t1');
    await controller.setSpeed('t1', 30);
    expect(speedsOf().at(-1)).toBe(30);
  });

  it('refuses to throw a switch on the route of a train', async () => {
    buildEngine();
    await runPlan();
    const before = boxes.commands.length;
    await controller.throwSwitch('s1', 'turn');
    expect(controller.state().errors).toContain('Yard is on the route of t1');
    expect(boxes.commands).toHaveLength(before);
  });

  it('refuses to record a manual switch on the route, and records it for the train', async () => {
    buildEngine(manualSiding());
    await runPlan();
    const prompt = controller.state().engine.trains.t1!.manualSwitch;
    expect(prompt).toEqual({ x: 2, y: 1, position: 'straight' });
    await expect(controller.setManualSwitch(2, 1, 'turn')).rejects.toThrow('3, 2 is on the route of t1');
    await controller.confirmManualSwitch('t1');
    expect(controller.state().layout.cells.find((c) => c.x === 2 && c.y === 1)!.manualPosition).toBe('straight');
    expect(controller.state().engine.trains.t1!.manualSwitch).toBeNull();
  });

  it.each([
    ['recorded', () => controller.setSwitchPosition('s1', 'turn')],
    ['reported by its driver', () => boxes.positioned('s1', 'turn')],
    ['thrown by hand', () => controller.throwSwitch('s1', 'straight')],
  ])('runs no motor for a plan until the position of the switch is %s', async (_, know) => {
    buildEngine();
    controller.placeTrain('t1', 'home', 4, 4, 6);
    await controller.savePlan(toMain);
    controller.startPlan('t1');
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.state().engine.trains.t1!.waiting).toBe('waiting for the position of Yard');
    expect(boxes.commands.filter(([name]) => name === 'throwSwitch')).toEqual([]);
    await know();
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.state().engine.trains.t1!.waiting).toBeNull();
    expect(boxes.commands.filter(([name]) => name === 'throwSwitch')).toEqual([['throwSwitch', 's1', 'straight']]);
    clock.advance(10_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.state().engine.trains.t1!.place?.blockId).toBe('main');
  });

  it('throws a switch on the route of a train to the position the route needs', async () => {
    buildEngine();
    await runPlan();
    const before = boxes.commands.length;
    // The plan has thrown it already: nothing to send.
    await controller.throwSwitch('s1', 'straight');
    expect(controller.state().errors).toEqual([]);
    expect(boxes.commands).toHaveLength(before);
    expect(controller.state().switchPositions.s1).toBe('straight');
    await controller.throwSwitch('s1', 'turn');
    expect(controller.state().errors).toContain('Yard is on the route of t1');
    expect(boxes.commands).toHaveLength(before);
    // The plan goes on.
    clock.advance(10_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.state().engine.trains.t1!.place?.blockId).toBe('main');
  });

  it('does nothing for a throw or record of a held switch to the position it has', async () => {
    buildEngine(onSwitch(siding()));
    boxes.positioned('s1', 'straight');
    controller.placeTrain('t1', 'home', 2, 1, 2);
    const before = boxes.commands.length;
    const changes = vi.fn();
    controller.onChange(changes);
    await controller.throwSwitch('s1', 'straight');
    expect(boxes.commands).toHaveLength(before);
    expect(controller.state().switchPositions.s1).toBe('straight');
    expect(controller.state().errors).toEqual([]);

    const base = onSwitch(manualSiding());
    buildEngine({ ...base, cells: base.cells.map((c): Cell => (c.kind === 'manualSwitch' ? { ...c, manualPosition: 'straight' } : c)) });
    controller.placeTrain('t1', 'home', 2, 1, 2);
    const saves = savedLayouts.length;
    await controller.setManualSwitch(2, 1, 'straight');
    expect(savedLayouts).toHaveLength(saves);
  });

  it('records a manual switch on the route in the position the route needs', async () => {
    buildEngine(manualSiding());
    await runPlan();
    await controller.setManualSwitch(2, 1, 'straight');
    expect(controller.state().layout.cells.find((c) => c.x === 2 && c.y === 1)!.manualPosition).toBe('straight');
    await expect(controller.setManualSwitch(2, 1, 'turn')).rejects.toThrow('3, 2 is on the route of t1');
  });

  it('goes on without Done once a manual switch is recorded in the position the route needs', async () => {
    buildEngine(manualSiding());
    await runPlan();
    expect(controller.state().engine.trains.t1!.manualSwitch).toEqual({ x: 2, y: 1, position: 'straight' });
    await controller.setManualSwitch(2, 1, 'straight');
    expect(controller.state().engine.trains.t1!.manualSwitch).toBeNull();
    await expect(controller.confirmManualSwitch('t1')).rejects.toThrow('t1 waits for no switch');
    clock.advance(10_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.state().engine.trains.t1!.place?.blockId).toBe('main');
  });

  it('throws a switch on the path of a calibrating train only to the position it has', async () => {
    buildEngine();
    boxes.positioned('s1', 'straight');
    boards.positioned('s2', 'straight');
    controller.placeTrain('t1', 'home', 4, 4, 6);
    await controller.calibrate('t1', 'start');
    const before = boxes.commands.length;
    await controller.throwSwitch('s1', 'turn');
    expect(controller.state().errors).toContain('Yard is on the route of t1');
    await controller.throwSwitch('s1', 'straight');
    expect(boxes.commands).toHaveLength(before);
    expect(controller.state().errors).toEqual(['Yard is on the route of t1']);
    await controller.calibrate('t1', 'stop');
  });

  /** A layout with a second stop point in Home, on the cell of its switch, facing Main. */
  const onSwitch = (layout: Layout): Layout => ({
    ...layout,
    blocks: layout.blocks.map((b) => (b.id === 'home' ? { ...b, stopPoints: [...b.stopPoints, { x: 2, y: 1, toward: 2 as Point }] } : b)),
  });

  it('locks the switch under a standing train in the position it has', async () => {
    buildEngine(onSwitch(siding()));
    boxes.positioned('s1', 'straight');
    controller.placeTrain('t1', 'home', 2, 1, 2);
    const before = boxes.commands.length;
    await controller.throwSwitch('s1', 'turn');
    expect(controller.state().errors).toContain('3, 2 is under t1');
    expect(boxes.commands).toHaveLength(before);
    controller.unplaceTrain('t1');
    await controller.throwSwitch('s1', 'turn');
    expect(boxes.commands.slice(before)).toEqual([['throwSwitch', 's1', 'turn']]);
  });

  it('lets any throw through to a switch of unknown position under a standing train, then locks it', async () => {
    buildEngine(onSwitch(siding()));
    controller.placeTrain('t1', 'home', 2, 1, 2);
    const before = boxes.commands.length;
    await controller.throwSwitch('s1', 'turn');
    expect(boxes.commands.slice(before)).toEqual([['throwSwitch', 's1', 'turn']]);
    await controller.throwSwitch('s1', 'straight');
    expect(controller.state().errors).toContain('3, 2 is under t1');
    expect(boxes.commands.slice(before)).toHaveLength(1);
  });

  it('locks a manual switch under a standing train in its recorded position', async () => {
    const base = onSwitch(manualSiding());
    buildEngine({ ...base, cells: base.cells.map((c): Cell => (c.kind === 'manualSwitch' ? { ...c, manualPosition: 'straight' } : c)) });
    controller.placeTrain('t1', 'home', 2, 1, 2);
    await expect(controller.setManualSwitch(2, 1, 'turn')).rejects.toThrow('3, 2 is under t1');
    controller.unplaceTrain('t1');
    await controller.setManualSwitch(2, 1, 'turn');
    expect(controller.state().layout.cells.find((c) => c.x === 2 && c.y === 1)!.manualPosition).toBe('turn');
  });

  it('stops every plan on stopAll', async () => {
    buildEngine();
    await runPlan();
    clock.advance(1000);
    await vi.advanceTimersByTimeAsync(0);
    await controller.stopAll();
    expect(runOf('t1')).toBe('idle');
    expect(speedsOf().at(-1)).toBe(0);
    expect(hubs.commands.at(-1)).toEqual(['stopAll']);
    expect(controller.state().speeds.t1).toBe(0);
  });

  it('sends the speeds of a train in order, also when the driver is slow', async () => {
    buildEngine();
    const answers: Array<() => void> = [];
    hubs.onSetSpeed = () => new Promise<void>((resolve) => answers.push(resolve));
    await runPlan();
    // Departing ramps up in steps of 200 ms; the first speed is still on its way.
    clock.advance(600);
    await vi.advanceTimersByTimeAsync(0);
    expect(speedsOf()).toHaveLength(1);
    const first = speedsOf()[0] as number;
    answers.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(speedsOf()).toHaveLength(2);
    expect(speedsOf()[1] as number).toBeGreaterThan(first);
    for (let i = 0; i < 10; i++) {
      answers.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    }
    const sent = speedsOf() as number[];
    expect(sent).toEqual([...sent].sort((a, b) => a - b));
  });

  /** A hub whose speeds hang until its stopAll, which cancels them. */
  function cancellingHub(): void {
    const pending: Array<(error: Error) => void> = [];
    hubs.onSetSpeed = () => new Promise<void>((_, reject) => pending.push(reject));
    hubs.onStopAll = async () => {
      for (const reject of pending.splice(0)) reject(new Error('cancelled'));
      hubs.onSetSpeed = async () => {};
    };
  }

  it('sends only the latest speed once the one in flight settles', async () => {
    buildEngine();
    const answers: Array<() => void> = [];
    hubs.onSetSpeed = () => new Promise<void>((resolve) => answers.push(resolve));
    await runPlan();
    expect(speedsOf()).toEqual([12]);
    // Three more ramp steps while the first is in flight: only the last is sent.
    clock.advance(600);
    await vi.advanceTimersByTimeAsync(0);
    answers.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(speedsOf()).toEqual([12, 48]);
  });

  it('sends nothing but a 0 after an emergency stop, also with a slow driver', async () => {
    buildEngine();
    cancellingHub();
    await runPlan();
    clock.advance(600);
    await vi.advanceTimersByTimeAsync(0);
    await controller.stopAll();
    await vi.advanceTimersByTimeAsync(1000);
    clock.advance(5000);
    await vi.advanceTimersByTimeAsync(0);
    const after = hubs.commands.slice(hubs.commands.findIndex(([name]) => name === 'stopAll') + 1);
    expect(after.every(([name, , percent]) => name === 'setSpeed' && percent === 0)).toBe(true);
    expect(speedsOf().at(-1)).toBe(0);
    expect(speedsOf().filter((percent) => percent !== 0)).toEqual([12]);
    expect(controller.state().speeds.t1).toBe(0);
  });

  it('adds no error when a stop all cancels a speed during a plan', async () => {
    buildEngine();
    cancellingHub();
    await runPlan();
    await controller.stopAll();
    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.state().errors).toEqual([]);
    expect(runOf('t1')).toBe('idle');
  });

  it('adds no error when a stop all cancels a switch throw during a plan', async () => {
    buildEngine();
    let cancel = () => {};
    boxes.onThrow = () => new Promise<void>((_, reject) => (cancel = () => reject(new Error('cancelled'))));
    boxes.onStopAll = async () => cancel();
    await runPlan();
    expect(boxes.commands).toContainEqual(['throwSwitch', 's1', 'straight']);
    await controller.stopAll();
    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.state().errors).toEqual([]);
    expect(runOf('t1')).toBe('idle');
    // The train never left: only the stop's 0.
    expect(speedsOf()).toEqual([0]);
  });

  it('keeps stored timings on a train save, and marks them stale when class speeds change', async () => {
    buildEngine();
    const stored = controller.state().config.trains[0]!;
    await controller.saveTrain({ ...stored, name: 'Red', timings: [], timingsStale: true } as TrainConfig);
    let now = controller.state().config.trains[0]!;
    expect(now).toMatchObject({ name: 'Red', timings: stored.timings, timingsStale: false });
    const { timings: _t, timingsStale: _s, ...withoutTimes } = stored;
    await controller.saveTrain({ ...withoutTimes, classSpeeds: { ...stored.classSpeeds, fast: 90 } } as TrainConfig);
    now = controller.state().config.trains[0]!;
    expect(now).toMatchObject({ timings: stored.timings, timingsStale: true });
    expect(now.classSpeeds.fast).toBe(90);
    await controller.saveTrain({ ...now, timingsStale: false });
    expect(controller.state().config.trains[0]!.timingsStale).toBe(true);
  });

  it('gives a new train no timings, whatever the browser sent', async () => {
    buildEngine();
    const timings = controller.state().config.trains[0]!.timings;
    await controller.saveTrain({ ...train('t3', 'h1', { port: 'B' }), timings, timingsStale: true });
    expect(controller.state().config.trains.find((t) => t.id === 't3')).toMatchObject({ timings: [], timingsStale: false });
  });

  it('drops the plan of a deleted train and forgets the train', async () => {
    buildEngine();
    await runPlan();
    await controller.deleteTrain('t1');
    expect(controller.state().config.plans).toEqual([]);
    expect(controller.state().config.trains.map((t) => t.id)).toEqual(['t2']);
    expect(controller.state().engine.reserved).toEqual({});
    expect(speedsOf().at(-1)).toBe(0);
  });

  it('saves and deletes plans, and refuses an unknown block, an unknown train and a running plan', async () => {
    buildEngine();
    await controller.savePlan(toMain);
    expect(controller.state().config.plans).toEqual([toMain]);
    const longer: PlanConfig = { ...toMain, steps: [...toMain.steps, { kind: 'wait', seconds: 5 }] };
    await controller.savePlan(longer);
    expect(controller.state().config.plans).toEqual([longer]);
    await expect(controller.savePlan({ ...toMain, steps: [{ kind: 'driveTo', blockId: 'gone' }] })).rejects.toThrow('no such block');
    await expect(controller.savePlan({ ...toMain, trainId: 'nope' })).rejects.toThrow('no such train');
    await expect(controller.savePlan({ steps: [] })).rejects.toThrow('no such train');
    controller.placeTrain('t1', 'home', 4, 4, 6);
    controller.startPlan('t1');
    await expect(controller.savePlan(toMain)).rejects.toThrow('stop the plan first');
    await expect(controller.deletePlan('t1')).rejects.toThrow('stop the plan first');
    await controller.stopPlan('t1');
    await controller.deletePlan('t1');
    expect(controller.state().config.plans).toEqual([]);
  });

  it('refuses a signal with a block condition for a block not in the layout', async () => {
    buildEngine(siding(), { lights: [lamp('red'), lamp('green')] });
    const rules: SignalConfig['rules'] = [{ aspect: 'go', when: [{ kind: 'block', blockId: 'gone', state: 'free' }] }];
    await expect(controller.saveSignal(signal({ mode: 'auto', rules }))).rejects.toThrow('no such block');
    rules[0]!.when[0] = { kind: 'block', blockId: 'main', state: 'free' };
    await controller.saveSignal(signal({ mode: 'auto', rules }));
    expect(controller.state().signals).toHaveLength(1);
  });

  it('saves the engine settings', async () => {
    buildEngine();
    await controller.saveEngineSettings(3000);
    expect(controller.state().config.engine).toEqual({ marginMs: 3000 });
    await expect(controller.saveEngineSettings(20000)).rejects.toThrow('marginMs');
  });

  it('unplaces a train whose block a layout save removed', async () => {
    buildEngine();
    controller.placeTrain('t1', 'home', 4, 4, 6);
    const layout = siding();
    await controller.saveLayout({ ...layout, blocks: layout.blocks.filter((b) => b.id !== 'home') }, 1);
    expect(controller.state().engine.trains.t1!.place).toBeNull();
    expect(controller.state().errors).toContain('t1: removed from the drawing by a layout change');
  });

  it('refuses a layout save that removes a block a plan or a signal rule uses', async () => {
    buildEngine(siding(), { lights: [lamp('red'), lamp('green')] });
    await controller.savePlan({ ...toMain, steps: [...toMain.steps, { kind: 'wait', seconds: 5 }, ...toMain.steps] });
    const rules: SignalConfig['rules'] = [{ aspect: 'go', when: [{ kind: 'block', blockId: 'main', state: 'free' }] }];
    await controller.saveSignal(signal({ name: 'S1', mode: 'auto', rules }));
    controller.placeTrain('t2', 'main', 4, 1, 2);
    const layout = siding();
    const withoutMain = { ...layout, blocks: layout.blocks.filter((b) => b.id !== 'main') };
    await expect(controller.saveLayout(withoutMain, 1)).rejects.toThrow('block Main is used by plan t1, signal S1');
    await controller.deleteSignal('g1');
    await expect(controller.saveLayout(withoutMain, 1)).rejects.toThrow('block Main is used by plan t1');
    await controller.saveSignal(signal({ name: 'S1', mode: 'auto', rules }));
    await controller.deletePlan('t1');
    await expect(controller.saveLayout(withoutMain, 1)).rejects.toThrow('block Main is used by signal S1');
    // Nothing was saved, and the engine kept its train in Main.
    expect(savedLayouts).toEqual([]);
    expect(controller.state().layout.version).toBe(1);
    expect(controller.state().engine.trains.t2!.place?.blockId).toBe('main');
    expect(controller.state().errors).toEqual([]);
  });

  it('names unnamed trains and signals in a layout save refusal', async () => {
    const config = engineConfig();
    buildEngine(siding(), { lights: [lamp('red'), lamp('green')], trains: config.trains.map((t) => (t.id === 't1' ? { ...t, name: '' } : t)) });
    await controller.savePlan(toMain);
    const rules: SignalConfig['rules'] = [{ aspect: 'go', when: [{ kind: 'block', blockId: 'main', state: 'free' }] }];
    await controller.saveSignal(signal({ name: '', mode: 'auto', rules }));
    const layout = siding();
    await expect(controller.saveLayout({ ...layout, blocks: layout.blocks.filter((b) => b.id !== 'main') }, 1))
      .rejects.toThrow('block Main is used by plan (unnamed), signal (unnamed)');
  });

  it('saves a layout that keeps a used block under another name', async () => {
    buildEngine();
    await controller.savePlan(toMain);
    const layout = siding();
    const renamed = { ...layout, blocks: layout.blocks.map((b) => (b.id === 'main' ? { ...b, name: 'Mainline' } : b)) };
    await controller.saveLayout(renamed, 1);
    expect(controller.state().layout.blocks.find((b) => b.id === 'main')!.name).toBe('Mainline');
  });

  it('saves calibrated times, replacing older ones with the same key, and clears stale', async () => {
    const layout = siding();
    const old = timingsFor(layout, HOME, 'main');
    buildEngine(layout, {});
    await controller.saveTrain({ ...controller.state().config.trains[0]!, classSpeeds: { fast: 80, normal: 50, slow: 40, crawl: 25 } });
    expect(controller.state().config.trains[0]!.timingsStale).toBe(true);
    boxes.positioned('s1', 'straight');
    boards.positioned('s2', 'straight');
    controller.placeTrain('t1', 'home', 4, 4, 6);
    await controller.calibrate('t1', 'start');
    expect(runOf('t1')).toBe('calibrating');
    clock.advance(1200);
    await controller.calibrate('t1', 'passing');
    await controller.calibrate('t1', 'stop');
    await vi.advanceTimersByTimeAsync(0);
    const saved = controller.state().config.trains[0]!;
    expect(saved.timingsStale).toBe(false);
    expect(saved.timings).toHaveLength(old.length);
    expect(saved.timings.find((t) => t.kind === 'start')!.ms).toBe(1200);
    expect(saved.timings.filter((t) => t.kind !== 'start')).toEqual(old.filter((t) => t.kind !== 'start'));
  });

  it('saves fractional and 0 ms measurements as whole milliseconds of at least 1', async () => {
    const layout = siding();
    buildEngine(layout, {});
    boxes.positioned('s1', 'straight');
    boards.positioned('s2', 'straight');
    controller.placeTrain('t1', 'home', 4, 4, 6);
    await controller.calibrate('t1', 'start');
    // As performance.now() does: fractional milliseconds.
    clock.advance(1200.6);
    await controller.calibrate('t1', 'passing');
    // Marked again right away: 0 ms.
    await controller.calibrate('t1', 'atStop');
    await controller.calibrate('t1', 'stop');
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.state().errors).toEqual([]);
    const timings = controller.state().config.trains[0]!.timings;
    expect(timings.find((t) => t.kind === 'start')!.ms).toBe(1201);
    expect(timings.find((t) => t.kind === 'stop' && t.blockId === 'main')!.ms).toBe(1);
    const written = JSON.parse(JSON.stringify(saved.at(-1)));
    expect(parseConfig(written, [POWERED_UP_INFO, ASERIES_INFO, MQTT_INFO]).trains[0]!.timings).toEqual(timings);
  });
  describe('test mode', () => {
    let scaled: ScaledClock;
    const estimated = vi.mocked(estimateTimings);
    const keyOf = ({ blockId, kind, from, to }: Timing) => JSON.stringify([blockId, kind, from, to]);
    const t1 = () => controller.state().config.trains.find((t) => t.id === 't1')!;

    function buildTest(layout: Layout = siding(), more: Partial<Config> = {}): Controller {
      scaled = new ScaledClock(clock);
      controller = build({ config: engineConfig(layout, more), layout, simulation: { clock: scaled } });
      return controller;
    }

    beforeEach(() => {
      estimated.mockClear();
    });

    it('is null in the state outside test mode, and gives the speed-up in it', () => {
      buildEngine();
      expect(controller.state().simulation).toBeNull();
      buildTest();
      expect(controller.state().simulation).toEqual({ speedUp: 1 });
    });

    it('refuses both commands outside test mode', async () => {
      buildEngine();
      expect(() => controller.setSpeedUp(5)).toThrow('only in test mode');
      await expect(controller.estimateTimings('t1', 2)).rejects.toThrow('only in test mode');
      expect(estimated).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    });

    it('sets the speed-up and tells the browsers', () => {
      buildTest();
      const changes = vi.fn();
      controller.onChange(changes);
      controller.setSpeedUp(10);
      expect(scaled.factor).toBe(10);
      expect(controller.state().simulation).toEqual({ speedUp: 10 });
      expect(changes).toHaveBeenCalled();
    });

    it.each([3, 0, -1, 1.5, 100, Number.NaN, Number.POSITIVE_INFINITY, '5', null, undefined])(
      'refuses the speed-up %s',
      (factor) => {
        buildTest();
        controller.setSpeedUp(5);
        expect(() => controller.setSpeedUp(factor)).toThrow('invalid speed-up');
        expect(scaled.factor).toBe(5);
      },
    );

    /** Places t1 at home, runs its plan to main, and gives the base time it took to get there. */
    async function arrival(speedUp: (elapsed: number) => void): Promise<number> {
      await runPlan();
      let elapsed = 0;
      while (t1Place() !== 'main' && elapsed < 60_000) {
        speedUp(elapsed);
        clock.advance(10);
        elapsed += 10;
        await vi.advanceTimersByTimeAsync(0);
      }
      return elapsed;
    }
    const t1Place = () => controller.state().engine.trains.t1!.place?.blockId;

    it('brings a running leg in sooner after a speed-up', async () => {
      buildTest();
      const normal = await arrival(() => {});
      expect(normal).toBeGreaterThan(1000);
      expect(controller.state().errors).toEqual([]);

      clock = new FakeClock();
      buildTest();
      // Halfway through the leg, ten times as fast.
      const faster = await arrival((elapsed) => {
        if (elapsed >= normal / 2 && scaled.factor === 1) controller.setSpeedUp(10);
      });
      expect(faster).toBeLessThan(normal * 0.6);
      expect(faster).toBeGreaterThanOrEqual(normal / 2);
      expect(controller.state().errors).toEqual([]);
      clock.advance(normal);
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.state().engine.reserved).toEqual({ main: 't1' });
      expect(runOf('t1')).toBe('idle');
    });

    it.each([0, 0.09, 20.01, -2, Number.NaN, Number.POSITIVE_INFINITY, '2', null])(
      'refuses %s cells per second before estimating',
      async (cellsPerSecond) => {
        buildTest();
        await expect(controller.estimateTimings('t1', cellsPerSecond)).rejects.toThrow('cellsPerSecond must be 0.1 to 20');
        expect(estimated).not.toHaveBeenCalled();
        expect(saved).toEqual([]);
      },
    );

    it('takes 0.1 and 20 cells per second', async () => {
      buildTest();
      await controller.estimateTimings('t1', 0.1);
      await controller.estimateTimings('t1', 20);
      expect(estimated.mock.calls.map(([, , cps]) => cps)).toEqual([0.1, 20]);
    });

    it('refuses an unknown train', async () => {
      buildTest();
      await expect(controller.estimateTimings('nope', 2)).rejects.toThrow('no such train');
      await expect(controller.estimateTimings(5, 2)).rejects.toThrow('no such train');
      expect(saved).toEqual([]);
    });

    it('adjusts one time by hand, adding up presses sent at once, also while a plan runs', async () => {
      buildTest();
      await runPlan();
      const before = t1().timings;
      const { ms, ...key } = before.find((t) => t.kind === 'stop')!;
      await Promise.all([controller.adjustTiming('t1', key, 50), controller.adjustTiming('t1', key, 50)]);
      expect(t1().timings).toEqual(before.map((t) => (keyOf(t) === keyOf(key as Timing) ? { ...t, ms: ms + 100 } : t)));
      expect(saved.at(-1)!.trains.find((t) => t.id === 't1')).toEqual(t1());
      expect(controller.state().engine.trains.t1!.run).toBe('plan');
    });

    it('counts an adjusted estimate as measured, so a new estimate keeps it', async () => {
      buildTest();
      await controller.estimateTimings('t1', 2);
      const old = t1().timings.find((t) => t.estimated)!;
      await controller.adjustTiming('t1', old, 50);
      await controller.estimateTimings('t1', 2);
      const { estimated: _, ...rest } = old;
      expect(t1().timings.find((t) => keyOf(t) === keyOf(old))).toEqual({ ...rest, ms: old.ms + 50 });
    });

    it('never makes a time shorter than 50 ms, and refuses what it does not know', async () => {
      buildTest();
      const old = t1().timings[0]!;
      await controller.adjustTiming('t1', old, -10_000);
      expect(t1().timings[0]!.ms).toBe(50);
      await expect(controller.adjustTiming('t1', { ...old, blockId: 'nope' }, 50)).rejects.toThrow('no such time');
      await expect(controller.adjustTiming('nope', old, 50)).rejects.toThrow('no such train');
      await expect(controller.adjustTiming('t1', old, 10_001)).rejects.toThrow('byMs must be -10000 to 10000');
    });

    it('keeps measured times, adds estimates for the other keys and saves', async () => {
      const layout = siding();
      buildTest(layout);
      const before = t1();
      expect(before.timings.length).toBeGreaterThan(0);
      expect(before.timings.some((t) => t.estimated)).toBe(false);
      const t2 = controller.state().config.trains.find((t) => t.id === 't2')!;

      await controller.estimateTimings('t1', 2);
      const after = t1();
      const expected = estimateTimings(layout, before.classSpeeds, 2);
      expect(estimated).toHaveBeenCalledWith(layout, before.classSpeeds, 2);
      // Every measured time is kept as it was.
      for (const old of before.timings) expect(after.timings).toContainEqual(old);
      // Every estimated key has a time now, and the estimate only fills the gaps.
      const keys = new Set(after.timings.map(keyOf));
      for (const t of expected) expect(keys.has(keyOf(t))).toBe(true);
      expect(after.timings).toHaveLength(new Set([...before.timings, ...expected].map(keyOf)).size);
      const added = after.timings.filter((t) => !before.timings.some((old) => keyOf(old) === keyOf(t)));
      expect(added.length).toBeGreaterThan(0);
      for (const t of added) expect(expected).toContainEqual(t);
      expect(saved.at(-1)!.trains.find((t) => t.id === 't1')).toEqual(after);
      expect(controller.state().config.trains.find((t) => t.id === 't2')).toEqual(t2);
    });

    /** t1's estimated times, by key. */
    const estimates = () => new Map(t1().timings.filter((t) => t.estimated).map((t) => [keyOf(t), t.ms]));
    const measured = () => t1().timings.filter((t) => !t.estimated);

    it('replaces earlier estimates on a second estimate with other cells per second, and keeps measured times', async () => {
      buildTest();
      const before = measured();
      await controller.estimateTimings('t1', 2);
      const first = estimates();
      expect(first.size).toBeGreaterThan(0);
      await controller.estimateTimings('t1', 10);
      const second = estimates();
      expect([...second.keys()]).toEqual([...first.keys()]);
      for (const [key, ms] of second) expect(ms).toBeLessThan(first.get(key)!);
      expect(measured()).toEqual(before);
    });

    it('replaces earlier estimates after new class speeds', async () => {
      const layout = siding();
      buildTest(layout);
      await controller.estimateTimings('t1', 2);
      const first = estimates();
      expect(first.size).toBeGreaterThan(0);
      const speeds = { fast: 20, normal: 20, slow: 20, crawl: 20 };
      await controller.saveTrain({ ...t1(), classSpeeds: speeds });
      await controller.estimateTimings('t1', 2);
      expect(estimated).toHaveBeenLastCalledWith(layout, speeds, 2);
      const second = estimates();
      expect(second.size).toBe(first.size);
      for (const [key, ms] of second) expect(ms).toBeGreaterThan(first.get(key)!);
    });

    it('keeps stale times stale while measured ones remain', async () => {
      buildTest();
      await controller.saveTrain({ ...t1(), classSpeeds: { fast: 80, normal: 50, slow: 40, crawl: 25 } });
      expect(t1().timingsStale).toBe(true);
      await controller.estimateTimings('t1', 2);
      expect(measured().length).toBeGreaterThan(0);
      expect(t1().timingsStale).toBe(true);
    });

    it('clears stale when the train has only estimated times', async () => {
      const layout = siding();
      const config = engineConfig(layout);
      buildTest(layout, { trains: config.trains.map((t) => ({ ...t, timings: [] })) });
      await controller.estimateTimings('t1', 2);
      await controller.saveTrain({ ...t1(), classSpeeds: { fast: 80, normal: 50, slow: 40, crawl: 25 } });
      expect(t1().timingsStale).toBe(true);
      await controller.estimateTimings('t1', 2);
      expect(measured()).toEqual([]);
      expect(t1().timingsStale).toBe(false);
    });

    it('leaves times that are not stale not stale', async () => {
      buildTest();
      await controller.estimateTimings('t1', 2);
      expect(t1().timingsStale).toBe(false);
    });

    it('replaces an estimated time with a calibrated one, which is not estimated', async () => {
      const layout = siding();
      const config = engineConfig(layout);
      buildTest(layout, { trains: config.trains.map((t) => ({ ...t, timings: [] })) });
      await controller.estimateTimings('t1', 2);
      const before = t1().timings;
      expect(before.every((t) => t.estimated)).toBe(true);
      boxes.positioned('s1', 'straight');
      boards.positioned('s2', 'straight');
      controller.placeTrain('t1', 'home', 4, 4, 6);
      await controller.calibrate('t1', 'start');
      clock.advance(1234);
      await controller.calibrate('t1', 'passing');
      await controller.calibrate('t1', 'stop');
      await vi.advanceTimersByTimeAsync(0);
      const after = t1().timings;
      const calibrated = after.filter((t) => !t.estimated);
      expect(calibrated.length).toBeGreaterThan(0);
      expect(calibrated.find((t) => t.kind === 'start')!.ms).toBe(1234);
      for (const t of calibrated) {
        expect('estimated' in t).toBe(false);
        expect(before.some((old) => keyOf(old) === keyOf(t))).toBe(true);
      }
      expect(after).toHaveLength(before.length);
    });

    it('runs a plan right after estimating, for a train with no times', async () => {
      const layout = siding();
      const config = engineConfig(layout);
      buildTest(layout, { trains: config.trains.map((t) => ({ ...t, timings: [] })) });
      await controller.estimateTimings('t1', 2);
      controller.setSpeedUp(10);
      await runPlan();
      expect(runOf('t1')).toBe('plan');
      for (let i = 0; i < 100 && t1Place() !== 'main'; i++) {
        clock.advance(100);
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(t1Place()).toBe('main');
      expect(controller.state().errors).toEqual([]);
    });
  });
});

// --- sensors ---

/** A fake driver with the sensor role, which can report hits. */
class SensorDriver extends FakeDriver {
  sensorConfigs: SensorConfig[][] = [];
  sensed: (sensorId: string) => void = () => {};
  onConfigureSensors: (sensors: SensorConfig[]) => void = () => {};

  configureSensors(sensors: SensorConfig[]): void {
    this.sensorConfigs.push(sensors);
    this.onConfigureSensors(sensors);
  }

  onSensor(cb: (sensorId: string) => void): void {
    this.sensed = cb;
  }
}

const sensingInfo = (info: DriverInfo): DriverInfo => ({
  ...info, roles: [...new Set([...info.roles, 'sensor' as const])], sensorFields: [],
});
const gate = (id: string, deviceId: string, debounceMs = 2000): SensorConfig => ({
  id, name: `Gate ${id}`, deviceId, settings: { debounceMs },
});

describe('sensors', () => {
  let clock: FakeClock;
  let sensing: SensorDriver;
  let other: SensorDriver;

  function buildSensing(more: Partial<Config> = {}, layout: Layout = emptyLayout()): Controller {
    sensing = new SensorDriver(sensingInfo(MQTT_INFO));
    other = new SensorDriver(sensingInfo(ASERIES_INFO));
    controller = build({
      config: { ...testConfig(), sensors: [gate('g1', 'm1'), gate('g2', 'b1')], ...more },
      drivers: [hubs, other, sensing],
      layout,
      clock,
    });
    return controller;
  }

  beforeEach(() => {
    clock = new FakeClock();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('are given to their driver after every configure', async () => {
    buildSensing();
    expect(sensing.sensorConfigs.at(-1)!.map(({ id }) => id)).toEqual(['g1']);
    expect(other.sensorConfigs.at(-1)!.map(({ id }) => id)).toEqual(['g2']);
    await controller.saveSensor(gate('g3', 'm1', 500));
    expect(sensing.sensorConfigs.at(-1)!.map(({ id }) => id)).toEqual(['g1', 'g3']);
  });

  it('debounces sensor hits', () => {
    const hit = vi.spyOn(Engine.prototype, 'sensorHit');
    buildSensing();
    sensing.sensed('g1');
    expect(controller.state().sensorHits).toEqual({ g1: 0 });
    clock.advance(500);
    sensing.sensed('g1');
    expect(controller.state().sensorHits).toEqual({ g1: 0 });
    clock.advance(1600);
    sensing.sensed('g1');
    expect(controller.state().sensorHits).toEqual({ g1: 2100 });
    expect(hit.mock.calls).toEqual([['g1', 0], ['g1', 2100]]);
  });

  it('ignores a hit for an unknown sensor or a sensor of another driver', () => {
    const hit = vi.spyOn(Engine.prototype, 'sensorHit');
    buildSensing();
    const changes = vi.fn();
    controller.onChange(changes);
    sensing.sensed('nope');
    sensing.sensed('g2');
    expect(controller.state().sensorHits).toEqual({});
    expect(hit).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();
  });

  it('reports a driver that throws in configureSensors', async () => {
    sensing = new SensorDriver(sensingInfo(MQTT_INFO));
    sensing.onConfigureSensors = () => {
      throw new Error('boom');
    };
    controller = build({ config: { ...testConfig(), sensors: [gate('g1', 'm1')] }, drivers: [hubs, boxes, sensing] });
    expect(controller.state().errors).toContain('mqtt: boom');
    await controller.saveSensor(gate('g3', 'm1'));
    expect(controller.state().errors.filter((e) => e === 'mqtt: boom')).toHaveLength(2);
  });

  it('saves and deletes sensors', async () => {
    buildSensing();
    await controller.saveSensor(gate('g3', 'm1', 500));
    expect(saved.at(-1)!.sensors.map(({ id }) => id)).toEqual(['g1', 'g2', 'g3']);
    expect(controller.state().config.sensors.find(({ id }) => id === 'g3')!.settings).toEqual({ debounceMs: 500 });
    await controller.deleteSensor('g1');
    expect(controller.state().config.sensors.map(({ id }) => id)).toEqual(['g2', 'g3']);
    await expect(controller.saveSensor(gate('g4', 'm1', 100))).rejects.toThrow();
  });

  it('refuses to delete a drawn sensor', async () => {
    buildSensing({}, { ...emptyLayout(), sensors: [{ x: 1, y: 1, sensorId: 'g1' }] });
    await expect(controller.deleteSensor('g1')).rejects.toThrow('sensor is used in the track layout');
    expect(saved).toEqual([]);
  });

  it('refuses to delete a device with sensors', async () => {
    const lone = { ...BOARD, id: 'm2', settings: { board: 'shed', answerMs: 2000 } };
    buildSensing({ devices: [...testConfig().devices, lone], sensors: [gate('g1', 'm2')] });
    await expect(controller.deleteDevice('m2')).rejects.toThrow('device still has trains, switches, lights or sensors');
    await controller.deleteSensor('g1');
    await controller.deleteDevice('m2');
    expect(controller.state().config.devices.map(({ id }) => id)).not.toContain('m2');
  });

  describe('suggestions', () => {
    const MAIN: Place = { blockId: 'main', x: 4, y: 1, toward: 2 };

    function buildTimed(): Controller {
      const layout = siding();
      const timings = [...timingsFor(layout, HOME, 'main'), ...timingsFor(layout, MAIN, 'home')]
        .map((t) => (t.blockId === 'east' && t.kind === 'block' ? { ...t, estimated: true as const } : t));
      const config = testConfig();
      controller = build({
        config: { ...config, trains: config.trains.map((t) => (t.id === 't1' ? { ...t, name: 'Train 1', timings } : t)) },
        layout,
        clock,
      });
      return controller;
    }

    it('accepts a suggestion', async () => {
      buildTimed();
      const before = controller.state().config.trains[0]!.timings;
      expect(before.some((t) => t.blockId === 'east' && t.kind === 'block')).toBe(true);
      vi.spyOn(Engine.prototype, 'suggestionOf').mockReturnValue({ ratio: 1.2, blockIds: ['east'] });
      const take = vi.spyOn(Engine.prototype, 'takeSuggestion').mockReturnValue({ ratio: 1.2, blockIds: ['east'] });
      await controller.acceptSuggestion('t1');
      expect(take).toHaveBeenCalledExactlyOnceWith('t1');
      const after = saved.at(-1)!.trains[0]!.timings;
      expect(after).toEqual(before.map((t) => {
        if (t.blockId !== 'east' || t.kind !== 'block') return t;
        const { estimated: _, ...rest } = t;
        return { ...rest, ms: 2400 };
      }));
      expect(after.find((t) => t.blockId === 'east' && t.kind === 'block')).not.toHaveProperty('estimated');
    });

    it('scales the times once for two accepts sent at once', async () => {
      buildTimed();
      const before = controller.state().config.trains[0]!.timings;
      vi.spyOn(Engine.prototype, 'suggestionOf').mockReturnValue({ ratio: 1.2, blockIds: ['east'] });
      const take = vi.spyOn(Engine.prototype, 'takeSuggestion').mockReturnValue({ ratio: 1.2, blockIds: ['east'] });
      const first = controller.acceptSuggestion('t1');
      const second = controller.acceptSuggestion('t1');
      await expect(second).rejects.toThrow('Train 1 has no suggestion');
      await first;
      expect(saved).toHaveLength(1);
      const east = (timings: Timing[]) => timings.find((t) => t.blockId === 'east' && t.kind === 'block')!.ms;
      expect(east(controller.state().config.trains[0]!.timings)).toBe(Math.round(east(before) * 1.2));
      expect(take).toHaveBeenCalledOnce();
    });

    it('accepts again after a failed save', async () => {
      buildTimed();
      vi.spyOn(Engine.prototype, 'suggestionOf').mockReturnValue({ ratio: 1.2, blockIds: ['east'] });
      vi.spyOn(Engine.prototype, 'takeSuggestion').mockReturnValue({ ratio: 1.2, blockIds: ['east'] });
      const ok = save;
      save = async () => {
        throw new Error('disk full');
      };
      await expect(controller.acceptSuggestion('t1')).rejects.toThrow('disk full');
      save = ok;
      await controller.acceptSuggestion('t1');
      expect(saved).toHaveLength(1);
    });

    it('keeps the suggestion and the times when the save fails', async () => {
      buildTimed();
      const before = controller.state().config.trains[0]!.timings;
      vi.spyOn(Engine.prototype, 'suggestionOf').mockReturnValue({ ratio: 1.2, blockIds: ['east'] });
      const take = vi.spyOn(Engine.prototype, 'takeSuggestion');
      save = async () => {
        throw new Error('disk full');
      };
      await expect(controller.acceptSuggestion('t1')).rejects.toThrow('disk full');
      expect(take).not.toHaveBeenCalled();
      expect(controller.state().config.trains[0]!.timings).toEqual(before);
    });

    it('refuses a suggestion that is not there', async () => {
      buildTimed();
      await expect(controller.acceptSuggestion('t1')).rejects.toThrow('Train 1 has no suggestion');
      await expect(controller.dismissSuggestion('t1')).rejects.toThrow('Train 1 has no suggestion');
      await expect(controller.dismissSuggestion('nope')).rejects.toThrow('no such train');
      expect(saved).toEqual([]);
    });

    it('dismisses a suggestion', async () => {
      buildTimed();
      const dismiss = vi.spyOn(Engine.prototype, 'dismissSuggestion').mockReturnValue();
      await controller.dismissSuggestion('t1');
      expect(dismiss).toHaveBeenCalledWith('t1');
      expect(saved).toEqual([]);
    });
  });

  describe('test mode', () => {
    let scaled: ScaledClock;
    let hit: ReturnType<typeof vi.fn<(sensorId: string) => void>>;
    const toMain: PlanConfig = { trainId: 't1', steps: [{ kind: 'driveTo', blockId: 'main' }], repeat: false };

    /** The siding with a sensor in main, before its stop point. */
    function sensorSiding(): Layout {
      return { ...siding(), sensors: [{ x: 3, y: 1, sensorId: 'g1' }] };
    }

    function buildSimulated(): Controller {
      scaled = new ScaledClock(clock);
      hit = vi.fn<(sensorId: string) => void>();
      const layout = sensorSiding();
      const config = testConfig();
      controller = build({
        config: {
          ...config,
          trains: config.trains.map((t) => (t.id === 't1' ? { ...t, timings: timingsFor(layout, HOME, 'main') } : t)),
          sensors: [gate('g1', 'm1')],
        },
        drivers: [hubs, boxes, (sensing = new SensorDriver(sensingInfo(MQTT_INFO)))],
        layout,
        simulation: { clock: scaled, hit },
      });
      return controller;
    }

    it('setSpeedError is refused outside test mode', () => {
      controller = build({ clock });
      expect(() => controller.setSpeedError('t1', 20)).toThrow('only in test mode');
      expect(controller.state().engine.trains.t1).not.toHaveProperty('speedError');
    });

    it('setSpeedError shows the error of every train in test mode', () => {
      buildSimulated();
      expect(controller.state().engine.trains.t2!.speedError).toBe(0);
      controller.setSpeedError('t1', 20);
      expect(controller.state().engine.trains.t1!.speedError).toBe(20);
      controller.setSpeedError('t1', -50);
      expect(controller.state().engine.trains.t1!.speedError).toBe(-50);
    });

    it.each([7, 55, -55, 2.5, Number.NaN, '20', null])('setSpeedError refuses %s', (percent) => {
      buildSimulated();
      controller.setSpeedError('t1', 20);
      expect(() => controller.setSpeedError('t1', percent)).toThrow('percent must be -50 to 50 in steps of 5');
      expect(controller.state().engine.trains.t1!.speedError).toBe(20);
    });

    it('setSpeedError refuses an unknown train', () => {
      buildSimulated();
      expect(() => controller.setSpeedError('nope', 20)).toThrow('no such train');
    });

    /** Starts t1's plan to main; gives the pass time of g1 and the time the leg departed. */
    async function depart(): Promise<{ at: number; departed: number }> {
      const departed = vi.spyOn(SensorSimulation.prototype, 'departed');
      controller.placeTrain('t1', 'home', 4, 4, 6);
      await controller.savePlan(toMain);
      for (const id of ['s1', 's2']) controller.setSwitchPosition(id, 'turn');
      controller.startPlan('t1');
      await vi.advanceTimersByTimeAsync(0);
      expect(departed).toHaveBeenCalledOnce();
      const [trainId, passes] = departed.mock.calls[0]!;
      expect(trainId).toBe('t1');
      expect(passes.map(({ sensorId }) => sensorId)).toEqual(['g1']);
      return { at: passes[0]!.at, departed: clock.now() };
    }

    it('fires simulated hits at the true pass times', async () => {
      buildSimulated();
      controller.setSpeedError('t1', 20);
      const { at, departed } = await depart();
      expect(at).toBeGreaterThan(0);
      const due = departed + Math.round(at * 1.2);
      clock.advance(due - clock.now() - 5);
      expect(hit).not.toHaveBeenCalled();
      clock.advance(10);
      expect(hit).toHaveBeenCalledExactlyOnceWith('g1');
    });

    it('a layout save mid-leg drops a removed sensor from the simulation', async () => {
      buildSimulated();
      const changed = vi.spyOn(SensorSimulation.prototype, 'passesChanged');
      const { at } = await depart();
      await controller.saveLayout({ ...sensorSiding(), sensors: [] }, 1);
      expect(changed).toHaveBeenCalledExactlyOnceWith('t1', []);
      clock.advance(at * 2 + 10_000);
      expect(hit).not.toHaveBeenCalled();
    });

    it('cancels the simulated hits of a stopped leg', async () => {
      buildSimulated();
      const { at } = await depart();
      await controller.stopPlan('t1');
      clock.advance(at * 2 + 10_000);
      expect(hit).not.toHaveBeenCalled();
    });

    describe('with two sensors in main', () => {
      const EAST: Place = { blockId: 'east', x: 8, y: 2, toward: 4 };
      const toEast: PlanConfig = { trainId: 't1', steps: [{ kind: 'driveTo', blockId: 'east' }], repeat: false };

      /** g1 and g2 in main, passed at 1333 and 2667 on the way from home to east; the hits reach the engine. */
      function buildTwo(): Controller {
        scaled = new ScaledClock(clock);
        const layout: Layout = { ...siding(), sensors: [{ x: 3, y: 1, sensorId: 'g1' }, { x: 5, y: 1, sensorId: 'g2' }] };
        const config = testConfig();
        sensing = new SensorDriver(sensingInfo(MQTT_INFO));
        controller = build({
          config: {
            ...config,
            trains: config.trains.map((t) => (t.id === 't1' ? { ...t, timings: timingsFor(layout, HOME, 'east') } : t)),
            sensors: [gate('g1', 'm1'), gate('g2', 'm1')],
          },
          drivers: [hubs, boxes, sensing],
          layout,
          simulation: { clock: scaled, hit: (sensorId) => sensing.sensed(sensorId) },
        });
        return controller;
      }

      /** Places t1 at home and runs its plan to east until it stands there. */
      async function runToEast(): Promise<void> {
        controller.unplaceTrain('t1');
        controller.placeTrain('t1', 'home', 4, 4, 6);
        await controller.savePlan(toEast);
        for (const id of ['s1', 's2']) controller.setSwitchPosition(id, 'turn');
        controller.startPlan('t1');
        for (let i = 0; i < 100; i++) {
          await vi.advanceTimersByTimeAsync(0);
          clock.advance(100);
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(controller.state().engine.trains.t1).toMatchObject({ place: EAST, lost: null });
        expect(controller.state().errors.filter((e) => e.includes('Every train'))).toEqual([]);
      }

      it('after an accepted suggestion the next leg gives no new one', async () => {
        buildTwo();
        controller.setSpeedError('t1', 20);
        await runToEast();
        const suggestion = controller.state().engine.trains.t1!.suggestion!;
        expect(suggestion.ratio).toBeCloseTo(1.2, 2);
        await controller.acceptSuggestion('t1');
        expect(controller.state().engine.trains.t1).toMatchObject({ suggestion: null, speedError: 0 });
        await runToEast();
        expect(controller.state().engine.trains.t1!.suggestion).toBeNull();
        // A new error sets it afresh.
        controller.setSpeedError('t1', 20);
        expect(controller.state().engine.trains.t1!.speedError).toBe(20);
      });

      it('shows the error left after an accept, rounded', async () => {
        buildTwo();
        controller.setSpeedError('t1', 20);
        vi.spyOn(Engine.prototype, 'suggestionOf').mockReturnValue({ ratio: 1.1, blockIds: ['main'] });
        vi.spyOn(Engine.prototype, 'takeSuggestion').mockReturnValue({ ratio: 1.1, blockIds: ['main'] });
        await controller.acceptSuggestion('t1');
        // 1.2 / 1.1 is 9.09% slower.
        expect(controller.state().engine.trains.t1!.speedError).toBe(9);
      });

      it('Estimate times drops the suggestion', async () => {
        buildTwo();
        controller.setSpeedError('t1', 20);
        await runToEast();
        expect(controller.state().engine.trains.t1!.suggestion).not.toBeNull();
        await controller.estimateTimings('t1', 2);
        expect(controller.state().engine.trains.t1!.suggestion).toBeNull();
      });
    });

    it('debounces on the engine clock', () => {
      buildSimulated();
      const sensorHit = vi.spyOn(Engine.prototype, 'sensorHit').mockImplementation(() => {});
      controller.setSpeedUp(10);
      const start = scaled.now();
      sensing.sensed('g1');
      // 1500 ms on the engine clock: within the debounce.
      clock.advance(150);
      sensing.sensed('g1');
      clock.advance(60);
      sensing.sensed('g1');
      expect(sensorHit.mock.calls).toEqual([['g1', start], ['g1', start + 2100]]);
      expect(controller.state().sensorHits).toEqual({ g1: start + 2100 });
    });
  });
});
