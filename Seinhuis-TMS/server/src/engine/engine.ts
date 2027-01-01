// Runs trains over the drawn layout: where they stand, which blocks they hold, and their legs.
import type { Config } from '../config.ts';
import type { Position } from '../controller.ts';
import type { Step, Timing } from '../drivers/types.ts';
import { cellAt, cellLabel, neighbour, opposite, paths, points, type Cell, type Layout, type Point } from '../layout/geometry.ts';
import {
  blockOf, findRoute, nextBlock, placeKey, portKey, reversed, type Place, type Port, type Route,
} from './graph.ts';
import { systemClock, TimingSource, type Clock, type PositionEvents, type PositionSource } from './positions.ts';
import { SENSOR_FIELDS } from '../drivers/fields.ts';
import { passTimes, pickTrain, windowMs, type SensorPass } from './sensors.ts';
import { RAMP_MS, RAMP_STEP_MS, schedule, type Arrival, type Schedule } from './timing.ts';
import type { RouteRun } from './routeSignals.ts';
import { travelPath, type Travel, type TravelCell } from './travel.ts';

/** What the engine needs from the controller. It never touches drivers itself. */
export interface EngineHost {
  config(): Config;
  layout(): Layout;
  positions(): Record<string, Position | null>;
  /** Sets the speed without the slider lock; applies the train's own `reverse`. */
  drive(trainId: string, percent: number): Promise<void>;
  throwSwitch(switchId: string, position: Position): Promise<void>;
  setManualSwitch(x: number, y: number, position: Position): Promise<void>;
  /** Merges by blockId+kind+from+to, replacing older entries, and clears `timingsStale`. */
  saveTimings(trainId: string, timings: Timing[]): Promise<void>;
  changed(): void;
  report(message: string): void;
  /** The speed last set per train id, by the engine or by hand. */
  speeds(): Record<string, number>;
  /**
   * True only when the train's latest speed command came from the user's own drive, not from
   * the engine, and was not 0. Counted from when the command is queued, not when it is done.
   */
  handDriven(trainId: string): boolean;
  /** Stops every train and switch, as the stop-all button does, and shows `message`. */
  emergencyStop(message: string): void;
  /** A leg departed: when, in ms from now, the train passes each sensor on its route. */
  legStarted?(trainId: string, passes: readonly SensorPass[]): void;
  /**
   * A layout save changed the passes of a leg that is moving: the full list, in ms from its
   * departure as at `legStarted`. Passes already done keep their place in it.
   */
  legPassesChanged?(trainId: string, passes: readonly SensorPass[]): void;
  /** A leg that departed ended, however it ended. */
  legEnded?(trainId: string): void;
}

export type Run = 'idle' | 'plan' | 'paused' | 'calibrating';

export interface TrainEngineState {
  place: Place | null;
  /** The block the train is in; differs from the place's while it moves. Null when unplaced. */
  at: string | null;
  run: Run;
  step: number | null;
  waiting: string | null;
  manualSwitch: { x: number; y: number; position: Position } | null;
  /** The motor runs backwards: flipped by each `reverse` step, false when placed. */
  backwards: boolean;
  /** The train did not pass this sensor in time and was stopped. */
  lost: { sensorId: string } | null;
  /** Its times between sensors `from` and `to` are off by `ratio` (measured / predicted). */
  suggestion: { ratio: number; from: string; to: string } | null;
  /**
   * In test mode only, set by the controller: how much slower (positive) or faster the simulated
   * train runs than its current times, in whole percents.
   */
  speedError?: number;
  /** Where it is on its route, by the times; only while it moves on a leg. */
  travel?: Travel;
}

export interface EngineState {
  trains: Record<string, TrainEngineState>;
  /** Train id per block id. */
  reserved: Record<string, string>;
}

export type LegResult = 'arrived' | 'stopped' | 'lost';

/** Something that ramps its speed: a leg or a calibration run. */
interface Motion {
  /** The last speed sent. */
  speed: number;
  ramp: unknown[];
}

/** A calibration run: the train drives on by the switches, the user marks what it passes. */
interface Calibration extends Motion {
  /** The block the train is in. */
  blockId: string;
  /** Its place key in the starting block, else the way in of the current block. */
  from: string;
  /** Still in the starting block. */
  start: boolean;
  enteredAt: number;
  /** The block the engine predicts next. */
  next: { wayOut: Port; blockId: string; wayIn: Port };
  /** The cells from the current place or way in to the next block's way in: its switches are locked. */
  path: Array<{ x: number; y: number }>;
  /** Paths through blocks left: their switches stay held until the block is released. */
  left: Array<{ blockId: string; path: Array<{ x: number; y: number }> }>;
  timings: Timing[];
}

/** One run from a place to the stop point of another block. */
interface Leg {
  route: Route;
  /** Where the train stood when the leg was planned. */
  from: Place;
  /** The block the train is in. */
  blockId: string;
  schedule: Schedule;
  /** The blocks of the route, once each. */
  blocks: string[];
  /** Waiting for blocks, then setting switches, then moving. */
  phase: 'waiting' | 'switching' | 'moving';
  done: boolean;
  /** The last speed sent. */
  speed: number;
  ramp: unknown[];
  /** Blocks taken over from a release margin still running, with the time it ends. */
  takenOver: Map<string, number>;
  /** Tries again; set while waiting for blocks or at a switch. */
  wake: (() => void) | null;
  /** Goes on after a manual switch is confirmed. */
  resume: (() => void) | null;
  /** When the train passes each sensor; set at departure. */
  passes: SensorPass[];
  /** The cells of the route with their times, for the drawing; set at departure. */
  path: TravelCell[];
  /** On the engine's clock; null until it departs. */
  departedAt: number | null;
  /** The passes not anchored yet, in order. */
  pending: SensorPass[];
  /** The sum of the shifts of its events, in ms. */
  shift: number;
  /** The furthest it was by its times when a sensor put it back: a signal it passed stays passed. */
  reached: number;
  /** The last accepted hit; before it, the departure counts. */
  lastAnchor: { sensorId: string; at: number; pass: SensorPass } | null;
  /** When the train left its start block (its step-0 `left` event); null until then. */
  startLeftAt: number | null;
  /** Fires when the window of the first pending pass has closed; cleared when the leg ends. */
  windowTimer: unknown;
  /**
   * Reached its stop with a pass still pending: speed 0 is sent, but it is not placed until
   * that sensor sees it. The release margins of blocks behind it wait, with the time each ends.
   */
  arriving: Map<string, number> | null;
  finish(result: LegResult): void;
  fail(error: unknown): void;
}

/** A plan being run: the steps as they were at the start. */
interface PlanRun {
  steps: Step[];
  repeat: boolean;
  /** Hold after the current step. */
  pause: boolean;
  /** The timer of a running wait step. */
  timer: unknown;
  /** Ends the current wait or hold early, when the plan ends. */
  wake: (() => void) | null;
}

/** Times between two sensors that were off: `ratio` = measured / predicted, for these blocks. */
interface Suggestion {
  ratio: number;
  from: string;
  to: string;
  blockIds: string[];
}

interface TrainRecord extends Omit<TrainEngineState, 'at' | 'speedError' | 'suggestion'> {
  suggestion: Suggestion | null;
  /** Until when a hit in a block the lost train holds is taken as the train coasting on. */
  coastUntil: number | null;
  /** How the train reached its place, for leaving it again; null when placed by hand. */
  arrival: Arrival | null;
  leg: Leg | null;
  plan: PlanRun | null;
  calibration: Calibration | null;
  /** Release timers of blocks the train has left. */
  releases: Map<string, { handle: unknown; at: number }>;
  /** The leg's own waiting text, and the switch cell it waits at (null: it waits for blocks). */
  waitText: string | null;
  waitSwitch: { x: number; y: number } | null;
}

/** A train holding a switch, the position it needs it in (null: unknown), and whether it stands on it. */
interface Holder {
  trainId: string;
  position: Position | null;
  standing: boolean;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class Engine {
  private readonly host: EngineHost;
  private readonly clock: Clock;
  private readonly source: PositionSource;
  private readonly trains = new Map<string, TrainRecord>();
  private readonly reserved = new Map<string, string>();
  /** Groups of trains waiting for each other, in the order shown, by their sorted ids. */
  private readonly circles = new Map<string, string[]>();
  /** Per block, when a sensor in it last anchored a train. */
  private readonly blockHits = new Map<string, number>();
  /** Sensors not on the drawing that were reported, until the drawing changes. */
  private readonly undrawnReported = new Set<string>();

  constructor(host: EngineHost, clock: Clock = systemClock, source?: PositionSource) {
    this.host = host;
    this.clock = clock;
    this.source = source ?? new TimingSource(clock);
  }

  state(): EngineState {
    const trains: Record<string, TrainEngineState> = {};
    for (const { id } of this.host.config().trains) {
      const record = this.trains.get(id);
      trains[id] = record
        ? {
          place: record.place,
          at: record.calibration?.blockId
            ?? (record.leg?.phase === 'moving' ? record.leg.blockId : record.place?.blockId)
            ?? null,
          run: record.run,
          step: record.step,
          waiting: record.waiting,
          manualSwitch: record.manualSwitch,
          backwards: record.place !== null && record.backwards,
          lost: record.lost,
          suggestion: record.suggestion && {
            ratio: record.suggestion.ratio, from: record.suggestion.from, to: record.suggestion.to,
          },
          ...this.travelOf(record.leg),
        }
        : {
          place: null, at: null, run: 'idle', step: null, waiting: null, manualSwitch: null, backwards: false,
          lost: null, suggestion: null,
        };
    }
    return { trains, reserved: Object.fromEntries(this.reserved) };
  }

  /** The trains on their way, for the signals that follow the route. */
  runs(): RouteRun[] {
    return [...this.trains].flatMap(([trainId, { leg }]) => {
      if (!leg || leg.done || leg.departedAt === null) return [];
      const elapsed = Math.max(leg.reached, this.clock.now() - leg.departedAt - leg.shift);
      return [{ trainId, route: leg.route, path: leg.path, elapsed }];
    });
  }

  private travelOf(leg: Leg | null): { travel?: Travel } {
    if (!leg || leg.departedAt === null) return {};
    return { travel: { path: leg.path, elapsed: this.clock.now() - leg.departedAt - leg.shift } };
  }

  place(trainId: string, blockId: string, x: number, y: number, toward: Point): void {
    const train = this.trainConfig(trainId);
    const block = this.host.layout().blocks.find((b) => b.id === blockId);
    if (!block) throw new Error('no such block');
    if (!block.stopPoints.some((s) => s.x === x && s.y === y && s.toward === toward)) {
      throw new Error(`${cellLabel({ x, y })} is no stop point of ${block.name} in that direction`);
    }
    const record = this.record(trainId);
    // A lost train's plan is paused: it is placed again on a block it still holds.
    if (record.lost) {
      if (this.reserved.get(blockId) !== trainId) throw new Error(`${block.name} is not held by ${train.name}`);
    } else if (this.isRunning(trainId)) throw new Error(`${train.name} is running`);
    // A calibrating train also holds the block it is heading into.
    const holder = this.reserved.get(blockId) ?? this.headingInto(blockId);
    if (holder !== undefined && holder !== trainId) {
      throw new Error(`${block.name} is reserved by ${this.trainName(holder)}`);
    }
    this.releaseAll(trainId, record);
    record.lost = null;
    record.coastUntil = null;
    // Its forward faces `toward`.
    record.place = { blockId, x, y, toward };
    record.backwards = false;
    record.arrival = null;
    this.reserved.set(blockId, trainId);
    this.reservationsChanged();
  }

  unplace(trainId: string): void {
    const train = this.trainConfig(trainId);
    const record = this.record(trainId);
    if (record.lost) {
      // Remove: its plan ends and every block it still holds is released.
      this.endPlan(record);
      record.lost = null;
      record.coastUntil = null;
    } else if (this.isRunning(trainId)) throw new Error(`${train.name} is running`);
    this.releaseAll(trainId, record);
    record.place = null;
    record.arrival = null;
    this.reservationsChanged();
  }

  isRunning(trainId: string): boolean {
    const record = this.trains.get(trainId);
    return record !== undefined && (record.run !== 'idle' || record.leg !== null);
  }

  /**
   * The train whose reserved route still needs this switch, else null. A calibrating train
   * holds the switches on its way to the next block.
   */
  routeOf(switchId: string): string | null {
    const cells = this.host.layout().cells.filter((c) => c.kind === 'switch' && c.switchId === switchId);
    for (const cell of cells) {
      const trainId = this.routeOfCell(cell.x, cell.y);
      if (trainId !== null) return trainId;
    }
    return null;
  }

  /** As `routeOf`, for the switch (motorised or manual) in the cell at x,y. */
  routeOfCell(x: number, y: number): string | null {
    return this.holdersOf(x, y)[0]?.trainId ?? null;
  }

  /**
   * The position the trains holding the switch in the cell at x,y need it in: null when none
   * holds it, or when they do not agree on one known position.
   */
  neededPosition(x: number, y: number): { trainId: string; position: Position } | null {
    const holders = this.holdersOf(x, y);
    const position = holders[0]?.position ?? null;
    if (position === null || holders.some((h) => h.position !== position)) return null;
    return { trainId: holders[0].trainId, position };
  }

  /** The train that stands on the switch in the cell at x,y and holds it there, else null. */
  standsOn(x: number, y: number): string | null {
    return this.holdersOf(x, y).find((h) => h.standing)?.trainId ?? null;
  }

  /**
   * Every train whose route or calibration path holds the switch in the cell at x,y, or that
   * stands on it, with the position it needs (null: unknown).
   */
  private holdersOf(x: number, y: number): Holder[] {
    const layout = this.host.layout();
    const cell = cellAt(layout, x, y);
    if (cell?.kind !== 'switch' && cell?.kind !== 'manualSwitch') return [];
    const holders: Holder[] = [];
    for (const [trainId, { leg, calibration, place }] of this.trains) {
      if (calibration) {
        const on = (path: Array<{ x: number; y: number }>): boolean => path.some((c) => c.x === x && c.y === y);
        const held = calibration.left.some((l) => this.reserved.get(l.blockId) === trainId && on(l.path));
        // The path follows the switches as they are, and nobody else may throw them.
        if (on(calibration.path) || held) {
          holders.push({ trainId, position: this.positionOf(cell), standing: false });
          continue;
        }
      }
      const needed = leg && leg.phase !== 'waiting'
        ? leg.route.switches.find((s) =>
          s.x === x && s.y === y && this.reserved.get(blockOf(layout, s.x, s.y) ?? '') === trainId)
        : undefined;
      if (needed) {
        holders.push({ trainId, position: needed.position, standing: false });
        continue;
      }
      // A train that does not move holds the switch under it as it is, once that is known; its
      // own leg may throw it.
      const position = this.positionOf(cell);
      if (!calibration && place?.x === x && place.y === y && leg?.phase !== 'moving' && position !== null) {
        holders.push({ trainId, position, standing: true });
      }
    }
    return holders;
  }

  /** How the switch in the cell is set now; null = unknown. */
  private positionOf(cell: Cell): Position | null {
    if (cell.kind === 'manualSwitch') return cell.manualPosition ?? null;
    return (cell.switchId === undefined ? null : this.host.positions()[cell.switchId]) ?? null;
  }

  /**
   * Drives the train from its place to the stop point of `toBlockId`: reserves the route
   * (waiting for other trains), sets the switches, then follows the schedule.
   */
  async drive(trainId: string, toBlockId: string): Promise<LegResult> {
    const train = this.trainConfig(trainId);
    const record = this.record(trainId);
    if (record.leg) throw new Error(`${train.name} is driving`);
    const from = record.place;
    if (!from) throw new Error(`${train.name} is not placed`);
    const layout = this.host.layout();
    const route = findRoute(layout, from, toBlockId);
    if ('error' in route) throw new Error(route.error);
    const timed = schedule(layout, route, from, record.arrival, train.timings, train.classSpeeds);
    if ('error' in timed) throw new Error(timed.error);

    return new Promise<LegResult>((resolve, reject) => {
      const leg: Leg = {
        route,
        from,
        blockId: route.steps[0].blockId,
        schedule: timed,
        blocks: [...new Set(route.steps.map((step) => step.blockId))],
        phase: 'waiting',
        done: false,
        speed: 0,
        ramp: [],
        takenOver: new Map(),
        wake: null,
        resume: null,
        passes: [], path: [],
        departedAt: null,
        pending: [],
        shift: 0,
        reached: 0,
        lastAnchor: null,
        startLeftAt: null,
        windowTimer: undefined,
        arriving: null,
        finish: (result) => {
          if (leg.done) return;
          leg.done = true;
          resolve(result);
        },
        fail: (error) => {
          if (leg.done) return;
          leg.done = true;
          reject(error instanceof Error ? error : new Error(messageOf(error)));
        },
      };
      record.leg = leg;
      this.runLeg(trainId, record, leg)
        .catch((error: unknown) => this.guard(() => this.legFailed(trainId, record, leg, error)));
    });
  }

  /** Records the manual switch the train waits for, and goes on. */
  async confirmManualSwitch(trainId: string): Promise<void> {
    const train = this.trainConfig(trainId);
    const record = this.record(trainId);
    const prompt = record.manualSwitch;
    const leg = record.leg;
    if (!prompt || !leg) throw new Error(`${train.name} waits for no switch`);
    await this.host.setManualSwitch(prompt.x, prompt.y, prompt.position);
    if (record.leg !== leg || leg.done || record.manualSwitch !== prompt) return;
    record.manualSwitch = null;
    this.notify();
    const resume = leg.resume;
    leg.resume = null;
    resume?.();
  }

  /**
   * A manual switch was recorded: a train waiting for one that is now in the position it
   * needs goes on, as if Done were pressed.
   */
  manualSwitchesChanged(): void {
    const layout = this.host.layout();
    const resumes: Array<(() => void) | null> = [];
    for (const record of this.trains.values()) {
      const prompt = record.manualSwitch;
      const leg = record.leg;
      if (!prompt || !leg || leg.done) continue;
      if (cellAt(layout, prompt.x, prompt.y)?.manualPosition !== prompt.position) continue;
      record.manualSwitch = null;
      resumes.push(leg.resume);
      leg.resume = null;
    }
    if (resumes.length === 0) return;
    this.notify();
    for (const resume of resumes) resume?.();
  }

  /** The position of a motor switch may be known now: a train waiting for that goes on. */
  switchPositionsChanged(): void {
    this.wakeWaiting();
  }

  /** Stops every train that is moving or waiting to depart. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.trains.keys()].map((trainId) => this.stopTrainAndPlan(trainId)));
  }

  // --- plans ---

  /** Runs the train's plan from the first step. */
  startPlan(trainId: string): void {
    const train = this.trainConfig(trainId);
    const plan = this.host.config().plans.find((p) => p.trainId === trainId);
    if (!plan) throw new Error(`${train.name} has no plan`);
    const record = this.record(trainId);
    if (record.run === 'calibrating') throw new Error(`${train.name} is calibrating`);
    if (this.isRunning(trainId)) throw new Error(`${train.name} is running`);
    if (!record.place) throw new Error(`${train.name} is not placed`);
    if (plan.steps.length === 0) throw new Error('plan is empty');
    if (!plan.steps.some((step) => step.kind === 'driveTo' || step.kind === 'wait')) {
      throw new Error('plan needs a drive or wait step');
    }
    const run: PlanRun = {
      steps: plan.steps.map((step) => ({ ...step })), repeat: plan.repeat, pause: false, timer: undefined, wake: null,
    };
    record.plan = run;
    record.run = 'plan';
    record.step = 0;
    this.notify();
    this.runPlan(trainId, record, run)
      .catch((error: unknown) => this.guard(() => this.planFailed(trainId, record, run, error)));
  }

  /** The current step finishes, then the plan holds. */
  pausePlan(trainId: string): void {
    const train = this.trainConfig(trainId);
    const record = this.trains.get(trainId);
    if (record?.run === 'paused') throw new Error(`${train.name} is paused`);
    if (record?.run !== 'plan' || !record.plan) throw new Error(`${train.name} runs no plan`);
    record.plan.pause = true;
  }

  /** Goes on with the step after the one the plan held at. */
  resumePlan(trainId: string): void {
    const train = this.trainConfig(trainId);
    const record = this.trains.get(trainId);
    const run = record?.plan;
    if (!record || !run || record.run !== 'paused') throw new Error(`${train.name} is not paused`);
    if (record.lost) throw new Error(`${train.name} is not placed`);
    run.pause = false;
    record.run = 'plan';
    this.notify();
    const wake = run.wake;
    run.wake = null;
    wake?.();
  }

  /** Brakes now and ends the plan, as the emergency stop does for this one train. */
  async stopPlan(trainId: string): Promise<void> {
    this.trainConfig(trainId);
    await this.stopTrainAndPlan(trainId);
  }

  private async runPlan(trainId: string, record: TrainRecord, run: PlanRun): Promise<void> {
    let index = 0;
    for (;;) {
      if (record.plan !== run) return;
      if (record.step !== index) {
        record.step = index;
        this.notify();
      }
      const step = run.steps[index];
      if (step.kind === 'driveTo') {
        const result = await this.drive(trainId, step.blockId);
        if (record.plan !== run) return;
        if (result === 'stopped') {
          // Stopped from outside (a driver failure, a layout save): the plan ends too.
          this.endPlan(record);
          return;
        }
        if (result === 'lost') {
          // Held until the train is placed again and resumed; then this step runs again.
          record.run = 'paused';
          this.notify();
          await new Promise<void>((resume) => (run.wake = resume));
          if (record.plan !== run) return;
          // Placed in the step's own target: that step is done.
          if (record.place?.blockId !== step.blockId) continue;
        }
      } else if (step.kind === 'wait') {
        await new Promise<void>((done) => {
          run.wake = done;
          run.timer = this.clock.setTimeout(done, step.seconds * 1000);
        });
        run.wake = null;
        run.timer = undefined;
        if (record.plan !== run) return;
      } else {
        if (!record.place) throw new Error(`${this.trainName(trainId)} is not placed`);
        const turned = reversed(this.host.layout(), record.place, this.host.positions());
        // Flipping the motor without turning the place would drive against the route.
        if (turned.toward === record.place.toward) {
          throw new Error(`cannot turn round at ${cellLabel(record.place)}`);
        }
        // The arrival stays: leaving again uses the stop time of the way in.
        record.place = turned;
        record.backwards = !record.backwards;
        this.notify();
      }

      index++;
      if (index >= run.steps.length) {
        if (!run.repeat) {
          this.endPlan(record);
          return;
        }
        index = 0;
      }
      if (run.pause) {
        record.run = 'paused';
        this.notify();
        await new Promise<void>((resume) => (run.wake = resume));
        if (record.plan !== run) return;
      }
    }
  }

  /** A step failed: the plan ends, the train stands where it is. */
  private planFailed(trainId: string, record: TrainRecord, run: PlanRun, error: unknown): void {
    if (record.plan !== run) return;
    this.endPlan(record);
    this.host.report(`${this.trainName(trainId)}: ${messageOf(error)}`);
  }

  /** Forgets the plan; a wait or hold still pending lets its flow see that. */
  private endPlan(record: TrainRecord): void {
    const run = record.plan;
    if (!run) return;
    record.plan = null;
    record.run = 'idle';
    record.step = null;
    this.clockClear(run.timer);
    run.timer = undefined;
    const wake = run.wake;
    run.wake = null;
    wake?.();
    this.notify();
  }

  /**
   * Speed 0 first (from `stopTrain`), then the plan ends; a calibration run ends without
   * saving. Never rejects.
   */
  private stopTrainAndPlan(trainId: string): Promise<void> {
    const stopped = this.stopTrain(trainId);
    const record = this.trains.get(trainId);
    if (!record) return stopped;
    this.guard(() => this.endPlan(record));
    const calibrated = this.endCalibration(trainId, record, false);
    return Promise.all([stopped, calibrated]).then(() => undefined);
  }

  /** Stops trains whose route lost a block; unplaces trains whose block or stop point is gone. */
  layoutChanged(): void {
    this.undrawnReported.clear();
    const layout = this.host.layout();
    const blocks = new Map(layout.blocks.map((b) => [b.id, b]));
    let dropped = false;
    for (const record of this.trains.values()) {
      if (record.suggestion) dropped = true;
      record.suggestion = null;
    }
    // A lost train keeps only the blocks that are still drawn.
    for (const [blockId, holder] of this.reserved) {
      if (!blocks.has(blockId) && this.trains.get(holder)?.lost) {
        this.reserved.delete(blockId);
        dropped = true;
      }
    }
    if (dropped) this.reservationsChanged();
    const removed = new Set<string>();
    // A planned train that stood waiting or switching keeps its place: only its plan ends.
    const stopped = new Set<string>();
    for (const [trainId, record] of this.trains) {
      const run = record.calibration;
      if (!run || (blocks.has(run.blockId) && blocks.has(run.next.blockId))) continue;
      void this.endCalibration(trainId, record, false);
      removed.add(trainId);
    }
    for (const [trainId, record] of this.trains) {
      const { leg } = record;
      if (!leg || !leg.blocks.some((id) => !blocks.has(id))) continue;
      const planned = record.plan !== null;
      void this.stopTrainAndPlan(trainId);
      if (!record.place) removed.add(trainId);
      else if (planned) stopped.add(trainId);
    }
    for (const [trainId, record] of this.trains) {
      const { leg } = record;
      if (!leg || leg.done || leg.phase !== 'moving' || leg.departedAt === null) continue;
      this.guard(() => {
        leg.path = travelPath(layout, leg.route, leg.from, leg.schedule);
      });
      this.guard(() => this.refreshPasses(trainId, record, leg));
    }
    let unplaced = false;
    for (const [trainId, record] of this.trains) {
      const { place } = record;
      if (!place || record.leg || record.calibration) continue;
      // A reversed train stands at no stop point: its cell and facing are enough.
      const block = blocks.get(place.blockId);
      const cell = cellAt(layout, place.x, place.y);
      const stands = block?.cells.some((c) => c.x === place.x && c.y === place.y)
        && cell !== undefined && points(cell).includes(place.toward);
      if (stands) continue;
      this.endPlan(record);
      this.releaseAll(trainId, record);
      record.place = null;
      record.arrival = null;
      unplaced = true;
      removed.add(trainId);
    }
    if (unplaced) this.reservationsChanged();
    for (const trainId of removed) {
      this.guard(() => this.host.report(`${this.trainName(trainId)}: removed from the drawing by a layout change`));
    }
    for (const trainId of stopped) {
      if (removed.has(trainId)) continue;
      this.guard(() => this.host.report(`${this.trainName(trainId)}: plan stopped by a layout change`));
    }
  }

  /** Stops the train and forgets it. */
  trainDeleted(trainId: string): void {
    const record = this.trains.get(trainId);
    if (!record) return;
    void this.stopTrainAndPlan(trainId);
    this.releaseAll(trainId, record);
    this.trains.delete(trainId);
    this.reservationsChanged();
  }

  // --- calibration ---

  /**
   * One mark of a calibration run: `start` drives off from the train's place, `passing` says
   * it just entered the next block, `atStop` that it reached the current block's stop point,
   * `stop` brakes and saves what was measured.
   */
  async calibrate(trainId: string, mark: 'start' | 'passing' | 'atStop' | 'stop'): Promise<void> {
    const train = this.trainConfig(trainId);
    const record = this.record(trainId);
    if (mark === 'start') {
      this.startCalibration(trainId, train, record);
      return;
    }
    const run = record.calibration;
    if (!run) throw new Error(`${train.name} is not calibrating`);
    if (mark === 'passing') this.passing(trainId, train, record, run);
    else if (mark === 'atStop') {
      if (run.start) throw new Error(`${train.name} has not left its starting block`);
      const ms = this.clock.now() - run.enteredAt;
      this.keepTiming(run, { blockId: run.blockId, kind: 'stop', from: run.from, to: null, ms });
    } else await this.endCalibration(trainId, record, true);
  }

  private startCalibration(trainId: string, train: Config['trains'][number], record: TrainRecord): void {
    if (record.run === 'calibrating') throw new Error(`${train.name} is calibrating`);
    if (record.plan) throw new Error(`${train.name} runs a plan`);
    if (this.isRunning(trainId)) throw new Error(`${train.name} is running`);
    const place = record.place;
    if (!place) throw new Error(`${train.name} is not placed`);
    const speed = this.classSpeed(train, place.blockId);
    const next = nextBlock(this.host.layout(), place, this.host.positions());
    if ('error' in next) {
      // The train never moves.
      this.host.report(`${train.name}: ${next.error}`);
      return;
    }
    // Another calibrating train heading into it holds it too.
    const holder = this.reserved.get(next.blockId) ?? this.headingInto(next.blockId, trainId);
    if (holder !== undefined && holder !== trainId) {
      throw new Error(`${this.blockName(next.blockId)} is reserved by ${this.trainName(holder)}`);
    }
    // Its times are about to be measured afresh.
    record.suggestion = null;
    const run: Calibration = {
      blockId: place.blockId, from: placeKey(place), start: true, enteredAt: this.clock.now(), next,
      path: this.pathTo(place, next.wayIn), left: [], timings: [], speed: 0, ramp: [],
    };
    record.calibration = run;
    record.run = 'calibrating';
    this.notify();
    this.rampCalibration(trainId, record, run, speed);
  }

  /** The train entered the predicted block: time the one it left and drive on. */
  private passing(trainId: string, train: Config['trains'][number], record: TrainRecord, run: Calibration): void {
    const now = this.clock.now();
    const { next } = run;
    const to = portKey(next.wayOut);
    this.keepTiming(run, run.start
      ? { blockId: run.blockId, kind: 'start', from: run.from, to, ms: now - run.enteredAt }
      : { blockId: run.blockId, kind: 'block', from: run.from, to, ms: now - run.enteredAt });

    const holder = this.reserved.get(next.blockId);
    if (holder !== undefined && holder !== trainId) {
      void this.endCalibration(trainId, record, true,
        `${this.blockName(next.blockId)} is reserved by ${this.trainName(holder)}`);
      return;
    }
    const left = run.blockId;
    run.left = run.left.filter((l) => this.reserved.get(l.blockId) === trainId);
    run.left.push({ blockId: left, path: run.path });
    run.blockId = next.blockId;
    run.from = portKey(next.wayIn);
    run.start = false;
    run.enteredAt = now;
    // Back into a block left earlier: it is held again.
    const pending = record.releases.get(next.blockId);
    if (pending) {
      this.clockClear(pending.handle);
      record.releases.delete(next.blockId);
    }
    this.reserved.set(next.blockId, trainId);
    this.releaseLater(trainId, record, left, this.host.config().engine.marginMs);
    this.reservationsChanged();

    const following = nextBlock(this.host.layout(), { entered: next.wayIn }, this.host.positions());
    if ('error' in following) {
      void this.endCalibration(trainId, record, true, following.error);
      return;
    }
    const ahead = this.reserved.get(following.blockId) ?? this.headingInto(following.blockId, trainId);
    if (ahead !== undefined && ahead !== trainId) {
      // Stop before driving on: the train stays in the block it just entered, which it holds.
      const facing = reversed(this.host.layout(), { blockId: next.blockId, ...next.wayIn, toward: next.wayIn.point },
        this.host.positions());
      const { point: _point, ...cell } = next.wayIn;
      void this.endCalibration(trainId, record, true,
        `${this.blockName(following.blockId)} is reserved by ${this.trainName(ahead)}`,
        { ...cell, blockId: next.blockId, toward: facing.toward });
      return;
    }
    run.next = following;
    run.path = this.pathTo({ entered: next.wayIn }, following.wayIn);
    this.rampCalibration(trainId, record, run, this.classSpeed(train, run.blockId));
  }

  /**
   * The cells from a place or way in up to and including `wayIn`, following the switches as
   * they are now, as `nextBlock` does.
   */
  private pathTo(from: Place | { entered: Port }, wayIn: Port): Array<{ x: number; y: number }> {
    const layout = this.host.layout();
    const positions = this.host.positions();
    const through = (cell: Cell | undefined, entry: Point): Point | null => {
      if (!cell) return null;
      const ways = paths(cell).flatMap(({ from: a, to: b, role }) =>
        a === entry ? [{ exit: b, role }] : b === entry ? [{ exit: a, role }] : []);
      if (ways.length === 1) return ways[0].exit;
      const position = cell.kind === 'manualSwitch'
        ? cell.manualPosition
        : cell.switchId === undefined ? undefined : positions[cell.switchId];
      return ways.find((w) => w.role === position)?.exit ?? null;
    };
    let { x, y } = 'entered' in from ? from.entered : from;
    const cells = [{ x, y }];
    let exit = 'entered' in from ? through(cellAt(layout, x, y), from.entered.point) : from.toward;
    for (let i = 0; exit !== null && i <= layout.cells.length; i++) {
      ({ x, y } = neighbour(x, y, exit));
      cells.push({ x, y });
      if (x === wayIn.x && y === wayIn.y) break;
      exit = through(cellAt(layout, x, y), opposite(exit));
    }
    return cells;
  }

  /** Keeps the newest timing per key, in whole milliseconds of at least 1 as the config wants. */
  private keepTiming(run: Calibration, measured: Timing): void {
    // The system clock gives fractions, and two quick marks give 0.
    const timing = { ...measured, ms: Math.max(1, Math.round(measured.ms)) };
    run.timings = run.timings.filter((t) =>
      !(t.blockId === timing.blockId && t.kind === timing.kind && t.from === timing.from && t.to === timing.to));
    run.timings.push(timing);
  }

  private rampCalibration(trainId: string, record: TrainRecord, run: Calibration, target: number): void {
    this.rampMotion(run, target, (percent) => {
      if (record.calibration !== run) return;
      this.callDrive(trainId, percent).catch((error: unknown) => this.guard(() => {
        if (record.calibration !== run) return;
        void this.endCalibration(trainId, record, true, messageOf(error));
      }));
    });
  }

  /**
   * Ends the calibration run, if any: speed 0 first, then the train is unplaced (or, with
   * `keep`, stays there holding its blocks) and, with `save`, the timings measured are saved
   * in one go. Never rejects.
   */
  private endCalibration(
    trainId: string, record: TrainRecord, save: boolean, error?: string, keep?: Place,
  ): Promise<void> {
    const run = record.calibration;
    if (!run) return Promise.resolve();
    // No ramp step may follow the 0.
    this.clearRamp(run);
    run.speed = 0;
    const report = (message: string): void =>
      this.guard(() => this.host.report(`${this.trainName(trainId)}: ${message}`));
    const stopped = this.callDrive(trainId, 0).catch((e: unknown) => report(messageOf(e)));
    record.calibration = null;
    record.run = 'idle';
    if (keep) {
      // Blocks left keep their release margin.
      record.place = keep;
      this.reserved.set(keep.blockId, trainId);
    } else {
      this.releaseAll(trainId, record);
      record.place = null;
    }
    record.arrival = null;
    this.reservationsChanged();
    if (error !== undefined) report(error);
    if (!save || run.timings.length === 0) return stopped;
    const saved = new Promise<void>((resolve) => resolve(this.host.saveTimings(trainId, run.timings)))
      .catch((e: unknown) => report(messageOf(e)));
    return Promise.all([stopped, saved]).then(() => undefined);
  }

  private classSpeed(train: Config['trains'][number], blockId: string): number {
    const block = this.host.layout().blocks.find((b) => b.id === blockId);
    if (!block) throw new Error('no such block');
    return train.classSpeeds[block.speedClass];
  }

  // --- legs ---

  private async runLeg(trainId: string, record: TrainRecord, leg: Leg): Promise<void> {
    while (!this.tryReserve(trainId, record, leg)) {
      await new Promise<void>((wake) => (leg.wake = wake));
      if (leg.done) return;
    }
    leg.phase = 'switching';
    this.notify();

    for (const needed of leg.route.switches) {
      // A calibrating train may be driving over it: wait, as for a reserved block.
      for (;;) {
        const holder = this.holdersOf(needed.x, needed.y).find((h) => h.trainId !== trainId)?.trainId;
        // Pushing a switch to where it already is can break a gear: the user first says how it is.
        const unknown = needed.switchId !== null && (this.host.positions()[needed.switchId] ?? null) === null;
        if (holder === undefined && !unknown) break;
        const text = holder === undefined
          ? `waiting for the position of ${this.switchName(needed)}`
          : `waiting for ${this.switchName(needed)} (${this.trainName(holder)})`;
        this.waitFor(trainId, record, text, { x: needed.x, y: needed.y });
        await new Promise<void>((wake) => (leg.wake = wake));
        if (leg.done) return;
      }
      this.stopWaiting(record);
      if (needed.switchId !== null) {
        if (this.host.positions()[needed.switchId] === needed.position) continue;
        await this.host.throwSwitch(needed.switchId, needed.position);
      } else {
        const cell = this.host.layout().cells.find((c) => c.x === needed.x && c.y === needed.y);
        if (cell?.manualPosition === needed.position) continue;
        record.manualSwitch = { x: needed.x, y: needed.y, position: needed.position };
        this.notify();
        await new Promise<void>((resume) => (leg.resume = resume));
      }
      if (leg.done) return;
    }
    this.depart(trainId, record, leg);
  }

  /** Reserves every block of the route at once, or says what the train waits for. */
  private tryReserve(trainId: string, record: TrainRecord, leg: Leg): boolean {
    for (const blockId of leg.blocks) {
      const holder = this.blockHolder(blockId);
      if (holder === undefined || holder === trainId) continue;
      this.waitFor(trainId, record, `waiting for ${this.blockName(blockId)} (${this.trainName(holder)})`, null);
      return false;
    }
    for (const blockId of leg.blocks) {
      // A block left on an earlier leg is needed again.
      const pending = record.releases.get(blockId);
      if (pending) {
        this.clockClear(pending.handle);
        record.releases.delete(blockId);
        leg.takenOver.set(blockId, pending.at);
      }
      this.reserved.set(blockId, trainId);
    }
    this.stopWaiting(record, false);
    return true;
  }

  /** The calibrating train (other than `except`) predicted to enter the block next, if any. */
  private headingInto(blockId: string, except?: string): string | undefined {
    for (const [trainId, { calibration }] of this.trains) {
      if (trainId !== except && calibration?.next.blockId === blockId) return trainId;
    }
    return undefined;
  }

  private setWaiting(record: TrainRecord, waiting: string | null, notify = true): void {
    if (record.waiting === waiting) return;
    record.waiting = waiting;
    if (notify) this.notify();
  }

  /** The train holding the block; a calibrating train also holds the block it is heading into. */
  private blockHolder(blockId: string): string | undefined {
    return this.reserved.get(blockId) ?? this.headingInto(blockId);
  }

  /**
   * The leg waits for blocks (`at` null) or at the switch in cell `at`, showing `text` unless
   * the train is in a circle of trains waiting for each other.
   */
  private waitFor(trainId: string, record: TrainRecord, text: string, at: { x: number; y: number } | null): void {
    record.waitText = text;
    record.waitSwitch = at;
    this.updateCircles(trainId);
  }

  /**
   * The trains this one waits for now, worked out afresh: every train holding a block of its
   * route (all are needed at once), or holding the switch it waits at. A block kept only by
   * its holder's release margin is left out: that ends by itself.
   */
  private waitsOf(trainId: string): string[] {
    const record = this.trains.get(trainId);
    if (!record?.leg || record.waitText === null) return [];
    const found = new Set<string>();
    if (record.waitSwitch) {
      for (const { trainId: holder } of this.holdersOf(record.waitSwitch.x, record.waitSwitch.y)) {
        if (holder !== trainId) found.add(holder);
      }
    } else if (record.leg.phase === 'waiting') {
      for (const blockId of record.leg.blocks) {
        const holder = this.blockHolder(blockId);
        if (holder === undefined || holder === trainId) continue;
        if (this.trains.get(holder)?.releases.has(blockId)) continue;
        found.add(holder);
      }
    }
    return [...found];
  }

  /** The train waits no more; with `notify` false the caller tells the host. */
  private stopWaiting(record: TrainRecord, notify = true): void {
    const waited = record.waitText !== null || record.waiting !== null;
    record.waitText = null;
    record.waitSwitch = null;
    this.setWaiting(record, null, false);
    if (!waited) return;
    this.updateCircles(null, false);
    if (notify) this.notify();
  }

  /**
   * Finds the groups of trains stuck waiting for each other (see `stuckGroups`). Each train in
   * one gets the text "<names> are waiting for each other"; each group is reported once, and
   * again only when its set of trains changes. Others show their own text.
   */
  private updateCircles(closer: string | null, notify = true): void {
    const edges = new Map([...this.trains.keys()].map((id) => [id, this.waitsOf(id)]));
    // Config order, then any train the config no longer has.
    const configured = this.host.config().trains.map((t) => t.id).filter((id) => this.trains.has(id));
    const order = [...configured, ...[...this.trains.keys()].filter((id) => !configured.includes(id))];
    const found = new Map<string, string[]>();
    for (const group of stuckGroups(order, (id) => edges.get(id) ?? [], closer)) {
      const key = [...group].sort().join(',');
      // A group that still stands keeps its order.
      found.set(key, this.circles.get(key) ?? group);
    }
    const fresh = [...found].filter(([key]) => !this.circles.has(key)).map(([, members]) => members);
    this.circles.clear();
    for (const [key, members] of found) this.circles.set(key, members);

    const textOf = (members: string[]): string => `${this.listNames(members)} are waiting for each other`;
    const texts = new Map<string, string>();
    for (const members of found.values()) {
      for (const id of members) texts.set(id, textOf(members));
    }
    let changed = false;
    for (const [id, record] of this.trains) {
      const text = texts.get(id) ?? record.waitText;
      if (record.waiting === text) continue;
      record.waiting = text;
      changed = true;
    }
    if (changed && notify) this.notify();
    for (const members of fresh) this.guard(() => this.host.report(textOf(members)));
  }

  /** "A", "A and B", "A, B and C". */
  private listNames(trainIds: string[]): string {
    const names = trainIds.map((id) => this.trainName(id));
    return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  }

  /** The switch's name from the config, or its cell for a manual one. */
  private switchName(needed: { x: number; y: number; switchId: string | null }): string {
    const named = needed.switchId === null
      ? undefined
      : this.host.config().switches.find((s) => s.id === needed.switchId)?.name;
    return named ?? (needed.switchId ?? `switch at ${cellLabel(needed)}`);
  }

  private depart(trainId: string, record: TrainRecord, leg: Leg): void {
    leg.phase = 'moving';
    // The switch it stood on may be free now.
    this.reservationsChanged();
    const events: PositionEvents = {
      entered: (_train, _block, index) => this.guard(() => {
        if (record.leg !== leg) return;
        const entry = leg.schedule.entries[index];
        leg.blockId = entry.blockId;
        this.notify();
        this.ramp(trainId, record, leg, entry.speed);
      }),
      left: (_train, blockId, index) => this.guard(() => {
        if (record.leg !== leg) return;
        if (index === 0) leg.startLeftAt = this.clock.now();
        // A loop back into this block keeps it.
        if (leg.route.steps.slice(index + 1).some((step) => step.blockId === blockId)) return;
        this.releaseLater(trainId, record, blockId, this.host.config().engine.marginMs);
      }),
      brake: () => this.guard(() => {
        if (record.leg === leg) this.ramp(trainId, record, leg, 0);
      }),
      atStop: () => this.guard(() => {
        if (record.leg === leg) this.arrive(trainId, record, leg);
      }),
    };
    this.guard(() => {
      leg.passes = passTimes(this.host.layout(), leg.route, leg.from, leg.schedule);
    });
    this.guard(() => {
      leg.path = travelPath(this.host.layout(), leg.route, leg.from, leg.schedule);
    });
    leg.pending = [...leg.passes];
    leg.departedAt = this.clock.now();
    this.guard(() => this.host.legStarted?.(trainId, leg.passes));
    // The host may have stopped the train inside the hook.
    if (record.leg !== leg || leg.done) return;
    this.source.follow(trainId, leg.schedule, events);
    this.ramp(trainId, record, leg, leg.schedule.entries[0].speed);
    this.setWindowTimer(trainId, record, leg);
  }

  /**
   * The drawing changed while the leg moves: its passes are worked out again from the same
   * route and schedule. Passes done stay done; a pending pass whose sensor is gone or moved
   * goes; a pass that is new, or moved, counts only while its time is still to come.
   */
  private refreshPasses(trainId: string, record: TrainRecord, leg: Leg): void {
    const departedAt = leg.departedAt!;
    const now = this.clock.now();
    const fresh = passTimes(this.host.layout(), leg.route, leg.from, leg.schedule);
    const pendingIds = new Set(leg.pending.map((p) => p.sensorId));
    const done = leg.passes.filter((p) => !pendingIds.has(p.sensorId));
    const doneIds = new Set(done.map((p) => p.sensorId));
    const same = (a: SensorPass, b: SensorPass): boolean =>
      a.sensorId === b.sensorId && a.blockId === b.blockId && a.step === b.step && a.at === b.at;
    const pending = fresh.filter((pass) => {
      if (doneIds.has(pass.sensorId)) return false;
      if (leg.pending.some((old) => same(old, pass))) return true;
      // A train at its stop already waits only for passes before it.
      if (leg.arriving && pass.at >= leg.schedule.stopAt) return false;
      return departedAt + pass.at + leg.shift > now;
    });
    const unchanged = pending.length === leg.pending.length && pending.every((pass, i) => same(pass, leg.pending[i]));
    if (unchanged) return;
    leg.pending = pending;
    leg.passes = [...done, ...pending].sort((a, b) => a.at - b.at);
    this.guard(() => this.host.legPassesChanged?.(trainId, leg.passes));
    if (record.leg !== leg || leg.done) return;
    if (leg.arriving && leg.pending.length === 0) {
      this.completeArrival(trainId, record, leg);
      return;
    }
    this.setWindowTimer(trainId, record, leg);
  }

  /**
   * One timer for the first pass still pending: once its window has closed (a hit exactly at
   * its edge still counts) and the pass is still pending, the train is lost.
   */
  private setWindowTimer(trainId: string, record: TrainRecord, leg: Leg): void {
    this.clockClear(leg.windowTimer);
    leg.windowTimer = undefined;
    const pass = leg.pending[0];
    if (!pass || leg.departedAt === null || record.leg !== leg || leg.done) return;
    const passAt = leg.departedAt + pass.at + leg.shift;
    const closes = passAt + windowMs(passAt, leg.lastAnchor?.at ?? leg.departedAt);
    leg.windowTimer = this.clock.setTimeout(() => this.guard(() => {
      leg.windowTimer = undefined;
      if (record.leg !== leg || leg.done || leg.pending[0] !== pass) return;
      this.lose(trainId, record, leg, pass.sensorId, closes - passAt);
    }), closes + 1 - this.clock.now());
  }

  /**
   * The train did not pass the sensor in time: speed 0 first, as `stopTrain` does, then it is
   * unplaced but keeps every block it holds, and its leg ends as lost.
   */
  private lose(trainId: string, record: TrainRecord, leg: Leg, sensorId: string, windowLength: number): void {
    // No ramp step may follow the 0.
    this.clearRamp(leg);
    leg.speed = 0;
    this.callDrive(trainId, 0).catch((error: unknown) => this.guard(() => {
      this.host.report(`${this.trainName(trainId)}: ${messageOf(error)}`);
    }));
    this.guard(() => this.source.cancel(trainId));
    // Blocks it left stay held too, until it is placed again or removed.
    for (const { handle } of record.releases.values()) this.clockClear(handle);
    record.releases.clear();
    record.place = null;
    record.arrival = null;
    record.lost = { sensorId };
    // It is most likely just short of the sensor and may still roll past it.
    record.coastUntil = this.clock.now() + windowLength;
    record.leg = null;
    this.stopWaiting(record, false);
    record.manualSwitch = null;
    leg.finish('lost');
    this.legEnded(trainId, leg);
    const name = this.host.config().sensors.find((s) => s.id === sensorId)?.name ?? sensorId;
    this.guard(() => this.host.report(`${this.trainName(trainId)} did not pass sensor ${name}`));
    this.reservationsChanged();
  }

  /** The train's suggestion, which it keeps. */
  suggestionOf(trainId: string): { ratio: number; blockIds: string[] } {
    const train = this.trainConfig(trainId);
    const suggestion = this.trains.get(trainId)?.suggestion;
    if (!suggestion) throw new Error(`${train.name} has no suggestion`);
    return { ratio: suggestion.ratio, blockIds: [...suggestion.blockIds] };
  }

  /** Removes and returns the train's suggestion. */
  takeSuggestion(trainId: string): { ratio: number; blockIds: string[] } {
    const suggestion = this.suggestionOf(trainId);
    this.trains.get(trainId)!.suggestion = null;
    this.notify();
    return suggestion;
  }

  dismissSuggestion(trainId: string): void {
    this.takeSuggestion(trainId);
  }

  /** Forgets the train's suggestion, if it has one. */
  dropSuggestion(trainId: string): void {
    const record = this.trains.get(trainId);
    if (!record?.suggestion) return;
    record.suggestion = null;
    this.notify();
  }

  /**
   * Two anchors in a row in one leg: keeps a suggestion when the time between their hits is
   * more than 15% off the time between their pass times.
   */
  private checkTiming(
    trainId: string, record: TrainRecord, leg: Leg, from: { sensorId: string; at: number; pass: SensorPass },
    to: SensorPass, at: number,
  ): void {
    const measured = at - from.at;
    const predicted = to.at - from.pass.at;
    // Neither may be 0: a ratio of 0, or from a zero prediction, means nothing.
    if (!(predicted > 0) || !(measured > 0)) return;
    const ratio = measured / predicted;
    // Not |ratio − 1|: in floating point that is just over 0.15 at 0.85 and just under at 1.15.
    if (!Number.isFinite(ratio) || !(Math.abs(measured - predicted) > 0.15 * predicted)) return;
    const blockIds = [...new Set(leg.route.steps.slice(from.pass.step, to.step + 1).map((s) => s.blockId))];
    record.suggestion = { ratio, from: from.sensorId, to: to.sensorId, blockIds };
    this.notify();
  }

  /** A sensor saw a train at `at` on the engine's clock. */
  sensorHit(sensorId: string, at: number): void {
    this.guard(() => this.handleHit(sensorId, at));
  }

  private handleHit(sensorId: string, at: number): void {
    const sensor = this.host.config().sensors.find((s) => s.id === sensorId);
    if (!sensor) return;
    const layout = this.host.layout();
    const drawn = layout.sensors.find((s) => s.sensorId === sensorId);
    if (!drawn) {
      if (this.undrawnReported.has(sensorId)) return;
      this.undrawnReported.add(sensorId);
      this.host.report(`Sensor ${sensor.name} is not on the track drawing`);
      return;
    }

    const candidates: Array<{ trainId: string; passAt: number; lastAnchorAt: number }> = [];
    for (const [trainId, { leg }] of this.trains) {
      if (!leg || leg.phase !== 'moving' || leg.departedAt === null) continue;
      const pass = leg.pending.find((p) => p.sensorId === sensorId);
      if (!pass) continue;
      candidates.push({
        trainId, passAt: leg.departedAt + pass.at + leg.shift, lastAnchorAt: leg.lastAnchor?.at ?? leg.departedAt,
      });
    }
    const winner = pickTrain(candidates, at);
    if (winner !== null) {
      this.anchor(winner, sensorId, at);
      return;
    }

    const blockId = layout.blocks.find((b) => b.cells.some((c) => c.x === drawn.x && c.y === drawn.y))?.id;
    // A train at its stop that still waits for an earlier sensor: a hit in its target block
    // shows it is where it should be. The missed pass is dropped.
    for (const [trainId, record] of this.trains) {
      const { leg } = record;
      if (!leg?.arriving || leg.done || blockId === undefined || leg.route.end.blockId !== blockId) continue;
      leg.pending = [];
      this.blockHits.set(blockId, at);
      this.completeArrival(trainId, record, leg);
      return;
    }

    if (this.positionsUnknown()) return;
    if (blockId !== undefined) {
      if (this.trainStandsIn(blockId, at)) return;
      if (this.coastsIn(blockId, at)) return;
      const last = this.blockHits.get(blockId);
      if (last !== undefined && at - last < this.debounceOf(sensor.settings)) return;
    }
    this.host.emergencyStop(`Sensor ${sensor.name} saw a train no plan expects. Every train is stopped.`);
  }

  /** The hit belongs to this train's leg: its events still to come move by the difference. */
  private anchor(trainId: string, sensorId: string, at: number): void {
    const record = this.trains.get(trainId)!;
    const leg = record.leg!;
    const index = leg.pending.findIndex((p) => p.sensorId === sensorId);
    const pass = leg.pending[index];
    const delta = at - (leg.departedAt! + pass.at + leg.shift);
    const previous = leg.lastAnchor;
    leg.reached = Math.max(leg.reached, at - leg.departedAt! - leg.shift);
    leg.shift += delta;
    leg.pending = leg.pending.slice(index + 1);
    leg.lastAnchor = { sensorId, at, pass };
    this.blockHits.set(pass.blockId, at);
    if (previous) this.checkTiming(trainId, record, leg, previous, pass, at);
    if (leg.arriving) {
      // It stands at its stop already: no events are left to move.
      if (leg.pending.length === 0) this.completeArrival(trainId, record, leg);
      else this.setWindowTimer(trainId, record, leg);
      return;
    }
    // Events now in the past fire inside the shift: the leg may have ended there, so touch
    // nothing of it after this without checking `record.leg === leg` first.
    this.source.shift(trainId, delta);
    // The next window counts from this anchor; a leg that ended has no timer left.
    if (record.leg === leg && !leg.done) this.setWindowTimer(trainId, record, leg);
  }

  /** A train calibrates, or moves without a leg: where trains are is not known well enough. */
  private positionsUnknown(): boolean {
    for (const record of this.trains.values()) if (record.calibration) return true;
    return this.host.config().trains.some((train) => {
      const record = this.trains.get(train.id);
      // A train on a leg or calibrating is driven by the engine; a placed one may be driven by hand.
      if (record?.leg || record?.calibration) return false;
      return this.host.handDriven(train.id);
    });
  }

  /**
   * A train has its place in the block and neither drives a leg nor calibrates; or it drives
   * off from there and has not left the block yet, release margin included. Its start cell and
   * the cells behind its front have no pass times.
   */
  private trainStandsIn(blockId: string, at: number): boolean {
    const margin = this.host.config().engine.marginMs;
    for (const record of this.trains.values()) {
      if (record.place?.blockId !== blockId || record.calibration) continue;
      const { leg } = record;
      if (leg?.phase !== 'moving') return true;
      if (leg.startLeftAt === null || at < leg.startLeftAt + margin) return true;
    }
    return false;
  }

  /** A train lost shortly before `at` still holds the block: the hit is that train coasting on. */
  private coastsIn(blockId: string, at: number): boolean {
    const holder = this.trains.get(this.reserved.get(blockId) ?? '');
    return holder?.lost != null && holder.coastUntil !== null && at <= holder.coastUntil;
  }

  private debounceOf(settings: Record<string, unknown>): number {
    const value = settings.debounceMs;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    return SENSOR_FIELDS.find((f) => f.key === 'debounceMs')!.default as number;
  }

  /** Tells the host a leg that departed is over; call once per leg, wherever it ends. */
  private legEnded(trainId: string, leg: Leg): void {
    this.clockClear(leg.windowTimer);
    leg.windowTimer = undefined;
    if (leg.departedAt === null) return;
    this.guard(() => this.host.legEnded?.(trainId));
  }

  private ramp(trainId: string, record: TrainRecord, leg: Leg, target: number): void {
    this.rampMotion(leg, target, (percent) => this.send(trainId, record, leg, percent));
  }

  /** From the last speed sent to `target` in steps, the first one now. */
  private rampMotion(motion: Motion, target: number, send: (percent: number) => void): void {
    this.clearRamp(motion);
    const from = motion.speed;
    const steps = RAMP_MS / RAMP_STEP_MS;
    for (let k = 1; k <= steps; k++) {
      const percent = Math.round(from + ((target - from) * k) / steps);
      const step = (): void => {
        motion.speed = percent;
        send(percent);
      };
      if (k === 1) step();
      else motion.ramp.push(this.clock.setTimeout(() => this.guard(step), (k - 1) * RAMP_STEP_MS));
    }
  }

  private arrive(trainId: string, record: TrainRecord, leg: Leg): void {
    this.clearRamp(leg);
    leg.speed = 0;
    this.send(trainId, record, leg, 0);
    // A sensor on or after the stop point is not checked for a miss: the train stands in its block.
    leg.pending = leg.pending.filter((pass) => pass.at < leg.schedule.stopAt);
    if (leg.pending.length > 0) {
      // A sensor it should have passed has not seen it yet: hold every block until it does, or
      // until its window closes and the train is lost.
      leg.arriving = new Map();
      for (const [blockId, { handle, at }] of record.releases) {
        this.clockClear(handle);
        leg.arriving.set(blockId, at);
      }
      record.releases.clear();
      this.notify();
      return;
    }
    this.completeArrival(trainId, record, leg);
  }

  /** The train stands at its stop, speed 0 sent: it is placed there and the leg ends. */
  private completeArrival(trainId: string, record: TrainRecord, leg: Leg): void {
    // Release margins held while it waited for its last sensor go on.
    for (const [blockId, at] of leg.arriving ?? []) {
      if (this.reserved.get(blockId) === trainId) this.releaseLater(trainId, record, blockId, Math.max(0, at - this.clock.now()));
    }
    leg.arriving = null;
    const last = leg.route.steps[leg.route.steps.length - 1];
    const entry = leg.schedule.entries[leg.schedule.entries.length - 1];
    record.place = leg.route.end;
    record.arrival = { wayIn: portKey(last.wayIn!), stopMs: leg.schedule.stopAt - entry.enterAt };
    record.leg = null;
    leg.finish('arrived');
    this.legEnded(trainId, leg);
    this.notify();
  }

  /**
   * Stops the train's leg, if any: a moving train is unplaced, a standing one keeps its block.
   * Speed 0 goes out before anything else; the promise never rejects.
   */
  private stopTrain(trainId: string): Promise<void> {
    const record = this.trains.get(trainId);
    const leg = record?.leg;
    if (!record || !leg) return Promise.resolve();
    // No ramp step may follow the 0.
    this.clearRamp(leg);
    leg.speed = 0;
    const stopped = this.callDrive(trainId, 0).catch((error: unknown) => this.guard(() => {
      this.host.report(`${this.trainName(trainId)}: ${messageOf(error)}`);
    }));
    this.guard(() => this.source.cancel(trainId));
    record.leg = null;
    this.stopWaiting(record, false);
    record.manualSwitch = null;
    if (leg.phase === 'moving') {
      this.releaseAll(trainId, record);
      record.place = null;
      record.arrival = null;
    } else {
      this.releaseLeg(trainId, record, leg);
    }
    leg.finish('stopped');
    this.legEnded(trainId, leg);
    // Let a paused flow see that the leg is done.
    leg.wake?.();
    leg.resume?.();
    this.reservationsChanged();
    return stopped;
  }

  /** A switch or the start failed: the train stands where it was. */
  private legFailed(trainId: string, record: TrainRecord, leg: Leg, error: unknown): void {
    if (leg.done) return;
    this.clearRamp(leg);
    this.guard(() => this.source.cancel(trainId));
    const current = record.leg === leg;
    if (current) {
      record.leg = null;
      this.stopWaiting(record, false);
      record.manualSwitch = null;
      this.releaseLeg(trainId, record, leg);
    }
    leg.fail(error);
    this.legEnded(trainId, leg);
    if (current) this.reservationsChanged();
  }

  private send(trainId: string, record: TrainRecord, leg: Leg, percent: number): void {
    this.callDrive(trainId, percent).catch((error: unknown) => this.guard(() => {
      this.host.report(`${this.trainName(trainId)}: ${messageOf(error)}`);
      if (record.leg === leg) void this.stopTrain(trainId);
    }));
  }

  /**
   * `host.drive`, with a synchronous throw turned into a rejection. Every speed goes through
   * here: negative while the train runs backwards.
   */
  private callDrive(trainId: string, percent: number): Promise<void> {
    const signed = this.trains.get(trainId)?.backwards && percent !== 0 ? -percent : percent;
    try {
      return Promise.resolve(this.host.drive(trainId, signed));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  // --- reservations ---

  private release(trainId: string, record: TrainRecord, blockId: string): void {
    record.releases.delete(blockId);
    if (this.reserved.get(blockId) !== trainId) return;
    this.reserved.delete(blockId);
    this.reservationsChanged();
  }

  /** Releases `blockId` for the train after `ms`. */
  private releaseLater(trainId: string, record: TrainRecord, blockId: string, ms: number): void {
    this.clockClear(record.releases.get(blockId)?.handle);
    const handle = this.clock.setTimeout(() => this.guard(() => this.release(trainId, record, blockId)), ms);
    record.releases.set(blockId, { handle, at: this.clock.now() + ms });
  }

  /**
   * The blocks the leg reserved, except the one the train stands in. A block whose release
   * margin from an earlier leg was still running gets the rest of that margin back.
   */
  private releaseLeg(trainId: string, record: TrainRecord, leg: Leg): void {
    if (leg.phase === 'waiting') return; // it reserved nothing yet
    for (const blockId of leg.blocks) {
      if (blockId === record.place?.blockId || this.reserved.get(blockId) !== trainId) continue;
      const at = leg.takenOver.get(blockId);
      if (at === undefined) this.reserved.delete(blockId);
      else this.releaseLater(trainId, record, blockId, Math.max(0, at - this.clock.now()));
    }
  }

  private releaseAll(trainId: string, record: TrainRecord): void {
    for (const { handle } of record.releases.values()) this.clockClear(handle);
    record.releases.clear();
    for (const [blockId, holder] of this.reserved) {
      if (holder === trainId) this.reserved.delete(blockId);
    }
  }

  /** Tells the host, and lets waiting trains try again. */
  private reservationsChanged(): void {
    this.notify();
    this.wakeWaiting();
  }

  private wakeWaiting(): void {
    for (const { leg } of this.trains.values()) {
      const wake = leg?.wake;
      if (!leg || !wake) continue;
      leg.wake = null;
      wake();
    }
  }

  // --- helpers ---

  private clearRamp(motion: Motion): void {
    for (const handle of motion.ramp) this.clock.clearTimeout(handle);
    motion.ramp = [];
  }

  private clockClear(handle: unknown): void {
    if (handle !== undefined) this.clock.clearTimeout(handle);
  }

  /** Timer callbacks never throw: errors go to the host. */
  private guard(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      try {
        this.host.report(messageOf(error));
      } catch {
        // Nowhere left to tell.
      }
    }
  }

  /** `host.changed`, which must not break the engine's own bookkeeping. */
  private notify(): void {
    this.guard(() => this.host.changed());
  }

  private trainConfig(trainId: string): Config['trains'][number] {
    const train = this.host.config().trains.find((t) => t.id === trainId);
    if (!train) throw new Error('no such train');
    return train;
  }

  private record(trainId: string): TrainRecord {
    let record = this.trains.get(trainId);
    if (!record) {
      record = {
        place: null, run: 'idle', step: null, waiting: null, manualSwitch: null, backwards: false,
        lost: null, suggestion: null, coastUntil: null, arrival: null, leg: null, plan: null, calibration: null, releases: new Map(),
        waitText: null, waitSwitch: null,
      };
      this.trains.set(trainId, record);
    }
    return record;
  }

  private blockName(blockId: string): string {
    return this.host.layout().blocks.find((b) => b.id === blockId)?.name ?? blockId;
  }

  private trainName(trainId: string): string {
    return this.host.config().trains.find((t) => t.id === trainId)?.name ?? trainId;
  }
}

/**
 * The groups of trains stuck waiting for each other: the strongly connected components of
 * the wait graph with two or more trains (Tarjan, linear in trains and waits). Each group
 * lists `closer` first if it is in it, then its other trains in `order` (config order); the
 * groups come in the order of their first train in `order`.
 */
export function stuckGroups(order: string[], waits: (id: string) => string[], closer: string | null): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];
  const connect = (id: string): void => {
    index.set(id, index.size);
    low.set(id, index.get(id)!);
    stack.push(id);
    onStack.add(id);
    for (const to of waits(id)) {
      if (!index.has(to)) {
        connect(to);
        low.set(id, Math.min(low.get(id)!, low.get(to)!));
      } else if (onStack.has(to)) {
        low.set(id, Math.min(low.get(id)!, index.get(to)!));
      }
    }
    if (low.get(id) !== index.get(id)) return;
    const group: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      group.push(member);
    } while (member !== id);
    if (group.length > 1) groups.push(group);
  };
  for (const id of order) if (!index.has(id)) connect(id);
  const rank = new Map(order.map((id, i) => [id, i]));
  const at = (id: string): number => rank.get(id) ?? order.length;
  return groups
    .map((group) => [...group].sort((a, b) => (a === closer ? -1 : b === closer ? 1 : at(a) - at(b))))
    .sort((a, b) => Math.min(...a.map(at)) - Math.min(...b.map(at)));
}
