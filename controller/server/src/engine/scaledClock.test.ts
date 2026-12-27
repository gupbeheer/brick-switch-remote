import { describe, expect, it } from 'vitest';
import { FakeClock } from './positions.ts';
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
});
