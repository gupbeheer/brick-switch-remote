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

const NORTH: Place = { blockId: 'north', x: 2, y: 0, toward: 2 };
const HOME: Place = { blockId: 'home', x: 4, y: 4, toward: 6 };

/** A loop with a passing siding between switches w1 at (2,1) and w2 at (6,1); sensor s1 at (4,1) in Main. */
function siding(): Layout {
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
      { x: 2, y: 1, kind: 'switch', rotation: 0, hand: 'right', switchId: 'w1' },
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

const gate: SensorConfig = { id: 's1', name: 'Gate', deviceId: 'd-sensors', settings: { debounceMs: 2000 } };

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

interface Options {
  source?: (clock: FakeClock) => PositionSource;
  layout?: Layout;
  from?: Place;
  to?: string;
  /** Replaces the layout's sensors. */
  drawn?: Layout['sensors'];
  sensors?: SensorConfig[];
  /** More trains in the config, not placed. */
  others?: TrainConfig[];
  /** Gives t1 the plan [driveTo `to`]. */
  plan?: boolean;
  /** Runs inside the host's legStarted, after it is recorded. */
  onLegStarted?: (engine: Engine) => void;
  /** More timings for t1. */
  timings?: Timing[];
  /** More plans. */
  plans?: Config['plans'];
}

function setup({
  source, layout: base = oval(), from = NORTH, to = 'south', drawn, sensors = [gate], others = [], plan = false, onLegStarted,
  timings = [], plans = [],
}: Options = {}) {
  let layout: Layout = drawn ? { ...base, sensors: drawn } : base;
  const clock = new FakeClock();
  const config: Config = {
    ...emptyConfig(),
    trains: [train('t1', 'Train 1', [...timingsFor(layout, from, to), ...timings]), ...others],
    sensors,
    plans: [...(plan ? [{ trainId: 't1', steps: [{ kind: 'driveTo' as const, blockId: to }], repeat: false }] : []), ...plans],
  };
  const positions: Record<string, Position | null> = {};
  const speeds: Record<string, number> = {};
  /** What the host says for handDriven, per train. */
  const hand: Record<string, boolean> = {};
  const drives: Array<[number, number]> = [];
  const started: Array<{ at: number; trainId: string; passes: SensorPass[] }> = [];
  const ended: Array<{ at: number; trainId: string }> = [];
  const changedPasses: Array<{ at: number; trainId: string; passes: SensorPass[] }> = [];
  const emergencies: string[] = [];
  const reports: string[] = [];
  const ctx = {
    config, clock, started, ended, changedPasses, emergencies, reports, drives, speeds, hand,
    engine: undefined as unknown as Engine,
    /** Held throws wait for this. */
    switchGate: Promise.resolve() as Promise<void>,
    async advance(ms: number): Promise<void> {
      await flush();
      for (let i = 0; i < ms; i++) {
        clock.advance(1);
        await flush();
      }
    },
    /** Saves a new drawing: the engine is told, as the controller does. */
    setLayout(next: Layout): void {
      layout = next;
      ctx.engine.layoutChanged();
    },
    /** Advances to `at` on the clock, then the sensor sees a train. */
    async hit(sensorId: string, at: number): Promise<void> {
      await ctx.advance(at - clock.now());
      ctx.engine.sensorHit(sensorId, at);
      await flush();
    },
  };
  const host: EngineHost = {
    config: () => config,
    layout: () => layout,
    positions: () => positions,
    speeds: () => speeds,
    handDriven: (trainId) => hand[trainId] ?? false,
    drive: async (trainId, percent) => {
      speeds[trainId] = percent;
      if (trainId === 't1') drives.push([clock.now(), percent]);
    },
    throwSwitch: async (switchId, position) => {
      await ctx.switchGate;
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
      onLegStarted?.(ctx.engine);
    },
    legEnded: (trainId) => {
      ended.push({ at: clock.now(), trainId });
    },
    legPassesChanged: (trainId, passes) => {
      changedPasses.push({ at: clock.now(), trainId, passes: [...passes] });
    },
  };
  ctx.engine = new Engine(host, clock, source?.(clock));
  ctx.engine.place('t1', from.blockId, from.x, from.y, from.toward);
  return ctx;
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

  it('never puts a run back when a sensor says the train is late, so a passed signal stays passed', async () => {
    const ctx = setup();
    void ctx.engine.drive('t1', 'south');
    await flush();
    const { at } = ctx.started[0].passes[0];
    await ctx.advance(at + 200);
    expect(ctx.engine.runs()).toMatchObject([{ trainId: 't1', elapsed: at + 200 }]);
    await ctx.hit('s1', at + 200);
    expect(ctx.engine.state().trains.t1.travel?.elapsed).toBe(at);
    expect(ctx.engine.runs()).toMatchObject([{ elapsed: at + 200 }]);
    await ctx.advance(300);
    expect(ctx.engine.runs()).toMatchObject([{ elapsed: at + 300 }]);
  });

  it('takes a hit without a leg without failing', () => {
    const { engine, reports } = setup();
    engine.sensorHit('s1', 0);
    expect(reports).toEqual([]);
  });
});

describe('braking', () => {
  it('drives as far as the calibration did, round after round', async () => {
    const ctx = setup({ drawn: [] });
    const done = ctx.engine.drive('t1', 'south');
    await ctx.advance(5000);
    expect(await done).toBe('arrived');
    // What the speeds sent add up to from the way into South, in ms at its full speed (crawl).
    const { crawl, fast } = DEFAULT_CLASS_SPEEDS;
    let driven = 0;
    ctx.drives.forEach(([at, percent], i) => {
      const until = ctx.drives[i + 1]?.[0] ?? at;
      if (at >= 3000) driven += (until - at) * percent;
    });
    // The calibration also slowed down from East's speed after the mark, over the same ramp.
    const slowing = [0.8, 0.6, 0.4, 0.2].reduce((sum, share) => sum + share * 200 * (fast - crawl), 0);
    expect((driven - slowing) / crawl).toBeCloseTo(1500, -1);
    expect(ctx.drives.at(-1)![1]).toBe(0);
  });
});

describe('travel', () => {
  it('shows where a train on a leg is, only while it moves', async () => {
    const ctx = setup();
    const travel = () => ctx.engine.state().trains.t1.travel;
    expect(travel()).toBeUndefined();
    void ctx.engine.drive('t1', 'south');
    await ctx.advance(600);
    expect(travel()!.elapsed).toBe(600);
    expect(travel()!.path.map(({ x, y, until }) => [x, y, Math.round(until)])).toEqual([
      [2, 0, 333], [3, 0, 1000], [4, 1, 1667], [4, 2, 2333], [4, 3, 3000], [3, 4, 4000], [2, 4, 4500],
    ]);
    // 300 ms late: the train is where the sensor is.
    await ctx.hit('s1', 2300);
    expect(travel()!.elapsed).toBe(2000);
    await ctx.advance(2680);
    expect(ctx.engine.state().trains.t1.place).toMatchObject({ x: 2, y: 4 });
    expect(travel()).toBeUndefined();
  });

  it('follows a drawing saved while the train moves', async () => {
    const ctx = setup();
    void ctx.engine.drive('t1', 'south');
    await ctx.advance(600);
    const next = oval();
    ctx.setLayout({ ...next, cells: next.cells.filter((c) => c.x !== 2 || c.y !== 4) });
    expect(ctx.engine.state().trains.t1.travel!.path.at(-1)).toMatchObject({ x: 3, y: 4 });
  });
});

describe('leg hooks', () => {
  it('legStarted is told the passes at departure and legEnded at arrival', async () => {
    const ctx = setup();
    const done = ctx.engine.drive('t1', 'south');
    await ctx.advance(0);
    expect(ctx.started).toEqual([{ at: 0, trainId: 't1', passes: [{ sensorId: 's1', blockId: 'east', step: 1, at: 2000 }] }]);
    expect(ctx.ended).toEqual([]);
    // On time: without the hit it would be lost.
    await ctx.hit('s1', 2000);
    await ctx.advance(2680);
    expect(await done).toBe('arrived');
    expect(ctx.ended).toEqual([{ at: 4680, trainId: 't1' }]);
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

/** When braking starts: the first step down after the ramp into South (crawl) is done. */
function firstBrake(drives: Array<[number, number]>): number | undefined {
  const crawl = DEFAULT_CLASS_SPEEDS.crawl;
  const reached = drives.findIndex(([, percent]) => percent === crawl);
  return drives.slice(reached + 1).find(([, percent]) => percent < crawl)?.[0];
}

const SOUTH_STOP: Place = { blockId: 'south', x: 2, y: 4, toward: 6 };
const EMERGENCY = 'Sensor Gate saw a train no plan expects. Every train is stopped.';

describe('sensor hits', () => {
  it('an expected hit anchors and moves the brake and stop', async () => {
    const ctx = setup({ plan: true });
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 2300);
    await ctx.advance(3000);
    // Without the hit it brakes at 4180 and stops at 4680.
    expect(firstBrake(ctx.drives)).toBe(4480);
    expect(ctx.drives.at(-1)).toEqual([4980, 0]);
    expect(ctx.ended).toEqual([{ at: 4980, trainId: 't1' }]);
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH_STOP);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.reports).toEqual([]);
  });

  it('an early hit moves the brake and stop earlier', async () => {
    const ctx = setup({ plan: true });
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 1700);
    await ctx.advance(3000);
    expect(firstBrake(ctx.drives)).toBe(3880);
    expect(ctx.drives.at(-1)).toEqual([4380, 0]);
    expect(ctx.ended).toEqual([{ at: 4380, trainId: 't1' }]);
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH_STOP);
    expect(ctx.emergencies).toEqual([]);
  });

  it('a hit just outside the window stops everything', async () => {
    const ctx = setup({ plan: true });
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 499);
    expect(ctx.emergencies).toEqual([EMERGENCY]);
    expect(ctx.reports).toEqual([]);
  });

  it('a hit just inside the window anchors', async () => {
    const ctx = setup({ plan: true });
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 500);
    await ctx.advance(5000);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.ended).toEqual([{ at: 3180, trainId: 't1' }]);
  });

  it('a hit while the train still switches is unexpected', async () => {
    const ctx = setup({
      layout: siding(), from: HOME, to: 'siding', drawn: [{ x: 3, y: 2, sensorId: 's1' }], plan: true,
    });
    const held = deferred();
    ctx.switchGate = held.promise;
    ctx.engine.startPlan('t1');
    await ctx.advance(100);
    expect(ctx.started).toEqual([]);
    ctx.engine.sensorHit('s1', 100);
    expect(ctx.emergencies).toEqual([EMERGENCY]);
    held.resolve();
    await ctx.advance(0);
  });

  it('a hit during calibration is ignored', async () => {
    const ctx = setup();
    await ctx.engine.calibrate('t1', 'start');
    await ctx.hit('s1', 1500);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.reports).toEqual([]);
    await ctx.engine.calibrate('t1', 'stop');
  });

  it('a hit while a train is driven by hand is ignored', async () => {
    const ctx = setup({ others: [train('t2', 'Train 2', [])] });
    ctx.hand.t2 = true;
    await ctx.hit('s1', 1000);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.reports).toEqual([]);
  });

  it('a train not driven by hand does not hide a hit, whatever its last confirmed speed', async () => {
    const ctx = setup({ others: [train('t2', 'Train 2', [])] });
    ctx.speeds.t2 = 30;
    await ctx.hit('s1', 1000);
    expect(ctx.emergencies).toEqual([EMERGENCY]);
  });

  it('a train that arrived is not driven by hand, whatever its last confirmed speed', async () => {
    const ctx = setup({ plan: true });
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 2000);
    await ctx.advance(2680);
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH_STOP);
    // Its 0 not confirmed yet, or failed: the engine's own 0 was its last command.
    ctx.speeds.t1 = 20;
    await ctx.hit('s1', 9000);
    expect(ctx.emergencies).toEqual([EMERGENCY]);
  });

  it('a placed train driven by hand hides a hit', async () => {
    const ctx = setup();
    ctx.hand.t1 = true;
    ctx.speeds.t1 = 30;
    await ctx.hit('s1', 1000);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.reports).toEqual([]);
  });

  it('a hit on the stop cell while the train drives off is ignored', async () => {
    const ctx = setup({ from: SOUTH_STOP, to: 'north', drawn: [{ x: 2, y: 4, sensorId: 's1' }] });
    await ctx.advance(5000);
    const done = ctx.engine.drive('t1', 'north');
    await ctx.advance(0);
    expect(ctx.started[0].passes).toEqual([]);
    await ctx.hit('s1', 5200);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.reports).toEqual([]);
    await ctx.advance(10_000);
    expect(await done).toBe('arrived');
  });

  it('a hit behind the stop point while the train drives off is ignored', async () => {
    const ctx = setup({ from: SOUTH_STOP, to: 'north', drawn: [{ x: 3, y: 4, sensorId: 's1' }] });
    await ctx.advance(5000);
    void ctx.engine.drive('t1', 'north');
    await ctx.hit('s1', 5300);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.reports).toEqual([]);
  });

  it('a hit in the start block after the train left it and its margin is unexpected', async () => {
    const ctx = setup({ from: SOUTH_STOP, to: 'north', drawn: [{ x: 3, y: 4, sensorId: 's1' }] });
    await ctx.advance(5000);
    void ctx.engine.drive('t1', 'north');
    // It leaves South at 6000 (1000 ms to leave); the release margin follows.
    await ctx.advance(1000);
    expect(ctx.emergencies).toEqual([]);
    const margin = emptyConfig().engine.marginMs;
    await ctx.hit('s1', 6000 + margin - 1);
    expect(ctx.emergencies).toEqual([]);
    await ctx.hit('s1', 6000 + margin);
    expect(ctx.emergencies).toEqual([EMERGENCY]);
  });

  it('a hit in a block where a train stands is ignored', async () => {
    const ctx = setup({ drawn: [{ x: 3, y: 0, sensorId: 's1' }] });
    await ctx.hit('s1', 1000);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.reports).toEqual([]);
  });

  it("a long train's second hit is ignored", async () => {
    const ctx = setup({ plan: true });
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 2000);
    await ctx.hit('s1', 3000);
    expect(ctx.emergencies).toEqual([]);
    // One anchor at the pass time: brake and stop stay where they were.
    await ctx.hit('s1', 4100);
    expect(ctx.engine.state().trains.t1.at).toBe('south');
    expect(ctx.emergencies).toEqual([EMERGENCY]);
    await ctx.advance(1000);
    expect(ctx.ended).toEqual([{ at: 4680, trainId: 't1' }]);
    expect(ctx.reports).toEqual([]);
  });

  it('a sensor that is not drawn is reported once', async () => {
    const ctx = setup({ sensors: [gate, { id: 's2', name: 'Gate 2', deviceId: 'd-sensors', settings: {} }] });
    await ctx.hit('s2', 100);
    await ctx.hit('s2', 5000);
    expect(ctx.reports).toEqual(['Sensor Gate 2 is not on the track drawing']);
    expect(ctx.emergencies).toEqual([]);
  });

  it('a sensor that is not in Settings is ignored silently', async () => {
    const ctx = setup({ drawn: [{ x: 4, y: 2, sensorId: 'gone' }] });
    await ctx.hit('gone', 100);
    expect(ctx.reports).toEqual([]);
    expect(ctx.emergencies).toEqual([]);
  });

  it('a hit on the stop cell while braking moves the stop, and the leg ends once', async () => {
    const ctx = setup({
      plan: true,
      drawn: [{ x: 2, y: 4, sensorId: 's3' }],
      sensors: [{ id: 's3', name: 'Gate 3', deviceId: 'd-sensors', settings: { debounceMs: 2000 } }],
    });
    ctx.engine.startPlan('t1');
    await ctx.advance(0);
    expect(ctx.started[0].passes).toEqual([{ sensorId: 's3', blockId: 'south', step: 2, at: 4500 }]);
    await ctx.advance(4400);
    expect(() => ctx.engine.sensorHit('s3', 4400)).not.toThrow();
    // 100 ms early, so it stands 100 ms before 4680.
    await ctx.advance(180);
    expect(ctx.ended).toEqual([{ at: 4580, trainId: 't1' }]);
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH_STOP);
    await ctx.advance(1000);
    expect(ctx.ended).toHaveLength(1);
    expect(ctx.reports).toEqual([]);
    expect(ctx.emergencies).toEqual([]);
  });
});

const WEST: Place = { blockId: 'west', x: 0, y: 2, toward: 0 };
const EAST_STOP: Place = { blockId: 'east', x: 4, y: 2, toward: 4 };
const LOST = 'Train 1 did not pass sensor Gate';

/** The blocks t1 holds. */
const heldBy = (engine: Engine, trainId = 't1'): string[] =>
  Object.entries(engine.state().reserved).filter(([, holder]) => holder === trainId).map(([blockId]) => blockId).sort();

/** t1 runs its plan north to south; t2 stands at West with the plan [driveTo east]. */
function lostSetup() {
  const layout = oval();
  const ctx = setup({
    plan: true,
    timings: timingsFor(layout, EAST_STOP, 'south'),
    others: [train('t2', 'Train 2', timingsFor(layout, WEST, 'east'))],
    plans: [{ trainId: 't2', steps: [{ kind: 'driveTo', blockId: 'east' }], repeat: false }],
  });
  ctx.engine.place('t2', WEST.blockId, WEST.x, WEST.y, WEST.toward);
  return ctx;
}

/** Runs t1's plan without a hit until it is lost at 3501. */
async function lose(ctx: ReturnType<typeof lostSetup>): Promise<void> {
  ctx.engine.startPlan('t1');
  await ctx.advance(3501);
}

describe('lost trains', () => {
  it('a missed window makes the train lost', async () => {
    const ctx = lostSetup();
    ctx.engine.startPlan('t1');
    await ctx.advance(3500);
    expect(ctx.engine.state().trains.t1.lost).toBeNull();
    const before = ctx.drives.length;
    await ctx.advance(1);
    expect(ctx.drives.slice(before)).toEqual([[3501, 0]]);
    const t1 = ctx.engine.state().trains.t1;
    expect(t1).toMatchObject({ place: null, lost: { sensorId: 's1' }, run: 'paused' });
    // North was released at 3000, after its margin.
    expect(heldBy(ctx.engine)).toEqual(['east', 'south']);
    expect(ctx.ended).toEqual([{ at: 3501, trainId: 't1' }]);
    await ctx.advance(5000);
    // No ramp step follows the 0, and nothing else is sent.
    expect(ctx.drives.at(-1)).toEqual([3501, 0]);
    expect(ctx.drives.filter(([at]) => at >= 3501)).toEqual([[3501, 0]]);
    expect(ctx.reports.filter((r) => r === LOST)).toHaveLength(1);
    expect(ctx.ended).toHaveLength(1);

    ctx.engine.startPlan('t2');
    await ctx.advance(100);
    expect(ctx.engine.state().trains.t2.waiting).toBe('waiting for East (Train 1)');
    expect(ctx.started.some((s) => s.trainId === 't2')).toBe(false);
    expect(ctx.reports.some((r) => r.includes('waiting for each other'))).toBe(false);
    expect(ctx.emergencies).toEqual([]);
  });

  it('Place on a held block releases the rest and Resume reruns the step', async () => {
    const ctx = lostSetup();
    await lose(ctx);
    ctx.engine.place('t1', 'east', 4, 2, 4);
    expect(heldBy(ctx.engine)).toEqual(['east']);
    expect(ctx.engine.state().trains.t1).toMatchObject({ lost: null, run: 'paused', place: EAST_STOP });
    ctx.engine.resumePlan('t1');
    await ctx.advance(0);
    expect(ctx.started.filter((s) => s.trainId === 't1')).toHaveLength(2);
    await ctx.advance(2680);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, run: 'idle', lost: null });
    expect(ctx.reports.filter((r) => r === LOST)).toHaveLength(1);
  });

  it('Place on a block the lost train does not hold is refused', async () => {
    const ctx = lostSetup();
    await lose(ctx);
    expect(() => ctx.engine.place('t1', 'north', 2, 0, 2)).toThrow('North is not held by Train 1');
    expect(() => ctx.engine.resumePlan('t1')).toThrow('Train 1 is not placed');
    expect(ctx.engine.state().trains.t1.lost).toEqual({ sensorId: 's1' });
  });

  it('Remove releases the blocks and ends the plan', async () => {
    const ctx = lostSetup();
    await lose(ctx);
    ctx.engine.unplace('t1');
    expect(heldBy(ctx.engine)).toEqual([]);
    expect(ctx.engine.state().trains.t1).toMatchObject({ run: 'idle', lost: null, place: null });
  });

  it('Stop plan and emergency stop keep a lost train\'s blocks', async () => {
    const ctx = lostSetup();
    await lose(ctx);
    await ctx.engine.stopPlan('t1');
    expect(heldBy(ctx.engine)).toEqual(['east', 'south']);
    expect(ctx.engine.state().trains.t1).toMatchObject({ run: 'idle', lost: { sensorId: 's1' } });
    await ctx.engine.stopAll();
    expect(heldBy(ctx.engine)).toEqual(['east', 'south']);
    expect(ctx.engine.state().trains.t1.lost).toEqual({ sensorId: 's1' });
    expect(ctx.ended).toHaveLength(1);
  });

  it('a leg shifted to its stop leaves no window timer behind', async () => {
    const ctx = setup({
      plan: true,
      drawn: [{ x: 4, y: 2, sensorId: 's1' }, { x: 2, y: 4, sensorId: 's3' }],
      sensors: [gate, { id: 's3', name: 'Gate 3', deviceId: 'd-sensors', settings: { debounceMs: 2000 } }],
    });
    ctx.engine.startPlan('t1');
    // s3 passes at 4500; a hit at 3000 is in its window and skips s1.
    await ctx.hit('s3', 3000);
    await ctx.advance(180);
    expect(ctx.engine.state().trains.t1.place).toEqual(SOUTH_STOP);
    await ctx.advance(10_000);
    expect(ctx.engine.state().trains.t1.lost).toBeNull();
    expect(ctx.reports).toEqual([]);
    expect(ctx.ended).toHaveLength(1);
  });
});

describe('a sensor shortly before the stop', () => {
  // The pass at 3500 is within its window of the stop at 4500; the window closes at 5000.
  const near = (): ReturnType<typeof setup> => setup({ plan: true, drawn: [{ x: 3, y: 4, sensorId: 's1' }] });

  it('without a hit the train is lost and keeps its blocks', async () => {
    const ctx = near();
    ctx.engine.startPlan('t1');
    await ctx.advance(4680);
    expect(ctx.drives.at(-1)).toEqual([4680, 0]);
    expect(ctx.ended).toEqual([]);
    expect(ctx.engine.state().trains.t1.place).toEqual(NORTH);
    await ctx.advance(9000 - 4680);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: null, lost: { sensorId: 's1' }, run: 'paused' });
    // East was left at 3000; its margin would have ended at 5000, before the loss.
    expect(heldBy(ctx.engine)).toEqual(['east', 'south']);
    expect(ctx.reports).toEqual([LOST]);
    expect(ctx.ended).toEqual([{ at: 5001, trainId: 't1' }]);
    expect(ctx.drives.filter(([at]) => at > 4680)).toEqual([[5001, 0]]);
  });

  it('a sensor on the stop cell is not checked for a miss', async () => {
    const ctx = setup({ plan: true, drawn: [{ x: 2, y: 4, sensorId: 's1' }] });
    ctx.engine.startPlan('t1');
    await ctx.advance(4680);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, lost: null, run: 'idle' });
    expect(ctx.ended).toEqual([{ at: 4680, trainId: 't1' }]);
    await ctx.hit('s1', 5500);
    await ctx.advance(5000);
    expect(ctx.engine.state().trains.t1.lost).toBeNull();
    expect(ctx.reports).toEqual([]);
    expect(ctx.emergencies).toEqual([]);
  });

  it('a hit after the stop completes the arrival', async () => {
    const ctx = near();
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 4800);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, lost: null, run: 'idle' });
    expect(ctx.ended).toEqual([{ at: 4800, trainId: 't1' }]);
    expect(heldBy(ctx.engine)).toEqual(['east', 'south']);
    // East's margin goes on: it ends at 5000, as it would have.
    await ctx.advance(5000 - 4800);
    expect(heldBy(ctx.engine)).toEqual(['south']);
    await ctx.advance(5000);
    expect(ctx.reports).toEqual([]);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.drives.filter(([at]) => at > 4680)).toEqual([]);
  });

  it('Resume after Place in the target block goes on with the next step', async () => {
    const ctx = near();
    ctx.engine.startPlan('t1');
    await ctx.advance(9000);
    ctx.engine.place('t1', 'south', SOUTH_STOP.x, SOUTH_STOP.y, SOUTH_STOP.toward);
    expect(heldBy(ctx.engine)).toEqual(['south']);
    ctx.engine.resumePlan('t1');
    await ctx.advance(10_000);
    expect(ctx.started).toHaveLength(1);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, run: 'idle', step: null });
    expect(ctx.reports).toEqual([LOST]);
  });
});

describe('a lost train coasting on', () => {
  // Lost at 3501 after a window of 1500 ms: hits in its blocks up to 5001 are its own.
  it('a hit in its block within the window is ignored', async () => {
    const ctx = lostSetup();
    await lose(ctx);
    await ctx.hit('s1', 5001);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.reports).toEqual([LOST]);
  });

  it('a hit in its block after the window stops everything', async () => {
    const ctx = lostSetup();
    await lose(ctx);
    await ctx.hit('s1', 5002);
    expect(ctx.emergencies).toEqual([EMERGENCY]);
  });

  it('a hit after it is placed again stops everything', async () => {
    const ctx = lostSetup();
    await lose(ctx);
    ctx.engine.place('t1', 'south', SOUTH_STOP.x, SOUTH_STOP.y, SOUTH_STOP.toward);
    await ctx.hit('s1', 4000);
    expect(ctx.emergencies).toEqual([EMERGENCY]);
  });
});

describe('timing check', () => {
  const two = (): ReturnType<typeof setup> => setup({
    plan: true,
    drawn: [{ x: 4, y: 1, sensorId: 's1' }, { x: 4, y: 3, sensorId: 's2' }],
    sensors: [gate, { id: 's2', name: 'Exit', deviceId: 'd-sensors', settings: { debounceMs: 2000 } }],
  });

  it('ratio 1.10 gives no suggestion and 1.20 does', async () => {
    const slow = two();
    slow.engine.startPlan('t1');
    await slow.advance(0);
    expect(slow.started[0].passes.map((p) => [p.sensorId, Math.round(p.at)])).toEqual([['s1', 1333], ['s2', 2667]]);
    await slow.hit('s1', 1333);
    await slow.hit('s2', 2800);
    expect(slow.engine.state().trains.t1.suggestion).toBeNull();
    await slow.advance(5000);
    expect(slow.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, suggestion: null, lost: null });

    const slower = two();
    slower.engine.startPlan('t1');
    await slower.hit('s1', 1333);
    await slower.hit('s2', 2933);
    const suggestion = slower.engine.state().trains.t1.suggestion!;
    expect(suggestion).toMatchObject({ from: 's1', to: 's2' });
    expect(suggestion.ratio).toBeCloseTo(1.2, 3);
    await slower.advance(5000);
    expect(slower.engine.state().trains.t1.place).toEqual(SOUTH_STOP);
    const taken = slower.engine.takeSuggestion('t1');
    expect(taken.blockIds).toEqual(['east']);
    expect(taken.ratio).toBeCloseTo(1.2, 3);
    expect(slower.engine.state().trains.t1.suggestion).toBeNull();
    expect(() => slower.engine.takeSuggestion('t1')).toThrow('Train 1 has no suggestion');
    expect(() => slower.engine.dismissSuggestion('t1')).toThrow('Train 1 has no suggestion');
  });

  it('two hits at the same time give no suggestion', async () => {
    const ctx = two();
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 2000);
    ctx.engine.sensorHit('s2', 2000);
    expect(ctx.engine.state().trains.t1.suggestion).toBeNull();
  });

  it('exactly 0.85 and exactly 1.15 give no suggestion', async () => {
    // s1 passes at 2000 and s3 at 4500: 2500 ms predicted, 2125 and 2875 measured.
    for (const second of [4125, 4875]) {
      const ctx = setup({
        plan: true,
        drawn: [{ x: 4, y: 2, sensorId: 's1' }, { x: 2, y: 4, sensorId: 's3' }],
        sensors: [gate, { id: 's3', name: 'Gate 3', deviceId: 'd-sensors', settings: { debounceMs: 2000 } }],
      });
      ctx.engine.startPlan('t1');
      await ctx.hit('s1', 2000);
      await ctx.hit('s3', second);
      await ctx.advance(180);
      expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, suggestion: null });
      expect(ctx.emergencies).toEqual([]);
    }
  });

  async function suggested(): Promise<ReturnType<typeof setup>> {
    const ctx = two();
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 1333);
    await ctx.hit('s2', 2933);
    await ctx.advance(5000);
    expect(ctx.engine.state().trains.t1.suggestion).not.toBeNull();
    return ctx;
  }

  it('a layout change and a calibration drop the suggestion; dismissSuggestion clears it', async () => {
    const changed = await suggested();
    changed.engine.layoutChanged();
    expect(changed.engine.state().trains.t1.suggestion).toBeNull();

    const calibrated = await suggested();
    await calibrated.engine.calibrate('t1', 'start');
    expect(calibrated.engine.state().trains.t1.suggestion).toBeNull();
    await calibrated.engine.calibrate('t1', 'stop');

    const dismissed = await suggested();
    dismissed.engine.dismissSuggestion('t1');
    expect(dismissed.engine.state().trains.t1.suggestion).toBeNull();

    const dropped = await suggested();
    dropped.engine.dropSuggestion('t1');
    expect(dropped.engine.state().trains.t1.suggestion).toBeNull();
    expect(() => dropped.engine.dropSuggestion('t1')).not.toThrow();
    expect(() => dropped.engine.dropSuggestion('nope')).not.toThrow();
  });
});

describe('a missed sensor before the stop and a sensor in the target block', () => {
  const s2: SensorConfig = { id: 's2', name: 'Stop gate', deviceId: 'd-sensors', settings: { debounceMs: 2000 } };

  it('a hit on the stop cell while the train waits for the missed sensor completes the arrival', async () => {
    const layout = oval();
    const ctx = setup({
      plan: true,
      drawn: [{ x: 3, y: 4, sensorId: 's1' }, { x: 2, y: 4, sensorId: 's2' }],
      sensors: [gate, s2],
      others: [train('t2', 'Train 2', timingsFor(layout, WEST, 'north'))],
      plans: [{ trainId: 't2', steps: [{ kind: 'driveTo', blockId: 'north' }], repeat: false }],
    });
    ctx.engine.place('t2', WEST.blockId, WEST.x, WEST.y, WEST.toward);
    ctx.engine.startPlan('t1');
    // s1 (broken) passes at 3500 and sees nothing; the train reaches its stop at 4680.
    await ctx.advance(4680);
    expect(ctx.engine.state().trains.t1.place).toEqual(NORTH);
    await ctx.hit('s2', 4750);
    expect(ctx.emergencies).toEqual([]);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, lost: null, run: 'idle' });
    expect(ctx.ended).toEqual([{ at: 4750, trainId: 't1' }]);
    // The window of s1 would have closed at 5000: nothing more happens.
    await ctx.advance(2000);
    expect(ctx.engine.state().trains.t1.lost).toBeNull();
    expect(ctx.reports).toEqual([]);
    // Other trains go on.
    ctx.engine.startPlan('t2');
    await ctx.advance(6000);
    expect(ctx.engine.state().trains.t2.place).toEqual(NORTH);
    expect(ctx.emergencies).toEqual([]);
  });
});

describe('a layout save while a leg moves', () => {
  it('a sensor removed mid-leg is no longer expected', async () => {
    const ctx = setup({ plan: true });
    ctx.engine.startPlan('t1');
    await ctx.advance(500);
    ctx.setLayout({ ...oval(), sensors: [] });
    expect(ctx.changedPasses).toEqual([{ at: 500, trainId: 't1', passes: [] }]);
    await ctx.advance(5000);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, lost: null, run: 'idle' });
    expect(ctx.reports).toEqual([]);
    expect(ctx.emergencies).toEqual([]);
  });

  it('a sensor drawn mid-leg on the route ahead anchors its hit', async () => {
    const ctx = setup({ plan: true, drawn: [] });
    ctx.engine.startPlan('t1');
    await ctx.advance(500);
    expect(ctx.started[0].passes).toEqual([]);
    ctx.setLayout(oval());
    expect(ctx.changedPasses).toEqual([
      { at: 500, trainId: 't1', passes: [{ sensorId: 's1', blockId: 'east', step: 1, at: 2000 }] },
    ]);
    await ctx.hit('s1', 2300);
    expect(ctx.emergencies).toEqual([]);
    await ctx.advance(3000);
    // Anchored: the stop moved from 4680 to 4980.
    expect(ctx.ended).toEqual([{ at: 4980, trainId: 't1' }]);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, lost: null });
    expect(ctx.reports).toEqual([]);
  });

  it('a sensor drawn mid-leg is checked for a miss', async () => {
    const ctx = setup({ plan: true, drawn: [] });
    ctx.engine.startPlan('t1');
    await ctx.advance(500);
    ctx.setLayout(oval());
    await ctx.advance(3001);
    expect(ctx.engine.state().trains.t1.lost).toEqual({ sensorId: 's1' });
    expect(ctx.reports).toEqual([LOST]);
  });

  it('a sensor drawn behind the train is not added', async () => {
    const ctx = setup({ plan: true, drawn: [] });
    ctx.engine.startPlan('t1');
    await ctx.advance(2500);
    ctx.setLayout(oval());
    expect(ctx.changedPasses).toEqual([]);
    await ctx.advance(5000);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, lost: null });
    expect(ctx.reports).toEqual([]);
  });

  it('a pass already anchored stays done, and a save that changes nothing tells nobody', async () => {
    const ctx = setup({
      plan: true,
      drawn: [{ x: 4, y: 1, sensorId: 's1' }, { x: 4, y: 3, sensorId: 's2' }],
      sensors: [gate, { id: 's2', name: 'Exit', deviceId: 'd-sensors', settings: { debounceMs: 2000 } }],
    });
    ctx.engine.startPlan('t1');
    await ctx.hit('s1', 1333);
    ctx.setLayout({ ...oval(), sensors: [{ x: 4, y: 1, sensorId: 's1' }, { x: 4, y: 3, sensorId: 's2' }] });
    expect(ctx.changedPasses).toEqual([]);
    // s2 moves to the stop cell: its old pass goes, the new one comes.
    ctx.setLayout({ ...oval(), sensors: [{ x: 4, y: 1, sensorId: 's1' }, { x: 2, y: 4, sensorId: 's2' }] });
    expect(ctx.changedPasses.at(-1)!.passes.map((p) => [p.sensorId, p.blockId])).toEqual([['s1', 'east'], ['s2', 'south']]);
    await ctx.advance(6000);
    expect(ctx.engine.state().trains.t1).toMatchObject({ place: SOUTH_STOP, lost: null });
    expect(ctx.reports).toEqual([]);
    expect(ctx.emergencies).toEqual([]);
  });
});
