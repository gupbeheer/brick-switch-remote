// Block times estimated from the drawing: cells walked, at a train's class speed.
// Pure: no runtime imports but geometry.ts and the pure graph.ts, because the web page may load this file.
import type { ClassSpeeds, Timing, TimingKey } from '../drivers/types.ts';
import { cellAt, neighbour, opposite, type Block, type Cell, type Layout, type Point } from '../layout/geometry.ts';
import { blockOf, exits, placeKey, portKey, type Port } from './graph.ts';

/** Whether the track leaves `block` through this port into a cell of another block that takes it. */
function leaves(layout: Layout, block: Block, port: Port): boolean {
  const { x, y } = neighbour(port.x, port.y, port.point);
  const other = blockOf(layout, x, y);
  const cell = cellAt(layout, x, y);
  return other !== null && other !== block.id && cell !== undefined && exits(cell, opposite(port.point)).length > 0;
}

/** A way out of a cell, reached from `before`; `cells` is counted up to there. */
interface Reached {
  port: Port;
  cells: number;
  before: Reached | null;
}

/**
 * Breadth first through `block` from the cell at x,y, leaving it at each of `ways` with `cells`
 * counted so far. Calls `visit` once per way out of a cell, with the fewest cells it is reached in.
 */
function walk(
  layout: Layout, block: Block, x: number, y: number, ways: Point[], cells: number,
  visit: (port: Port, cells: number, reached: Reached) => void,
): void {
  const inBlock = (cx: number, cy: number): boolean => block.cells.some((c) => c.x === cx && c.y === cy);
  const queue: Reached[] = ways.map((point) => ({ port: { x, y, point }, cells, before: null }));
  const seen = new Set(queue.map(({ port }) => portKey(port)));
  // The queue grows while it is read, and every step adds one cell, so this is fewest cells first.
  for (const reached of queue) {
    const { port, cells: walked } = reached;
    visit(port, walked, reached);
    const next = neighbour(port.x, port.y, port.point);
    const cell = cellAt(layout, next.x, next.y);
    if (!cell || !inBlock(next.x, next.y)) continue;
    for (const { exit } of exits(cell, opposite(port.point))) {
      const on: Port = { x: next.x, y: next.y, point: exit };
      if (seen.has(portKey(on))) continue;
      seen.add(portKey(on));
      queue.push({ port: on, cells: walked + 1, before: reached });
    }
  }
}

/**
 * Times for every way through every block, marked estimated, with the keys `schedule` looks up: `block` from a way
 * in to a way out, `stop` from a way in to the nearest stop point facing on, `start` from a stop
 * point to a way out ahead of it. A stop point's cell counts half.
 */
export function estimateTimings(layout: Layout, speeds: ClassSpeeds, cellsPerSecond: number): Timing[] {
  const timings: Timing[] = [];
  for (const block of layout.blocks) {
    const speed = speeds[block.speedClass];
    const ms = (cells: number): number => Math.max(1, Math.round((cells * 1000) / (cellsPerSecond * speed / 100)));
    const stopAt = (port: Port): boolean =>
      block.stopPoints.some((s) => s.x === port.x && s.y === port.y && s.toward === port.point);

    // Every port where a train coming from another block enters this one.
    for (const { x, y } of block.cells) {
      const cell = cellAt(layout, x, y);
      if (!cell) continue;
      for (const entry of exitPoints(cell)) {
        if (!leaves(layout, block, { x, y, point: entry })) continue;
        const from = portKey({ x, y, point: entry });
        // Only the nearest stop point: a route ends at the first one it reaches.
        let stop = null as number | null;
        walk(layout, block, x, y, exits(cell, entry).map((w) => w.exit), 1, (port, cells) => {
          if (leaves(layout, block, port)) {
            timings.push({ blockId: block.id, kind: 'block', from, to: portKey(port), ms: ms(cells), estimated: true });
          }
          stop ??= stopAt(port) ? cells - 0.5 : null;
        });
        if (stop !== null) timings.push({ blockId: block.id, kind: 'stop', from, to: null, ms: ms(stop), estimated: true });
      }
    }

    for (const s of block.stopPoints) {
      const from = placeKey({ blockId: block.id, ...s });
      walk(layout, block, s.x, s.y, [s.toward], 0.5, (port, cells) => {
        if (leaves(layout, block, port)) {
          timings.push({ blockId: block.id, kind: 'start', from, to: portKey(port), ms: ms(cells), estimated: true });
        }
      });
    }
  }
  return timings;
}

/**
 * The cells a time is about, in travel order, the shortest way as for an estimate. When the drawing
 * has no such way any more: only the cells the time names.
 */
export function timingCells(layout: Layout, { blockId, kind, from, to }: TimingKey): Array<{ x: number; y: number }> {
  const [x, y, point] = from.split(',').map(Number) as [number, number, Point];
  const block = layout.blocks.find((b) => b.id === blockId);
  const cell = cellAt(layout, x, y);
  let end = null as Reached | null;
  if (block && cell) {
    const ways = kind === 'start' ? [point] : exits(cell, point).map((w) => w.exit);
    walk(layout, block, x, y, ways, 1, (port, _, reached) => {
      const there = to === null
        ? block.stopPoints.some((s) => s.x === port.x && s.y === port.y && s.toward === port.point)
        : portKey(port) === to;
      if (there) end ??= reached;
    });
  }
  const cells: Array<{ x: number; y: number }> = [];
  for (let at = end as Reached | null; at; at = at.before) cells.unshift({ x: at.port.x, y: at.port.y });
  if (cells.length > 0) return cells;
  const named = [{ x, y }];
  if (to !== null) {
    const [toX, toY] = to.split(',').map(Number);
    if (toX !== x || toY !== y) named.push({ x: toX, y: toY });
  }
  return named;
}

/** The key under which a time replaces an older one. */
export function timingKey({ blockId, kind, from, to }: TimingKey): string {
  return JSON.stringify([blockId, kind, from, to]);
}

/**
 * A train's times after an estimate: its measured times stay, earlier estimates go, and no
 * estimate is added for the key of a measured time.
 */
export function withEstimate(timings: Timing[], estimate: Timing[]): Timing[] {
  const measured = timings.filter((t) => !t.estimated);
  const known = new Set(measured.map(timingKey));
  return [...measured, ...estimate.filter((t) => !known.has(timingKey(t)))];
}

/** Every point a path through the cell ends at. */
function exitPoints(cell: Cell): Point[] {
  return ([0, 1, 2, 3, 4, 5, 6, 7] as Point[]).filter((p) => exits(cell, p).length > 0);
}
