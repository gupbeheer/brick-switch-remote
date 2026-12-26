// Walks the drawn track from cell to cell: routes, the block ahead, turning a place around.
// Pure: no runtime imports but geometry.ts, because the web page may load this file.
import { cellAt, neighbour, opposite, paths, type Cell, type Layout, type Point } from '../layout/geometry.ts';
import type { Position } from '../controller.ts';

/** A cell and a point on its edge. */
export interface Port {
  x: number;
  y: number;
  point: Point;
}

/** Where a train stands: the cell, and the point it will leave it through. */
export interface Place {
  blockId: string;
  x: number;
  y: number;
  toward: Point;
}

export interface RouteStep {
  blockId: string;
  /** Null for the first step only. */
  wayIn: Port | null;
  /** Null for the last step only. */
  wayOut: Port | null;
}

export interface NeededSwitch {
  x: number;
  y: number;
  /** Null for a switch that no motor is linked to. */
  switchId: string | null;
  position: Position;
}

export interface Route {
  steps: RouteStep[];
  switches: NeededSwitch[];
  end: Place;
}

type Positions = Record<string, Position | null>;

export const portKey = (p: Port): string => `${p.x},${p.y},${p.point}`;
export const placeKey = (p: Place): string => `${p.x},${p.y},${p.toward}`;

export function blockOf(layout: Layout, x: number, y: number): string | null {
  return layout.blocks.find((b) => b.cells.some((c) => c.x === x && c.y === y))?.id ?? null;
}

/** The ways on from `entry`, by ascending exit point. A buffer has none. */
function exits(cell: Cell, entry: Point): Array<{ exit: Point; role: Position | null }> {
  return paths(cell)
    .flatMap(({ from, to, role }) => {
      if (from === entry) return [{ exit: to, role }];
      return to === entry ? [{ exit: from, role }] : [];
    })
    .sort((a, b) => a.exit - b.exit);
}

/** How the switch in this cell is set now; null = unknown. */
function positionOf(cell: Cell, positions: Positions): Position | null {
  if (cell.kind === 'manualSwitch') return cell.manualPosition ?? null;
  return (cell.switchId === undefined ? null : positions[cell.switchId]) ?? null;
}

/** A cell walked through, linked back to the start. */
interface Node {
  x: number;
  y: number;
  entry: Point | null;
  exit: Point;
  blockId: string;
  needs: NeededSwitch | null;
  /** The walk has been in another block than the first. */
  left: boolean;
  parent: Node | null;
}

const stateKey = (n: Node): string => `${n.x},${n.y},${n.exit},${n.left}`;

function routeTo(last: Node): Route {
  const walked: Node[] = [];
  for (let node: Node | null = last; node; node = node.parent) walked.unshift(node);

  const steps: RouteStep[] = [];
  const switches: NeededSwitch[] = [];
  walked.forEach((node, i) => {
    if (node.needs) switches.push(node.needs);
    if (node.blockId !== walked[i - 1]?.blockId) {
      const wayIn = node.entry === null ? null : { x: node.x, y: node.y, point: node.entry };
      steps.push({ blockId: node.blockId, wayIn, wayOut: null });
    }
    const next = walked[i + 1];
    if (next && next.blockId !== node.blockId) {
      steps[steps.length - 1].wayOut = { x: node.x, y: node.y, point: node.exit };
    }
  });
  return { steps, switches, end: { blockId: last.blockId, x: last.x, y: last.y, toward: last.exit } };
}

/** The route over the fewest cells to a stop point of the block, never turning around. */
export function findRoute(layout: Layout, from: Place, toBlockId: string): Route | { error: string } {
  const target = layout.blocks.find((b) => b.id === toBlockId);
  if (!target) return { error: 'no such block' };

  const start: Node = {
    x: from.x, y: from.y, entry: null, exit: from.toward,
    blockId: from.blockId, needs: null, left: false, parent: null,
  };
  const queue = [start];
  const seen = new Set([stateKey(start)]);
  let outside: string | null = null;
  let reached = false;

  // The queue grows while it is read, so this is breadth first.
  for (const node of queue) {
    const { x, y } = neighbour(node.x, node.y, node.exit);
    const cell = cellAt(layout, x, y);
    if (!cell) continue;
    const entry = opposite(node.exit);
    const ways = exits(cell, entry);
    if (ways.length === 0) continue;
    const blockId = blockOf(layout, x, y);
    if (blockId === null) {
      outside ??= `${x},${y}`;
      continue;
    }
    const left = node.left || blockId !== from.blockId;
    const arrived = blockId === toBlockId && (toBlockId !== from.blockId || left);
    reached ||= arrived;
    for (const { exit, role } of ways) {
      if (cell.kind === 'manualSwitch' && cell.manualPosition && cell.manualPosition !== role) continue;
      const needs = role === null ? null : { x, y, switchId: cell.switchId ?? null, position: role };
      const next: Node = { x, y, entry, exit, blockId, needs, left, parent: node };
      if (arrived && target.stopPoints.some((s) => s.x === x && s.y === y && s.toward === exit)) {
        return routeTo(next);
      }
      if (seen.has(stateKey(next))) continue;
      seen.add(stateKey(next));
      queue.push(next);
    }
  }

  if (outside !== null) return { error: `track at ${outside} is in no block` };
  if (reached) return { error: `${toBlockId} has no stop point in this direction` };
  return { error: `no route to ${toBlockId}` };
}

/** Follows the switches as they are until the track enters another block. */
export function nextBlock(
  layout: Layout,
  from: Place | { entered: Port },
  positions: Positions,
): { wayOut: Port; blockId: string; wayIn: Port } | { error: string } {
  let { x, y } = 'entered' in from ? from.entered : from;
  const current = 'entered' in from ? blockOf(layout, x, y) : from.blockId;
  if (current === null) return { error: `track at ${x},${y} is in no block` };

  /** The way on through the cell at x,y, entered at `entry`. */
  const through = (entry: Point): Point | { error: string } => {
    const cell = cellAt(layout, x, y);
    const ways = cell ? exits(cell, entry) : [];
    if (!cell || ways.length === 0) return { error: `track ends at ${x},${y}` };
    // From a branch end there is only one way, however the switch is set.
    if (ways.length === 1) return ways[0].exit;
    const position = positionOf(cell, positions);
    const way = ways.find((w) => w.role === position);
    return way ? way.exit : { error: `switch at ${x},${y} has no known position` };
  };

  const first = 'entered' in from ? through(from.entered.point) : from.toward;
  if (typeof first !== 'number') return first;
  let exit: Point = first;

  const seen = new Set<string>();
  while (!seen.has(`${x},${y},${exit}`)) {
    seen.add(`${x},${y},${exit}`);
    const wayOut = { x, y, point: exit };
    const next = neighbour(x, y, exit);
    const entry = opposite(exit);
    const cell = cellAt(layout, next.x, next.y);
    // A missing or unconnected cell ends the track here, a buffer ends it there.
    if (!cell || (cell.kind !== 'buffer' && exits(cell, entry).length === 0)) {
      return { error: `track ends at ${x},${y}` };
    }
    ({ x, y } = next);
    if (cell.kind === 'buffer') return { error: `track ends at ${x},${y}` };
    const blockId = blockOf(layout, x, y);
    if (blockId === null) return { error: `track at ${x},${y} is in no block` };
    if (blockId !== current) return { wayOut, blockId, wayIn: { x, y, point: entry } };
    const on = through(entry);
    if (typeof on !== 'number') return on;
    exit = on;
  }
  return { error: 'no next block' };
}

/** The same cell, facing the other end of the path through it. */
export function reversed(layout: Layout, place: Place, positions: Positions): Place {
  const cell = cellAt(layout, place.x, place.y);
  if (!cell) return place;
  const ways = exits(cell, place.toward);
  // The shared end of a switch has two ways: take the one it is set to.
  const way = ways.length > 1
    ? ways.find((w) => w.role === (positionOf(cell, positions) ?? 'straight'))
    : ways[0];
  return way ? { ...place, toward: way.exit } : place;
}
