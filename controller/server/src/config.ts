import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { Output } from './hardware/aSeriesBox.ts';
import type { Port } from './hardware/hubs.ts';

export interface BoxConfig {
  id: string;
  name: string;
  kind: 'aseries';
}

export interface SwitchConfig {
  id: string;
  name: string;
  boxId: string;
  output: Output;
  power: number;
  ms: number;
  straightIsForward: boolean;
}

export interface TrainConfig {
  id: string;
  name: string;
  hubId: string;
  port: Port;
}

export interface Config {
  boxes: BoxConfig[];
  switches: SwitchConfig[];
  trains: TrainConfig[];
  pin: string | null;
}

const MAX_NAME_LENGTH = 40;

export function emptyConfig(): Config {
  return { boxes: [], switches: [], trains: [], pin: null };
}

export function newSwitch(id: string, boxId: string, output: Output): SwitchConfig {
  return { id, name: '', boxId, output, power: 60, ms: 50, straightIsForward: true };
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

export function parseConfig(json: unknown): Config {
  const root = record(json, 'config');
  const boxes = list(root.boxes, 'boxes', (box, at): BoxConfig => {
    if (box.kind !== 'aseries') throw invalid(`${at}.kind`);
    return { id: id(box.id, `${at}.id`), name: name(box.name, `${at}.name`), kind: box.kind };
  });
  const boxIds = new Set(boxes.map((box) => box.id));
  const switches = list(root.switches, 'switches', (item, at): SwitchConfig => {
    const boxId = id(item.boxId, `${at}.boxId`);
    if (!boxIds.has(boxId)) throw invalid(`${at}.boxId`);
    if (typeof item.straightIsForward !== 'boolean') throw invalid(`${at}.straightIsForward`);
    return {
      id: id(item.id, `${at}.id`),
      name: name(item.name, `${at}.name`),
      boxId,
      output: aOrB(item.output, `${at}.output`),
      power: integer(item.power, 1, 100, `${at}.power`),
      ms: integer(item.ms, 10, 2000, `${at}.ms`),
      straightIsForward: item.straightIsForward,
    };
  });
  const trains = list(root.trains, 'trains', (train, at): TrainConfig => ({
    id: id(train.id, `${at}.id`),
    name: name(train.name, `${at}.name`),
    hubId: id(train.hubId, `${at}.hubId`),
    port: aOrB(train.port, `${at}.port`),
  }));
  const pin = root.pin;
  if (pin !== null && (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin))) throw invalid('pin');
  return { boxes, switches, trains, pin };
}

/** A missing file gives an empty config; an unusable one is moved to `<path>.bak` first. */
export async function loadConfig(path: string): Promise<Config> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyConfig();
    throw error;
  }
  try {
    return parseConfig(JSON.parse(text));
  } catch (error) {
    // Not the error message: a JSON syntax error quotes the file, which holds the PIN.
    console.error(`Unusable config, moved to ${path}.bak (${(error as Error).name})`);
    await rename(path, `${path}.bak`);
    return emptyConfig();
  }
}

let saves = 0;

/**
 * Replaces the file in one step, so a power cut never leaves half a config.
 * Rejects an invalid config, which `loadConfig` would throw away on the next start.
 */
export async function saveConfig(path: string, config: Config): Promise<void> {
  const checked = parseConfig(config);
  const temporary = `${path}.${process.pid}.${++saves}.tmp`;
  try {
    // Only the owner may read it: it holds the PIN. Flushed before the rename makes it current.
    await writeFile(temporary, `${JSON.stringify(checked, null, 2)}\n`, { mode: 0o600, flush: true });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
