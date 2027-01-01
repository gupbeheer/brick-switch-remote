import { describe, expect, it } from 'vitest';
import { sensorFieldsOf } from '../../../server/src/drivers/fields.ts';
import { DRIVER_INFOS, driverInfos } from '../../../server/src/drivers/index.ts';
import en from './en.json' with { type: 'json' };
import nl from './nl.json' with { type: 'json' };

describe('driver labels', () => {
  it.each([...DRIVER_INFOS, ...driverInfos(true)].map((info) => [info.id, info] as const))('%s has every label in both languages', (id, info) => {
    // A new driver has to list its statuses, or their labels go unchecked.
    expect(info.statuses?.length).toBeGreaterThan(0);
    const fields = [...info.driverFields, ...info.deviceFields, ...info.trainFields, ...info.switchFields, ...info.lightFields];
    const keys = [
      'name',
      ...fields.map((field) => `fields.${field.key}`),
      ...(info.roles.includes('sensor') ? sensorFieldsOf(info) : []).map((field) => `sensorFields.${field.key}`),
      ...info.statuses!.map((status) => `status.${status}`),
      ...[...info.deviceActions, ...info.driverActions].map((action) => `actions.${action}`),
      ...fields.flatMap((field) =>
        field.type === 'choice' ? field.options.map((option) => `options.${field.key}.${option}`) : [],
      ),
    ].map((key) => `drivers.${id}.${key}`);
    for (const texts of [en, nl] as Record<string, string>[]) {
      expect(keys.filter((key) => !texts[key])).toEqual([]);
    }
  });
});

describe('A Series in Dutch', () => {
  it('is a "kast", like elsewhere', () => {
    expect(nl['drivers.aseries.name']).toBe('A Series-kast');
  });
});
