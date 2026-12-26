import { createHash, timingSafeEqual } from 'node:crypto';
import { parseConfig } from './config.ts';
import type { BoxConfig, Config, SwitchConfig, TrainConfig } from './config.ts';
import { STOP } from './hardware/aSeries.ts';
import { ASeriesBox } from './hardware/aSeriesBox.ts';
import type { HubInfo, Hubs } from './hardware/hubs.ts';
import type { PacketQueue } from './hardware/packetQueue.ts';
import type { Cell, Layout } from './layout/geometry.ts';
import { parseLayout } from './layout/layout.ts';

export type Position = 'straight' | 'turn';

export interface State {
  config: Omit<Config, 'pin'> & { hasPin: boolean };
  layout: Layout;
  hubs: HubInfo[];
  speeds: Record<string, number>;
  switchPositions: Record<string, Position | null>;
  pairedBoxes: string[];
  /** Ids of the switches, boxes and hubs with a command in progress. */
  busy: string[];
  errors: string[];
}

const MAX_ERRORS = 20;

function upsert<T extends { id: string }>(items: T[], item: T): T[] {
  return items.some(({ id }) => id === item.id)
    ? items.map((old) => (old.id === item.id ? item : old))
    : [...items, item];
}

function without<T extends { id: string }>(items: T[], id: string): T[] {
  return items.filter((item) => item.id !== id);
}

// Hashes have one length, which timingSafeEqual needs.
function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export class Controller {
  #hubs: Hubs;
  #queue: PacketQueue;
  #config: Config;
  #save: (c: Config) => Promise<void>;
  #layout: Layout;
  #saveLayout: (l: Layout) => Promise<void>;
  #boxes = new Map<string, ASeriesBox>();
  #speeds = new Map<string, number>();
  /** Number of the latest speed command per train. */
  #latest = new Map<string, number>();
  #positions = new Map<string, Position | null>();
  #busy = new Set<{ id: string }>();
  #errors: string[] = [];
  #listeners: ((s: State) => void)[] = [];
  #edits: Promise<unknown> = Promise.resolve();

  constructor(deps: {
    hubs: Hubs;
    queue: PacketQueue;
    config: Config;
    save: (c: Config) => Promise<void>;
    layout: Layout;
    saveLayout: (l: Layout) => Promise<void>;
    /** Why the saved layout could not be used. */
    layoutWarning?: string | null;
  }) {
    this.#hubs = deps.hubs;
    this.#queue = deps.queue;
    this.#config = deps.config;
    this.#save = deps.save;
    this.#layout = deps.layout;
    this.#saveLayout = deps.saveLayout;
    if (deps.layoutWarning) this.#errors.push(deps.layoutWarning);
    this.#hubs.onChange(() => this.#changed());
    this.#hubs.onDisconnect((id) => {
      const name = this.#hubs.list().find((hub) => hub.id === id)?.name ?? id;
      void this.stopAll(`hub disconnected: ${name}`);
    });
  }

  state(): State {
    const { pin, ...config } = this.#config;
    return structuredClone({
      config: { ...config, hasPin: pin !== null },
      layout: this.#layout,
      hubs: this.#hubs.list(),
      speeds: Object.fromEntries(this.#speeds),
      switchPositions: Object.fromEntries(this.#positions),
      pairedBoxes: config.boxes.filter((box) => this.#boxes.get(box.id)?.paired).map((box) => box.id),
      busy: [...new Set([...this.#busy].map(({ id }) => id))],
      errors: this.#errors,
    });
  }

  onChange(cb: (s: State) => void): void {
    this.#listeners.push(cb);
  }

  async setSpeed(trainId: string, percent: number): Promise<void> {
    const train = this.#config.trains.find((t) => t.id === trainId);
    if (!train) return this.#report('unknown train');
    if (!Number.isFinite(percent)) return this.#report('invalid speed');
    const speed = Math.max(-100, Math.min(100, percent));
    const call = this.#supersede(trainId);
    try {
      await this.#hubs.setPower(train.hubId, train.port, speed);
    } catch (error) {
      return this.#fail(error);
    }
    // A later command or a stop decides what the train does now.
    if (this.#latest.get(trainId) !== call) return;
    this.#speeds.set(trainId, speed);
    this.#changed();
  }

  async throwSwitch(switchId: string, position: Position): Promise<void> {
    const item = this.#config.switches.find((s) => s.id === switchId);
    if (!item) return this.#report('unknown switch');
    if (position !== 'straight' && position !== 'turn') return this.#report('invalid position');
    const box = this.#box(item.boxId);
    if (!box.paired) return this.#report('box not paired');
    if (!Number.isFinite(item.power) || !Number.isFinite(item.ms)) return this.#report('invalid switch pulse');
    const forward = (position === 'straight') === item.straightIsForward;
    // Unknown until the whole pulse has been sent.
    this.#positions.set(switchId, null);
    await this.#whileBusy(switchId, async () => {
      await box.pulse(item.output, forward ? item.power : -item.power, item.ms);
      this.#positions.set(switchId, position);
    });
  }

  async pairBox(boxId: string): Promise<void> {
    if (!this.#config.boxes.some((box) => box.id === boxId)) return this.#report('unknown box');
    await this.#whileBusy(boxId, () => this.#box(boxId).pair());
  }

  /** Stops everything that moves. Never rejects for a command that failed; that ends up in `errors`. */
  async stopAll(reason?: string): Promise<void> {
    const connected = new Set(this.#hubs.list().filter((hub) => hub.connected).map((hub) => hub.id));
    // Trains first, all at once: a slow hub or the advertiser must not delay the others.
    const stops = this.#config.trains.map((train) => {
      this.#supersede(train.id);
      this.#speeds.set(train.id, 0);
      return connected.has(train.hubId) ? this.#hubs.setPower(train.hubId, train.port, 0) : Promise.resolve();
    });
    stops.push(this.#queue.cancel(STOP));
    const results = Promise.allSettled(stops);
    this.#busy.clear();
    if (reason === undefined) this.#changed();
    else this.#report(reason);
    for (const result of await results) {
      if (result.status === 'rejected') this.#fail(result.reason);
    }
  }

  scanHubs(): void {
    this.#hubs.scan();
  }

  async connectHub(hubId: string): Promise<void> {
    await this.#whileBusy(hubId, () => this.#hubs.connect(hubId));
  }

  async saveTrain(t: TrainConfig): Promise<void> {
    await this.#editTrains(t.id, (config) => ({ ...config, trains: upsert(config.trains, t) }));
  }

  async deleteTrain(id: string): Promise<void> {
    await this.#editTrains(id, (config) => ({ ...config, trains: without(config.trains, id) }));
  }

  async saveSwitch(s: SwitchConfig): Promise<void> {
    await this.#editSwitches(s.id, (config) => ({ ...config, switches: upsert(config.switches, s) }));
  }

  async deleteSwitch(id: string): Promise<void> {
    await this.#editSwitches(id, (config) => {
      if (this.#layout.cells.some((cell) => cell.switchId === id)) throw new Error('switch is used in the track layout');
      return { ...config, switches: without(config.switches, id) };
    });
  }

  async saveBox(b: BoxConfig): Promise<void> {
    await this.#edit((config) => ({ ...config, boxes: upsert(config.boxes, b) }));
  }

  async deleteBox(id: string): Promise<void> {
    await this.#edit((config) => {
      if (config.switches.some((s) => s.boxId === id)) throw new Error('box still has switches');
      return { ...config, boxes: without(config.boxes, id) };
    });
    this.#boxes.delete(id);
  }

  /** Replaces the layout, if `baseVersion` is still the current one. */
  async saveLayout(layout: unknown, baseVersion: number): Promise<void> {
    await this.#serialise(async () => {
      if (baseVersion !== this.#layout.version) throw new Error('the layout was changed elsewhere');
      const next = parseLayout(layout, new Set(this.#config.switches.map((s) => s.id)));
      // The server knows where the manual switches are; a draft may be older than the last tap.
      for (const cell of next.cells) {
        if (cell.kind === 'manualSwitch') cell.manualPosition = this.#manualSwitch(cell.x, cell.y)?.manualPosition ?? null;
      }
      await this.#commitLayout({ ...next, version: this.#layout.version + 1 });
    });
  }

  /** Records where a switch was put by hand; the version stays, so a draft can still be saved. */
  async setManualSwitch(x: number, y: number, position: Position): Promise<void> {
    await this.#serialise(async () => {
      const target = this.#manualSwitch(x, y);
      if (!target) throw new Error('no manual switch there');
      const cells = this.#layout.cells.map((cell) => (cell === target ? { ...cell, manualPosition: position } : cell));
      await this.#commitLayout(parseLayout({ ...this.#layout, cells }));
    });
  }

  async setPin(pin: string | null): Promise<void> {
    await this.#edit((config) => ({ ...config, pin }));
  }

  checkPin(pin: string): boolean {
    const expected = this.#config.pin;
    if (expected === null) return true;
    return typeof pin === 'string' && timingSafeEqual(digest(pin), digest(expected));
  }

  dismissError(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.#errors.length) return;
    this.#errors.splice(index, 1);
    this.#changed();
  }

  // One edit at a time, so none is built on a config or layout that is about to be replaced.
  #serialise(job: () => Promise<void>): Promise<void> {
    const result = this.#edits.then(job);
    this.#edits = result.catch(() => {});
    return result;
  }

  #edit(change: (config: Config) => Config): Promise<void> {
    return this.#serialise(async () => {
      const next = parseConfig(change(this.#config));
      await this.#save(next);
      this.#config = next;
      this.#changed();
    });
  }

  async #commitLayout(next: Layout): Promise<void> {
    await this.#saveLayout(next);
    this.#layout = next;
    this.#changed();
  }

  #manualSwitch(x: number, y: number): Cell | undefined {
    return this.#layout.cells.find((cell) => cell.kind === 'manualSwitch' && cell.x === x && cell.y === y);
  }

  // A motor that no train points at any more could not be stopped, so stop it now.
  async #editTrains(id: string, change: (config: Config) => Config): Promise<void> {
    let old: TrainConfig | undefined;
    await this.#edit((config) => {
      old = config.trains.find((t) => t.id === id);
      return change(config);
    });
    const now = this.#config.trains.find((t) => t.id === id);
    if (!old || (now && now.hubId === old.hubId && now.port === old.port)) return;
    this.#supersede(id);
    this.#speeds.delete(id);
    this.#changed();
    if (!this.#hubs.list().some((hub) => hub.id === old!.hubId && hub.connected)) return;
    await this.#hubs.setPower(old.hubId, old.port, 0).catch((error: unknown) => this.#fail(error));
  }

  // The position of a switch that is wired differently is not known.
  async #editSwitches(id: string, change: (config: Config) => Config): Promise<void> {
    const wiring = () => {
      const s = this.#config.switches.find((item) => item.id === id);
      return s && `${s.boxId}/${s.output}/${s.straightIsForward}`;
    };
    const before = wiring();
    await this.#edit(change);
    const after = wiring();
    if (after === before) return;
    if (after === undefined) this.#positions.delete(id);
    else if (this.#positions.has(id)) this.#positions.set(id, null);
    this.#changed();
  }

  #box(id: string): ASeriesBox {
    let box = this.#boxes.get(id);
    if (!box) {
      box = new ASeriesBox(this.#queue);
      this.#boxes.set(id, box);
    }
    return box;
  }

  async #whileBusy(id: string, action: () => Promise<void>): Promise<void> {
    const job = { id };
    this.#busy.add(job);
    this.#changed();
    try {
      await action();
    } catch (error) {
      this.#fail(error);
    } finally {
      this.#busy.delete(job);
      this.#changed();
    }
  }

  #supersede(trainId: string): number {
    const call = (this.#latest.get(trainId) ?? 0) + 1;
    this.#latest.set(trainId, call);
    return call;
  }

  #fail(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    // What stopAll drops rejects with this; that is no failure.
    if (message !== 'cancelled') this.#report(message);
  }

  #report(message: string): void {
    this.#errors = [...this.#errors, message].slice(-MAX_ERRORS);
    this.#changed();
  }

  #changed(): void {
    if (this.#listeners.length === 0) return;
    const state = this.state();
    for (const cb of this.#listeners) cb(state);
  }
}
