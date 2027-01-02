import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASeriesDriver } from '../drivers/aseries/driver.ts';
import { JmcDriver } from '../drivers/jmc/driver.ts';
import { FakeAdvertiser } from './advertiser.ts';
import { PoweredUpHubs } from './hubs.ts';
import { FakeJmcHubs } from './jmcHubs.ts';
import { PacketQueue } from './packetQueue.ts';
import { ScanPause } from './scanPause.ts';

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const hold = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('ScanPause', () => {
  let pause: ScanPause;
  let states: boolean[];

  beforeEach(() => {
    vi.useFakeTimers();
    pause = new ScanPause();
    states = [];
    pause.onChange((paused) => states.push(paused));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pauses before the pulse starts and resumes half a second after it', async () => {
    let before: boolean[] = [];
    const done = pause.during(async () => {
      before = [...states];
      await hold(100)();
    });
    expect(before).toEqual([true]);
    await pass(100);
    await done;
    await pass(499);
    expect(states).toEqual([true]);
    await pass(1);
    expect(states).toEqual([true, false]);
  });

  it('stays paused until the last of several pulses', async () => {
    void pause.during(hold(100));
    void pause.during(hold(300));
    await pass(700);
    // Within the half second after the last one.
    void pause.during(hold(100));
    await pass(599);
    expect(states).toEqual([true]);
    await pass(1);
    expect(states).toEqual([true, false]);
  });

  it('resumes after a failed pulse, and passes the failure on', async () => {
    await expect(pause.during(async () => { throw new Error('cancelled'); })).rejects.toThrow('cancelled');
    await pass(500);
    expect(states).toEqual([true, false]);
  });

  it('pauses for a switch on a broadcast box, not for pairing it or for a train', async () => {
    const driver = new ASeriesDriver(new PacketQueue(new FakeAdvertiser()), pause);
    const device = { id: 'b1', name: 'b1', driver: 'aseries', settings: {} };
    driver.configure({ settings: {}, devices: [device], trains: [], switches: [], lights: [], sensors: [] });
    const item = { id: 's', name: 's', deviceId: 'b1', settings: { output: 'A', power: 60, ms: 50, straightIsForward: true } };
    await expect(driver.throwSwitch(item, 'turn')).rejects.toThrow('box not paired');
    const pairing = driver.deviceAction('b1', 'pair');
    await pass(5000);
    await pairing;
    expect(states).toEqual([]);
    const done = driver.throwSwitch(item, 'turn');
    expect(states).toEqual([true]);
    await pass(600);
    await done;
    expect(states).toEqual([true, false]);
  });

  it('pauses for a switch on an XP Block hub', async () => {
    const hubs = new FakeJmcHubs();
    hubs.add('H1');
    const driver = new JmcDriver(hubs, pause);
    const device = { id: 'd1', name: 'd1', driver: 'jmc', settings: { hubId: 'H1', outputs: '6' } };
    driver.configure({ settings: {}, devices: [device], trains: [], switches: [], lights: [], sensors: [] });
    const item = { id: 's', name: 's', deviceId: 'd1', settings: { output: 'A', power: 60, ms: 50, straightIsForward: true } };
    const done = driver.throwSwitch(item, 'turn');
    expect(states).toEqual([true]);
    await pass(600);
    await done;
    expect(states).toEqual([true, false]);
  });

  it('has the scan stopped before the pulse is on the air', async () => {
    const order: string[] = [];
    const poweredUp = Object.assign(new EventEmitter(), {
      scan: async () => void order.push('scan'),
      stop: () => void order.push('stop'),
    });
    const hubs = new PoweredUpHubs(poweredUp);
    pause.onChange((paused) => hubs.pauseScan(paused));
    hubs.scan();
    const queue = new PacketQueue({ advertise: async () => void order.push('packet') });
    await pass(0);
    void pause.during(() => queue.run([{ uuids: ['x'], ms: 50 }], ['y']));
    await pass(1000);
    expect(order).toEqual(['scan', 'stop', 'packet', 'packet', 'scan']);
  });
});
