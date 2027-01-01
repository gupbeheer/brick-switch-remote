// What a signal that follows the route shows. Pure: it only looks at the runs the engine gives it.
import type { Position } from '../controller.ts';
import type { Aspect } from '../drivers/types.ts';
import { neighbour, type Layout, type LayoutSignal } from '../layout/geometry.ts';
import { blockOf, nextBlock, type Route } from './graph.ts';
import type { TravelCell } from './travel.ts';

/** A train on its way: its route is reserved and its switches are set. */
export interface RouteRun {
  trainId: string;
  route: Route;
  /** The cells of the route, with when the train leaves them in ms from departure. */
  path: readonly TravelCell[];
  /** How far the train is, in ms from departure. Never goes back. */
  elapsed: number;
}

export interface RouteView {
  aspect: Aspect;
  /** In how many ms the train passes the signal; null without a train coming. */
  passIn: number | null;
}

const CLOSED: RouteView = { aspect: 'stop', passIn: null };

/** Whether the train leaves cell `index` of the path the way the signal is for. */
function passes(path: readonly TravelCell[], index: number, signal: LayoutSignal): boolean {
  const cell = path[index];
  const next = path[index + 1];
  // At the last cell it stops, so it does not pass.
  if (!next || cell.x !== signal.x || cell.y !== signal.y) return false;
  const ahead = neighbour(cell.x, cell.y, signal.toward);
  return ahead.x === next.x && ahead.y === next.y;
}

/**
 * Stop, unless a train on its way still has to pass the signal. Then caution when it goes over the
 * turn of a switch up to the end of the next block (or up to the next signal), or when it stops in that block
 * and cannot be sure to get further: the block after it is held by another train, or the track
 * ends or is not known there. Else go.
 */
export function routeView(
  layout: Layout,
  signal: LayoutSignal,
  runs: readonly RouteRun[],
  reserved: Readonly<Record<string, string>>,
  positions: Record<string, Position | null>,
): RouteView {
  for (const { trainId, route, path, elapsed } of runs) {
    const at = path.findIndex((cell, i) => cell.until > elapsed && passes(path, i, signal));
    if (at < 0) continue;
    const view = (aspect: Aspect): RouteView => ({ aspect, passIn: path[at].until - elapsed });

    const own = blockOf(layout, signal.x, signal.y);
    let ahead: string | null = null;
    let index = at;
    for (; index < path.length; index++) {
      const { x, y } = path[index];
      const block = blockOf(layout, x, y);
      if (ahead === null && block !== own) ahead = block;
      if (ahead !== null && block !== ahead) break;
      if (route.switches.some((s) => s.x === x && s.y === y && s.position === 'turn')) return view('caution');
      // From here on it is up to the next signal.
      if (index > at && layout.signals.some((other) => passes(path, index, other))) return view('go');
    }
    // The route goes on after that block, which the train holds as well.
    if (index < path.length) return view('go');
    const next = nextBlock(layout, route.end, positions);
    if ('error' in next) return view('caution');
    const holder = reserved[next.blockId];
    return view(holder === undefined || holder === trainId ? 'go' : 'caution');
  }
  return CLOSED;
}
