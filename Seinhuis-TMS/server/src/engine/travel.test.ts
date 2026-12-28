import { describe, expect, it } from 'vitest';
import type { Layout } from '../layout/geometry.ts';
import type { Route } from './graph.ts';
import type { Schedule } from './timing.ts';
import { travelAt, travelPath, type TravelCell } from './travel.ts';

/** Four cells to the right: two in a, two in b; the stop point is in the last one. */
const layout: Layout = {
  version: 1, width: 8, height: 8,
  cells: [0, 1, 2, 3].map((x) => ({ x, y: 0, kind: 'straight', rotation: 0 })),
  blocks: [], lamps: [], signals: [], sensors: [],
};
const from = { blockId: 'a', x: 0, y: 0, toward: 2 as const };
const route: Route = {
  steps: [
    { blockId: 'a', wayIn: null, wayOut: { x: 1, y: 0, point: 2 } },
    { blockId: 'b', wayIn: { x: 2, y: 0, point: 6 }, wayOut: null },
  ],
  switches: [],
  end: { blockId: 'b', x: 3, y: 0, toward: 2 },
};
const times: Schedule = {
  entries: [
    { blockId: 'a', enterAt: 0, leaveAt: 300, speed: 60 },
    { blockId: 'b', enterAt: 300, leaveAt: null, speed: 60 },
  ],
  brakeAt: 700, stopAt: 900, haltAt: 1000,
};

describe('travelPath', () => {
  it('says when the train leaves each cell; the first and last count half', () => {
    expect(travelPath(layout, route, from, times)).toEqual([
      { x: 0, y: 0, until: 100 }, { x: 1, y: 0, until: 300 },
      { x: 2, y: 0, until: 700 }, { x: 3, y: 0, until: 900 },
    ]);
  });
});

describe('travelAt', () => {
  const path = travelPath(layout, route, from, times);

  it('goes from the middle of the first cell to the middle of the last', () => {
    expect(travelAt(path, 0)).toEqual({ x: 0.5, y: 0.5, angle: 90 });
    expect(travelAt(path, 100)).toEqual({ x: 1, y: 0.5, angle: 90 });
    expect(travelAt(path, 200)).toEqual({ x: 1.5, y: 0.5, angle: 90 });
    expect(travelAt(path, 900)).toEqual({ x: 3.5, y: 0.5, angle: 90 });
  });

  it('stays at the ends before departure and after the last time', () => {
    expect(travelAt(path, -50)).toEqual(travelAt(path, 0));
    expect(travelAt(path, 5000)).toEqual(travelAt(path, 900));
  });

  it('follows a curve as it is drawn, turning with it', () => {
    // In from the left, out through the corner at the top right.
    const curve: TravelCell[] = [{ x: 0, y: 1, until: 100 }, { x: 1, y: 1, until: 300 }, { x: 2, y: 0, until: 400 }];
    const middle = travelAt(curve, 200)!;
    expect(middle.x).toBeCloseTo(1.5);
    // Halfway the quadratic curve of the drawing, not the middle of the cell.
    expect(middle.y).toBeCloseTo(1.375);
    expect(middle.angle).toBeCloseTo(63.43, 1);
    expect(travelAt(curve, 300)).toMatchObject({ x: 2, y: 1 });
    expect(travelAt(curve, 300)!.angle).toBeCloseTo(45);
  });

  it('is null without a way to go', () => {
    expect(travelAt([], 0)).toBeNull();
    expect(travelAt([{ x: 0, y: 0, until: 100 }], 0)).toBeNull();
  });
});
