import { link, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertV1, emptyConfig, loadConfig, parseConfig, saveConfig, type Config } from './config.ts';
import { DRIVER_INFOS } from './drivers/index.ts';

const switchSettings = { output: 'A', power: 60, ms: 50, straightIsForward: true };

const sample = (): Config => ({
  version: 2,
  drivers: { mqtt: { boardPassword: 'secret-password' } },
  devices: [
    { id: 'box1', name: 'Yard', driver: 'aseries', settings: {} },
    { id: 'hub1', name: 'Hub', driver: 'poweredUp', settings: { hubId: 'AA:BB' } },
    { id: 'esp1', name: 'Board', driver: 'mqtt', settings: { board: 'yard-1', answerMs: 2000 } },
  ],
  trains: [
    { id: 't1', name: 'Cargo', deviceId: 'hub1', settings: { port: 'B' } },
    { id: 't2', name: 'Shunter', deviceId: 'box1', settings: { output: 'B', reverse: false } },
  ],
  switches: [
    { id: 's1', name: 'Siding', deviceId: 'box1', settings: { ...switchSettings } },
    { id: 's2', name: 'Depot', deviceId: 'esp1', settings: { index: 3 } },
  ],
  pin: '1234',
});

const parse = (json: unknown, old?: Config) => parseConfig(json, DRIVER_INFOS, old);

const withSwitch = (change: Record<string, unknown>): unknown => ({
  ...sample(),
  switches: [{ ...sample().switches[0], ...change }],
});

const partOne = () => ({
  boxes: [
    { id: 'box1', name: 'Yard', kind: 'aseries' },
    { id: 'box2', name: 'Station', kind: 'aseries' },
  ],
  switches: [
    { id: 's1', name: 'One', boxId: 'box1', output: 'A', power: 60, ms: 50, straightIsForward: true },
    { id: 's2', name: 'Two', boxId: 'box1', output: 'B', power: 100, ms: 120, straightIsForward: false },
    { id: 's3', name: 'Three', boxId: 'box2', output: 'A', power: 35, ms: 10, straightIsForward: true },
  ],
  trains: [
    { id: 't1', name: 'Cargo', hubId: 'AA:BB', port: 'A' },
    { id: 't2', name: 'Mail', hubId: 'AA:BB', port: 'B' },
    { id: 't3', name: 'Express', hubId: 'CC:DD', port: 'B' },
  ],
  pin: '1234',
});

const converted = (): Config => ({
  version: 2,
  drivers: { mqtt: { boardPassword: '' } },
  devices: [
    { id: 'box1', name: 'Yard', driver: 'aseries', settings: {} },
    { id: 'box2', name: 'Station', driver: 'aseries', settings: {} },
    { id: 'hub-1', name: 'AA:BB', driver: 'poweredUp', settings: { hubId: 'AA:BB' } },
    { id: 'hub-2', name: 'CC:DD', driver: 'poweredUp', settings: { hubId: 'CC:DD' } },
  ],
  trains: [
    { id: 't1', name: 'Cargo', deviceId: 'hub-1', settings: { port: 'A' } },
    { id: 't2', name: 'Mail', deviceId: 'hub-1', settings: { port: 'B' } },
    { id: 't3', name: 'Express', deviceId: 'hub-2', settings: { port: 'B' } },
  ],
  switches: [
    { id: 's1', name: 'One', deviceId: 'box1', settings: { output: 'A', power: 60, ms: 50, straightIsForward: true } },
    { id: 's2', name: 'Two', deviceId: 'box1', settings: { output: 'B', power: 100, ms: 120, straightIsForward: false } },
    { id: 's3', name: 'Three', deviceId: 'box2', settings: { output: 'A', power: 35, ms: 10, straightIsForward: true } },
  ],
  pin: '1234',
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
    expect(parse(sample())).toEqual(sample());
  });

  it('fills in the driver settings of an empty config', () => {
    expect(parse(emptyConfig())).toEqual({ ...emptyConfig(), drivers: { mqtt: { boardPassword: '' } } });
  });

  it.each([
    [{ settings: { ...switchSettings, output: 'C' } }, 'switches[0].settings.output: must be A or B'],
    [{ settings: { ...switchSettings, power: 0 } }, 'switches[0].settings.power: must be 1 to 100'],
    [{ settings: { ...switchSettings, ms: 2001 } }, 'switches[0].settings.ms'],
    [{ settings: { ...switchSettings, ms: 50.5 } }, 'switches[0].settings.ms: must be a multiple of 1'],
    [{ settings: null }, 'switches[0].settings'],
    [{ deviceId: 'nope' }, 'switches[0].deviceId: no such device'],
    [{ deviceId: 'hub1' }, 'switches[0].deviceId: driver poweredUp has no switches'],
  ])('rejects a switch with %o, naming the field', (change, message) => {
    expect(() => parse(withSwitch(change))).toThrow(message);
  });

  it.each([
    [null, 'config'],
    [{ ...sample(), version: 3 }, 'version'],
    [{ ...sample(), drivers: [] }, 'drivers'],
    [{ ...sample(), drivers: { nope: {} } }, 'drivers.nope: unknown driver'],
    [{ ...sample(), drivers: { mqtt: { boardPassword: 'short' } } }, 'drivers.mqtt.boardPassword'],
    [{ ...sample(), devices: {} }, 'devices'],
    [{ ...sample(), devices: [{ ...sample().devices[0], id: '' }] }, 'devices[0].id'],
    [{ ...sample(), devices: [{ ...sample().devices[0], driver: 'other' }] }, 'devices[0].driver: unknown driver'],
    [{ ...sample(), devices: [{ ...sample().devices[1], settings: {} }] }, 'devices[0].settings.hubId'],
    [{ ...sample(), trains: [{ ...sample().trains[0], settings: { port: 'C' } }] }, 'trains[0].settings.port'],
    [{ ...sample(), trains: [{ ...sample().trains[0], deviceId: 5 }] }, 'trains[0].deviceId'],
    [{ ...sample(), trains: [{ ...sample().trains[0], deviceId: 'esp1' }] }, 'driver mqtt has no trains'],
    [{ ...sample(), pin: '123' }, 'pin'],
    [{ ...sample(), pin: '123456789' }, 'pin'],
    [{ ...sample(), pin: '12a4' }, 'pin'],
    [{ ...sample(), pin: 1234 }, 'pin'],
  ])('rejects %o, naming the field', (json, message) => {
    expect(() => parse(json)).toThrow(message);
  });

  it.each(['devices', 'switches', 'trains'] as const)('rejects a duplicate id among %s', (key) => {
    const item = sample()[key][0];
    expect(() => parse({ ...sample(), [key]: [item, item] })).toThrow(`${key}[1].id: duplicate`);
  });

  it('allows the same id in different lists', () => {
    const config = { ...sample(), trains: [{ ...sample().trains[0], id: 's1' }] };
    expect(parse(config)).toEqual(config);
  });

  it('keeps the old secret for "" and clears it for null', () => {
    const blanked = { ...sample(), drivers: { mqtt: { boardPassword: '' } } };
    expect(parse(blanked, sample()).drivers).toEqual(sample().drivers);
    expect(parse({ ...sample(), drivers: {} }, sample()).drivers).toEqual(sample().drivers);
    const cleared = { ...sample(), drivers: { mqtt: { boardPassword: null } } };
    expect(parse(cleared, sample()).drivers).toEqual({ mqtt: { boardPassword: '' } });
  });

  it('trims names and limits them to 40 characters', () => {
    const config = parse(withSwitch({ name: `  ${'x'.repeat(50)}  ` }));
    expect(config.switches[0].name).toBe('x'.repeat(40));
  });

  it('does not cut an emoji in half', () => {
    const config = parse(withSwitch({ name: '🚂'.repeat(41) }));
    expect(config.switches[0].name).toBe('🚂'.repeat(40));
  });

  it('drops unknown fields', () => {
    const config = parse(withSwitch({ extra: 1, settings: { ...switchSettings, extra: 1 } }));
    expect(config.switches).toEqual([sample().switches[0]]);
  });
});

describe('convertV1', () => {
  it('turns boxes and hubs into devices', () => {
    expect(parse(convertV1(partOne()))).toEqual(converted());
  });

  it('keeps every part 1 pulse as it is', () => {
    const json = partOne();
    json.switches[0].power = 33;
    json.switches[0].ms = 15;
    expect(parse(convertV1(json)).switches[0].settings).toMatchObject({ power: 33, ms: 15 });
  });

  it('does not reuse a box id for a hub', () => {
    const json = partOne();
    json.boxes[1].id = 'hub-1';
    json.switches[2].boxId = 'hub-1';
    expect(convertV1(json).devices.map((device) => device.id)).toEqual(['box1', 'hub-1', 'hub-2', 'hub-3']);
  });

  it.each([
    [null, 'config'],
    [sample(), 'version'],
    [{ ...partOne(), boxes: [] }, 'switches[0].boxId'],
    [{ ...partOne(), trains: [{ ...partOne().trains[0], port: 'C' }] }, 'trains[0].port'],
  ])('refuses %o, which is not a part 1 config', (json, message) => {
    expect(() => convertV1(json)).toThrow(message);
  });
});

describe('loadConfig and saveConfig', () => {
  const load = () => loadConfig(path, DRIVER_INFOS);
  const save = (config: Config) => saveConfig(path, config, DRIVER_INFOS);

  it('gives an empty config for a missing file', async () => {
    expect(await load()).toEqual({ config: emptyConfig(), warning: null });
  });

  it('converts a part 1 file and keeps a copy of it', async () => {
    const original = JSON.stringify(partOne());
    await writeFile(path, original);
    expect(await load()).toEqual({ config: converted(), warning: null });
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'config.v1.json.bak']);
    expect(await readFile(join(dir, 'config.v1.json.bak'), 'utf8')).toBe(original);
    expect((await stat(join(dir, 'config.v1.json.bak'))).mode & 0o777).toBe(0o600);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(converted());
  });

  it('converts a part 1 file only once', async () => {
    await writeFile(path, JSON.stringify(partOne()));
    await load();
    await rm(join(dir, 'config.v1.json.bak'));
    expect((await load()).config).toEqual(converted());
    expect(await readdir(dir)).toEqual(['config.json']);
  });

  it.each(['{ not json', '{"boxes": 1}', '{"version": 3}', 'null'])(
    'backs up an unusable file containing %s',
    async (content) => {
      await writeFile(path, content);
      const { config, warning } = await load();
      expect(config).toEqual(emptyConfig());
      expect(warning).toContain('config.json.bak');
      expect(await readdir(dir)).toEqual(['config.json.bak']);
      expect(await readFile(`${path}.bak`, 'utf8')).toBe(content);
    },
  );

  it('never overwrites an earlier backup', async () => {
    const contents = ['first', 'second', 'third'];
    const names = ['config.json.bak', 'config.json.bak.1', 'config.json.bak.2'];
    for (const [i, content] of contents.entries()) {
      await writeFile(path, content);
      expect((await load()).warning).toContain(`moved to ${join(dir, names[i]!)} (`);
    }
    expect((await readdir(dir)).sort()).toEqual(names);
    for (const [i, content] of contents.entries()) expect(await readFile(join(dir, names[i]!), 'utf8')).toBe(content);
  });

  it('keeps the file contents out of the warning', async () => {
    await writeFile(path, '{"pin": "8642" oops');
    expect((await load()).warning).not.toContain('8642');
  });

  it('passes on other read errors', async () => {
    await expect(loadConfig(dir, DRIVER_INFOS)).rejects.toThrow('EISDIR');
  });

  it('round-trips', async () => {
    await save(sample());
    expect(await load()).toEqual({ config: sample(), warning: null });
  });

  it('replaces the file by renaming a temporary file', async () => {
    await writeFile(path, 'old');
    await link(path, join(dir, 'old-link'));
    await save(sample());
    // Writing in place would have changed the linked file too.
    expect(await readFile(join(dir, 'old-link'), 'utf8')).toBe('old');
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'old-link']);
  });

  it('writes nothing for an invalid config', async () => {
    await save(sample());
    const before = await readFile(path, 'utf8');
    await expect(save({ ...sample(), devices: [] })).rejects.toThrow('trains[0].deviceId');
    expect(await readFile(path, 'utf8')).toBe(before);
    expect(await readdir(dir)).toEqual(['config.json']);
  });

  it('saves the normalised config', async () => {
    const config = sample();
    config.switches[0].name = '  Siding  ';
    await save(config);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(sample());
  });

  it('survives saves that overlap', async () => {
    await Promise.all([save(sample()), save(sample())]);
    expect((await load()).config).toEqual(sample());
    expect(await readdir(dir)).toEqual(['config.json']);
  });
});
