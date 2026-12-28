import { describe, expect, it } from 'vitest';
import type { ClassSpeeds, Timing } from '../drivers/types.ts';
import {
  DEFAULT_CLASS_SPEEDS, paths, type Block, type Cell, type Hand, type Layout, type Point, type SpeedClass,
} from '../layout/geometry.ts';
import { estimateTimings } from './estimate.ts';
import { findRoute, type Place } from './graph.ts';
import { schedule } from './timing.ts';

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
  id: string, speedClass: SpeedClass, cells: Array<[number, number]>, stops: Array<[number, number, Point]>,
): Block {
  return {
    id, name: id, color: '#e6194b', speedClass,
    cells: cells.map(([x, y]) => ({ x, y })),
    stopPoints: stops.map(([x, y, toward]) => ({ x, y, toward })),
  };
}

const layoutOf = (cells: Cell[], blocks: Block[]): Layout =>
  ({ version: 1, width: 16, height: 16, cells, blocks, lamps: [], signals: [], sensors: [] });

/** The oval of the engine tests: north (slow), east (fast), south (crawl), west (normal). */
function oval(): Layout {
  return layoutOf(
    pieces([
      [1, 0, 5, 2], [2, 0, 6, 2], [3, 0, 6, 3],
      [4, 1, 7, 4], [4, 2, 0, 4], [4, 3, 0, 5],
      [3, 4, 1, 6], [2, 4, 2, 6], [1, 4, 2, 7],
      [0, 3, 3, 0], [0, 2, 4, 0], [0, 1, 4, 1],
    ]),
    [
      block('north', 'slow', [[1, 0], [2, 0], [3, 0]], [[2, 0, 2]]),
      block('east', 'fast', [[4, 1], [4, 2], [4, 3]], [[4, 2, 4]]),
      block('south', 'crawl', [[3, 4], [2, 4], [1, 4]], [[2, 4, 6]]),
      block('west', 'normal', [[0, 3], [0, 2], [0, 1]], [[0, 2, 0]]),
    ],
  );
}

/** The siding layout of the engine tests: a loop with a passing siding between w1 and w2. */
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
      block('home', 'normal',
        [[6, 4], [5, 4], [4, 4], [3, 4], [2, 4], [1, 4], [0, 3], [0, 2], [1, 1], [2, 1]], [[4, 4, 6]]),
      block('main', 'normal', [[3, 1], [4, 1], [5, 1]], [[4, 1, 2]]),
      block('siding', 'normal', [[3, 2], [4, 2], [5, 2]], [[4, 2, 2]]),
      block('east', 'normal', [[6, 1], [7, 1], [8, 2], [8, 3], [7, 4]], [[8, 2, 4]]),
    ],
  );
}

/** A straight line of six cells: a, then b of four cells with a stop point each way, then c. Each end stops facing out. */
function line(): Layout {
  return layoutOf(
    pieces([[0, 0, 6, 2], [1, 0, 6, 2], [2, 0, 6, 2], [3, 0, 6, 2], [4, 0, 6, 2], [5, 0, 6, 2]]),
    [
      block('a', 'normal', [[0, 0]], [[0, 0, 6]]),
      block('b', 'normal', [[1, 0], [2, 0], [3, 0], [4, 0]], [[2, 0, 2], [3, 0, 6]]),
      block('c', 'normal', [[5, 0]], [[5, 0, 2]]),
    ],
  );
}

const HALF: ClassSpeeds = { fast: 50, normal: 50, slow: 50, crawl: 50 };
const key = (t: Timing): string => `${t.blockId}|${t.kind}|${t.from}|${t.to}`;
const find = (timings: Timing[], blockId: string, kind: Timing['kind'], from: string, to: string | null) =>
  timings.find((t) => t.blockId === blockId && t.kind === kind && t.from === from && t.to === to);

describe('estimateTimings', () => {
  for (const [name, layout] of [['oval', oval()], ['siding', siding()], ['line', line()]] as const) {
    it(`gives every key once on the ${name} layout`, () => {
      const timings = estimateTimings(layout, DEFAULT_CLASS_SPEEDS, 2);
      expect(timings.length).toBeGreaterThan(0);
      expect(new Set(timings.map(key)).size).toBe(timings.length);
    });

    it(`has every time a route between stop points needs on the ${name} layout`, () => {
      const timings = estimateTimings(layout, DEFAULT_CLASS_SPEEDS, 2);
      let routes = 0;
      for (const from of layout.blocks) {
        for (const stop of from.stopPoints) {
          const place: Place = { blockId: from.id, ...stop };
          for (const to of layout.blocks) {
            const route = findRoute(layout, place, to.id);
            if ('error' in route) continue;
            routes++;
            const timed = schedule(layout, route, place, null, timings, DEFAULT_CLASS_SPEEDS);
            expect(timed, `${from.id} ${stop.x},${stop.y} to ${to.id}`).not.toHaveProperty('error');
          }
        }
      }
      expect(routes).toBeGreaterThan(0);
    });

    it(`gives whole times of at least 1 ms on the ${name} layout`, () => {
      for (const cps of [0.1, 2, 20]) {
        for (const t of estimateTimings(layout, DEFAULT_CLASS_SPEEDS, cps)) {
          expect(Number.isInteger(t.ms)).toBe(true);
          expect(t.ms).toBeGreaterThanOrEqual(1);
        }
      }
    });
  }

  it('marks every time as estimated', () => {
    const timings = estimateTimings(oval(), DEFAULT_CLASS_SPEEDS, 2);
    expect(timings.length).toBeGreaterThan(0);
    for (const t of timings) expect(t.estimated).toBe(true);
  });

  it('times a block of 4 cells at speed 50 and 2 cells per second at 4000 ms', () => {
    const timings = estimateTimings(line(), HALF, 2);
    expect(find(timings, 'b', 'block', '1,0,6', '4,0,2')?.ms).toBe(4000);
    expect(find(timings, 'b', 'block', '4,0,2', '1,0,6')?.ms).toBe(4000);
  });

  it("counts the stop point's cell as half for a stop and a start", () => {
    const timings = estimateTimings(line(), HALF, 2);
    // In at 1,0, stop at 2,0: one cell and a half.
    expect(find(timings, 'b', 'stop', '1,0,6', null)?.ms).toBe(1500);
    // From the stop at 2,0 facing east: half its cell and two more.
    expect(find(timings, 'b', 'start', '2,0,2', '4,0,2')?.ms).toBe(2500);
    // The other way: in at 4,0, stop at 3,0 facing west.
    expect(find(timings, 'b', 'stop', '4,0,2', null)?.ms).toBe(1500);
    expect(find(timings, 'b', 'start', '3,0,6', '1,0,6')?.ms).toBe(2500);
  });

  it('only stops and starts facing the stop point', () => {
    const timings = estimateTimings(line(), HALF, 2);
    expect(find(timings, 'b', 'start', '2,0,2', '1,0,6')).toBeUndefined();
    expect(find(timings, 'b', 'start', '2,0,6', '1,0,6')).toBeUndefined();
    expect(timings.filter((t) => t.blockId === 'b' && t.kind === 'stop')).toHaveLength(2);
    expect(timings.filter((t) => t.blockId === 'b' && t.kind === 'start')).toHaveLength(2);
  });

  it('uses the class speed of the block and the cells per second', () => {
    const timings = estimateTimings(oval(), DEFAULT_CLASS_SPEEDS, 4);
    // North is slow (40): three cells at 4 × 40% cells per second.
    expect(find(timings, 'north', 'block', '1,0,5', '3,0,3')?.ms).toBe(1875);
    // East is fast (80).
    expect(find(timings, 'east', 'block', '4,1,7', '4,3,5')?.ms).toBe(938);
  });

  it('gives one block time per switch position for a switch inside a block', () => {
    const timings = estimateTimings(siding(), HALF, 2);
    // Into home from east, out at w1 straight to main or turned to the siding: ten cells each.
    expect(find(timings, 'home', 'block', '6,4,2', '2,1,2')?.ms).toBe(10000);
    expect(find(timings, 'home', 'block', '6,4,2', '2,1,3')?.ms).toBe(10000);
    expect(find(timings, 'home', 'block', '2,1,2', '6,4,2')?.ms).toBe(10000);
    expect(find(timings, 'home', 'block', '2,1,3', '6,4,2')?.ms).toBe(10000);
    // East holds w2: in from main and from the siding.
    expect(find(timings, 'east', 'block', '6,1,6', '7,4,6')?.ms).toBe(5000);
    expect(find(timings, 'east', 'block', '6,1,5', '7,4,6')?.ms).toBe(5000);
  });

  it('gives nothing for a layout without blocks', () => {
    expect(estimateTimings(layoutOf(oval().cells, []), DEFAULT_CLASS_SPEEDS, 2)).toEqual([]);
  });
});
