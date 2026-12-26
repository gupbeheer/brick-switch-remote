import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHubs } from '../../hardware/hubs.ts';
import { driverContract } from '../contract.ts';
import type { DriverConfig, TrainConfig } from '../types.ts';
import { PoweredUpDriver } from './driver.ts';

const train: TrainConfig = { id: 't1', name: 'Red', deviceId: 'hub-1', settings: { port: 'B' } };

function config(): DriverConfig {
  return {
    settings: {},
    devices: [{ id: 'hub-1', name: 'Hub one', driver: 'poweredUp', settings: { hubId: 'AA' } }],
    trains: [train],
    switches: [],
  };
}

driverContract('poweredUp', async () => {
  const hubs = new FakeHubs();
  hubs.add({ id: 'AA', name: 'Train hub', connected: true, battery: 80 });
  return { driver: new PoweredUpDriver(hubs), config: config(), cleanup: async () => {} };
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
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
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
        expect(log).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
        log.mockRestore();
      }
    });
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
