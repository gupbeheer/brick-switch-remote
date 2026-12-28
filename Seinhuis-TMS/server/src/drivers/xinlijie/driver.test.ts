// What this driver shares with the A Series is tested in aseries/driver.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAdvertiser } from '../../hardware/advertiser.ts';
import * as aSeries from '../../hardware/aSeries.ts';
import { PacketQueue } from '../../hardware/packetQueue.ts';
import { SharedRadio } from '../../hardware/sharedRadio.ts';
import { PAIRING, STOP, packet } from '../../hardware/xinlijie.ts';
import { DEFAULT_CLASS_SPEEDS } from '../../layout/geometry.ts';
import { ASeriesDriver } from '../aseries/driver.ts';
import { driverContract } from '../contract.ts';
import type { Driver, DriverConfig, LightConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { XinlijieDriver } from './driver.ts';

const train = (id: string, output: string, deviceId = 'b1'): TrainConfig => ({
  id, name: id, deviceId, settings: { output, reverse: false },
  classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
});
const point = (output: string, ms = 50): SwitchConfig => ({
  id: 's', name: 's', deviceId: 'b1', settings: { output, power: 60, ms, straightIsForward: true },
});
const lamp = (output: string): LightConfig => ({
  id: 'l', name: 'l', deviceId: 'b1', settings: { output, power: 100 }, follow: { kind: 'manual' },
});
const config = (part: Partial<DriverConfig> = {}): DriverConfig => ({
  settings: {},
  devices: [{ id: 'b1', name: 'b1', driver: 'xinlijie', settings: {} }],
  trains: [], switches: [], lights: [], sensors: [],
  ...part,
});

driverContract('xinlijie', async () => {
  const advertiser = new FakeAdvertiser();
  return {
    driver: new XinlijieDriver(new PacketQueue(advertiser)),
    config: config({ trains: [train('t', 'A')] }),
    cleanup: async () => {},
    move: {
      changed: config({ trains: [train('t', 'D')] }),
      expectOldStopped: () => expect(advertiser.sent.at(-1)!.uuids).toEqual(STOP),
    },
  };
});

describe('XinlijieDriver', () => {
  let advertiser: FakeAdvertiser;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    advertiser = new FakeAdvertiser();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const sent = () => advertiser.sent.map((s) => s.uuids);

  async function pair(driver: Driver): Promise<void> {
    const done = driver.deviceAction('b1', 'pair');
    await vi.advanceTimersByTimeAsync(3700);
    await done;
  }

  it('pairs, and a pulse on D leaves a train on C and a light on B alone', async () => {
    const driver = new XinlijieDriver(new PacketQueue(advertiser));
    const light = lamp('B');
    driver.configure(config({ lights: [light] }));
    await pair(driver);
    expect(sent()).toEqual([PAIRING, STOP]);
    await driver.setLight(light, true);
    await driver.setSpeed(train('t', 'C'), 40);
    advertiser.sent = [];
    const done = driver.throwSwitch(point('D'), 'turn');
    await vi.advanceTimersByTimeAsync(50);
    await done;
    expect(sent()).toEqual([packet(0, 100, 40, -60), packet(0, 100, 40, 0)]);
  });

  it('names the box and output in a problem', () => {
    const driver = new XinlijieDriver(new PacketQueue(advertiser));
    expect(driver.check(config({ trains: [train('t', 'D')], switches: [point('D')] }))).toBe(
      'Xinlijie output D is used by a train and a switch',
    );
  });

  describe('next to an A Series box', () => {
    let xinlijie: XinlijieDriver;
    let aseries: ASeriesDriver;

    beforeEach(() => {
      const radio = new SharedRadio(advertiser);
      aseries = new ASeriesDriver(new PacketQueue(radio.port()));
      xinlijie = new XinlijieDriver(new PacketQueue(radio.port()));
      aseries.configure(config());
      xinlijie.configure(config());
    });

    it('keeps sending the pairing packet while the other box is paired', async () => {
      await pair(aseries);
      advertiser.sent = [];
      await pair(xinlijie);
      const pairing = sent().filter((uuids) => uuids!.join() === PAIRING.join());
      expect(pairing.length).toBeGreaterThan(10);
    });

    it('keeps both boxes informed, and stops both', async () => {
      await pair(aseries);
      await pair(xinlijie);
      await vi.advanceTimersByTimeAsync(200);
      const speeds = Promise.all([aseries.setSpeed(train('t', 'A'), 50), xinlijie.setSpeed(train('u', 'C'), 50)]);
      await vi.advanceTimersByTimeAsync(200);
      await speeds;
      advertiser.sent = [];
      await vi.advanceTimersByTimeAsync(400);
      expect(sent()).toEqual(expect.arrayContaining([aSeries.packet(50, 0), packet(0, 0, 50, 0)]));
      advertiser.sent = [];
      const stopping = Promise.all([aseries.stopAll(), xinlijie.stopAll()]);
      await vi.advanceTimersByTimeAsync(200);
      await stopping;
      await vi.advanceTimersByTimeAsync(1000);
      // From the stop on, neither box hears its old speed again.
      const heard = new Set(sent().map((uuids) => uuids!.join()));
      expect(heard).toEqual(new Set([aSeries.STOP.join(), STOP.join()]));
    });

    it('stays off the air while only the A Series box is used', async () => {
      await pair(aseries);
      advertiser.sent = [];
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent()).toEqual([]);
    });
  });
});
