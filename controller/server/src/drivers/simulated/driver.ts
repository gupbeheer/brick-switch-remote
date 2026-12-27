import type { Position } from '../../controller.ts';
import type { DeviceStatus, Driver, DriverConfig, LightConfig, SensorConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { SIMULATED_INFO } from './info.ts';

/** No hardware: every device is online, and every command is done at once. */
export class SimulatedDriver implements Driver {
  readonly info = SIMULATED_INFO;
  #config: DriverConfig = { settings: {}, devices: [], trains: [], switches: [], lights: [], sensors: [] };
  #changed: () => void = () => {};
  #positioned: (switchId: string, position: Position | null) => void = () => {};
  #sensors: SensorConfig[] = [];
  #sensed: (sensorId: string) => void = () => {};

  async start(): Promise<void> {}

  async close(): Promise<void> {}

  check(): string | null {
    return null;
  }

  configure(config: DriverConfig): void {
    this.#config = config;
    // Later, so that whoever is configuring is done with the change first.
    queueMicrotask(() => this.#changed());
  }

  status(): { devices: Record<string, DeviceStatus>; found: { id: string; name: string }[] } {
    const devices = this.#config.devices.map((device): [string, DeviceStatus] => [device.id, { ready: true, status: 'online' }]);
    return { devices: Object.fromEntries(devices), found: [] };
  }

  async deviceAction(_deviceId: string, action: string): Promise<void> {
    throw new Error(`unknown action: ${action}`);
  }

  async driverAction(action: string): Promise<void> {
    throw new Error(`unknown action: ${action}`);
  }

  async setSpeed(_train: TrainConfig, _percent: number): Promise<void> {}

  async throwSwitch(item: SwitchConfig, position: Position): Promise<void> {
    await Promise.resolve();
    this.#positioned(item.id, position);
  }

  async setLight(_light: LightConfig, _on: boolean): Promise<void> {}

  configureSensors(sensors: SensorConfig[]): void {
    this.#sensors = sensors;
  }

  onSensor(cb: (sensorId: string) => void): void {
    this.#sensed = cb;
  }

  /** A train passes this sensor, unless it is marked broken. */
  hit(sensorId: string): void {
    const sensor = this.#sensors.find((item) => item.id === sensorId);
    if (sensor && sensor.settings.broken !== true) this.#sensed(sensorId);
  }

  async stopAll(): Promise<void> {}

  onChange(cb: () => void): void {
    this.#changed = cb;
  }

  onPosition(cb: (switchId: string, position: Position | null) => void): void {
    this.#positioned = cb;
  }
}
