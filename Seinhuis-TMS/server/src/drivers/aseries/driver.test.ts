import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAdvertiser } from '../../hardware/advertiser.ts';
import { PAIRING, STOP, packet } from '../../hardware/aSeries.ts';
import { PacketQueue } from '../../hardware/packetQueue.ts';
import { driverContract } from '../contract.ts';
import { DEFAULT_CLASS_SPEEDS } from '../../layout/geometry.ts';
import type { DriverConfig, LightConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { ASeriesDriver } from './driver.ts';

const box = (id: string) => ({ id, name: id, driver: 'aseries', settings: {} });

const train = (id: string, output: 'A' | 'B' | 'C' | 'D', reverse = false, deviceId = 'b1'): TrainConfig => ({
  id,
  name: id,
  deviceId,
  settings: { output, reverse },
  classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
});

const point = (id: string, output: 'A' | 'B' | 'C' | 'D', deviceId = 'b1', more: SwitchConfig['settings'] = {}): SwitchConfig => ({
  id,
  name: id,
  deviceId,
  settings: { output, power: 60, ms: 50, straightIsForward: true, ...more },
});

const lamp = (id: string, output: 'A' | 'B' | 'C' | 'D', power = 100, deviceId = 'b1'): LightConfig => ({
  id,
  name: id,
  deviceId,
  settings: { output, power },
  follow: { kind: 'manual' },
});

const config = (part: Partial<DriverConfig> = {}): DriverConfig => ({
  settings: {},
  devices: [box('b1')],
  trains: [],
  switches: [],
  lights: [],
  sensors: [],
  ...part,
});

driverContract('aseries', async () => {
  const advertiser = new FakeAdvertiser();
  return {
    driver: new ASeriesDriver(new PacketQueue(advertiser)),
    config: config({ trains: [train('t', 'A')] }),
    cleanup: async () => {},
    move: {
      changed: config({ devices: [box('b2')], trains: [train('t', 'B', false, 'b2')] }),
      expectOldStopped: () => expect(advertiser.sent.at(-1)!.uuids).toEqual(STOP),
    },
  };
});

describe('ASeriesDriver', () => {
  let advertiser: FakeAdvertiser;
  let driver: ASeriesDriver;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    advertiser = new FakeAdvertiser();
    driver = new ASeriesDriver(new PacketQueue(advertiser));
    driver.configure(config({ devices: [box('b1'), box('b2')] }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const sent = () => advertiser.sent.map((s) => s.uuids);

  it('throws a switch on D while a train on C keeps running', async () => {
    const pairing = driver.deviceAction('b1', 'pair');
    await vi.advanceTimersByTimeAsync(3700);
    await pairing;
    await driver.setSpeed(train('t', 'C'), 40);
    advertiser.sent = [];
    const done = driver.throwSwitch(point('s', 'D'), 'straight');
    await vi.advanceTimersByTimeAsync(50);
    await done;
    expect(sent()).toEqual([packet(0, 0, 40, 60), packet(0, 0, 40, 0)]);
  });

  it('checks which jobs C and D have', () => {
    expect(driver.check(config({ trains: [train('t', 'D')], switches: [point('s', 'D')] }))).toBe(
      'A Series output D is used by a train and a switch',
    );
  });

  // Pairs and forgets what that sent, so a test starts from an empty log.
  async function pairBox(id = 'b1'): Promise<void> {
    const done = driver.deviceAction(id, 'pair');
    await vi.advanceTimersByTimeAsync(3500);
    await done;
    advertiser.sent = [];
    vi.setSystemTime(0);
  }

  // Runs all pulses that are waiting.
  async function finish(done: Promise<unknown>): Promise<void> {
    await vi.advanceTimersByTimeAsync(10000);
    await done;
  }

  it('pairs with the pairing packet for 3500 ms, then the idle packet', async () => {
    const changed = vi.fn();
    driver.onChange(changed);
    expect(driver.status().devices.b1).toEqual({ ready: false, status: 'notPaired' });
    const done = driver.deviceAction('b1', 'pair');
    await vi.advanceTimersByTimeAsync(3499);
    expect(driver.status().devices.b1!.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(advertiser.sent).toEqual([
      { at: 0, uuids: PAIRING },
      { at: 3500, uuids: STOP },
    ]);
    expect(driver.status()).toEqual({
      devices: { b1: { ready: true, status: 'paired' }, b2: { ready: false, status: 'notPaired' } },
      found: [],
    });
    expect(changed).toHaveBeenCalled();
  });

  it('forgets the pairing of a removed box', async () => {
    await pairBox();
    driver.configure(config({ devices: [] }));
    driver.configure(config());
    expect(driver.status().devices.b1!.ready).toBe(false);
  });

  it('refuses to pair an unknown box', async () => {
    await expect(driver.deviceAction('nope', 'pair')).rejects.toThrow('unknown device');
    expect(sent()).toEqual([]);
  });

  it('rejects a throw on an unpaired box and sends nothing', async () => {
    await expect(driver.throwSwitch(point('s1', 'A'), 'straight')).rejects.toThrow('box not paired');
    expect(sent()).toEqual([]);
  });

  it('sends the pulse for the position, then stop after the run time', async () => {
    await pairBox();
    await finish(driver.throwSwitch(point('s1', 'B'), 'turn'));
    await finish(driver.throwSwitch(point('s1', 'B', 'b1', { straightIsForward: false }), 'turn'));
    expect(sent()).toEqual([packet(0, -60), STOP, packet(0, 60), STOP]);
    expect(advertiser.sent[1]!.at).toBe(50);
  });

  it.each([
    [1, 10],
    [5000, 2000],
  ])('holds a pulse of %s ms for %s ms', async (ms, held) => {
    await pairBox();
    await finish(driver.throwSwitch(point('s1', 'A', 'b1', { ms }), 'straight'));
    expect(advertiser.sent.map((s) => s.at)).toEqual([0, held]);
  });

  it('keeps the train on B running through a pulse on A', async () => {
    await pairBox();
    await driver.setSpeed(train('t', 'B'), 50);
    await finish(driver.throwSwitch(point('s1', 'A'), 'straight'));
    expect(sent()).toEqual([packet(0, 50), packet(60, 50), packet(0, 50)]);
  });

  it('keeps the train on A running through a pulse on B', async () => {
    await pairBox();
    await driver.setSpeed(train('t', 'A'), -50);
    await finish(driver.throwSwitch(point('s1', 'B'), 'straight'));
    expect(sent()).toEqual([packet(-50, 0), packet(-50, 60), packet(-50, 0)]);
  });

  it('sends a speed after a running pulse without cutting it short', async () => {
    await pairBox();
    const throwing = driver.throwSwitch(point('s1', 'A'), 'straight');
    await vi.advanceTimersByTimeAsync(10);
    const speeding = driver.setSpeed(train('t', 'B'), 50);
    await finish(Promise.all([throwing, speeding]));
    expect(advertiser.sent).toEqual([
      { at: 0, uuids: packet(60, 0) },
      // The running pulse again, with the new speed.
      { at: 10, uuids: packet(60, 50) },
      { at: 50, uuids: packet(0, 50) },
      { at: 50, uuids: packet(0, 50) },
    ]);
  });

  it('sends a train stop at once with the running pulse, which keeps its length', async () => {
    await pairBox();
    await driver.setSpeed(train('t', 'B'), 50);
    advertiser.sent = [];
    const throwing = driver.throwSwitch(point('s1', 'A', 'b1', { ms: 2000 }), 'straight');
    await vi.advanceTimersByTimeAsync(100);
    const stopping = driver.setSpeed(train('t', 'B'), 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(advertiser.sent).toEqual([
      { at: 0, uuids: packet(60, 50) },
      { at: 100, uuids: packet(60, 0) },
    ]);
    await finish(Promise.all([throwing, stopping]));
    expect(advertiser.sent.slice(2)).toEqual([
      { at: 2000, uuids: STOP },
      { at: 2000, uuids: STOP },
    ]);
  });

  it('inverts the speed of a reversed train', async () => {
    await driver.setSpeed(train('t', 'A', true), 50);
    expect(sent()).toEqual([packet(-50, 0)]);
  });

  it('does not let a speed that failed start the train later', async () => {
    await pairBox();
    advertiser.failNext = true;
    await expect(driver.setSpeed(train('t', 'B'), 50)).rejects.toThrow('advertise failed');
    await finish(driver.throwSwitch(point('s1', 'A'), 'straight'));
    expect(sent().at(-2)).toEqual(packet(60, 0));
    expect(sent().at(-1)).toEqual(STOP);
  });

  it('takes a stopped train out of pulses that were already queued', async () => {
    await pairBox();
    await driver.setSpeed(train('t', 'B'), 50);
    const first = driver.throwSwitch(point('s1', 'A'), 'straight');
    const second = driver.throwSwitch(point('s2', 'A'), 'turn');
    await vi.advanceTimersByTimeAsync(10);
    advertiser.sent = [];
    const stopping = driver.setSpeed(train('t', 'B'), 0);
    await finish(Promise.all([first, second, stopping]));
    expect(sent()).toEqual([packet(60, 0), STOP, packet(-60, 0), STOP, STOP]);
  });

  it('sends a failed speed neither again nor with a pulse queued behind it', async () => {
    await pairBox();
    advertiser.failNext = true;
    const speeding = expect(driver.setSpeed(train('t', 'B'), 50)).rejects.toThrow('advertise failed');
    const throwing = driver.throwSwitch(point('s1', 'A'), 'straight');
    await finish(Promise.all([speeding, throwing]));
    expect(sent()).toEqual([STOP, packet(60, 0), STOP]);
  });

  it('refuses to pair while a train runs', async () => {
    await driver.setSpeed(train('t', 'B'), 50);
    advertiser.sent = [];
    await expect(driver.deviceAction('b1', 'pair')).rejects.toThrow('stop the A Series trains first');
    expect(sent()).toEqual([]);
  });

  it('stops both trains and pulses on stopAll, and a later stop sends nothing new', async () => {
    await pairBox();
    await driver.setSpeed(train('t1', 'A'), 50);
    await driver.setSpeed(train('t2', 'B'), 50);
    const throwing = expect(driver.throwSwitch(point('s1', 'A'), 'straight')).rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(10);
    await driver.stopAll();
    await throwing;
    expect(sent().at(-1)).toEqual(STOP);
    const count = advertiser.sent.length;
    await driver.setSpeed(train('t1', 'A'), 0);
    await finish(Promise.resolve());
    expect(advertiser.sent).toHaveLength(count);
    // Both outputs are at 0: a speed on one leaves the other still.
    await driver.setSpeed(train('t1', 'A'), 50);
    expect(sent().at(-1)).toEqual(packet(50, 0));
  });

  it('sends stop again when the last one failed', async () => {
    advertiser.failNext = true;
    await expect(driver.setSpeed(train('t', 'A'), 0)).rejects.toThrow('advertise failed');
    advertiser.sent = [];
    await driver.setSpeed(train('t', 'A'), 0);
    expect(sent()).toEqual([STOP]);
  });

  it.each([
    [[train('t', 'A')], [point('s', 'A')], 'A Series output A is used by a train and a switch'],
    [[train('t', 'B'), train('u', 'B', false, 'b2')], [], 'A Series output B is used by two trains'],
    [[], [point('s', 'A'), point('u', 'A', 'b2')], null],
    [[train('t', 'B')], [point('s', 'A')], null],
  ])('checks which outputs are used', (trains, switches, message) => {
    expect(driver.check(config({ trains, switches }))).toBe(message);
  });

  it('names every output problem, one per line', () => {
    const trains = [train('t', 'A'), train('u', 'A', false, 'b2'), train('v', 'B')];
    expect(driver.check(config({ trains, switches: [point('s', 'B')] }))).toBe(
      'A Series output A is used by two trains\nA Series output B is used by a train and a switch',
    );
  });

  const withLights = (lights: LightConfig[], more: Partial<DriverConfig> = {}) =>
    driver.configure(config({ devices: [box('b1'), box('b2')], lights, ...more }));

  // Pairs b1 and switches the light on, then forgets what that sent.
  async function lightUp(light: LightConfig): Promise<void> {
    withLights([light]);
    await pairBox();
    await driver.setLight(light, true);
    advertiser.sent = [];
  }

  it('lights a light on its output', async () => {
    const light = lamp('l', 'B', 30);
    withLights([light]);
    await pairBox();
    await driver.setLight(light, true);
    expect(sent().at(-1)).toEqual(packet(0, 30));
    await driver.setLight(light, false);
    expect(sent().at(-1)).toEqual(packet(0, 0));
  });

  it('keeps a light lit during a pulse on the other output', async () => {
    await lightUp(lamp('l', 'B'));
    await finish(driver.throwSwitch(point('s1', 'A'), 'straight'));
    expect(sent()).toEqual([packet(60, 100), packet(0, 100)]);
  });

  it('keeps a light lit with a train', async () => {
    await lightUp(lamp('l', 'B'));
    await driver.setSpeed(train('t', 'A'), 40);
    expect(sent()).toEqual([packet(40, 100)]);
  });

  it('keeps lights on stopAll', async () => {
    await lightUp(lamp('l', 'B'));
    await driver.setSpeed(train('t', 'A'), 40);
    await driver.stopAll();
    expect(sent().at(-1)).toEqual(packet(0, 100));
  });

  it('moves a light to its new output', async () => {
    await lightUp(lamp('l', 'B'));
    withLights([lamp('l', 'A')]);
    await finish(Promise.resolve());
    expect(sent()).toEqual([packet(100, 0)]);
  });

  it('changes the power of a light and keeps it on', async () => {
    await lightUp(lamp('l', 'B'));
    withLights([lamp('l', 'B', 50)]);
    await finish(Promise.resolve());
    expect(sent()).toEqual([packet(0, 50)]);
  });

  it('changes the power of a light during a pulse on the other output', async () => {
    await lightUp(lamp('l', 'B'));
    const throwing = driver.throwSwitch(point('s1', 'A', 'b1', { ms: 1000 }), 'straight');
    await vi.advanceTimersByTimeAsync(10);
    withLights([lamp('l', 'B', 50)]);
    await finish(throwing);
    expect(sent()).toEqual([packet(60, 100), packet(60, 50), packet(0, 50), packet(0, 50)]);
  });

  it('sends nothing for a light change while no box is paired', async () => {
    withLights([lamp('l', 'B')]);
    withLights([lamp('l', 'B', 50)]);
    withLights([]);
    await finish(Promise.resolve());
    expect(sent()).toEqual([]);
  });

  it('reports a light change that could not be sent as a fault, and does not throw', async () => {
    const faults: unknown[] = [];
    driver.onFault((fault) => faults.push(fault));
    await lightUp(lamp('l', 'B'));
    advertiser.failNext = true;
    expect(() => withLights([lamp('l', 'B', 50)])).not.toThrow();
    await finish(Promise.resolve());
    expect(faults).toEqual([{ message: 'could not update the lights: advertise failed' }]);
  });

  it('does not let a light change that stopAll cancelled reach the box', async () => {
    const light = lamp('l', 'B');
    await lightUp(light);
    const throwing = expect(driver.throwSwitch(point('s1', 'A', 'b1', { ms: 1000 }), 'straight')).rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(10);
    const off = expect(driver.setLight(light, false)).rejects.toThrow('cancelled');
    // The pulse on the air shows the change at once; stopAll takes it back.
    await vi.advanceTimersByTimeAsync(10);
    await driver.stopAll();
    await throwing;
    await off;
    expect(sent()).toEqual([packet(60, 100), packet(60, 0), packet(0, 100)]);
    // Off again is a real change.
    await driver.setLight(light, false);
    expect(sent().at(-1)).toEqual(packet(0, 0));
  });

  it('keeps a light change that was on the air when stopAll came, and resolves it', async () => {
    const light = lamp('l', 'B');
    withLights([light]);
    await pairBox();
    let release: (() => void) | undefined;
    const advertise = advertiser.advertise.bind(advertiser);
    // The first packet stays in flight until released.
    advertiser.advertise = async (uuids) => {
      await advertise(uuids);
      if (!release) await new Promise<void>((resolve) => (release = resolve));
    };
    const on = driver.setLight(light, true);
    await vi.advanceTimersByTimeAsync(0);
    const stopping = driver.stopAll();
    release!();
    await on;
    await stopping;
    expect(sent().at(-1)).toEqual(packet(0, 100));
  });

  it('forgets a deleted light', async () => {
    await lightUp(lamp('l', 'B'));
    withLights([]);
    await driver.setSpeed(train('t', 'B'), 0);
    expect(sent()).toEqual([packet(0, 0)]);
    withLights([lamp('l', 'B')]);
    await driver.setSpeed(train('t', 'A'), 40);
    expect(sent().at(-1)).toEqual(packet(40, 0));
  });

  it('sends an unchanged speed again after the lights changed', async () => {
    await lightUp(lamp('l', 'B'));
    await driver.setSpeed(train('t', 'B'), 0);
    advertiser.sent = [];
    withLights([]);
    await driver.setSpeed(train('t', 'B'), 0);
    expect(sent()).toEqual([STOP]);
  });

  it('refuses setLight when not paired', async () => {
    const light = lamp('l', 'B');
    withLights([light]);
    await expect(driver.setLight(light, true)).rejects.toThrow('box not paired');
    expect(sent()).toEqual([]);
  });

  it('reads a light before the first await of setLight', async () => {
    const light = lamp('l', 'B');
    withLights([light]);
    await pairBox();
    const done = driver.setLight(light, true);
    withLights([lamp('l', 'A')]);
    await finish(done);
    // Its own packet as called; then configure moves the level to the new output.
    expect(sent()).toEqual([packet(0, 100), packet(100, 0)]);
  });

  it('does not let a light that failed come on later', async () => {
    const light = lamp('l', 'B');
    withLights([light]);
    await pairBox();
    advertiser.failNext = true;
    await expect(driver.setLight(light, true)).rejects.toThrow('advertise failed');
    await finish(driver.throwSwitch(point('s1', 'A'), 'straight'));
    expect(sent()).toEqual([STOP, packet(60, 0), STOP]);
  });

  it('keeps a light on when switching it off failed', async () => {
    const light = lamp('l', 'B');
    await lightUp(light);
    advertiser.failNext = true;
    await expect(driver.setLight(light, false)).rejects.toThrow('advertise failed');
    expect(sent()).toEqual([packet(0, 100)]);
  });

  it('pairs with a light on, and the light comes back after', async () => {
    await lightUp(lamp('l', 'B'));
    await finish(driver.deviceAction('b2', 'pair'));
    expect(sent()).toEqual([PAIRING, packet(0, 100)]);
  });

  it.each([
    [[lamp('l', 'B')], [], [point('s', 'B')], 'A Series output B is used by a light and a switch'],
    [[lamp('l', 'B')], [train('t', 'B')], [], 'A Series output B is used by a light and a train'],
    [[lamp('l', 'B'), lamp('m', 'B', 100, 'b2')], [], [], 'A Series output B is used by two lights'],
    [[lamp('l', 'A')], [], [point('s', 'B')], null],
  ])('checks which outputs the lights use', (lights, trains, switches, message) => {
    expect(driver.check(config({ lights, trains, switches }))).toBe(message);
  });
});
