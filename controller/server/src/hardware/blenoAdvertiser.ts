import type { Bleno } from '@stoprocent/bleno';
import type { Advertiser } from './advertiser.ts';

const POWER_ON_TIMEOUT_MS = 10000;
const RETRY_MS = 20;
const GIVE_UP_MS = 3000;

// The part of bleno's internal binding that is called directly, see startConfirmed.
type Bindings = { startAdvertising(name: string, serviceUuids: readonly string[]): void };

export class BlenoAdvertiser implements Advertiser {
  #ready: Promise<Bleno>;

  constructor() {
    this.#ready = this.#load();
    // A failure is reported by the next advertise or stop.
    this.#ready.catch(() => {});
  }

  async advertise(uuids: readonly string[]): Promise<void> {
    const bleno = await this.#ready;
    await bleno.stopAdvertisingAsync();
    await this.#startConfirmed(bleno, uuids);
  }

  async stop(): Promise<void> {
    const bleno = await this.#ready;
    await bleno.stopAdvertisingAsync();
  }

  // Loaded here and not at the top, so tests never load the native module.
  async #load(): Promise<Bleno> {
    const { default: bleno } = await import('@stoprocent/bleno');
    await bleno.waitForPoweredOnAsync(POWER_ON_TIMEOUT_MS);
    return bleno;
  }

  // bleno's mac binding silently ignores a start while CoreBluetooth still reports
  // that it is advertising (no callback, so a promise would never settle). That flag
  // can stay set for a moment after a stop, so the start is repeated until confirmed.
  #startConfirmed(bleno: Bleno, uuids: readonly string[]): Promise<void> {
    const { _bindings: bindings } = bleno as unknown as { _bindings: Bindings };
    return new Promise((resolve, reject) => {
      let tries = 0;
      let timer: NodeJS.Timeout | undefined;
      const done = (error?: Error | null) => {
        clearInterval(timer);
        bleno.removeListener('advertisingStart', done);
        if (error) reject(error);
        else resolve();
      };
      const attempt = () => {
        if (tries * RETRY_MS > GIVE_UP_MS) return done(new Error('advertising start never confirmed'));
        tries++;
        // Empty name: the UUIDs need the room in the 31-byte packet.
        bindings.startAdvertising('', uuids);
      };
      bleno.on('advertisingStart', done);
      timer = setInterval(attempt, RETRY_MS);
      attempt();
    });
  }
}
