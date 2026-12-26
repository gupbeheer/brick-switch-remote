// A Series packets: nine 16-bit service UUIDs, advertised in this order.
// Protocol: see Seinhuis/CLAUDE.md, section "Protocol: A Series".

const STOP_DATA = [0x19c8, 0xb401, 0x4230, 0xfa27, 0x21c7, 0x94d2, 0x0abe, 0x86ed];
const PAIRING_DATA = [0x19c8, 0xb401, 0x4230, 0xfa27, 0x2123, 0x14d2, 0x8a3e, 0x62ed];

// CRC-16 (poly 0x1021, reflected, init 0) over the 16 data bytes as sent (little-endian), XOR 0x919C.
function finish(data: readonly number[]): string[] {
  let crc = 0;
  for (const value of data) {
    for (const byte of [value & 0xff, value >> 8]) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
  }
  return [...data, crc ^ 0x919c].map((v) => v.toString(16).padStart(4, "0").toUpperCase());
}

export const PAIRING: readonly string[] = finish(PAIRING_DATA);
export const STOP: readonly string[] = finish(STOP_DATA);

// Speed step 0-7 for a speed in percent; direction is not included.
export function step(percent: number): number {
  const size = Math.min(100, Math.abs(percent));
  if (size === 0) return 0;
  return Math.max(1, Math.min(7, Math.round((size * 7) / 100)));
}

// Forward bit 8 plus the speed step.
function nibble(percent: number): number {
  const s = step(percent);
  return s > 0 && percent > 0 ? s | 0x8 : s;
}

// Speeds in percent for outputs A and B.
export function packet(speedA: number, speedB: number): string[] {
  const command = (nibble(speedA) << 4) | nibble(speedB);
  const data = [...STOP_DATA];
  data[5] = ((0x94 ^ command) << 8) | (data[5] & 0x00ff);
  return finish(data);
}
