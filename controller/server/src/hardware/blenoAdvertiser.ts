import type { Advertiser } from './advertiser.ts';

const POWER_ON_TIMEOUT_MS = 10000;
const RETRY_MS = 20;
const GIVE_UP_MS = 3000;

// The members of bleno that are used here, so tests can pass a fake.
export interface BlenoLike {
  waitForPoweredOnAsync(timeout: number): Promise<void>;
  stopAdvertisingAsync(): Promise<void>;
  on(event: 'advertisingStart', listener: (error?: Error | null) => void): unknown;
  removeListener(event: 'advertisingStart', listener: (error?: Error | null) => void): unknown;
  // bleno's internal binding is called directly, see #startConfirmed.
  _bindings: { startAdvertising(name: string, serviceUuids: readonly string[]): void };
}

export class BlenoAdvertiser implements Advertiser {
  #ready: Promise<BlenoLike>;
  // Calls run one after another on this chain: bleno keeps only one stop callback.
  #tail: Promise<unknown> = Promise.resolve();
  // Counts the calls; an advertise that is no longer the newest one is superseded.
  #latest = 0;
  #cancelPending: (() => void) | undefined;

  constructor(bleno?: BlenoLike) {
    this.#ready = this.#load(bleno);
    // A failure is reported by the next advertise or stop.
    this.#ready.catch(() => {});
  }

  advertise(uuids: readonly string[]): Promise<void> {
    const call = this.#supersede();
    const superseded = () => call !== this.#latest;
    return this.#enqueue(async () => {
      const bleno = await this.#ready;
      if (superseded()) throw new Error('superseded');
      await bleno.stopAdvertisingAsync();
      if (superseded()) throw new Error('superseded');
      try {
        await this.#startConfirmed(bleno, uuids);
      } catch (error) {
        // Leave no half-started packet on air. When superseded, the newer call stops.
        if (!superseded()) await bleno.stopAdvertisingAsync().catch(() => {});
        throw error;
      }
    });
  }

  stop(): Promise<void> {
    this.#supersede();
    return this.#enqueue(async () => {
      const bleno = await this.#ready;
      await bleno.stopAdvertisingAsync();
    });
  }

  // Cancels a pending start right away, so it sends nothing more.
  #supersede(): number {
    this.#cancelPending?.();
    return ++this.#latest;
  }

  #enqueue(task: () => Promise<void>): Promise<void> {
    const result = this.#tail.then(task);
    this.#tail = result.catch(() => {});
    return result;
  }

  // Loaded here and not at the top, so tests never load the native module.
  async #load(injected?: BlenoLike): Promise<BlenoLike> {
    const bleno: BlenoLike =
      injected ??
      (await import('@stoprocent/bleno').then(
        ({ default: real }) => real as typeof real & Pick<BlenoLike, '_bindings'>,
      ));
    await bleno.waitForPoweredOnAsync(POWER_ON_TIMEOUT_MS);
    return bleno;
  }

  // bleno's mac binding silently ignores a start while CoreBluetooth still reports
  // that it is advertising (no callback, so a promise would never settle). That flag
  // can stay set for a moment after a stop, so the start is repeated until confirmed.
  #startConfirmed(bleno: BlenoLike, uuids: readonly string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      let tries = 0;
      let timer: NodeJS.Timeout | undefined;
      const done = (error?: Error | null) => {
        clearInterval(timer);
        bleno.removeListener('advertisingStart', done);
        this.#cancelPending = undefined;
        if (error) reject(error);
        else resolve();
      };
      const attempt = () => {
        if (tries * RETRY_MS > GIVE_UP_MS) return done(new Error('advertising start never confirmed'));
        tries++;
        try {
          // Empty name: the UUIDs need the room in the 31-byte packet.
          bleno._bindings.startAdvertising('', uuids);
        } catch (error) {
          done(error as Error);
        }
      };
      this.#cancelPending = () => done(new Error('superseded'));
      bleno.on('advertisingStart', done);
      timer = setInterval(attempt, RETRY_MS);
      attempt();
    });
  }
}
