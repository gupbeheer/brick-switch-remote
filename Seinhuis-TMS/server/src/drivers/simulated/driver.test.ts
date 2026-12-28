import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLASS_SPEEDS } from '../../layout/geometry.ts';
import { driverContract } from '../contract.ts';
import { DRIVER_INFOS, driverInfos } from '../index.ts';
import type { DriverConfig, LightConfig, SensorConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { SimulatedDriver } from './driver.ts';
import { SIMULATED_INFO } from './info.ts';

const device = (id: string) => ({ id, name: id, driver: 'simulated', settings: {} });

const train = (deviceId: string): TrainConfig => ({
  id: 't',
  name: 't',
  deviceId,
  settings: {},
  classSpeeds: DEFAULT_CLASS_SPEEDS,
  timings: [],
  timingsStale: false,
});

const point: SwitchConfig = { id: 's', name: 's', deviceId: 'd1', settings: {} };
const lamp: LightConfig = { id: 'l', name: 'l', deviceId: 'd1', settings: {}, follow: { kind: 'manual' } };

const config = (part: Partial<DriverConfig> = {}): DriverConfig => ({
  settings: {},
  devices: [device('d1')],
  trains: [],
  switches: [],
  lights: [],
  sensors: [],
  ...part,
});

driverContract('simulated', async () => {
  const driver = new SimulatedDriver();
  // There is no hardware to look at, so the commands given to the driver are the record.
  const setSpeed = vi.spyOn(driver, 'setSpeed');
  const old = train('d1');
  return {
    driver,
    config: config({ trains: [old] }),
    cleanup: async () => {},
    move: {
      changed: config({ devices: [device('d2')], trains: [train('d2')] }),
      expectOldStopped: () => expect(setSpeed.mock.calls.at(-1)).toEqual([old, 0]),
    },
  };
});

const sensor = (id: string, broken: boolean): SensorConfig => ({ id, name: id, deviceId: 'd1', settings: { broken } });

it('sends no hit for a broken sensor', () => {
  const driver = new SimulatedDriver();
  const hits: string[] = [];
  driver.onSensor((id) => hits.push(id));
  driver.configureSensors([sensor('g1', true), sensor('g2', false)]);
  driver.hit('g1');
  driver.hit('g2');
  driver.hit('nope');
  expect(hits).toEqual(['g2']);
});

describe('SimulatedDriver', () => {
  const started = async () => {
    const driver = new SimulatedDriver();
    driver.configure(config({ devices: [device('d1'), device('d2')], switches: [point], lights: [lamp] }));
    await driver.start();
    return driver;
  };

  it('has every device online right after start', async () => {
    const driver = await started();
    const online = { ready: true, status: 'online' };
    expect(driver.status()).toEqual({ devices: { d1: online, d2: online }, found: [] });
  });

  it('reports a change after configure, once the caller is done', async () => {
    const driver = new SimulatedDriver();
    const changed = vi.fn();
    driver.onChange(changed);
    driver.configure(config());
    expect(changed).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('throws a switch and reports its position', async () => {
    const driver = await started();
    const positioned = vi.fn();
    driver.onPosition(positioned);
    const thrown = driver.throwSwitch(point, 'turn');
    expect(positioned).not.toHaveBeenCalled();
    await thrown;
    expect(positioned.mock.calls).toEqual([['s', 'turn']]);
  });

  it('drives trains and switches lights at once', async () => {
    const driver = await started();
    await expect(driver.setSpeed(train('d1'), -100)).resolves.toBeUndefined();
    await expect(driver.setLight(lamp, true)).resolves.toBeUndefined();
  });
});

describe('driverInfos', () => {
  it('offers only the Simulated driver in test mode', () => {
    expect(driverInfos(true)).toEqual([SIMULATED_INFO]);
  });

  it('does not offer the Simulated driver otherwise', () => {
    expect(driverInfos(false)).toEqual(DRIVER_INFOS);
    expect(driverInfos(false).map((info) => info.id)).not.toContain('simulated');
  });
});
