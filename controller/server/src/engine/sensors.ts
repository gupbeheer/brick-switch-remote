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

/** The cells of a route step, in travel order. */
export function pathThrough(layout: Layout, route: Route, step: number, from: Place): Array<{ x: number; y: number }> {
  const { wayIn, wayOut } = route.steps[step];
  const last = step === route.steps.length - 1;
  const end = last ? { x: route.end.x, y: route.end.y } : { x: wayOut!.x, y: wayOut!.y };
  const position = (x: number, y: number) => route.switches.find((s) => s.x === x && s.y === y)?.position;

  const cells: Array<{ x: number; y: number }> = [];
  let x: number;
  let y: number;
  let exit: Point;
  if (step === 0) {
    ({ x, y } = from);
    exit = from.toward;
  } else {
    ({ x, y } = wayIn!);
    const cell = cellAt(layout, x, y);
    const ways = cell ? exits(cell, wayIn!.point) : [];
    if (ways.length === 0) return [{ x, y }];
    exit = (ways.length > 1 ? ways.find((w) => w.role === position(x, y)) : undefined)?.exit ?? ways[0].exit;
  }

  // A route never walks more cells than the drawing has; the bound only guards a bad route.
  for (let i = 0; i <= layout.cells.length; i++) {
    cells.push({ x, y });
    if (x === end.x && y === end.y) break;
    const next = neighbour(x, y, exit);
    const cell = cellAt(layout, next.x, next.y);
    const entry = opposite(exit);
    const ways = cell ? exits(cell, entry) : [];
    if (ways.length === 0) break;
    ({ x, y } = next);
    exit = (ways.length > 1 ? ways.find((w) => w.role === position(x, y)) : undefined)?.exit ?? ways[0].exit;
  }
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

/** The block times of these blocks times `ratio`, now counted as measured; other times stay. */
export function scaleTimings(timings: readonly Timing[], blockIds: readonly string[], ratio: number): Timing[] {
  return timings.map((t) => {
    if (t.kind !== 'block' || !blockIds.includes(t.blockId)) return t;
    const { estimated: _, ...rest } = t;
    return { ...rest, ms: Math.max(1, Math.round(t.ms * ratio)) };
  });
}
