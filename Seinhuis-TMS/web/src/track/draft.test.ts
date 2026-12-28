import { describe, expect, test } from 'vitest';
import { BLOCK_COLORS, cellAt, type Layout } from '../../../server/src/layout/geometry.ts';
import { apply, canRedo, canUndo, isDirty, newDraft, redo, undo, type Draft, type Edit, type Tool } from './draft.ts';

const empty: Layout = { version: 3, width: 24, height: 16, cells: [], blocks: [], lamps: [], signals: [], sensors: [] };
const straight: Tool = { kind: 'straight' };
const curve: Tool = { kind: 'curve' };
const left: Tool = { kind: 'switch', hand: 'left' };
const right: Tool = { kind: 'switch', hand: 'right' };

const tap = (tool: Tool, x = 1, y = 1): Edit => ({ type: 'tap', x, y, tool });
const run = (...edits: Edit[]): Draft => edits.reduce(apply, newDraft(empty));
const at = (d: Draft, x = 1, y = 1) => cellAt(d.layout, x, y);
const add = (id: string, name = id): Edit => ({ type: 'addBlock', id, name });
const toggle = (blockId: string, x = 1, y = 1): Edit => ({ type: 'toggleBlockCell', blockId, x, y });
const stop = (x = 1, y = 1): Edit => ({ type: 'tapStopPoint', x, y });
const block = (d: Draft, i = 0) => d.layout.blocks[i]!;

describe('tap', () => {
  test('places a symbol, then rotates it through all eight steps', () => {
    let d = run(tap(straight));
    expect(at(d)).toEqual({ x: 1, y: 1, kind: 'straight', rotation: 0 });
    for (const rotation of [1, 2, 3, 4, 5, 6, 7, 0]) {
      d = apply(d, tap(straight));
      expect(at(d)?.rotation).toBe(rotation);
    }
  });

  test('another hand replaces the switch and keeps rotation and link', () => {
    const d = run(tap(left), tap(left), { type: 'link', x: 1, y: 1, switchId: 's1' }, tap(right));
    expect(at(d)).toEqual({ x: 1, y: 1, kind: 'switch', hand: 'right', rotation: 1, switchId: 's1' });
  });

  test('another symbol drops the link', () => {
    const d = run(tap(left), { type: 'link', x: 1, y: 1, switchId: 's1' }, tap(curve));
    expect(at(d)).toEqual({ x: 1, y: 1, kind: 'curve', rotation: 0 });
  });

  test('a switch on a manual switch drops the manual position', () => {
    const manual: Layout = {
      ...empty,
      cells: [{ x: 1, y: 1, kind: 'manualSwitch', hand: 'left', rotation: 2, manualPosition: 'turn' }],
    };
    const d = apply(newDraft(manual), tap(left));
    expect(at(d)).toEqual({ x: 1, y: 1, kind: 'switch', hand: 'left', rotation: 2 });
  });

  test('outside the grid is refused', () => {
    expect(() => run(tap(straight, 24, 0))).toThrow();
    expect(() => run(tap(straight, -1, 0))).toThrow();
  });

  test('rotating turns the stop points along', () => {
    const d = run(tap(straight), add('a'), toggle('a'), stop(), tap(straight));
    expect(block(d).stopPoints).toEqual([{ x: 1, y: 1, toward: 3 }]);
  });

  test('replacing drops stop points toward a point the new symbol lacks', () => {
    const kept = run(tap(straight), add('a'), toggle('a'), stop(), stop(), tap(curve));
    expect(block(kept).stopPoints).toEqual([{ x: 1, y: 1, toward: 6 }]);
    const dropped = run(tap(straight), add('a'), toggle('a'), stop(), tap(curve));
    expect(block(dropped).stopPoints).toEqual([]);
  });
});

describe('mirror', () => {
  test('swaps the hand of a switch', () => {
    const d = run(tap(left), { type: 'mirror', x: 1, y: 1 });
    expect(at(d)?.hand).toBe('right');
    expect(at(apply(d, { type: 'mirror', x: 1, y: 1 }))?.hand).toBe('left');
  });

  test('is refused on a straight and on an empty cell', () => {
    expect(() => run(tap(straight), { type: 'mirror', x: 1, y: 1 })).toThrow();
    expect(() => run({ type: 'mirror', x: 1, y: 1 })).toThrow();
  });
});

describe('eraser', () => {
  test('removes the cell with its membership, stop points and link', () => {
    const d = run(
      tap(left), { type: 'link', x: 1, y: 1, switchId: 's1' }, add('a'), toggle('a'), stop(),
      tap('eraser'),
    );
    expect(d.layout.cells).toEqual([]);
    expect(block(d).cells).toEqual([]);
    expect(block(d).stopPoints).toEqual([]);
  });

  test('on an empty cell adds no undo step', () => {
    const d = newDraft(empty);
    expect(apply(d, tap('eraser'))).toBe(d);
    expect(canUndo(d)).toBe(false);
  });
});

describe('blocks', () => {
  test('addBlock picks the next colour and normal speed', () => {
    const edits = Array.from({ length: 13 }, (_, i) => add(`b${i}`));
    const d = run(...edits);
    expect(block(d, 0)).toEqual({
      id: 'b0', name: 'b0', color: BLOCK_COLORS[0], speedClass: 'normal', cells: [], stopPoints: [],
    });
    expect(block(d, 1).color).toBe(BLOCK_COLORS[1]);
    expect(block(d, 12).color).toBe(BLOCK_COLORS[0]);
  });

  test('names are trimmed and 1 to 40 characters', () => {
    expect(block(run(add('a', '  Yard  '))).name).toBe('Yard');
    expect(() => run(add('a', '   '))).toThrow();
    expect(() => run(add('a'), { type: 'updateBlock', id: 'a', name: 'x'.repeat(41) })).toThrow();
  });

  test('updateBlock changes only what is given', () => {
    const d = run(add('a'), { type: 'updateBlock', id: 'a', speedClass: 'slow', color: BLOCK_COLORS[5]! });
    expect(block(d)).toMatchObject({ name: 'a', speedClass: 'slow', color: BLOCK_COLORS[5] });
    expect(() => apply(d, { type: 'updateBlock', id: 'nope', name: 'x' })).toThrow();
  });

  test('toggleBlockCell adds, moves and removes a cell', () => {
    let d = run(tap(straight), add('a'), add('b'), toggle('a'), stop());
    expect(block(d, 0).cells).toEqual([{ x: 1, y: 1 }]);
    d = apply(d, toggle('b'));
    expect(block(d, 0).cells).toEqual([]);
    expect(block(d, 0).stopPoints).toEqual([]);
    expect(block(d, 1).cells).toEqual([{ x: 1, y: 1 }]);
    d = apply(d, toggle('b'));
    expect(block(d, 1).cells).toEqual([]);
  });

  test('toggleBlockCell is refused on an empty cell or unknown block', () => {
    expect(() => run(add('a'), toggle('a'))).toThrow();
    expect(() => run(tap(straight), toggle('a'))).toThrow();
  });

  test('deleteBlock removes the block and keeps the cells', () => {
    const d = run(tap(straight), add('a'), toggle('a'), stop(), { type: 'deleteBlock', id: 'a' });
    expect(d.layout.blocks).toEqual([]);
    expect(d.layout.cells).toHaveLength(1);
  });
});

describe('stop points', () => {
  const two = [tap(straight, 1, 1), tap(straight, 2, 1), tap(straight, 3, 1), add('a'),
    toggle('a', 1, 1), toggle('a', 2, 1), toggle('a', 3, 1)];

  test('a tap adds one toward the first point, then turns it and wraps', () => {
    let d = run(...two, stop());
    expect(block(d).stopPoints).toEqual([{ x: 1, y: 1, toward: 2 }]);
    d = apply(d, stop());
    expect(block(d).stopPoints).toEqual([{ x: 1, y: 1, toward: 6 }]);
    d = apply(d, stop());
    expect(block(d).stopPoints).toEqual([{ x: 1, y: 1, toward: 2 }]);
  });

  test('a third in a block is refused', () => {
    expect(() => run(...two, stop(1, 1), stop(2, 1), stop(3, 1))).toThrow();
  });

  test('outside any block it is refused', () => {
    expect(() => run(tap(straight), stop())).toThrow();
    expect(() => run(stop())).toThrow();
  });

  test('deleteStopPoint removes it, and is no step without one', () => {
    const d = run(...two, stop(), { type: 'deleteStopPoint', x: 1, y: 1 });
    expect(block(d).stopPoints).toEqual([]);
    expect(apply(d, { type: 'deleteStopPoint', x: 1, y: 1 })).toBe(d);
  });
});

describe('link', () => {
  const link = (x: number, switchId: string | null): Edit => ({ type: 'link', x, y: 1, switchId });

  test('moves a switch id from any other cell', () => {
    const d = run(tap(left, 1, 1), tap(right, 2, 1), link(1, 's1'), link(2, 's1'));
    expect(at(d, 1)).not.toHaveProperty('switchId');
    expect(at(d, 2)?.switchId).toBe('s1');
    expect(at(apply(d, link(2, null)), 2)).not.toHaveProperty('switchId');
  });

  test('is refused on anything but a switch', () => {
    expect(() => run(tap({ kind: 'manualSwitch', hand: 'left' }), link(1, 's1'))).toThrow();
    expect(() => run(link(1, 's1'))).toThrow();
  });
});

describe('resize', () => {
  const resize = (width: number, height: number): Edit => ({ type: 'resize', width, height });

  test('changes the grid size', () => {
    const d = run(resize(30, 20));
    expect([d.layout.width, d.layout.height]).toEqual([30, 20]);
  });

  test('is refused while a cell lies outside, or out of limits', () => {
    expect(() => run(tap(straight, 10, 1), resize(10, 16))).toThrow('cells outside the new size');
    expect(() => run(tap(straight, 1, 10), resize(24, 10))).toThrow('cells outside the new size');
    for (const size of [3, 65, 4.5]) {
      expect(() => run(resize(size, 16))).toThrow();
      expect(() => run(resize(24, size))).toThrow();
    }
  });
});

describe('history', () => {
  test('undo and redo restore the exact layouts, and a new edit drops the future', () => {
    const one = run(tap(straight));
    const both = apply(one, tap(curve, 2, 2));
    const back = undo(both);
    expect(back.layout).toBe(one.layout);
    expect(canRedo(back)).toBe(true);
    expect(redo(back).layout).toBe(both.layout);
    expect(undo(back).layout).toBe(empty);
    const branched = apply(back, tap(curve, 3, 3));
    expect(branched.future).toEqual([]);
    expect(canRedo(branched)).toBe(false);
  });

  test('undo and redo without history do nothing', () => {
    const d = newDraft(empty);
    expect(undo(d)).toBe(d);
    expect(redo(d)).toBe(d);
  });

  test('keeps 50 steps', () => {
    let d = newDraft(empty);
    for (let i = 0; i < 51; i++) d = apply(d, tap(straight));
    expect(d.past).toHaveLength(50);
  });

  test('a refused edit changes nothing, and the version is never touched', () => {
    const d = run(tap(straight));
    const before = structuredClone(d);
    expect(() => apply(d, { type: 'mirror', x: 1, y: 1 })).toThrow();
    expect(d).toEqual(before);
    expect(d.layout.version).toBe(3);
    expect(empty.cells).toEqual([]);
  });

  test('isDirty compares the content with the saved layout', () => {
    const d = newDraft(empty);
    expect(isDirty(d, empty)).toBe(false);
    const edited = apply(d, tap(straight));
    expect(isDirty(edited, empty)).toBe(true);
    expect(isDirty(undo(edited), empty)).toBe(false);
    // Key order and the version do not count: the server rebuilds the object and raises the version.
    const saved = { blocks: [], cells: [{ rotation: 0, kind: 'straight', y: 1, x: 1 }], height: 16, width: 24, version: 4, lamps: [], signals: [], sensors: [] } satisfies Layout;
    expect(isDirty(edited, saved)).toBe(false);
  });
});

describe('lamps and signals', () => {
  const lamp = (lightId: string | null, x = 1, y = 1): Edit => ({ type: 'lamp', x, y, lightId });
  const signal = (signalId: string | null, x = 1, y = 1, toward = 2): Edit => ({
    type: 'signal', x, y, signalId, toward: toward as 2,
  });
  const eraser = tap('eraser');

  test('places a lamp, also beside the track', () => {
    expect(run(lamp('l1')).layout.lamps).toEqual([{ x: 1, y: 1, lightId: 'l1' }]);
  });

  test('the same light elsewhere moves its lamp', () => {
    expect(run(lamp('l1'), lamp('l1', 3, 2)).layout.lamps).toEqual([{ x: 3, y: 2, lightId: 'l1' }]);
  });

  test('another light on the square replaces the lamp', () => {
    expect(run(lamp('l1'), lamp('l2')).layout.lamps).toEqual([{ x: 1, y: 1, lightId: 'l2' }]);
  });

  test('null removes the lamp of the square only', () => {
    expect(run(lamp('l1'), lamp('l2', 2, 2), lamp(null)).layout.lamps).toEqual([{ x: 2, y: 2, lightId: 'l2' }]);
  });

  test('refuses a lamp outside the grid', () => {
    expect(() => run(lamp('l1', 24, 0))).toThrow('outside the grid');
  });

  test('a signal needs track', () => {
    expect(() => run(signal('g1'))).toThrow('no track there');
  });

  test('refuses a signal outside the grid', () => {
    expect(() => run(signal('g1', 24, 0))).toThrow('outside the grid');
  });

  test('places, moves, replaces and removes signals', () => {
    const track = [tap(straight), tap(straight, 2, 1)];
    expect(run(...track, signal('g1'), signal('g1', 2, 1, 6)).layout.signals).toEqual([
      { x: 2, y: 1, signalId: 'g1', toward: 6 },
    ]);
    expect(run(...track, signal('g1'), signal('g2', 1, 1, 6)).layout.signals).toEqual([
      { x: 1, y: 1, signalId: 'g2', toward: 6 },
    ]);
    expect(run(...track, signal('g1'), signal(null)).layout.signals).toEqual([]);
  });

  test('the eraser removes the cell, its lamp and its signal', () => {
    const d = run(tap(straight), lamp('l1'), signal('g1'), lamp('l2', 3, 3), eraser);
    expect(d.layout.cells).toEqual([]);
    expect(d.layout.lamps).toEqual([{ x: 3, y: 3, lightId: 'l2' }]);
    expect(d.layout.signals).toEqual([]);
  });

  test('the eraser removes a lamp beside the track', () => {
    expect(run(lamp('l1'), eraser).layout.lamps).toEqual([]);
  });

  test('refuses to shrink the grid past a lamp or signal', () => {
    const size: Edit = { type: 'resize', width: 8, height: 8 };
    expect(() => run(lamp('l1', 8, 0), size)).toThrow('cells outside the new size');
    expect(() => run(lamp('l1', 0, 8), size)).toThrow('cells outside the new size');
    const far: Layout = { ...empty, signals: [{ x: 9, y: 0, signalId: 'g1', toward: 2 }] };
    expect(() => apply(newDraft(far), size)).toThrow('cells outside the new size');
  });

  test('undoes and redoes', () => {
    let d = run(tap(straight), lamp('l1'), signal('g1'));
    d = undo(undo(d));
    expect(d.layout.lamps).toEqual([]);
    expect(d.layout.signals).toEqual([]);
    d = redo(redo(d));
    expect(d.layout.lamps).toHaveLength(1);
    expect(d.layout.signals).toHaveLength(1);
  });
});

describe('sensors', () => {
  const sensor = (sensorId: string | null, x = 1, y = 1): Edit => ({ type: 'sensor', x, y, sensorId });
  const track = [tap(straight, 1, 1), tap(curve, 2, 1), add('a'), toggle('a', 1, 1), toggle('a', 2, 1)];
  const one = [{ x: 1, y: 1, sensorId: 'a' }];
  const placed = () => run(...track, sensor('a'));

  /** The edit drops the sensor of (1,1), and undo brings it back. */
  const drops = (edit: Edit) => {
    const before = placed();
    const after = apply(before, edit);
    expect(after.layout.sensors).toEqual([]);
    expect(undo(after).layout.sensors).toEqual(one);
  };

  test('places, moves and removes a sensor', () => {
    expect(placed().layout.sensors).toEqual(one);
    expect(run(...track, sensor('a'), sensor('a', 2, 1)).layout.sensors).toEqual([{ x: 2, y: 1, sensorId: 'a' }]);
    expect(run(...track, sensor('a'), sensor('b')).layout.sensors).toEqual([{ x: 1, y: 1, sensorId: 'b' }]);
    expect(run(...track, sensor('a'), sensor('b', 2, 1), sensor(null)).layout.sensors).toEqual([
      { x: 2, y: 1, sensorId: 'b' },
    ]);
  });

  test('is refused off plain track in a block', () => {
    expect(() => run(tap(left), add('a'), toggle('a'), sensor('a'))).toThrow('not plain track');
    expect(() => run(sensor('a'))).toThrow('empty cell');
    expect(() => run(tap(straight), sensor('a'))).toThrow('not in a block');
  });

  test('erasing the cell drops its sensor', () => drops(tap('eraser')));
  test('another symbol on the cell drops its sensor', () => drops(tap(left)));
  test('taking the cell out of its block drops its sensor', () => drops(toggle('a')));
  test('deleting the block drops its sensor', () => drops({ type: 'deleteBlock', id: 'a' }));

  test('plain track that stays in a block keeps its sensor', () => {
    for (const edit of [tap(straight), tap(curve), add('b'), { type: 'resize', width: 8, height: 8 } as Edit]) {
      expect(apply(placed(), edit).layout.sensors).toEqual(one);
    }
    expect(apply(apply(placed(), add('b')), toggle('b')).layout.sensors).toEqual(one);
  });

  test('a resize that would cut off the cell of a sensor is refused', () => {
    const d = run(tap(straight, 9, 1), add('a'), toggle('a', 9, 1), sensor('a', 9, 1));
    expect(() => apply(d, { type: 'resize', width: 8, height: 8 })).toThrow('cells outside the new size');
    expect(d.layout.sensors).toEqual([{ x: 9, y: 1, sensorId: 'a' }]);
  });
});
