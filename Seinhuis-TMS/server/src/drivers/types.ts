import type { Position } from '../controller.ts';
import type { SpeedClass } from '../layout/geometry.ts';

export type Role = 'train' | 'switch' | 'light' | 'sensor';

/** `tuning` marks a field that does not change wiring: a switch keeps its known position. */
export type Field = { tuning?: boolean } & (
  | { key: string; type: 'number'; min: number; max: number; step?: number; unit?: string; default: number }
  | { key: string; type: 'boolean'; default: boolean }
  | { key: string; type: 'choice'; options: string[]; default: string }
  | { key: string; type: 'text'; pattern: string; maxLength: number; default: string; secret?: boolean }
  | { key: string; type: 'found'; default: '' } // one of the driver's found items (e.g. a scanned hub)
);

export type Settings = Record<string, number | boolean | string>;

export interface DriverInfo {
  id: string; // 'poweredUp' | 'jmc' | 'aseries' | 'xinlijie' | 'mqtt'
  roles: Role[];
  driverFields: Field[]; // once per driver, e.g. the MQTT board password
  deviceFields: Field[];
  trainFields: Field[]; // empty when 'train' is not in roles
  switchFields: Field[];
  lightFields: Field[]; // empty when 'light' is not in roles
  sensorFields: Field[]; // empty when 'sensor' is not in roles; see `sensorFieldsOf`
  deviceActions: string[]; // e.g. ['pair'], ['connect']
  /** The statuses a device action is offered in; an action that is not listed is offered in all. */
  actionWhen?: Record<string, string[]>;
  driverActions: string[]; // e.g. ['scan']
  /** Every `DeviceStatus.status` the driver reports; each needs a label. */
  statuses?: string[];
}

export interface DeviceStatus {
  ready: boolean; // commands can be sent now
  status: string; // i18n key part: 'paired' | 'notPaired' | 'connected' | 'disconnected' | 'online' | 'offline'
  battery?: number | null;
}

export interface DeviceConfig {
  id: string;
  name: string;
  driver: string;
  settings: Settings;
}

/** Percent per speed class of a block, 1..100. */
export type ClassSpeeds = Record<SpeedClass, number>;

/**
 * A measured time. `from` and `to` are port keys "x,y,point": the way into a block and the way out
 * of it (`block`), the way in up to the stop point (`stop`), or a stop point to the way out (`start`).
 */
export interface Timing {
  blockId: string;
  kind: 'block' | 'stop' | 'start';
  from: string;
  to: string | null; // null only for `stop`
  ms: number;
  /** Worked out from the drawing in test mode, not measured; a new estimate replaces it. */
  estimated?: true;
}

/** Which time of a train: there is one per key. */
export type TimingKey = Pick<Timing, 'blockId' | 'kind' | 'from' | 'to'>;

export interface TrainConfig {
  id: string;
  name: string;
  deviceId: string;
  settings: Settings;
  classSpeeds: ClassSpeeds;
  timings: Timing[];
  timingsStale: boolean; // the class speeds changed since the timings were measured
}

export type Step =
  | { kind: 'driveTo'; blockId: string }
  | { kind: 'wait'; seconds: number }
  | { kind: 'reverse' };

export interface PlanConfig {
  trainId: string;
  steps: Step[];
  repeat: boolean;
}

export interface SwitchConfig {
  id: string;
  name: string;
  deviceId: string;
  settings: Settings;
}

/** What switches a light: the user, or the state of a switch or train. */
export type Follow =
  | { kind: 'manual' }
  | { kind: 'switch'; switchId: string; onWhen: Position }
  | { kind: 'train'; trainId: string; onWhen: 'moving' | 'stopped' };

export interface LightConfig {
  id: string;
  name: string;
  deviceId: string;
  settings: Settings;
  follow: Follow;
}

export interface SensorConfig {
  id: string;
  name: string;
  deviceId: string;
  settings: Settings;
}

export type Aspect = 'stop' | 'go' | 'caution';

export type Condition =
  | { kind: 'switch'; switchId: string; position: Position }
  | { kind: 'train'; trainId: string; state: 'moving' | 'stopped' }
  | { kind: 'block'; blockId: string; state: 'reserved' | 'free' };

export interface SignalConfig {
  id: string;
  name: string;
  lights: Partial<Record<Aspect, string>>; // light id per aspect
  /** By hand, by its rules, or by the trains that come past its place in the drawing. */
  mode: 'manual' | 'auto' | 'route';
  rules: Array<{ aspect: Aspect; when: Condition[] }>;
}

/** The part of the config that belongs to one driver. */
export interface DriverConfig {
  settings: Settings;
  devices: DeviceConfig[];
  trains: TrainConfig[];
  switches: SwitchConfig[];
  lights: LightConfig[];
  sensors: SensorConfig[];
}

/**
 * A pulse or step that is cancelled (by `stopAll`) rejects with an `Error` whose message is exactly
 * "cancelled". The controller relies on it: such a rejection is not reported as a failure.
 */
export interface Driver {
  readonly info: DriverInfo;
  start(): Promise<void>;
  close(): Promise<void>;
  /** Cross-item rules the field checks cannot see. Each problem is one line of the message; null is fine. */
  check(config: DriverConfig): string | null;
  /** Called with the new config after every accepted change, and once before start(). */
  configure(config: DriverConfig): void;
  status(): { devices: Record<string, DeviceStatus>; found: { id: string; name: string }[] };
  deviceAction(deviceId: string, action: string): Promise<void>;
  driverAction(action: string): Promise<void>;
  /**
   * -100..100. Reads everything it needs from `train` before its first await, so a following
   * `configure` cannot redirect it.
   */
  setSpeed(train: TrainConfig, percent: number): Promise<void>;
  throwSwitch(item: SwitchConfig, position: Position): Promise<void>; // resolves once the switch is there
  /** Reads everything it needs from `light` before its first await, like `setSpeed`. */
  setLight(light: LightConfig, on: boolean): Promise<void>;
  /** Only with the sensor role. The sensors of its devices, given whenever `configure` is. */
  configureSensors?(sensors: SensorConfig[]): void;
  /** Only with the sensor role. Reports every hit as it arrives, without debouncing. */
  onSensor?(cb: (sensorId: string) => void): void;
  /** Stops everything this driver moves. Must settle within 1 s; never throws for one failed item. */
  stopAll(): Promise<void>;
  onChange(cb: () => void): void;
  /** A device reports a switch position on its own (MQTT boards do). */
  onPosition(cb: (switchId: string, position: Position | null) => void): void;
  /** Something the user must see: a failed or late stop, a lost device. With stopAll, the
   *  controller stops every driver (a lost Powered Up hub does this, as in part 1). */
  onFault?(cb: (fault: { message: string; stopAll?: boolean }) => void): void;
}
