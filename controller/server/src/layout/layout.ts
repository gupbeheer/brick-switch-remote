// Checks, reads and writes the layout file.
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { backupPath } from '../backup.ts';
import {
  BLOCK_COLORS, GRID_DEFAULT, GRID_MAX, GRID_MIN, PLAIN_TRACK, SPEED_CLASSES, SYMBOL_KINDS, cellLabel, points,
  type Block, type Cell, type Lamp, type Layout, type LayoutSensor, type LayoutSignal, type Point, type StopPoint,
} from './geometry.ts';

const MAX_NAME_LENGTH = 40;
const MAX_STOP_POINTS = 2;

export function emptyLayout(): Layout {
  return { version: 0, ...GRID_DEFAULT, cells: [], blocks: [], lamps: [], signals: [], sensors: [] };
}

function invalid(field: string, reason: string): Error {
  return new Error(`${field}: ${reason}`);
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(field, 'must be an object');
  return value as Record<string, unknown>;
}

function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw invalid(field, 'must be a list');
  return value;
}

function integer(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(field, `must be ${min}..${max}`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (!allowed.includes(value as T)) throw invalid(field, `must be one of ${allowed.join(', ')}`);
  return value as T;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '') throw invalid(field, 'must be a non-empty text');
  return value;
}

function blockName(value: unknown, field: string): string {
  // By code point, so an emoji is never cut in half.
  const trimmed = typeof value === 'string'
    ? Array.from(value.trim()).slice(0, MAX_NAME_LENGTH).join('').trim()
    : '';
  return text(trimmed, field);
}

const key = (x: number, y: number): string => `${x},${y}`;

function parseCell(value: unknown, at: string, width: number, height: number): Cell {
  const item = record(value, at);
  const kind = oneOf(item.kind, SYMBOL_KINDS, `${at}.kind`);
  const cell: Cell = {
    x: integer(item.x, 0, width - 1, `${at}.x`),
    y: integer(item.y, 0, height - 1, `${at}.y`),
    kind,
    rotation: integer(item.rotation, 0, 7, `${at}.rotation`) as Point,
  };
  if (kind === 'switch' || kind === 'manualSwitch') {
    cell.hand = oneOf(item.hand, ['left', 'right'], `${at}.hand`);
  } else if (item.hand !== undefined) {
    throw invalid(`${at}.hand`, 'only on a switch');
  }
  if (item.switchId !== undefined) {
    if (kind !== 'switch') throw invalid(`${at}.switchId`, 'only on a motorised switch');
    cell.switchId = text(item.switchId, `${at}.switchId`);
  }
  if (item.manualPosition !== undefined) {
    if (kind !== 'manualSwitch') throw invalid(`${at}.manualPosition`, 'only on a manual switch');
    cell.manualPosition = item.manualPosition === null
      ? null
      : oneOf(item.manualPosition, ['straight', 'turn'], `${at}.manualPosition`);
  }
  return cell;
}

/**
 * Returns a checked copy without extra fields, or throws an error naming the bad field.
 * With `switchIds`, every linked switch must be one of them; with `links`, every lamp's light
 * and every signal must be too, and with `links.sensorNames` (id to name) every sensor.
 */
export function parseLayout(
  json: unknown,
  switchIds?: ReadonlySet<string>,
  links?: {
    lightIds: ReadonlySet<string>;
    signalIds: ReadonlySet<string>;
    sensorNames?: ReadonlyMap<string, string>;
  },
): Layout {
  const root = record(json, 'layout');
  const version = integer(root.version, 0, Number.MAX_SAFE_INTEGER, 'version');
  const width = integer(root.width, GRID_MIN, GRID_MAX, 'width');
  const height = integer(root.height, GRID_MIN, GRID_MAX, 'height');

  const track = new Map<string, Cell>();
  const linked = new Set<string>();
  const cells = list(root.cells, 'cells').map((value, i) => {
    const at = `cells[${i}]`;
    const cell = parseCell(value, at, width, height);
    if (track.has(key(cell.x, cell.y))) throw invalid(at, 'duplicate position');
    track.set(key(cell.x, cell.y), cell);
    const { switchId } = cell;
    if (switchId !== undefined) {
      if (switchIds && !switchIds.has(switchId)) throw invalid(`${at}.switchId`, 'no such switch');
      if (linked.has(switchId)) throw invalid(`${at}.switchId`, 'already linked to another cell');
      linked.add(switchId);
    }
    return cell;
  });

  // Files from before lights have neither list.
  const lit = new Set<string>();
  const lampSquares = new Set<string>();
  const lamps = list(root.lamps === undefined ? [] : root.lamps, 'lamps').map((value, i): Lamp => {
    const at = `lamps[${i}]`;
    const item = record(value, at);
    const x = integer(item.x, 0, width - 1, `${at}.x`);
    const y = integer(item.y, 0, height - 1, `${at}.y`);
    if (lampSquares.has(key(x, y))) throw invalid(at, 'duplicate position');
    lampSquares.add(key(x, y));
    const lightId = text(item.lightId, `${at}.lightId`);
    if (links && !links.lightIds.has(lightId)) throw invalid(`${at}.lightId`, 'no such light');
    if (lit.has(lightId)) throw invalid(`${at}.lightId`, 'already on another lamp');
    lit.add(lightId);
    return { x, y, lightId };
  });

  const placed = new Set<string>();
  const signalSquares = new Set<string>();
  const signals = list(root.signals === undefined ? [] : root.signals, 'signals').map((value, i): LayoutSignal => {
    const at = `signals[${i}]`;
    const item = record(value, at);
    const x = integer(item.x, 0, width - 1, `${at}.x`);
    const y = integer(item.y, 0, height - 1, `${at}.y`);
    if (!track.has(key(x, y))) throw invalid(at, 'no track there');
    if (signalSquares.has(key(x, y))) throw invalid(at, 'duplicate position');
    signalSquares.add(key(x, y));
    const signalId = text(item.signalId, `${at}.signalId`);
    if (links && !links.signalIds.has(signalId)) throw invalid(`${at}.signalId`, 'no such signal');
    if (placed.has(signalId)) throw invalid(`${at}.signalId`, 'already on another square');
    placed.add(signalId);
    return { x, y, signalId, toward: integer(item.toward, 0, 7, `${at}.toward`) as Point };
  });

  const ids = new Set<string>();
  const taken = new Set<string>();
  const blocks = list(root.blocks, 'blocks').map((value, i): Block => {
    const at = `blocks[${i}]`;
    const item = record(value, at);
    const id = text(item.id, `${at}.id`);
    if (ids.has(id)) throw invalid(`${at}.id`, 'duplicate');
    ids.add(id);

    const own = new Set<string>();
    const blockCells = list(item.cells, `${at}.cells`).map((entry, j) => {
      const where = `${at}.cells[${j}]`;
      const cell = record(entry, where);
      const x = integer(cell.x, 0, width - 1, `${where}.x`);
      const y = integer(cell.y, 0, height - 1, `${where}.y`);
      if (!track.has(key(x, y))) throw invalid(where, 'no track there');
      if (taken.has(key(x, y))) throw invalid(where, 'already in a block');
      taken.add(key(x, y));
      own.add(key(x, y));
      return { x, y };
    });

    const stops = list(item.stopPoints, `${at}.stopPoints`);
    if (stops.length > MAX_STOP_POINTS) throw invalid(`${at}.stopPoints`, `at most ${MAX_STOP_POINTS}`);
    const seen = new Set<string>();
    const stopPoints = stops.map((entry, j): StopPoint => {
      const where = `${at}.stopPoints[${j}]`;
      const stop = record(entry, where);
      const x = integer(stop.x, 0, width - 1, `${where}.x`);
      const y = integer(stop.y, 0, height - 1, `${where}.y`);
      if (!own.has(key(x, y))) throw invalid(where, 'not on a cell of this block');
      const toward = integer(stop.toward, 0, 7, `${where}.toward`) as Point;
      if (!points(track.get(key(x, y))!).includes(toward)) {
        throw invalid(`${where}.toward`, 'not a point of its cell');
      }
      if (seen.has(`${key(x, y)},${toward}`)) throw invalid(where, 'duplicate');
      seen.add(`${key(x, y)},${toward}`);
      return { x, y, toward };
    });

    return {
      id,
      name: blockName(item.name, `${at}.name`),
      color: oneOf(item.color, BLOCK_COLORS, `${at}.color`),
      speedClass: oneOf(item.speedClass, SPEED_CLASSES, `${at}.speedClass`),
      cells: blockCells,
      stopPoints,
    };
  });

  // After the blocks, as a sensor must be in one. Files from before sensors have no list.
  const drawn = new Set<string>();
  const sensorSquares = new Set<string>();
  const sensors = list(root.sensors === undefined ? [] : root.sensors, 'sensors').map((value, i): LayoutSensor => {
    const at = `sensors[${i}]`;
    const item = record(value, at);
    const x = integer(item.x, 0, width - 1, `${at}.x`);
    const y = integer(item.y, 0, height - 1, `${at}.y`);
    const sensorId = text(item.sensorId, `${at}.sensorId`);
    const names = links?.sensorNames;
    if (names && !names.has(sensorId)) throw new Error(`sensor ${sensorId} is not in Settings`);
    const name = names?.get(sensorId) ?? sensorId;
    const cell = track.get(key(x, y));
    if (!cell || !PLAIN_TRACK.includes(cell.kind) || !taken.has(key(x, y))) {
      throw new Error(`sensor ${name} at ${cellLabel({ x, y })} is not on plain track in a block`);
    }
    if (sensorSquares.has(key(x, y))) throw new Error(`${cellLabel({ x, y })} has two sensors`);
    sensorSquares.add(key(x, y));
    if (drawn.has(sensorId)) throw new Error(`sensor ${name} is drawn twice`);
    drawn.add(sensorId);
    return { x, y, sensorId };
  });

  return { version, width, height, cells, blocks, lamps, signals, sensors };
}

/** A missing file gives an empty layout; an unusable one is moved aside first, with a warning. */
export async function loadLayout(path: string): Promise<{ layout: Layout; warning: string | null }> {
  let content: string;
  try {
    content = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { layout: emptyLayout(), warning: null };
    throw error;
  }
  try {
    return { layout: parseLayout(JSON.parse(content)), warning: null };
  } catch (error) {
    // A JSON syntax error quotes the file, which is of no use to the user.
    const reason = error instanceof SyntaxError ? 'not valid JSON' : (error as Error).message;
    const backup = await backupPath(path);
    const warning = `Unusable layout, moved to ${backup} (${reason})`;
    console.error(warning);
    await rename(path, backup);
    return { layout: emptyLayout(), warning };
  }
}

let saves = 0;

/**
 * Replaces the file in one step, so a power cut never leaves half a layout.
 * Rejects an invalid layout, which `loadLayout` would throw away on the next start.
 */
export async function saveLayout(path: string, layout: Layout): Promise<void> {
  const checked = parseLayout(layout);
  const temporary = `${path}.${process.pid}.${++saves}.tmp`;
  try {
    // Flushed before the rename makes it current.
    await writeFile(temporary, `${JSON.stringify(checked, null, 2)}\n`, { mode: 0o600, flush: true });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
