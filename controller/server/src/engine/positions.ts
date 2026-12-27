// Tells the engine where trains are. This source goes by the clock; a sensor hit shifts its events.
import type { Schedule } from './timing.ts';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  // Monotonic, so setting the computer's clock does not disturb a running train.
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

interface FakeTimer {
  at: number;
  fn: () => void;
}

/** A clock for tests: time passes only through `advance`. */
export class FakeClock implements Clock {
  private time = 0;
  private timers: FakeTimer[] = [];

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const timer = { at: this.time + Math.max(0, ms), fn };
    this.timers.push(timer);
    return timer;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer !== handle);
  }

  /** Runs due timers in time order, including ones they schedule. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      let next: FakeTimer | undefined;
      for (const timer of this.timers) {
        if (timer.at <= end && (!next || timer.at < next.at)) next = timer;
      }
      if (!next) break;
      this.clearTimeout(next);
      this.time = next.at;
      next.fn();
    }
    this.time = end;
  }
}

export interface PositionEvents {
  entered(trainId: string, blockId: string, index: number): void;
  left(trainId: string, blockId: string, index: number): void;
  brake(trainId: string): void;
  atStop(trainId: string): void;
}

export interface PositionSource {
  /** Replaces what the train was following. */
  follow(trainId: string, schedule: Schedule, events: PositionEvents): void;
  cancel(trainId: string): void;
  /** Moves the events still to come by `deltaMs`; those then due happen at once, in order. */
  shift(trainId: string, deltaMs: number): void;
}

interface PendingEvent {
  /** When it is due, on the clock. */
  at: number;
  emit: () => void;
  handle?: unknown;
}

/** Emits the events of a schedule at its measured times, counted from `follow`. */
export class TimingSource implements PositionSource {
  private readonly clock: Clock;
  /** Per train, the events still to come, first due first. */
  private readonly pending = new Map<string, PendingEvent[]>();

  constructor(clock: Clock) {
    this.clock = clock;
  }

  follow(trainId: string, { entries, brakeAt, stopAt }: Schedule, events: PositionEvents): void {
    this.cancel(trainId);
    const due: [at: number, emit: () => void][] = [];
    // The first block is where the train already is. Entering the next block comes before
    // leaving the last one at the same time, so a train is never nowhere.
    for (const [index, { blockId, leaveAt }] of entries.entries()) {
      const next = entries[index + 1];
      if (next) due.push([next.enterAt, () => events.entered(trainId, next.blockId, index + 1)]);
      if (leaveAt !== null) due.push([leaveAt, () => events.left(trainId, blockId, index)]);
    }
    due.push([brakeAt, () => events.brake(trainId)]);
    due.push([
      stopAt,
      () => {
        // Forget this leg first: the handler may start the next one.
        this.pending.delete(trainId);
        events.atStop(trainId);
      },
    ]);
    // Stable, so events due at the same time keep the order above.
    due.sort((a, b) => a[0] - b[0]);
    const now = this.clock.now();
    const list: PendingEvent[] = due.map(([at, emit]) => ({ at: now + at, emit }));
    this.pending.set(trainId, list);
    this.scheduleAll(list, now);
  }

  cancel(trainId: string): void {
    for (const { handle } of this.pending.get(trainId) ?? []) this.clock.clearTimeout(handle);
    this.pending.delete(trainId);
  }

  shift(trainId: string, deltaMs: number): void {
    const list = this.pending.get(trainId);
    if (!list) return;
    for (const event of list) {
      this.clock.clearTimeout(event.handle);
      event.at += deltaMs;
    }
    while (list.length > 0 && list[0].at <= this.clock.now()) {
      this.fire(list, list[0]);
      // Its handler may have cancelled this leg or started another.
      if (this.pending.get(trainId) !== list) return;
    }
    this.scheduleAll(list, this.clock.now());
  }

  /**
   * (Re)sets the timers. All delays count from one `now`: the time may move while they are
   * set, and reading it per event would shuffle those due together.
   */
  private scheduleAll(list: PendingEvent[], now: number): void {
    for (const event of list) {
      // A handler may have shifted again and set one already.
      this.clock.clearTimeout(event.handle);
      event.handle = this.clock.setTimeout(() => this.fire(list, event), event.at - now);
    }
  }

  private fire(list: PendingEvent[], event: PendingEvent): void {
    this.clock.clearTimeout(event.handle);
    list.splice(list.indexOf(event), 1);
    event.emit();
  }
}
