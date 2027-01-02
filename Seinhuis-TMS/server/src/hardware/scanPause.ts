/** The stop at the end of a pulse needs the radio too. */
const RESUME_MS = 500;

/**
 * Pauses the scans for hubs while a switch is thrown. A scan takes radio time from the pulse,
 * which is short and not repeated: the switch may then not go all the way.
 */
export class ScanPause {
  #pulses = 0;
  #paused = false;
  #timer?: NodeJS.Timeout;
  #listeners: ((paused: boolean) => void)[] = [];

  onChange(cb: (paused: boolean) => void): void {
    this.#listeners.push(cb);
  }

  /** Runs the pulse, which starts within this call, with the scans paused. */
  async during(pulse: () => Promise<void>): Promise<void> {
    clearTimeout(this.#timer);
    this.#pulses++;
    this.#set(true);
    try {
      await pulse();
    } finally {
      if (--this.#pulses === 0) this.#timer = setTimeout(() => this.#set(false), RESUME_MS);
    }
  }

  #set(paused: boolean): void {
    if (paused === this.#paused) return;
    this.#paused = paused;
    for (const cb of this.#listeners) cb(paused);
  }
}
