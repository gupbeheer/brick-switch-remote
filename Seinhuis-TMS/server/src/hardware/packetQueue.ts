import type { Radio } from './advertiser.ts';

/** A packet, or how to build it at the moment it goes on the air. */
type Packet = readonly string[] | (() => readonly string[]);

const build = (packet: Packet) => (typeof packet === 'function' ? packet() : packet);

interface Step {
  uuids: Packet;
  ms: number;
}

// Shared by all jobs that were added before the same cancel.
interface Token {
  cancelled: boolean;
  wake?: () => void;
}

// The only caller of the advertiser: jobs take turns, so no two calls overlap.
export class PacketQueue {
  #advertiser: Radio;
  #tail: Promise<unknown> = Promise.resolve();
  #token: Token = { cancelled: false };
  /** The packet on the air may no longer be what it would be built as now. */
  #stale = false;
  #onStale?: () => void;

  constructor(advertiser: Radio) {
    this.#advertiser = advertiser;
  }

  // Holds each packet for its time, then leaves the idle packet on the air. `failed` is called
  // before the idle packet is put back, so that it can change what that packet holds.
  run(steps: Step[], idle: Packet, failed?: () => void): Promise<void> {
    const token = this.#token;
    return this.#enqueue(async () => {
      const check = () => {
        if (token.cancelled) throw new Error('cancelled');
      };
      check();
      try {
        for (const { uuids, ms } of steps) {
          this.#stale = false;
          await this.#advertiser.advertise(build(uuids));
          check();
          await this.#hold(uuids, ms, token, check);
          check();
        }
        await this.#advertiser.advertise(build(idle));
        check();
      } catch (error) {
        // cancel() sends its own idle packet, and its "superseded" is no failure.
        check();
        failed?.();
        await this.#restore(build(idle));
        throw error;
      }
    });
  }

  // Whether the idle packet has to stay on the air when other boxes use the same radio.
  keep(on: boolean): void {
    this.#advertiser.keep?.(on);
  }

  // Has the packet that is being held built and sent again, if it is a built one. How long it
  // is held does not change.
  refresh(): void {
    this.#stale = true;
    this.#onStale?.();
  }

  async #hold(packet: Packet, ms: number, token: Token, check: () => void): Promise<void> {
    const over = this.#sleep(ms, token).then(() => true);
    try {
      if (typeof packet !== 'function') {
        await over;
        return;
      }
      const stale = () =>
        new Promise<boolean>((resolve) => {
          if (this.#stale) resolve(false);
          else this.#onStale = () => resolve(false);
        });
      while (!(await Promise.race([over, stale()]))) {
        check();
        this.#stale = false;
        await this.#advertiser.advertise(packet());
        check();
      }
    } finally {
      this.#onStale = undefined;
      // Ends a timer left by a failure, which would else disturb the sleep of a later job.
      token.wake?.();
    }
  }

  // Drops all jobs added so far and puts the idle packet on the air.
  cancel(idle: readonly string[]): Promise<void> {
    this.#token.cancelled = true;
    this.#token.wake?.();
    this.#token = { cancelled: false };
    // Not tied to a token: a later cancel must not cancel this one.
    return this.#enqueue(async () => {
      try {
        await this.#advertiser.advertise(idle);
      } catch (error) {
        await this.#restore(idle);
        throw error;
      }
    });
  }

  // Takes a half-sent packet off the air. Idle moves nothing, so sending it again is safe.
  async #restore(idle: readonly string[]): Promise<void> {
    await this.#advertiser.advertise(idle).catch(() => {});
  }

  // Ends early when the token is cancelled.
  #sleep(ms: number, token: Token): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        token.wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      token.wake = done;
    });
  }

  #enqueue(task: () => Promise<void>): Promise<void> {
    const result = this.#tail.then(task);
    this.#tail = result.catch(() => {});
    return result;
  }
}
