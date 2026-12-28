// Messages of the JG_JMC hubs (XP Block app, such as the XC-5). They use a connection:
// service FFF0, commands to FFF2 (write with response), reports on FFF1.
// Protocol: github.com/surak/brickremote (MIT), captures: github.com/ru320/StudRailMaster.
//
// Command: 5A 6B 02 00 05 dirAB speedAB dirCD speedCD 01 sum. In dir, 1 / 2 is A forward / backward
// and 4 / 8 is B forward / backward; C and D likewise. (StudRailMaster has B and D the other way
// round; the reverse settings cover that.) A and B share one speed (0-255), as do C and D.
// Report: 5A 6B 01 00 01 battery% sum. The sum is that of all bytes before it, modulo 256.

export const NAME_PREFIX = 'JG_JMC';
export const SERVICE = 'fff0';
export const REPORT = 'fff1';
export const COMMAND = 'fff2';

const sum = (bytes: readonly number[]) => bytes.reduce((total, byte) => total + byte, 0) & 0xff;

/** Percent to 0..255. */
function size(percent: number): number {
  return Math.round((Math.min(100, Math.abs(percent)) * 255) / 100);
}

/** Direction bits and the shared speed of two outputs; the higher speed wins. */
function pair(first: number, second: number): [number, number] {
  const [a, b] = [size(first), size(second)];
  const direction = (a ? (first > 0 ? 1 : 2) : 0) | (b ? (second > 0 ? 4 : 8) : 0);
  return [direction, Math.max(a, b)];
}

/** The command for a speed in percent (-100..100) on A, B, C and D. */
export function command(percents: readonly number[]): Buffer {
  const [a = 0, b = 0, c = 0, d = 0] = percents;
  const bytes = [0x5a, 0x6b, 0x02, 0x00, 0x05, ...pair(a, b), ...pair(c, d), 0x01];
  return Buffer.from([...bytes, sum(bytes)]);
}

/**
 * The longer command of hubs with six outputs, A to F: length 8, and dirEF speedE speedF before the
 * sum. From brickremote, which took it from the app's code. Tried on a real XC-5 (A and E); with the
 * shorter command that hub drives A to D at one speed only.
 */
export function command6(percents: readonly number[]): Buffer {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = percents;
  const bytes = [0x5a, 0x6b, 0x02, 0x00, 0x08, ...pair(a, b), ...pair(c, d), 0x01, pair(e, f)[0], size(e), size(f)];
  return Buffer.from([...bytes, sum(bytes)]);
}

/** The battery percentage in a report, or null when it is something else. */
export function battery(report: Uint8Array): number | null {
  const bytes = [...report];
  if (bytes.length !== 7 || bytes[0] !== 0x5a || bytes[1] !== 0x6b || bytes[2] !== 0x01) return null;
  return sum(bytes.slice(0, 6)) === bytes[6] ? bytes[5]! : null;
}
