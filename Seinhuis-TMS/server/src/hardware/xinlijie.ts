// Packets for the box of the "新立捷" (Xinlijie) app: thirteen 16-bit service UUIDs, in this order.
// Protocol: see Seinhuis/CLAUDE.md, section "Protocol: Xinlijie".
import { checksum, toUuids } from "./uuidPacket.ts";

// On the air a speed is 0x80 + speed, XOR a fixed byte per output (A, B, C, D).
const MASKS = [0x0a, 0xed, 0x39, 0x35];

export const PAIRING: readonly string[] = toUuids([
  0x08f9, 0xe249, 0x5ac7, 0x7c44, 0x9bcb, 0x8aec, 0xb96d, 0xdfb5, 0x3125, 0x1312, 0x1514, 0x1716, 0x1918,
]);

// Percent to -127...127.
export function speed(percent: number): number {
  return Math.trunc((Math.max(-100, Math.min(100, percent)) * 127) / 100);
}

function build(speeds: readonly number[]): string[] {
  const [a, b, c, d] = MASKS.map((mask, i) => (0x80 + speeds[i]!) ^ mask) as [number, number, number, number];
  const data = [0x08f9, 0xe249, 0x5ac7, 0x7c44, 0x9b53, (a << 8) | 0xec, (c << 8) | b, 0x0300 | d, 0xa92d];
  return toUuids([...data, checksum(data) ^ 0xda20, 0x1514, 0x1716, 0x1918]);
}

// Speeds in percent for outputs A, B, C and D.
export function packet(...percents: number[]): string[] {
  const speeds = MASKS.map((_, i) => speed(percents[i] ?? 0));
  let uuids = build(speeds);
  // macOS drops repeated UUIDs, which would break the packet. A few combinations of speeds
  // give one; then the last running output goes one step (of 127) slower.
  while (new Set(uuids).size < uuids.length) {
    const last = speeds.findLastIndex((value) => value !== 0);
    if (last < 0) break;
    speeds[last]! -= Math.sign(speeds[last]!);
    uuids = build(speeds);
  }
  return uuids;
}

export const STOP: readonly string[] = packet();
