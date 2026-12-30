import { describe, expect, it } from 'vitest';
import type { Timing } from '../drivers/types.ts';
import { paths, type Block, type Cell, type Hand, type Layout, type Point, type SpeedClass } from '../layout/geometry.ts';
import { estimateTimings, timingCells } from './estimate.ts';
import { findRoute, placeKey, portKey, type Place, type Route } from './graph.ts';
import { passTimes, pathThrough, pickTrain, scaleTimings, shareOf, windowMs } from './sensors.ts';
import { schedule, type Schedule } from './timing.ts';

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

/** An oval of twelve cells, clockwise: north, east, south, west. */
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

/** A loop with a passing siding between switches w1 at (2,1) and w2 at (6,1). */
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

/** A figure of eight: block X is the right loop with the crossing at (5,6), block Y the left loop. */
function figureEight(): Layout {
  const x: Array<[number, number, Point, Point]> = [
    [5, 5, 0, 4], [5, 4, 0, 4], [5, 3, 4, 1], [6, 2, 5, 2], [7, 2, 6, 3],
    [8, 3, 7, 4], [8, 4, 0, 4], [8, 5, 0, 5], [7, 6, 1, 6], [6, 6, 2, 6],
  ];
  const y: Array<[number, number, Point, Point]> = [
    [4, 6, 2, 6], [3, 6, 2, 5], [2, 7, 1, 4], [2, 8, 0, 3], [3, 9, 7, 2], [4, 9, 6, 1], [5, 8, 5, 0], [5, 7, 0, 4],
  ];
  return layoutOf(
    [{ x: 5, y: 6, kind: 'crossing', rotation: 0 }, ...pieces([...x, ...y])],
    [
      block('X', 'X', 'normal', [[5, 6], ...x.map(([cx, cy]): [number, number] => [cx, cy])], [[8, 4, 4]]),
      block('Y', 'Y', 'normal', y.map(([cx, cy]): [number, number] => [cx, cy]), [[2, 8, 3]]),
    ],
  );
}

const place = (blockId: string, x: number, y: number, toward: Point): Place => ({ blockId, x, y, toward });
const NORTH = place('north', 2, 0, 2);
const HOME = place('home', 4, 4, 6);

function routeOf(layout: Layout, from: Place, to: string): Route {
  const route = findRoute(layout, from, to);
  if ('error' in route) throw new Error(route.error);
  return route;
}

/** 1000 ms to leave, 2000 ms per block, 1500 ms to stop. */
function scheduleOf(layout: Layout, route: Route, from: Place): Schedule {
  const timings = route.steps.map(({ blockId, wayIn, wayOut }, i): Timing => {
    if (i === 0) return { blockId, kind: 'start', from: placeKey(from), to: portKey(wayOut!), ms: 1000 };
    if (wayOut) return { blockId, kind: 'block', from: portKey(wayIn!), to: portKey(wayOut), ms: 2000 };
    return { blockId, kind: 'stop', from: portKey(wayIn!), to: null, ms: 1500 };
  });
  const result = schedule(layout, route, from, null, timings, { fast: 80, normal: 60, slow: 40, crawl: 25 });
  if ('error' in result) throw new Error(result.error);
  return result;
}

describe('shareOf', () => {
  it('counts a stop point cell half', () => {
    expect(shareOf('start', 1, 3)).toBeCloseTo(0.4);
    expect(shareOf('start', 2, 3)).toBeCloseTo(0.8);
    expect(shareOf('middle', 0, 3)).toBeCloseTo(1 / 6);
    expect(shareOf('middle', 1, 3)).toBeCloseTo(0.5);
    expect(shareOf('middle', 2, 3)).toBeCloseTo(5 / 6);
    expect(shareOf('target', 0, 2)).toBeCloseTo(1 / 3);
    expect(shareOf('target', 1, 2)).toBeCloseTo(1);
  });
});

describe('pathThrough', () => {
  it('walks the cells of each step in travel order, through the switch as the route sets it', () => {
    const layout = siding();
    const route = routeOf(layout, HOME, 'siding');
    expect(pathThrough(layout, route, 0, HOME)).toEqual([
      { x: 4, y: 4 }, { x: 3, y: 4 }, { x: 2, y: 4 }, { x: 1, y: 4 },
      { x: 0, y: 3 }, { x: 0, y: 2 }, { x: 1, y: 1 }, { x: 2, y: 1 },
    ]);
    expect(pathThrough(layout, route, 1, HOME)).toEqual([{ x: 3, y: 2 }, { x: 4, y: 2 }]);
  });

  it('walks a middle step from its way in to its way out', () => {
    const layout = oval();
    const route = routeOf(layout, NORTH, 'south');
    expect(pathThrough(layout, route, 1, NORTH)).toEqual([{ x: 4, y: 1 }, { x: 4, y: 2 }, { x: 4, y: 3 }]);
  });
});

describe('passTimes over a crossing', () => {
  it('walks a step that passes its way out cell twice up to the second pass', () => {
    const base = figureEight();
    const layout: Layout = { ...base, sensors: [{ x: 8, y: 4, sensorId: 'sX' }, { x: 5, y: 8, sensorId: 'sY' }] };
    const from = place('Y', 2, 8, 3);
    const route = routeOf(layout, from, 'Y');
    expect(route.steps.map((s) => s.blockId)).toEqual(['Y', 'X', 'Y']);
    const cells = pathThrough(layout, route, 1, from);
    expect(cells).toHaveLength(12);
    expect(cells[0]).toEqual({ x: 5, y: 6 });
    expect(cells[11]).toEqual({ x: 5, y: 6 });

    const speeds = { fast: 80, normal: 60, slow: 40, crawl: 25 };
    const sched = schedule(layout, route, from, null, estimateTimings(layout, speeds, 1), speeds);
    if ('error' in sched) throw new Error(sched.error);
    const passes = passTimes(layout, route, from, sched);
    expect(passes.map((p) => p.sensorId)).toEqual(['sY', 'sX']);
    // At 0.6 cells per second every cell takes 1000 / 0.6 ms; sX is the eighth cell of X.
    const cell = 1000 / 0.6;
    const sX = passes.find((p) => p.sensorId === 'sX')!;
    expect(sX.at).toBeCloseTo(sched.entries[1].enterAt + 7.5 * cell, 0);
  });
});

describe('passTimes', () => {
  const layout = oval();
  const route = routeOf(layout, NORTH, 'south');
  const sched = scheduleOf(layout, route, NORTH);
  const withSensors = (cells: Array<[number, number]>): Layout =>
    ({ ...layout, sensors: cells.map(([x, y], i) => ({ x, y, sensorId: `s${i}` })) });

  it('uses the schedule the brief describes', () => {
    expect(sched.entries.map((e) => e.enterAt)).toEqual([0, 1000, 3000]);
    expect(sched.stopAt).toBe(4500);
  });

  it('works out when the train passes each sensor, sorted by time', () => {
    const cells: Array<[number, number]> = [[3, 0], [4, 1], [4, 2], [4, 3], [3, 4], [2, 4]];
    const passes = passTimes(withSensors(cells), route, NORTH, sched);
    expect(passes.map((p) => p.sensorId)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5']);
    expect(passes.map((p) => p.blockId)).toEqual(['north', 'east', 'east', 'east', 'south', 'south']);
    expect(passes.map((p) => p.step)).toEqual([0, 1, 1, 1, 2, 2]);
    const expected = [666.67, 1333.33, 2000, 2666.67, 3500, 4500];
    passes.forEach((p, i) => expect(p.at).toBeCloseTo(expected[i], 1));
  });

  it('leaves out a sensor in the start cell and one past the stop', () => {
    const passes = passTimes(withSensors([[2, 0], [1, 4], [4, 2]]), route, NORTH, sched);
    expect(passes.map((p) => p.sensorId)).toEqual(['s2']);
  });
});

describe('windowMs', () => {
  it('is at least 1500 ms, else a quarter of the time since the last anchor', () => {
    expect(windowMs(2000, 0)).toBe(1500);
    expect(windowMs(10000, 0)).toBe(2500);
  });
});

describe('pickTrain', () => {
  it('takes the train with the closest pass time', () => {
    const candidates = [
      { trainId: 't1', passAt: 2000, lastAnchorAt: 0 },
      { trainId: 't2', passAt: 2600, lastAnchorAt: 0 },
    ];
    expect(pickTrain(candidates, 2400)).toBe('t2');
  });

  it('takes none outside the window', () => {
    expect(pickTrain([{ trainId: 't1', passAt: 2000, lastAnchorAt: 0 }], 2000 - 1501)).toBeNull();
  });

  it('gives a tie to the first', () => {
    const candidates = [
      { trainId: 't1', passAt: 2000, lastAnchorAt: 0 },
      { trainId: 't2', passAt: 2400, lastAnchorAt: 0 },
    ];
    expect(pickTrain(candidates, 2200)).toBe('t1');
  });
});

describe('scaleTimings', () => {
  const timings: Timing[] = [
    { blockId: 'east', kind: 'block', from: '4,1,7', to: '4,3,5', ms: 2000, estimated: true },
    { blockId: 'east', kind: 'stop', from: '4,1,7', to: null, ms: 1500 },
    { blockId: 'north', kind: 'block', from: '1,0,5', to: '3,0,3', ms: 1000 },
  ];

  it('scales the block times of the given blocks and marks them measured', () => {
    const scaled = scaleTimings(timings, ['east'], 1.2);
    expect(scaled[0]).toEqual({ blockId: 'east', kind: 'block', from: '4,1,7', to: '4,3,5', ms: 2400 });
    expect(scaled[0]).not.toHaveProperty('estimated');
    expect(scaled[1]).toEqual(timings[1]);
    expect(scaled[2]).toEqual(timings[2]);
  });

  it('changes nothing for a ratio that is not a positive number', () => {
    for (const ratio of [0, -1, NaN, Infinity]) expect(scaleTimings(timings, ['east'], ratio)).toEqual(timings);
  });

  it('never goes below 1 ms', () => {
    expect(scaleTimings(timings, ['east'], 0.0001)[0].ms).toBe(1);
  });
});

describe('timingCells', () => {
  const at = (layout: Layout, blockId: string, kind: Timing['kind'], from: string, to: string | null) =>
    timingCells(layout, { blockId, kind, from, to }).map(({ x, y }) => `${x},${y}`);

  it('gives the cells of each kind of time, in travel order', () => {
    // North is entered at 1,0 and has its stop point at 2,0.
    expect(at(oval(), 'north', 'block', '1,0,5', '3,0,3')).toEqual(['1,0', '2,0', '3,0']);
    expect(at(oval(), 'north', 'stop', '1,0,5', null)).toEqual(['1,0', '2,0']);
    expect(at(oval(), 'north', 'start', '2,0,2', '3,0,3')).toEqual(['2,0', '3,0']);
  });

  it('only goes the way of the time at a switch', () => {
    const cells = at(siding(), 'home', 'block', '6,4,2', '2,1,3');
    expect(cells[0]).toBe('6,4');
    expect(cells.at(-1)).toBe('2,1');
    expect(cells).toHaveLength(10);
  });

  it('gives the squares it names when the drawing has no such way any more', () => {
    expect(at(oval(), 'north', 'block', '1,0,5', '1,0,2')).toEqual(['1,0']);
    expect(at(oval(), 'north', 'block', '9,9,0', '3,0,3')).toEqual(['9,9', '3,0']);
    expect(at(oval(), 'gone', 'stop', '1,0,5', null)).toEqual(['1,0']);
  });
});
