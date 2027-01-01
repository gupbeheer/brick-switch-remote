import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ASERIES_INFO } from './aseries/info.ts';
import { defaults } from './fields.ts';
import { DRIVER_INFOS } from './index.ts';
import { JMC_INFO } from './jmc/info.ts';
import { MQTT_INFO } from './mqtt/info.ts';
import { POWERED_UP_INFO } from './poweredUp/info.ts';
import { SIMULATED_INFO } from './simulated/info.ts';
import { XINLIJIE_INFO } from './xinlijie/info.ts';

describe('driver infos', () => {
  it('lists poweredUp, jmc, aseries, xinlijie and mqtt', () => {
    expect(DRIVER_INFOS).toEqual([POWERED_UP_INFO, JMC_INFO, ASERIES_INFO, XINLIJIE_INFO, MQTT_INFO]);
    expect(DRIVER_INFOS.map((info) => info.id)).toEqual(['poweredUp', 'jmc', 'aseries', 'xinlijie', 'mqtt']);
  });

  it.each(DRIVER_INFOS)('$id has train and switch fields only for its roles', (info) => {
    expect(info.trainFields.length > 0).toBe(info.roles.includes('train'));
    expect(info.switchFields.length > 0).toBe(info.roles.includes('switch'));
  });

  it('has light fields only for the light role', () => {
    for (const info of DRIVER_INFOS) expect(info.lightFields.length > 0).toBe(info.roles.includes('light'));
    expect(POWERED_UP_INFO.lightFields).toEqual([]);
  });

  it.each([...DRIVER_INFOS, SIMULATED_INFO])('$id has sensor fields only for the sensor role', (info) => {
    expect(info.sensorFields.length > 0).toBe(info.roles.includes('sensor'));
  });

  it('has the roles, fields and actions of each driver', () => {
    const summary = DRIVER_INFOS.map((info) => ({
      roles: info.roles,
      driver: info.driverFields.map((field) => field.key),
      device: info.deviceFields.map((field) => field.key),
      train: info.trainFields.map((field) => field.key),
      switch: info.switchFields.map((field) => field.key),
      sensor: info.sensorFields.map((field) => field.key),
      deviceActions: info.deviceActions,
      driverActions: info.driverActions,
    }));
    expect(summary).toEqual([
      { roles: ['train'], driver: [], device: ['hubId'], train: ['port'], switch: [], sensor: [], deviceActions: ['connect'], driverActions: ['scan'] },
      {
        roles: ['train', 'switch', 'light'],
        driver: [],
        device: ['hubId', 'outputs'],
        train: ['output', 'reverse'],
        switch: ['output', 'power', 'ms', 'straightIsForward'],
        sensor: [],
        deviceActions: ['connect'],
        driverActions: ['scan'],
      },
      {
        roles: ['train', 'switch', 'light'],
        driver: [],
        device: [],
        train: ['output', 'reverse'],
        switch: ['output', 'power', 'ms', 'straightIsForward'],
        sensor: [],
        deviceActions: ['pair'],
        driverActions: [],
      },
      {
        roles: ['train', 'switch', 'light'],
        driver: [],
        device: [],
        train: ['output', 'reverse'],
        switch: ['output', 'power', 'ms', 'straightIsForward'],
        sensor: [],
        deviceActions: ['pair'],
        driverActions: [],
      },
      {
        roles: ['switch', 'light', 'sensor'],
        driver: ['boardPassword'],
        device: ['board', 'answerMs'],
        train: [],
        switch: ['index'],
        sensor: ['index'], deviceActions: [],
        driverActions: [],
      },
    ]);
  });

  it('has the defaults of the spec', () => {
    expect(defaults(POWERED_UP_INFO.trainFields)).toEqual({ port: 'A' });
    expect(defaults(ASERIES_INFO.trainFields)).toEqual({ output: 'A', reverse: false });
    expect(defaults(ASERIES_INFO.switchFields)).toEqual({ output: 'A', power: 60, ms: 50, straightIsForward: true });
    expect(defaults(XINLIJIE_INFO.switchFields)).toEqual({ output: 'A', power: 60, ms: 100, straightIsForward: true });
    expect(defaults(MQTT_INFO.driverFields)).toEqual({ boardPassword: '' });
    expect(defaults(MQTT_INFO.deviceFields)).toEqual({ board: '', answerMs: 2000 });
    expect(defaults(MQTT_INFO.switchFields)).toEqual({ index: 0 });
    expect(defaults(MQTT_INFO.lightFields)).toEqual({ light: 0 });
    expect(defaults(MQTT_INFO.sensorFields)).toEqual({ index: 0 });
  });

  it('offers outputs A to D on A Series boxes', () => {
    for (const fields of [ASERIES_INFO.trainFields, ASERIES_INFO.switchFields, ASERIES_INFO.lightFields]) {
      expect(fields.find((field) => field.key === 'output')).toMatchObject({ options: ['A', 'B', 'C', 'D'] });
    }
  });

  // The web page imports these, so they must not pull server code in.
  it.each(['types.ts', 'fields.ts', 'poweredUp/info.ts', 'jmc/info.ts', 'aseries/info.ts', 'xinlijie/info.ts', 'mqtt/info.ts', 'simulated/info.ts'])(
    '%s imports only types',
    async (file) => {
      const text = await readFile(new URL(file, import.meta.url), 'utf8');
      const imports = text.split('\n').filter((line) => /^\s*(import|export .* from)\b/.test(line));
      for (const line of imports) expect(line).toMatch(/^(import|export) type /);
    },
  );
});
