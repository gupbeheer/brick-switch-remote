import { PAIRING, STOP, packet } from './aSeries.ts';
import type { PacketQueue } from './packetQueue.ts';

const PAIRING_MS = 3500;
const MIN_PULSE_MS = 10;
const MAX_PULSE_MS = 2000;

export type Output = 'A' | 'B';

// One A Series switch box; all boxes share the queue.
export class ASeriesBox {
  #queue: PacketQueue;
  paired = false;

  constructor(queue: PacketQueue) {
    this.#queue = queue;
  }

  async pair(): Promise<void> {
    await this.#queue.run([{ uuids: PAIRING, ms: PAIRING_MS }], STOP);
    this.paired = true;
  }

  async pulse(output: Output, percent: number, ms: number): Promise<void> {
    if (!this.paired) throw new Error('box not paired');
    const uuids = output === 'A' ? packet(percent, 0) : packet(0, percent);
    const held = Math.max(MIN_PULSE_MS, Math.min(MAX_PULSE_MS, ms));
    await this.#queue.run([{ uuids, ms: held }], STOP);
  }
}
