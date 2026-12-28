// When a train enters and leaves each block of a route, and when it brakes, from measured times.
// Pure: no runtime imports but the pure graph.ts, because the web page may load this file.
import type { ClassSpeeds, Timing } from '../drivers/types.ts';
import type { Layout } from '../layout/geometry.ts';
import { placeKey, portKey, type Place, type Route } from './graph.ts';

export const RAMP_MS = 1000;
export const RAMP_STEP_MS = 200;
/** How long the train brakes: it goes to 0 halfway the ramp, before speeds too low for a motor to turn. */
const BRAKING_MS = RAMP_MS / 2;
/** The time at full speed for the same way: 200 ms at 80%, 200 at 60% and 100 at 40%. */
const BRAKING_WAY_MS = 320;

/** How a train reached its place in a plan: the way in, and the time from there to the stop. */
export interface Arrival {
  wayIn: string;
  stopMs: number;
}

/** Times are in ms from departure. */
export interface LegEntry {
  blockId: string;
  enterAt: number;
  /** Null for the target. */
  leaveAt: number | null;
  speed: number;
}

export interface Schedule {
  entries: LegEntry[];
  brakeAt: number;
  /** When it would pass the stop point without braking, as it was measured. */
  stopAt: number;
  /** When it stands there: later, because it brakes. */
  haltAt: number;
}

/** `arrival` is null for a train that was placed by hand. */
export function schedule(
  layout: Layout,
  route: Route,
  from: Place,
  arrival: Arrival | null,
  timings: readonly Timing[],
  speeds: ClassSpeeds,
): Schedule | { error: string } {
  const measured = (blockId: string, kind: Timing['kind'], start: string, end: string | null): number | undefined =>
    timings.find((t) => t.blockId === blockId && t.kind === kind && t.from === start && t.to === end)?.ms;

  /** From the stop point the train stands at to the way out. */
  const departure = (blockId: string, wayOut: string): number | undefined => {
    const start = measured(blockId, 'start', placeKey(from), wayOut);
    if (start !== undefined || !arrival) return start;
    // The rest of the way through the block, past where the train stopped.
    const through = measured(blockId, 'block', arrival.wayIn, wayOut);
    // A block time no longer than the stop time is a bad measurement.
    if (through !== undefined) return through > arrival.stopMs ? through - arrival.stopMs : undefined;
    // Reversed: the way it came in, driven backwards.
    return arrival.wayIn === wayOut ? arrival.stopMs : undefined;
  };

  const entries: LegEntry[] = [];
  let enterAt = 0;
  let stopAt = 0;
  for (const [i, { blockId, wayIn, wayOut }] of route.steps.entries()) {
    const block = layout.blocks.find((b) => b.id === blockId)!;
    let ms: number | undefined;
    if (i === 0) ms = departure(blockId, portKey(wayOut!));
    else if (wayOut) ms = measured(blockId, 'block', portKey(wayIn!), portKey(wayOut));
    else ms = measured(blockId, 'stop', portKey(wayIn!), null);
    if (ms === undefined) return { error: `calibrate ${block.name}` };

    const leaveAt = wayOut ? enterAt + ms : null;
    entries.push({ blockId, enterAt, leaveAt, speed: speeds[block.speedClass] });
    if (leaveAt === null) stopAt = enterAt + ms;
    else enterAt = leaveAt;
  }
  // It brakes over the last of the measured way; less when there is less of it in the last block.
  const brakeAt = Math.max(enterAt, stopAt - BRAKING_WAY_MS);
  return { entries, brakeAt, stopAt, haltAt: brakeAt + (stopAt - brakeAt) * (BRAKING_MS / BRAKING_WAY_MS) };
}
