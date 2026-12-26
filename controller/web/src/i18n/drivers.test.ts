import { describe, expect, it } from 'vitest';
import { DRIVER_INFOS } from '../../../server/src/drivers/index.ts';
import en from './en.json' with { type: 'json' };
import nl from './nl.json' with { type: 'json' };

const STATUSES: Record<string, string[]> = {
  aseries: ['paired', 'notPaired'],
  poweredUp: ['connected', 'disconnected'],
  mqtt: ['online', 'offline'],
};

describe('driver labels', () => {
  it.each(DRIVER_INFOS.map((info) => [info.id, info] as const))('%s has every label in both languages', (id, info) => {
    const fields = [...info.driverFields, ...info.deviceFields, ...info.trainFields, ...info.switchFields];
    const keys = [
      'name',
      ...fields.map((field) => `fields.${field.key}`),
      ...STATUSES[id]!.map((status) => `status.${status}`),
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
