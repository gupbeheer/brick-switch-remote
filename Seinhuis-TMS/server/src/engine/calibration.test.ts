import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyConfig, type Config } from '../config.ts';
import type { Position } from '../controller.ts';
import type { PlanConfig, Step, Timing, TrainConfig } from '../drivers/types.ts';
import {
  DEFAULT_CLASS_SPEEDS, paths, type Block, type Cell, type Hand, type Layout, type Point, type SpeedClass,
} from '../layout/geometry.ts';
import { Engine, type EngineHost } from './engine.ts';
import { findRoute, nextBlock, placeKey, portKey, type Place } from './graph.ts';
import { FakeClock } from './positions.ts';

// Layout and host helpers, as in plans.test.ts.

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

/** The siding layout with w1 replaced by a manual switch set to `position`. */
function manual(position: Position): Layout {
  const base = siding();
  return {
    ...base,
    cells: base.cells.map((cell): Cell => (cell.switchId === 'w1'
      ? { x: 2, y: 1, kind: 'manualSwitch', rotation: 0, hand: 'right', manualPosition: position }
      : cell)),
  };
}

const place = (blockId: string, x: number, y: number, toward: Point): Place => ({ blockId, x, y, toward });
const NORTH = place('north', 2, 0, 2);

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

const train = (id: string, name: string, timings: Timing[] = []): TrainConfig => ({
  id, name, deviceId: `d-${id}`, settings: {}, classSpeeds: DEFAULT_CLASS_SPEEDS, timings, timingsStale: false,
});

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function setup(layout: Layout, trains: TrainConfig[], plans: PlanConfig[] = [], positions: Record<string, Position | null> = {}) {
  const clock = new FakeClock();
  const config: Config = { ...emptyConfig(), trains, plans };
  const drives: Array<{ at: number; trainId: string; percent: number }> = [];
  const reports: string[] = [];
  const saved: Array<{ trainId: string; timings: Timing[] }> = [];
  const ctx = {
    clock,
    config,
    layout,
    positions,
    drives,
    reports,
    saved,
    failDrive: false,
    failSave: false,
    /** Switch throws asked for, as `<id> <position>`; each waits for `gate`. */
    thrown: [] as string[],
    gate: Promise.resolve(),
    engine: undefined as unknown as Engine,
    /** Moves time on 1 ms at a time, letting promises settle in between. */
    async advance(ms: number): Promise<void> {
      await flush();
      for (let i = 0; i < ms; i++) {
        clock.advance(1);
        await flush();
      }
    },
    /** The speeds sent between `from` and `to` (inclusive), with their times. */
    sent(from: number, to: number, trainId = 't1'): Array<[number, number]> {
      return drives.filter((d) => d.trainId === trainId && d.at >= from && d.at <= to).map((d) => [d.at, d.percent]);
    },
    run: (trainId = 't1') => ctx.engine.state().trains[trainId].run,
  };
  const host: EngineHost = {
    config: () => ctx.config,
    layout: () => ctx.layout,
    positions: () => ctx.positions,
    drive: async (trainId, percent) => {
      drives.push({ at: clock.now(), trainId, percent });
      if (ctx.failDrive && percent !== 0) throw new Error('hub gone');
    },
    throwSwitch: async (switchId, position) => {
      ctx.thrown.push(`${switchId} ${position}`);
      await ctx.gate;
      ctx.positions[switchId] = position;
    },
    setManualSwitch: async () => {},
    saveTimings: async (trainId, timings) => {
      if (ctx.failSave) throw new Error('disk full');
      saved.push({ trainId, timings });
    },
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

/** The block after `from` on the oval, as the engine predicts it. */
function after(layout: Layout, from: Place | { entered: { x: number; y: number; point: Point } }) {
  const next = nextBlock(layout, from, {});
  if ('error' in next) throw new Error(next.error);
  return next;
}

const driveTo = (blockId: string): Step => ({ kind: 'driveTo', blockId });
const reverse: Step = { kind: 'reverse' };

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

/** Train 1 placed at North on the oval. */
function onOval(trains: TrainConfig[] = [train('t1', 'Train 1')], plans: PlanConfig[] = []) {
  const layout = oval();
  const ctx = setup(layout, trains, plans);
  ctx.engine.place('t1', 'north', 2, 0, 2);
  return ctx;
}

describe('calibration', () => {
  it('start, passing, atStop, passing, stop saves start, stop and block times', async () => {
    const ctx = onOval();
    const east = after(ctx.layout, NORTH);
    const south = after(ctx.layout, { entered: east.wayIn });
    expect([east.blockId, south.blockId]).toEqual(['east', 'south']);

    await ctx.engine.calibrate('t1', 'start');
    expect(ctx.run()).toBe('calibrating');
    expect(ctx.engine.isRunning('t1')).toBe(true);
    await ctx.advance(3000);
    await ctx.engine.calibrate('t1', 'passing');
    await ctx.advance(1500);
    await ctx.engine.calibrate('t1', 'atStop');
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    await ctx.advance(500);
    await ctx.engine.calibrate('t1', 'stop');

    expect(ctx.saved).toEqual([{
      trainId: 't1',
      timings: [
        { blockId: 'north', kind: 'start', from: placeKey(NORTH), to: portKey(east.wayOut), ms: 3000 },
        { blockId: 'east', kind: 'stop', from: portKey(east.wayIn), to: null, ms: 1500 },
        { blockId: 'east', kind: 'block', from: portKey(east.wayIn), to: portKey(south.wayOut), ms: 2500 },
      ],
    }]);
    const state = ctx.engine.state();
    expect(state.trains.t1.place).toBeNull();
    expect(state.trains.t1.run).toBe('idle');
    expect(state.reserved).toEqual({});
    expect(ctx.engine.isRunning('t1')).toBe(false);
    expect(ctx.reports).toEqual([]);
  });

  it('says which block the train is in as it passes', async () => {
    const ctx = onOval();
    const at = () => ctx.engine.state().trains.t1.at;
    await ctx.engine.calibrate('t1', 'start');
    expect(at()).toBe('north');
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    expect(at()).toBe('east');
    expect(ctx.engine.state().trains.t1.place).toEqual(NORTH);
    await ctx.engine.calibrate('t1', 'stop');
    expect(at()).toBeNull();
  });

  it('ramps to the class speed of each block, and brakes to 0 on stop', async () => {
    const ctx = onOval();
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(3000);
    // North is slow (40).
    expect(ctx.sent(0, 3000)).toEqual([[0, 8], [200, 16], [400, 24], [600, 32], [800, 40]]);
    await ctx.engine.calibrate('t1', 'passing');
    await ctx.advance(3000);
    // East is fast (80).
    expect(ctx.sent(3000, 6000)).toEqual([[3000, 48], [3200, 56], [3400, 64], [3600, 72], [3800, 80]]);
    await ctx.engine.calibrate('t1', 'passing');
    await ctx.advance(300);
    // South is crawl (25): 80 down to 25, cut short by the stop.
    await ctx.engine.calibrate('t1', 'stop');
    await ctx.advance(2000);
    expect(ctx.sent(6000, 9000)).toEqual([[6000, 69], [6200, 58], [6300, 0]]);
  });

  it('sends negative speeds while the train runs backwards', async () => {
    const layout = oval();
    const ctx = setup(layout, [train('t1', 'Train 1', timingsFor(layout, NORTH, 'south'))],
      [{ trainId: 't1', steps: [driveTo('south'), reverse], repeat: false }]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    ctx.engine.startPlan('t1');
    await ctx.advance(6000);
    expect(ctx.run()).toBe('idle');
    expect(ctx.engine.state().trains.t1.backwards).toBe(true);
    const at = ctx.clock.now();
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(1000);
    // The reversed place is in South, which is crawl (25).
    expect(ctx.sent(at, at + 1000).map(([, p]) => p)).toEqual([-5, -10, -15, -20, -25]);
    await ctx.engine.calibrate('t1', 'stop');
    expect(ctx.sent(at + 1000, at + 1000)).toEqual([[at + 1000, 0]]);
  });

  it('holds only the current block, releasing the one left after the margin', async () => {
    const ctx = onOval();
    await ctx.engine.calibrate('t1', 'start');
    expect(ctx.engine.state().reserved).toEqual({ north: 't1' });
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    expect(ctx.engine.state().reserved).toEqual({ north: 't1', east: 't1' });
    await ctx.advance(2000);
    expect(ctx.engine.state().reserved).toEqual({ east: 't1' });
    await ctx.engine.calibrate('t1', 'stop');
  });

  it('refuses a train that is not placed, or already calibrating', async () => {
    const ctx = setup(oval(), [train('t1', 'Train 1')]);
    await expect(ctx.engine.calibrate('t1', 'start')).rejects.toThrow('Train 1 is not placed');
    ctx.engine.place('t1', 'north', 2, 0, 2);
    await ctx.engine.calibrate('t1', 'start');
    await expect(ctx.engine.calibrate('t1', 'start')).rejects.toThrow('Train 1 is calibrating');
    await ctx.engine.calibrate('t1', 'stop');
  });

  it('refuses the other marks when no calibration runs', async () => {
    const ctx = onOval();
    for (const mark of ['passing', 'atStop', 'stop'] as const) {
      await expect(ctx.engine.calibrate('t1', mark)).rejects.toThrow('Train 1 is not calibrating');
    }
    await expect(ctx.engine.calibrate('nope', 'start')).rejects.toThrow('no such train');
  });

  it('refuses to start while a plan runs', async () => {
    const layout = oval();
    const ctx = setup(layout, [train('t1', 'Train 1', timingsFor(layout, NORTH, 'south'))],
      [{ trainId: 't1', steps: [driveTo('south')], repeat: false }]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    ctx.engine.startPlan('t1');
    await expect(ctx.engine.calibrate('t1', 'start')).rejects.toThrow('Train 1 runs a plan');
    expect(ctx.run()).toBe('plan');
    await ctx.engine.stopPlan('t1');
  });

  it('a plan cannot start while calibrating', async () => {
    const ctx = onOval([train('t1', 'Train 1')], [{ trainId: 't1', steps: [driveTo('south')], repeat: false }]);
    await ctx.engine.calibrate('t1', 'start');
    expect(() => ctx.engine.startPlan('t1')).toThrow('Train 1 is calibrating');
    expect(ctx.run()).toBe('calibrating');
    await ctx.engine.calibrate('t1', 'stop');
  });

  it('refuses atStop in the starting block', async () => {
    const ctx = onOval();
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(500);
    await expect(ctx.engine.calibrate('t1', 'atStop')).rejects.toThrow('Train 1 has not left its starting block');
    expect(ctx.run()).toBe('calibrating');
    await ctx.engine.calibrate('t1', 'stop');
    // Nothing was recorded.
    expect(ctx.saved).toEqual([]);
  });

  it('a buffer ahead of the start ends the run with the error; the train never moves', async () => {
    const ctx = setup(line(), [train('t1', 'Train 1')]);
    ctx.engine.place('t1', 'a', 2, 0, 6);
    await ctx.engine.calibrate('t1', 'start');
    expect(ctx.reports).toEqual(['Train 1: track ends at 1, 1']);
    expect(ctx.run()).toBe('idle');
    expect(ctx.engine.state().trains.t1.place).toEqual(place('a', 2, 0, 6));
    await ctx.advance(2000);
    expect(ctx.drives).toEqual([]);
  });

  it('a buffer after the next block brakes and ends the run, saving the times so far', async () => {
    const ctx = setup(line(), [train('t1', 'Train 1')]);
    ctx.engine.place('t1', 'a', 2, 0, 2);
    const b = after(ctx.layout, place('a', 2, 0, 2));
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(2000);
    await ctx.engine.calibrate('t1', 'passing');
    expect(ctx.reports).toEqual(['Train 1: track ends at 8, 1']);
    expect(ctx.sent(2000, 2000)).toEqual([[2000, 0]]);
    await ctx.advance(2000);
    expect(ctx.sent(2001, 4000)).toEqual([]);
    expect(ctx.saved).toEqual([{
      trainId: 't1',
      timings: [{ blockId: 'a', kind: 'start', from: '2,0,2', to: portKey(b.wayOut), ms: 2000 }],
    }]);
    expect(ctx.run()).toBe('idle');
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.state().reserved).toEqual({});
  });

  it('stopAll ends the run as stop, without saving', async () => {
    const ctx = onOval();
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(3000);
    await ctx.engine.calibrate('t1', 'passing');
    await ctx.advance(500);
    await ctx.engine.stopAll();
    expect(ctx.sent(3500, 3500)).toEqual([[3500, 0]]);
    await ctx.advance(2000);
    expect(ctx.sent(3501, 6000)).toEqual([]);
    expect(ctx.saved).toEqual([]);
    expect(ctx.run()).toBe('idle');
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.state().reserved).toEqual({});
  });

  it('stop with nothing recorded saves nothing', async () => {
    const ctx = onOval();
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(500);
    await ctx.engine.calibrate('t1', 'stop');
    expect(ctx.saved).toEqual([]);
    expect(ctx.sent(500, 500)).toEqual([[500, 0]]);
  });

  it('a failing drive ends the run; nothing drives after it', async () => {
    const ctx = onOval();
    ctx.failDrive = true;
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(2000);
    expect(ctx.reports).toEqual(['Train 1: hub gone']);
    expect(ctx.run()).toBe('idle');
    expect(ctx.sent(0, 2000)).toEqual([[0, 8], [0, 0]]);
  });

  it('a failing save is reported, not thrown', async () => {
    const ctx = onOval();
    ctx.failSave = true;
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    await ctx.engine.calibrate('t1', 'stop');
    expect(ctx.reports).toEqual(['Train 1: disk full']);
    expect(ctx.run()).toBe('idle');
  });

  it('a layout save removing the current block ends the run without saving', async () => {
    const ctx = onOval();
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    ctx.layout = { ...ctx.layout, blocks: ctx.layout.blocks.filter((b) => b.id !== 'east') };
    ctx.engine.layoutChanged();
    await ctx.advance(2000);
    expect(ctx.sent(1000, 3000).at(-1)).toEqual([1000, 0]);
    expect(ctx.run()).toBe('idle');
    expect(ctx.saved).toEqual([]);
    expect(ctx.reports).toEqual(['Train 1: removed from the drawing by a layout change']);
  });
});

describe('switches during calibration', () => {
  it('holds the motorised switches ahead, and those passed until their block is released', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1')], [], { w1: 'straight', w2: 'straight' });
    ctx.engine.place('t1', 'home', 4, 4, 6);
    expect(ctx.engine.routeOf('w1')).toBeNull();
    await ctx.engine.calibrate('t1', 'start');
    // Home ends at w1; the next block is Main, whose way in is (3,1).
    expect(ctx.engine.routeOf('w1')).toBe('t1');
    expect(ctx.engine.routeOfCell(2, 1)).toBe('t1');
    expect(ctx.engine.routeOf('w2')).toBeNull();
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    // In Main: w1 is behind, held until Home is released after the margin (2000 ms).
    expect(ctx.engine.routeOf('w1')).toBe('t1');
    expect(ctx.engine.routeOfCell(2, 1)).toBe('t1');
    await ctx.advance(1999);
    expect(ctx.engine.routeOf('w1')).toBe('t1');
    await ctx.advance(1);
    expect(ctx.engine.state().reserved.home).toBeUndefined();
    expect(ctx.engine.routeOf('w1')).toBeNull();
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
    // w2 is the way into East.
    expect(ctx.engine.routeOf('w2')).toBe('t1');
    expect(ctx.engine.routeOfCell(6, 1)).toBe('t1');
    // A plain track cell on the path is no switch.
    expect(ctx.engine.routeOfCell(4, 1)).toBeNull();
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    // In East, entered over w2.
    expect(ctx.engine.routeOf('w2')).toBe('t1');
    await ctx.engine.calibrate('t1', 'stop');
    expect(ctx.engine.routeOf('w2')).toBeNull();
  });

  it('needs the switches on its path in the position they had', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1')], [], { w1: 'straight', w2: 'turn' });
    ctx.engine.place('t1', 'home', 4, 4, 6);
    await ctx.engine.calibrate('t1', 'start');
    expect(ctx.engine.neededPosition(2, 1)).toEqual({ trainId: 't1', position: 'straight' });
    expect(ctx.engine.neededPosition(6, 1)).toBeNull();
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    // w2 is the way into East; entered from its branch end, it is still held as it is.
    expect(ctx.engine.neededPosition(6, 1)).toEqual({ trainId: 't1', position: 'turn' });
    const manualRun = setup(manual('turn'), [train('t1', 'Train 1')]);
    manualRun.engine.place('t1', 'home', 4, 4, 6);
    await manualRun.engine.calibrate('t1', 'start');
    expect(manualRun.engine.neededPosition(2, 1)).toEqual({ trainId: 't1', position: 'turn' });
  });

  it('holds a manual switch ahead, and once passed until its block is released', async () => {
    const ctx = setup(manual('turn'), [train('t1', 'Train 1')]);
    ctx.engine.place('t1', 'home', 4, 4, 6);
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
    await ctx.engine.calibrate('t1', 'start');
    expect(ctx.engine.routeOfCell(2, 1)).toBe('t1');
    await ctx.advance(1000);
    await ctx.engine.calibrate('t1', 'passing');
    // Behind the train now, held until Home is released after the margin.
    expect(ctx.engine.routeOfCell(2, 1)).toBe('t1');
    await ctx.advance(2000);
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
    await ctx.engine.calibrate('t1', 'stop');
    // Over the turn: Siding was timed.
    expect(ctx.saved[0].timings[0].to).toBe('2,1,3');
  });
});

describe('other trains during calibration', () => {
  it('a planned train waits for the block a calibrating train is heading into', async () => {
    const base = oval();
    // East can also be reached the other way round.
    const layout = {
      ...base,
      blocks: base.blocks.map((b) => (b.id === 'east' ? { ...b, stopPoints: [...b.stopPoints, { x: 4, y: 2, toward: 0 as Point }] } : b)),
    };
    // Train 2 turns round in South and drives to East, away from North.
    const turned = place('south', 2, 4, 2);
    const ctx = setup(layout, [train('t1', 'Train 1'), train('t2', 'Train 2', timingsFor(layout, turned, 'east'))],
      [{ trainId: 't2', steps: [reverse, driveTo('east')], repeat: false }]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    ctx.engine.place('t2', 'south', 2, 4, 6);
    await ctx.engine.calibrate('t1', 'start');
    ctx.engine.startPlan('t2');
    await ctx.advance(10);
    const state = ctx.engine.state();
    expect(state.trains.t2.waiting).toBe('waiting for East (Train 1)');
    expect(state.reserved).toEqual({ north: 't1', south: 't2' });
    expect(ctx.sent(0, 10, 't2')).toEqual([]);

    await ctx.engine.calibrate('t1', 'stop');
    await ctx.advance(10);
    expect(ctx.engine.state().reserved.east).toBe('t2');
    expect(ctx.engine.state().trains.t2.waiting).toBeNull();
    expect(ctx.sent(0, 30, 't2').length).toBeGreaterThan(0);
    expect(ctx.reports).toEqual([]);
  });

  /** Train 2's leg from Home to East holds Home, Main and East while w1 is being thrown. */
  async function legHolding() {
    const layout = siding();
    const ctx = setup(layout, [train('t1', 'Train 1'), train('t2', 'Train 2', timingsFor(layout, place('home', 4, 4, 6), 'east'))],
      [], { w1: 'turn', w2: 'turn' });
    let open = (): void => {};
    ctx.gate = new Promise<void>((resolve) => (open = resolve));
    ctx.engine.place('t2', 'home', 4, 4, 6);
    const leg = ctx.engine.drive('t2', 'east');
    await ctx.advance(1);
    expect(ctx.engine.state().reserved).toEqual({ home: 't2', main: 't2', east: 't2' });
    return { ctx, leg, open };
  }

  it('refuses to start toward a block another train has reserved; nothing is sent', async () => {
    const { ctx, leg, open } = await legHolding();
    ctx.engine.place('t1', 'siding', 4, 2, 2);
    await expect(ctx.engine.calibrate('t1', 'start')).rejects.toThrow('East is reserved by Train 2');
    expect(ctx.sent(0, 10)).toEqual([]);
    expect(ctx.engine.state().trains.t1).toMatchObject({ run: 'idle', place: place('siding', 4, 2, 2) });
    open();
    await ctx.advance(10_000);
    expect(await leg).toBe('arrived');
  });

  it('at Passing, stops at once when the block after is reserved, keeping the block entered', async () => {
    const layout = siding();
    const ctx = setup(layout, [train('t1', 'Train 1'), train('t2', 'Train 2')], [], { w1: 'turn', w2: 'turn' });
    // Train 2 stands in Home, the block after East.
    ctx.engine.place('t2', 'home', 4, 4, 6);
    ctx.engine.place('t1', 'siding', 4, 2, 2);
    await ctx.engine.calibrate('t1', 'start');
    await ctx.advance(1000);
    const before = ctx.drives.length;
    await ctx.engine.calibrate('t1', 'passing');
    // Speed 0 is the only command after the mark.
    expect(ctx.drives.slice(before).map((d) => [d.trainId, d.percent])).toEqual([['t1', 0]]);
    await ctx.advance(5000);
    expect(ctx.drives.slice(before).map((d) => [d.trainId, d.percent])).toEqual([['t1', 0]]);
    expect(ctx.reports).toEqual(['Train 1: Home is reserved by Train 2']);
    // The time out of the siding is saved.
    expect(ctx.saved).toEqual([{ trainId: 't1', timings: [expect.objectContaining({ blockId: 'siding', kind: 'start', ms: 1000 })] }]);
    // It stands just inside East, facing on, and holds it; Siding is released after the margin.
    expect(ctx.engine.state().trains.t1).toMatchObject({ run: 'idle', place: place('east', 6, 1, 2) });
    expect(ctx.engine.state().reserved).toEqual({ home: 't2', east: 't1' });
    // It stands on w2, which it holds as it is set.
    expect(ctx.engine.neededPosition(6, 1)).toEqual({ trainId: 't1', position: 'turn' });
  });

  it('refuses a second calibration toward the free block another calibrating train heads into', async () => {
    const base = oval();
    // South gets a stop point facing East, so both trains head into East.
    const layout = {
      ...base,
      blocks: base.blocks.map((b) => (b.id === 'south' ? { ...b, stopPoints: [...b.stopPoints, { x: 2, y: 4, toward: 2 as Point }] } : b)),
    };
    const ctx = setup(layout, [train('t1', 'Train 1'), train('t2', 'Train 2')]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    ctx.engine.place('t2', 'south', 2, 4, 2);
    await ctx.engine.calibrate('t1', 'start');
    await expect(ctx.engine.calibrate('t2', 'start')).rejects.toThrow('East is reserved by Train 1');
    await ctx.advance(10);
    expect(ctx.sent(0, 10, 't2')).toEqual([]);
    expect(ctx.engine.state().trains.t2).toMatchObject({ run: 'idle', place: place('south', 2, 4, 2) });
  });

  it('refuses to place a train in the block a calibrating train is heading into', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1'), train('t2', 'Train 2')], [], { w1: 'straight', w2: 'turn' });
    ctx.engine.place('t1', 'siding', 4, 2, 2);
    await ctx.engine.calibrate('t1', 'start');
    expect(() => ctx.engine.place('t2', 'east', 8, 2, 4)).toThrow('East is reserved by Train 1');
    expect(ctx.engine.state().trains.t2.place).toBeNull();
  });

  it('a leg does not throw a switch on the path of a calibrating train', async () => {
    const { ctx, leg } = await waitingAtW2();
    expect(ctx.thrown).toEqual([]);
    expect(ctx.positions.w2).toBe('turn');
    expect(ctx.engine.state().trains.t2.waiting).toBe('waiting for w2 (Train 1)');
    expect(ctx.sent(0, 20, 't2')).toEqual([]);

    await ctx.engine.calibrate('t1', 'stop');
    await ctx.advance(10);
    expect(ctx.thrown).toEqual(['w2 straight']);
    expect(ctx.engine.state().trains.t2.waiting).toBeNull();
    expect(ctx.sent(0, 40, 't2').length).toBeGreaterThan(0);
    void ctx.engine.stopPlan('t2');
    await leg;
  });

  it('stopAll while a leg waits for such a switch throws nothing, sends only 0 and keeps the place', async () => {
    const { ctx, leg } = await waitingAtW2();
    await ctx.engine.stopAll();
    await ctx.advance(10);
    expect(await leg).toBe('stopped');
    expect(ctx.thrown).toEqual([]);
    expect(ctx.sent(0, 30, 't2').map(([, percent]) => percent)).toEqual([0]);
    expect(ctx.engine.state().trains.t2).toMatchObject({ place: place('home', 4, 4, 6), waiting: null });
    expect(ctx.engine.state().trains.t1.run).toBe('idle');
  });
});

/**
 * Train 1 calibrates out of the siding toward East, over w2. A layout save then moves w2's
 * cell into Main, with a stop point on it, so Train 2's leg from Home to Main reserves the
 * cell's block and needs w2 straight: it waits at w2.
 */
async function waitingAtW2() {
  const base = siding();
  const ctx = setup(base, [train('t1', 'Train 1'), train('t2', 'Train 2')], [], { w1: 'straight', w2: 'turn' });
  ctx.engine.place('t1', 'siding', 4, 2, 2);
  ctx.engine.place('t2', 'home', 4, 4, 6);
  await ctx.engine.calibrate('t1', 'start');
  ctx.layout = {
    ...base,
    blocks: base.blocks.map((b) => {
      if (b.id === 'east') return { ...b, cells: b.cells.filter((c) => !(c.x === 6 && c.y === 1)) };
      if (b.id === 'main') return { ...b, cells: [...b.cells, { x: 6, y: 1 }], stopPoints: [{ x: 6, y: 1, toward: 2 as Point }] };
      return b;
    }),
  };
  ctx.engine.layoutChanged();
  ctx.config = { ...ctx.config, trains: [train('t1', 'Train 1'), train('t2', 'Train 2', timingsFor(ctx.layout, place('home', 4, 4, 6), 'main'))] };
  const leg = ctx.engine.drive('t2', 'main');
  await ctx.advance(10);
  expect(ctx.engine.state().reserved).toMatchObject({ siding: 't1', home: 't2', main: 't2' });
  return { ctx, leg };
}
