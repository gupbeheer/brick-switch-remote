import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serverText } from './serverText.ts';

const use = (language: string) => vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);

describe('serverText', () => {
  beforeEach(() => void use('nl'));
  afterEach(() => void vi.restoreAllMocks());

  it.each([
    ['waiting for the position of Points 1', 'wacht tot je de stand van Points 1 aangeeft'],
    ['waiting for the position of switch at 4, 2', 'wacht tot je de stand van wissel op 4, 2 aangeeft'],
    ['waiting for Station (Blue)', 'wacht op Station (Blue)'],
    ['Red, Green and Blue are waiting for each other', 'Red, Green en Blue wachten op elkaar'],
    ['no such train', 'deze trein bestaat niet'],
    ['Red: calibrate Station', 'Red: kalibreer Station'],
    ['Red: switch at 4, 2 has no motor linked', 'Red: aan de wissel op 4, 2 is geen motor toegewezen'],
    ['could not connect hub Loco: connect timed out', 'kan hub Loco niet verbinden: verbinden duurde te lang'],
    ['block Station is used by plan Red, signal S1', 'blok Station wordt gebruikt door plan Red, sein S1'],
    ['block (unnamed) is used by signal (unnamed)', 'blok (naamloos) wordt gebruikt door sein (naamloos)'],
    ['invalid config: trains[0].settings.power: must be 1 to 100', 'ongeldige instelling: trains[0].settings.power: moet 1 tot 100 zijn'],
    ['Box: outputs A and B share one speed, so they cannot serve two trains',
      'Box: uitgangen A en B delen één snelheid en kunnen daarom niet twee treinen aansturen'],
    ['Box: output E cannot serve a train and a light', 'Box: uitgang E kan niet een trein en een lamp aansturen'],
  ])('says %s in Dutch', (english, dutch) => {
    expect(serverText(english)).toBe(dutch);
  });

  it('leaves names alone', () => {
    expect(serverText('Salt and Pepper is not placed')).toBe('Salt and Pepper staat niet op de baan');
  });

  it('leaves a text it does not know as it is', () => {
    expect(serverText('listen EADDRINUSE: address already in use')).toBe('listen EADDRINUSE: address already in use');
  });

  it('leaves every text as it is in English', () => {
    use('en');
    expect(serverText('no such train')).toBe('no such train');
  });
});

/** Texts that reach no page, and the ends of sentences that are tested whole above. */
const INTERNAL = [/^advertising start never confirmed$/, /^MQTT_PORT must/, /^not allowed to publish/, /^X: X/, /^X cannot serve/,
  // Only the HTTP API gives these.
  /^X is being thrown$/, /^the position of X is unknown, set it/];

/** The texts in the server's code that can reach the page, with X for what is filled in. */
function serverMessages(): string[] {
  const root = join(import.meta.dirname, '../../../server/src');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.endsWith('contract.ts'));
  const says = /Error\(|report\(|refuse\(|invalid\(|problems\.(push|add)\(|error: |message: |emergencyStop\(|within\(|waiting for|warning = |'must be|`must be|^\s*[`']\$\{[^`]*(reserved by)/;
  const found = new Set<string>();
  for (const file of files) {
    for (const line of readFileSync(join(root, file), 'utf8').split('\n')) {
      if (!says.test(line) || /^\s*(\/\/|\*|\/\*)|console\./.test(line)) continue;
      // Nested templates first, so that what is filled in holds no quotes.
      let code = line;
      for (let before = ''; before !== code; ) {
        before = code;
        code = code.replace(/\$\{[^{}`]*(\{[^{}]*\}[^{}`]*)*\}/g, 'X');
      }
      for (const [, single, template] of code.matchAll(/'([^']*)'|`([^`]*)`/g)) {
        const text = single ?? template;
        if (/[a-z]{2,} [a-zX]|X [a-z]{2,}/.test(text) && !INTERNAL.some((rule) => rule.test(text))) found.add(text);
      }
    }
  }
  return [...found];
}

describe('the texts of the server', () => {
  beforeEach(() => void use('nl'));
  afterEach(() => void vi.restoreAllMocks());

  it('are all translated', () => {
    const messages = serverMessages();
    expect(messages.length).toBeGreaterThan(100);
    expect(messages.filter((text) => serverText(text) === text)).toEqual([]);
  });
});
