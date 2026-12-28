import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeJmcHubs } from '../../hardware/jmcHubs.ts';
import { DEFAULT_CLASS_SPEEDS } from '../../layout/geometry.ts';
import { driverContract } from '../contract.ts';
import type { DeviceConfig, DriverConfig, LightConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { JmcDriver } from './driver.ts';

const device = (id: string, hubId: string): DeviceConfig => ({ id, name: id, driver: 'jmc', settings: { hubId, outputs: '6' } });
const train = (id: string, output: string, more: TrainConfig['settings'] = {}, deviceId = 'd1'): TrainConfig => ({
  id, name: id, deviceId, settings: { output, reverse: false, ...more },
  classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
});
const point = (id: string, output: string, ms = 100): SwitchConfig => ({
  id, name: id, deviceId: 'd1', settings: { output, power: 60, ms, straightIsForward: true },
});
const lamp = (id: string, output: string, power = 100): LightConfig => ({
  id, name: id, deviceId: 'd1', settings: { output, power }, follow: { kind: 'manual' },
});
const config = (part: Partial<DriverConfig> = {}): DriverConfig => ({
  settings: {}, devices: [device('d1', 'H1'), device('d2', 'H2')], trains: [], switches: [], lights: [], sensors: [], ...part,
});

driverContract('jmc', async () => {
  const hubs = new FakeJmcHubs();
  hubs.add('H1');
  hubs.add('H2');
  return {
    driver: new JmcDriver(hubs),
    config: config({ trains: [train('t', 'A')] }),
    cleanup: async () => {},
    move: {
      changed: config({ trains: [train('t', 'C', {}, 'd2')] }),
      expectOldStopped: () => expect(hubs.sent.at(-1)).toEqual({ id: 'H1', percents: [0, 0, 0, 0, 0, 0] }),
    },
  };
});

describe('JmcDriver', () => {
  let hubs: FakeJmcHubs;
  let driver: JmcDriver;

  beforeEach(() => {
    vi.useFakeTimers();
    hubs = new FakeJmcHubs();
    driver = new JmcDriver(hubs);
    driver.configure(config());
    hubs.add('H1');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const sent = () => hubs.sent.map((s) => s.percents);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('scans, connects and reports the battery', async () => {
    hubs.add('H2', false);
    await driver.driverAction('scan');
    expect(hubs.scans).toBe(1);
    expect(driver.status().devices.d2).toEqual({ ready: false, status: 'disconnected', battery: null });
    await driver.deviceAction('d2', 'connect');
    expect(driver.status().devices.d2).toEqual({ ready: true, status: 'connected', battery: 80 });
    expect(driver.status().found).toEqual([{ id: 'H1', name: 'JG_JMC-H1' }, { id: 'H2', name: 'JG_JMC-H2' }]);
  });

  it('keeps a train on A running through a pulse on C', async () => {
    await driver.setSpeed(train('t', 'A', { reverse: true }), 40);
    const done = driver.throwSwitch(point('s', 'C'), 'turn');
    await pass(99);
    expect(sent()).toEqual([[-40, 0, 0, 0, 0, 0], [-40, 0, -60, 0, 0, 0]]);
    await pass(1);
    await done;
    expect(sent().at(-1)).toEqual([-40, 0, 0, 0, 0, 0]);
  });

  it('drives E and F at speeds of their own', async () => {
    await driver.setSpeed(train('t', 'E'), 40);
    await driver.setSpeed(train('u', 'F'), -70);
    expect(sent().at(-1)).toEqual([0, 0, 0, 0, 40, -70]);
  });

  it('connects a hub with its number of outputs', async () => {
    await driver.deviceAction('d1', 'connect');
    driver.configure(config({ devices: [{ ...device('d1', 'H1'), settings: { hubId: 'H1', outputs: '4' } }] }));
    await driver.deviceAction('d1', 'connect');
    expect(hubs.connects).toEqual([6, 4]);
  });

  it('sends four outputs to a hub that has four', async () => {
    driver.configure(config({ devices: [{ ...device('d1', 'H1'), settings: { hubId: 'H1', outputs: '4' } }] }));
    await driver.setSpeed(train('t', 'A'), 40);
    expect(sent().every((percents) => percents.length === 4)).toBe(true);
    expect(sent().at(-1)?.[0]).toBe(40);
  });

  it('lets pulses on one pair take turns, but not those on the other pair', async () => {
    const all = Promise.all([
      driver.throwSwitch(point('s1', 'A'), 'straight'),
      driver.throwSwitch(point('s2', 'B'), 'straight'),
      driver.throwSwitch(point('s3', 'D'), 'straight'),
    ]);
    await pass(200);
    await all;
    expect(sent().some(([a, b]) => a && b)).toBe(false);
    expect(sent()).toContainEqual([60, 0, 0, 60, 0, 0]);
    expect(sent().at(-1)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('cancels pulses on stopAll and stops everything but the lights', async () => {
    const light = lamp('l', 'D', 30);
    driver.configure(config({ lights: [light] }));
    await driver.setLight(light, true);
    await driver.setSpeed(train('t', 'A'), 40);
    const first = expect(driver.throwSwitch(point('s1', 'C'), 'straight')).rejects.toThrow('cancelled');
    const second = expect(driver.throwSwitch(point('s2', 'C'), 'turn')).rejects.toThrow('cancelled');
    await pass(10);
    await driver.stopAll();
    await Promise.all([first, second]);
    await pass(1000);
    expect(sent().at(-1)).toEqual([0, 0, 0, 30, 0, 0]);
  });

  it('does not let a speed that failed start the train later', async () => {
    hubs.failNext = true;
    await expect(driver.setSpeed(train('t', 'A'), 40)).rejects.toThrow('no answer');
    expect(sent()).toEqual([[0, 0, 0, 0, 0, 0]]);
  });

  it('ends a pulse whose start failed', async () => {
    hubs.failNext = true;
    await expect(driver.throwSwitch(point('s', 'A'), 'straight')).rejects.toThrow('no answer');
    expect(sent()).toEqual([[0, 0, 0, 0, 0, 0]]);
  });

  it('stops everything when a hub is lost, and gives it only its lights back', async () => {
    const faults = vi.fn();
    driver.onFault(faults);
    const light = lamp('l', 'C');
    driver.configure(config({ lights: [light] }));
    hubs.add('H2');
    await driver.setLight(light, true);
    await driver.setSpeed(train('t', 'A'), 40);
    await driver.setSpeed(train('u', 'A', {}, 'd2'), 50);
    hubs.sent = [];
    hubs.drop('H1');
    await pass(0);
    expect(faults.mock.calls).toEqual([[{ message: 'hub disconnected: JG_JMC-H1', stopAll: true }]]);
    expect(hubs.sent).toEqual([{ id: 'H2', percents: [0, 0, 0, 0, 0, 0] }]);
    await hubs.connect('H1', 6);
    await pass(0);
    expect(hubs.sent.at(-1)).toEqual({ id: 'H1', percents: [0, 0, 100, 0, 0, 0] });
  });

  it('reports a hub that cannot be stopped', async () => {
    const faults = vi.fn();
    driver.onFault(faults);
    hubs.failNext = true;
    await driver.stopAll();
    expect(faults.mock.calls).toEqual([[{ message: 'could not stop hub JG_JMC-H1: no answer from the hub' }]]);
  });

  it('follows a changed, moved and deleted light', async () => {
    driver.configure(config({ lights: [lamp('l', 'A')] }));
    await driver.setLight(lamp('l', 'A'), true);
    driver.configure(config({ lights: [lamp('l', 'A', 50)] }));
    driver.configure(config({ lights: [lamp('l', 'D', 50)] }));
    driver.configure(config());
    await pass(0);
    expect(sent()).toEqual([[100, 0, 0, 0, 0, 0], [50, 0, 0, 0, 0, 0], [0, 0, 0, 50, 0, 0], [0, 0, 0, 0, 0, 0]]);
  });

  const shared = 'd1: outputs A and B share one speed, so they cannot serve';
  it.each([
    [{ trains: [train('t', 'A'), train('u', 'B')] }, `${shared} two trains`],
    [{ trains: [train('t', 'A')], switches: [point('s', 'B')] }, `${shared} a train and a switch`],
    [{ trains: [train('t', 'A')], lights: [lamp('l', 'B')] }, `${shared} a train and a light`],
    [{ lights: [lamp('l', 'A')], switches: [point('s', 'B')] }, `${shared} a light and a switch`],
    [{ trains: [train('t', 'E'), train('u', 'E')] }, 'd1: output E cannot serve two trains'],
    [{ trains: [train('t', 'E'), train('u', 'F')], switches: [point('s', 'A')] }, null],
    [
      { devices: [{ ...device('d1', 'H1'), settings: { hubId: 'H1', outputs: '4' } }], trains: [train('t', 'F')] },
      'd1: this hub has no output F',
    ],
    [{ lights: [lamp('l', 'A'), lamp('m', 'A')] }, 'd1: output A is used by two lights'],
    [{ devices: [device('d1', 'H1'), device('d2', 'H1')] }, 'd2: this hub is already used by another device'],
    [{ trains: [train('t', 'A'), train('u', 'A', {}, 'd2')], switches: [point('s', 'C'), point('r', 'D')] }, null],
    [{ devices: [device('d1', ''), device('d2', '')] }, null],
  ])('checks what the outputs are used for', (part, message) => {
    expect(driver.check(config(part))).toBe(message);
  });
});
