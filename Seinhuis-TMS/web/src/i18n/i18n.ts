import en from './en.json' with { type: 'json' };
import nl from './nl.json' with { type: 'json' };

export function language(): 'en' | 'nl' {
  return navigator.language.startsWith('nl') ? 'nl' : 'en';
}

/** The text for `key` in the browser's language, with `{name}` replaced by `vars.name`. */
export function t(key: string, vars: Record<string, string | number> = {}): string {
  const texts: Record<string, string> = language() === 'nl' ? nl : en;
  return (texts[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) => String(vars[name] ?? match));
}
