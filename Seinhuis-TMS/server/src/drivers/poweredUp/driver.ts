import type { Position } from '../../controller.ts';
import type { Hubs, Port } from '../../hardware/hubs.ts';
import type { DeviceConfig, DeviceStatus, Driver, DriverConfig, LightConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { POWERED_UP_INFO } from './info.ts';

/** How long `stopAll` waits for the hubs; the limit is 1 s. */
const STOP_WAIT_MS = 900;
/** Longer after a connect, when the motors still have to show up. */
const CONNECT_STOP_WAIT_MS = 3000;

type Fault = { message: string; stopAll?: boolean };

/** Trains on Powered Up hubs (88009). */
export class PoweredUpDriver implements Driver {
  readonly info = POWERED_UP_INFO;
  #hubs: Hubs;
  #config: DriverConfig = { settings: {}, devices: [], trains: [], switches: [], lights: [], sensors: [] };

  #closed = false;
  /** Hubs whose last automatic connect failed: reported once, not at every try. */
  #failed = new Set<string>();
  #faultCallbacks: ((fault: Fault) => void)[] = [];

  constructor(hubs: Hubs) {
    this.#hubs = hubs;
    hubs.onFound((id) => void this.#found(id));
    hubs.onDisconnect((id) => {
      const name = this.#hubName(id);
      // The other trains must not run into the one that was lost.
      void this.stopAll();
      this.#fault({ message: `hub disconnected: ${name}`, stopAll: true });
    });
  }

  async start(): Promise<void> {}

  async close(): Promise<void> {
    this.#closed = true;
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
    await this.#connect(String(this.#device(deviceId).settings.hubId));
  }

  /** A hub waits only a while for a connection and then switches itself off, so one of a device is connected at once. */
  async #found(hubId: string): Promise<void> {
    if (this.#closed || !this.#config.devices.some((device) => device.settings.hubId === hubId)) return;
    // Now, as a connect that times out makes the hub unknown.
    const name = this.#hubName(hubId);
    try {
      await this.#connect(hubId);
    } catch (error) {
      if (this.#failed.has(hubId)) return;
      this.#failed.add(hubId);
      this.#fault({ message: `could not connect hub ${name}: ${(error as Error).message}` });
    }
  }

  async #connect(hubId: string): Promise<void> {
    const connected = this.#connected().has(hubId);
    await this.#hubs.connect(hubId);
    this.#failed.delete(hubId);
    if (connected) return;
    // A motor may still run at the power it had when the link was lost. Nothing is awaited
    // between the connect and these stops, so no other command gets in first.
    await this.#stopTrains(new Set([hubId]), CONNECT_STOP_WAIT_MS);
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

  async setLight(_light: LightConfig, _on: boolean): Promise<void> {
    throw new Error('unknown role: light');
  }

  async stopAll(): Promise<void> {
    await this.#stopTrains(this.#connected(), STOP_WAIT_MS);
  }

  onChange(cb: () => void): void {
    this.#hubs.onChange(cb);
  }

  onPosition(_cb: (switchId: string, position: Position | null) => void): void {}

  onFault(cb: (fault: Fault) => void): void {
    this.#faultCallbacks.push(cb);
  }

  #connected(): Set<string> {
    return new Set(this.#hubs.list().filter((hub) => hub.connected).map((hub) => hub.id));
  }

  /** Stops the trains on the given hubs. */
  async #stopTrains(hubIds: Set<string>, waitMs: number): Promise<void> {
    // All at once: a slow hub must not delay the others.
    const stops = this.#config.trains.map((train) => {
      const device = this.#config.devices.find((item) => item.id === train.deviceId);
      const hubId = String(device?.settings.hubId);
      return device && hubIds.has(hubId) ? this.#stop(train, hubId, waitMs) : undefined;
    });
    await Promise.all(stops);
  }

  /** Stops one train; a failure or no answer in time is reported as a fault, not thrown. */
  async #stop(train: TrainConfig, hubId: string, waitMs: number): Promise<void> {
    const name = this.#hubName(hubId);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('no answer')), waitMs);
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
