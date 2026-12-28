import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyConfig, parseConfig } from './config.ts';
import type { Config } from './config.ts';
import { driverInfos } from './drivers/index.ts';
import { dataDir, defaultDataDir, mqttBoards, serverUrls, simulateMode, simulationDir } from './startup.ts';

const serverData = resolve(fileURLToPath(new URL('.', import.meta.url)), '../data');

afterEach(() => void vi.restoreAllMocks());

describe('defaultDataDir', () => {
  it('is the data folder next to the server code, wherever it is started', () => {
    vi.spyOn(process, 'cwd').mockReturnValue('/somewhere/else');
    const dir = defaultDataDir();
    expect(isAbsolute(dir)).toBe(true);
    expect(dir.endsWith('Seinhuis-TMS/server/data')).toBe(true);
    expect(dir).toBe(serverData);
  });
});

describe('dataDir', () => {
  it('takes DATA_DIR as given', () => {
    expect(dataDir({ DATA_DIR: 'my/data' })).toBe('my/data');
  });

  it('falls back to the default', () => {
    expect(dataDir({})).toBe(serverData);
    expect(dataDir({ DATA_DIR: '' })).toBe(serverData);
  });
});

describe('serverUrls', () => {
  const address = (family: 'IPv4' | 'IPv6', ip: string, internal = false) =>
    ({ family, address: ip, internal }) as NetworkInterfaceInfo;
  const interfaces = {
    lo0: [address('IPv4', '127.0.0.1', true), address('IPv6', '::1', true)],
    en0: [address('IPv6', 'fe80::1'), address('IPv4', '192.168.1.20')],
    utun0: undefined,
    en1: [address('IPv4', '10.0.0.5')],
  };

  it('lists localhost, the .local name and the outside IPv4 addresses', () => {
    expect(serverUrls(8080, 'studio', interfaces)).toEqual([
      'http://localhost:8080',
      'http://studio.local:8080',
      'http://192.168.1.20:8080',
      'http://10.0.0.5:8080',
    ]);
  });

  it('does not add .local twice', () => {
    expect(serverUrls(80, 'Studio.local', {})).toEqual(['http://localhost:80', 'http://Studio.local:80']);
  });
});

describe('mqttBoards', () => {
  it('names the MQTT devices and gives their password', () => {
    const config: Config = {
      ...emptyConfig(),
      drivers: { mqtt: { boardPassword: 'abcdefgh' } },
      devices: [
        { id: 'm1', name: 'Yard', driver: 'mqtt', settings: { board: 'yard' } },
        { id: 'b1', name: 'Box', driver: 'aseries', settings: {} },
      ],
    };
    expect(mqttBoards(config)).toEqual({ names: new Set(['yard']), password: 'abcdefgh' });
  });

  it('gives an empty password when none is set', () => {
    expect(mqttBoards(emptyConfig())).toEqual({ names: new Set(), password: '' });
  });
});

describe('simulateMode', () => {
  it('is on only for SIMULATE=1', () => {
    expect(simulateMode({ SIMULATE: '1' })).toBe(true);
    for (const value of [undefined, '', '0', 'true', 'yes', ' 1']) expect(simulateMode({ SIMULATE: value })).toBe(false);
    expect(simulateMode({})).toBe(false);
  });
});

describe('simulationDir', () => {
  it('is the simulation folder inside the data folder', () => {
    expect(simulationDir('/data')).toBe('/data/simulation');
    expect(simulationDir(serverData)).toBe(resolve(serverData, 'simulation'));
  });
});

describe('the drivers of each mode', () => {
  const withDevice = (driver: string): Config => ({
    ...emptyConfig(),
    devices: [{ id: 'd1', name: 'Box', driver, settings: {} }],
  });

  it('refuses a config naming the simulated driver outside test mode', () => {
    expect(() => parseConfig(withDevice('simulated'), driverInfos(false))).toThrow('unknown driver');
  });

  it('refuses a config naming a real driver in test mode', () => {
    expect(() => parseConfig(withDevice('aseries'), driverInfos(true))).toThrow('unknown driver');
    expect(parseConfig(withDevice('simulated'), driverInfos(true)).devices).toHaveLength(1);
  });
});
