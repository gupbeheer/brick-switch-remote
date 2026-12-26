import type { Position } from '../../controller.ts';
import type { Hubs, Port } from '../../hardware/hubs.ts';
import type { DeviceConfig, DeviceStatus, Driver, DriverConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { POWERED_UP_INFO } from './info.ts';

/** How long `stopAll` waits for the hubs; the limit is 1 s. */
const STOP_WAIT_MS = 900;

/** Trains on Powered Up hubs (88009). */
export class PoweredUpDriver implements Driver {
  readonly info = POWERED_UP_INFO;
  #hubs: Hubs;
  #config: DriverConfig = { settings: {}, devices: [], trains: [], switches: [] };

  constructor(hubs: Hubs) {
    this.#hubs = hubs;
  }

  async start(): Promise<void> {}

  async close(): Promise<void> {
    this.#hubs.stopScan();
  }

  check(): string | null {
    return null;
  }

  configure(config: DriverConfig): void {
    this.#config = config;
  }

  status(): { devices: Record<string, DeviceStatus>; found: { id: string; name: string }[] } {
    const hubs = this.#hubs.list();
    const devices = this.#config.devices.map((device): [string, DeviceStatus] => {
      const hub = hubs.find(({ id }) => id === device.settings.hubId);
      const ready = hub?.connected ?? false;
      return [device.id, { ready, status: ready ? 'connected' : 'disconnected', battery: ready ? (hub?.battery ?? null) : null }];
    });
    return { devices: Object.fromEntries(devices), found: hubs.map(({ id, name }) => ({ id, name })) };
  }

  async deviceAction(deviceId: string, action: string): Promise<void> {
    if (action !== 'connect') throw new Error(`unknown action: ${action}`);
    await this.#hubs.connect(String(this.#device(deviceId).settings.hubId));
  }

  async driverAction(action: string): Promise<void> {
    if (action !== 'scan') throw new Error(`unknown action: ${action}`);
    this.#hubs.scan();
  }

  async setSpeed(train: TrainConfig, percent: number): Promise<void> {
    const { hubId } = this.#device(train.deviceId).settings;
    await this.#hubs.setPower(String(hubId), train.settings.port as Port, percent);
  }

  async throwSwitch(_item: SwitchConfig, _position: Position): Promise<void> {
    throw new Error('Powered Up has no switches');
  }

  async stopAll(): Promise<void> {
    const connected = new Set(this.#hubs.list().filter((hub) => hub.connected).map((hub) => hub.id));
    // All at once: a slow hub must not delay the others.
    const stops = this.#config.trains
      .filter((train) => connected.has(String(this.#device(train.deviceId).settings.hubId)))
      .map((train) =>
        this.setSpeed(train, 0).catch((error: unknown) => console.error(`Could not stop ${train.name}`, error)),
      );
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.error('A Powered Up hub did not answer the stop in time');
        resolve();
      }, STOP_WAIT_MS);
    });
    await Promise.race([Promise.all(stops), late]);
    clearTimeout(timer);
  }

  onChange(cb: () => void): void {
    this.#hubs.onChange(cb);
  }

  onPosition(_cb: (switchId: string, position: Position | null) => void): void {}

  #device(id: string): DeviceConfig {
    const device = this.#config.devices.find((item) => item.id === id);
    if (!device) throw new Error('unknown device');
    return device;
  }
}
