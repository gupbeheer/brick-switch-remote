// The grid and symbols of the track layout, shared by the server and the web page.
// No runtime imports: the web page loads this file as it is.
import type { Position } from '../controller.ts';
import type { ClassSpeeds } from '../drivers/types.ts';

/** Connection points of a cell, clockwise from the top: 0 N, 1 NE, 2 E, ... 7 NW. */
export type Point = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type SymbolKind =
  | 'straight' | 'curve' | 'switch' | 'manualSwitch' | 'crossing' | 'crossingDiagonal' | 'buffer';
export type Hand = 'left' | 'right';
export type SpeedClass = 'fast' | 'normal' | 'slow' | 'crawl';

export interface Cell {
  x: number;
  y: number;
  kind: SymbolKind;
  /** Steps of 45 degrees clockwise. */
  rotation: Point;
  /** Switch kinds only. */
  hand?: Hand;
  /** `switch` only. */
  switchId?: string;
  /** `manualSwitch` only; null = unknown. */
  manualPosition?: Position | null;
}

export interface StopPoint {
  x: number;
  y: number;
  /** Direction of travel. */
  toward: Point;
}

export interface Block {
  id: string;
  name: string;
  color: string;
  speedClass: SpeedClass;
  cells: Array<{ x: number; y: number }>;
  stopPoints: StopPoint[];
}

/** A light drawn on a square, with or without track. */
export interface Lamp {
  x: number;
  y: number;
  lightId: string;
}

/** A signal beside the track of its square. */
export interface LayoutSignal {
  x: number;
  y: number;
  signalId: string;
  /** Direction of travel it is for. */
  toward: Point;
}

/** A trackside sensor on the track of its square. */
export interface LayoutSensor {
  x: number;
  y: number;
  sensorId: string;
}

export interface Layout {
  version: number;
  width: number;
  height: number;
  cells: Cell[];
  blocks: Block[];
  lamps: Lamp[];
  signals: LayoutSignal[];
  sensors: LayoutSensor[];
}

export const SYMBOL_KINDS: readonly SymbolKind[] = [
  'straight', 'curve', 'switch', 'manualSwitch', 'crossing', 'crossingDiagonal', 'buffer',
];
/** The kinds a sensor can be on. */
export const PLAIN_TRACK: readonly SymbolKind[] = ['straight', 'curve'];
export const SPEED_CLASSES: readonly SpeedClass[] = ['fast', 'normal', 'slow', 'crawl'];

/** What a new train drives per speed class, in percent. */
export const DEFAULT_CLASS_SPEEDS: ClassSpeeds = { fast: 80, normal: 60, slow: 40, crawl: 25 };
export const BLOCK_COLORS: readonly string[] = [
  '#e6194b', '#f58231', '#d4a000', '#7fa800', '#3cb44b', '#009e8e',
  '#1ca3d6', '#4363d8', '#911eb4', '#f032e6', '#9a6324', '#607080',
];
export const GRID_MIN = 4;
export const GRID_MAX = 64;
export const GRID_DEFAULT = { width: 24, height: 16 };

/** A way through a cell; `role` is the switch position that selects it. */
export interface Path {
  from: Point;
  to: Point;
  role: 'straight' | 'turn' | null;
}

type Shape = Pick<Cell, 'kind' | 'rotation' | 'hand'>;

const STRAIGHT: Path = { from: 6, to: 2, role: null };
const switchPaths = (turn: Point): Path[] => [
  { ...STRAIGHT, role: 'straight' },
  { from: 6, to: turn, role: 'turn' },
];

/** Paths at rotation 0. */
function basePaths(kind: SymbolKind, hand: Hand | undefined): Path[] {
  switch (kind) {
    case 'straight':
      return [STRAIGHT];
    case 'curve':
      return [{ from: 6, to: 1, role: null }];
    case 'switch':
    case 'manualSwitch':
      return switchPaths(hand === 'left' ? 1 : 3);
    case 'crossing':
      return [STRAIGHT, { from: 0, to: 4, role: null }];
    case 'crossingDiagonal':
      return [STRAIGHT, { from: 7, to: 3, role: null }];
    case 'buffer':
      return [];
  }
}

const rotate = (p: Point, steps: number): Point => ((p + steps) % 8) as Point;

export function paths(cell: Shape): Path[] {
  return basePaths(cell.kind, cell.hand).map(({ from, to, role }) => ({
    from: rotate(from, cell.rotation),
    to: rotate(to, cell.rotation),
    role,
  }));
}

export function points(cell: Shape): Point[] {
  // A buffer ends at point 6 without a path through the cell.
  const used = cell.kind === 'buffer'
    ? [rotate(6, cell.rotation)]
    : paths(cell).flatMap(({ from, to }) => [from, to]);
  return [...new Set(used)].sort((a, b) => a - b);
}

const STEPS: ReadonlyArray<readonly [number, number]> = [
  [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1],
];

export function neighbour(x: number, y: number, p: Point): { x: number; y: number } {
  const [dx, dy] = STEPS[p];
  return { x: x + dx, y: y + dy };
}

export const opposite = (p: Point): Point => rotate(p, 4);

/** A cell as a person reads it: counted from 1, from the left and from the top. */
export function cellLabel({ x, y }: { x: number; y: number }): string {
  return `${x + 1}, ${y + 1}`;
}

export function cellAt(layout: Pick<Layout, 'cells'>, x: number, y: number): Cell | undefined {
  return layout.cells.find((cell) => cell.x === x && cell.y === y);
}

/** Points that face an empty cell, a cell without the matching point, or the grid edge. */
export function openEnds(
  layout: Pick<Layout, 'width' | 'height' | 'cells'>,
): Array<{ x: number; y: number; point: Point }> {
  // Indexed, so that a full 64 x 64 grid stays quick to redraw.
  const byPosition = new Map(layout.cells.map((cell) => [`${cell.x},${cell.y}`, cell]));
  return layout.cells.flatMap(({ x, y, ...shape }) =>
    points(shape)
      .filter((point) => {
        const next = neighbour(x, y, point);
        if (next.x < 0 || next.y < 0 || next.x >= layout.width || next.y >= layout.height) return true;
        const other = byPosition.get(`${next.x},${next.y}`);
        return !other || !points(other).includes(opposite(point));
      })
      .map((point) => ({ x, y, point })),
  );
}

export function usedBounds(
  layout: Pick<Layout, 'cells'>,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (layout.cells.length === 0) return null;
  const xs = layout.cells.map((cell) => cell.x);
  const ys = layout.cells.map((cell) => cell.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}
