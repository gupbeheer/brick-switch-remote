import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAdvertiser } from './advertiser.ts';
import type { Advertiser } from './advertiser.ts';
import { PAIRING, STOP, packet } from './aSeries.ts';
import { ASeriesBox } from './aSeriesBox.ts';
import { PacketQueue } from './packetQueue.ts';

let advertiser: FakeAdvertiser;
let queue: PacketQueue;
let box: ASeriesBox;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  advertiser = new FakeAdvertiser();
  queue = new PacketQueue(advertiser);
  box = new ASeriesBox(queue);
});

afterEach(() => {
  vi.useRealTimers();
});

const sent = () => advertiser.sent.map((s) => s.uuids);

// Pairs and forgets what that sent, so a test starts from an empty log.
async function pairBox(): Promise<void> {
  const done = box.pair();
  await vi.advanceTimersByTimeAsync(3500);
  await done;
  advertiser.sent = [];
  vi.setSystemTime(0);
}

describe('ASeriesBox', () => {
  it('pairs with the pairing packet for 3500 ms, then stop', async () => {
    const done = box.pair();
    await vi.advanceTimersByTimeAsync(3499);
    expect(sent()).toEqual([PAIRING]);
    expect(box.paired).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(advertiser.sent).toEqual([
      { at: 0, uuids: PAIRING },
      { at: 3500, uuids: STOP },
    ]);
    expect(box.paired).toBe(true);
  });

  it('rejects a pulse before pairing and sends nothing', async () => {
    await expect(box.pulse('A', 60, 50)).rejects.toThrow('box not paired');
    expect(sent()).toEqual([]);
  });

  it('sends the pulse packet, then stop after the run time', async () => {
    await pairBox();
    const done = box.pulse('A', 60, 50);
    await vi.advanceTimersByTimeAsync(50);
    await done;
    expect(advertiser.sent).toEqual([
      { at: 0, uuids: packet(60, 0) },
      { at: 50, uuids: STOP },
    ]);
  });

  it('sends two pulses one after the other', async () => {
    await pairBox();
    const both = Promise.all([box.pulse('A', 60, 50), box.pulse('B', -60, 50)]);
    await vi.advanceTimersByTimeAsync(100);
    await both;
    expect(sent()).toEqual([packet(60, 0), STOP, packet(0, -60), STOP]);
  });

  it('cancel rejects a waiting pulse and ends on stop', async () => {
    await pairBox();
    const first = expect(box.pulse('A', 60, 50)).rejects.toThrow('cancelled');
    const second = expect(box.pulse('B', -60, 50)).rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(10);
    await queue.cancel(STOP);
    await first;
    await second;
    expect(advertiser.sent).toEqual([
      { at: 0, uuids: packet(60, 0) },
      { at: 10, uuids: STOP },
    ]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(advertiser.sent).toHaveLength(2);
  });

  it('runs pulses started after a cancel', async () => {
    await pairBox();
    const cancelled = queue.cancel(STOP);
    const done = box.pulse('A', 60, 50);
    await vi.advanceTimersByTimeAsync(50);
    await cancelled;
    await done;
    expect(sent()).toEqual([STOP, packet(60, 0), STOP]);
  });

  it('rejects the pulse on an advertiser failure and still runs the next', async () => {
    await pairBox();
    advertiser.failNext = true;
    const first = expect(box.pulse('A', 60, 50)).rejects.toThrow('advertise failed');
    const second = box.pulse('B', -60, 50);
    await vi.advanceTimersByTimeAsync(100);
    await first;
    await second;
    expect(sent()).toEqual([STOP, packet(0, -60), STOP]);
  });

  it('puts stop back on the air when the stop after a pulse fails', async () => {
    await pairBox();
    const done = expect(box.pulse('A', 60, 50)).rejects.toThrow('advertise failed');
    await vi.advanceTimersByTimeAsync(10);
    advertiser.failNext = true;
    await vi.advanceTimersByTimeAsync(40);
    await done;
    expect(sent()).toEqual([packet(60, 0), STOP]);
  });

  it('holds a too long pulse for 2000 ms', async () => {
    await pairBox();
    const done = box.pulse('A', 60, 5000);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(advertiser.sent.map((s) => s.at)).toEqual([0, 2000]);
  });

  it('holds a too short pulse for 10 ms', async () => {
    await pairBox();
    const done = box.pulse('A', 60, 1);
    await vi.advanceTimersByTimeAsync(10);
    await done;
    expect(advertiser.sent.map((s) => s.at)).toEqual([0, 10]);
  });
});

describe('PacketQueue', () => {
  it('waits for a pending advertise on cancel and reports it as cancelled', async () => {
    const calls: Array<readonly string[]> = [];
    let fail: (error: Error) => void = () => {};
    const slow: Advertiser = {
      advertise(uuids) {
        calls.push(uuids);
        if (calls.length > 1) return Promise.resolve();
        return new Promise((_, reject) => (fail = reject));
      },
      stop: () => Promise.resolve(),
    };
    const slowQueue = new PacketQueue(slow);
    const job = expect(slowQueue.run([{ uuids: PAIRING, ms: 50 }], STOP)).rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(0);
    const cancelled = slowQueue.cancel(STOP);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([PAIRING]);
    fail(new Error('superseded'));
    await job;
    await cancelled;
    expect(calls).toEqual([PAIRING, STOP]);
  });

  it('resolves both cancels when stop is pressed twice', async () => {
    await expect(Promise.all([queue.cancel(STOP), queue.cancel(STOP)])).resolves.toBeDefined();
    expect(sent()).toEqual([STOP, STOP]);
  });

  it('rejects cancel when stop cannot be sent', async () => {
    const broken: Advertiser = {
      advertise: () => Promise.reject(new Error('no radio')),
      stop: () => Promise.resolve(),
    };
    await expect(new PacketQueue(broken).cancel(STOP)).rejects.toThrow('no radio');
  });
});
