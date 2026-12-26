import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseSettings } from './drivers/fields.ts';
import type { DeviceConfig, DriverInfo, Role, Settings, SwitchConfig, TrainConfig } from './drivers/types.ts';

export type { DeviceConfig, SwitchConfig, TrainConfig };

export interface Config {
  version: 2;
  drivers: Record<string, Settings>; // driverFields per driver id
  devices: DeviceConfig[];
  trains: TrainConfig[];
  switches: SwitchConfig[];
  pin: string | null;
}

const MAX_NAME_LENGTH = 40;

export function emptyConfig(): Config {
  return { version: 2, drivers: {}, devices: [], trains: [], switches: [], pin: null };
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

function parsePin(value: unknown): string | null {
  if (value !== null && (typeof value !== 'string' || !/^\d{4,8}$/.test(value))) throw invalid('pin');
  return value;
}

/**
 * Checks a version 2 config. `old` is the config it replaces, for secrets that are kept.
 * The cross-item rules of the drivers are not checked here.
 */
export function parseConfig(json: unknown, infos: readonly DriverInfo[], old?: Config): Config {
  const root = record(json, 'config');
  if (root.version !== 2) throw invalid('version');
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

  /** A train or a switch: its device's driver must have the role, and gives the fields. */
  const items = (role: Role, key: 'trains' | 'switches') =>
    list(root[key], key, (item, at): TrainConfig | SwitchConfig => {
      const deviceId = id(item.deviceId, `${at}.deviceId`);
      const device = devices.find((other) => other.id === deviceId);
      if (!device) throw invalid(`${at}.deviceId: no such device`);
      const info = infoOf(device.driver)!;
      if (!info.roles.includes(role)) throw invalid(`${at}.deviceId: driver ${info.id} has no ${key}`);
      const itemId = id(item.id, `${at}.id`);
      const before = old?.[key].find((other) => other.id === itemId && other.deviceId === deviceId);
      const fields = role === 'train' ? info.trainFields : info.switchFields;
      return {
        id: itemId,
        name: name(item.name, `${at}.name`),
        deviceId,
        settings: parseSettings(item.settings, fields, `${at}.settings`, before?.settings),
      };
    });

  return {
    version: 2,
    drivers,
    devices,
    trains: items('train', 'trains'),
    switches: items('switch', 'switches'),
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
    const power = integer(item.power, 1, 100, `${at}.power`);
    return {
      id: id(item.id, `${at}.id`),
      name: name(item.name, `${at}.name`),
      deviceId: boxId,
      settings: {
        output: aOrB(item.output, `${at}.output`),
        // Part 1 took any power; now it goes in steps of 5 from 10. Up, so a throw never gets weaker.
        power: Math.max(10, Math.ceil(power / 5) * 5),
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
  }));

  return { ...emptyConfig(), devices: [...boxes, ...hubs.values()], trains, switches, pin: parsePin(root.pin) };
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
 * A missing file gives an empty config. A part 1 file is converted and saved, after a copy of
 * it goes to `config.v1.json.bak`. An unusable file is moved to `<path>.bak`, with a warning.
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
  let old: boolean;
  try {
    const json: unknown = JSON.parse(content.toString('utf8'));
    old = !('version' in record(json, 'config'));
    config = parseConfig(old ? convertV1(json) : json, infos);
  } catch (error) {
    // A JSON syntax error quotes the file, which holds the PIN.
    const reason = error instanceof SyntaxError ? 'not valid JSON' : (error as Error).message;
    const warning = `Unusable config, moved to ${path}.bak (${reason})`;
    console.error(warning);
    await rename(path, `${path}.bak`);
    return { config: emptyConfig(), warning };
  }
  // Outside the try: a disk that cannot be written must not get a good file moved away.
  if (old) {
    await replace(join(dirname(path), 'config.v1.json.bak'), content);
    await saveConfig(path, config, infos);
  }
  return { config, warning: null };
}

/** Rejects an invalid config, which `loadConfig` would throw away on the next start. */
export async function saveConfig(path: string, config: Config, infos: readonly DriverInfo[]): Promise<void> {
  await replace(path, `${JSON.stringify(parseConfig(config, infos), null, 2)}
`);
}
