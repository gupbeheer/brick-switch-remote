import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHubs } from '../../hardware/hubs.ts';
import { DEFAULT_CLASS_SPEEDS } from '../../layout/geometry.ts';
import { driverContract } from '../contract.ts';
import type { DriverConfig, TrainConfig } from '../types.ts';
import { PoweredUpDriver } from './driver.ts';

const train: TrainConfig = {
  id: 't1', name: 'Red', deviceId: 'hub-1', settings: { port: 'B' },
  classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
};

function config(): DriverConfig {
  return {
    settings: {},
    devices: [{ id: 'hub-1', name: 'Hub one', driver: 'poweredUp', settings: { hubId: 'AA' } }],
    trains: [train],
    switches: [],
    lights: [],
    sensors: [],
  };
}

driverContract('poweredUp', async () => {
  const hubs = new FakeHubs();
  hubs.add({ id: 'AA', name: 'Train hub', connected: true, battery: 80 });
  hubs.add({ id: 'CC', name: 'Other hub', connected: true, battery: 80 });
  const changed = config();
  changed.devices[0]!.settings = { hubId: 'CC' };
  changed.trains = [{ ...train, settings: { port: 'A' } }];
  return {
    driver: new PoweredUpDriver(hubs),
    config: config(),
    cleanup: async () => {},
    move: { changed, expectOldStopped: () => expect([...hubs.power]).toEqual([['AA/B', 0]]) },
  };
});

describe('PoweredUpDriver', () => {
  let hubs: FakeHubs;
  let driver: PoweredUpDriver;

  beforeEach(async () => {
    hubs = new FakeHubs();
    driver = new PoweredUpDriver(hubs);
    driver.configure(config());
    await driver.start();
  });

  const addHub = (id: string, connected = false) => hubs.add({ id, name: `Hub ${id}`, connected, battery: 80 });

  it('scans and lists the hubs found', async () => {
    const scan = vi.spyOn(hubs, 'scan');
    await driver.driverAction('scan');
    expect(scan).toHaveBeenCalled();
    addHub('AA');
    addHub('BB');
    expect(driver.status().found).toEqual([
      { id: 'AA', name: 'Hub AA' },
      { id: 'BB', name: 'Hub BB' },
    ]);
  });

  it('connects a device to its hub', async () => {
    expect(driver.status().devices['hub-1']).toEqual({ ready: false, status: 'disconnected', battery: null });
    addHub('AA');
    expect(driver.status().devices['hub-1']).toEqual({ ready: false, status: 'disconnected', battery: null });
    await driver.deviceAction('hub-1', 'connect');
    expect(driver.status().devices['hub-1']).toEqual({ ready: true, status: 'connected', battery: 80 });
  });

  describe('when a hub (re)connects', () => {
    beforeEach(() => {
      driver.configure({
        ...config(),
        trains: [train, { ...train, id: 't2', settings: { port: 'A' } }],
      });
      addHub('AA');
    });

    it('sends 0 to its train ports before anything else', async () => {
      const power = vi.spyOn(hubs, 'setPower');
      await driver.deviceAction('hub-1', 'connect');
      await driver.setSpeed(train, 40);
      expect(power.mock.calls).toEqual([['AA', 'B', 0], ['AA', 'A', 0], ['AA', 'B', 40]]);
      hubs.drop('AA');
      power.mockClear();
      await driver.deviceAction('hub-1', 'connect');
      expect(power.mock.calls).toEqual([['AA', 'B', 0], ['AA', 'A', 0]]);
    });

    it('leaves a hub that was already connected alone', async () => {
      await driver.deviceAction('hub-1', 'connect');
      await driver.setSpeed(train, 40);
      await driver.deviceAction('hub-1', 'connect');
      expect(hubs.power.get('AA/B')).toBe(40);
    });

    it('reports a port that cannot be stopped', async () => {
      const faults = vi.fn();
      driver.onFault(faults);
      vi.spyOn(hubs, 'setPower').mockImplementation((_id, port) =>
        port === 'A' ? Promise.reject(new Error('no motor on port A')) : Promise.resolve(),
      );
      await driver.deviceAction('hub-1', 'connect');
      expect(faults.mock.calls).toEqual([[{ message: 'could not stop hub Hub AA: no motor on port A' }]]);
    });
  });

  describe('when the scan finds a hub', () => {
    const faults = vi.fn();
    beforeEach(() => {
      faults.mockReset();
      driver.onFault(faults);
    });
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('connects the hub of a device, and stops its trains first', async () => {
      addHub('AA');
      hubs.find('AA');
      await settled();
      expect(driver.status().devices['hub-1']?.status).toBe('connected');
      expect([...hubs.power]).toEqual([['AA/B', 0]]);
      expect(faults).not.toHaveBeenCalled();
    });

    it('leaves a hub without a device alone', async () => {
      addHub('BB');
      hubs.find('BB');
      await settled();
      expect(hubs.list()[0]?.connected).toBe(false);
    });

    it('connects nothing after it was closed', async () => {
      addHub('AA');
      await driver.close();
      hubs.find('AA');
      await settled();
      expect(hubs.list()[0]?.connected).toBe(false);
    });

    it('reports a failed connect once, tries again each time, and reports anew after a success', async () => {
      addHub('AA');
      const connect = vi.spyOn(hubs, 'connect').mockRejectedValue(new Error('connect timed out'));
      for (let i = 0; i < 2; i++) {
        hubs.find('AA');
        await settled();
      }
      expect(connect).toHaveBeenCalledTimes(2);
      expect(faults.mock.calls).toEqual([[{ message: 'could not connect hub Hub AA: connect timed out' }]]);
      connect.mockRestore();
      hubs.find('AA');
      await settled();
      hubs.drop('AA');
      faults.mockClear();
      vi.spyOn(hubs, 'connect').mockRejectedValue(new Error('connect timed out'));
      hubs.find('AA');
      await settled();
      expect(faults).toHaveBeenCalledTimes(1);
    });
  });

  it('sets the power of the train port', async () => {
    addHub('AA', true);
    await driver.setSpeed(train, 40);
    expect([...hubs.power]).toEqual([['AA/B', 40]]);
  });

  it('refuses to throw a switch', async () => {
    const item = { id: 's1', name: 'S', deviceId: 'hub-1', settings: {} };
    await expect(driver.throwSwitch(item, 'turn')).rejects.toThrow('no switches');
  });

  describe('stopAll', () => {
    beforeEach(() => {
      driver.configure({
        ...config(),
        devices: ['AA', 'BB', 'CC'].map((hubId) => ({
          id: `d-${hubId}`,
          name: hubId,
          driver: 'poweredUp',
          settings: { hubId },
        })),
        trains: ['AA', 'BB', 'CC'].map((hubId) => ({ ...train, id: hubId, deviceId: `d-${hubId}` })),
      });
    });

    it('stops the train ports of every connected hub', async () => {
      addHub('AA', true);
      addHub('BB', true);
      addHub('CC');
      await driver.stopAll();
      expect([...hubs.power]).toEqual([
        ['AA/B', 0],
        ['BB/B', 0],
      ]);
    });

    it('is not held up by a hub that never answers or fails', async () => {
      for (const id of ['AA', 'BB', 'CC']) addHub(id, true);
      const real = hubs.setPower.bind(hubs);
      vi.spyOn(hubs, 'setPower').mockImplementation((id, port, percent) => {
        if (id === 'AA') return new Promise<void>(() => {});
        if (id === 'BB') return Promise.reject(new Error('radio gone'));
        return real(id, port, percent);
      });
      vi.useFakeTimers();
      try {
        const done = vi.fn();
        void driver.stopAll().then(done);
        // The others are told at once, not after the silent one.
        expect(hubs.power.get('CC/B')).toBe(0);
        await vi.advanceTimersByTimeAsync(1000);
        expect(done).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('faults', () => {
    const faults = vi.fn();

    beforeEach(() => {
      faults.mockReset();
      driver.onFault(faults);
      driver.configure({
        ...config(),
        devices: ['AA', 'BB'].map((hubId) => ({
          id: `d-${hubId}`,
          name: hubId,
          driver: 'poweredUp',
          settings: { hubId },
        })),
        trains: ['AA', 'BB'].map((hubId) => ({ ...train, id: hubId, deviceId: `d-${hubId}` })),
      });
      addHub('AA', true);
      addHub('BB', true);
    });

    it('stops its trains and asks to stop everything when a hub disconnects', () => {
      hubs.power.set('BB/B', 60);
      hubs.drop('AA');
      expect(hubs.power.get('BB/B')).toBe(0);
      expect(faults.mock.calls).toEqual([[{ message: 'hub disconnected: Hub AA', stopAll: true }]]);
    });

    it('reports a hub that fails or does not answer the stop, by name', async () => {
      vi.spyOn(hubs, 'setPower').mockImplementation((id) =>
        id === 'AA' ? new Promise<void>(() => {}) : Promise.reject(new Error('radio gone')),
      );
      vi.useFakeTimers();
      try {
        const done = vi.fn();
        void driver.stopAll().then(done);
        await vi.advanceTimersByTimeAsync(1000);
        expect(done).toHaveBeenCalled();
        expect(faults.mock.calls).toEqual([
          [{ message: 'could not stop hub Hub BB: radio gone' }],
          [{ message: 'could not stop hub Hub AA: no answer' }],
        ]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('skips a train without a device and still stops the others', async () => {
    addHub('AA', true);
    driver.configure({ ...config(), trains: [{ ...train, id: 't0', deviceId: 'gone' }, train] });
    await expect(driver.stopAll()).resolves.toBeUndefined();
    expect([...hubs.power]).toEqual([['AA/B', 0]]);
  });

  it('reports a hub disconnect as a change', () => {
    addHub('AA', true);
    const changed = vi.fn();
    driver.onChange(changed);
    hubs.drop('AA');
    expect(changed).toHaveBeenCalled();
    expect(driver.status().devices['hub-1']?.ready).toBe(false);
  });
});
