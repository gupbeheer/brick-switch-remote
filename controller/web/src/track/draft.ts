// The editor's draft of the layout, with undo and redo. Every edit is a pure function:
// layouts in the history are never changed, and `version` stays that of the saved layout.
import {
  BLOCK_COLORS,
  GRID_MAX,
  GRID_MIN,
  PLAIN_TRACK,
  cellAt,
  points,
  type Block,
  type Cell,
  type Hand,
  type Layout,
  type Point,
  type SpeedClass,
  type SymbolKind,
} from '../../../server/src/layout/geometry.ts';

const HISTORY = 50;
const NAME_MAX = 40;
const STOP_POINTS_MAX = 2;

export type Tool = { kind: SymbolKind; hand?: Hand } | 'eraser';

export type Edit =
  | { type: 'tap'; x: number; y: number; tool: Tool }
  | { type: 'mirror'; x: number; y: number }
  | { type: 'addBlock'; id: string; name: string }
  | { type: 'updateBlock'; id: string; name?: string; color?: string; speedClass?: SpeedClass }
  | { type: 'deleteBlock'; id: string }
  | { type: 'toggleBlockCell'; blockId: string; x: number; y: number }
  | { type: 'tapStopPoint'; x: number; y: number }
  | { type: 'deleteStopPoint'; x: number; y: number }
  | { type: 'link'; x: number; y: number; switchId: string | null }
  | { type: 'resize'; width: number; height: number }
  | { type: 'lamp'; x: number; y: number; lightId: string | null }
  | { type: 'signal'; x: number; y: number; signalId: string | null; toward: Point }
  | { type: 'sensor'; x: number; y: number; sensorId: string | null };

export interface Draft {
  layout: Layout;
  past: Layout[];
  future: Layout[];
}

interface Position {
  x: number;
  y: number;
}

const samePlace = (a: Position, b: Position): boolean => a.x === b.x && a.y === b.y;
const isSwitch = (kind: SymbolKind): boolean => kind === 'switch' || kind === 'manualSwitch';

/** Deep equality of JSON data, regardless of key order. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const one = a as Record<string, unknown>;
  const other = b as Record<string, unknown>;
  const keys = Object.keys(one);
  return keys.length === Object.keys(other).length && keys.every((key) => same(one[key], other[key]));
}

function existingCell(layout: Layout, x: number, y: number): Cell {
  const cell = cellAt(layout, x, y);
  if (!cell) throw new Error('empty cell');
  return cell;
}

function existingBlock(layout: Layout, id: string): Block {
  const block = layout.blocks.find((b) => b.id === id);
  if (!block) throw new Error('unknown block');
  return block;
}

function blockAt(layout: Layout, at: Position): Block | undefined {
  return layout.blocks.find((block) => block.cells.some((cell) => samePlace(cell, at)));
}

function blockName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > NAME_MAX) throw new Error(`a block name has 1 to ${NAME_MAX} characters`);
  return trimmed;
}

const mapBlock = (layout: Layout, id: string, change: (block: Block) => Block): Layout => ({
  ...layout,
  blocks: layout.blocks.map((block) => (block.id === id ? change(block) : block)),
});

/** Takes a cell out of every block, with its stop points. */
const leaveBlocks = (blocks: Block[], at: Position): Block[] =>
  blocks.map((block) => ({
    ...block,
    cells: block.cells.filter((cell) => !samePlace(cell, at)),
    stopPoints: block.stopPoints.filter((stop) => !samePlace(stop, at)),
  }));

/** Puts a changed symbol in place; its stop points turn by `turn` and go when the symbol lacks their point. */
function replaceCell(layout: Layout, next: Cell, turn = 0): Layout {
  const has = points(next);
  return {
    ...layout,
    cells: layout.cells.map((cell) => (samePlace(cell, next) ? next : cell)),
    blocks: layout.blocks.map((block) => ({
      ...block,
      stopPoints: block.stopPoints.flatMap((stop) => {
        if (!samePlace(stop, next)) return [stop];
        const toward = ((stop.toward + turn) % 8) as Point;
        return has.includes(toward) ? [{ ...stop, toward }] : [];
      }),
    })),
  };
}

function inGrid(layout: Layout, x: number, y: number): void {
  if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) throw new Error('outside the grid');
}

function tap(layout: Layout, x: number, y: number, tool: Tool): Layout {
  inGrid(layout, x, y);
  const old = cellAt(layout, x, y);
  if (tool === 'eraser') {
    const elsewhere = (item: Position) => !samePlace(item, { x, y });
    return {
      ...layout,
      cells: layout.cells.filter(elsewhere),
      blocks: leaveBlocks(layout.blocks, { x, y }),
      lamps: layout.lamps.filter(elsewhere),
      signals: layout.signals.filter(elsewhere),
    };
  }
  const { kind } = tool;
  const hand = isSwitch(kind) ? (tool.hand ?? 'right') : undefined;
  const fresh: Cell = { x, y, kind, rotation: old?.rotation ?? 0, ...(hand && { hand }) };
  if (!old) return { ...layout, cells: [...layout.cells, fresh] };
  if (old.kind !== kind) return replaceCell(layout, fresh);
  // The same symbol keeps its link and manual position; only another hand replaces it.
  if (old.hand !== hand) return replaceCell(layout, { ...old, hand });
  return replaceCell(layout, { ...old, rotation: ((old.rotation + 1) % 8) as Point }, 1);
}

function tapStopPoint(layout: Layout, x: number, y: number): Layout {
  const at = { x, y };
  const block = blockAt(layout, at);
  if (!block) throw new Error('not in a block');
  const has = points(existingCell(layout, x, y));
  const stop = block.stopPoints.find((s) => samePlace(s, at));
  if (!stop) {
    if (block.stopPoints.length >= STOP_POINTS_MAX) throw new Error(`at most ${STOP_POINTS_MAX} stop points per block`);
    return mapBlock(layout, block.id, (b) => ({ ...b, stopPoints: [...b.stopPoints, { x, y, toward: has[0]! }] }));
  }
  // The next point of the cell that no other stop point there uses.
  const from = has.indexOf(stop.toward);
  const toward = has
    .map((_, i) => has[(from + 1 + i) % has.length]!)
    .find((p) => !block.stopPoints.some((s) => s !== stop && samePlace(s, at) && s.toward === p));
  return mapBlock(layout, block.id, (b) => ({
    ...b,
    stopPoints: b.stopPoints.map((s) => (s === stop ? { x, y, toward: toward ?? stop.toward } : s)),
  }));
}

function link(layout: Layout, x: number, y: number, switchId: string | null): Layout {
  if (existingCell(layout, x, y).kind !== 'switch') throw new Error('only a switch can be linked');
  return {
    ...layout,
    cells: layout.cells.map((cell) => {
      const target = cell.x === x && cell.y === y;
      if (!target && (switchId === null || cell.switchId !== switchId)) return cell;
      const { switchId: _, ...rest } = cell;
      return target && switchId !== null ? { ...rest, switchId } : rest;
    }),
  };
}

/** One lamp per square and per light: the light's lamp moves here. */
function placeLamp(layout: Layout, x: number, y: number, lightId: string | null): Layout {
  inGrid(layout, x, y);
  const lamps = layout.lamps.filter((lamp) => !samePlace(lamp, { x, y }) && lamp.lightId !== lightId);
  return { ...layout, lamps: lightId === null ? lamps : [...lamps, { x, y, lightId }] };
}

/** One signal per square and each on one square; only beside track. */
function placeSignal(layout: Layout, x: number, y: number, signalId: string | null, toward: Point): Layout {
  inGrid(layout, x, y);
  const signals = layout.signals.filter((item) => !samePlace(item, { x, y }) && item.signalId !== signalId);
  if (signalId === null) return { ...layout, signals };
  if (!cellAt(layout, x, y)) throw new Error('no track there');
  return { ...layout, signals: [...signals, { x, y, signalId, toward }] };
}

/** Throws unless a sensor may be on this square: plain track that belongs to a block. */
export function sensorSquare(layout: Layout, x: number, y: number): void {
  if (!PLAIN_TRACK.includes(existingCell(layout, x, y).kind)) throw new Error('not plain track');
  if (!blockAt(layout, { x, y })) throw new Error('not in a block');
}

/** One sensor per square and each on one square: the sensor's mark moves here. */
function placeSensor(layout: Layout, x: number, y: number, sensorId: string | null): Layout {
  if (sensorId !== null) sensorSquare(layout, x, y);
  const sensors = layout.sensors.filter((item) => !samePlace(item, { x, y }) && item.sensorId !== sensorId);
  return { ...layout, sensors: sensorId === null ? sensors : [...sensors, { x, y, sensorId }] };
}

/** An edit can take the track or the block from under a sensor; such a sensor goes with it. */
function dropSensors(layout: Layout): Layout {
  const sensors = layout.sensors.filter((item) => {
    const kind = cellAt(layout, item.x, item.y)?.kind;
    return kind !== undefined && PLAIN_TRACK.includes(kind) && blockAt(layout, item) !== undefined;
  });
  return { ...layout, sensors };
}

function resize(layout: Layout, width: number, height: number): Layout {
  const valid = (n: number) => Number.isInteger(n) && n >= GRID_MIN && n <= GRID_MAX;
  if (!valid(width) || !valid(height)) throw new Error(`the grid is ${GRID_MIN} to ${GRID_MAX} cells per side`);
  const things = [...layout.cells, ...layout.lamps, ...layout.signals];
  if (things.some((item) => item.x >= width || item.y >= height)) throw new Error('cells outside the new size');
  return { ...layout, width, height };
}

function edit(layout: Layout, e: Edit): Layout {
  switch (e.type) {
    case 'tap':
      return tap(layout, e.x, e.y, e.tool);
    case 'mirror': {
      const cell = existingCell(layout, e.x, e.y);
      if (!isSwitch(cell.kind)) throw new Error('only a switch can be mirrored');
      return replaceCell(layout, { ...cell, hand: cell.hand === 'left' ? 'right' : 'left' });
    }
    case 'addBlock': {
      if (layout.blocks.some((block) => block.id === e.id)) throw new Error('block id in use');
      const color = BLOCK_COLORS[layout.blocks.length % BLOCK_COLORS.length]!;
      const block: Block = { id: e.id, name: blockName(e.name), color, speedClass: 'normal', cells: [], stopPoints: [] };
      return { ...layout, blocks: [...layout.blocks, block] };
    }
    case 'updateBlock':
      existingBlock(layout, e.id);
      return mapBlock(layout, e.id, (block) => ({
        ...block,
        ...(e.name !== undefined && { name: blockName(e.name) }),
        ...(e.color !== undefined && { color: e.color }),
        ...(e.speedClass !== undefined && { speedClass: e.speedClass }),
      }));
    case 'deleteBlock':
      existingBlock(layout, e.id);
      return { ...layout, blocks: layout.blocks.filter((block) => block.id !== e.id) };
    case 'toggleBlockCell': {
      existingBlock(layout, e.blockId);
      existingCell(layout, e.x, e.y);
      const at = { x: e.x, y: e.y };
      const remove = blockAt(layout, at)?.id === e.blockId;
      const left = { ...layout, blocks: leaveBlocks(layout.blocks, at) };
      return remove ? left : mapBlock(left, e.blockId, (block) => ({ ...block, cells: [...block.cells, at] }));
    }
    case 'tapStopPoint':
      return tapStopPoint(layout, e.x, e.y);
    case 'deleteStopPoint':
      return {
        ...layout,
        blocks: layout.blocks.map((block) => ({
          ...block,
          stopPoints: block.stopPoints.filter((stop) => !samePlace(stop, e)),
        })),
      };
    case 'link':
      return link(layout, e.x, e.y, e.switchId);
    case 'resize':
      return resize(layout, e.width, e.height);
    case 'lamp':
      return placeLamp(layout, e.x, e.y, e.lightId);
    case 'signal':
      return placeSignal(layout, e.x, e.y, e.signalId, e.toward);
    case 'sensor':
      return placeSensor(layout, e.x, e.y, e.sensorId);
  }
}

export const newDraft = (layout: Layout): Draft => ({ layout, past: [], future: [] });

/** Throws for a refused edit. An edit that changes nothing adds no undo step. */
export function apply(d: Draft, e: Edit): Draft {
  const layout = dropSensors(edit(d.layout, e));
  if (same(layout, d.layout)) return d;
  return { layout, past: [...d.past, d.layout].slice(-HISTORY), future: [] };
}

export function undo(d: Draft): Draft {
  const layout = d.past.at(-1);
  return layout ? { layout, past: d.past.slice(0, -1), future: [d.layout, ...d.future] } : d;
}

export function redo(d: Draft): Draft {
  const [layout, ...future] = d.future;
  return layout ? { layout, past: [...d.past, d.layout], future } : d;
}

export const canUndo = (d: Draft): boolean => d.past.length > 0;
export const canRedo = (d: Draft): boolean => d.future.length > 0;

/** Whether there is something to save: the version alone does not count. */
export const isDirty = (d: Draft, saved: Layout): boolean =>
  !same({ ...d.layout, version: 0 }, { ...saved, version: 0 });
