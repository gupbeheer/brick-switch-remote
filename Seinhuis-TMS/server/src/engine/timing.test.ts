import { describe, expect, it } from 'vitest';
import type { ClassSpeeds, Timing } from '../drivers/types.ts';
import { DEFAULT_CLASS_SPEEDS, type Block, type Layout, type SpeedClass } from '../layout/geometry.ts';
import type { Place, Route } from './graph.ts';
import { schedule, type Arrival, type Schedule } from './timing.ts';

const block = (id: string, name: string, speedClass: SpeedClass): Block =>
  ({ id, name, color: '#e6194b', speedClass, cells: [], stopPoints: [] });

const layout: Layout = {
  version: 1, width: 16, height: 16, cells: [], lamps: [], signals: [], sensors: [],
  blocks: [block('a', 'Yard', 'slow'), block('b', 'Main', 'fast'), block('c', 'Station', 'crawl')],
};

const from: Place = { blockId: 'a', x: 1, y: 0, toward: 2 };

const route: Route = {
  steps: [
    { blockId: 'a', wayIn: null, wayOut: { x: 2, y: 0, point: 2 } },
    { blockId: 'b', wayIn: { x: 3, y: 0, point: 6 }, wayOut: { x: 4, y: 0, point: 2 } },
    { blockId: 'c', wayIn: { x: 5, y: 0, point: 6 }, wayOut: null },
  ],
  switches: [],
  end: { blockId: 'c', x: 6, y: 0, toward: 2 },
};

const start: Timing = { blockId: 'a', kind: 'start', from: '1,0,2', to: '2,0,2', ms: 1500 };
const through: Timing = { blockId: 'b', kind: 'block', from: '3,0,6', to: '4,0,2', ms: 4000 };
const stop: Timing = { blockId: 'c', kind: 'stop', from: '5,0,6', to: null, ms: 1200 };
/** Block 'a' passed through, coming in at the far end of the way out. */
const passing: Timing = { blockId: 'a', kind: 'block', from: '0,0,6', to: '2,0,2', ms: 5000 };

function run(
  timings: Timing[],
  arrival: Arrival | null = null,
  speeds: ClassSpeeds = DEFAULT_CLASS_SPEEDS,
): Schedule | { error: string } {
  return schedule(layout, route, from, arrival, timings, speeds);
}

function ok(result: Schedule | { error: string }): Schedule {
  if ('error' in result) throw new Error(result.error);
  return result;
}

const leaveStart = (result: Schedule | { error: string }) => ok(result).entries[0].leaveAt;

describe('schedule', () => {
  it('times every block of the leg from departure', () => {
    expect(run([start, through, stop])).toEqual({
      entries: [
        { blockId: 'a', enterAt: 0, leaveAt: 1500, speed: 40 },
        { blockId: 'b', enterAt: 1500, leaveAt: 5500, speed: 80 },
        { blockId: 'c', enterAt: 5500, leaveAt: null, speed: 25 },
      ],
      brakeAt: 6380,
      stopAt: 6700,
      haltAt: 6880,
    });
  });

  it('takes the speed of each block class from the train', () => {
    const speeds = { fast: 90, normal: 70, slow: 50, crawl: 30 };
    expect(ok(run([start, through, stop], null, speeds)).entries.map((e) => e.speed)).toEqual([50, 90, 30]);
  });

  it('does not brake before the target is entered', () => {
    const result = ok(run([start, through, { ...stop, ms: 200 }]));
    expect(result.stopAt).toBe(5700);
    expect(result.brakeAt).toBe(5500);
    // Less way to brake over, so for a shorter time.
    expect(result.haltAt).toBe(5812.5);
  });

  it('ignores times of other blocks, kinds and ways', () => {
    const others: Timing[] = [
      { ...start, to: '0,0,6', ms: 1 },
      { ...through, blockId: 'a', ms: 2 },
      { ...through, to: '3,0,6', ms: 3 },
      { ...stop, from: '6,0,2', ms: 4 },
    ];
    expect(ok(run([...others, start, through, stop])).stopAt).toBe(6700);
  });

  it('asks to calibrate the block whose time is missing', () => {
    expect(run([through, stop])).toEqual({ error: 'calibrate Yard' });
    expect(run([start, stop])).toEqual({ error: 'calibrate Main' });
    expect(run([start, through])).toEqual({ error: 'calibrate Station' });
  });

  it('leaves the start block on block time minus stop time of the way in', () => {
    const arrival = { wayIn: '0,0,6', stopMs: 3200 };
    expect(leaveStart(run([passing, through, stop], arrival))).toBe(1800);
  });

  it.each([3200, 3000])('asks to calibrate when the block time of %i ms is not longer than the stop time', (ms) => {
    const arrival = { wayIn: '0,0,6', stopMs: 3200 };
    expect(run([{ ...passing, ms }, through, stop], arrival)).toEqual({ error: 'calibrate Yard' });
  });

  it('prefers a measured start time to the arrival', () => {
    const arrival = { wayIn: '0,0,6', stopMs: 3200 };
    expect(leaveStart(run([start, passing, through, stop], arrival))).toBe(1500);
  });

  it('drives the stop time back after a reverse', () => {
    const arrival = { wayIn: '2,0,2', stopMs: 3200 };
    expect(leaveStart(run([through, stop], arrival))).toBe(3200);
  });

  it('asks to calibrate the start block when the arrival does not help', () => {
    expect(run([through, stop], { wayIn: '0,0,6', stopMs: 3200 })).toEqual({ error: 'calibrate Yard' });
  });
});
