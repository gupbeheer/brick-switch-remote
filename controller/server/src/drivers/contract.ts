import { describe, expect, it } from 'vitest';
import type { Driver, DriverConfig } from './types.ts';

interface Subject {
  driver: Driver;
  config: DriverConfig;
  cleanup(): Promise<void>;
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
    it('has train and switch fields only for its roles', () =>
      withDriver(({ info }) => {
        if (!info.roles.includes('train')) expect(info.trainFields).toEqual([]);
        if (!info.roles.includes('switch')) expect(info.switchFields).toEqual([]);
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
