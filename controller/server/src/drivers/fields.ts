import type { DriverInfo, Field, Settings } from './types.ts';

const MAX_FOUND_LENGTH = 64;

/** The fields every sensor has, whatever its driver. */
export const SENSOR_FIELDS: readonly Field[] = [
  { key: 'debounceMs', type: 'number', min: 200, max: 10000, step: 100, unit: 'ms', default: 2000 },
];

export function sensorFieldsOf(info: Pick<DriverInfo, 'sensorFields'>): Field[] {
  return [...SENSOR_FIELDS, ...info.sensorFields];
}

// By code point, as the pattern counts them.
function length(value: string): number {
  return Array.from(value).length;
}

/** Why `value` is not allowed for `field`, or null. Never repeats the value: it may be a secret. */
function problem(field: Field, value: unknown): string | null {
  switch (field.type) {
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a number';
      if (value < field.min || value > field.max) return `must be ${field.min} to ${field.max}`;
      if (field.step === undefined) return null;
      // Decimal steps are not exact in binary.
      const steps = value / field.step;
      return Math.abs(steps - Math.round(steps)) < 1e-9 ? null : `must be a multiple of ${field.step}`;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'choice':
      return typeof value === 'string' && field.options.includes(value)
        ? null
        : `must be ${field.options.join(' or ')}`;
    case 'text':
      if (typeof value !== 'string') return 'must be text';
      if (value === '' && field.secret) return null; // not set
      // The length goes first, so the pattern never runs on a huge value.
      if (length(value) > field.maxLength) return `must be at most ${field.maxLength} characters`;
      return new RegExp(`^(?:${field.pattern})$`, 'u').test(value) ? null : `must match ${field.pattern}`;
    case 'found':
      if (typeof value !== 'string' || value === '') return 'must be chosen';
      return length(value) > MAX_FOUND_LENGTH ? `must be at most ${MAX_FOUND_LENGTH} characters` : null;
  }
}

/**
 * Checks `value` against `fields`. Unknown keys are dropped and missing ones take the default.
 * A secret given as "" keeps its value in `old`; null clears it.
 */
export function parseSettings(value: unknown, fields: readonly Field[], at: string, old?: Settings): Settings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${at}: must be an object`);
  const input = value as Record<string, unknown>;
  const settings: Settings = {};
  for (const field of fields) {
    let item: unknown = Object.hasOwn(input, field.key) ? input[field.key] : undefined;
    if (item === undefined) item = field.default;
    if (field.type === 'text' && field.secret) {
      if (item === null) item = '';
      else if (item === '') item = old?.[field.key] ?? '';
    }
    const reason = problem(field, item);
    if (reason !== null) throw new Error(`${at}.${field.key}: ${reason}`);
    settings[field.key] = item as Settings[string];
  }
  return settings;
}

export function defaults(fields: readonly Field[]): Settings {
  return Object.fromEntries(fields.map((field) => [field.key, field.default]));
}

/** A copy of `settings` without secret values, and the keys of the secrets that have one. */
export function blankSecrets(settings: Settings, fields: readonly Field[]): { settings: Settings; set: string[] } {
  const blanked = { ...settings };
  const set: string[] = [];
  for (const field of fields) {
    if (field.type !== 'text' || !field.secret || !Object.hasOwn(blanked, field.key)) continue;
    if (blanked[field.key] !== '') set.push(field.key);
    blanked[field.key] = '';
  }
  return { settings: blanked, set };
}
