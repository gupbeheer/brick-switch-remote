import { describe, expect, it } from 'vitest';
import { emptyConfig, type Config } from '../config.ts';
import type { Position } from '../controller.ts';
import type { SensorConfig, Timing, TrainConfig } from '../drivers/types.ts';
import {
  DEFAULT_CLASS_SPEEDS, paths, type Block, type Cell, type Layout, type Point, type SpeedClass,
} from '../layout/geometry.ts';
import { Engine, type EngineHost } from './engine.ts';
import { findRoute, placeKey, portKey, type Place } from './graph.ts';
import { FakeClock, TimingSource, type PositionSource } from './positions.ts';
import type { SensorPass } from './sensors.ts';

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

function block(
  id: string, name: string, speedClass: SpeedClass, cells: Array<[number, number]>, stops: Array<[number, number, Point]>,
): Block {
  return {
    id, name, color: '#e6194b', speedClass,
    cells: cells.map(([x, y]) => ({ x, y })),
    stopPoints: stops.map(([x, y, toward]) => ({ x, y, toward })),
  };
}

/** An oval of twelve cells, clockwise: north, east, south, west; sensor s1 at (4,2) in East. */
function oval(): Layout {
  const list: Array<[number, number, Point, Point]> = [
    [1, 0, 5, 2], [2, 0, 6, 2], [3, 0, 6, 3],
    [4, 1, 7, 4], [4, 2, 0, 4], [4, 3, 0, 5],
    [3, 4, 1, 6], [2, 4, 2, 6], [1, 4, 2, 7],
    [0, 3, 3, 0], [0, 2, 4, 0], [0, 1, 4, 1],
  ];
  return {
    version: 1, width: 16, height: 16,
    cells: list.map((p) => piece(...p)),
    blocks: [
      block('north', 'North', 'slow', [[1, 0], [2, 0], [3, 0]], [[2, 0, 2]]),
      block('east', 'East', 'fast', [[4, 1], [4, 2], [4, 3]], [[4, 2, 4]]),
      block('south', 'South', 'crawl', [[3, 4], [2, 4], [1, 4]], [[2, 4, 6]]),
      block('west', 'West', 'normal', [[0, 3], [0, 2], [0, 1]], [[0, 2, 0]]),
    ],
    lamps: [], signals: [],
    sensors: [{ x: 4, y: 2, sensorId: 's1' }],
  };
}

const NORTH: Place = { blockId: 'north', x: 2, y: 0, toward: 2 };
const HOME: Place = { blockId: 'home', x: 4, y: 4, toward: 6 };

/** A loop with a passing siding; the switch at (2,1) is manual with an unknown position. */
function manual(): Layout {
  const list: Array<[number, number, Point, Point]> = [
    [3, 1, 6, 2], [4, 1, 6, 2], [5, 1, 6, 2],
    [3, 2, 7, 2], [4, 2, 6, 2], [5, 2, 6, 1],
    [7, 1, 6, 3], [8, 2, 7, 4], [8, 3, 0, 5], [7, 4, 1, 6],
    [6, 4, 2, 6], [5, 4, 2, 6], [4, 4, 2, 6], [3, 4, 2, 6], [2, 4, 2, 6],
    [1, 4, 2, 7], [0, 3, 3, 0], [0, 2, 4, 1], [1, 1, 5, 2],
  ];
  return {
    version: 1, width: 16, height: 16,
    cells: [
      { x: 2, y: 1, kind: 'manualSwitch', rotation: 0, hand: 'right', manualPosition: null },
      { x: 6, y: 1, kind: 'switch', rotation: 4, hand: 'left', switchId: 'w2' },
      ...list.map((p) => piece(...p)),
    ],
    blocks: [
      block('home', 'Home', 'normal',
        [[6, 4], [5, 4], [4, 4], [3, 4], [2, 4], [1, 4], [0, 3], [0, 2], [1, 1], [2, 1]], [[4, 4, 6]]),
      block('main', 'Main', 'normal', [[3, 1], [4, 1], [5, 1]], [[4, 1, 2]]),
      block('siding', 'Siding', 'normal', [[3, 2], [4, 2], [5, 2]], [[4, 2, 2]]),
      block('east', 'East', 'normal', [[6, 1], [7, 1], [8, 2], [8, 3], [7, 4]], [[8, 2, 4]]),
    ],
    lamps: [], signals: [],
    sensors: [{ x: 4, y: 1, sensorId: 's1' }],
  };
}

/** 1000 ms to leave, 2000 ms per block, 1500 ms to stop. */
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

const sensors: SensorConfig[] = [{ id: 's1', name: 'Sensor 1', deviceId: 'd-sensors', settings: {} }];

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

interface Options {
  source?: (clock: FakeClock) => PositionSource;
  layout?: Layout;
  from?: Place;
  to?: string;
  /** Runs inside the host's legStarted, after it is recorded. */
  onLegStarted?: (engine: Engine) => void;
}

function setup({ source, layout = oval(), from = NORTH, to = 'south', onLegStarted }: Options = {}) {
  const clock = new FakeClock();
  const config: Config = { ...emptyConfig(), trains: [train('t1', 'Train 1', timingsFor(layout, from, to))], sensors };
  const positions: Record<string, Position | null> = {};
  const speeds: Record<string, number> = {};
  const drives: Array<[number, number]> = [];
  const started: Array<{ at: number; trainId: string; passes: SensorPass[] }> = [];
  const ended: Array<{ at: number; trainId: string }> = [];
  const emergencies: string[] = [];
  const reports: string[] = [];
  const host: EngineHost = {
    config: () => config,
    layout: () => layout,
    positions: () => positions,
    speeds: () => speeds,
    drive: async (trainId, percent) => {
      speeds[trainId] = percent;
      drives.push([clock.now(), percent]);
    },
    throwSwitch: async (switchId, position) => {
      positions[switchId] = position;
    },
    setManualSwitch: async () => {},
    saveTimings: async () => {},
    changed: () => {},
    report: (message) => {
      reports.push(message);
    },
    emergencyStop: (message) => {
      emergencies.push(message);
    },
    legStarted: (trainId, passes) => {
      started.push({ at: clock.now(), trainId, passes: [...passes] });
      onLegStarted?.(engine);
    },
    legEnded: (trainId) => {
      ended.push({ at: clock.now(), trainId });
    },
  };
  const engine = new Engine(host, clock, source?.(clock));
  engine.place('t1', from.blockId, from.x, from.y, from.toward);
  return {
    clock, engine, started, ended, emergencies, reports, drives,
    async advance(ms: number): Promise<void> {
      await flush();
      for (let i = 0; i < ms; i++) {
        clock.advance(1);
        await flush();
      }
    },
  };
}

describe('engine state for sensors', () => {
  it('state shows no lost train and no suggestion', () => {
    const { engine } = setup();
    const t1 = engine.state().trains.t1;
    expect(t1.lost).toBeNull();
    expect(t1.suggestion).toBeNull();
    expect(t1).not.toHaveProperty('speedError');
  });

  it('shows the same for a train never placed', () => {
    const { engine } = setup();
    engine.unplace('t1');
    expect(engine.state().trains.t1).toMatchObject({ lost: null, suggestion: null });
  });

  it('takes a hit without a leg without failing', () => {
    const { engine, reports } = setup();
    engine.sensorHit('s1', 0);
    expect(reports).toEqual([]);
  });
});

describe('leg hooks', () => {
  it('legStarted is told the passes at departure and legEnded at arrival', async () => {
    const ctx = setup();
    const done = ctx.engine.drive('t1', 'south');
    await ctx.advance(0);
    expect(ctx.started).toEqual([{ at: 0, trainId: 't1', passes: [{ sensorId: 's1', blockId: 'east', step: 1, at: 2000 }] }]);
    expect(ctx.ended).toEqual([]);
    await ctx.advance(4500);
    expect(await done).toBe('arrived');
    expect(ctx.ended).toEqual([{ at: 4500, trainId: 't1' }]);
  });

  it('legEnded is called once when the train is stopped', async () => {
    const ctx = setup();
    const done = ctx.engine.drive('t1', 'south');
    await ctx.advance(1000);
    await ctx.engine.stopPlan('t1');
    expect(await done).toBe('stopped');
    await ctx.advance(5000);
    expect(ctx.ended).toEqual([{ at: 1000, trainId: 't1' }]);
  });

  it('legEnded is called on an emergency stop', async () => {
    const ctx = setup();
    void ctx.engine.drive('t1', 'south');
    await ctx.advance(1000);
    await ctx.engine.stopAll();
    expect(ctx.ended).toEqual([{ at: 1000, trainId: 't1' }]);
  });

  it('legEnded is called when the leg fails at departure', async () => {
    const ctx = setup({
      source: (clock) => {
        const timing = new TimingSource(clock);
        return {
          follow: () => {
            throw new Error('no position source');
          },
          cancel: (trainId) => timing.cancel(trainId),
          shift: (trainId, ms) => timing.shift(trainId, ms),
        };
      },
    });
    await expect(ctx.engine.drive('t1', 'south')).rejects.toThrow('no position source');
    expect(ctx.started).toHaveLength(1);
    expect(ctx.ended).toEqual([{ at: 0, trainId: 't1' }]);
  });

  it('a leg stopped before it departs fires neither hook', async () => {
    const ctx = setup({ layout: manual(), from: HOME, to: 'main' });
    const done = ctx.engine.drive('t1', 'main');
    await ctx.advance(0);
    expect(ctx.engine.state().trains.t1.manualSwitch).toEqual({ x: 2, y: 1, position: 'straight' });
    await ctx.engine.stopAll();
    expect(await done).toBe('stopped');
    await ctx.advance(5000);
    expect(ctx.started).toEqual([]);
    expect(ctx.ended).toEqual([]);
  });

  it('a train stopped inside legStarted does not drive on', async () => {
    const ctx = setup({ onLegStarted: (engine) => void engine.stopAll() });
    const done = ctx.engine.drive('t1', 'south');
    expect(await done).toBe('stopped');
    await ctx.advance(6000);
    expect(ctx.drives.every(([, percent]) => percent === 0)).toBe(true);
    expect(ctx.drives.at(-1)).toEqual([0, 0]);
    expect(ctx.engine.state().trains.t1.place).toBeNull();
    expect(ctx.engine.state().reserved).toEqual({});
    expect(ctx.started).toHaveLength(1);
    expect(ctx.ended).toEqual([{ at: 0, trainId: 't1' }]);
  });
});
