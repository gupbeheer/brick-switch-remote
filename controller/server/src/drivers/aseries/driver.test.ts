import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAdvertiser } from '../../hardware/advertiser.ts';
import { PAIRING, STOP, packet } from '../../hardware/aSeries.ts';
import { PacketQueue } from '../../hardware/packetQueue.ts';
import { driverContract } from '../contract.ts';
import type { DriverConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { ASeriesDriver } from './driver.ts';

const box = (id: string) => ({ id, name: id, driver: 'aseries', settings: {} });

const train = (id: string, output: 'A' | 'B', reverse = false, deviceId = 'b1'): TrainConfig => ({
  id,
  name: id,
  deviceId,
  settings: { output, reverse },
});

const point = (id: string, output: 'A' | 'B', deviceId = 'b1', more: SwitchConfig['settings'] = {}): SwitchConfig => ({
  id,
  name: id,
  deviceId,
  settings: { output, power: 60, ms: 50, straightIsForward: true, ...more },
});

const config = (part: Partial<DriverConfig> = {}): DriverConfig => ({
  settings: {},
  devices: [box('b1')],
  trains: [],
  switches: [],
  lights: [],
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
});
