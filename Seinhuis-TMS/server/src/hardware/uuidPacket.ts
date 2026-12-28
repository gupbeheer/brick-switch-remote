// What the packets of the broadcast boxes have in common: a list of 16-bit service UUIDs.

// CRC-16 (poly 0x1021, reflected, init 0) over the UUIDs as sent (little-endian).
// Each kind of box XORs it with its own constant.
export function checksum(data: readonly number[]): number {
  let crc = 0;
  for (const value of data) {
    for (const byte of [value & 0xff, value >> 8]) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
  }
  return crc;
}

export function toUuids(values: readonly number[]): string[] {
  return values.map((v) => v.toString(16).padStart(4, "0").toUpperCase());
}
