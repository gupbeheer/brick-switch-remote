// A clock that can run faster than another one, for test mode. A change of speed also
// applies to the timers that are already waiting.
import type { Clock } from './positions.ts';

export const SPEED_UPS = [1, 2, 5, 10] as const;
export type SpeedUp = (typeof SPEED_UPS)[number];

interface ScaledTimer {
  /** In this clock's time. */
  at: number;
  fn: () => void;
}

/**
 * Timers run strictly in the order of their due time, and those due together in the order
 * they were set. One base timer waits for the earliest: separate ones can fire out of
 * order, because the base clock only times them to the millisecond.
 */
export class ScaledClock implements Clock {
  private readonly base: Clock;
  private speed: SpeedUp;
  /** This clock and the base clock at the last change of speed. */
  private since: number;
  private baseSince: number;
  /** Waiting timers, the next one to run first. */
  private readonly timers: ScaledTimer[] = [];
  /** The base timer, and the due time it waits for. */
  private armed: { handle: unknown; at: number } | undefined;
  private firing = false;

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
    this.arm(this.since);
  }

  now(): number {
    return this.since + (this.base.now() - this.baseSince) * this.speed;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const now = this.now();
    // NaN, too, counts as 0: a NaN due time would hold up every later timer.
    const timer: ScaledTimer = { at: now + (ms > 0 ? ms : 0), fn };
    const later = this.timers.findIndex((other) => other.at > timer.at);
    this.timers.splice(later < 0 ? this.timers.length : later, 0, timer);
    if (this.timers[0] === timer) this.arm(now);
    return timer;
  }

  clearTimeout(handle: unknown): void {
    const index = this.timers.indexOf(handle as ScaledTimer);
    if (index < 0) return;
    this.timers.splice(index, 1);
    if (index === 0) this.arm(this.now());
  }

  /** Waits for the first timer, instead of whatever was waited for before. */
  private arm(now: number): void {
    // While timers run, `fire` does this once they are done.
    if (this.firing) return;
    if (this.armed) this.base.clearTimeout(this.armed.handle);
    this.armed = undefined;
    const next = this.timers[0];
    if (!next) return;
    const handle = this.base.setTimeout(() => this.fire(next.at), Math.max(0, next.at - now) / this.speed);
    this.armed = { handle, at: next.at };
  }

  private fire(armedAt: number): void {
    this.armed = undefined;
    // The base timer may be a little early; what it waited for is due all the same.
    const due = Math.max(this.now(), armedAt);
    this.firing = true;
    try {
      while (this.timers[0] && this.timers[0].at <= due) this.timers.shift()!.fn();
    } finally {
      this.firing = false;
      this.arm(this.now());
    }
  }
}
