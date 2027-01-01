import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyConfig, type Config } from '../config.ts';
import type { Position } from '../controller.ts';
import type { PlanConfig, Step, Timing, TrainConfig } from '../drivers/types.ts';
import {
  DEFAULT_CLASS_SPEEDS, paths, type Block, type Cell, type Hand, type Layout, type Point, type SpeedClass,
} from '../layout/geometry.ts';
import { Engine, stuckGroups, type EngineHost } from './engine.ts';
import { findRoute, placeKey, portKey, type Place } from './graph.ts';
import { FakeClock } from './positions.ts';

// Layout and host helpers, as in engine.test.ts.

/** A straight or curve joining points a and b. */
function piece(x: number, y: number, a: Point, b: Point): Cell {
  for (const kind of ['straight', 'curve'] as const) {
    for (let rotation = 0; rotation < 8; rotation++) {
      const cell: Cell = { x, y, kind, rotation: rotation as Point };
      const [{ from, to }] = paths(cell);
      if ((from === a && to === b) || (from === b && to === a)) return cell;
    }
  }
  throw new Error(`no piece ${a}-${b}`);
}

const pieces = (list: Array<[number, number, Point, Point]>): Cell[] => list.map((p) => piece(...p));

const switchCell = (x: number, y: number, rotation: Point, hand: Hand, switchId: string): Cell =>
  ({ x, y, kind: 'switch', rotation, hand, switchId });

function block(
  id: string, name: string, speedClass: SpeedClass, cells: Array<[number, number]>, stops: Array<[number, number, Point]>,
): Block {
  return {
    id, name, color: '#e6194b', speedClass,
    cells: cells.map(([x, y]) => ({ x, y })),
    stopPoints: stops.map(([x, y, toward]) => ({ x, y, toward })),
  };
}

const layoutOf = (cells: Cell[], blocks: Block[]): Layout =>
  ({ version: 1, width: 16, height: 16, cells, blocks, lamps: [], signals: [], sensors: [] });

/** An oval of twelve cells, clockwise: north (slow), east (fast), south (crawl), west (normal). */
function oval(): Layout {
  return layoutOf(
    pieces([
      [1, 0, 5, 2], [2, 0, 6, 2], [3, 0, 6, 3],
      [4, 1, 7, 4], [4, 2, 0, 4], [4, 3, 0, 5],
      [3, 4, 1, 6], [2, 4, 2, 6], [1, 4, 2, 7],
      [0, 3, 3, 0], [0, 2, 4, 0], [0, 1, 4, 1],
    ]),
    [
      block('north', 'North', 'slow', [[1, 0], [2, 0], [3, 0]], [[2, 0, 2]]),
      block('east', 'East', 'fast', [[4, 1], [4, 2], [4, 3]], [[4, 2, 4]]),
      block('south', 'South', 'crawl', [[3, 4], [2, 4], [1, 4]], [[2, 4, 6]]),
      block('west', 'West', 'normal', [[0, 3], [0, 2], [0, 1]], [[0, 2, 0]]),
    ],
  );
}

/** A line with a buffer at both ends: A (west) and B (east), each with a stop point both ways. */
function line(): Layout {
  return layoutOf(
    [
      { x: 0, y: 0, kind: 'buffer', rotation: 4 },
      ...pieces([1, 2, 3, 4, 5, 6].map((x): [number, number, Point, Point] => [x, 0, 6, 2])),
      { x: 7, y: 0, kind: 'buffer', rotation: 0 },
    ],
    [
      block('a', 'A', 'normal', [[0, 0], [1, 0], [2, 0], [3, 0]], [[2, 0, 2], [2, 0, 6]]),
      block('b', 'B', 'normal', [[4, 0], [5, 0], [6, 0], [7, 0]], [[5, 0, 2], [5, 0, 6]]),
    ],
  );
}

/** A loop with a passing siding between switches w1 at (2,1) and w2 at (6,1); all blocks normal. */
function siding(): Layout {
  return layoutOf(
    [
      switchCell(2, 1, 0, 'right', 'w1'),
      switchCell(6, 1, 4, 'left', 'w2'),
      ...pieces([
        [3, 1, 6, 2], [4, 1, 6, 2], [5, 1, 6, 2],
        [3, 2, 7, 2], [4, 2, 6, 2], [5, 2, 6, 1],
        [7, 1, 6, 3], [8, 2, 7, 4], [8, 3, 0, 5], [7, 4, 1, 6],
        [6, 4, 2, 6], [5, 4, 2, 6], [4, 4, 2, 6], [3, 4, 2, 6], [2, 4, 2, 6],
        [1, 4, 2, 7], [0, 3, 3, 0], [0, 2, 4, 1], [1, 1, 5, 2],
      ]),
    ],
    [
      block('home', 'Home', 'normal',
        [[6, 4], [5, 4], [4, 4], [3, 4], [2, 4], [1, 4], [0, 3], [0, 2], [1, 1], [2, 1]], [[4, 4, 6]]),
      block('main', 'Main', 'normal', [[3, 1], [4, 1], [5, 1]], [[4, 1, 2]]),
      block('siding', 'Siding', 'normal', [[3, 2], [4, 2], [5, 2]], [[4, 2, 2]]),
      block('east', 'East', 'normal', [[6, 1], [7, 1], [8, 2], [8, 3], [7, 4]], [[8, 2, 4]]),
    ],
  );
}

const place = (blockId: string, x: number, y: number, toward: Point): Place => ({ blockId, x, y, toward });
const NORTH = place('north', 2, 0, 2);
const SOUTH = place('south', 2, 4, 6);
const WEST = place('west', 0, 2, 0);
const HOME = place('home', 4, 4, 6);
const EAST = place('east', 8, 2, 4);

/** Times for the route from `from` to `to`: 1000 ms to leave, 2000 ms per block, 1500 ms to stop. */
function timingsFor(layout: Layout, from: Place, to: string): Timing[] {
  const route = findRoute(layout, from, to);
  if ('error' in route) throw new Error(route.error);
  return route.steps.map(({ blockId, wayIn, wayOut }, i): Timing => {
    if (i === 0) return { blockId, kind: 'start', from: placeKey(from), to: portKey(wayOut!), ms: 1000 };
    if (wayOut) return { blockId, kind: 'block', from: portKey(wayIn!), to: portKey(wayOut), ms: 2000 };
    return { blockId, kind: 'stop', from: portKey(wayIn!), to: null, ms: 1500 };
  });
}

const train = (id: string, name: string, timings: Timing[]): TrainConfig => ({
  id, name, deviceId: `d-${id}`, settings: {}, classSpeeds: DEFAULT_CLASS_SPEEDS, timings, timingsStale: false,
});

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function setup(layout: Layout, trains: TrainConfig[], plans: PlanConfig[], positions: Record<string, Position | null> = {}) {
  const clock = new FakeClock();
  const config: Config = { ...emptyConfig(), trains, plans };
  const drives: Array<{ at: number; trainId: string; percent: number }> = [];
  const reports: string[] = [];
  const ctx = {
    clock,
    config,
    layout,
    positions,
    drives,
    reports,
    failThrow: false,
    failDrive: false,
    engine: undefined as unknown as Engine,
    /** Moves time on 1 ms at a time, letting promises settle in between. */
    async advance(ms: number): Promise<void> {
      await flush();
      for (let i = 0; i < ms; i++) {
        clock.advance(1);
        await flush();
      }
    },
    /** When a speed above 0 follows a 0 (or comes first): the departures. */
    departures(trainId = 't1'): number[] {
      const own = drives.filter((d) => d.trainId === trainId);
      return own.filter((d, i) => d.percent !== 0 && (i === 0 || own[i - 1].percent === 0)).map((d) => d.at);
    },
    /** The speeds sent between `from` and `to` (inclusive). */
    speeds(from: number, to: number, trainId = 't1'): number[] {
      return drives.filter((d) => d.trainId === trainId && d.at >= from && d.at <= to).map((d) => d.percent);
    },
    /** When speed 0 was sent. */
    stops(trainId = 't1'): number[] {
      return drives.filter((d) => d.trainId === trainId && d.percent === 0).map((d) => d.at);
    },
    run: (trainId = 't1') => {
      const { run, step } = ctx.engine.state().trains[trainId];
      return { run, step };
    },
  };
  const host: EngineHost = {
    config: () => ctx.config,
    layout: () => ctx.layout,
    positions: () => ctx.positions,
    drive: async (trainId, percent) => {
      drives.push({ at: clock.now(), trainId, percent });
      if (ctx.failDrive && percent > 0) throw new Error('hub gone');
    },
    throwSwitch: async (switchId, position) => {
      if (ctx.failThrow) throw new Error('box gone');
      ctx.positions[switchId] = position;
    },
    setManualSwitch: async () => {},
    saveTimings: async () => {},
    changed: () => {},
    report: (message) => {
      reports.push(message);
    },
    speeds: () => ({}),
    handDriven: () => false,
    emergencyStop: (message) => {
      reports.push(message);
    },
  };
  ctx.engine = new Engine(host, clock);
  return ctx;
}

const driveTo = (blockId: string): Step => ({ kind: 'driveTo', blockId });
const wait = (seconds: number): Step => ({ kind: 'wait', seconds });
const reverse: Step = { kind: 'reverse' };

/**
 * Train 1 at North, timed for North to South and South to North (each leg 4500 ms).
 * The plan: drive to South, wait 5 s, drive to North.
 */
function roundTrip(repeat: boolean) {
  const layout = oval();
  const ctx = setup(
    layout,
    [train('t1', 'Train 1', [...timingsFor(layout, NORTH, 'south'), ...timingsFor(layout, SOUTH, 'north')])],
    [{ trainId: 't1', steps: [driveTo('south'), wait(5), driveTo('north')], repeat }],
  );
  ctx.engine.place('t1', 'north', 2, 0, 2);
  return ctx;
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 10));
  process.off('unhandledRejection', onUnhandled);
  expect(unhandled).toEqual([]);
});

describe('running a plan', () => {
  it('a repeating plan runs round twice with the expected timeline', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    expect(ctx.run()).toEqual({ run: 'plan', step: 0 });
    expect(ctx.engine.isRunning('t1')).toBe(true);
    await ctx.advance(5000);
    expect(ctx.run()).toEqual({ run: 'plan', step: 1 });
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH);
    await ctx.advance(5000);
    expect(ctx.run()).toEqual({ run: 'plan', step: 2 });
    await ctx.advance(5000);
    expect(ctx.run()).toEqual({ run: 'plan', step: 0 });
    await ctx.advance(28_720 - 15_000);
    // Leg 0..4680, wait to 9680, leg to 14360; again from 14360.
    expect(ctx.departures()).toEqual([0, 9680, 14_360, 24_040, 28_720]);
    // The third round leaves at once after the second arrival.
    expect(ctx.stops()).toEqual([4680, 14_360, 19_040, 28_720]);
    expect(ctx.reports).toEqual([]);
  });

  it('a plan without repeat ends after the last step', async () => {
    const ctx = roundTrip(false);
    ctx.engine.startPlan('t1');
    await ctx.advance(14_360);
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(ctx.engine.isRunning('t1')).toBe(false);
    expect(ctx.engine.state().trains.t1.place).toEqual(NORTH);
    const count = ctx.drives.length;
    await ctx.advance(10_000);
    expect(ctx.drives).toHaveLength(count);
  });

  it('a reverse on a line with a buffer, then driving back, uses the stop time', async () => {
    const layout = line();
    const atA = place('a', 2, 0, 2);
    const back = findRoute(layout, place('b', 5, 0, 6), 'a');
    if ('error' in back) throw new Error(back.error);
    const stopInA = back.steps.at(-1)!.wayIn!;
    const ctx = setup(
      layout,
      [train('t1', 'Train 1', [
        ...timingsFor(layout, atA, 'b'),
        { blockId: 'a', kind: 'stop', from: portKey(stopInA), to: null, ms: 1800 },
      ])],
      [{ trainId: 't1', steps: [driveTo('b'), reverse, driveTo('a')], repeat: false }],
    );
    ctx.engine.place('t1', 'a', 2, 0, 2);
    ctx.engine.startPlan('t1');
    // A to B: 1000 + 1500, and 180 for braking. Back: B left after B's stop time 1500, then 1800 to stop in A, and 180.
    await ctx.advance(2680);
    expect(ctx.engine.state().trains.t1.place).toEqual(place('b', 5, 0, 6));
    await ctx.advance(3479);
    expect(ctx.stops()).toEqual([2680]);
    await ctx.advance(1);
    expect(ctx.departures()).toEqual([0, 2680]);
    expect(ctx.stops()).toEqual([2680, 6160]);
    expect(ctx.reports).toEqual([]);
    expect(ctx.engine.state().trains.t1.place).toEqual(place('a', 2, 0, 6));
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
  });
});

describe('direction', () => {
  /** The buffered line: Train 1 at A facing B, timed both ways (each leg 2500 ms). */
  function shuttle(steps: Step[]) {
    const layout = line();
    const atA = place('a', 2, 0, 2);
    const ctx = setup(
      layout,
      [train('t1', 'Train 1', [...timingsFor(layout, atA, 'b'), ...timingsFor(layout, place('b', 5, 0, 6), 'a')])],
      [{ trainId: 't1', steps, repeat: false }],
    );
    ctx.engine.place('t1', 'a', 2, 0, 2);
    return ctx;
  }

  it('after a reverse the leg sends only negative speeds; a second reverse makes them positive again', async () => {
    const ctx = shuttle([driveTo('b'), reverse, driveTo('a'), reverse, driveTo('b')]);
    expect(ctx.engine.state().trains.t1.backwards).toBe(false);
    ctx.engine.startPlan('t1');
    await ctx.advance(2680);
    expect(ctx.engine.state().trains.t1.backwards).toBe(true);
    await ctx.advance(2680);
    expect(ctx.engine.state().trains.t1.backwards).toBe(false);
    await ctx.advance(2680);
    expect(ctx.departures()).toEqual([0, 2680, 5360]);
    expect(ctx.stops()).toEqual([2680, 5360, 8040]);
    const first = ctx.speeds(0, 2679);
    const second = ctx.speeds(2680, 5359).slice(1); // the 0 at 2680 ends the first leg
    const third = ctx.speeds(5360, 8039).slice(1);
    expect(first.length).toBeGreaterThan(3);
    expect(first.every((p) => p > 0)).toBe(true);
    expect(second.length).toBeGreaterThan(3);
    expect(second.every((p) => p < 0)).toBe(true);
    expect(third.every((p) => p > 0)).toBe(true);
    expect(ctx.engine.state().trains.t1.place).toEqual(place('b', 5, 0, 2));
  });

  it('a stop while running backwards sends a plain 0, and nothing after it', async () => {
    const ctx = shuttle([driveTo('b'), reverse, driveTo('a')]);
    ctx.engine.startPlan('t1');
    await ctx.advance(3000);
    expect(ctx.drives.at(-1)!.percent).toBeLessThan(0);
    await ctx.engine.stopPlan('t1');
    const last = ctx.drives.at(-1)!;
    expect(last.at).toBe(3000);
    expect(Object.is(last.percent, 0)).toBe(true);
    const count = ctx.drives.length;
    await ctx.advance(10_000);
    expect(ctx.drives).toHaveLength(count);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: null, run: 'idle', backwards: false });
  });

  it('a reverse that cannot turn the train ends the plan and keeps the direction', async () => {
    const ctx = shuttle([reverse, wait(1)]);
    const before = ctx.engine.state().trains.t1.place;
    // No other end to face: here the cell is gone and no layout change was handled yet.
    ctx.layout = { ...ctx.layout, cells: ctx.layout.cells.filter((c) => !(c.x === before!.x && c.y === before!.y)) };
    ctx.engine.startPlan('t1');
    await ctx.advance(1);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: before, run: 'idle', backwards: false });
    expect(ctx.reports).toEqual([`Train 1: cannot turn round at ${before!.x + 1}, ${before!.y + 1}`]);
  });

  it('placing resets the direction', async () => {
    const ctx = shuttle([reverse, wait(1)]);
    ctx.engine.startPlan('t1');
    await ctx.advance(1);
    expect(ctx.engine.state().trains.t1.backwards).toBe(true);
    await ctx.advance(1000);
    expect(ctx.run().run).toBe('idle');
    ctx.engine.place('t1', 'a', 2, 0, 2);
    expect(ctx.engine.state().trains.t1.backwards).toBe(false);
    ctx.engine.unplace('t1');
    expect(ctx.engine.state().trains.t1.backwards).toBe(false);
  });
});

describe('layout saves', () => {
  it('an unchanged save keeps a reversed train and its plan', async () => {
    const ctx = roundTrip(true);
    ctx.config = { ...ctx.config, plans: [{ trainId: 't1', steps: [driveTo('south'), reverse, wait(60)], repeat: false }] };
    ctx.engine.startPlan('t1');
    await ctx.advance(5000);
    expect(ctx.run()).toEqual({ run: 'plan', step: 2 });
    const reversedSouth = place('south', 2, 4, 2);
    expect(ctx.engine.state().trains.t1.place).toEqual(reversedSouth);
    ctx.layout = { ...ctx.layout, lamps: [{ x: 9, y: 9, lightId: 'l1' }] };
    ctx.engine.layoutChanged();
    expect(ctx.engine.state().trains.t1.place).toEqual(reversedSouth);
    expect(ctx.engine.state().trains.t1.backwards).toBe(true);
    expect(ctx.run()).toEqual({ run: 'plan', step: 2 });
    expect(ctx.reports).toEqual([]);
  });

  it('removing the cell of a reversed train unplaces it, ends the plan and reports it', async () => {
    const ctx = roundTrip(true);
    ctx.config = { ...ctx.config, plans: [{ trainId: 't1', steps: [driveTo('south'), reverse, wait(60)], repeat: true }] };
    ctx.engine.startPlan('t1');
    await ctx.advance(5000);
    ctx.layout = { ...ctx.layout, cells: ctx.layout.cells.filter((c) => !(c.x === 2 && c.y === 4)) };
    ctx.engine.layoutChanged();
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: null, run: 'idle', step: null, backwards: false });
    expect(ctx.engine.state().reserved).toEqual({});
    expect(ctx.reports).toEqual(['Train 1: removed from the drawing by a layout change']);
    await ctx.advance(70_000);
    expect(ctx.departures()).toEqual([0]);
  });

  it('a save that removes a block on the route of a planned leg ends the plan and reports it', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    await ctx.advance(1500);
    ctx.layout = { ...ctx.layout, blocks: ctx.layout.blocks.filter((b) => b.id !== 'east') };
    ctx.engine.layoutChanged();
    expect(ctx.drives.at(-1)).toEqual({ at: 1500, trainId: 't1', percent: 0 });
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(ctx.reports).toEqual(['Train 1: removed from the drawing by a layout change']);
    await ctx.advance(30_000);
    expect(ctx.departures()).toEqual([0]);
  });

  it('a waiting planned train that keeps its place is told its plan stopped, not that it was removed', async () => {
    const layout = oval();
    const ctx = setup(layout,
      [train('t1', 'Train 1', timingsFor(layout, NORTH, 'south')), train('t2', 'Train 2', [])],
      [{ trainId: 't1', steps: [driveTo('south')], repeat: false }]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    ctx.engine.place('t2', 'east', 4, 2, 4);
    ctx.engine.startPlan('t1');
    await ctx.advance(10);
    expect(ctx.engine.state().trains.t1.waiting).toBe('waiting for East (Train 2)');
    ctx.layout = { ...ctx.layout, blocks: ctx.layout.blocks.filter((b) => b.id !== 'south') };
    ctx.engine.layoutChanged();
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: NORTH, run: 'idle', waiting: null });
    expect(ctx.reports).toEqual(['Train 1: plan stopped by a layout change']);
  });
});

describe('pausing', () => {
  it('pause during a drive holds after the arrival; resume goes on with the next step', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    await ctx.advance(1000);
    ctx.engine.pausePlan('t1');
    expect(ctx.run()).toEqual({ run: 'plan', step: 0 });
    await ctx.advance(3680);
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH);
    expect(ctx.run()).toEqual({ run: 'paused', step: 0 });
    expect(ctx.engine.isRunning('t1')).toBe(true);
    await ctx.advance(20_000);
    expect(ctx.departures()).toEqual([0]);
    ctx.engine.resumePlan('t1');
    await ctx.advance(10);
    expect(ctx.run()).toEqual({ run: 'plan', step: 1 });
    await ctx.advance(4990);
    // The wait starts at the resume (24680) and ends 5 s later.
    expect(ctx.departures()).toEqual([0, 29_680]);
  });

  it('pause during a wait holds after the wait', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    await ctx.advance(6000);
    ctx.engine.pausePlan('t1');
    await ctx.advance(3679);
    expect(ctx.run()).toEqual({ run: 'plan', step: 1 });
    await ctx.advance(1);
    expect(ctx.run()).toEqual({ run: 'paused', step: 1 });
    await ctx.advance(2500);
    expect(ctx.departures()).toEqual([0]);
    ctx.engine.resumePlan('t1');
    expect(ctx.run()).toEqual({ run: 'plan', step: 1 });
    await ctx.advance(1);
    expect(ctx.run()).toEqual({ run: 'plan', step: 2 });
    expect(ctx.departures()).toEqual([0, 12_180]);
  });

  it('pausing the last step of a plan without repeat just ends it', async () => {
    const ctx = roundTrip(false);
    ctx.engine.startPlan('t1');
    await ctx.advance(10_000);
    ctx.engine.pausePlan('t1');
    await ctx.advance(4360);
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
  });

  it('refuses pausing a paused plan, resuming a running one, and both with no plan running', async () => {
    const ctx = roundTrip(true);
    expect(() => ctx.engine.pausePlan('t1')).toThrow('Train 1 runs no plan');
    expect(() => ctx.engine.resumePlan('t1')).toThrow('Train 1 is not paused');
    ctx.engine.startPlan('t1');
    expect(() => ctx.engine.resumePlan('t1')).toThrow('Train 1 is not paused');
    ctx.engine.pausePlan('t1');
    await ctx.advance(4680);
    expect(ctx.run().run).toBe('paused');
    expect(() => ctx.engine.pausePlan('t1')).toThrow('Train 1 is paused');
    expect(() => ctx.engine.pausePlan('nope')).toThrow('no such train');
  });
});

describe('stopping a plan', () => {
  it('stop during a drive brakes now and unplaces the train', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    await ctx.advance(1500);
    await ctx.engine.stopPlan('t1');
    expect(ctx.drives.at(-1)).toEqual({ at: 1500, trainId: 't1', percent: 0 });
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.state().reserved).toEqual({});
    const count = ctx.drives.length;
    await ctx.advance(30_000);
    expect(ctx.drives).toHaveLength(count);
    expect(ctx.engine.isRunning('t1')).toBe(false);
  });

  it('stop during a wait keeps the place, and nothing drives later', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    await ctx.advance(6000);
    await ctx.engine.stopPlan('t1');
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH);
    await ctx.advance(30_000);
    expect(ctx.departures()).toEqual([0]);
  });

  it('stop while paused ends the plan', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    ctx.engine.pausePlan('t1');
    await ctx.advance(4500);
    await ctx.engine.stopPlan('t1');
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(() => ctx.engine.resumePlan('t1')).toThrow('Train 1 is not paused');
    await ctx.advance(20_000);
    expect(ctx.departures()).toEqual([0]);
  });

  it('a plan can start again after a stop, from the first step', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    await ctx.advance(6000);
    await ctx.engine.stopPlan('t1');
    ctx.config = {
      ...ctx.config,
      trains: [train('t1', 'Train 1', [...ctx.config.trains[0].timings, ...timingsFor(ctx.layout, SOUTH, 'west')])],
      plans: [{ trainId: 't1', steps: [driveTo('west')], repeat: false }],
    };
    ctx.engine.startPlan('t1');
    await ctx.advance(10_000);
    expect(ctx.departures()).toEqual([0, 6000]);
    expect(ctx.engine.state().trains.t1.place).toEqual(WEST);
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
  });

  it('stopAll ends every plan', async () => {
    const layout = oval();
    const ctx = setup(
      layout,
      [
        train('t1', 'Train 1', [...timingsFor(layout, NORTH, 'south'), ...timingsFor(layout, SOUTH, 'north')]),
        train('t2', 'Train 2', [...timingsFor(layout, WEST, 'north')]),
      ],
      [
        { trainId: 't1', steps: [driveTo('south'), wait(5), driveTo('north')], repeat: true },
        { trainId: 't2', steps: [wait(60), driveTo('north')], repeat: true },
      ],
    );
    ctx.engine.place('t1', 'north', 2, 0, 2);
    ctx.engine.place('t2', 'west', 0, 2, 0);
    ctx.engine.startPlan('t1');
    ctx.engine.startPlan('t2');
    await ctx.advance(1500);
    await ctx.engine.stopAll();
    expect(ctx.run('t1')).toEqual({ run: 'idle', step: null });
    expect(ctx.run('t2')).toEqual({ run: 'idle', step: null });
    expect(ctx.engine.state().reserved).toEqual({ west: 't2' });
    await ctx.advance(70_000);
    expect(ctx.departures('t1')).toEqual([0]);
    expect(ctx.departures('t2')).toEqual([]);
  });

  it('a driver failure during a drive is reported once and ends the plan', async () => {
    const ctx = roundTrip(true);
    ctx.failDrive = true;
    ctx.engine.startPlan('t1');
    await ctx.advance(10);
    expect(ctx.reports).toEqual(['Train 1: hub gone']);
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(ctx.engine.state().trains.t1.place).toBeNull();
  });

  it('trainDeleted during a wait ends the plan', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    await ctx.advance(6000);
    ctx.engine.trainDeleted('t1');
    await ctx.advance(30_000);
    expect(ctx.departures()).toEqual([0]);
    expect(ctx.reports).toEqual([]);
  });

  it('a layout save that removes the block of a waiting train unplaces it and ends the plan', async () => {
    const ctx = roundTrip(true);
    ctx.engine.startPlan('t1');
    await ctx.advance(6000);
    ctx.layout = { ...ctx.layout, blocks: ctx.layout.blocks.filter((b) => b.id !== 'south') };
    ctx.engine.layoutChanged();
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    await ctx.advance(30_000);
    expect(ctx.departures()).toEqual([0]);
    expect(ctx.reports).toEqual(['Train 1: removed from the drawing by a layout change']);
  });
});

describe('step errors', () => {
  it('a later step with a missing timing ends the plan with "calibrate <block>" and releases reservations', async () => {
    const layout = oval();
    // South can be left, but West has no block time.
    const timings = [
      ...timingsFor(layout, NORTH, 'south'),
      ...timingsFor(layout, SOUTH, 'north').filter((t) => t.blockId !== 'west'),
    ];
    const ctx = setup(layout, [train('t1', 'Train 1', timings)],
      [{ trainId: 't1', steps: [driveTo('south'), driveTo('north')], repeat: true }]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    ctx.engine.startPlan('t1');
    await ctx.advance(4680);
    expect(ctx.reports).toEqual(['Train 1: calibrate West']);
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH);
    // East was left at 3000; its margin runs to 5000.
    expect(ctx.engine.state().reserved).toEqual({ south: 't1', east: 't1' });
    await ctx.advance(320);
    expect(ctx.engine.state().reserved).toEqual({ south: 't1' });
    const count = ctx.drives.length;
    await ctx.advance(10_000);
    expect(ctx.drives).toHaveLength(count);
    expect(ctx.engine.isRunning('t1')).toBe(false);
  });

  it('a route error ends the plan', async () => {
    const ctx = roundTrip(true);
    ctx.config = { ...ctx.config, plans: [{ trainId: 't1', steps: [wait(1), driveTo('nowhere')], repeat: true }] };
    ctx.engine.startPlan('t1');
    await ctx.advance(1000);
    expect(ctx.reports).toEqual(['Train 1: no such block']);
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(ctx.engine.state().trains.t1.place).toEqual(NORTH);
  });

  it('a failed switch throw ends the plan; the train stands and keeps only its block', async () => {
    const layout = siding();
    const ctx = setup(
      layout,
      [train('t1', 'Train 1', [...timingsFor(layout, HOME, 'east'), ...timingsFor(layout, EAST, 'siding')])],
      [{ trainId: 't1', steps: [driveTo('east'), driveTo('siding')], repeat: false }],
      { w1: 'straight', w2: 'straight' },
    );
    ctx.config = { ...ctx.config, engine: { marginMs: 0 } };
    ctx.engine.place('t1', 'home', 4, 4, 6);
    ctx.engine.startPlan('t1');
    await ctx.advance(4580);
    ctx.failThrow = true;
    await ctx.advance(100);
    expect(ctx.reports).toEqual(['Train 1: box gone']);
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
    expect(ctx.engine.state().trains.t1.place).toEqual(EAST);
    expect(ctx.engine.state().reserved).toEqual({ east: 't1' });
    expect(ctx.departures()).toEqual([0]);
  });
});

describe('starting', () => {
  it('refuses a train without a plan, not placed, or already running', async () => {
    const ctx = roundTrip(true);
    expect(() => ctx.engine.startPlan('nope')).toThrow('no such train');
    ctx.config = { ...ctx.config, trains: [...ctx.config.trains, train('t2', 'Train 2', [])] };
    expect(() => ctx.engine.startPlan('t2')).toThrow('Train 2 has no plan');
    ctx.config = { ...ctx.config, plans: [...ctx.config.plans, { trainId: 't2', steps: [wait(1)], repeat: false }] };
    expect(() => ctx.engine.startPlan('t2')).toThrow('Train 2 is not placed');
    ctx.engine.startPlan('t1');
    expect(() => ctx.engine.startPlan('t1')).toThrow('Train 1 is running');
    ctx.engine.pausePlan('t1');
    await ctx.advance(4500);
    expect(() => ctx.engine.startPlan('t1')).toThrow('Train 1 is running');
  });

  it('refuses a train driving a leg outside a plan', () => {
    const ctx = roundTrip(true);
    void ctx.engine.drive('t1', 'south');
    expect(() => ctx.engine.startPlan('t1')).toThrow('Train 1 is running');
  });

  it('refuses an empty plan and a plan of only reverse steps', () => {
    const ctx = roundTrip(true);
    ctx.config = { ...ctx.config, plans: [{ trainId: 't1', steps: [], repeat: true }] };
    expect(() => ctx.engine.startPlan('t1')).toThrow('plan is empty');
    ctx.config = { ...ctx.config, plans: [{ trainId: 't1', steps: [reverse, reverse], repeat: true }] };
    expect(() => ctx.engine.startPlan('t1')).toThrow('plan needs a drive or wait step');
    expect(ctx.run()).toEqual({ run: 'idle', step: null });
  });

  it('runs the steps as they were at the start', async () => {
    const ctx = roundTrip(false);
    ctx.engine.startPlan('t1');
    ctx.config = { ...ctx.config, plans: [{ trainId: 't1', steps: [wait(1)], repeat: false }] };
    await ctx.advance(14_000);
    expect(ctx.departures()).toEqual([0, 9680]);
  });
});

describe('waiting for each other', () => {
  const MAIN = place('main', 4, 1, 2);
  const SIDING = place('siding', 4, 2, 2);
  const OVAL_EAST = place('east', 4, 2, 4);

  /** Red in Home plans to drive to East; Blue in East plans to drive to Main through Home. */
  function standoff() {
    const layout = siding();
    const ctx = setup(layout,
      [
        train('red', 'Red train', timingsFor(layout, HOME, 'east')),
        train('blue', 'Blue train', timingsFor(layout, EAST, 'main')),
        train('green', 'Green train', timingsFor(layout, SIDING, 'east')),
      ],
      [
        { trainId: 'red', steps: [driveTo('east')], repeat: false },
        { trainId: 'blue', steps: [driveTo('main')], repeat: false },
        { trainId: 'green', steps: [driveTo('east')], repeat: false },
      ],
      { w1: 'straight', w2: 'straight' });
    ctx.engine.place('red', 'home', HOME.x, HOME.y, HOME.toward);
    ctx.engine.place('blue', 'east', EAST.x, EAST.y, EAST.toward);
    return ctx;
  }
  const waiting = (ctx: ReturnType<typeof setup>, trainId: string) => ctx.engine.state().trains[trainId].waiting;

  it('two trains that wait for each other are told so, and it is reported once', async () => {
    const ctx = standoff();
    ctx.engine.startPlan('red');
    await ctx.advance(10);
    expect(waiting(ctx, 'red')).toBe('waiting for East (Blue train)');
    ctx.engine.startPlan('blue');
    await ctx.advance(10);
    const text = 'Blue train and Red train are waiting for each other';
    expect(waiting(ctx, 'red')).toBe(text);
    expect(waiting(ctx, 'blue')).toBe(text);
    expect(ctx.reports).toEqual([text]);
    // Retries, here after a reservation change elsewhere, do not report it again.
    ctx.engine.place('green', 'siding', SIDING.x, SIDING.y, SIDING.toward);
    await ctx.advance(5000);
    expect(ctx.reports).toEqual([text]);
    expect(ctx.departures('red')).toEqual([]);
    expect(ctx.departures('blue')).toEqual([]);
    expect(ctx.run('red')).toEqual({ run: 'plan', step: 0 });
  });

  it('three trains in a circle are named in circle order, from the one that closed it', async () => {
    const layout = oval();
    const ctx = setup(layout,
      [
        train('t1', 'Red train', timingsFor(layout, NORTH, 'east')),
        train('t2', 'Blue train', timingsFor(layout, OVAL_EAST, 'south')),
        train('t3', 'Green train', timingsFor(layout, SOUTH, 'north')),
      ],
      [
        { trainId: 't1', steps: [driveTo('east')], repeat: false },
        { trainId: 't2', steps: [driveTo('south')], repeat: false },
        { trainId: 't3', steps: [driveTo('north')], repeat: false },
      ]);
    ctx.engine.place('t1', 'north', NORTH.x, NORTH.y, NORTH.toward);
    ctx.engine.place('t2', 'east', OVAL_EAST.x, OVAL_EAST.y, OVAL_EAST.toward);
    ctx.engine.place('t3', 'south', SOUTH.x, SOUTH.y, SOUTH.toward);
    ctx.engine.startPlan('t1');
    ctx.engine.startPlan('t2');
    await ctx.advance(10);
    expect(ctx.reports).toEqual([]);
    ctx.engine.startPlan('t3');
    await ctx.advance(10);
    const text = 'Green train, Red train and Blue train are waiting for each other';
    for (const id of ['t1', 't2', 't3']) expect(waiting(ctx, id)).toBe(text);
    expect(ctx.reports).toEqual([text]);
  });

  it('circles that share trains are one group, reported once', async () => {
    const layout = oval();
    // Red needs East (Blue); Blue needs South, West (Green) and North (Red); Green needs North (Red).
    const ctx = setup(layout,
      [
        train('t1', 'Red train', timingsFor(layout, NORTH, 'south')),
        train('t2', 'Blue train', timingsFor(layout, OVAL_EAST, 'north')),
        train('t3', 'Green train', timingsFor(layout, WEST, 'north')),
      ],
      [
        { trainId: 't1', steps: [driveTo('south')], repeat: false },
        { trainId: 't2', steps: [driveTo('north')], repeat: false },
        { trainId: 't3', steps: [driveTo('north')], repeat: false },
      ]);
    ctx.engine.place('t1', 'north', NORTH.x, NORTH.y, NORTH.toward);
    ctx.engine.place('t2', 'east', OVAL_EAST.x, OVAL_EAST.y, OVAL_EAST.toward);
    ctx.engine.place('t3', 'west', WEST.x, WEST.y, WEST.toward);
    ctx.engine.startPlan('t1');
    ctx.engine.startPlan('t3');
    await ctx.advance(10);
    expect(ctx.reports).toEqual([]);
    ctx.engine.startPlan('t2');
    await ctx.advance(10);
    // The train that closed it first, then the others in config order.
    const text = 'Blue train, Red train and Green train are waiting for each other';
    for (const id of ['t1', 't2', 't3']) expect(waiting(ctx, id)).toBe(text);
    expect(ctx.reports).toEqual([text]);
    // Retries report it not again; nothing moves.
    await ctx.advance(5000);
    expect(ctx.reports).toEqual([text]);
    for (const id of ['t1', 't2', 't3']) expect(ctx.departures(id)).toEqual([]);
  });

  it('three trains that all wait on each other are one group, reported again only as it grows', async () => {
    const layout = oval();
    // Each drives to the block behind it, so each needs the blocks of both others.
    const ctx = setup(layout,
      [
        train('t1', 'Red train', timingsFor(layout, NORTH, 'west')),
        train('t2', 'Blue train', timingsFor(layout, OVAL_EAST, 'north')),
        train('t3', 'Green train', timingsFor(layout, SOUTH, 'east')),
      ],
      [
        { trainId: 't1', steps: [driveTo('west')], repeat: false },
        { trainId: 't2', steps: [driveTo('north')], repeat: false },
        { trainId: 't3', steps: [driveTo('east')], repeat: false },
      ]);
    ctx.engine.place('t1', 'north', NORTH.x, NORTH.y, NORTH.toward);
    ctx.engine.place('t2', 'east', OVAL_EAST.x, OVAL_EAST.y, OVAL_EAST.toward);
    ctx.engine.place('t3', 'south', SOUTH.x, SOUTH.y, SOUTH.toward);
    ctx.engine.startPlan('t1');
    ctx.engine.startPlan('t2');
    await ctx.advance(10);
    ctx.engine.startPlan('t3');
    await ctx.advance(10);
    // Red and Blue wait on each other before Green starts.
    const pair = 'Blue train and Red train are waiting for each other';
    const text = 'Green train, Red train and Blue train are waiting for each other';
    for (const id of ['t1', 't2', 't3']) expect(waiting(ctx, id)).toBe(text);
    expect(ctx.reports).toEqual([pair, text]);
    await ctx.advance(5000);
    expect(ctx.reports).toEqual([pair, text]);
  });

  it('a train that waits on a circle without being in it keeps its own text', async () => {
    const ctx = standoff();
    ctx.engine.place('green', 'siding', SIDING.x, SIDING.y, SIDING.toward);
    ctx.engine.startPlan('red');
    ctx.engine.startPlan('blue');
    await ctx.advance(10);
    ctx.engine.startPlan('green');
    await ctx.advance(10);
    const text = 'Blue train and Red train are waiting for each other';
    expect(waiting(ctx, 'red')).toBe(text);
    expect(waiting(ctx, 'blue')).toBe(text);
    expect(waiting(ctx, 'green')).toBe('waiting for East (Blue train)');
    expect(ctx.reports).toEqual([text]);
  });

  it('stopping one plan clears the text on the other, which then waits normally or drives on', async () => {
    const ctx = standoff();
    ctx.engine.startPlan('red');
    ctx.engine.startPlan('blue');
    await ctx.advance(10);
    await ctx.engine.stopPlan('blue');
    await ctx.advance(10);
    expect(waiting(ctx, 'blue')).toBeNull();
    expect(waiting(ctx, 'red')).toBe('waiting for East (Blue train)');
    ctx.engine.unplace('blue');
    await ctx.advance(10);
    expect(waiting(ctx, 'red')).toBeNull();
    expect(ctx.departures('red')).toEqual([20]);
    expect(ctx.reports).toEqual(['Blue train and Red train are waiting for each other']);
  });

  it('a block kept only by its release margin makes no circle', async () => {
    const layout = oval();
    const ctx = setup(layout,
      [
        train('red', 'Red train', timingsFor(layout, OVAL_EAST, 'west')),
        train('blue', 'Blue train', [...timingsFor(layout, WEST, 'north'), ...timingsFor(layout, NORTH, 'east')]),
      ],
      [
        { trainId: 'red', steps: [driveTo('west')], repeat: false },
        { trainId: 'blue', steps: [driveTo('north'), driveTo('east')], repeat: false },
      ]);
    ctx.engine.place('red', 'east', OVAL_EAST.x, OVAL_EAST.y, OVAL_EAST.toward);
    ctx.engine.place('blue', 'west', WEST.x, WEST.y, WEST.toward);
    ctx.engine.startPlan('red');
    ctx.engine.startPlan('blue');
    await ctx.advance(10);
    expect(waiting(ctx, 'red')).toBe('waiting for West (Blue train)');
    // Blue stands in North from 2500 and waits for East (Red); West is kept by its margin to 3000.
    await ctx.advance(2700);
    expect(waiting(ctx, 'blue')).toBe('waiting for East (Red train)');
    expect(waiting(ctx, 'red')).toBe('waiting for West (Blue train)');
    await ctx.advance(20_000);
    expect(ctx.reports).toEqual([]);
    expect(ctx.engine.state().trains.red.place).toEqual(WEST);
    expect(ctx.engine.state().trains.blue.place).toEqual(OVAL_EAST);
  });

  it('a circle is still found when one block is kept by a margin and another by a standing train', async () => {
    const layout = oval();
    const ctx = setup(layout,
      [
        train('red', 'Red train', timingsFor(layout, OVAL_EAST, 'north')),
        train('blue', 'Blue train', [...timingsFor(layout, WEST, 'north'), ...timingsFor(layout, NORTH, 'east')]),
      ],
      [
        { trainId: 'red', steps: [driveTo('north')], repeat: false },
        { trainId: 'blue', steps: [driveTo('north'), driveTo('east')], repeat: false },
      ]);
    ctx.engine.place('red', 'east', OVAL_EAST.x, OVAL_EAST.y, OVAL_EAST.toward);
    ctx.engine.place('blue', 'west', WEST.x, WEST.y, WEST.toward);
    ctx.engine.startPlan('red');
    ctx.engine.startPlan('blue');
    await ctx.advance(10);
    expect(waiting(ctx, 'red')).toBe('waiting for West (Blue train)');
    // At 2700 Red needs West (Blue's margin) and North (Blue stands there); Blue waits for East.
    await ctx.advance(2700);
    const text = 'Blue train and Red train are waiting for each other';
    expect(waiting(ctx, 'red')).toBe(text);
    expect(waiting(ctx, 'blue')).toBe(text);
    await ctx.advance(5000);
    expect(waiting(ctx, 'red')).toBe(text);
    expect(ctx.reports).toEqual([text]);
  });

  it('two trains waiting for the same block of a moving train are no circle', async () => {
    const layout = oval();
    const ctx = setup(layout,
      [
        train('t1', 'Red train', timingsFor(layout, NORTH, 'east')),
        train('t2', 'Blue train', timingsFor(layout, WEST, 'north')),
        train('t3', 'Green train', timingsFor(layout, SOUTH, 'north')),
      ],
      [
        { trainId: 't1', steps: [driveTo('east')], repeat: false },
        { trainId: 't2', steps: [driveTo('north')], repeat: false },
        { trainId: 't3', steps: [driveTo('north')], repeat: false },
      ]);
    ctx.engine.place('t1', 'north', NORTH.x, NORTH.y, NORTH.toward);
    ctx.engine.place('t2', 'west', WEST.x, WEST.y, WEST.toward);
    ctx.engine.place('t3', 'south', SOUTH.x, SOUTH.y, SOUTH.toward);
    ctx.engine.startPlan('t1');
    await ctx.advance(10);
    ctx.engine.startPlan('t2');
    ctx.engine.startPlan('t3');
    await ctx.advance(10);
    expect(waiting(ctx, 't2')).toBe('waiting for North (Red train)');
    expect(waiting(ctx, 't3')).toBe('waiting for West (Blue train)');
    await ctx.advance(10_000);
    expect(ctx.engine.state().trains.t2.place).toEqual(NORTH);
    expect(waiting(ctx, 't3')).toBe('waiting for North (Blue train)');
    expect(ctx.reports).toEqual([]);
  });
});

describe('stuckGroups', () => {
  const graph = (edges: Record<string, string[]>) => (id: string) => edges[id] ?? [];

  it('finds a dense group and a separate pair, each once, with no cap', () => {
    const dense = ['a', 'b', 'c', 'd', 'e', 'f'];
    const edges: Record<string, string[]> = { g: ['h'], h: ['g'] };
    for (const id of dense) edges[id] = dense.filter((other) => other !== id);
    const groups = stuckGroups([...dense, 'g', 'h'], graph(edges), null);
    expect(groups).toEqual([dense, ['g', 'h']]);
  });

  it('puts the closer first, then config order, and leaves out trains that only wait on a group', () => {
    const waits = graph({ a: ['b'], b: ['c'], c: ['a'], d: ['a'] });
    expect(stuckGroups(['a', 'b', 'c', 'd'], waits, 'c')).toEqual([['c', 'a', 'b']]);
    expect(stuckGroups(['a', 'b', 'c', 'd'], waits, 'd')).toEqual([['a', 'b', 'c']]);
  });

  it('gives one group for three trains that all wait on each other', () => {
    const waits = graph({ a: ['b', 'c'], b: ['a', 'c'], c: ['a', 'b'] });
    expect(stuckGroups(['a', 'b', 'c'], waits, null)).toEqual([['a', 'b', 'c']]);
  });

  it('finds no group in a chain', () => {
    expect(stuckGroups(['a', 'b', 'c'], graph({ a: ['b'], b: ['c'] }), null)).toEqual([]);
  });
});

describe('a switch whose position is unknown', () => {
  const toMain: PlanConfig = { trainId: 't1', steps: [{ kind: 'driveTo', blockId: 'main' }], repeat: false };

  async function started(positions: Record<string, Position | null>) {
    const layout = siding();
    const ctx = setup(layout, [train('t1', 'Red', timingsFor(layout, HOME, 'main'))], [toMain], positions);
    ctx.config.switches = [{ id: 'w1', name: 'Points 1', deviceId: 'd', settings: {} }];
    ctx.engine.place('t1', 'home', 4, 4, 6);
    ctx.engine.startPlan('t1');
    await flush();
    return ctx;
  }
  const waiting = (ctx: Awaited<ReturnType<typeof started>>) => ctx.engine.state().trains.t1!.waiting;

  it('keeps the train waiting, without running the motor', async () => {
    const ctx = await started({ w1: null });
    expect(waiting(ctx)).toBe('waiting for the position of Points 1');
    expect(ctx.positions.w1).toBeNull();
    expect(ctx.drives.filter(({ percent }) => percent > 0)).toEqual([]);
  });

  it.each(['straight', 'turn'] as const)('goes on by itself once it is known to be %s', async (position) => {
    const ctx = await started({ w1: null });
    ctx.positions.w1 = position;
    ctx.engine.switchPositionsChanged();
    await flush();
    expect(waiting(ctx)).toBeNull();
    expect(ctx.positions.w1).toBe('straight');
    expect(ctx.drives.some(({ percent }) => percent > 0)).toBe(true);
  });

  it('can be stopped while it waits', async () => {
    const ctx = await started({ w1: null });
    await ctx.engine.stopPlan('t1');
    expect(ctx.engine.state().trains.t1!.run).toBe('idle');
    ctx.positions.w1 = 'turn';
    ctx.engine.switchPositionsChanged();
    await flush();
    expect(ctx.positions.w1).toBe('turn');
  });
});
