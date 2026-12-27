// Test mode: fires the sensors of a leg when a train with a set speed error would pass them.
// Only type imports: main.ts loads this file, and test mode reaches no hardware code.
import type { Clock } from '../../engine/positions.ts';
import type { SensorPass } from '../../engine/sensors.ts';

/** A leg being simulated: true pass times count from its departure, with the factor it had then. */
interface SimulatedLeg {
  departedAt: number;
  factor: number;
  /** Per sensor still to fire: its pass time and timer. */
  timers: Map<string, { at: number; handle: unknown }>;
  fired: Set<string>;
}

export class SensorSimulation {
  private readonly clock: Clock;
  private readonly hit: (sensorId: string) => void;
  /**
   * Per train, how much longer than its times it takes: 1.2 is 20% slower. It is the train's
   * true speed, so accepted new times divide it, and the train stays as fast as it was.
   */
  private readonly factors = new Map<string, number>();
  private readonly legs = new Map<string, SimulatedLeg>();

  constructor(clock: Clock, hit: (sensorId: string) => void) {
    this.clock = clock;
    this.hit = hit;
  }

  /** Sets the error afresh, in percent: positive is slower. Counts from the next departure. */
  setError(trainId: string, percent: number): void {
    this.factors.set(trainId, 1 + percent / 100);
  }

  /** The train's times were multiplied by `ratio`: it is that much less off them. */
  scale(trainId: string, ratio: number): void {
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    this.factors.set(trainId, this.factorOf(trainId) / ratio);
  }

  factorOf(trainId: string): number {
    return this.factors.get(trainId) ?? 1;
  }

  /** How much slower (positive) than its current times the train runs, in percent. */
  errorOf(trainId: string): number {
    return (this.factorOf(trainId) - 1) * 100;
  }

  /** Replaces the leg the train was on. */
  departed(trainId: string, passes: readonly SensorPass[]): void {
    this.ended(trainId);
    const leg: SimulatedLeg = { departedAt: this.clock.now(), factor: this.factorOf(trainId), timers: new Map(), fired: new Set() };
    this.legs.set(trainId, leg);
    for (const pass of passes) this.schedule(leg, pass);
  }

  /**
   * The leg's passes changed (the drawing was saved): sensors gone or moved are dropped, new ones
   * fire if their true time is still to come. A sensor that fired does not fire again.
   */
  passesChanged(trainId: string, passes: readonly SensorPass[]): void {
    const leg = this.legs.get(trainId);
    if (!leg) return;
    for (const [sensorId, { at, handle }] of leg.timers) {
      if (passes.some((p) => p.sensorId === sensorId && p.at === at)) continue;
      this.clock.clearTimeout(handle);
      leg.timers.delete(sensorId);
    }
    for (const pass of passes) {
      if (leg.fired.has(pass.sensorId) || leg.timers.has(pass.sensorId)) continue;
      this.schedule(leg, pass);
    }
  }

  ended(trainId: string): void {
    for (const { handle } of this.legs.get(trainId)?.timers.values() ?? []) this.clock.clearTimeout(handle);
    this.legs.delete(trainId);
  }

  private schedule(leg: SimulatedLeg, { sensorId, at }: SensorPass): void {
    const due = leg.departedAt + at * leg.factor - this.clock.now();
    // Already behind the train.
    if (due < 0) return;
    const handle = this.clock.setTimeout(() => {
      leg.timers.delete(sensorId);
      leg.fired.add(sensorId);
      this.hit(sensorId);
    }, due);
    leg.timers.set(sensorId, { at, handle });
  }
}
