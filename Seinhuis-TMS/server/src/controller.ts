import { createHash, timingSafeEqual } from 'node:crypto';
import { parseConfig } from './config.ts';
import type { Config } from './config.ts';
import { blankSecrets, sensorFieldsOf } from './drivers/fields.ts';
import { SensorSimulation } from './drivers/simulated/simulation.ts';
import type {
  Aspect, Condition, DeviceConfig, DeviceStatus, Driver, DriverConfig, DriverInfo, Field, Follow, LightConfig,
  PlanConfig, SensorConfig, Settings, SignalConfig, SwitchConfig, Timing, TimingKey, TrainConfig,
} from './drivers/types.ts';
import { Engine, type EngineHost, type EngineState } from './engine/engine.ts';
import { routeView, type RouteView } from './engine/routeSignals.ts';
import { estimateTimings, timingKey, withEstimate } from './engine/estimate.ts';
import { systemClock, type Clock } from './engine/positions.ts';
import { SPEED_UPS, type ScaledClock, type SpeedUp } from './engine/scaledClock.ts';
import { scaleTimings } from './engine/sensors.ts';
import { cellLabel, type Cell, type Layout, type Point } from './layout/geometry.ts';
import { parseLayout } from './layout/layout.ts';
import { ASPECTS, aspectLights, followWanted, signalAspect } from './lights.ts';
import type { World } from './lights.ts';

export type Position = 'straight' | 'turn';

export interface State {
  /** Secret settings are "" here; `secretsSet` says which driver settings have a value. */
  config: Omit<Config, 'pin'> & { hasPin: boolean };
  layout: Layout;
  drivers: DriverInfo[];
  /** By device id. */
  devices: Record<string, DeviceStatus>;
  /** By driver id. */
  found: Record<string, { id: string; name: string }[]>;
  /** By driver id. */
  secretsSet: Record<string, string[]>;
  speeds: Record<string, number>;
  switchPositions: Record<string, Position | null>;
  /** `ready` comes from the light's device. */
  lights: Array<{ id: string; name: string; on: boolean; follow: Follow; ready: boolean }>;
  signals: Array<{ id: string; name: string; aspect: Aspect; mode: SignalConfig['mode'] }>;
  /** Where trains stand, what they run, and which blocks they hold. */
  engine: EngineState;
  /** Per sensor id, the engine clock's time of its last hit that was passed on; for the flash. */
  sensorHits: Record<string, number>;
  /** Ids of the switches and devices with a command in progress. */
  busy: string[];
  errors: string[];
  /** Test mode: no hardware, and time can run faster. Null outside it. */
  simulation: { speedUp: SpeedUp } | null;
}

/** How long `stopAll` waits for a driver, and `lightsOff` for the lights. */
const STOP_LIMIT_MS = 1000;
const MAX_ERRORS = 20;
/** The range `estimateTimings` takes for a train's cells per second at 100%. */
const MIN_CELLS_PER_SECOND = 0.1;
const MAX_CELLS_PER_SECOND = 20;
/** The shortest time left after `adjustTiming`, and the most it changes at once. */
const MIN_TIMING_MS = 50;
const MAX_ADJUST_MS = 10_000;

function upsert<T extends { id: string }>(items: T[], item: T): T[] {
  return items.some(({ id }) => id === item.id)
    ? items.map((old) => (old.id === item.id ? item : old))
    : [...items, item];
}

function without<T extends { id: string }>(items: T[], id: string): T[] {
  return items.filter((item) => item.id !== id);
}

/** Whether two settings hold the same values, in any order. */
function sameSettings(a: Settings, b: Settings): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** `settings` without the fields that only tune. */
function wiringOf(settings: Settings, fields: readonly Field[]): Settings {
  const tuning = new Set(fields.filter((field) => field.tuning).map((field) => field.key));
  return Object.fromEntries(Object.entries(settings).filter(([key]) => !tuning.has(key)));
}

/**
 * Whether a train, switch or light still drives the same thing in the same way; names do not count,
 * and neither do the tuning fields among `fields`.
 */
function sameWiring(
  old: Config,
  next: Config,
  a: TrainConfig | SwitchConfig | LightConfig,
  b: TrainConfig | SwitchConfig | LightConfig,
  fields: readonly Field[] = [],
): boolean {
  if (a.deviceId !== b.deviceId || !sameSettings(wiringOf(a.settings, fields), wiringOf(b.settings, fields))) return false;
  const before = old.devices.find((device) => device.id === a.deviceId)!;
  const after = next.devices.find((device) => device.id === b.deviceId)!;
  return before.driver === after.driver && sameSettings(before.settings, after.settings);
}

/** The part of the config that belongs to one driver. */
function partFor(config: Config, driver: string): DriverConfig {
  const devices = config.devices.filter((device) => device.driver === driver);
  const own = new Set(devices.map((device) => device.id));
  return {
    settings: config.drivers[driver] ?? {},
    devices,
    trains: config.trains.filter((train) => own.has(train.deviceId)),
    switches: config.switches.filter((item) => own.has(item.deviceId)),
    lights: config.lights.filter((light) => own.has(light.deviceId)),
    sensors: config.sensors.filter((item) => own.has(item.deviceId)),
  };
}

/** Whether a follow rule or a signal condition looks at this switch or train. */
function looksAt(target: Follow | Condition, kind: 'switch' | 'train', id: string): boolean {
  if (target.kind === 'switch') return kind === 'switch' && target.switchId === id;
  if (target.kind === 'train') return kind === 'train' && target.trainId === id;
  return false;
}

/** Refuses to delete a switch or train that a light follows or a signal rule uses. */
function refuseInUse(config: Config, kind: 'switch' | 'train', id: string): void {
  const follower = config.lights.find((light) => looksAt(light.follow, kind, id));
  if (follower) throw new Error(`light ${follower.name} follows this`);
  const user = config.signals.find((item) => item.rules.some((rule) => rule.when.some((c) => looksAt(c, kind, id))));
  if (user) throw new Error(`signal ${user.name} uses this`);
}

function signalOf(config: Config, lightId: string): SignalConfig | undefined {
  return config.signals.find((item) => Object.values(item.lights).includes(lightId));
}

/** Whether the class speeds a browser sent differ from the stored ones; unchecked input. */
function speedsChanged(old: TrainConfig['classSpeeds'], next: unknown): boolean {
  if (typeof next !== 'object' || next === null) return true;
  return Object.entries(old).some(([key, value]) => (next as Record<string, unknown>)[key] !== value);
}

/** The block ids a plan's drive steps name; unchecked input, the config checks the rest. */
function stepBlocks(plan: unknown): unknown[] {
  const steps = (plan as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((step) => {
    const { kind, blockId } = (step ?? {}) as { kind?: unknown; blockId?: unknown };
    return kind === 'driveTo' ? [blockId] : [];
  });
}

/** The block ids a signal's conditions name; unchecked input, the config checks the rest. */
function conditionBlocks(signal: unknown): unknown[] {
  const rules = (signal as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules)) return [];
  return rules.flatMap((rule) => {
    const when = (rule as { when?: unknown } | null)?.when;
    if (!Array.isArray(when)) return [];
    return when.flatMap((condition) => {
      const { kind, blockId } = (condition ?? {}) as { kind?: unknown; blockId?: unknown };
      return kind === 'block' ? [blockId] : [];
    });
  });
}

/** The speed error of a simulated train, in percent: −50 to 50 in steps of 5. */
const MAX_SPEED_ERROR = 50;
const SPEED_ERROR_STEP = 5;
/** What a sensor waits between hits when its settings lack the value. */
const DEFAULT_DEBOUNCE_MS = 2000;

/** Stands in for an empty name in a message. */
const UNNAMED = '(unnamed)';

interface Waiter {
  resolve(): void;
  reject(error: unknown): void;
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Hashes have one length, which timingSafeEqual needs.
function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export class Controller {
  #drivers: Driver[];
  #infos: DriverInfo[];
  #config: Config;
  #save: (c: Config) => Promise<void>;
  #layout: Layout;
  #saveLayout: (l: Layout) => Promise<void>;
  #speeds = new Map<string, number>();
  /** Who gave each train's latest speed command, and its speed; set when it is queued. */
  #commanded = new Map<string, { hand: boolean; percent: number }>();
  /** Number of the latest speed command per train. */
  #latest = new Map<string, number>();
  #positions = new Map<string, Position | null>();
  #busy = new Set<{ id: string }>();
  #errors: string[] = [];
  #listeners: ((s: State) => void)[] = [];
  #edits: Promise<unknown> = Promise.resolve();
  /** Lights that are on, as far as the drivers said. */
  #lightOn = new Map<string, boolean>();
  /**
   * The last value given to the driver for a light that is in flight, or that failed (so it is not
   * sent again until the wanted value changes). A cancelled one is dropped, so the next sync tries again.
   */
  #sent = new Map<string, boolean>();
  /** The tail of the commands per light, so their results arrive in order. */
  #queues = new Map<string, Promise<void>>();
  /** Replaced when a light is rewired or switched off for good; a result for an older one is ignored. */
  #lightTokens = new Map<string, object>();
  /** The aspect of each manual signal; a signal without one shows stop. */
  #aspects = new Map<string, Aspect>();
  /** Number of the latest sync per signal; an older one does not switch lights on. */
  #signalRuns = new Map<string, number>();
  #signalJobs = new Map<string, Promise<void>>();
  /** Fires when a train passes the first signal that follows the route. */
  #passTimer: unknown;
  /** Set by `lightsOff`: from then on every light stays off. */
  #dark = false;
  #engine: Engine;
  /** The engine's clock: sensor hits are timed and debounced on it. */
  #clock: Clock;
  #simulation: { clock: ScaledClock } | null;
  /** Test mode with simulated sensors: fires them when a train with its speed error passes. */
  #sensorSimulation: SensorSimulation | null = null;
  /**
   * Test mode: per train, how much longer than its times the simulated train takes (1.2 is 20%
   * slower). Its true speed: accepted new times divide it.
   */
  #speedFactors = new Map<string, number>();
  /** Per sensor, when its last hit that was passed on came, on the engine's clock. */
  #sensorHits = new Map<string, number>();
  /** Trains whose suggestion is being saved by `acceptSuggestion`. */
  #applying = new Set<string>();
  /**
   * Per train with a speed in flight: the latest speed wanted after it. Speeds in between are
   * dropped, so a slow driver never gets a backlog, and an older speed never overtakes a newer one.
   */
  #lanes = new Map<string, { next: { percent: number; waiters: Waiter[] } | null }>();

  constructor(deps: {
    config: Config;
    layout: Layout;
    drivers: Driver[];
    save: (c: Config) => Promise<void>;
    saveLayout: (l: Layout) => Promise<void>;
    /** Why the saved layout could not be used. */
    layoutWarning?: string | null;
    /** For the engine's timings; tests pass a `FakeClock`. */
    clock?: Clock;
    /**
     * Test mode: the engine runs on this clock, whose speed-up the page can set. With `hit`, the
     * sensors of a leg fire through it, on the same clock, when the train would pass them.
     */
    simulation?: { clock: ScaledClock; hit?: (sensorId: string) => void };
  }) {
    this.#drivers = deps.drivers;
    this.#infos = deps.drivers.map((driver) => driver.info);
    // Fills in the defaults of driver settings that a new config does not have yet.
    this.#config = parseConfig(deps.config, this.#infos);
    this.#save = deps.save;
    this.#layout = deps.layout;
    this.#saveLayout = deps.saveLayout;
    if (deps.layoutWarning) this.#errors.push(deps.layoutWarning);
    this.#simulation = deps.simulation ? { clock: deps.simulation.clock } : null;
    this.#clock = this.#simulation?.clock ?? deps.clock ?? systemClock;
    // One clock for both: the simulated hits must line up with the engine's events.
    if (deps.simulation?.hit) this.#sensorSimulation = new SensorSimulation(deps.simulation.clock, deps.simulation.hit);
    this.#engine = new Engine(this.#engineHost(), this.#clock);
    this.#errors.push(...this.#problems(this.#config));
    for (const driver of this.#drivers) {
      driver.onChange(() => this.#changed());
      driver.onPosition((switchId, position) => this.#reported(driver, switchId, position));
      driver.onFault?.((fault) => {
        if (fault.stopAll) void this.stopAll(fault.message);
        else this.report(fault.message);
      });
      driver.onSensor?.((sensorId) => this.#sensorHit(driver, sensorId));
      const problem = this.#configure(driver, this.#config);
      if (problem) this.#errors.push(problem);
    }
    // Every light starts off; signals show stop, auto ones then what their rules say.
    this.#syncLights();
  }

  /** Starts the drivers; one that fails is reported and does not keep the others from starting. */
  async start(): Promise<void> {
    await Promise.all(
      this.#drivers.map(async (driver) => {
        try {
          await driver.start();
        } catch (error) {
          this.report(`${driver.info.id}: ${text(error)}`);
        }
      }),
    );
  }

  /** Closes the drivers. Call `stopAll` first: closing stops nothing. */
  async close(): Promise<void> {
    this.#clock.clearTimeout(this.#passTimer);
    const results = await Promise.allSettled(this.#drivers.map(async (driver) => driver.close()));
    for (const result of results) if (result.status === 'rejected') console.error('Close failed', result.reason);
  }

  state(): State {
    const { pin, ...config } = this.#config;
    const world = this.#world();
    const statuses = this.#drivers.map((driver) => ({ id: driver.info.id, ...driver.status() }));
    const info = (deviceId: string) => this.#deviceOf(this.#config, deviceId)?.driver.info;
    const blank = <T extends { settings: Settings }>(item: T, fields: readonly Field[] = []): T =>
      ({ ...item, settings: blankSecrets(item.settings, fields).settings });
    const drivers: Record<string, Settings> = {};
    const secretsSet: Record<string, string[]> = {};
    for (const { id, driverFields } of this.#infos) {
      if (driverFields.length === 0) continue;
      const { settings, set } = blankSecrets(config.drivers[id] ?? {}, driverFields);
      drivers[id] = settings;
      secretsSet[id] = set;
    }
    return structuredClone({
      config: {
        ...config,
        drivers,
        devices: config.devices.map((device) => blank(device, info(device.id)?.deviceFields)),
        trains: config.trains.map((train) => blank(train, info(train.deviceId)?.trainFields)),
        switches: config.switches.map((item) => blank(item, info(item.deviceId)?.switchFields)),
        lights: config.lights.map((light) => blank(light, info(light.deviceId)?.lightFields)),
        sensors: config.sensors.map((item) => {
          const found = info(item.deviceId);
          return blank(item, found ? sensorFieldsOf(found) : []);
        }),
        hasPin: pin !== null,
      },
      layout: this.#layout,
      drivers: this.#infos,
      devices: Object.assign({}, ...statuses.map(({ devices }) => devices)) as Record<string, DeviceStatus>,
      found: Object.fromEntries(statuses.map(({ id, found }) => [id, found])),
      secretsSet,
      speeds: Object.fromEntries(this.#speeds),
      switchPositions: Object.fromEntries(this.#positions),
      lights: config.lights.map((light) => {
        const found = this.#deviceOf(this.#config, light.deviceId);
        return {
          id: light.id,
          name: light.name,
          on: this.#lightOn.get(light.id) ?? false,
          follow: light.follow,
          ready: found ? this.#ready(found.driver, found.device.id) : false,
        };
      }),
      signals: config.signals.map((item) => ({
        id: item.id, name: item.name, aspect: this.#aspectOf(item, world), mode: item.mode,
      })),
      engine: this.#engineState(),
      sensorHits: Object.fromEntries(this.#sensorHits),
      busy: [...new Set([...this.#busy].map(({ id }) => id))],
      errors: this.#errors,
      simulation: this.#simulation ? { speedUp: this.#simulation.clock.factor } : null,
    });
  }

  onChange(cb: (s: State) => void): void {
    this.#listeners.push(cb);
  }

  async setSpeed(trainId: string, percent: number): Promise<void> {
    const train = this.#config.trains.find((t) => t.id === trainId);
    if (!train) return this.report('unknown train');
    if (!Number.isFinite(percent)) return this.report('invalid speed');
    if (this.#engine.isRunning(trainId)) return this.report(`${train.name} runs a plan`);
    // A speed still on its way (the 0 of a stop): this one waits behind it, and replaces any other.
    if (this.#lanes.has(trainId)) {
      this.#commanded.set(trainId, { hand: true, percent });
      try {
        await this.#drive(trainId, percent);
      } catch (error) {
        this.#fail(error);
      }
      return;
    }
    const { device, driver } = this.#deviceOf(this.#config, train.deviceId)!;
    if (!this.#ready(driver, device.id)) return this.report(`${device.name} is not ready`);
    const speed = Math.max(-100, Math.min(100, percent));
    this.#commanded.set(trainId, { hand: true, percent: speed });
    const call = this.#supersede(trainId);
    try {
      await driver.setSpeed(train, speed);
    } catch (error) {
      return this.#fail(error);
    }
    // A later command or a stop decides what the train does now.
    if (this.#latest.get(trainId) !== call) return;
    this.#speeds.set(trainId, speed);
    this.#changed();
  }

  async throwSwitch(switchId: string, position: Position): Promise<void> {
    try {
      await this.#tryThrow(switchId, position);
    } catch (error) {
      this.#fail(error);
    }
  }

  /**
   * Throws a switch for a caller that cannot see it, such as the API: never while its position is
   * unknown, and without running the motor when it is already there, as that can break a gear.
   * Rejects with the reason when the switch is not thrown.
   */
  async requestSwitch(switchId: string, position: Position): Promise<void> {
    const item = this.#config.switches.find((s) => s.id === switchId);
    if (!item) throw new Error('unknown switch');
    if ([...this.#busy].some(({ id }) => id === switchId)) throw new Error(`${item.name} is being thrown`);
    const known = this.#positions.get(switchId) ?? null;
    if (known === null) throw new Error(`the position of ${item.name} is unknown, set it on the page first`);
    if (known !== position) await this.#tryThrow(switchId, position);
  }

  /** Throws the switch unless something is against it, and rejects with the reason when it is not thrown. */
  async #tryThrow(switchId: string, position: Position): Promise<void> {
    const item = this.#config.switches.find((s) => s.id === switchId);
    if (!item) throw new Error('unknown switch');
    if (position !== 'straight' && position !== 'turn') throw new Error('invalid position');
    const cells = this.#layout.cells.filter((cell) => cell.kind === 'switch' && cell.switchId === switchId);
    const against = this.#holderAgainst(cells, position);
    if (against?.standing) throw new Error(`${cellLabel(against)} is under ${this.#trainName(against.trainId)}`);
    if (against) throw new Error(`${item.name} is on the route of ${this.#trainName(against.trainId)}`);
    // Held and already there: throwing again would only make its position unknown for a while.
    const held = cells.some((cell) => this.#engine.routeOfCell(cell.x, cell.y) !== null);
    if (held && this.#positions.get(switchId) === position) return;
    const { device, driver } = this.#deviceOf(this.#config, item.deviceId)!;
    if (!this.#ready(driver, device.id)) throw new Error(`${device.name} is not ready`);
    await this.#throw(item, driver, position);
  }

  /**
   * Records how a motor switch is now, without running its motor: pushing it to where it already is
   * can break a gear. Only while that is unknown, so a late tap does not undo what is known.
   */
  setSwitchPosition(switchId: string, position: Position): void {
    if (!this.#config.switches.some((s) => s.id === switchId)) return this.report('unknown switch');
    if (position !== 'straight' && position !== 'turn') return this.report('invalid position');
    const busy = [...this.#busy].some(({ id }) => id === switchId);
    if (busy || (this.#positions.get(switchId) ?? null) !== null) return;
    this.#positions.set(switchId, position);
    this.#changed();
    this.#engine.switchPositionsChanged();
  }

  /** Throws the switch and rejects when that fails. */
  async #throw(item: SwitchConfig, driver: Driver, position: Position): Promise<void> {
    // Unknown until the driver says the switch is there.
    this.#positions.set(item.id, null);
    const job = { id: item.id };
    this.#busy.add(job);
    this.#changed();
    try {
      await driver.throwSwitch(item, position);
      this.#positions.set(item.id, position);
    } catch (error) {
      this.#positions.set(item.id, null);
      throw error;
    } finally {
      this.#busy.delete(job);
      this.#changed();
      this.#engine.switchPositionsChanged();
    }
  }

  /** Switches a manual light that is in no signal. */
  async setLight(lightId: string, on: boolean): Promise<void> {
    const light = this.#config.lights.find((l) => l.id === lightId);
    if (!light) return this.report('unknown light');
    if (typeof on !== 'boolean') return this.report('invalid light state');
    const owner = signalOf(this.#config, lightId);
    if (owner) return this.report(`this light belongs to ${owner.name}`);
    if (light.follow.kind !== 'manual') return this.report(`this light follows ${this.#followedName(light.follow)}`);
    const { device, driver } = this.#deviceOf(this.#config, light.deviceId)!;
    if (!this.#ready(driver, device.id)) return this.report(`${device.name} is not ready`);
    // A tap tries again after a failure; only automatic results wait for a change.
    if (!this.#queues.has(lightId)) this.#sent.delete(lightId);
    await this.#send(light, on);
  }

  /** Sets the aspect of a manual signal; resolves once its lights are switched. */
  async setSignal(signalId: string, aspect: Aspect): Promise<void> {
    const item = this.#config.signals.find((s) => s.id === signalId);
    if (!item) return this.report('unknown signal');
    if (!ASPECTS.includes(aspect)) return this.report('invalid aspect');
    if (item.mode !== 'manual') return this.report('signal is automatic');
    if (aspect === 'caution' && item.lights.caution === undefined) return this.report('signal has no caution light');
    this.#aspects.set(signalId, aspect);
    this.#changed();
    await this.#signalJobs.get(signalId);
  }

  /** Switches every light off and keeps them off; for shutdown. Settles within about 1 s. */
  async lightsOff(): Promise<void> {
    this.#dark = true;
    const offs = this.#config.lights.flatMap((light) => {
      const { device, driver } = this.#deviceOf(this.#config, light.deviceId)!;
      // A newer token: a result still in flight must not switch it back on in the state.
      const token = {};
      this.#lightTokens.set(light.id, token);
      this.#sent.delete(light.id);
      if (!this.#ready(driver, device.id)) return [];
      // Straight to the driver, beside any queued command: shutdown must not wait for those.
      const off = async () => {
        await driver.setLight(light, false);
        if (this.#lightTokens.get(light.id) === token) this.#lightOn.set(light.id, false);
      };
      return [off().catch((error: unknown) => this.#fail(error))];
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_LIMIT_MS);
    });
    try {
      await Promise.race([Promise.all(offs), late]);
    } finally {
      clearTimeout(timer);
    }
    this.#changed();
  }

  async deviceAction(deviceId: string, action: string): Promise<void> {
    const found = this.#deviceOf(this.#config, deviceId);
    if (!found) return this.report('unknown device');
    if (!found.driver.info.deviceActions.includes(action)) return this.report('unknown action');
    await this.#whileBusy(deviceId, () => found.driver.deviceAction(deviceId, action));
  }

  async driverAction(driverId: string, action: string): Promise<void> {
    const driver = this.#drivers.find((item) => item.info.id === driverId);
    if (!driver) return this.report('unknown driver');
    if (!driver.info.driverActions.includes(action)) return this.report('unknown action');
    try {
      await driver.driverAction(action);
    } catch (error) {
      this.#fail(error);
    }
  }

  /** Stops everything that moves. Never rejects for a command that failed; that ends up in `errors`. */
  async stopAll(reason?: string): Promise<void> {
    // Plans and calibration runs end first, so none sends a speed after the stop.
    const plans = this.#engine.stopAll();
    for (const train of this.#config.trains) {
      // Only a 0 may still follow the speed in flight.
      this.#dropQueued(train.id);
      this.#supersede(train.id);
      this.#speeds.set(train.id, 0);
      this.#commanded.set(train.id, { hand: false, percent: 0 });
    }
    // Lights stay as they are; manual signals show stop (synced by #changed below).
    for (const item of this.#config.signals) if (item.mode === 'manual') this.#aspects.set(item.id, 'stop');
    // All at once: a slow driver must not delay the others.
    const stops = this.#drivers.map((driver) => this.#stop(driver));
    this.#busy.clear();
    if (reason === undefined) this.#changed();
    else this.report(reason);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_LIMIT_MS);
    });
    try {
      // The engine's 0 goes through the drivers too; a driver that does not answer is reported by #stop.
      await Promise.all([...stops, Promise.race([plans, late])]);
    } finally {
      clearTimeout(timer);
    }
    // Once more: a light command the stop cancelled was still in flight at the sync above.
    this.#changed();
  }

  async saveDevice(device: DeviceConfig): Promise<void> {
    await this.#edit((config) => ({ ...config, devices: upsert(config.devices, device) }));
  }

  async deleteDevice(id: string): Promise<void> {
    await this.#edit((config) => {
      if ([...config.trains, ...config.switches, ...config.lights, ...config.sensors].some((item) => item.deviceId === id)) {
        throw new Error('device still has trains, switches, lights or sensors');
      }
      return { ...config, devices: without(config.devices, id) };
    });
  }

  async saveDriverSettings(driver: string, settings: Settings): Promise<void> {
    await this.#edit((config) => ({ ...config, drivers: { ...config.drivers, [driver]: settings } }));
  }

  /**
   * Measured times are the server's: the stored ones stay, whatever the browser sent. New class
   * speeds make them stale.
   */
  async saveTrain(t: TrainConfig): Promise<void> {
    await this.#edit((config) => {
      const old = config.trains.find((item) => item.id === t.id);
      const next: TrainConfig = old
        ? {
          ...t,
          classSpeeds: t.classSpeeds ?? old.classSpeeds,
          timings: old.timings,
          timingsStale: old.timingsStale || (t.classSpeeds !== undefined && speedsChanged(old.classSpeeds, t.classSpeeds)),
        }
        : { ...t, timings: [], timingsStale: false };
      return { ...config, trains: upsert(config.trains, next) };
    });
  }

  /** Stops the train's plan and forgets it, then drops the train and its plan. */
  async deleteTrain(id: string): Promise<void> {
    await this.#edit((config) => {
      refuseInUse(config, 'train', id);
      this.#engine.trainDeleted(id);
      return { ...config, trains: without(config.trains, id), plans: config.plans.filter((p) => p.trainId !== id) };
    });
  }

  // --- the engine ---

  placeTrain(trainId: string, blockId: string, x: number, y: number, toward: Point): void {
    this.#engine.place(trainId, blockId, x, y, toward);
  }

  unplaceTrain(trainId: string): void {
    this.#engine.unplace(trainId);
  }

  startPlan(trainId: string): void {
    this.#engine.startPlan(trainId);
  }

  pausePlan(trainId: string): void {
    this.#engine.pausePlan(trainId);
  }

  resumePlan(trainId: string): void {
    this.#engine.resumePlan(trainId);
  }

  async stopPlan(trainId: string): Promise<void> {
    await this.#engine.stopPlan(trainId);
  }

  async calibrate(trainId: string, mark: 'start' | 'passing' | 'atStop' | 'stop'): Promise<void> {
    await this.#engine.calibrate(trainId, mark);
  }

  async confirmManualSwitch(trainId: string): Promise<void> {
    await this.#engine.confirmManualSwitch(trainId);
  }

  /** Replaces the train's plan; the config checks the rest of it. */
  async savePlan(plan: unknown): Promise<void> {
    await this.#edit((config) => {
      const trainId = (plan as { trainId?: unknown } | null)?.trainId;
      if (typeof trainId !== 'string' || !config.trains.some((t) => t.id === trainId)) throw new Error('no such train');
      this.#refusePlanRunning(trainId);
      this.#refuseUnknownBlocks(stepBlocks(plan));
      const plans = config.plans.some((p) => p.trainId === trainId)
        ? config.plans.map((p) => (p.trainId === trainId ? plan as PlanConfig : p))
        : [...config.plans, plan as PlanConfig];
      return { ...config, plans };
    });
  }

  async deletePlan(trainId: string): Promise<void> {
    await this.#edit((config) => {
      if (!config.trains.some((t) => t.id === trainId)) throw new Error('no such train');
      this.#refusePlanRunning(trainId);
      return { ...config, plans: config.plans.filter((p) => p.trainId !== trainId) };
    });
  }

  // --- test mode ---

  /** How many times as fast time runs in test mode; running legs keep their place. Unchecked input. */
  setSpeedUp(factor: unknown): void {
    const simulation = this.#testMode();
    // setFactor takes any number: only the offered ones may reach it.
    if (!(SPEED_UPS as readonly unknown[]).includes(factor)) throw new Error('invalid speed-up');
    simulation.clock.setFactor(factor as SpeedUp);
    this.#changed();
  }

  /**
   * Estimates times from the drawing for the train's current class speeds. They replace its
   * earlier estimates; a measured time stays, and no estimate is added for its key. Stale stays
   * only while measured times remain. Unchecked input.
   */
  async estimateTimings(trainId: unknown, cellsPerSecond: unknown): Promise<void> {
    this.#testMode();
    // Checked before the estimate: 0 would give endless times.
    if (
      typeof cellsPerSecond !== 'number' || !Number.isFinite(cellsPerSecond)
      || cellsPerSecond < MIN_CELLS_PER_SECOND || cellsPerSecond > MAX_CELLS_PER_SECOND
    ) {
      throw new Error(`cellsPerSecond must be ${MIN_CELLS_PER_SECOND} to ${MAX_CELLS_PER_SECOND}`);
    }
    await this.#edit((config) => {
      const train = config.trains.find((t) => t.id === trainId);
      if (!train) throw new Error('no such train');
      const timings = withEstimate(train.timings, estimateTimings(this.#layout, train.classSpeeds, cellsPerSecond));
      const measured = timings.some((t) => !t.estimated);
      const next: TrainConfig = { ...train, timings, timingsStale: train.timingsStale && measured };
      return { ...config, trains: config.trains.map((t) => (t.id === train.id ? next : t)) };
    });
    // It was measured against the old times: accepted now, it would scale the estimates.
    this.#engine.dropSuggestion(trainId as string);
  }

  /**
   * Makes one of the train's times longer or shorter by hand, from its next departure. By a
   * difference, so that presses sent at once add up. It then counts as measured. Unchecked input.
   */
  async adjustTiming(trainId: unknown, timing: TimingKey, byMs: number): Promise<void> {
    if (!Number.isInteger(byMs) || Math.abs(byMs) > MAX_ADJUST_MS) {
      throw new Error(`byMs must be -${MAX_ADJUST_MS} to ${MAX_ADJUST_MS}`);
    }
    const key = timingKey(timing);
    await this.#edit((config) => {
      const train = config.trains.find((t) => t.id === trainId);
      if (!train) throw new Error('no such train');
      if (!train.timings.some((t) => timingKey(t) === key)) throw new Error('no such time');
      const timings = train.timings.map((t) => {
        if (timingKey(t) !== key) return t;
        const { estimated: _, ...rest } = t;
        return { ...rest, ms: Math.max(MIN_TIMING_MS, t.ms + byMs) };
      });
      return { ...config, trains: config.trains.map((t) => (t.id === trainId ? { ...t, timings } : t)) };
    });
    // It was measured against the old block time: accepted now, it would correct it twice.
    if (timing.kind === 'block') this.#engine.dropSuggestion(trainId as string);
  }

  /**
   * Test mode: how much slower (positive) or faster the simulated train runs than its times,
   * from its next departure. Unchecked input.
   */
  setSpeedError(trainId: unknown, percent: unknown): void {
    this.#testMode();
    if (!this.#config.trains.some((t) => t.id === trainId)) throw new Error('no such train');
    if (
      typeof percent !== 'number' || !Number.isInteger(percent) || Math.abs(percent) > MAX_SPEED_ERROR
      || percent % SPEED_ERROR_STEP !== 0
    ) {
      throw new Error(`percent must be -${MAX_SPEED_ERROR} to ${MAX_SPEED_ERROR} in steps of ${SPEED_ERROR_STEP}`);
    }
    // -0 % 5 is -0, which is fine; store 0 for it.
    const value = percent === 0 ? 0 : percent;
    this.#speedFactors.set(trainId as string, 1 + value / 100);
    this.#sensorSimulation?.setError(trainId as string, value);
    this.#changed();
  }

  /** The engine's state; in test mode with every train's speed error. */
  #engineState(): EngineState {
    const state = this.#engine.state();
    if (!this.#simulation) return state;
    for (const [id, train] of Object.entries(state.trains)) {
      // Whole percents; `|| 0` turns -0 into 0.
      train.speedError = Math.round(((this.#speedFactors.get(id) ?? 1) - 1) * 100) || 0;
    }
    return state;
  }

  #testMode(): { clock: ScaledClock } {
    if (!this.#simulation) throw new Error('only in test mode');
    return this.#simulation;
  }

  /** The config checks the range. */
  async saveEngineSettings(marginMs: unknown): Promise<void> {
    await this.#edit((config) => ({ ...config, engine: { ...config.engine, marginMs: marginMs as number } }));
  }

  #refusePlanRunning(trainId: string): void {
    const run = this.#engine.state().trains[trainId]?.run;
    if (run === 'plan' || run === 'paused') throw new Error('stop the plan first');
  }

  #refuseUnknownBlocks(blockIds: unknown[]): void {
    const known = new Set(this.#layout.blocks.map((b) => b.id));
    // Other values are left to the config, which names the field.
    if (blockIds.some((id) => typeof id === 'string' && !known.has(id))) throw new Error('no such block');
  }

  /** The train's latest speed command came from the user and was not 0; see `EngineHost.handDriven`. */
  handDriven(trainId: string): boolean {
    const latest = this.#commanded.get(trainId);
    return latest !== undefined && latest.hand && latest.percent !== 0;
  }

  /** What the engine may do: drive without the slider lock, set switches, save timings. */
  #engineHost(): EngineHost {
    return {
      config: () => this.#config,
      layout: () => this.#layout,
      positions: () => Object.fromEntries(this.#positions),
      drive: (trainId, percent) => {
        this.#commanded.set(trainId, { hand: false, percent });
        return this.#drive(trainId, percent);
      },
      throwSwitch: async (switchId, position) => {
        const item = this.#config.switches.find((s) => s.id === switchId);
        if (!item) throw new Error('unknown switch');
        const { device, driver } = this.#deviceOf(this.#config, item.deviceId)!;
        if (!this.#ready(driver, device.id)) throw new Error(`${device.name} is not ready`);
        try {
          await this.#throw(item, driver, position);
        } catch (error) {
          // Cancelled by a stop all, which also ended the leg: no failure.
          if (text(error) !== 'cancelled') throw error;
        }
      },
      setManualSwitch: (x, y, position) => this.#recordManualSwitch(x, y, position),
      saveTimings: (trainId, timings) => this.#edit((config) => {
        if (!config.trains.some((t) => t.id === trainId)) throw new Error('no such train');
        const keys = new Set(timings.map(timingKey));
        return {
          ...config,
          trains: config.trains.map((t) => (t.id === trainId
            ? { ...t, timings: [...t.timings.filter((old) => !keys.has(timingKey(old))), ...timings], timingsStale: false }
            : t)),
        };
      }),
      changed: () => {
        try {
          this.#changed();
        } catch (error) {
          console.error('Broadcast failed', error);
        }
      },
      report: (message) => this.report(message),
      speeds: () => Object.fromEntries(this.#speeds),
      handDriven: (trainId) => this.handDriven(trainId),
      emergencyStop: (message) => void this.stopAll(message),
      legStarted: (trainId, passes) => this.#sensorSimulation?.departed(trainId, passes),
      legPassesChanged: (trainId, passes) => this.#sensorSimulation?.passesChanged(trainId, passes),
      legEnded: (trainId) => this.#sensorSimulation?.ended(trainId),
    };
  }

  /**
   * A speed for the train, sent once the one in flight settles. A newer speed given before then
   * replaces it: the replaced one resolves without being sent. Rejects when the driver fails.
   */
  #drive(trainId: string, percent: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const waiter = { resolve, reject };
      const lane = this.#lanes.get(trainId);
      if (lane) {
        const replaced = lane.next;
        lane.next = { percent, waiters: [waiter] };
        for (const old of replaced?.waiters ?? []) old.resolve();
        return;
      }
      this.#lanes.set(trainId, { next: null });
      void this.#pump(trainId, { percent, waiters: [waiter] });
    });
  }

  async #pump(trainId: string, first: { percent: number; waiters: Waiter[] }): Promise<void> {
    let job: { percent: number; waiters: Waiter[] } | null = first;
    while (job) {
      try {
        await this.#driveNow(trainId, job.percent);
        for (const waiter of job.waiters) waiter.resolve();
      } catch (error) {
        for (const waiter of job.waiters) waiter.reject(error);
      }
      const lane = this.#lanes.get(trainId)!;
      job = lane.next;
      lane.next = null;
    }
    this.#lanes.delete(trainId);
  }

  /** Drops a non-zero speed waiting behind the one in flight; it resolves unsent. */
  #dropQueued(trainId: string): void {
    const lane = this.#lanes.get(trainId);
    const next = lane?.next;
    if (!lane || !next || next.percent === 0) return;
    lane.next = null;
    for (const waiter of next.waiters) waiter.resolve();
  }

  /** As the slider, without its lock: the driver applies the train's own `reverse`. */
  async #driveNow(trainId: string, percent: number): Promise<void> {
    const train = this.#config.trains.find((t) => t.id === trainId);
    // A deleted train: the config change stopped its motor.
    if (!train) return;
    const { device, driver } = this.#deviceOf(this.#config, train.deviceId)!;
    if (!this.#ready(driver, device.id)) throw new Error(`${device.name} is not ready`);
    const speed = Math.max(-100, Math.min(100, percent));
    const call = this.#supersede(trainId);
    try {
      await driver.setSpeed(train, speed);
    } catch (error) {
      // Cancelled by a stop all, which set the speed itself: no failure.
      if (text(error) === 'cancelled') return;
      throw error;
    }
    if (this.#latest.get(trainId) !== call) return;
    this.#speeds.set(trainId, speed);
    this.#changed();
  }

  #trainName(trainId: string): string {
    return this.#config.trains.find((t) => t.id === trainId)?.name ?? trainId;
  }

  /**
   * Multiplies the train's block times between the suggestion's sensors by its ratio, and saves.
   * The suggestion goes only once the save succeeded: after a failure it can be accepted again.
   * While one accept is in flight, another for the same train is refused, so times scale once.
   */
  async acceptSuggestion(trainId: unknown): Promise<void> {
    // Read and marked before any await: a second accept sent at once finds it taken.
    const used = this.#engine.suggestionOf(trainId as string);
    const id = trainId as string;
    if (this.#applying.has(id)) throw new Error(`${this.#trainName(id)} has no suggestion`);
    this.#applying.add(id);
    try {
      await this.#edit((config) => ({
        ...config,
        trains: config.trains.map((t) => (t.id === id ? { ...t, timings: scaleTimings(t.timings, used.blockIds, used.ratio) } : t)),
      }));
    } finally {
      this.#applying.delete(id);
    }
    // The times are scaled; the simulated train keeps its true speed, so it is less off them.
    if (this.#simulation && Number.isFinite(used.ratio) && used.ratio > 0) {
      this.#speedFactors.set(id, (this.#speedFactors.get(id) ?? 1) / used.ratio);
      this.#sensorSimulation?.scale(id, used.ratio);
    }
    // A newer suggestion that came during the save is kept; so is anything if the train is gone.
    try {
      if (this.#engine.suggestionOf(id).ratio === used.ratio) this.#engine.takeSuggestion(id);
    } catch {
      // No suggestion any more, or no such train: nothing to take.
    }
  }

  async dismissSuggestion(trainId: unknown): Promise<void> {
    this.#engine.dismissSuggestion(trainId as string);
  }

  /**
   * A driver reports a hit. Passed on to the engine unless the sensor is not one of that driver's,
   * or its last hit that was passed on is less than its `debounceMs` ago.
   */
  #sensorHit(driver: Driver, sensorId: string): void {
    const sensor = this.#config.sensors.find((item) => item.id === sensorId);
    if (!sensor || this.#deviceOf(this.#config, sensor.deviceId)?.driver !== driver) return;
    const now = this.#clock.now();
    const last = this.#sensorHits.get(sensorId);
    const debounce = sensor.settings.debounceMs;
    const debounceMs = typeof debounce === 'number' ? debounce : DEFAULT_DEBOUNCE_MS;
    if (last !== undefined && now - last < debounceMs) return;
    this.#sensorHits.set(sensorId, now);
    this.#engine.sensorHit(sensorId, now);
    this.#changed();
  }

  /** Gives the driver its part of `config`, then its sensors; returns why it refused those, or null. */
  #configure(driver: Driver, config: Config): string | null {
    const part = partFor(config, driver.info.id);
    driver.configure(part);
    try {
      driver.configureSensors?.(part.sensors);
      return null;
    } catch (error) {
      return `${driver.info.id}: ${text(error)}`;
    }
  }

  async saveSensor(s: SensorConfig): Promise<void> {
    await this.#edit((config) => ({ ...config, sensors: upsert(config.sensors, s) }));
  }

  async deleteSensor(id: string): Promise<void> {
    await this.#edit((config) => {
      if (this.#layout.sensors.some((item) => item.sensorId === id)) throw new Error('sensor is used in the track layout');
      return { ...config, sensors: without(config.sensors, id) };
    });
  }

  async saveSwitch(s: SwitchConfig): Promise<void> {
    await this.#edit((config) => ({ ...config, switches: upsert(config.switches, s) }));
  }

  async deleteSwitch(id: string): Promise<void> {
    await this.#edit((config) => {
      if (this.#layout.cells.some((cell) => cell.switchId === id)) throw new Error('switch is used in the track layout');
      refuseInUse(config, 'switch', id);
      return { ...config, switches: without(config.switches, id) };
    });
  }

  async saveLight(l: LightConfig): Promise<void> {
    await this.#edit((config) => ({ ...config, lights: upsert(config.lights, l) }));
  }

  async deleteLight(id: string): Promise<void> {
    await this.#edit((config) => {
      const owner = signalOf(config, id);
      if (owner) throw new Error(`signal ${owner.name} uses this`);
      if (this.#layout.lamps.some((item) => item.lightId === id)) throw new Error('light is used in the track layout');
      return { ...config, lights: without(config.lights, id) };
    });
  }

  async saveSignal(s: SignalConfig): Promise<void> {
    await this.#edit((config) => {
      this.#refuseUnknownBlocks(conditionBlocks(s));
      return { ...config, signals: upsert(config.signals, s) };
    });
  }

  async deleteSignal(id: string): Promise<void> {
    await this.#edit((config) => {
      if (this.#layout.signals.some((item) => item.signalId === id)) throw new Error('signal is used in the track layout');
      return { ...config, signals: without(config.signals, id) };
    });
  }

  /** Replaces the layout, if `baseVersion` is still the current one. */
  async saveLayout(layout: unknown, baseVersion: number): Promise<void> {
    await this.#serialise(async () => {
      if (baseVersion !== this.#layout.version) throw new Error('the layout was changed elsewhere');
      const next = parseLayout(layout, new Set(this.#config.switches.map((s) => s.id)), {
        lightIds: new Set(this.#config.lights.map((l) => l.id)),
        signalIds: new Set(this.#config.signals.map((s) => s.id)),
        sensorNames: new Map(this.#config.sensors.map((s) => [s.id, s.name || s.id])),
      });
      this.#refuseBlocksInUse(next);
      // The server knows where the manual switches are; a draft may be older than the last tap.
      for (const cell of next.cells) {
        if (cell.kind === 'manualSwitch') cell.manualPosition = this.#manualSwitch(cell.x, cell.y)?.manualPosition ?? null;
      }
      await this.#commitLayout({ ...next, version: this.#layout.version + 1 });
      this.#engine.layoutChanged();
    });
  }

  /** Refuses a layout that drops a block a plan step or a signal rule still uses. */
  #refuseBlocksInUse(next: Layout): void {
    const kept = new Set(next.blocks.map((b) => b.id));
    for (const block of this.#layout.blocks) {
      if (kept.has(block.id)) continue;
      const users = [
        ...this.#config.plans
          .filter((plan) => plan.steps.some((step) => step.kind === 'driveTo' && step.blockId === block.id))
          .map((plan) => `plan ${this.#trainName(plan.trainId) || UNNAMED}`),
        ...this.#config.signals
          .filter((item) => item.rules.some((rule) => rule.when.some((c) => c.kind === 'block' && c.blockId === block.id)))
          .map((item) => `signal ${item.name || UNNAMED}`),
      ];
      if (users.length > 0) throw new Error(`block ${block.name || UNNAMED} is used by ${[...new Set(users)].join(', ')}`);
    }
  }

  /** Records where a switch was put by hand; the version stays, so a draft can still be saved. */
  async setManualSwitch(x: number, y: number, position: Position): Promise<void> {
    const against = this.#holderAgainst([{ x, y }], position);
    if (against?.standing) throw new Error(`${cellLabel({ x, y })} is under ${this.#trainName(against.trainId)}`);
    if (against) throw new Error(`${cellLabel({ x, y })} is on the route of ${this.#trainName(against.trainId)}`);
    // Held and recorded so already: nothing to record.
    if (this.#engine.routeOfCell(x, y) !== null && this.#manualSwitch(x, y)?.manualPosition === position) {
      this.#engine.manualSwitchesChanged();
      return;
    }
    await this.#recordManualSwitch(x, y, position);
  }

  /**
   * The train that holds the switch in one of these cells and needs it in another position
   * (or in one it does not know), with that cell and whether the train stands on it; else null.
   */
  #holderAgainst(
    cells: Array<{ x: number; y: number }>, position: Position,
  ): { trainId: string; x: number; y: number; standing: boolean } | null {
    for (const { x, y } of cells) {
      const trainId = this.#engine.routeOfCell(x, y);
      if (trainId === null || this.#engine.neededPosition(x, y)?.position === position) continue;
      return { trainId, x, y, standing: this.#engine.standsOn(x, y) === trainId };
    }
    return null;
  }

  async #recordManualSwitch(x: number, y: number, position: Position): Promise<void> {
    await this.#serialise(async () => {
      const target = this.#manualSwitch(x, y);
      if (!target) throw new Error('no manual switch there');
      const cells = this.#layout.cells.map((cell) => (cell === target ? { ...cell, manualPosition: position } : cell));
      await this.#commitLayout(parseLayout({ ...this.#layout, cells }));
      // A train waiting for this position goes on without Done.
      this.#engine.manualSwitchesChanged();
    });
  }

  async setPin(pin: string | null): Promise<void> {
    await this.#edit((config) => ({ ...config, pin }));
  }

  checkPin(pin: string): boolean {
    const expected = this.#config.pin;
    if (expected === null) return true;
    return typeof pin === 'string' && timingSafeEqual(digest(pin), digest(expected));
  }

  dismissError(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.#errors.length) return;
    this.#errors.splice(index, 1);
    this.#changed();
  }

  // One edit at a time, so none is built on a config or layout that is about to be replaced.
  #serialise(job: () => Promise<void>): Promise<void> {
    const result = this.#edits.then(job);
    this.#edits = result.catch(() => {});
    return result;
  }

  async #edit(change: (config: Config) => Config): Promise<void> {
    let stops: Promise<void>[] = [];
    await this.#serialise(async () => {
      const next = parseConfig(change(this.#config), this.#infos, this.#config);
      // A problem that the saved config already has must not block every edit.
      let problems = this.#problems(next);
      if (problems.length) {
        const known = new Set(this.#problems(this.#config));
        problems = problems.filter((problem) => !known.has(problem));
      }
      if (problems.length) throw new Error(problems[0]);
      await this.#save(next);
      stops = this.#apply(next);
      this.#changed();
    });
    // Outside the queue: a motor that does not answer must not hold up the next edit.
    await Promise.all(stops);
  }

  /** What the drivers have against their part of `config`, each with the driver's id. */
  #problems(config: Config): string[] {
    return this.#drivers.flatMap((driver) => {
      // A driver with more than one problem puts each on its own line.
      const found = driver.check(partFor(config, driver.info.id));
      return found === null ? [] : found.split('\n').map((problem) => `${driver.info.id}: ${problem}`);
    });
  }

  /**
   * Makes `next` the current config and returns the stops that needed. Synchronous on purpose: no
   * command can get in between stopping a train with its old config and the new config.
   */
  #apply(next: Config): Promise<void>[] {
    const old = this.#config;
    const stops: Promise<void>[] = [];
    // A motor that no train points at any more could not be stopped, so stop it now.
    for (const train of old.trains) {
      const now = next.trains.find((t) => t.id === train.id);
      if (now && sameWiring(old, next, train, now)) continue;
      const { device, driver } = this.#deviceOf(old, train.deviceId)!;
      const moving = (this.#speeds.get(train.id) ?? 0) !== 0;
      this.#dropQueued(train.id);
      this.#supersede(train.id);
      this.#speeds.delete(train.id);
      this.#commanded.delete(train.id);
      if (!moving && !this.#ready(driver, device.id)) continue;
      // The driver still has the old config, and reads it before its first await.
      const stop = async () => driver.setSpeed(train, 0);
      stops.push(stop().catch((error: unknown) => this.#fail(error)));
    }
    // The position of a switch that is wired differently is not known.
    for (const item of old.switches) {
      const now = next.switches.find((s) => s.id === item.id);
      if (!now) {
        this.#positions.delete(item.id);
        continue;
      }
      const { switchFields } = this.#deviceOf(old, item.deviceId)!.driver.info;
      if (this.#positions.has(item.id) && !sameWiring(old, next, item, now, switchFields)) this.#positions.set(item.id, null);
    }
    // A light that is gone or wired differently is switched off with its old config, like a train.
    // A manual light that was on comes on again with its new config; the others follow the sync.
    const relight: LightConfig[] = [];
    for (const light of old.lights) {
      const now = next.lights.find((l) => l.id === light.id);
      const { device, driver } = this.#deviceOf(old, light.deviceId)!;
      if (now && sameWiring(old, next, light, now, driver.info.lightFields)) continue;
      const on = this.#lightOn.get(light.id) === true || this.#sent.get(light.id) === true;
      this.#lightTokens.set(light.id, {});
      this.#lightOn.delete(light.id);
      this.#sent.delete(light.id);
      this.#queues.delete(light.id);
      if (on && now && now.follow.kind === 'manual' && !signalOf(next, now.id)) relight.push(now);
      if (!on || !this.#ready(driver, device.id)) continue;
      const off = async () => driver.setLight(light, false);
      stops.push(off().catch((error: unknown) => this.#fail(error)));
    }
    for (const item of old.signals) {
      if (!next.signals.some((s) => s.id === item.id)) {
        this.#aspects.delete(item.id);
        this.#signalRuns.delete(item.id);
        this.#signalJobs.delete(item.id);
      }
    }
    this.#config = next;
    // Reported once every driver has its part: a report syncs the lights.
    const problems = this.#drivers.flatMap((driver) => this.#configure(driver, next) ?? []);
    for (const problem of problems) this.report(problem);
    // Queued behind the off; #send reports its own failure.
    for (const light of relight) stops.push(this.#send(light, true));
    return stops;
  }

  /** Stops one driver; one that fails or is late is reported. */
  async #stop(driver: Driver): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('no answer')), STOP_LIMIT_MS);
    });
    try {
      await Promise.race([driver.stopAll(), late]);
    } catch (error) {
      if (text(error) !== 'cancelled') this.report(`could not stop ${driver.info.id}: ${text(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  #reported(driver: Driver, switchId: string, position: Position | null): void {
    const item = this.#config.switches.find((s) => s.id === switchId);
    if (!item || this.#deviceOf(this.#config, item.deviceId)?.driver !== driver) return;
    this.#positions.set(switchId, position);
    this.#changed();
    this.#engine.switchPositionsChanged();
  }

  #deviceOf(config: Config, deviceId: string): { device: DeviceConfig; driver: Driver } | undefined {
    const device = config.devices.find((item) => item.id === deviceId);
    const driver = device && this.#drivers.find((item) => item.info.id === device.driver);
    return driver && { device: device!, driver };
  }

  #ready(driver: Driver, deviceId: string): boolean {
    return driver.status().devices[deviceId]?.ready ?? false;
  }

  async #commitLayout(next: Layout): Promise<void> {
    await this.#saveLayout(next);
    this.#layout = next;
    this.#changed();
  }

  #manualSwitch(x: number, y: number): Cell | undefined {
    return this.#layout.cells.find((cell) => cell.kind === 'manualSwitch' && cell.x === x && cell.y === y);
  }

  async #whileBusy(id: string, action: () => Promise<void>): Promise<void> {
    const job = { id };
    this.#busy.add(job);
    this.#changed();
    try {
      await action();
    } catch (error) {
      this.#fail(error);
    } finally {
      this.#busy.delete(job);
      this.#changed();
    }
  }

  #supersede(trainId: string): number {
    const call = (this.#latest.get(trainId) ?? 0) + 1;
    this.#latest.set(trainId, call);
    return call;
  }

  #fail(error: unknown): void {
    // What stopAll drops rejects with this; that is no failure.
    if (text(error) !== 'cancelled') this.report(text(error));
  }

  /** Shows the user something that went wrong. */
  report(message: string): void {
    this.#errors = [...this.#errors, message].slice(-MAX_ERRORS);
    this.#changed();
  }

  #world(): World {
    return {
      positions: Object.fromEntries(this.#positions),
      speeds: Object.fromEntries(this.#speeds),
      reserved: this.#engine.state().reserved,
    };
  }

  #aspectOf(item: SignalConfig, world: World): Aspect {
    if (item.mode === 'auto') return signalAspect(item, world);
    if (item.mode === 'manual') return this.#aspects.get(item.id) ?? 'stop';
    const { aspect } = this.#routeView(item, world);
    // Without a yellow light the train still goes.
    return aspect === 'caution' && item.lights.caution === undefined ? 'go' : aspect;
  }

  /** What a signal that follows the route sees; one that is not in the drawing shows stop. */
  #routeView(item: SignalConfig, world: World): RouteView {
    const placed = this.#layout.signals.find((s) => s.signalId === item.id);
    if (!placed) return { aspect: 'stop', passIn: null };
    return routeView(this.#layout, placed, this.#engine.runs(), world.reserved, world.positions);
  }

  /** Nothing else happens when a train passes a signal, so a timer puts it back to stop. */
  #setPassTimer(world: World): void {
    this.#clock.clearTimeout(this.#passTimer);
    this.#passTimer = undefined;
    const times = this.#config.signals.flatMap((item) => {
      const passIn = item.mode === 'route' ? this.#routeView(item, world).passIn : null;
      return passIn === null ? [] : [passIn];
    });
    if (times.length > 0) this.#passTimer = this.#clock.setTimeout(() => this.#changed(), Math.min(...times));
  }

  #followedName(follow: Follow): string {
    if (follow.kind === 'switch') return this.#config.switches.find((s) => s.id === follow.switchId)?.name ?? follow.switchId;
    if (follow.kind === 'train') return this.#config.trains.find((t) => t.id === follow.trainId)?.name ?? follow.trainId;
    return '';
  }

  /** Brings every signal light and following light to what it should be; manual lights keep theirs. */
  #syncLights(): void {
    if (this.#dark) return;
    const world = this.#world();
    this.#setPassTimer(world);
    for (const item of this.#config.signals) {
      const run = (this.#signalRuns.get(item.id) ?? 0) + 1;
      this.#signalRuns.set(item.id, run);
      this.#signalJobs.set(item.id, this.#showAspect(item, this.#aspectOf(item, world), run));
    }
    for (const light of this.#config.lights) {
      // A light in a signal is manual (the config makes sure), so it gives null here.
      const wanted = followWanted(light.follow, world);
      if (wanted !== null) void this.#send(light, wanted);
    }
  }

  /** The old aspect's lights off first; the new one on only once they are, and only for the latest run. */
  async #showAspect(item: SignalConfig, aspect: Aspect, run: number): Promise<void> {
    const wanted = aspectLights(item, aspect);
    const lights = Object.keys(wanted).flatMap((id) => this.#config.lights.filter((l) => l.id === id));
    const offs = lights.filter((light) => !wanted[light.id]);
    await Promise.all(offs.map((light) => this.#send(light, false)));
    if (this.#signalRuns.get(item.id) !== run) return;
    if (offs.some((light) => this.#lightOn.get(light.id))) return;
    await Promise.all(lights.filter((light) => wanted[light.id]).map((light) => this.#send(light, true)));
  }

  /**
   * Gives the driver `on` for a light, after the commands already queued for it. Does nothing (and
   * returns the queue) when that is what the light is, or is about to be; nothing either when its
   * device is not ready: the next sync after a driver change sends it.
   */
  #send(light: LightConfig, on: boolean): Promise<void> {
    const queued = this.#queues.get(light.id) ?? Promise.resolve();
    if (this.#dark) return queued;
    const known = this.#sent.get(light.id) ?? this.#lightOn.get(light.id) ?? false;
    if (known === on) return queued;
    const found = this.#deviceOf(this.#config, light.deviceId);
    if (!found || !this.#ready(found.driver, found.device.id)) return queued;
    const { driver } = found;
    this.#sent.set(light.id, on);
    let token = this.#lightTokens.get(light.id);
    if (!token) this.#lightTokens.set(light.id, (token = {}));
    const run = async () => {
      // Queued behind a command in flight: by now the light may be rewired, deleted or dark for good.
      if (this.#dark || this.#lightTokens.get(light.id) !== token) return;
      try {
        await driver.setLight(light, on);
      } catch (error) {
        if (this.#lightTokens.get(light.id) !== token) return;
        // Cancelled by a stop all: no error; the sync that stopAll runs at its end sends it again.
        if (text(error) === 'cancelled') {
          if (this.#sent.get(light.id) === on) this.#sent.delete(light.id);
        } else {
          this.report(text(error));
        }
        return;
      }
      if (this.#lightTokens.get(light.id) !== token) return;
      if (this.#sent.get(light.id) === on) this.#sent.delete(light.id);
      this.#lightOn.set(light.id, on);
      this.#changed();
    };
    const job = this.#queues.has(light.id) ? queued.then(run) : run();
    this.#queues.set(light.id, job);
    void job.finally(() => {
      if (this.#queues.get(light.id) === job) this.#queues.delete(light.id);
    });
    return job;
  }

  #changed(): void {
    this.#syncLights();
    if (this.#listeners.length === 0) return;
    const state = this.state();
    for (const cb of this.#listeners) cb(state);
  }
}
