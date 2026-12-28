import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyConfig, type Config } from '../config.ts';
import type { Position } from '../controller.ts';
import type { Timing, TrainConfig } from '../drivers/types.ts';
import {
  DEFAULT_CLASS_SPEEDS, paths, type Block, type Cell, type Hand, type Layout, type Point, type SpeedClass,
} from '../layout/geometry.ts';
import { Engine, type EngineHost } from './engine.ts';
import { findRoute, placeKey, portKey, type Place } from './graph.ts';
import { FakeClock } from './positions.ts';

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

/** The siding layout with w1 replaced by a manual switch of unknown position. */
function manual(): Layout {
  const base = siding();
  return {
    ...base,
    cells: base.cells.map((cell): Cell => (cell.switchId === 'w1'
      ? { x: 2, y: 1, kind: 'manualSwitch', rotation: 0, hand: 'right', manualPosition: null }
      : cell)),
  };
}

const place = (blockId: string, x: number, y: number, toward: Point): Place => ({ blockId, x, y, toward });
const NORTH = place('north', 2, 0, 2);
const WEST = place('west', 0, 2, 0);
const HOME = place('home', 4, 4, 6);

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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function setup(layout: Layout, trains: TrainConfig[], positions: Record<string, Position | null> = {}) {
  const clock = new FakeClock();
  const config: Config = { ...emptyConfig(), trains };
  const log: string[] = [];
  const drives: Array<{ at: number; trainId: string; percent: number }> = [];
  const reports: string[] = [];
  const ctx = {
    clock,
    config,
    layout,
    positions,
    log,
    drives,
    reports,
    changes: 0,
    /** Held throws wait for this. */
    switchGate: Promise.resolve() as Promise<void>,
    failDrive: false,
    /** host.changed throws while set. */
    failChanged: false,
    engine: undefined as unknown as Engine,
    /** Moves time on 1 ms at a time, letting promises settle in between. */
    async advance(ms: number): Promise<void> {
      await flush();
      for (let i = 0; i < ms; i++) {
        clock.advance(1);
        await flush();
      }
    },
    percents: (trainId = 't1') => drives.filter((d) => d.trainId === trainId).map((d) => [d.at, d.percent]),
  };
  const host: EngineHost = {
    config: () => ctx.config,
    layout: () => ctx.layout,
    positions: () => ctx.positions,
    drive: async (trainId, percent) => {
      drives.push({ at: clock.now(), trainId, percent });
      log.push(`drive ${trainId} ${percent}`);
      if (ctx.failDrive && percent > 0) throw new Error('hub gone');
    },
    throwSwitch: async (switchId, position) => {
      log.push(`throw ${switchId} ${position}`);
      await ctx.switchGate;
      ctx.positions[switchId] = position;
      log.push(`thrown ${switchId}`);
    },
    setManualSwitch: async (x, y, position) => {
      log.push(`manual ${x},${y} ${position}`);
      ctx.layout = {
        ...ctx.layout,
        cells: ctx.layout.cells.map((c) => (c.x === x && c.y === y ? { ...c, manualPosition: position } : c)),
      };
    },
    saveTimings: async () => {},
    changed: () => {
      ctx.changes++;
      if (ctx.failChanged) throw new Error('broadcast failed');
    },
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

/** Train 1 at North, timed for North to South; Train 2 at West, timed for West to North. */
function ovalSetup() {
  const layout = oval();
  const ctx = setup(layout, [
    train('t1', 'Train 1', timingsFor(layout, NORTH, 'south')),
    train('t2', 'Train 2', timingsFor(layout, WEST, 'north')),
  ]);
  ctx.engine.place('t1', 'north', 2, 0, 2);
  return ctx;
}

describe('placing', () => {
  it('place reserves the block', () => {
    const { engine } = setup(oval(), [train('t1', 'Train 1', [])]);
    engine.place('t1', 'north', 2, 0, 2);
    expect(engine.state().reserved).toEqual({ north: 't1' });
    expect(engine.state().trains.t1).toEqual({
      place: NORTH, at: 'north', run: 'idle', step: null, waiting: null, manualSwitch: null, backwards: false,
      lost: null, suggestion: null,
    });
  });

  it('calls changed on placing', () => {
    const ctx = setup(oval(), [train('t1', 'Train 1', [])]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    expect(ctx.changes).toBeGreaterThan(0);
  });

  it('place refuses a non-stop-point, an unknown train and an unknown block', () => {
    const { engine } = setup(oval(), [train('t1', 'Train 1', [])]);
    expect(() => engine.place('t1', 'north', 1, 0, 2)).toThrow('2, 1 is no stop point of North in that direction');
    expect(() => engine.place('t1', 'north', 2, 0, 6)).toThrow('no stop point');
    expect(() => engine.place('nope', 'north', 2, 0, 2)).toThrow('no such train');
    expect(() => engine.place('t1', 'nowhere', 2, 0, 2)).toThrow('no such block');
    expect(engine.state().reserved).toEqual({});
  });

  it('place refuses a block of another train', () => {
    const { engine } = ovalSetup();
    expect(() => engine.place('t2', 'north', 2, 0, 2)).toThrow('North is reserved by Train 1');
  });

  it('placing again moves the reservation; unplace releases it', () => {
    const { engine } = ovalSetup();
    engine.place('t1', 'west', 0, 2, 0);
    expect(engine.state().reserved).toEqual({ west: 't1' });
    engine.unplace('t1');
    expect(engine.state().reserved).toEqual({});
    expect(engine.state().trains.t1.place).toBeNull();
  });

  it('place and unplace refuse a running train', async () => {
    const { engine } = ovalSetup();
    void engine.drive('t1', 'south');
    expect(engine.isRunning('t1')).toBe(true);
    expect(() => engine.unplace('t1')).toThrow('Train 1 is running');
    expect(() => engine.place('t1', 'west', 0, 2, 0)).toThrow('Train 1 is running');
  });
});

describe('drive', () => {
  it('drive throws switches before departure, in route order, then ramps up', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1', timingsFor(siding(), HOME, 'east'))], { w1: 'turn', w2: 'turn' });
    const gate = deferred();
    ctx.switchGate = gate.promise;
    ctx.engine.place('t1', 'home', 4, 4, 6);
    const result = ctx.engine.drive('t1', 'east');
    await ctx.advance(100);
    expect(ctx.log).toEqual(['throw w1 straight']);
    expect(ctx.drives).toEqual([]);
    gate.resolve();
    await ctx.advance(1000);
    expect(ctx.log.slice(0, 5)).toEqual(['throw w1 straight', 'thrown w1', 'throw w2 straight', 'thrown w2', 'drive t1 12']);
    expect(ctx.percents().slice(0, 5)).toEqual([[100, 12], [300, 24], [500, 36], [700, 48], [900, 60]]);
    await ctx.advance(10_000);
    expect(await result).toBe('arrived');
  });

  it('skips switches already in position', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1', timingsFor(siding(), HOME, 'east'))], { w1: 'straight', w2: 'turn' });
    ctx.engine.place('t1', 'home', 4, 4, 6);
    void ctx.engine.drive('t1', 'east');
    await ctx.advance(10);
    expect(ctx.log.filter((line) => line.startsWith('throw '))).toEqual(['throw w2 straight']);
  });

  it('drive follows the schedule', async () => {
    const ctx = ovalSetup();
    const result = ctx.engine.drive('t1', 'south');
    await ctx.advance(10_000);
    expect(await result).toBe('arrived');
    // North 0..1000 (slow 40), East 1000..3000 (fast 80), South from 3000 (crawl 25); brake 4180, stop 4680.
    expect(ctx.percents()).toEqual([
      [0, 8], [200, 16], [400, 24], [600, 32], [800, 40],
      [1000, 48], [1200, 56], [1400, 64], [1600, 72], [1800, 80],
      [3000, 69], [3200, 58], [3400, 47], [3600, 36], [3800, 25],
      [4180, 20], [4380, 15], [4580, 10], [4680, 0],
    ]);
    expect(ctx.engine.state().trains.t1.place).toEqual(place('south', 2, 4, 6));
    expect(ctx.engine.isRunning('t1')).toBe(false);
  });

  it('says which block the train is in along a leg', async () => {
    const ctx = ovalSetup();
    const at = () => ctx.engine.state().trains.t1.at;
    expect(ctx.engine.state().trains.t2.at).toBeNull();
    const result = ctx.engine.drive('t1', 'south');
    await ctx.advance(999);
    expect(at()).toBe('north');
    const changes = ctx.changes;
    await ctx.advance(1);
    expect(at()).toBe('east');
    expect(ctx.changes).toBeGreaterThan(changes);
    await ctx.advance(2000);
    expect(at()).toBe('south');
    expect(ctx.engine.state().trains.t1.place).toEqual(NORTH);
    await ctx.advance(2000);
    expect(await result).toBe('arrived');
    expect(at()).toBe('south');
    ctx.engine.unplace('t1');
    expect(at()).toBeNull();
  });

  it('remembers the arrival, so the next leg can leave without a start time', async () => {
    const layout = oval();
    const ctx = setup(layout, [train('t1', 'Train 1', [
      ...timingsFor(layout, NORTH, 'south'),
      // South passed through from the way in, then West stopped at.
      { blockId: 'south', kind: 'block', from: '3,4,1', to: '1,4,7', ms: 2500 },
      { blockId: 'west', kind: 'stop', from: '0,3,3', to: null, ms: 1500 },
    ])]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    const first = ctx.engine.drive('t1', 'south');
    await ctx.advance(5000);
    expect(await first).toBe('arrived');
    ctx.drives.length = 0;
    const second = ctx.engine.drive('t1', 'west');
    // Leaves South after 2500 - 1500 ms, stops in West 1500 ms later, and 180 for braking.
    await ctx.advance(2679);
    expect(await Promise.race([second, Promise.resolve('pending')])).toBe('pending');
    await ctx.advance(1);
    expect(await second).toBe('arrived');
    expect(ctx.engine.state().trains.t1.place).toEqual(WEST);
  });

  it('release after margin', async () => {
    const ctx = ovalSetup();
    void ctx.engine.drive('t1', 'south');
    await ctx.advance(10);
    expect(ctx.engine.state().reserved).toEqual({ north: 't1', east: 't1', south: 't1' });
    // North is left at 1000; the margin is 2000.
    await ctx.advance(2989);
    expect(ctx.engine.state().reserved.north).toBe('t1');
    await ctx.advance(1);
    expect(ctx.engine.state().reserved.north).toBeUndefined();
    // East is left at 3000; South stays reserved after the stop.
    await ctx.advance(10_000);
    expect(ctx.engine.state().reserved).toEqual({ south: 't1' });
  });

  it('uses the margin from the config', async () => {
    const ctx = ovalSetup();
    ctx.config = { ...ctx.config, engine: { marginMs: 0 } };
    void ctx.engine.drive('t1', 'south');
    await ctx.advance(1000);
    expect(ctx.engine.state().reserved.north).toBeUndefined();
  });

  it('two trains whose routes share only a crossing block: the second waits', async () => {
    // Two lines with buffers, crossing at (3,3): Left to Right, and Top to Bottom.
    const layout = layoutOf(
      [
        { x: 0, y: 3, kind: 'buffer', rotation: 4 }, { x: 6, y: 3, kind: 'buffer', rotation: 0 },
        { x: 3, y: 0, kind: 'buffer', rotation: 6 }, { x: 3, y: 6, kind: 'buffer', rotation: 2 },
        { x: 3, y: 3, kind: 'crossing', rotation: 0 },
        ...[1, 2, 4, 5].map((x) => piece(x, 3, 6, 2)),
        ...[1, 2, 4, 5].map((y) => piece(3, y, 0, 4)),
      ],
      [
        block('left', 'Left', 'normal', [[0, 3], [1, 3], [2, 3]], [[1, 3, 2]]),
        block('cross', 'Cross', 'normal', [[3, 3]], []),
        block('right', 'Right', 'normal', [[4, 3], [5, 3], [6, 3]], [[5, 3, 2]]),
        block('top', 'Top', 'normal', [[3, 0], [3, 1], [3, 2]], [[3, 1, 4]]),
        block('bottom', 'Bottom', 'normal', [[3, 4], [3, 5], [3, 6]], [[3, 5, 4]]),
      ],
    );
    const left = place('left', 1, 3, 2);
    const top = place('top', 3, 1, 4);
    const ctx = setup(layout, [
      train('t1', 'Train 1', timingsFor(layout, left, 'right')),
      train('t2', 'Train 2', timingsFor(layout, top, 'bottom')),
    ]);
    ctx.engine.place('t1', 'left', 1, 3, 2);
    ctx.engine.place('t2', 'top', 3, 1, 4);
    const first = ctx.engine.drive('t1', 'right');
    const second = ctx.engine.drive('t2', 'bottom');
    await ctx.advance(10);
    expect(ctx.engine.state().trains.t2.waiting).toBe('waiting for Cross (Train 1)');
    expect(ctx.engine.state().reserved).toEqual({ left: 't1', cross: 't1', right: 't1', top: 't2' });
    // Cross is left at 3000 and released after the 2000 ms margin.
    await ctx.advance(4989);
    expect(ctx.percents('t2')).toEqual([]);
    await ctx.advance(1);
    expect(ctx.engine.state().trains.t2.waiting).toBeNull();
    expect(ctx.engine.state().reserved.cross).toBe('t2');
    expect(ctx.percents('t2')[0]?.[0]).toBe(5000);
    await ctx.advance(10_000);
    expect(await first).toBe('arrived');
    expect(await second).toBe('arrived');
  });

  it('second train waits', async () => {
    const ctx = ovalSetup();
    ctx.engine.place('t2', 'west', 0, 2, 0);
    const first = ctx.engine.drive('t1', 'south');
    const second = ctx.engine.drive('t2', 'north');
    await ctx.advance(10);
    expect(ctx.engine.state().trains.t2.waiting).toBe('waiting for North (Train 1)');
    expect(ctx.engine.state().reserved).toEqual({ north: 't1', east: 't1', south: 't1', west: 't2' });
    await ctx.advance(2989);
    expect(ctx.percents('t2')).toEqual([]);
    await ctx.advance(1);
    // North is released at 3000: Train 2 reserves it and departs at once.
    expect(ctx.engine.state().trains.t2.waiting).toBeNull();
    expect(ctx.engine.state().reserved.north).toBe('t2');
    expect(ctx.percents('t2')[0]).toEqual([3000, 12]);
    await ctx.advance(10_000);
    expect(await first).toBe('arrived');
    expect(await second).toBe('arrived');
    expect(ctx.engine.state().trains.t2.place).toEqual(NORTH);
  });

  it('manual switch prompt and confirmManualSwitch resumes', async () => {
    const layout = manual();
    const ctx = setup(layout, [train('t1', 'Train 1', timingsFor(layout, HOME, 'siding'))]);
    ctx.engine.place('t1', 'home', 4, 4, 6);
    const result = ctx.engine.drive('t1', 'siding');
    await ctx.advance(500);
    expect(ctx.engine.state().trains.t1.manualSwitch).toEqual({ x: 2, y: 1, position: 'turn' });
    expect(ctx.drives).toEqual([]);
    await ctx.engine.confirmManualSwitch('t1');
    expect(ctx.log[0]).toBe('manual 2,1 turn');
    expect(ctx.engine.state().trains.t1.manualSwitch).toBeNull();
    await ctx.advance(10);
    expect(ctx.percents()[0]).toEqual([500, 12]);
    await ctx.advance(5000);
    expect(await result).toBe('arrived');
    expect(ctx.engine.state().trains.t1.place).toEqual(place('siding', 4, 2, 2));
  });

  it('a manual switch recorded in the needed position another way ends the prompt', async () => {
    const layout = manual();
    const ctx = setup(layout, [train('t1', 'Train 1', timingsFor(layout, HOME, 'siding'))]);
    ctx.engine.place('t1', 'home', 4, 4, 6);
    const result = ctx.engine.drive('t1', 'siding');
    await ctx.advance(500);
    expect(ctx.engine.state().trains.t1.manualSwitch).toEqual({ x: 2, y: 1, position: 'turn' });
    // The other position leaves the prompt.
    ctx.layout = { ...ctx.layout, cells: ctx.layout.cells.map((c) => (c.kind === 'manualSwitch' ? { ...c, manualPosition: 'straight' } : c)) };
    ctx.engine.manualSwitchesChanged();
    expect(ctx.engine.state().trains.t1.manualSwitch).toEqual({ x: 2, y: 1, position: 'turn' });
    ctx.layout = { ...ctx.layout, cells: ctx.layout.cells.map((c) => (c.kind === 'manualSwitch' ? { ...c, manualPosition: 'turn' } : c)) };
    ctx.engine.manualSwitchesChanged();
    expect(ctx.engine.state().trains.t1.manualSwitch).toBeNull();
    await ctx.advance(10);
    expect(ctx.percents()[0]).toEqual([500, 12]);
    expect(ctx.log).not.toContain('manual 2,1 turn');
    await ctx.advance(5000);
    expect(await result).toBe('arrived');
  });

  it('confirmManualSwitch refuses a train that waits for no switch', async () => {
    const { engine } = ovalSetup();
    await expect(engine.confirmManualSwitch('t1')).rejects.toThrow('Train 1 waits for no switch');
  });

  it('missing timing', async () => {
    const layout = oval();
    const timings = timingsFor(layout, NORTH, 'south').filter((t) => t.blockId !== 'east');
    const ctx = setup(layout, [train('t1', 'Train 1', timings)]);
    ctx.engine.place('t1', 'north', 2, 0, 2);
    await expect(ctx.engine.drive('t1', 'south')).rejects.toThrow('calibrate East');
    expect(ctx.engine.state().reserved).toEqual({ north: 't1' });
    expect(ctx.drives).toEqual([]);
    expect(ctx.engine.isRunning('t1')).toBe(false);
  });

  it('refuses a route error, an unplaced train and a second leg', async () => {
    const ctx = ovalSetup();
    await expect(ctx.engine.drive('t1', 'nowhere')).rejects.toThrow('no such block');
    await expect(ctx.engine.drive('t2', 'north')).rejects.toThrow('Train 2 is not placed');
    void ctx.engine.drive('t1', 'south');
    await expect(ctx.engine.drive('t1', 'west')).rejects.toThrow('Train 1 is driving');
  });

  it('a failed throw rejects the leg; the train keeps its place', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1', timingsFor(siding(), HOME, 'east'))], { w1: 'turn' });
    ctx.switchGate = Promise.reject(new Error('box gone'));
    ctx.switchGate.catch(() => {});
    ctx.engine.place('t1', 'home', 4, 4, 6);
    await expect(ctx.engine.drive('t1', 'east')).rejects.toThrow('box gone');
    expect(ctx.engine.state().reserved).toEqual({ home: 't1' });
    expect(ctx.engine.state().trains.t1.place).toEqual(HOME);
    expect(ctx.drives).toEqual([]);
  });

  it('a driver failure while moving is reported and stops the train', async () => {
    const ctx = ovalSetup();
    ctx.failDrive = true;
    const result = ctx.engine.drive('t1', 'south');
    await ctx.advance(10);
    expect(await result).toBe('stopped');
    expect(ctx.reports).toEqual(['Train 1: hub gone']);
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.state().reserved).toEqual({});
  });
});

/** Siding layout: Train 1 drives Home to East (margin 5000), then is sent on to Siding, needing w1 turned. */
async function secondLegFromEast() {
  const layout = siding();
  const east = place('east', 8, 2, 4);
  const ctx = setup(layout, [train('t1', 'Train 1', [
    ...timingsFor(layout, HOME, 'east'),
    ...timingsFor(layout, east, 'siding'),
  ])], { w1: 'straight', w2: 'straight' });
  ctx.config = { ...ctx.config, engine: { marginMs: 5000 } };
  ctx.engine.place('t1', 'home', 4, 4, 6);
  const first = ctx.engine.drive('t1', 'east');
  // Home is left at 1000 (released at 6000), Main at 3000; arrival at 4680.
  await ctx.advance(4680);
  expect(await first).toBe('arrived');
  return ctx;
}

describe('stopping', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  it('sends speed 0 even when host.changed throws', async () => {
    const ctx = ovalSetup();
    const result = ctx.engine.drive('t1', 'south');
    await ctx.advance(1500);
    ctx.failChanged = true;
    await expect(ctx.engine.stopAll()).resolves.toBeUndefined();
    expect(await result).toBe('stopped');
    expect(ctx.drives.at(-1)).toEqual({ at: 1500, trainId: 't1', percent: 0 });
    expect(ctx.engine.isRunning('t1')).toBe(false);
    expect(ctx.engine.state().reserved).toEqual({});
    expect(ctx.reports).toContain('broadcast failed');
    await settle();
    expect(unhandled).toEqual([]);
  });

  it('stops without unhandled rejections from layoutChanged and trainDeleted when host.changed throws', async () => {
    const ctx = ovalSetup();
    ctx.engine.place('t2', 'west', 0, 2, 0);
    void ctx.engine.drive('t1', 'south');
    await ctx.advance(10);
    ctx.failChanged = true;
    ctx.layout = { ...ctx.layout, blocks: ctx.layout.blocks.filter((b) => b.id !== 'east') };
    ctx.engine.layoutChanged();
    expect(ctx.drives.at(-1)).toEqual({ at: 10, trainId: 't1', percent: 0 });
    ctx.engine.trainDeleted('t2');
    await settle();
    expect(unhandled).toEqual([]);
  });

  it('a stop in the middle of a ramp sends no speed after the 0', async () => {
    const ctx = ovalSetup();
    void ctx.engine.drive('t1', 'south');
    // East is entered at 1000: ramp 48, 56, 64, ... every 200 ms.
    await ctx.advance(1100);
    expect(ctx.percents().at(-1)).toEqual([1000, 48]);
    await ctx.engine.stopAll();
    await ctx.advance(5000);
    expect(ctx.percents().slice(-2)).toEqual([[1000, 48], [1100, 0]]);
  });

  it('a leg stopped before moving keeps the rest of an earlier release margin', async () => {
    const ctx = await secondLegFromEast();
    const gate = deferred();
    ctx.switchGate = gate.promise;
    void ctx.engine.drive('t1', 'siding');
    await ctx.advance(100);
    expect(ctx.log.at(-1)).toBe('throw w1 turn');
    expect(ctx.engine.state().reserved).toMatchObject({ east: 't1', home: 't1', siding: 't1' });
    await ctx.engine.stopAll();
    // Siding was free before this leg; Home stays until its margin from the first leg ends.
    expect(ctx.engine.state().reserved).toEqual({ east: 't1', home: 't1', main: 't1' });
    await ctx.advance(1219);
    expect(ctx.engine.state().reserved.home).toBe('t1');
    await ctx.advance(1);
    expect(ctx.engine.state().reserved.home).toBeUndefined();
    gate.resolve();
  });

  it('a failed throw keeps the rest of an earlier release margin', async () => {
    const ctx = await secondLegFromEast();
    ctx.switchGate = Promise.reject(new Error('box gone'));
    ctx.switchGate.catch(() => {});
    await expect(ctx.engine.drive('t1', 'siding')).rejects.toThrow('box gone');
    expect(ctx.engine.state().reserved).toEqual({ east: 't1', home: 't1', main: 't1' });
    await ctx.advance(1319);
    expect(ctx.engine.state().reserved.home).toBe('t1');
    await ctx.advance(1);
    expect(ctx.engine.state().reserved.home).toBeUndefined();
  });

  it('a waiting leg that is stopped does not release blocks still in their margin', async () => {
    const ctx = ovalSetup();
    ctx.engine.place('t2', 'west', 0, 2, 0);
    void ctx.engine.drive('t1', 'south');
    await ctx.advance(4680);
    // East is left at 3000 and released at 5000. The next leg needs West, held by Train 2.
    const timings = [...ctx.config.trains[0].timings,
      ...timingsFor(ctx.layout, place('south', 2, 4, 6), 'east')];
    ctx.config = { ...ctx.config, trains: [{ ...ctx.config.trains[0], timings }, ctx.config.trains[1]] };
    void ctx.engine.drive('t1', 'east');
    await ctx.advance(10);
    expect(ctx.engine.state().trains.t1.waiting).toBe('waiting for West (Train 2)');
    await ctx.engine.stopAll();
    expect(ctx.engine.state().reserved.east).toBe('t1');
    await ctx.advance(309);
    expect(ctx.engine.state().reserved.east).toBe('t1');
    await ctx.advance(1);
    expect(ctx.engine.state().reserved.east).toBeUndefined();
  });
  it('stopAll while moving', async () => {
    const ctx = ovalSetup();
    const result = ctx.engine.drive('t1', 'south');
    await ctx.advance(1500);
    await ctx.engine.stopAll();
    expect(await result).toBe('stopped');
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.state().reserved).toEqual({});
    expect(ctx.drives.at(-1)).toEqual({ at: 1500, trainId: 't1', percent: 0 });
    const count = ctx.drives.length;
    await ctx.advance(10_000);
    expect(ctx.drives).toHaveLength(count);
    expect(ctx.engine.isRunning('t1')).toBe(false);
  });

  it('stopAll during switch throwing', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1', timingsFor(siding(), HOME, 'east'))], { w1: 'turn', w2: 'turn' });
    const gate = deferred();
    ctx.switchGate = gate.promise;
    ctx.engine.place('t1', 'home', 4, 4, 6);
    const result = ctx.engine.drive('t1', 'east');
    await ctx.advance(100);
    await ctx.engine.stopAll();
    expect(await result).toBe('stopped');
    gate.resolve();
    await ctx.advance(5000);
    expect(ctx.drives.every((d) => d.percent === 0)).toBe(true);
    expect(ctx.log.filter((line) => line.startsWith('throw '))).toEqual(['throw w1 straight']);
    expect(ctx.engine.state().trains.t1.place).toEqual(HOME);
    expect(ctx.engine.state().reserved).toEqual({ home: 't1' });
  });

  it('stopAll stops a waiting train, which keeps its place', async () => {
    const ctx = ovalSetup();
    ctx.engine.place('t2', 'west', 0, 2, 0);
    void ctx.engine.drive('t1', 'south');
    const second = ctx.engine.drive('t2', 'north');
    await ctx.advance(10);
    await ctx.engine.stopAll();
    expect(await second).toBe('stopped');
    expect(ctx.engine.state().trains.t2).toMatchObject({ place: WEST, waiting: null });
    expect(ctx.engine.state().reserved).toEqual({ west: 't2' });
    await ctx.advance(10_000);
    expect(ctx.percents('t2').every(([, percent]) => percent === 0)).toBe(true);
  });

  it('stopAll leaves a standing train alone', async () => {
    const ctx = ovalSetup();
    await ctx.engine.stopAll();
    expect(ctx.drives).toEqual([]);
    expect(ctx.engine.state().reserved).toEqual({ north: 't1' });
  });
});

describe('routeOf', () => {
  it('routeOf returns the train for a switch on its reserved route', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1', timingsFor(siding(), HOME, 'east'))], { w1: 'turn', w2: 'turn' });
    const gate = deferred();
    ctx.switchGate = gate.promise;
    ctx.engine.place('t1', 'home', 4, 4, 6);
    expect(ctx.engine.routeOf('w1')).toBeNull();
    const result = ctx.engine.drive('t1', 'east');
    await ctx.advance(10);
    expect(ctx.engine.routeOf('w1')).toBe('t1');
    expect(ctx.engine.routeOf('w2')).toBe('t1');
    expect(ctx.engine.routeOf('w9')).toBeNull();
    expect(ctx.engine.routeOfCell(2, 1)).toBe('t1');
    expect(ctx.engine.routeOfCell(6, 1)).toBe('t1');
    expect(ctx.engine.routeOfCell(4, 1)).toBeNull();
    gate.resolve();
    await ctx.advance(10_000);
    expect(await result).toBe('arrived');
    expect(ctx.engine.routeOf('w1')).toBeNull();
  });

  it('routeOfCell returns the train for a manual switch on its reserved route', async () => {
    const layout = manual();
    const ctx = setup(layout, [train('t1', 'Train 1', timingsFor(layout, HOME, 'siding'))]);
    ctx.engine.place('t1', 'home', 4, 4, 6);
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
    const result = ctx.engine.drive('t1', 'siding');
    await ctx.advance(10);
    expect(ctx.engine.state().trains.t1.manualSwitch).toEqual({ x: 2, y: 1, position: 'turn' });
    expect(ctx.engine.routeOfCell(2, 1)).toBe('t1');
    expect(ctx.engine.routeOfCell(6, 1)).toBeNull();
    await ctx.engine.confirmManualSwitch('t1');
    await ctx.advance(10_000);
    expect(await result).toBe('arrived');
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
  });

  it('neededPosition gives the position the route needs, for motorised and manual switches', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1', timingsFor(siding(), HOME, 'east'))], { w1: 'turn', w2: 'turn' });
    const gate = deferred();
    ctx.switchGate = gate.promise;
    ctx.engine.place('t1', 'home', 4, 4, 6);
    expect(ctx.engine.neededPosition(2, 1)).toBeNull();
    const result = ctx.engine.drive('t1', 'east');
    await ctx.advance(10);
    expect(ctx.engine.neededPosition(2, 1)).toEqual({ trainId: 't1', position: 'straight' });
    expect(ctx.engine.neededPosition(6, 1)).toEqual({ trainId: 't1', position: 'straight' });
    expect(ctx.engine.neededPosition(4, 1)).toBeNull();
    gate.resolve();
    await ctx.advance(10_000);
    expect(await result).toBe('arrived');
    expect(ctx.engine.neededPosition(2, 1)).toBeNull();

    const layout = manual();
    const other = setup(layout, [train('t1', 'Train 1', timingsFor(layout, HOME, 'siding'))]);
    other.engine.place('t1', 'home', 4, 4, 6);
    void other.engine.drive('t1', 'siding');
    await other.advance(10);
    expect(other.engine.neededPosition(2, 1)).toEqual({ trainId: 't1', position: 'turn' });
  });

  it('frees a switch once its block is released', async () => {
    const ctx = setup(siding(), [train('t1', 'Train 1', timingsFor(siding(), HOME, 'east'))], { w1: 'straight', w2: 'straight' });
    ctx.engine.place('t1', 'home', 4, 4, 6);
    void ctx.engine.drive('t1', 'east');
    // Home (holding w1) is left at 1000 and released at 3000; Main is left at 3000.
    await ctx.advance(2999);
    expect(ctx.engine.routeOf('w1')).toBe('t1');
    await ctx.advance(1);
    expect(ctx.engine.routeOf('w1')).toBeNull();
    expect(ctx.engine.routeOf('w2')).toBe('t1');
  });
});

/** The siding layout with a second stop point in Home: on w1, facing Main. */
function onSwitch(): Layout {
  const base = siding();
  return {
    ...base,
    blocks: base.blocks.map((b) => (b.id === 'home' ? { ...b, stopPoints: [...b.stopPoints, { x: 2, y: 1, toward: 2 as Point }] } : b)),
  };
}
const ON_W1 = place('home', 2, 1, 2);

describe('a standing train', () => {
  it('holds the switch under it in the position it has', () => {
    const ctx = setup(onSwitch(), [train('t1', 'Train 1', [])], { w1: 'straight' });
    ctx.engine.place('t1', 'home', 2, 1, 2);
    expect(ctx.engine.routeOf('w1')).toBe('t1');
    expect(ctx.engine.routeOfCell(2, 1)).toBe('t1');
    expect(ctx.engine.neededPosition(2, 1)).toEqual({ trainId: 't1', position: 'straight' });
    expect(ctx.engine.standsOn(2, 1)).toBe('t1');
    expect(ctx.engine.routeOf('w2')).toBeNull();
    // Unknown: not held, so it can be thrown; the position thrown is then held.
    ctx.positions.w1 = null;
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
    expect(ctx.engine.standsOn(2, 1)).toBeNull();
    ctx.positions.w1 = 'turn';
    expect(ctx.engine.neededPosition(2, 1)).toEqual({ trainId: 't1', position: 'turn' });
    ctx.engine.unplace('t1');
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
    expect(ctx.engine.standsOn(2, 1)).toBeNull();
  });

  it('holds a manual switch under it in its recorded position', () => {
    const base = onSwitch();
    const layout = { ...base, cells: manual().cells.map((c): Cell => (c.kind === 'manualSwitch' ? { ...c, manualPosition: 'turn' } : c)) };
    const ctx = setup(layout, [train('t1', 'Train 1', [])]);
    ctx.engine.place('t1', 'home', 2, 1, 2);
    expect(ctx.engine.neededPosition(2, 1)).toEqual({ trainId: 't1', position: 'turn' });
  });

  it('holds it while its leg waits, lets its own leg throw it, and frees it once it has left', async () => {
    const layout = onSwitch();
    const ctx = setup(layout, [
      train('t1', 'Train 1', timingsFor(layout, ON_W1, 'main')),
      train('t2', 'Train 2', []),
    ], { w1: 'turn', w2: 'straight' });
    ctx.engine.place('t2', 'main', 4, 1, 2);
    ctx.engine.place('t1', 'home', 2, 1, 2);
    const result = ctx.engine.drive('t1', 'main');
    await ctx.advance(10);
    expect(ctx.engine.state().trains.t1.waiting).toBe('waiting for Main (Train 2)');
    expect(ctx.engine.neededPosition(2, 1)).toEqual({ trainId: 't1', position: 'turn' });
    ctx.engine.unplace('t2');
    await ctx.advance(10);
    expect(ctx.log).toContain('throw w1 straight');
    await ctx.advance(10_000);
    expect(await result).toBe('arrived');
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
  });

  it('a train stopped while moving holds nothing', async () => {
    const layout = onSwitch();
    const ctx = setup(layout, [train('t1', 'Train 1', timingsFor(layout, ON_W1, 'main'))], { w1: 'straight' });
    ctx.engine.place('t1', 'home', 2, 1, 2);
    void ctx.engine.drive('t1', 'main');
    await ctx.advance(500);
    await ctx.engine.stopAll();
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.routeOfCell(2, 1)).toBeNull();
  });
});

describe('layout and trains changing', () => {
  it('layoutChanged with a removed block stops the train', async () => {
    const ctx = ovalSetup();
    const result = ctx.engine.drive('t1', 'south');
    await ctx.advance(1500);
    ctx.layout = { ...ctx.layout, blocks: ctx.layout.blocks.filter((b) => b.id !== 'east') };
    ctx.engine.layoutChanged();
    expect(await result).toBe('stopped');
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.state().reserved).toEqual({});
    expect(ctx.reports).toEqual(['Train 1: removed from the drawing by a layout change']);
    await ctx.advance(1);
    expect(ctx.drives.at(-1)?.percent).toBe(0);
  });

  it('layoutChanged unplaces a train whose block or cell is gone, and reports it', () => {
    const ctx = ovalSetup();
    ctx.engine.place('t2', 'west', 0, 2, 0);
    ctx.layout = {
      ...ctx.layout,
      blocks: ctx.layout.blocks
        .filter((b) => b.id !== 'west')
        .map((b) => (b.id === 'north' ? { ...b, cells: b.cells.filter((c) => c.x !== 2) } : b)),
    };
    ctx.engine.layoutChanged();
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.state().trains.t2.place).toBeNull();
    expect(ctx.engine.state().reserved).toEqual({});
    expect(ctx.reports).toEqual([
      'Train 1: removed from the drawing by a layout change',
      'Train 2: removed from the drawing by a layout change',
    ]);
  });

  it('layoutChanged keeps a train whose stop point is gone but whose cell stays', () => {
    const ctx = ovalSetup();
    ctx.layout = {
      ...ctx.layout,
      blocks: ctx.layout.blocks.map((b) => (b.id === 'north' ? { ...b, stopPoints: [] } : b)),
    };
    ctx.engine.layoutChanged();
    expect(ctx.engine.state().trains.t1.place).toEqual(NORTH);
    expect(ctx.reports).toEqual([]);
  });

  it('layoutChanged unplaces a train whose cell no longer has its facing', () => {
    const ctx = ovalSetup();
    ctx.layout = { ...ctx.layout, cells: ctx.layout.cells.filter((c) => !(c.x === 2 && c.y === 0)) };
    ctx.engine.layoutChanged();
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.reports).toEqual(['Train 1: removed from the drawing by a layout change']);
  });

  it('layoutChanged keeps trains whose blocks stay', async () => {
    const ctx = ovalSetup();
    const result = ctx.engine.drive('t1', 'south');
    await ctx.advance(10);
    ctx.layout = { ...ctx.layout, lamps: [{ x: 9, y: 9, lightId: 'l1' }] };
    ctx.engine.layoutChanged();
    await ctx.advance(10_000);
    expect(await result).toBe('arrived');
  });

  it('trainDeleted stops and forgets the train', async () => {
    const ctx = ovalSetup();
    const result = ctx.engine.drive('t1', 'south');
    await ctx.advance(1500);
    ctx.engine.trainDeleted('t1');
    expect(await result).toBe('stopped');
    expect(ctx.engine.state().reserved).toEqual({});
    expect(ctx.engine.isRunning('t1')).toBe(false);
    ctx.config = { ...ctx.config, trains: ctx.config.trains.filter((t) => t.id !== 't1') };
    expect(ctx.engine.state().trains.t1).toBeUndefined();
  });
});
