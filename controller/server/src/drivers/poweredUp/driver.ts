import type { Position } from '../../controller.ts';
import type { Hubs, Port } from '../../hardware/hubs.ts';
import type { DeviceConfig, DeviceStatus, Driver, DriverConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { POWERED_UP_INFO } from './info.ts';

/** How long `stopAll` waits for the hubs; the limit is 1 s. */
const STOP_WAIT_MS = 900;

type Fault = { message: string; stopAll?: boolean };

/** Trains on Powered Up hubs (88009). */
export class PoweredUpDriver implements Driver {
  readonly info = POWERED_UP_INFO;
  #hubs: Hubs;
  #config: DriverConfig = { settings: {}, devices: [], trains: [], switches: [] };

  #faultCallbacks: ((fault: Fault) => void)[] = [];

  constructor(hubs: Hubs) {
    this.#hubs = hubs;
    hubs.onDisconnect((id) => {
      const name = this.#hubName(id);
      // The other trains must not run into the one that was lost.
      void this.stopAll();
      this.#fault({ message: `hub disconnected: ${name}`, stopAll: true });
    });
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
    const stops = this.#config.trains.map((train) => {
      const device = this.#config.devices.find((item) => item.id === train.deviceId);
      const hubId = String(device?.settings.hubId);
      return device && connected.has(hubId) ? this.#stop(train, hubId) : undefined;
    });
    await Promise.all(stops);
  }

  onChange(cb: () => void): void {
    this.#hubs.onChange(cb);
  }

  onPosition(_cb: (switchId: string, position: Position | null) => void): void {}

  onFault(cb: (fault: Fault) => void): void {
    this.#faultCallbacks.push(cb);
  }

  /** Stops one train; a failure or no answer in time is reported as a fault, not thrown. */
  async #stop(train: TrainConfig, hubId: string): Promise<void> {
    const name = this.#hubName(hubId);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('no answer')), STOP_WAIT_MS);
    });
    try {
      await Promise.race([this.setSpeed(train, 0), late]);
    } catch (error) {
      this.#fault({ message: `could not stop hub ${name}: ${(error as Error).message}` });
    } finally {
      clearTimeout(timer);
    }
  }

  #fault(fault: Fault): void {
    for (const cb of this.#faultCallbacks) cb(fault);
  }

  #hubName(id: string): string {
    return this.#hubs.list().find((hub) => hub.id === id)?.name ?? id;
  }

  #device(id: string): DeviceConfig {
    const device = this.#config.devices.find((item) => item.id === id);
    if (!device) throw new Error('unknown device');
    return device;
  }
}
