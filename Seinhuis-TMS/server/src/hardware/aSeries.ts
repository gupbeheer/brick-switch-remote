// A Series packets: nine 16-bit service UUIDs, advertised in this order.
// Protocol: see Seinhuis/CLAUDE.md, section "Protocol: A Series".

import { checksum, toUuids } from "./uuidPacket.ts";

const STOP_DATA = [0x19c8, 0xb401, 0x4230, 0xfa27, 0x21c7, 0x94d2, 0x0abe, 0x86ed];
const PAIRING_DATA = [0x19c8, 0xb401, 0x4230, 0xfa27, 0x2123, 0x14d2, 0x8a3e, 0x62ed];

function finish(data: readonly number[]): string[] {
  return toUuids([...data, checksum(data) ^ 0x919c]);
}

export const PAIRING: readonly string[] = finish(PAIRING_DATA);
export const STOP: readonly string[] = finish(STOP_DATA);

// Speed step 0-7 for a speed in percent; direction is not included.
export function step(percent: number): number {
  const size = Math.min(100, Math.abs(percent));
  if (size === 0) return 0;
  return Math.max(1, Math.min(7, Math.round((size * 7) / 100)));
}

// Forward bit 8 plus the speed step, for a signed step.
const nibble = (signed: number): number => (signed > 0 ? signed | 0x8 : -signed);

// A and B share the high byte of UUID 6, C and D the low byte of UUID 7.
function build([a, b, c, d]: readonly number[]): string[] {
  const data = [...STOP_DATA];
  data[5]! ^= ((nibble(a!) << 4) | nibble(b!)) << 8;
  data[6]! ^= (nibble(c!) << 4) | nibble(d!);
  return finish(data);
}

// Speeds in percent for outputs A, B, C and D.
export function packet(...percents: number[]): string[] {
  const steps = [0, 1, 2, 3].map((i) => Math.sign(percents[i] ?? 0) * step(percents[i] ?? 0));
  let uuids = build(steps);
  // macOS drops repeated UUIDs, which would break the packet. A few combinations of speeds
  // with C or D give one; then the last running output goes one step (of 7) slower.
  while (new Set(uuids).size < uuids.length) {
    const last = steps.findLastIndex((value) => value !== 0);
    if (last < 0) break;
    steps[last]! -= Math.sign(steps[last]!);
    uuids = build(steps);
  }
  return uuids;
}
