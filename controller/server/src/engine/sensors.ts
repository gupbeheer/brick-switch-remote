// When a train on a route passes each sensor, which train a hit belongs to, and times scaled by what a sensor saw.
// Pure: no runtime imports but geometry.ts and the pure graph.ts, because the web page may load this file.
import type { Timing } from '../drivers/types.ts';
import { cellAt, neighbour, opposite, type Layout, type Point } from '../layout/geometry.ts';
import { exits, type Place, type Route } from './graph.ts';
import type { Schedule } from './timing.ts';

export interface SensorPass {
  sensorId: string;
  blockId: string;
  /** The route step index. */
  step: number;
  /** In ms from departure, unshifted. */
  at: number;
}

/**
 * The way on through a cell entered at `entry`. A cell with two ways is a switch faced from its
 * shared end: take the way `route.switches` sets it to. `findRoute` records a position for every
 * such switch, so a missing one only comes from a hand-made route; that walk takes the first way.
 */
function wayOn(layout: Layout, route: Route, x: number, y: number, entry: Point): Point | null {
  const cell = cellAt(layout, x, y);
  const ways = cell ? exits(cell, entry) : [];
  if (ways.length === 0) return null;
  if (ways.length === 1) return ways[0].exit;
  const position = route.switches.find((s) => s.x === x && s.y === y)?.position;
  return (ways.find((w) => w.role === position) ?? ways[0]).exit;
}

/** The cells of a route step, in travel order. A cell passed twice, such as a crossing, is listed twice. */
export function pathThrough(layout: Layout, route: Route, step: number, from: Place): Array<{ x: number; y: number }> {
  const { wayIn, wayOut } = route.steps[step];
  const last = step === route.steps.length - 1;
  // The step ends where the train leaves its last cell through this point, not on a first visit.
  const end: { x: number; y: number; point: Point } = last
    ? { x: route.end.x, y: route.end.y, point: route.end.toward }
    : wayOut!;

  let x: number;
  let y: number;
  let exit: Point | null;
  if (step === 0) {
    ({ x, y } = from);
    exit = from.toward;
  } else {
    ({ x, y } = wayIn!);
    exit = wayOn(layout, route, x, y, wayIn!.point);
  }

  const cells: Array<{ x: number; y: number }> = [];
  // Each path of a cell is walked at most once; the bound only guards a bad route.
  for (let i = 0; exit !== null && i <= 2 * layout.cells.length; i++) {
    cells.push({ x, y });
    if (x === end.x && y === end.y && exit === end.point) return cells;
    const next = neighbour(x, y, exit);
    const on = wayOn(layout, route, next.x, next.y, opposite(exit));
    if (on === null) break;
    ({ x, y } = next);
    exit = on;
  }
  if (exit === null) cells.push({ x, y });
  return cells;
}

/**
 * How far through its step's time a train is at the middle of cell `index` of `cells`, as in
 * estimate.ts: a stop point's cell counts half.
 */
export function shareOf(kind: 'start' | 'middle' | 'target', index: number, cells: number): number {
  if (kind === 'start') return index / (cells - 0.5);
  if (kind === 'middle') return (index + 0.5) / cells;
  return (index + 0.5) / (cells - 0.5);
}

/** When the train passes each sensor on the route, sorted by time; a sensor passed twice counts once. */
export function passTimes(layout: Layout, route: Route, from: Place, schedule: Schedule): SensorPass[] {
  const passes: SensorPass[] = [];
  const seen = new Set<string>();
  route.steps.forEach(({ blockId }, step) => {
    const entry = schedule.entries[step];
    if (!entry) return;
    const last = step === route.steps.length - 1;
    const span = (last || entry.leaveAt === null ? schedule.stopAt : entry.leaveAt) - entry.enterAt;
    const kind = step === 0 ? 'start' : last ? 'target' : 'middle';
    const cells = pathThrough(layout, route, step, from);
    cells.forEach(({ x, y }, index) => {
      // The train stands on its start cell.
      if (step === 0 && index === 0) return;
      for (const sensor of layout.sensors) {
        if (sensor.x !== x || sensor.y !== y || seen.has(sensor.sensorId)) continue;
        seen.add(sensor.sensorId);
        passes.push({ sensorId: sensor.sensorId, blockId, step, at: entry.enterAt + shareOf(kind, index, cells.length) * span });
      }
    });
  });
  return passes.sort((a, b) => a.at - b.at);
}

/** How far from its pass time a hit still belongs to a train. */
export function windowMs(passAt: number, lastAnchorAt: number): number {
  return Math.max(1500, 0.25 * (passAt - lastAnchorAt));
}

/** The train whose pass time is closest to a hit at `at`, within its window; ties go to the first. */
export function pickTrain(
  candidates: ReadonlyArray<{ trainId: string; passAt: number; lastAnchorAt: number }>,
  at: number,
): string | null {
  let best: { trainId: string; off: number } | null = null;
  for (const { trainId, passAt, lastAnchorAt } of candidates) {
    const off = Math.abs(at - passAt);
    if (off > windowMs(passAt, lastAnchorAt)) continue;
    if (best === null || off < best.off) best = { trainId, off };
  }
  return best?.trainId ?? null;
}

/** The block times of these blocks times `ratio`, now counted as measured; other times stay. A ratio that is not a positive number changes nothing. */
export function scaleTimings(timings: readonly Timing[], blockIds: readonly string[], ratio: number): Timing[] {
  // A ratio from a zero or missing prediction means nothing: keep the times.
  if (!Number.isFinite(ratio) || ratio <= 0) return [...timings];
  return timings.map((t) => {
    if (t.kind !== 'block' || !blockIds.includes(t.blockId)) return t;
    const { estimated: _, ...rest } = t;
    return { ...rest, ms: Math.max(1, Math.round(t.ms * ratio)) };
  });
}
