import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { backupPath } from './backup.ts';
import { parseSettings, sensorFieldsOf } from './drivers/fields.ts';
import type {
  Condition,
  DeviceConfig,
  DriverInfo,
  Follow,
  LightConfig,
  PlanConfig,
  Role,
  SensorConfig,
  Settings,
  SignalConfig,
  Step,
  SwitchConfig,
  Timing,
  TrainConfig,
} from './drivers/types.ts';
import { DEFAULT_CLASS_SPEEDS, SPEED_CLASSES } from './layout/geometry.ts';
import { ASPECTS } from './lights.ts';

export { DEFAULT_CLASS_SPEEDS };
export type { DeviceConfig, LightConfig, PlanConfig, SensorConfig, SignalConfig, SwitchConfig, TrainConfig };
export const DEFAULT_MARGIN_MS = 2000;

export interface Config {
  version: 5;
  drivers: Record<string, Settings>; // driverFields per driver id
  devices: DeviceConfig[];
  trains: TrainConfig[];
  switches: SwitchConfig[];
  lights: LightConfig[];
  sensors: SensorConfig[];
  signals: SignalConfig[];
  plans: PlanConfig[]; // at most one per train
  engine: { marginMs: number }; // how long a block stays reserved after its train left it
  pin: string | null;
}

const MAX_NAME_LENGTH = 40;
const POSITIONS = ['straight', 'turn'] as const;
const TRAIN_STATES = ['moving', 'stopped'] as const;
const BLOCK_STATES = ['reserved', 'free'] as const;
const MAX_MARGIN_MS = 10_000;
const MAX_WAIT_SECONDS = 3600;
/** A cell and a point on its edge: "x,y,point". */
const PORT_KEY = /^\d+,\d+,[0-7]$/;

export function emptyConfig(): Config {
  return {
    version: 5,
    drivers: {},
    devices: [],
    trains: [],
    switches: [],
    lights: [],
    sensors: [],
    signals: [],
    plans: [],
    engine: { marginMs: DEFAULT_MARGIN_MS },
    pin: null,
  };
}

function invalid(field: string): Error {
  return new Error(`invalid config: ${field}`);
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(field);
  return value as Record<string, unknown>;
}

function list<T extends { id: string }>(
  value: unknown,
  field: string,
  parse: (item: Record<string, unknown>, at: string) => T,
): T[] {
  if (!Array.isArray(value)) throw invalid(field);
  const ids = new Set<string>();
  return value.map((item, i) => {
    const at = `${field}[${i}]`;
    const parsed = parse(record(item, at), at);
    if (ids.has(parsed.id)) throw invalid(`${at}.id: duplicate`);
    ids.add(parsed.id);
    return parsed;
  });
}

function id(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '') throw invalid(field);
  return value;
}

function name(value: unknown, field: string): string {
  if (typeof value !== 'string') throw invalid(field);
  // By code point, so an emoji is never cut in half.
  return Array.from(value.trim()).slice(0, MAX_NAME_LENGTH).join('').trim();
}

function aOrB(value: unknown, field: string): 'A' | 'B' {
  if (value !== 'A' && value !== 'B') throw invalid(field);
  return value;
}

function integer(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw invalid(field);
  return value;
}

function oneOf<T extends string>(value: unknown, options: readonly T[], field: string): T {
  if (!options.includes(value as T)) throw invalid(field);
  return value as T;
}

/** The id of one of `items`. */
function reference(value: unknown, items: readonly { id: string }[], kind: string, field: string): string {
  const found = items.find((item) => item.id === value);
  if (!found) throw invalid(`${field}: no such ${kind}`);
  return found.id;
}

/** What follow rules and signal rules can look at. */
interface Targets {
  switches: readonly SwitchConfig[];
  trains: readonly TrainConfig[];
}

function parseFollow(value: unknown, at: string, { switches, trains }: Targets): Follow {
  const follow = record(value, at);
  const kind = oneOf(follow.kind, ['manual', 'switch', 'train'], `${at}.kind`);
  switch (kind) {
    case 'manual':
      return { kind };
    case 'switch':
      return {
        kind,
        switchId: reference(follow.switchId, switches, 'switch', `${at}.switchId`),
        onWhen: oneOf(follow.onWhen, POSITIONS, `${at}.onWhen`),
      };
    case 'train':
      return {
        kind,
        trainId: reference(follow.trainId, trains, 'train', `${at}.trainId`),
        onWhen: oneOf(follow.onWhen, TRAIN_STATES, `${at}.onWhen`),
      };
  }
}

function parseCondition(value: unknown, at: string, { switches, trains }: Targets): Condition {
  const condition = record(value, at);
  const kind = oneOf(condition.kind, ['switch', 'train', 'block'], `${at}.kind`);
  // The block is in the layout, which the config never sees.
  if (kind === 'block') {
    return { kind, blockId: id(condition.blockId, `${at}.blockId`), state: oneOf(condition.state, BLOCK_STATES, `${at}.state`) };
  }
  if (kind === 'switch') {
    return {
      kind,
      switchId: reference(condition.switchId, switches, 'switch', `${at}.switchId`),
      position: oneOf(condition.position, POSITIONS, `${at}.position`),
    };
  }
  return {
    kind,
    trainId: reference(condition.trainId, trains, 'train', `${at}.trainId`),
    state: oneOf(condition.state, TRAIN_STATES, `${at}.state`),
  };
}

function parseRules(value: unknown, at: string, targets: Targets): SignalConfig['rules'] {
  if (!Array.isArray(value)) throw invalid(at);
  return value.map((item, i) => {
    const rule = record(item, `${at}[${i}]`);
    const aspect = oneOf(rule.aspect, ASPECTS, `${at}[${i}].aspect`);
    const when = `${at}[${i}].when`;
    if (!Array.isArray(rule.when)) throw invalid(when);
    return { aspect, when: rule.when.map((condition, j) => parseCondition(condition, `${when}[${j}]`, targets)) };
  });
}

/** A light shows one aspect of one signal, and nothing else switches it. */
function parseSignals(value: unknown, lights: readonly LightConfig[], targets: Targets): SignalConfig[] {
  const takenBy = new Map<string, string>(); // light id to signal name
  return list(value, 'signals', (signal, at): SignalConfig => {
    const signalId = id(signal.id, `${at}.id`);
    const signalName = name(signal.name, `${at}.name`);
    const given = record(signal.lights, `${at}.lights`);
    const aspects: SignalConfig['lights'] = {};
    for (const [key, lightId] of Object.entries(given)) {
      const field = `${at}.lights.${key}`;
      const aspect = ASPECTS.find((item) => item === key);
      if (!aspect) throw invalid(`${field}: unknown aspect`);
      const light = lights.find((item) => item.id === lightId);
      if (!light) throw invalid(`${field}: no such light`);
      const other = takenBy.get(light.id);
      if (other !== undefined) throw invalid(`${field}: already in signal ${other}`);
      if (light.follow.kind !== 'manual') throw invalid(`${field}: light follows something`);
      takenBy.set(light.id, signalName || signalId);
      aspects[aspect] = light.id;
    }
    if (Object.keys(aspects).length === 0) throw invalid(`${at}.lights: at least one light`);
    return {
      id: signalId,
      name: signalName,
      lights: aspects,
      mode: oneOf(signal.mode, ['manual', 'auto', 'route'], `${at}.mode`),
      rules: parseRules(signal.rules, `${at}.rules`, targets),
    };
  });
}

function portKey(value: unknown, field: string): string {
  if (typeof value !== 'string' || !PORT_KEY.test(value)) throw invalid(field);
  return value;
}

function parseTiming(value: unknown, at: string): Timing {
  const timing = record(value, at);
  const blockId = id(timing.blockId, `${at}.blockId`);
  const kind = oneOf(timing.kind, ['block', 'stop', 'start'], `${at}.kind`);
  const from = portKey(timing.from, `${at}.from`);
  if (kind === 'stop' && timing.to !== null) throw invalid(`${at}.to`);
  const to = kind === 'stop' ? null : portKey(timing.to, `${at}.to`);
  const ms = integer(timing.ms, 1, Number.MAX_SAFE_INTEGER, `${at}.ms`);
  // Optional, so a file from before test mode loads as it is.
  const { estimated = false } = timing;
  if (typeof estimated !== 'boolean') throw invalid(`${at}.estimated`);
  return estimated ? { blockId, kind, from, to, ms, estimated } : { blockId, kind, from, to, ms };
}

/** The fields of a train that no driver knows; a missing one gets its default. */
function parseTrain(train: Record<string, unknown>, at: string) {
  const { classSpeeds = DEFAULT_CLASS_SPEEDS, timings = [], timingsStale = false } = train;
  const speeds = record(classSpeeds, `${at}.classSpeeds`);
  if (!Array.isArray(timings)) throw invalid(`${at}.timings`);
  if (typeof timingsStale !== 'boolean') throw invalid(`${at}.timingsStale`);
  return {
    classSpeeds: Object.fromEntries(
      SPEED_CLASSES.map((key) => [key, integer(speeds[key], 1, 100, `${at}.classSpeeds.${key}`)]),
    ) as TrainConfig['classSpeeds'],
    timings: timings.map((timing, i) => parseTiming(timing, `${at}.timings[${i}]`)),
    timingsStale,
  };
}

function parseStep(value: unknown, at: string): Step {
  const step = record(value, at);
  const kind = oneOf(step.kind, ['driveTo', 'wait', 'reverse'], `${at}.kind`);
  switch (kind) {
    case 'driveTo':
      return { kind, blockId: id(step.blockId, `${at}.blockId`) };
    case 'wait':
      return { kind, seconds: integer(step.seconds, 1, MAX_WAIT_SECONDS, `${at}.seconds`) };
    case 'reverse':
      return { kind };
  }
}

function parsePlans(value: unknown, trains: readonly TrainConfig[]): PlanConfig[] {
  if (!Array.isArray(value)) throw invalid('plans');
  const planned = new Set<string>();
  return value.map((item, i): PlanConfig => {
    const at = `plans[${i}]`;
    const plan = record(item, at);
    const trainId = reference(plan.trainId, trains, 'train', `${at}.trainId`);
    if (planned.has(trainId)) throw invalid(`${at}.trainId: duplicate`);
    planned.add(trainId);
    if (!Array.isArray(plan.steps)) throw invalid(`${at}.steps`);
    if (typeof plan.repeat !== 'boolean') throw invalid(`${at}.repeat`);
    return { trainId, steps: plan.steps.map((step, j) => parseStep(step, `${at}.steps[${j}]`)), repeat: plan.repeat };
  });
}

function parseEngine(value: unknown): Config['engine'] {
  return { marginMs: integer(record(value, 'engine').marginMs, 0, MAX_MARGIN_MS, 'engine.marginMs') };
}

function parsePin(value: unknown): string | null {
  if (value !== null && (typeof value !== 'string' || !/^\d{4,8}$/.test(value))) throw invalid('pin');
  return value;
}

/**
 * Checks a version 5 config. `old` is the config it replaces, for secrets that are kept.
 * The cross-item rules of the drivers are not checked here.
 */
export function parseConfig(json: unknown, infos: readonly DriverInfo[], old?: Config): Config {
  const root = record(json, 'config');
  if (root.version !== 5) throw invalid('version');
  const infoOf = (driver: unknown) => infos.find((info) => info.id === driver);

  const given = record(root.drivers, 'drivers');
  const unknown = Object.keys(given).find((key) => !infoOf(key));
  if (unknown !== undefined) throw invalid(`drivers.${unknown}: unknown driver`);
  const drivers: Record<string, Settings> = {};
  for (const info of infos) {
    if (info.driverFields.length === 0) continue;
    const settings = Object.hasOwn(given, info.id) ? given[info.id] : {};
    drivers[info.id] = parseSettings(settings, info.driverFields, `drivers.${info.id}`, old?.drivers[info.id]);
  }

  const devices = list(root.devices, 'devices', (device, at): DeviceConfig => {
    const info = infoOf(device.driver);
    if (!info) throw invalid(`${at}.driver: unknown driver`);
    const deviceId = id(device.id, `${at}.id`);
    const before = old?.devices.find((item) => item.id === deviceId && item.driver === info.id);
    return {
      id: deviceId,
      name: name(device.name, `${at}.name`),
      driver: info.id,
      settings: parseSettings(device.settings, info.deviceFields, `${at}.settings`, before?.settings),
    };
  });

  /** A train, switch, light or sensor: its device's driver must have the role, and gives the fields. */
  const items = <Extra extends object>(
    role: Role,
    key: 'trains' | 'switches' | 'lights' | 'sensors',
    more: (item: Record<string, unknown>, at: string) => Extra,
  ) =>
    list(root[key], key, (item, at) => {
      const deviceId = id(item.deviceId, `${at}.deviceId`);
      const device = devices.find((other) => other.id === deviceId);
      if (!device) throw invalid(`${at}.deviceId: no such device`);
      const info = infoOf(device.driver)!;
      if (!info.roles.includes(role)) throw invalid(`${at}.deviceId: driver ${info.id} has no ${key}`);
      const itemId = id(item.id, `${at}.id`);
      const before = old?.[key].find((other) => other.id === itemId && other.deviceId === deviceId);
      const fields = {
        train: info.trainFields,
        switch: info.switchFields,
        light: info.lightFields,
        sensor: sensorFieldsOf(info),
      }[role];
      return {
        id: itemId,
        name: name(item.name, `${at}.name`),
        deviceId,
        settings: parseSettings(item.settings, fields, `${at}.settings`, before?.settings),
        ...more(item, at),
      };
    });

  const trains = items('train', 'trains', parseTrain);
  const switches = items('switch', 'switches', () => ({}));
  const targets = { trains, switches };
  const lights = items('light', 'lights', (item, at) => ({ follow: parseFollow(item.follow, `${at}.follow`, targets) }));
  const sensors = items('sensor', 'sensors', () => ({}));

  return {
    version: 5,
    drivers,
    devices,
    trains,
    switches,
    lights,
    sensors,
    signals: parseSignals(root.signals, lights, targets),
    plans: parsePlans(root.plans === undefined ? [] : root.plans, trains),
    engine: parseEngine(root.engine === undefined ? { marginMs: DEFAULT_MARGIN_MS } : root.engine),
    pin: parsePin(root.pin),
  };
}

/** A config from part 1, which has no version: boxes and hubs become devices. */
export function convertV1(json: unknown): Config {
  const root = record(json, 'config');
  if ('version' in root) throw invalid('version');
  const boxes = list(root.boxes, 'boxes', (box, at): DeviceConfig => {
    if (box.kind !== 'aseries') throw invalid(`${at}.kind`);
    return { id: id(box.id, `${at}.id`), name: name(box.name, `${at}.name`), driver: 'aseries', settings: {} };
  });
  const boxIds = new Set(boxes.map((box) => box.id));
  const switches = list(root.switches, 'switches', (item, at): SwitchConfig => {
    const boxId = id(item.boxId, `${at}.boxId`);
    if (!boxIds.has(boxId)) throw invalid(`${at}.boxId`);
    if (typeof item.straightIsForward !== 'boolean') throw invalid(`${at}.straightIsForward`);
    return {
      id: id(item.id, `${at}.id`),
      name: name(item.name, `${at}.name`),
      deviceId: boxId,
      settings: {
        output: aOrB(item.output, `${at}.output`),
        power: integer(item.power, 1, 100, `${at}.power`),
        ms: integer(item.ms, 10, 2000, `${at}.ms`),
        straightIsForward: item.straightIsForward,
      },
    };
  });

  const hubs = new Map<string, DeviceConfig>();
  let number = 0;
  const hubDevice = (hubId: string): DeviceConfig => {
    let device = hubs.get(hubId);
    if (!device) {
      do number++;
      while (boxIds.has(`hub-${number}`));
      device = { id: `hub-${number}`, name: name(hubId, 'hubId'), driver: 'poweredUp', settings: { hubId } };
      hubs.set(hubId, device);
    }
    return device;
  };
  const trains = list(root.trains, 'trains', (train, at): TrainConfig => ({
    id: id(train.id, `${at}.id`),
    name: name(train.name, `${at}.name`),
    deviceId: hubDevice(id(train.hubId, `${at}.hubId`)).id,
    settings: { port: aOrB(train.port, `${at}.port`) },
    ...parseTrain({}, at),
  }));

  return { ...emptyConfig(), devices: [...boxes, ...hubs.values()], trains, switches, pin: parsePin(root.pin) };
}

/** Version 3 had no plans and no engine settings; `parseConfig` fills the new train fields. */
function toVersionFour(root: Record<string, unknown>): Record<string, unknown> {
  return { ...root, version: 4, plans: [], engine: { marginMs: DEFAULT_MARGIN_MS } };
}

/** Version 4 had no sensors. */
function toVersionFive(root: Record<string, unknown>): Record<string, unknown> {
  return { ...root, version: 5, sensors: [] };
}

let saves = 0;

/** Replaces the file in one step, so a power cut never leaves half a file. */
async function replace(path: string, content: string | Buffer): Promise<void> {
  const temporary = `${path}.${process.pid}.${++saves}.tmp`;
  try {
    // Only the owner may read it: it holds the PIN. Flushed before the rename makes it current.
    await writeFile(temporary, content, { mode: 0o600, flush: true });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * A missing file gives an empty config. A part 1 file or one of version 2, 3 or 4 is converted and
 * saved, after a copy of it goes to `config.v1.json.bak`, `config.v2.json.bak`,
 * `config.v3.json.bak` or `config.v4.json.bak` (only the v1 copy is ever overwritten).
 * An unusable file is moved aside (see `backupPath`), with a warning.
 */
export async function loadConfig(
  path: string,
  infos: readonly DriverInfo[],
): Promise<{ config: Config; warning: string | null }> {
  let content: Buffer;
  try {
    content = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { config: emptyConfig(), warning: null };
    throw error;
  }
  let config: Config;
  let converted: 1 | 2 | 3 | 4 | null = null;
  try {
    let json: unknown = JSON.parse(content.toString('utf8'));
    const root = record(json, 'config');
    if (!('version' in root)) {
      converted = 1;
      json = convertV1(json);
    } else if (root.version === 2) {
      converted = 2;
      json = toVersionFive(toVersionFour({ ...root, lights: [], signals: [] }));
    } else if (root.version === 3) {
      converted = 3;
      json = toVersionFive(toVersionFour(root));
    } else if (root.version === 4) {
      converted = 4;
      json = toVersionFive(root);
    }
    config = parseConfig(json, infos);
  } catch (error) {
    // A JSON syntax error quotes the file, which holds the PIN.
    const reason = error instanceof SyntaxError ? 'not valid JSON' : (error as Error).message;
    const backup = await backupPath(path);
    const warning = `Unusable config, moved to ${backup} (${reason})`;
    console.error(warning);
    await rename(path, backup);
    return { config: emptyConfig(), warning };
  }
  // Outside the try: a disk that cannot be written must not get a good file moved away.
  if (converted !== null) {
    const copy = join(dirname(path), `config.v${converted}.json`);
    await replace(converted === 1 ? `${copy}.bak` : await backupPath(copy), content);
    await saveConfig(path, config, infos);
  }
  return { config, warning: null };
}

/** Rejects an invalid config, which `loadConfig` would throw away on the next start. */
export async function saveConfig(path: string, config: Config, infos: readonly DriverInfo[]): Promise<void> {
  await replace(path, `${JSON.stringify(parseConfig(config, infos), null, 2)}
`);
}
