import { describe, expect, test } from 'vitest';
import {
  BLOCK_COLORS,
  GRID_DEFAULT,
  GRID_MAX,
  GRID_MIN,
  SPEED_CLASSES,
  SYMBOL_KINDS,
  cellAt,
  cellLabel,
  neighbour,
  openEnds,
  opposite,
  paths,
  points,
  usedBounds,
  type Cell,
  type Point,
} from './geometry.ts';

const straight = { from: 6, to: 2 };
const layout = (...cells: Cell[]) => ({ width: 8, height: 8, cells });
const cell = (x: number, y: number, rotation: Point = 0): Cell => ({ x, y, kind: 'straight', rotation });

describe('cellLabel', () => {
  test('counts cells from 1, as a person does', () => {
    expect(cellLabel({ x: 0, y: 0 })).toBe('1, 1');
    expect(cellLabel({ x: 2, y: 4 })).toBe('3, 5');
  });
});

describe('paths', () => {
  test('at rotation 0 follows the symbol table', () => {
    expect(paths({ kind: 'straight', rotation: 0 })).toEqual([{ ...straight, role: null }]);
    expect(paths({ kind: 'curve', rotation: 0 })).toEqual([{ from: 6, to: 1, role: null }]);
    for (const kind of ['switch', 'manualSwitch'] as const) {
      expect(paths({ kind, rotation: 0, hand: 'right' })).toEqual([
        { ...straight, role: 'straight' },
        { from: 6, to: 3, role: 'turn' },
      ]);
      expect(paths({ kind, rotation: 0, hand: 'left' })).toEqual([
        { ...straight, role: 'straight' },
        { from: 6, to: 1, role: 'turn' },
      ]);
    }
    expect(paths({ kind: 'crossing', rotation: 0 })).toEqual([
      { ...straight, role: null },
      { from: 0, to: 4, role: null },
    ]);
    expect(paths({ kind: 'crossingDiagonal', rotation: 0 })).toEqual([
      { ...straight, role: null },
      { from: 7, to: 3, role: null },
    ]);
    expect(paths({ kind: 'buffer', rotation: 0 })).toEqual([]);
  });

  test('rotation adds to every point, modulo 8', () => {
    expect(paths({ kind: 'straight', rotation: 1 })).toEqual([{ from: 7, to: 3, role: null }]);
    expect(paths({ kind: 'switch', rotation: 2, hand: 'right' })).toEqual([
      { from: 0, to: 4, role: 'straight' },
      { from: 0, to: 5, role: 'turn' },
    ]);
  });
});

describe('points', () => {
  test('lists every point a cell uses, ascending', () => {
    expect(points({ kind: 'buffer', rotation: 0 })).toEqual([6]);
    expect(points({ kind: 'buffer', rotation: 3 })).toEqual([1]);
    expect(points({ kind: 'straight', rotation: 0 })).toEqual([2, 6]);
    expect(points({ kind: 'switch', rotation: 0, hand: 'right' })).toEqual([2, 3, 6]);
  });
});

test('opposite and neighbour', () => {
  expect(opposite(1)).toBe(5);
  expect(neighbour(3, 3, 1)).toEqual({ x: 4, y: 2 });
  expect(neighbour(3, 3, 6)).toEqual({ x: 2, y: 3 });
});

describe('openEnds', () => {
  test('joins straights side by side', () => {
    expect(openEnds(layout(cell(0, 0), cell(1, 0)))).toEqual([
      { x: 0, y: 0, point: 6 },
      { x: 1, y: 0, point: 2 },
    ]);
  });

  test('joins diagonal neighbours through corner points', () => {
    expect(openEnds(layout(cell(0, 1, 3), cell(1, 0, 3)))).toEqual([
      { x: 0, y: 1, point: 5 },
      { x: 1, y: 0, point: 1 },
    ]);
  });

  test('does not join a cell without the matching point', () => {
    expect(openEnds(layout(cell(0, 0), cell(1, 0, 2)))).toHaveLength(4);
  });

  test('counts a point out of the grid as open', () => {
    const edge = { width: 4, height: 4, cells: [cell(3, 0), cell(4, 0)] };
    expect(openEnds(edge)).toContainEqual({ x: 3, y: 0, point: 2 });
  });
});

test('usedBounds', () => {
  expect(usedBounds({ cells: [] })).toBeNull();
  expect(usedBounds({ cells: [cell(2, 3), cell(5, 1)] })).toEqual({ minX: 2, minY: 1, maxX: 5, maxY: 3 });
});

test('cellAt', () => {
  const at = cell(2, 3);
  expect(cellAt({ cells: [at] }, 2, 3)).toBe(at);
  expect(cellAt({ cells: [at] }, 3, 2)).toBeUndefined();
});

test('constants', () => {
  expect(SYMBOL_KINDS).toEqual([
    'straight', 'curve', 'switch', 'manualSwitch', 'crossing', 'crossingDiagonal', 'buffer',
  ]);
  expect(SPEED_CLASSES).toEqual(['fast', 'normal', 'slow', 'crawl']);
  expect([GRID_MIN, GRID_MAX, GRID_DEFAULT]).toEqual([4, 64, { width: 24, height: 16 }]);
  expect(BLOCK_COLORS).toHaveLength(12);
  expect(new Set(BLOCK_COLORS).size).toBe(12);
  for (const color of BLOCK_COLORS) expect(color).toMatch(/^#[0-9a-f]{6}$/);
});
