// Where a train on a route is between its events, for the drawing: an estimate from the same times.
// Pure: no runtime imports but the pure sensors.ts, because the web page loads this file.
import type { Layout } from '../layout/geometry.ts';
import type { Place, Route } from './graph.ts';
import { pathThrough, shareOf } from './sensors.ts';
import type { Schedule } from './timing.ts';

/** A cell on the way, and when the train leaves it, in ms from departure. */
export interface TravelCell {
  x: number;
  y: number;
  until: number;
}

export interface Travel {
  /** In travel order: from the middle of the first cell to the middle of the last. */
  path: TravelCell[];
  /** How far the train is, in ms from departure, corrected by the sensors it passed. */
  elapsed: number;
}

/** The cells of the whole route with their times, spread as `passTimes` does. */
export function travelPath(layout: Layout, route: Route, from: Place, schedule: Schedule): TravelCell[] {
  return route.steps.flatMap((_, step) => {
    const { enterAt, leaveAt } = schedule.entries[step];
    const end = leaveAt ?? schedule.stopAt;
    const kind = step === 0 ? 'start' : step === route.steps.length - 1 ? 'target' : 'middle';
    const cells = pathThrough(layout, route, step, from);
    return cells.map(({ x, y }, index) => ({
      x,
      y,
      // Half a cell past its middle; the last cell of the route ends at its middle.
      until: enterAt + Math.min(1, shareOf(kind, index + 0.5, cells.length)) * (end - enterAt),
    }));
  });
}

type Spot = readonly [x: number, y: number];

const middle = ({ x, y }: TravelCell): Spot => [x + 0.5, y + 0.5];
const between = (a: Spot, b: Spot, share: number): Spot => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];

/**
 * Where the train is at `elapsed`, in cells from the top left, and the way it goes in degrees
 * clockwise from up. Through a cell it follows the curve the drawing has. Null without a way to go.
 */
export function travelAt(path: readonly TravelCell[], elapsed: number): { x: number; y: number; angle: number } | null {
  if (path.length < 2) return null;
  const last = path.length - 1;
  const found = path.findIndex(({ until }) => elapsed <= until);
  const index = found < 0 ? last : found;
  const since = index === 0 ? 0 : path[index - 1].until;
  const span = path[index].until - since;
  const share = span > 0 ? Math.min(1, Math.max(0, (elapsed - since) / span)) : 1;

  const centre = middle(path[index]);
  // Neighbouring cells touch halfway between their middles, at an edge as well as at a corner.
  const start = index === 0 ? centre : between(middle(path[index - 1]), centre, 0.5);
  const end = index === last ? centre : between(centre, middle(path[index + 1]), 0.5);
  const bend = index === 0 || index === last ? between(start, end, 0.5) : centre;

  // A quadratic curve; `a` to `b` is its direction.
  const a = between(start, bend, share);
  const b = between(bend, end, share);
  const [x, y] = between(a, b, share);
  return { x, y, angle: (Math.atan2(b[0] - a[0], a[1] - b[1]) * 180) / Math.PI };
}
