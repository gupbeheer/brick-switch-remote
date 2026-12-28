import { describe, expect, it } from 'vitest';
import type { Driver, DriverConfig } from './types.ts';

interface Subject {
  driver: Driver;
  config: DriverConfig;
  cleanup(): Promise<void>;
  /** Needed for a train driver: a change that moves `config.trains[0]` elsewhere. */
  move?: {
    changed: DriverConfig;
    /** Fails unless the last thing the old device or output was told is to stop. */
    expectOldStopped(): void;
  };
}

const STOP_LIMIT_MS = 1000;

/**
 * Test cases every driver must pass. `make` gives a new driver with its fakes; it is configured
 * with `config` (which needs at least one device) and started here, then closed and cleaned up.
 */
export function driverContract(name: string, make: () => Promise<Subject>): void {
  async function withDriver(test: (driver: Driver, config: DriverConfig) => Promise<void> | void): Promise<void> {
    const { driver, config, cleanup } = await make();
    try {
      driver.configure(config);
      await driver.start();
      try {
        await test(driver, config);
      } finally {
        await driver.close();
      }
    } finally {
      await cleanup();
    }
  }

  describe(`${name} driver contract`, () => {
    it('has train, switch and light fields only for its roles', () =>
      withDriver(({ info }) => {
        if (!info.roles.includes('train')) expect(info.trainFields).toEqual([]);
        if (!info.roles.includes('switch')) expect(info.switchFields).toEqual([]);
        if (!info.roles.includes('light')) expect(info.lightFields).toEqual([]);
      }));

    it('has sensor fields only for its role', () =>
      withDriver(({ info }) => {
        if (!info.roles.includes('sensor')) expect(info.sensorFields).toEqual([]);
      }));

    it('has configureSensors and onSensor with the sensor role', () =>
      withDriver((driver) => {
        if (!driver.info.roles.includes('sensor')) return;
        expect(driver.configureSensors).toBeTypeOf('function');
        expect(driver.onSensor).toBeTypeOf('function');
      }));

    it('rejects setLight without the light role', () =>
      withDriver(async (driver, config) => {
        if (driver.info.roles.includes('light')) return;
        const light = { id: 'l', name: 'l', deviceId: config.devices[0]!.id, settings: {}, follow: { kind: 'manual' as const } };
        await expect(driver.setLight(light, true)).rejects.toThrow('unknown role: light');
      }));

    it('refuses an unknown device action', () =>
      withDriver(async (driver, config) => {
        const device = config.devices[0];
        expect(device, 'the contract needs a configured device').toBeDefined();
        await expect(driver.deviceAction(device!.id, 'nope')).rejects.toThrow('unknown action');
      }));

    it('refuses an unknown driver action', () =>
      withDriver(async (driver) => {
        await expect(driver.driverAction('nope')).rejects.toThrow('unknown action');
      }));

    it(`settles stopAll within ${STOP_LIMIT_MS} ms`, () =>
      withDriver(async (driver) => {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<string>((resolve) => {
          timer = setTimeout(resolve, STOP_LIMIT_MS, 'late');
        });
        try {
          await expect(Promise.race([driver.stopAll().then(() => 'stopped'), late])).resolves.toBe('stopped');
        } finally {
          clearTimeout(timer);
        }
      }));

    it('stops the old motor when configure follows setSpeed at once', async () => {
      const { driver, config, cleanup, move } = await make();
      try {
        if (!driver.info.roles.includes('train')) return;
        expect(move, 'a train driver needs a move for the contract').toBeDefined();
        driver.configure(config);
        await driver.start();
        try {
          const train = config.trains[0]!;
          await driver.setSpeed(train, 50);
          const stopped = driver.setSpeed(train, 0);
          driver.configure(move!.changed);
          await stopped;
          move!.expectOldStopped();
        } finally {
          await driver.close();
        }
      } finally {
        await cleanup();
      }
    });

    it('closes', async () => {
      const { driver, config, cleanup } = await make();
      try {
        driver.configure(config);
        await driver.start();
        await expect(driver.close()).resolves.toBeUndefined();
      } finally {
        await cleanup();
      }
    });
  });
}
