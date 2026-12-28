import { expect, test } from 'vitest';
import { PAIRING, STOP, packet, speed } from './xinlijie.ts';

// Speeds and the captured UUIDs 6 (A), 7 (C and B), 8 (D) and 10 (checksum) of the 新立捷 app.
test.each([
  [[0, 0, 0, 0], '8AEC B96D 03B5', 'AAEE'],
  [[100, 0, 0, 0], 'F5EC B96D 03B5', 'A256'],
  [[-100, 0, 0, 0], '0BEC B96D 03B5', 'B326'],
  [[-60, 0, 0, 0], '3EEC B96D 03B5', '95CF'],
  [[30, 0, 0, 0], 'ACEC B96D 03B5', '91A0'],
  [[0, 87, 0, 0], '8AEC B903 03B5', '14FD'],
  [[0, 15, 0, 0], '8AEC B97E 03B5', 'E423'],
  [[0, 0, 100, 0], '8AEC C66D 03B5', 'D5E1'],
  [[0, 0, -95, 0], '8AEC 316D 03B5', '7A9B'],
  [[0, 0, 0, 100], '8AEC B96D 03CA', '4252'],
  [[0, 0, 0, -77], '8AEC B96D 032A', 'F6D8'],
])('packet for %j as captured', (speeds, command, sum) => {
  expect(packet(...speeds).join(' ')).toBe(`08F9 E249 5AC7 7C44 9B53 ${command} A92D ${sum} 1514 1716 1918`);
});

test('stop and pairing packets', () => {
  expect(STOP).toEqual(packet(0, 0, 0, 0));
  expect(PAIRING.join(' ')).toBe('08F9 E249 5AC7 7C44 9BCB 8AEC B96D DFB5 3125 1312 1514 1716 1918');
});

test('speed keeps to the range', () => {
  expect([0, 1, 60, 250, -250].map(speed)).toEqual([0, 1, 76, 127, -127]);
});

test('never repeats a UUID', () => {
  const speeds = Array.from({ length: 11 }, (_, i) => i * 20 - 100);
  const repeated: number[][] = [];
  for (const a of speeds) for (const b of speeds) for (const c of speeds) for (const d of speeds) {
    if (new Set(packet(a, b, c, d)).size !== 13) repeated.push([a, b, c, d]);
  }
  expect(repeated).toEqual([]);
  // Speeds that would give one without the correction.
  expect(new Set(packet(77, 0, 0, -7)).size).toBe(13);
});
