import { afterEach, describe, expect, it, vi } from 'vitest';
import en from './en.json' with { type: 'json' };
import nl from './nl.json' with { type: 'json' };
import { t } from './i18n.ts';

describe('translations', () => {
  afterEach(() => void vi.restoreAllMocks());

  const language = (value: string) => vi.spyOn(navigator, 'language', 'get').mockReturnValue(value);

  it('has the same keys in English and Dutch, none empty', () => {
    expect(Object.keys(nl).sort()).toEqual(Object.keys(en).sort());
    for (const value of [...Object.values(en), ...Object.values(nl)]) expect(value.trim()).not.toBe('');
  });

  it('uses Dutch for any nl language and English otherwise', () => {
    language('nl-BE');
    expect(t('emergencyStop')).toBe('Noodstop');
    language('de');
    expect(t('emergencyStop')).toBe('Emergency stop');
  });

  it('fills in variables', () => {
    language('en');
    expect(t('battery', { percent: 80 })).toBe('Battery 80%');
  });
});
