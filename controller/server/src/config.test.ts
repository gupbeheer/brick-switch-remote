import { link, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyConfig, loadConfig, newSwitch, parseConfig, saveConfig, type Config } from './config.ts';

const sample = (): Config => ({
  boxes: [{ id: 'b1', name: 'Yard', kind: 'aseries' }],
  switches: [{ ...newSwitch('s1', 'b1', 'A'), name: 'Siding' }],
  trains: [{ id: 't1', name: 'Cargo', hubId: 'h1', port: 'B' }],
  pin: '1234',
});

const withSwitch = (change: Record<string, unknown>): unknown => ({
  ...sample(),
  switches: [{ ...sample().switches[0], ...change }],
});

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tms-config-'));
  path = join(dir, 'config.json');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('parseConfig', () => {
  it('accepts a valid config', () => {
    expect(parseConfig(sample())).toEqual(sample());
    expect(parseConfig(emptyConfig())).toEqual(emptyConfig());
  });

  it.each([
    [{ output: 'C' }, 'switches[0].output'],
    [{ power: 150 }, 'switches[0].power'],
    [{ power: 0 }, 'switches[0].power'],
    [{ ms: 0 }, 'switches[0].ms'],
    [{ ms: 2001 }, 'switches[0].ms'],
    [{ boxId: 'nope' }, 'switches[0].boxId'],
    [{ straightIsForward: 'yes' }, 'switches[0].straightIsForward'],
  ])('rejects a switch with %o, naming the field', (change, field) => {
    expect(() => parseConfig(withSwitch(change))).toThrow(field);
  });

  it.each([
    [null, 'config'],
    [{ ...sample(), boxes: {} }, 'boxes'],
    [{ ...sample(), boxes: [{ id: '', name: 'x', kind: 'aseries' }] }, 'boxes[0].id'],
    [{ ...sample(), boxes: [{ id: 'b1', name: 'x', kind: 'other' }] }, 'boxes[0].kind'],
    [{ ...sample(), trains: [{ ...sample().trains[0], port: 'C' }] }, 'trains[0].port'],
    [{ ...sample(), trains: [{ ...sample().trains[0], hubId: 5 }] }, 'trains[0].hubId'],
    [{ ...sample(), pin: '123' }, 'pin'],
    [{ ...sample(), pin: '123456789' }, 'pin'],
    [{ ...sample(), pin: '12a4' }, 'pin'],
    [{ ...sample(), pin: 1234 }, 'pin'],
  ])('rejects %o, naming the field', (json, field) => {
    expect(() => parseConfig(json)).toThrow(field);
  });

  it.each(['boxes', 'switches', 'trains'] as const)('rejects a duplicate id among %s', (key) => {
    const item = sample()[key][0];
    expect(() => parseConfig({ ...sample(), [key]: [item, item] })).toThrow(`${key}[1].id: duplicate`);
  });

  it('allows the same id in different lists', () => {
    const config = { ...sample(), trains: [{ ...sample().trains[0], id: 's1' }] };
    expect(parseConfig(config)).toEqual(config);
  });

  it('trims names and limits them to 40 characters', () => {
    const config = parseConfig(withSwitch({ name: `  ${'x'.repeat(50)}  ` }));
    expect(config.switches[0].name).toBe('x'.repeat(40));
  });

  it('does not cut an emoji in half', () => {
    const config = parseConfig(withSwitch({ name: '🚂'.repeat(41) }));
    expect(config.switches[0].name).toBe('🚂'.repeat(40));
  });

  it('drops unknown fields', () => {
    expect(parseConfig(withSwitch({ extra: 1 }))).toEqual(sample());
  });
});

describe('loadConfig and saveConfig', () => {
  it('gives an empty config for a missing file', async () => {
    expect(await loadConfig(path)).toEqual(emptyConfig());
  });

  it.each(['{ not json', '{"boxes": 1}'])('backs up an unusable file containing %s', async (content) => {
    await writeFile(path, content);
    expect(await loadConfig(path)).toEqual(emptyConfig());
    expect(await readdir(dir)).toEqual(['config.json.bak']);
    expect(await readFile(`${path}.bak`, 'utf8')).toBe(content);
  });

  it('passes on other read errors', async () => {
    await expect(loadConfig(dir)).rejects.toThrow('EISDIR');
  });

  it('round-trips', async () => {
    await saveConfig(path, sample());
    expect(await loadConfig(path)).toEqual(sample());
  });

  it('replaces the file by renaming a temporary file', async () => {
    await writeFile(path, 'old');
    await link(path, join(dir, 'old-link'));
    await saveConfig(path, sample());
    // Writing in place would have changed the linked file too.
    expect(await readFile(join(dir, 'old-link'), 'utf8')).toBe('old');
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'old-link']);
  });

  it('writes nothing for an invalid config', async () => {
    await saveConfig(path, sample());
    const before = await readFile(path, 'utf8');
    await expect(saveConfig(path, { ...sample(), boxes: [] })).rejects.toThrow('switches[0].boxId');
    expect(await readFile(path, 'utf8')).toBe(before);
    expect(await readdir(dir)).toEqual(['config.json']);
  });

  it('saves the normalised config', async () => {
    const config = sample();
    config.switches[0].name = '  Siding  ';
    await saveConfig(path, config);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(sample());
  });

  it('survives saves that overlap', async () => {
    await Promise.all([saveConfig(path, sample()), saveConfig(path, sample())]);
    expect(await loadConfig(path)).toEqual(sample());
    expect(await readdir(dir)).toEqual(['config.json']);
  });
});

describe('newSwitch', () => {
  it('has the default pulse', () => {
    expect(newSwitch('s1', 'b1', 'A')).toEqual({
      id: 's1',
      name: '',
      boxId: 'b1',
      output: 'A',
      power: 60,
      ms: 50,
      straightIsForward: true,
    });
  });
});
