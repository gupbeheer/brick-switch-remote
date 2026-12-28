import { describe, expect, it } from 'vitest';
import { FakeClock, systemClock, type Clock } from './positions.ts';
import { ScaledClock, SPEED_UPS, type SpeedUp } from './scaledClock.ts';

function setup(factor?: SpeedUp) {
  const base = new FakeClock();
  const clock = new ScaledClock(base, factor);
  const fired: string[] = [];
  const timer = (name: string, ms: number) =>
    clock.setTimeout(() => fired.push(`${name} ${base.now()} ${clock.now()}`), ms);
  return { base, clock, fired, timer };
}

describe('ScaledClock', () => {
  it('offers the speed-up factors and starts at 1', () => {
    expect(SPEED_UPS).toEqual([1, 2, 5, 10]);
    expect(setup().clock.factor).toBe(1);
  });

  it('runs time faster', () => {
    const { base, clock } = setup(5);
    const start = clock.now();
    base.advance(100);
    expect(clock.now() - start).toBe(500);
  });

  it('fires a timer after the scaled delay', () => {
    const { base, fired, timer } = setup(5);
    timer('a', 1000);
    base.advance(199);
    expect(fired).toEqual([]);
    base.advance(1);
    expect(fired).toEqual(['a 200 1000']);
  });

  it.each([Number.NaN, -5])('counts a delay of %s as 0, and later timers still fire', (ms) => {
    const { base, fired, timer } = setup(2);
    timer('a', ms);
    timer('b', 100);
    base.advance(0);
    expect(fired).toEqual(['a 0 0']);
    base.advance(50);
    expect(fired).toEqual(['a 0 0', 'b 50 100']);
  });

  it('speeds up a running timer', () => {
    const { base, clock, fired, timer } = setup(1);
    timer('a', 1000);
    base.advance(500);
    clock.setFactor(10);
    expect(clock.factor).toBe(10);
    base.advance(49);
    expect(fired).toEqual([]);
    base.advance(1);
    expect(fired).toEqual(['a 550 1000']);
  });

  it('slows down a running timer', () => {
    const { base, clock, fired, timer } = setup(10);
    timer('a', 1000);
    base.advance(50);
    clock.setFactor(1);
    base.advance(499);
    expect(fired).toEqual([]);
    base.advance(1);
    expect(fired).toEqual(['a 550 1000']);
  });

  it('keeps now() continuous across a change', () => {
    const { base, clock } = setup(2);
    base.advance(100);
    const before = clock.now();
    clock.setFactor(10);
    expect(clock.now()).toBe(before);
    base.advance(10);
    expect(clock.now()).toBe(before + 100);
  });

  it('cancels a timer before a change', () => {
    const { base, clock, fired, timer } = setup();
    clock.clearTimeout(timer('a', 1000));
    clock.setFactor(10);
    base.advance(2000);
    expect(fired).toEqual([]);
  });

  it('cancels a timer after a change', () => {
    const { base, clock, fired, timer } = setup();
    const handle = timer('a', 1000);
    base.advance(500);
    clock.setFactor(10);
    clock.clearTimeout(handle);
    base.advance(2000);
    expect(fired).toEqual([]);
  });

  it('keeps the order of timers across a change', () => {
    const { base, clock, fired, timer } = setup();
    timer('late', 800);
    timer('early', 400);
    timer('same', 800);
    base.advance(100);
    clock.setFactor(10);
    base.advance(100);
    expect(fired).toEqual(['early 130 400', 'late 170 800', 'same 170 800']);
  });

  it('runs a timer set inside a firing timer', () => {
    const { base, clock, fired, timer } = setup(2);
    clock.setTimeout(() => timer('nested', 100), 200);
    base.advance(150);
    expect(fired).toEqual(['nested 150 300']);
  });

  it('runs timers that are due together in the order they were set', () => {
    for (const factor of SPEED_UPS) {
      const { base, fired, timer } = setup(factor);
      for (const name of ['a', 'b', 'c', 'd']) timer(name, 100);
      base.advance(100);
      expect(fired.map((line) => line.split(' ')[0])).toEqual(['a', 'b', 'c', 'd']);
    }
  });

  it('keeps timers 1 ms apart in due order at 10x', () => {
    const { base, fired, timer } = setup(10);
    timer('second', 101);
    timer('first', 100);
    base.advance(20);
    expect(fired.map((line) => line.split(' ')[0])).toEqual(['first', 'second']);
  });

  it('keeps the exact order on real timers', async () => {
    // Time stands still while the timers are set, so their due order is known exactly.
    let held: number | undefined = systemClock.now();
    const base: Clock = { ...systemClock, now: () => held ?? systemClock.now() };
    const clock = new ScaledClock(base, 10);
    const delays = Array.from({ length: 200 }, (_, i) => 20 + ((i * 37) % 50) + (i % 3 === 0 ? 100 : 0));
    const fired: number[] = [];
    await new Promise<void>((done) => {
      delays.forEach((ms, i) =>
        clock.setTimeout(() => {
          if (fired.push(i) === delays.length) done();
        }, ms),
      );
      held = undefined;
    });
    const expected = delays.map((_, i) => i).sort((a, b) => delays[a]! - delays[b]! || a - b);
    expect(fired).toEqual(expected);
  }, 1000);
});
