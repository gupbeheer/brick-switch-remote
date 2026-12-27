// A clock that can run faster than another one, for test mode. A change of speed also
// applies to the timers that are already waiting.
import type { Clock } from './positions.ts';

export const SPEED_UPS = [1, 2, 5, 10] as const;
export type SpeedUp = (typeof SPEED_UPS)[number];

interface ScaledTimer {
  /** In this clock's time. */
  at: number;
  fn: () => void;
  baseHandle: unknown;
}

export class ScaledClock implements Clock {
  private readonly base: Clock;
  private speed: SpeedUp;
  /** This clock and the base clock at the last change of speed. */
  private since: number;
  private baseSince: number;
  /** Waiting timers, in the order they were set. */
  private readonly timers = new Set<ScaledTimer>();

  constructor(base: Clock, factor: SpeedUp = 1) {
    this.base = base;
    this.speed = factor;
    this.baseSince = base.now();
    this.since = this.baseSince;
  }

  get factor(): SpeedUp {
    return this.speed;
  }

  setFactor(factor: SpeedUp): void {
    const baseNow = this.base.now();
    this.since += (baseNow - this.baseSince) * this.speed;
    this.baseSince = baseNow;
    this.speed = factor;
    // In the order they were set, so timers that are due together keep that order.
    for (const timer of this.timers) {
      this.base.clearTimeout(timer.baseHandle);
      this.schedule(timer);
    }
  }

  now(): number {
    return this.since + (this.base.now() - this.baseSince) * this.speed;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const timer: ScaledTimer = { at: this.now() + Math.max(0, ms), fn, baseHandle: undefined };
    this.timers.add(timer);
    this.schedule(timer);
    return timer;
  }

  clearTimeout(handle: unknown): void {
    const timer = handle as ScaledTimer;
    if (this.timers.delete(timer)) this.base.clearTimeout(timer.baseHandle);
  }

  private schedule(timer: ScaledTimer): void {
    timer.baseHandle = this.base.setTimeout(() => {
      this.timers.delete(timer);
      timer.fn();
    }, Math.max(0, timer.at - this.now()) / this.speed);
  }
}
