import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAdvertiser } from './advertiser.ts';
import type { Advertiser } from './advertiser.ts';
import { PAIRING, STOP, packet } from './aSeries.ts';
import { PacketQueue } from './packetQueue.ts';

let advertiser: FakeAdvertiser;
let queue: PacketQueue;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  advertiser = new FakeAdvertiser();
  queue = new PacketQueue(advertiser);
});

afterEach(() => {
  vi.useRealTimers();
});

const sent = () => advertiser.sent.map((s) => s.uuids);

const pulse = (uuids: string[], ms = 50) => queue.run([{ uuids, ms }], STOP);

describe('PacketQueue', () => {
  it('sends a packet, then the idle packet after its time', async () => {
    const done = pulse(packet(60, 0));
    await vi.advanceTimersByTimeAsync(50);
    await done;
    expect(advertiser.sent).toEqual([
      { at: 0, uuids: packet(60, 0) },
      { at: 50, uuids: STOP },
    ]);
  });

  it('runs two jobs one after the other', async () => {
    const both = Promise.all([pulse(packet(60, 0)), pulse(packet(0, -60))]);
    await vi.advanceTimersByTimeAsync(100);
    await both;
    expect(sent()).toEqual([packet(60, 0), STOP, packet(0, -60), STOP]);
  });

  it('cancel rejects a running and a waiting job and ends on stop', async () => {
    const first = expect(pulse(packet(60, 0))).rejects.toThrow('cancelled');
    const second = expect(pulse(packet(0, -60))).rejects.toThrow('cancelled');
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

  it('runs jobs started after a cancel', async () => {
    const cancelled = queue.cancel(STOP);
    const done = pulse(packet(60, 0));
    await vi.advanceTimersByTimeAsync(50);
    await cancelled;
    await done;
    expect(sent()).toEqual([STOP, packet(60, 0), STOP]);
  });

  it('rejects the job on an advertiser failure and still runs the next', async () => {
    advertiser.failNext = true;
    const first = expect(pulse(packet(60, 0))).rejects.toThrow('advertise failed');
    const second = pulse(packet(0, -60));
    await vi.advanceTimersByTimeAsync(100);
    await first;
    await second;
    expect(sent()).toEqual([STOP, packet(0, -60), STOP]);
  });

  it('puts stop back on the air when the stop after a packet fails', async () => {
    const done = expect(pulse(packet(60, 0))).rejects.toThrow('advertise failed');
    await vi.advanceTimersByTimeAsync(10);
    advertiser.failNext = true;
    await vi.advanceTimersByTimeAsync(40);
    await done;
    expect(sent()).toEqual([packet(60, 0), STOP]);
  });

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

  it('sends a built packet again on refresh, without changing how long it lasts', async () => {
    let speed = 50;
    const done = queue.run([{ uuids: () => packet(60, speed), ms: 50 }], STOP);
    await vi.advanceTimersByTimeAsync(20);
    speed = 0;
    queue.refresh();
    await vi.advanceTimersByTimeAsync(30);
    await done;
    expect(advertiser.sent).toEqual([
      { at: 0, uuids: packet(60, 50) },
      { at: 20, uuids: packet(60, 0) },
      { at: 50, uuids: STOP },
    ]);
  });

  it('leaves a fixed packet alone on refresh', async () => {
    const done = queue.run([{ uuids: PAIRING, ms: 50 }], STOP);
    await vi.advanceTimersByTimeAsync(20);
    queue.refresh();
    await vi.advanceTimersByTimeAsync(30);
    await done;
    expect(sent()).toEqual([PAIRING, STOP]);
  });

  it('can still cancel the next job at once after a refresh that failed', async () => {
    const first = expect(queue.run([{ uuids: () => packet(60, 0), ms: 50 }], STOP)).rejects.toThrow('advertise failed');
    const second = expect(pulse(packet(0, -60), 2000)).rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(20);
    advertiser.failNext = true;
    queue.refresh();
    await vi.advanceTimersByTimeAsync(100);
    await first;
    await queue.cancel(STOP);
    await second;
    expect(advertiser.sent.at(-1)).toEqual({ at: 120, uuids: STOP });
  });
});
