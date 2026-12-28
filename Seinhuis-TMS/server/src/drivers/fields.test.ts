import { describe, expect, it } from 'vitest';
import { blankSecrets, defaults, parseSettings, SENSOR_FIELDS, sensorFieldsOf } from './fields.ts';
import type { Field, Settings } from './types.ts';

const AT = 'devices[0].settings';
const number: Field = { key: 'power', type: 'number', min: 10, max: 100, step: 1, default: 60 };
const boolean: Field = { key: 'reverse', type: 'boolean', default: false };
const choice: Field = { key: 'port', type: 'choice', options: ['A', 'B'], default: 'A' };
const text: Field = { key: 'board', type: 'text', pattern: '[a-z]+', maxLength: 5, default: 'abc' };
const secret: Field = { key: 'pw', type: 'text', pattern: '.{8,64}', maxLength: 64, default: '', secret: true };
const found: Field = { key: 'hubId', type: 'found', default: '' };

const parse = (field: Field, value: unknown, old?: Settings): Settings =>
  parseSettings({ [field.key]: value }, [field], AT, old);
const refuses = (field: Field, value: unknown, reason: RegExp = /./) => {
  expect(() => parse(field, value)).toThrow(`${AT}.${field.key}: `);
  expect(() => parse(field, value)).toThrow(reason);
};

describe('parseSettings', () => {
  it('refuses a number out of range, off step or of another type', () => {
    for (const value of [9, 101, 1.5, 10.5, '60', null, NaN, Infinity]) refuses(number, value);
    expect(parse(number, 10)).toEqual({ power: 10 });
    expect(parse(number, 100)).toEqual({ power: 100 });
  });

  it('wants a whole multiple of the step', () => {
    const stepped: Field = { key: 'ms', type: 'number', min: 0, max: 1, step: 0.1, default: 0 };
    expect(parse(stepped, 0.3)).toEqual({ ms: 0.3 });
    refuses(stepped, 0.35);
    refuses({ ...number, step: 5 }, 12);
  });

  it('accepts any number in range without a step', () => {
    expect(parse({ key: 'ms', type: 'number', min: 0, max: 10, default: 0 }, 1.5)).toEqual({ ms: 1.5 });
  });

  it('refuses a boolean given as text', () => {
    refuses(boolean, 'true');
    expect(parse(boolean, true)).toEqual({ reverse: true });
  });

  it('refuses a choice that is not an option', () => {
    refuses(choice, 'C', /must be A or B/);
    expect(parse(choice, 'B')).toEqual({ port: 'B' });
  });

  it('wants text to match the whole pattern and fit the length', () => {
    for (const value of ['ab1', 'abcdef', '', 7]) refuses(text, value);
    expect(parse(text, 'abcde')).toEqual({ board: 'abcde' });
  });

  it('accepts an empty secret as not set', () => {
    expect(parse(secret, '')).toEqual({ pw: '' });
    expect(parse(secret, '', {})).toEqual({ pw: '' });
  });

  it('keeps the old secret on an empty value and clears it on null', () => {
    expect(parse(secret, '', { pw: 'abcdefgh' })).toEqual({ pw: 'abcdefgh' });
    expect(parse(secret, null, { pw: 'abcdefgh' })).toEqual({ pw: '' });
    expect(parse(secret, 'ijklmnop', { pw: 'abcdefgh' })).toEqual({ pw: 'ijklmnop' });
  });

  it('keeps the old secret when the key is missing', () => {
    expect(parseSettings({}, [secret], AT, { pw: 'abcdefgh' })).toEqual({ pw: 'abcdefgh' });
  });

  it('refuses a secret that does not match, without repeating it', () => {
    refuses(secret, 'abcdefg');
    expect(() => parse(secret, 'abcdefg')).not.toThrow(/abcdefg/);
  });

  it('wants a found item to be chosen', () => {
    refuses(found, '', /must be chosen/);
    refuses(found, 'x'.repeat(65));
    refuses(found, 3);
    expect(() => parseSettings({}, [found], AT)).toThrow(`${AT}.hubId: must be chosen`);
    expect(parse(found, 'hub-1')).toEqual({ hubId: 'hub-1' });
    expect(parse(found, 'x'.repeat(64))).toEqual({ hubId: 'x'.repeat(64) });
  });

  it('fills in defaults for missing keys', () => {
    expect(parseSettings({}, [number, boolean, choice, text, secret], AT)).toEqual({
      power: 60,
      reverse: false,
      port: 'A',
      board: 'abc',
      pw: '',
    });
  });

  it('drops unknown keys', () => {
    expect(parseSettings({ power: 20, extra: 1 }, [number], AT)).toEqual({ power: 20 });
  });

  it('refuses anything but an object', () => {
    for (const value of [null, undefined, [], 'x', 1]) {
      expect(() => parseSettings(value, [number], AT)).toThrow(`${AT}: must be an object`);
    }
  });
});

describe('defaults', () => {
  it('gives every field its default', () => {
    expect(defaults([number, choice, found])).toEqual({ power: 60, port: 'A', hubId: '' });
  });
});

describe('sensorFieldsOf', () => {
  it('sensorFieldsOf puts debounceMs first', () => {
    const indexField: Field = { key: 'index', type: 'number', min: 0, max: 31, step: 1, default: 0 };
    expect(sensorFieldsOf({ sensorFields: [indexField] }).map((field) => field.key)).toEqual(['debounceMs', 'index']);
    expect(defaults(SENSOR_FIELDS)).toEqual({ debounceMs: 2000 });
  });
});

describe('blankSecrets', () => {
  const fields: Field[] = [secret, { ...number, key: 'a' }];

  it('blanks secrets and names those that are set', () => {
    const settings = { pw: 'x', a: 1 };
    expect(blankSecrets(settings, fields)).toEqual({ settings: { pw: '', a: 1 }, set: ['pw'] });
    expect(settings.pw).toBe('x');
  });

  it('names no secret that is empty or missing', () => {
    expect(blankSecrets({ pw: '', a: 1 }, fields)).toEqual({ settings: { pw: '', a: 1 }, set: [] });
    expect(blankSecrets({ a: 1 }, fields)).toEqual({ settings: { a: 1 }, set: [] });
  });
});
