import { timingSafeEqual } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyConfig } from './config.ts';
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
  DeviceStatus, Driver, DriverConfig, DriverInfo, LightConfig, SwitchConfig, TrainConfig,
} from './drivers/types.ts';
import { FakeAdvertiser } from './hardware/advertiser.ts';
import { PAIRING, STOP, packet } from './hardware/aSeries.ts';
import { FakeHubs } from './hardware/hubs.ts';
import { PacketQueue } from './hardware/packetQueue.ts';
import type { Cell, Layout } from './layout/geometry.ts';
import { emptyLayout } from './layout/layout.ts';

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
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
    return Promise.resolve();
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
  id, name: id, deviceId, settings,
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
  options: { config?: Config; layout?: Layout; layoutWarning?: string; drivers?: Driver[] } = {},
): Controller {
  return new Controller({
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
    expect(hubs.config).toEqual({ settings: {}, devices: [HUB], trains: [testConfig().trains[0]], switches: [], lights: [] });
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

  it('refuses to delete a device that has trains or switches', async () => {
    for (const id of ['h1', 'b1', 'm1']) {
      await expect(controller.deleteDevice(id)).rejects.toThrow('device still has trains or switches');
    }
    expect(saved).toEqual([]);
    await controller.deleteSwitch('s2');
    await controller.deleteDevice('m1');
    expect(controller.state().config.devices.map(({ id }) => id)).toEqual(['h1', 'b1']);
    expect(boards.config.devices).toEqual([]);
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
