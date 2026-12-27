// Test mode: fires the sensors of a leg when a train with a set speed error would pass them.
// Only type imports: main.ts loads this file, and test mode reaches no hardware code.
import type { Clock } from '../../engine/positions.ts';
import type { SensorPass } from '../../engine/sensors.ts';

export class SensorSimulation {
  private readonly clock: Clock;
  private readonly hit: (sensorId: string) => void;
  /** Per train, in percent: positive is slower than its times. */
  private readonly errors = new Map<string, number>();
  /** Per train, the timers of its current leg. */
  private readonly timers = new Map<string, unknown[]>();

  constructor(clock: Clock, hit: (sensorId: string) => void) {
    this.clock = clock;
    this.hit = hit;
  }

  /** Counts from the next departure. */
  setError(trainId: string, percent: number): void {
    this.errors.set(trainId, percent);
  }

  errorOf(trainId: string): number {
    return this.errors.get(trainId) ?? 0;
  }

  /** Replaces the leg the train was on. */
  departed(trainId: string, passes: readonly SensorPass[]): void {
    this.ended(trainId);
    const factor = 1 + this.errorOf(trainId) / 100;
    this.timers.set(
      trainId,
      passes.map(({ sensorId, at }) => this.clock.setTimeout(() => this.hit(sensorId), at * factor)),
    );
  }

  ended(trainId: string): void {
    for (const handle of this.timers.get(trainId) ?? []) this.clock.clearTimeout(handle);
    this.timers.delete(trainId);
  }
}
