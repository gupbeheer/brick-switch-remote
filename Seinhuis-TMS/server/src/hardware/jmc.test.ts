import { expect, test } from 'vitest';
import { battery, command, command6 } from './jmc.ts';

const hex = (percents: number[]) => command(percents).toString('hex').toUpperCase().replace(/(..)(?=.)/g, '$1 ');

// The first two were captured from the original app.
test.each([
  [[0, 0, 0, 0], '5A 6B 02 00 05 00 00 00 00 01 CD'],
  [[0, 0, 100, 0], '5A 6B 02 00 05 00 00 01 FF 01 CD'],
  [[100, 0, 0, 0], '5A 6B 02 00 05 01 FF 00 00 01 CD'],
  [[-100, 0, 0, 0], '5A 6B 02 00 05 02 FF 00 00 01 CE'],
  [[0, 100, 0, 0], '5A 6B 02 00 05 04 FF 00 00 01 D0'],
  [[0, 0, 0, -100], '5A 6B 02 00 05 00 00 08 FF 01 D4'],
  [[20, -60, 0, 0], '5A 6B 02 00 05 09 99 00 00 01 6F'],
])('command for %j', (percents, expected) => {
  expect(hex(percents)).toBe(expected);
});

test('keeps speeds in range', () => {
  expect(command([250, 0, 0, 0])).toEqual(command([100, 0, 0, 0]));
  expect(command([-0, 0, 0, 0])).toEqual(command([0, 0, 0, 0]));
});

test('reads the battery from a report', () => {
  expect(battery(Buffer.from('5A6B010001551C', 'hex'))).toBe(0x55);
  expect(battery(Buffer.from('5A6B010001551D', 'hex'))).toBeNull();
  expect(battery(Buffer.from('5A6B', 'hex'))).toBeNull();
});

test('six outputs: E and F have a speed of their own', () => {
  expect(command6([0, 0, 0, 0, 100, -20]).toString('hex')).toBe('5a6b0200080000000001' + '09ff33' + '0b');
  expect(command6([100]).toString('hex')).toBe('5a6b02000801ff000001000000' + 'd0');
});
