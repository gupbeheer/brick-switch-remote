import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cell, Layout } from './geometry.ts';
import { emptyLayout, loadLayout, parseLayout, saveLayout } from './layout.ts';

const sample = (): Layout => ({
  version: 3,
  width: 24,
  height: 16,
  cells: [
    { x: 0, y: 0, kind: 'straight', rotation: 0 },
    { x: 1, y: 0, kind: 'switch', rotation: 0, hand: 'right', switchId: 's1' },
    { x: 2, y: 0, kind: 'manualSwitch', rotation: 0, hand: 'left', manualPosition: null },
    { x: 3, y: 0, kind: 'straight', rotation: 0 },
  ],
  blocks: [
    {
      id: 'k1', name: 'Yard', color: '#e6194b', speedClass: 'normal',
      cells: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
      stopPoints: [{ x: 0, y: 0, toward: 2 }],
    },
    { id: 'k2', name: 'Main', color: '#4363d8', speedClass: 'slow', cells: [{ x: 3, y: 0 }], stopPoints: [] },
  ],
  // One lamp on track, one on an empty square.
  lamps: [{ x: 0, y: 0, lightId: 'l1' }, { x: 5, y: 5, lightId: 'l2' }],
  signals: [{ x: 0, y: 0, signalId: 'g1', toward: 2 }, { x: 3, y: 0, signalId: 'g2', toward: 6 }],
  sensors: [],
});

const links = () => ({ lightIds: new Set(['l1', 'l2']), signalIds: new Set(['g1', 'g2']) });

/** The sample with one thing changed; typed loosely so that it can be made invalid. */
const changed = (change: (layout: any) => void): unknown => {
  const layout = sample();
  change(layout);
  return layout;
};

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tms-layout-'));
  path = join(dir, 'layout.json');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('emptyLayout', () => {
  it('is a 24 x 16 grid at version 0 with nothing on it', () => {
    expect(emptyLayout()).toEqual({ version: 0, width: 24, height: 16, cells: [], blocks: [], lamps: [], signals: [], sensors: [] });
    expect(parseLayout(emptyLayout())).toEqual(emptyLayout());
  });
});

describe('parseLayout', () => {
  it('accepts a valid layout', () => {
    expect(parseLayout(sample())).toEqual(sample());
    expect(parseLayout(sample(), new Set(['s1']))).toEqual(sample());
  });

  it.each<[string, (l: any) => void, string]>([
    ['a missing version', (l) => delete l.version, 'version'],
    ['a negative version', (l) => (l.version = -1), 'version'],
    ['a fractional version', (l) => (l.version = 1.5), 'version'],
    ['width 3', (l) => (l.width = 3), 'width'],
    ['width 65', (l) => (l.width = 65), 'width'],
    ['height 3', (l) => (l.height = 3), 'height'],
    ['height 65', (l) => (l.height = 65), 'height'],
    ['cells that are no list', (l) => (l.cells = {}), 'cells'],
    ['a cell that is no object', (l) => (l.cells[0] = null), 'cells[0]'],
    ['a cell right of the grid', (l) => (l.cells[3].x = 24), 'cells[3].x'],
    ['a cell below the grid', (l) => (l.cells[3].y = 16), 'cells[3].y'],
    ['a cell left of the grid', (l) => (l.cells[3].x = -1), 'cells[3].x'],
    ['two cells on one position', (l) => (l.cells[3].x = 0), 'cells[3]: duplicate'],
    ['an unknown kind', (l) => (l.cells[0].kind = 'loop'), 'cells[0].kind'],
    ['rotation 8', (l) => (l.cells[3].rotation = 8), 'cells[3].rotation: must be 0..7'],
    ['rotation 1.5', (l) => (l.cells[3].rotation = 1.5), 'cells[3].rotation'],
    ['a hand on a straight', (l) => (l.cells[0].hand = 'left'), 'cells[0].hand'],
    ['a switch without a hand', (l) => delete l.cells[1].hand, 'cells[1].hand'],
    ['a manual switch without a hand', (l) => delete l.cells[2].hand, 'cells[2].hand'],
    ['an unknown hand', (l) => (l.cells[1].hand = 'up'), 'cells[1].hand'],
    ['a switchId on a manual switch', (l) => (l.cells[2].switchId = 's2'), 'cells[2].switchId'],
    ['an empty switchId', (l) => (l.cells[1].switchId = ''), 'cells[1].switchId'],
    ['a manual position on a switch', (l) => (l.cells[1].manualPosition = null), 'cells[1].manualPosition'],
    ['an unknown manual position', (l) => (l.cells[2].manualPosition = 'left'), 'cells[2].manualPosition'],
    ['blocks that are no list', (l) => (l.blocks = null), 'blocks'],
    ['an empty block id', (l) => (l.blocks[0].id = ''), 'blocks[0].id'],
    ['duplicate block ids', (l) => (l.blocks[1].id = 'k1'), 'blocks[1].id: duplicate'],
    ['a blank block name', (l) => (l.blocks[0].name = '   '), 'blocks[0].name'],
    ['a block name that is no text', (l) => (l.blocks[0].name = 5), 'blocks[0].name'],
    ['a color outside the palette', (l) => (l.blocks[0].color = 'url(x)'), 'blocks[0].color'],
    ['an unknown speed class', (l) => (l.blocks[0].speedClass = 'warp'), 'blocks[0].speedClass'],
    ['block cells that are no list', (l) => (l.blocks[0].cells = 1), 'blocks[0].cells'],
    ['a cell in two blocks', (l) => l.blocks[1].cells.push({ x: 0, y: 0 }), 'blocks[1].cells[1]'],
    ['a cell twice in one block', (l) => l.blocks[1].cells.push({ x: 3, y: 0 }), 'blocks[1].cells[1]'],
    ['a block cell without track', (l) => l.blocks[1].cells.push({ x: 9, y: 9 }), 'blocks[1].cells[1]'],
    ['stop points that are no list', (l) => delete l.blocks[0].stopPoints, 'blocks[0].stopPoints'],
    [
      'a third stop point',
      (l) => l.blocks[0].stopPoints.push({ x: 0, y: 0, toward: 6 }, { x: 1, y: 0, toward: 2 }),
      'blocks[0].stopPoints',
    ],
    [
      'a stop point outside its block',
      (l) => (l.blocks[0].stopPoints[0] = { x: 3, y: 0, toward: 2 }),
      'blocks[0].stopPoints[0]',
    ],
    [
      'a stop point toward a point its cell lacks',
      (l) => (l.blocks[0].stopPoints[0].toward = 0),
      'blocks[0].stopPoints[0].toward',
    ],
    [
      'two stop points on one cell and point',
      (l) => l.blocks[0].stopPoints.push({ x: 0, y: 0, toward: 2 }),
      'blocks[0].stopPoints[1]',
    ],
    [
      'one switch on two cells',
      (l) => Object.assign(l.cells[3], { kind: 'switch', hand: 'left', switchId: 's1' }),
      'cells[3].switchId',
    ],
  ])('refuses %s, naming the field', (_, change, field) => {
    expect(() => parseLayout(changed(change))).toThrow(field);
  });

  it('refuses something that is no object', () => {
    expect(() => parseLayout(null)).toThrow('layout');
    expect(() => parseLayout([])).toThrow('layout');
  });

  it('refuses a link to a switch that does not exist, when the ids are given', () => {
    expect(() => parseLayout(sample(), new Set(['s2']))).toThrow('cells[1].switchId');
  });

  it('accepts two stop points on one cell in different directions', () => {
    const layout = parseLayout(changed((l) => l.blocks[0].stopPoints.push({ x: 0, y: 0, toward: 6 })));
    expect(layout.blocks[0].stopPoints).toHaveLength(2);
  });

  it('trims block names and cuts them to 40 characters', () => {
    const layout = parseLayout(changed((l) => {
      l.blocks[0].name = '  Yard  ';
      l.blocks[1].name = `${'a'.repeat(39)}\u{1F682}bc`;
    }));
    expect(layout.blocks.map((block) => block.name)).toEqual(['Yard', `${'a'.repeat(39)}\u{1F682}`]);
  });

  it('drops extra fields', () => {
    const extra = changed((l) => {
      l.note = 'x';
      l.cells[0].note = 'x';
      l.blocks[0].note = 'x';
      l.blocks[0].cells[0].note = 'x';
      l.blocks[0].stopPoints[0].note = 'x';
      l.lamps[0].note = 'x';
      l.signals[0].note = 'x';
    });
    expect(parseLayout(extra)).toStrictEqual(sample());
  });

  it('reads a layout without lamps and signals as one with none', () => {
    const old = changed((l) => {
      delete l.lamps;
      delete l.signals;
    });
    expect(parseLayout(old, new Set(['s1']), links())).toEqual({ ...sample(), lamps: [], signals: [] });
  });

  it('accepts lamps on track and on empty squares, and signals on track', () => {
    expect(parseLayout(sample(), new Set(['s1']), links())).toStrictEqual(sample());
  });

  it.each<[string, (l: any) => void, string]>([
    ['lamps that are no list', (l) => (l.lamps = {}), 'lamps: must be a list'],
    ['lamps that are null', (l) => (l.lamps = null), 'lamps: must be a list'],
    ['a lamp that is no object', (l) => (l.lamps[0] = 'l1'), 'lamps[0]: must be an object'],
    ['a lamp right of the grid', (l) => (l.lamps[0].x = 24), 'lamps[0].x: must be 0..23'],
    ['a lamp below the grid', (l) => (l.lamps[0].y = 16), 'lamps[0].y: must be 0..15'],
    ['a lamp left of the grid', (l) => (l.lamps[0].x = -1), 'lamps[0].x'],
    ['a fractional lamp position', (l) => (l.lamps[0].y = 1.5), 'lamps[0].y'],
    ['two lamps on one square', (l) => Object.assign(l.lamps[1], { x: 0, y: 0 }), 'lamps[1]: duplicate position'],
    ['one light on two lamps', (l) => (l.lamps[1].lightId = 'l1'), 'lamps[1].lightId: already on another lamp'],
    ['an empty lightId', (l) => (l.lamps[0].lightId = ''), 'lamps[0].lightId: must be a non-empty text'],
    ['a lamp without a lightId', (l) => delete l.lamps[0].lightId, 'lamps[0].lightId'],
    ['signals that are no list', (l) => (l.signals = null), 'signals: must be a list'],
    ['a signal that is no object', (l) => (l.signals[0] = []), 'signals[0]: must be an object'],
    ['a signal right of the grid', (l) => (l.signals[0].x = 24), 'signals[0].x: must be 0..23'],
    ['a signal below the grid', (l) => (l.signals[0].y = 16), 'signals[0].y: must be 0..15'],
    ['a signal without track', (l) => Object.assign(l.signals[0], { x: 5, y: 5 }), 'signals[0]: no track there'],
    ['two signals on one square', (l) => Object.assign(l.signals[1], { x: 0, y: 0 }), 'signals[1]: duplicate position'],
    ['one signal twice', (l) => (l.signals[1].signalId = 'g1'), 'signals[1].signalId: already on another square'],
    ['an empty signalId', (l) => (l.signals[0].signalId = ''), 'signals[0].signalId: must be a non-empty text'],
    ['toward 8', (l) => (l.signals[0].toward = 8), 'signals[0].toward: must be 0..7'],
    ['toward -1', (l) => (l.signals[0].toward = -1), 'signals[0].toward'],
    ['a signal without toward', (l) => delete l.signals[0].toward, 'signals[0].toward'],
  ])('refuses %s, naming the field', (_, change, message) => {
    expect(() => parseLayout(changed(change))).toThrow(message);
  });

  it('refuses a lamp or signal of something that does not exist, when the ids are given', () => {
    expect(() => parseLayout(sample(), undefined, { ...links(), lightIds: new Set(['l2']) }))
      .toThrow('lamps[0].lightId: no such light');
    expect(() => parseLayout(sample(), undefined, { ...links(), signalIds: new Set(['g1']) }))
      .toThrow('signals[1].signalId: no such signal');
  });

  const gate = (x: number, y: number, sensorId = 'g1') => ({ x, y, sensorId });
  const sensorLinks = () => ({ ...links(), sensorNames: new Map([['g1', 'Gate'], ['g2', 'Bridge']]) });
  const withSensors = (...sensors: unknown[]) => changed((l) => (l.sensors = sensors));

  it('keeps sensors on plain track in a block', () => {
    expect(parseLayout(withSensors(gate(0, 0)), undefined, sensorLinks())).toStrictEqual({ ...sample(), sensors: [gate(0, 0)] });
    expect(parseLayout(withSensors({ ...gate(0, 0), note: 'x' })).sensors).toStrictEqual([gate(0, 0)]);
    const old = changed((l) => delete l.sensors);
    expect(parseLayout(old, undefined, sensorLinks()).sensors).toEqual([]);
  });

  it('refuses a sensor on a switch', () => {
    expect(() => parseLayout(withSensors(gate(1, 0)), undefined, sensorLinks()))
      .toThrow('sensor Gate at 2, 1 is not on plain track in a block');
  });

  it('refuses a sensor on a cell without a block and on an empty square', () => {
    const loose = changed((l) => {
      l.blocks.pop();
      l.sensors = [gate(3, 0)];
    });
    expect(() => parseLayout(loose, undefined, sensorLinks())).toThrow('sensor Gate at 4, 1 is not on plain track in a block');
    expect(() => parseLayout(withSensors(gate(5, 5)), undefined, sensorLinks()))
      .toThrow('sensor Gate at 6, 6 is not on plain track in a block');
  });

  it('refuses a sensor drawn twice', () => {
    expect(() => parseLayout(withSensors(gate(0, 0), gate(3, 0)), undefined, sensorLinks()))
      .toThrow('sensor Gate is drawn twice');
  });

  it('refuses two sensors on one cell', () => {
    expect(() => parseLayout(withSensors(gate(0, 0), gate(0, 0, 'g2')), undefined, sensorLinks()))
      .toThrow('1, 1 has two sensors');
  });

  it('refuses a sensor not in Settings, when the names are given', () => {
    expect(() => parseLayout(withSensors(gate(0, 0, 'g9')), undefined, sensorLinks()))
      .toThrow('sensor g9 is not in Settings');
    // Loading a file, and callers that give no sensor names.
    expect(parseLayout(withSensors(gate(0, 0, 'g9'))).sensors).toEqual([gate(0, 0, 'g9')]);
    expect(parseLayout(withSensors(gate(0, 0, 'g9')), undefined, links()).sensors).toEqual([gate(0, 0, 'g9')]);
  });

  it.each<[string, unknown, string]>([
    ['sensors that are no list', {}, 'sensors: must be a list'],
    ['sensors that are null', null, 'sensors: must be a list'],
    ['a sensor that is no object', [7], 'sensors[0]: must be an object'],
    ['a sensor right of the grid', [gate(24, 0)], 'sensors[0].x: must be 0..23'],
    ['a sensor below the grid', [gate(0, 16)], 'sensors[0].y: must be 0..15'],
    ['a fractional sensor position', [gate(0.5, 0)], 'sensors[0].x'],
    ['an empty sensorId', [gate(0, 0, '')], 'sensors[0].sensorId: must be a non-empty text'],
  ])('refuses %s, naming the field', (_, sensors, message) => {
    expect(() => parseLayout(changed((l) => (l.sensors = sensors)))).toThrow(message);
  });

  it('parses a full 64 x 64 grid', () => {
    const cells: Cell[] = Array.from({ length: 64 * 64 }, (_, i) => (
      { x: i % 64, y: Math.floor(i / 64), kind: 'straight', rotation: 0 }
    ));
    expect(parseLayout({ version: 0, width: 64, height: 64, cells, blocks: [] }).cells).toHaveLength(4096);
  });
});

describe('loadLayout and saveLayout', () => {
  it('gives an empty layout without a warning when there is no file', async () => {
    expect(await loadLayout(path)).toEqual({ layout: emptyLayout(), warning: null });
    expect(await readdir(dir)).toEqual([]);
  });

  it.each([
    ['corrupt JSON', '{"version":', 'not valid JSON'],
    ['an invalid layout', JSON.stringify({ ...emptyLayout(), width: 3 }), 'width'],
  ])('moves %s aside and says why', async (_, text, reason) => {
    await writeFile(path, text);
    const { layout, warning } = await loadLayout(path);
    expect(layout).toEqual(emptyLayout());
    expect(warning).toContain('layout.json.bak');
    expect(warning).toContain(reason);
    expect(await readdir(dir)).toEqual(['layout.json.bak']);
    expect(await readFile(`${path}.bak`, 'utf8')).toBe(text);
  });

  it('never overwrites an earlier backup', async () => {
    const contents = ['first', 'second', 'third'];
    const names = ['layout.json.bak', 'layout.json.bak.1', 'layout.json.bak.2'];
    for (const [i, content] of contents.entries()) {
      await writeFile(path, content);
      expect((await loadLayout(path)).warning).toContain(`moved to ${join(dir, names[i]!)} (`);
    }
    expect((await readdir(dir)).sort()).toEqual(names);
    for (const [i, content] of contents.entries()) expect(await readFile(join(dir, names[i]!), 'utf8')).toBe(content);
  });

  it('round-trips, leaving only the file, readable by the owner', async () => {
    await saveLayout(path, sample());
    await saveLayout(path, sample());
    expect(await loadLayout(path)).toEqual({ layout: sample(), warning: null });
    expect(await readdir(dir)).toEqual(['layout.json']);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('replaces the file by renaming a temporary file, not by writing into it', async () => {
    await saveLayout(path, emptyLayout());
    const before = (await stat(path)).ino;
    await saveLayout(path, sample());
    expect((await stat(path)).ino).not.toBe(before);
  });

  it('writes nothing for an invalid layout', async () => {
    await expect(saveLayout(path, { ...sample(), width: 3 })).rejects.toThrow('width');
    expect(await readdir(dir)).toEqual([]);
  });
});
