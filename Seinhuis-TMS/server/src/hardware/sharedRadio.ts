import type { Radio } from './advertiser.ts';

/** How long a changed packet stays on the air before the packet of another kind of box replaces it. */
export const SLOT_MS = 100;

interface Port {
  /** What this kind of box should hear now. */
  packet?: readonly string[];
  /** Whether it has to keep hearing it. */
  kept: boolean;
}

interface Request {
  port: Port;
  uuids: readonly string[];
  at: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/**
 * Lets several kinds of broadcast boxes use the one advertisement a Bluetooth adapter sends.
 * Each kind gets a port. A change goes on the air at once, unless a change for another kind has
 * not had its time yet: else a Stop could be replaced before its box heard it. With no changes,
 * the kept packets take turns, as a box that hears nothing for long switches itself off.
 * Only one port in use works as if the radio were not shared.
 */
export class SharedRadio {
  #radio: Radio;
  #ports: Port[] = [];
  #waiting: Request[] = [];
  #onAir: Port | null = null;
  #since = 0;
  /** The packet on the air is a change, not just a turn. */
  #changed = false;
  #busy = false;
  #timer: NodeJS.Timeout | undefined;

  constructor(radio: Radio) {
    this.#radio = radio;
  }

  port(): Radio {
    const port: Port = { kept: false };
    this.#ports.push(port);
    return {
      advertise: (uuids) =>
        new Promise((resolve, reject) => {
          this.#waiting.push({ port, uuids: [...uuids], at: Date.now(), resolve, reject });
          this.#next();
        }),
      keep: (on) => {
        port.kept = on;
        this.#next();
      },
    };
  }

  /** Sends what is due now, or sets a timer for it. */
  #next(): void {
    if (this.#busy) return;
    clearTimeout(this.#timer);
    const now = Date.now();
    const other = this.#waiting.find((request) => request.port !== this.#onAir);
    if (other) {
      // Changes for the box on the air start its time again, so there is a limit to the wait.
      const due = this.#changed ? Math.min(this.#since + SLOT_MS, other.at + 2 * SLOT_MS) : now;
      if (now >= due) return void this.#change(other);
      this.#timer = setTimeout(() => this.#next(), due - now);
    }
    const own = this.#waiting.find((request) => request.port === this.#onAir);
    if (own) return void this.#change(own);
    if (other) return;
    const turn = this.#turn();
    if (!turn) return;
    const due = this.#since + SLOT_MS;
    if (now >= due) void this.#send(turn, turn.packet!, false).catch(() => {});
    else this.#timer = setTimeout(() => this.#next(), due - now);
  }

  /** The kept port after the one on the air, if there is another. */
  #turn(): Port | undefined {
    const start = this.#onAir ? this.#ports.indexOf(this.#onAir) + 1 : 0;
    const order = [...this.#ports.slice(start), ...this.#ports.slice(0, start)];
    return order.find((port) => port !== this.#onAir && port.kept && port.packet);
  }

  async #change(request: Request): Promise<void> {
    const { port, uuids, resolve, reject } = request;
    this.#waiting.splice(this.#waiting.indexOf(request), 1);
    port.packet = uuids;
    try {
      await this.#send(port, uuids, true, () => {
        // Reported as failed, so it must not come on with a later turn.
        port.packet = undefined;
      });
      resolve();
    } catch (error) {
      reject(error);
    }
  }

  async #send(port: Port, uuids: readonly string[], changed: boolean, failed?: () => void): Promise<void> {
    this.#busy = true;
    try {
      await this.#radio.advertise(uuids);
      this.#onAir = port;
      this.#changed = changed;
    } catch (error) {
      failed?.();
      // What is on the air is not known now.
      this.#onAir = null;
      this.#changed = false;
      throw error;
    } finally {
      this.#since = Date.now();
      this.#busy = false;
      // After the caller's own next packet, if it has one ready.
      setImmediate(() => this.#next());
    }
  }
}
