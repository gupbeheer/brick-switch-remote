import type { Advertiser } from './advertiser.ts';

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
  #advertiser: Advertiser;
  #tail: Promise<unknown> = Promise.resolve();
  #token: Token = { cancelled: false };

  constructor(advertiser: Advertiser) {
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
          await this.#advertiser.advertise(build(uuids));
          check();
          await this.#sleep(ms, token);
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
