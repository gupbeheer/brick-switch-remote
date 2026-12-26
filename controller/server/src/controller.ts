import { createHash, timingSafeEqual } from 'node:crypto';
import { parseConfig } from './config.ts';
import type { Config } from './config.ts';
import { blankSecrets } from './drivers/fields.ts';
import type {
  DeviceConfig, DeviceStatus, Driver, DriverConfig, DriverInfo, Field, Settings, SwitchConfig, TrainConfig,
} from './drivers/types.ts';
import type { Cell, Layout } from './layout/geometry.ts';
import { parseLayout } from './layout/layout.ts';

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
  /** Ids of the switches and devices with a command in progress. */
  busy: string[];
  errors: string[];
}

/** How long `stopAll` waits for a driver. */
const STOP_LIMIT_MS = 1000;
const MAX_ERRORS = 20;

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
 * Whether a train or switch still drives the same thing in the same way; names do not count, and
 * neither do the tuning fields among `fields`.
 */
function sameWiring(
  old: Config,
  next: Config,
  a: TrainConfig | SwitchConfig,
  b: TrainConfig | SwitchConfig,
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
    lights: [],
  };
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
  /** Number of the latest speed command per train. */
  #latest = new Map<string, number>();
  #positions = new Map<string, Position | null>();
  #busy = new Set<{ id: string }>();
  #errors: string[] = [];
  #listeners: ((s: State) => void)[] = [];
  #edits: Promise<unknown> = Promise.resolve();

  constructor(deps: {
    config: Config;
    layout: Layout;
    drivers: Driver[];
    save: (c: Config) => Promise<void>;
    saveLayout: (l: Layout) => Promise<void>;
    /** Why the saved layout could not be used. */
    layoutWarning?: string | null;
  }) {
    this.#drivers = deps.drivers;
    this.#infos = deps.drivers.map((driver) => driver.info);
    // Fills in the defaults of driver settings that a new config does not have yet.
    this.#config = parseConfig(deps.config, this.#infos);
    this.#save = deps.save;
    this.#layout = deps.layout;
    this.#saveLayout = deps.saveLayout;
    if (deps.layoutWarning) this.#errors.push(deps.layoutWarning);
    this.#errors.push(...this.#problems(this.#config));
    for (const driver of this.#drivers) {
      driver.onChange(() => this.#changed());
      driver.onPosition((switchId, position) => this.#reported(driver, switchId, position));
      driver.onFault?.((fault) => {
        if (fault.stopAll) void this.stopAll(fault.message);
        else this.report(fault.message);
      });
      driver.configure(partFor(this.#config, driver.info.id));
    }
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
    const results = await Promise.allSettled(this.#drivers.map(async (driver) => driver.close()));
    for (const result of results) if (result.status === 'rejected') console.error('Close failed', result.reason);
  }

  state(): State {
    const { pin, ...config } = this.#config;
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
        hasPin: pin !== null,
      },
      layout: this.#layout,
      drivers: this.#infos,
      devices: Object.assign({}, ...statuses.map(({ devices }) => devices)) as Record<string, DeviceStatus>,
      found: Object.fromEntries(statuses.map(({ id, found }) => [id, found])),
      secretsSet,
      speeds: Object.fromEntries(this.#speeds),
      switchPositions: Object.fromEntries(this.#positions),
      busy: [...new Set([...this.#busy].map(({ id }) => id))],
      errors: this.#errors,
    });
  }

  onChange(cb: (s: State) => void): void {
    this.#listeners.push(cb);
  }

  async setSpeed(trainId: string, percent: number): Promise<void> {
    const train = this.#config.trains.find((t) => t.id === trainId);
    if (!train) return this.report('unknown train');
    if (!Number.isFinite(percent)) return this.report('invalid speed');
    const { device, driver } = this.#deviceOf(this.#config, train.deviceId)!;
    if (!this.#ready(driver, device.id)) return this.report(`${device.name} is not ready`);
    const speed = Math.max(-100, Math.min(100, percent));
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
    const item = this.#config.switches.find((s) => s.id === switchId);
    if (!item) return this.report('unknown switch');
    if (position !== 'straight' && position !== 'turn') return this.report('invalid position');
    const { device, driver } = this.#deviceOf(this.#config, item.deviceId)!;
    if (!this.#ready(driver, device.id)) return this.report(`${device.name} is not ready`);
    // Unknown until the driver says the switch is there.
    this.#positions.set(switchId, null);
    await this.#whileBusy(switchId, async () => {
      try {
        await driver.throwSwitch(item, position);
      } catch (error) {
        this.#positions.set(switchId, null);
        throw error;
      }
      this.#positions.set(switchId, position);
    });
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
    for (const train of this.#config.trains) {
      this.#supersede(train.id);
      this.#speeds.set(train.id, 0);
    }
    // All at once: a slow driver must not delay the others.
    const stops = this.#drivers.map((driver) => this.#stop(driver));
    this.#busy.clear();
    if (reason === undefined) this.#changed();
    else this.report(reason);
    await Promise.all(stops);
  }

  async saveDevice(device: DeviceConfig): Promise<void> {
    await this.#edit((config) => ({ ...config, devices: upsert(config.devices, device) }));
  }

  async deleteDevice(id: string): Promise<void> {
    await this.#edit((config) => {
      if ([...config.trains, ...config.switches].some((item) => item.deviceId === id)) {
        throw new Error('device still has trains or switches');
      }
      return { ...config, devices: without(config.devices, id) };
    });
  }

  async saveDriverSettings(driver: string, settings: Settings): Promise<void> {
    await this.#edit((config) => ({ ...config, drivers: { ...config.drivers, [driver]: settings } }));
  }

  async saveTrain(t: TrainConfig): Promise<void> {
    await this.#edit((config) => ({ ...config, trains: upsert(config.trains, t) }));
  }

  async deleteTrain(id: string): Promise<void> {
    await this.#edit((config) => ({ ...config, trains: without(config.trains, id) }));
  }

  async saveSwitch(s: SwitchConfig): Promise<void> {
    await this.#edit((config) => ({ ...config, switches: upsert(config.switches, s) }));
  }

  async deleteSwitch(id: string): Promise<void> {
    await this.#edit((config) => {
      if (this.#layout.cells.some((cell) => cell.switchId === id)) throw new Error('switch is used in the track layout');
      return { ...config, switches: without(config.switches, id) };
    });
  }

  /** Replaces the layout, if `baseVersion` is still the current one. */
  async saveLayout(layout: unknown, baseVersion: number): Promise<void> {
    await this.#serialise(async () => {
      if (baseVersion !== this.#layout.version) throw new Error('the layout was changed elsewhere');
      const next = parseLayout(layout, new Set(this.#config.switches.map((s) => s.id)));
      // The server knows where the manual switches are; a draft may be older than the last tap.
      for (const cell of next.cells) {
        if (cell.kind === 'manualSwitch') cell.manualPosition = this.#manualSwitch(cell.x, cell.y)?.manualPosition ?? null;
      }
      await this.#commitLayout({ ...next, version: this.#layout.version + 1 });
    });
  }

  /** Records where a switch was put by hand; the version stays, so a draft can still be saved. */
  async setManualSwitch(x: number, y: number, position: Position): Promise<void> {
    await this.#serialise(async () => {
      const target = this.#manualSwitch(x, y);
      if (!target) throw new Error('no manual switch there');
      const cells = this.#layout.cells.map((cell) => (cell === target ? { ...cell, manualPosition: position } : cell));
      await this.#commitLayout(parseLayout({ ...this.#layout, cells }));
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
      this.#supersede(train.id);
      this.#speeds.delete(train.id);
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
    this.#config = next;
    for (const driver of this.#drivers) driver.configure(partFor(next, driver.info.id));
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

  #changed(): void {
    if (this.#listeners.length === 0) return;
    const state = this.state();
    for (const cb of this.#listeners) cb(state);
  }
}
