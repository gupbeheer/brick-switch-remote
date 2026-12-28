import { expect, test } from "vitest";
import { PAIRING, STOP, packet, step } from "./aSeries.ts";

test("stop and pairing packets", () => {
  expect(STOP.join(" ")).toBe("19C8 B401 4230 FA27 21C7 94D2 0ABE 86ED E3F9");
  expect(PAIRING.join(" ")).toBe("19C8 B401 4230 FA27 2123 14D2 8A3E 62ED E739");
  expect(packet(0, 0)).toEqual([...STOP]);
});

test("speed packet as captured on the real box", () => {
  expect(packet(60, 0).join(" ")).toBe("19C8 B401 4230 FA27 21C7 54D2 0ABE 86ED A88E");
});

test("speed step", () => {
  expect(step(0)).toBe(0);
  expect(step(1)).toBe(1);
  expect(step(60)).toBe(4);
  expect(step(-100)).toBe(7);
  expect(step(250)).toBe(7);
});

test("command byte per output and direction", () => {
  // high byte of UUID 6 = 0x94 XOR (nibbleA << 4 | nibbleB), nibble = forward bit 8 + step
  expect(packet(-60, 0)[5].slice(0, 2)).toBe((0x94 ^ 0x40).toString(16).toUpperCase());
  expect(packet(0, 100)[5].slice(0, 2)).toBe((0x94 ^ 0x0f).toString(16).toUpperCase());
});

// C and D were not captured but worked out from the stop packet; they work on the real box.
test("C and D sit in the low byte of UUID 7, and leave the rest alone", () => {
  // low byte of UUID 7 = 0xBE XOR (nibbleC << 4 | nibbleD)
  expect(packet(0, 0, -60, 0)[6]).toBe("0AFE");
  expect(packet(0, 0, 0, 100)[6]).toBe("0AB1");
  const both = packet(60, 0, 0, -60);
  expect(both.slice(0, 8).join(" ")).toBe("19C8 B401 4230 FA27 21C7 54D2 0ABA 86ED");
  expect(both[8]).not.toBe(packet(60, 0)[8]);
});

test("never repeats a UUID", () => {
  const speeds = Array.from({ length: 15 }, (_, i) => Math.round(((i - 7) * 100) / 7));
  const repeated: number[][] = [];
  for (const a of speeds) for (const b of speeds) for (const c of speeds) for (const d of speeds) {
    if (new Set(packet(a, b, c, d)).size !== 9) repeated.push([a, b, c, d]);
  }
  expect(repeated).toEqual([]);
  // C alone at full speed forward would give one, so it goes at step 6.
  expect(packet(0, 0, 100, 0)).toEqual(packet(0, 0, 86, 0));
});
