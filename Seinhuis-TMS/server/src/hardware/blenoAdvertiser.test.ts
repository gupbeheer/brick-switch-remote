import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlenoAdvertiser, type BlenoLike } from './blenoAdvertiser.ts';

// Stands in for bleno: logs the calls and confirms a start only when `confirms` is set.
class FakeBleno extends EventEmitter implements BlenoLike {
  log: string[] = [];
  onAir: string | null = null;
  confirms = false;

  async waitForPoweredOnAsync(): Promise<void> {}

  async stopAdvertisingAsync(): Promise<void> {
    this.log.push('stop');
    this.onAir = null;
  }

  _bindings = {
    startAdvertising: (_name: string, uuids: readonly string[]) => {
      this.log.push(`start ${uuids.join()}`);
      if (!this.confirms) return;
      this.onAir = uuids.join();
      queueMicrotask(() => this.emit('advertisingStart'));
    },
  };
}

describe('BlenoAdvertiser', () => {
  let bleno: FakeBleno;
  let advertiser: BlenoAdvertiser;

  beforeEach(() => {
    vi.useFakeTimers();
    bleno = new FakeBleno();
    advertiser = new BlenoAdvertiser(bleno);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cancels a pending start on stop', async () => {
    const pending = expect(advertiser.advertise(['A'])).rejects.toThrow('superseded');
    await vi.advanceTimersByTimeAsync(50);
    await advertiser.stop();
    const calls = bleno.log.length;
    bleno.confirms = true;
    await vi.advanceTimersByTimeAsync(5000);
    await pending;
    expect(bleno.log.slice(calls)).toEqual([]);
    expect(bleno.log.at(-1)).toBe('stop');
    expect(bleno.onAir).toBeNull();
  });

  it.each([0, 50])('lets a newer advertise replace a pending one after %i ms', async (delay) => {
    const first = expect(advertiser.advertise(['A'])).rejects.toThrow('superseded');
    await vi.advanceTimersByTimeAsync(delay);
    bleno.confirms = true;
    const second = advertiser.advertise(['B']);
    await vi.advanceTimersByTimeAsync(5000);
    await first;
    await second;
    expect(bleno.onAir).toBe('B');
    expect(bleno.log.slice(bleno.log.indexOf('start B'))).not.toContain('start A');
  });

  it('gives up after 3 s and stops advertising', async () => {
    let settled = false;
    const result = advertiser.advertise(['A']).finally(() => (settled = true));
    const failed = expect(result).rejects.toThrow('advertising start never confirmed');
    await vi.advanceTimersByTimeAsync(2999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await failed;
    expect(bleno.log.at(-1)).toBe('stop');
    const calls = bleno.log.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(bleno.log.length).toBe(calls);
  });
});
