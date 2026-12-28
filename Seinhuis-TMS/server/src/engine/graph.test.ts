import { describe, expect, it } from 'vitest';
import {
  paths, type Block, type Cell, type Hand, type Layout, type Point, type StopPoint,
} from '../layout/geometry.ts';
import {
  blockOf, findRoute, nextBlock, placeKey, portKey, reversed, type Place, type Route,
} from './graph.ts';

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

function block(id: string, cells: Array<[number, number]>, stops: Array<[number, number, Point]> = []): Block {
  return {
    id,
    // Unlike the id, as in a real layout: errors must show the name.
    name: id[0].toUpperCase() + id.slice(1),
    color: '#e6194b',
    speedClass: 'normal',
    cells: cells.map(([x, y]) => ({ x, y })),
    stopPoints: stops.map(([x, y, toward]): StopPoint => ({ x, y, toward })),
  };
}

const layout = (cells: Cell[], blocks: Block[]): Layout =>
  ({ version: 1, width: 16, height: 16, cells, blocks, lamps: [], signals: [], sensors: [] });

const place = (blockId: string, x: number, y: number, toward: Point): Place => ({ blockId, x, y, toward });

function route(result: Route | { error: string }): Route {
  if ('error' in result) throw new Error(result.error);
  return result;
}

const port = (x: number, y: number, point: Point) => ({ x, y, point });

/** An oval of twelve cells, clockwise: north, east, south, west. */
function oval(): Layout {
  return layout(
    pieces([
      [1, 0, 5, 2], [2, 0, 6, 2], [3, 0, 6, 3],
      [4, 1, 7, 4], [4, 2, 0, 4], [4, 3, 0, 5],
      [3, 4, 1, 6], [2, 4, 2, 6], [1, 4, 2, 7],
      [0, 3, 3, 0], [0, 2, 4, 0], [0, 1, 4, 1],
    ]),
    [
      block('north', [[1, 0], [2, 0], [3, 0]], [[2, 0, 2]]),
      block('east', [[4, 1], [4, 2], [4, 3]], [[4, 2, 4]]),
      block('south', [[3, 4], [2, 4], [1, 4]], [[2, 4, 6]]),
      block('west', [[0, 3], [0, 2], [0, 1]], [[0, 2, 0]]),
    ],
  );
}

/** A line with a buffer at both ends: a, b, c from west to east. */
function line(): Layout {
  return layout(
    [
      { x: 0, y: 0, kind: 'buffer', rotation: 4 },
      ...pieces([1, 2, 3, 4, 5, 6].map((x): [number, number, Point, Point] => [x, 0, 6, 2])),
      { x: 7, y: 0, kind: 'buffer', rotation: 0 },
    ],
    [
      block('a', [[0, 0], [1, 0], [2, 0]], [[1, 0, 6], [1, 0, 2]]),
      block('b', [[3, 0], [4, 0]], [[3, 0, 2], [3, 0, 6]]),
      block('c', [[5, 0], [6, 0], [7, 0]], [[6, 0, 2]]),
    ],
  );
}

/** A loop with a passing siding between switches w1 at (2,1) and w2 at (6,1), clockwise. */
function siding(sidingStop: Point = 2): Layout {
  return layout(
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
      block('home', [[6, 4], [5, 4], [4, 4], [3, 4], [2, 4], [1, 4], [0, 3], [0, 2], [1, 1], [2, 1]], [[4, 4, 6]]),
      block('main', [[3, 1], [4, 1], [5, 1]], [[4, 1, 2]]),
      block('siding', [[3, 2], [4, 2], [5, 2]], [[4, 2, sidingStop]]),
      block('east', [[6, 1], [7, 1], [8, 2], [8, 3], [7, 4]], [[8, 2, 4]]),
    ],
  );
}

/** The siding layout with w1 replaced by a manual switch. */
function manual(manualPosition: 'straight' | 'turn' | null): Layout {
  const base = siding();
  return {
    ...base,
    cells: base.cells.map((cell): Cell => (cell.switchId === 'w1'
      ? { x: 2, y: 1, kind: 'manualSwitch', rotation: 0, hand: 'right', manualPosition }
      : cell)),
  };
}

/** The oval with the east block taken away. */
function gap(): Layout {
  const base = oval();
  return { ...base, blocks: base.blocks.filter((b) => b.id !== 'east') };
}

/** A reversing loop: out of the stem over w at (2,3), round, and back into the stem. */
function balloon(): Layout {
  const loop = pieces([
    [3, 3, 6, 1], [4, 2, 5, 2], [5, 2, 6, 3], [6, 3, 7, 4], [6, 4, 0, 5], [5, 5, 1, 6],
    [4, 5, 2, 7], [3, 4, 3, 7],
  ]);
  return layout(
    [...pieces([[0, 3, 6, 2], [1, 3, 6, 2]]), switchCell(2, 3, 0, 'right', 'w'), ...loop],
    [
      block('stem', [[0, 3], [1, 3]], [[1, 3, 2], [1, 3, 6]]),
      block('loop', [[2, 3], ...loop.map((c): [number, number] => [c.x, c.y])]),
    ],
  );
}

/** The siding layout with the motor of one switch not linked. */
function motorless(switchId: string): Layout {
  const base = siding();
  return {
    ...base,
    cells: base.cells.map((cell): Cell => (cell.switchId === switchId ? { ...cell, switchId: undefined } : cell)),
  };
}

const home = place('home', 4, 4, 6);

describe('keys and blockOf', () => {
  it('writes ports and places', () => {
    expect(portKey(port(1, 2, 3))).toBe('1,2,3');
    expect(placeKey(place('a', 4, 5, 6))).toBe('4,5,6');
  });

  it('finds the block of a cell', () => {
    expect(blockOf(oval(), 4, 2)).toBe('east');
    expect(blockOf(oval(), 9, 9)).toBeNull();
  });
});

describe('findRoute', () => {
  it('goes round an oval of four blocks to the opposite block', () => {
    expect(findRoute(oval(), place('north', 2, 0, 2), 'south')).toEqual({
      steps: [
        { blockId: 'north', wayIn: null, wayOut: port(3, 0, 3) },
        { blockId: 'east', wayIn: port(4, 1, 7), wayOut: port(4, 3, 5) },
        { blockId: 'south', wayIn: port(3, 4, 1), wayOut: null },
      ],
      switches: [],
      end: place('south', 2, 4, 6),
    });
  });

  it('does not turn around', () => {
    expect(findRoute(line(), place('a', 1, 0, 6), 'b')).toEqual({ error: 'no route to B' });
    expect(route(findRoute(line(), place('a', 1, 0, 2), 'b')).end).toEqual(place('b', 3, 0, 2));
  });

  it('sets a motorised switch either way', () => {
    const into = route(findRoute(siding(), home, 'siding'));
    expect(into.switches).toEqual([{ x: 2, y: 1, switchId: 'w1', position: 'turn' }]);
    expect(into.end).toEqual(place('siding', 4, 2, 2));

    const out = route(findRoute(siding(), place('siding', 4, 2, 2), 'east'));
    expect(out.switches).toEqual([{ x: 6, y: 1, switchId: 'w2', position: 'turn' }]);

    const straight = route(findRoute(siding(), home, 'main'));
    expect(straight.switches).toEqual([{ x: 2, y: 1, switchId: 'w1', position: 'straight' }]);
  });

  it('takes only the recorded branch of a known manual switch', () => {
    expect(findRoute(manual('straight'), home, 'siding')).toEqual({ error: 'no route to Siding' });
    expect(findRoute(manual('turn'), home, 'main')).toEqual({ error: 'no route to Main' });
    expect(route(findRoute(manual('turn'), home, 'siding')).switches)
      .toEqual([{ x: 2, y: 1, switchId: null, position: 'turn' }]);
  });

  it('reports the position an unknown manual switch needs', () => {
    expect(route(findRoute(manual(null), home, 'siding')).switches)
      .toEqual([{ x: 2, y: 1, switchId: null, position: 'turn' }]);
    expect(route(findRoute(manual(null), home, 'main')).switches)
      .toEqual([{ x: 2, y: 1, switchId: null, position: 'straight' }]);
  });

  it('refuses track in no block', () => {
    expect(findRoute(gap(), place('north', 2, 0, 2), 'south')).toEqual({ error: 'track at 5, 2 is in no block' });
  });

  it('needs a stop point in the direction of travel', () => {
    expect(findRoute(siding(6), home, 'siding')).toEqual({ error: 'Siding has no stop point in this direction' });
  });

  it('refuses an unknown block', () => {
    expect(findRoute(oval(), place('north', 2, 0, 2), 'nowhere')).toEqual({ error: 'no such block' });
  });

  it('goes round a loop to its own block', () => {
    const from = place('north', 2, 0, 2);
    const found = route(findRoute(oval(), from, 'north'));
    expect(found.steps.map((step) => step.blockId)).toEqual(['north', 'east', 'south', 'west', 'north']);
    expect(found.steps[4]).toEqual({ blockId: 'north', wayIn: port(1, 0, 5), wayOut: null });
    expect(found.end).toEqual(from);
  });

  it('refuses a route that needs one switch both ways', () => {
    expect(findRoute(balloon(), place('stem', 1, 3, 2), 'stem'))
      .toEqual({ error: 'route needs switch at 3, 4 both ways' });
  });

  it('lists a switch once that is passed twice the same way', () => {
    const base = siding();
    const stops = [{ x: 2, y: 1, toward: 3 as Point }];
    const onSwitch = { ...base, blocks: base.blocks.map((b) => (b.id === 'home' ? { ...b, stopPoints: stops } : b)) };
    expect(route(findRoute(onSwitch, place('home', 2, 1, 3), 'home')).switches).toEqual([
      { x: 2, y: 1, switchId: 'w1', position: 'turn' },
      { x: 6, y: 1, switchId: 'w2', position: 'turn' },
    ]);
  });

  it('needs the switch a train stands on, facing a branch', () => {
    const at = place('home', 2, 1, 3);
    const w2 = { x: 6, y: 1, switchId: 'w2', position: 'turn' };
    expect(route(findRoute(siding(), at, 'east')).switches)
      .toEqual([{ x: 2, y: 1, switchId: 'w1', position: 'turn' }, w2]);
    expect(route(findRoute(manual('straight'), at, 'east')).switches)
      .toEqual([{ x: 2, y: 1, switchId: null, position: 'turn' }, w2]);
    // Facing the shared end asks nothing of the switch stood on.
    expect(route(findRoute(siding(6), place('home', 2, 1, 6), 'siding')).switches).toEqual([w2]);
  });

  it('refuses a motorised switch with no motor linked', () => {
    const error = { error: 'switch at 3, 2 has no motor linked' };
    expect(findRoute(motorless('w1'), home, 'siding')).toEqual(error);
    expect(findRoute(motorless('w1'), home, 'main')).toEqual(error);
    expect(findRoute(motorless('w1'), place('home', 2, 1, 3), 'east')).toEqual(error);
    expect(findRoute(motorless('w2'), place('siding', 4, 2, 2), 'east'))
      .toEqual({ error: 'switch at 7, 2 has no motor linked' });
  });

  it('goes straight over a crossing', () => {
    const eight = layout(
      [
        { x: 3, y: 3, kind: 'crossing', rotation: 0 },
        ...pieces([
          [4, 3, 6, 2], [5, 3, 6, 1], [6, 2, 5, 0], [6, 1, 4, 7], [5, 0, 3, 6],
          [4, 0, 2, 5], [3, 1, 1, 4], [3, 2, 0, 4],
          [3, 4, 0, 4], [3, 5, 0, 5], [2, 6, 1, 6], [1, 6, 2, 7], [0, 5, 3, 0],
          [0, 4, 4, 1], [1, 3, 5, 2], [2, 3, 6, 2],
        ]),
      ],
      [
        block('west', [[0, 4], [1, 3], [2, 3]], [[1, 3, 2]]),
        block('cross', [[3, 3]]),
        block('upper', [[4, 3], [5, 3], [6, 2], [6, 1], [5, 0], [4, 0], [3, 1], [3, 2]]),
        block('lower', [[3, 4], [3, 5], [2, 6], [1, 6], [0, 5]], [[3, 5, 5]]),
      ],
    );
    const found = route(findRoute(eight, place('west', 1, 3, 2), 'lower'));
    expect(found.steps).toEqual([
      { blockId: 'west', wayIn: null, wayOut: port(2, 3, 2) },
      { blockId: 'cross', wayIn: port(3, 3, 6), wayOut: port(3, 3, 2) },
      { blockId: 'upper', wayIn: port(4, 3, 6), wayOut: port(3, 2, 4) },
      { blockId: 'cross', wayIn: port(3, 3, 0), wayOut: port(3, 3, 4) },
      { blockId: 'lower', wayIn: port(3, 4, 0), wayOut: null },
    ]);
    expect(found.switches).toEqual([]);
  });
});

describe('nextBlock', () => {
  it('finds the next block from a place and from an entered port', () => {
    expect(nextBlock(oval(), place('north', 2, 0, 2), {}))
      .toEqual({ wayOut: port(3, 0, 3), blockId: 'east', wayIn: port(4, 1, 7) });
    expect(nextBlock(oval(), { entered: port(4, 1, 7) }, {}))
      .toEqual({ wayOut: port(4, 3, 5), blockId: 'south', wayIn: port(3, 4, 1) });
  });

  it('follows the switches as they are', () => {
    expect(nextBlock(siding(), home, { w1: 'turn' })).toMatchObject({ blockId: 'siding' });
    expect(nextBlock(siding(), home, { w1: 'straight' })).toMatchObject({ blockId: 'main' });
    expect(nextBlock(manual('turn'), home, {})).toMatchObject({ blockId: 'siding' });
  });

  it('passes a switch from a branch end', () => {
    expect(nextBlock(siding(), place('siding', 4, 2, 2), {})).toMatchObject({ blockId: 'east' });
  });

  it('refuses a switch with an unknown position', () => {
    const error = { error: 'switch at 3, 2 has no known position' };
    expect(nextBlock(siding(), home, { w1: null })).toEqual(error);
    expect(nextBlock(manual(null), home, {})).toEqual(error);
  });

  it('refuses a motorised switch with no motor linked', () => {
    const error = { error: 'switch at 3, 2 has no motor linked' };
    expect(nextBlock(motorless('w1'), home, {})).toEqual(error);
    expect(nextBlock(motorless('w1'), place('home', 2, 1, 3), {})).toEqual(error);
    expect(nextBlock(motorless('w1'), { entered: port(2, 1, 6) }, {})).toEqual(error);
    // The first cell of the next block, entered from a branch end.
    expect(nextBlock(motorless('w2'), place('siding', 4, 2, 2), {}))
      .toEqual({ error: 'switch at 7, 2 has no motor linked' });
  });

  it('refuses a track end', () => {
    expect(nextBlock(line(), place('a', 1, 0, 6), {})).toEqual({ error: 'track ends at 1, 1' });
    const open = { ...line(), cells: line().cells.filter((cell) => cell.x < 6) };
    expect(nextBlock(open, place('c', 5, 0, 2), {})).toEqual({ error: 'track ends at 6, 1' });
  });

  it('refuses track in no block', () => {
    const error = { error: 'track at 5, 2 is in no block' };
    expect(nextBlock(gap(), place('north', 2, 0, 2), {})).toEqual(error);
    expect(nextBlock(gap(), { entered: port(4, 1, 7) }, {})).toEqual(error);
  });

  it('gives up on a loop that is one block', () => {
    const base = oval();
    const one = { ...base, blocks: [block('all', base.cells.map((c): [number, number] => [c.x, c.y]))] };
    expect(nextBlock(one, place('all', 2, 0, 2), {})).toEqual({ error: 'no next block' });
  });
});

describe('reversed', () => {
  it('flips the direction on a straight cell and a curve', () => {
    expect(reversed(oval(), place('north', 2, 0, 2), {})).toEqual(place('north', 2, 0, 6));
    expect(reversed(oval(), place('north', 3, 0, 3), {})).toEqual(place('north', 3, 0, 6));
  });

  it('uses the current position on the shared end of a switch', () => {
    const at = place('home', 2, 1, 6);
    expect(reversed(siding(), at, { w1: 'turn' }).toward).toBe(3);
    expect(reversed(siding(), at, { w1: 'straight' }).toward).toBe(2);
    expect(reversed(siding(), at, {}).toward).toBe(2);
    expect(reversed(manual('turn'), at, {}).toward).toBe(3);
  });

  it('goes back to the shared end from a branch end', () => {
    expect(reversed(siding(), place('home', 2, 1, 3), {}).toward).toBe(6);
  });
});
