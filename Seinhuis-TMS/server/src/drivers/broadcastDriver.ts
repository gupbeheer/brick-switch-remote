import type { Position } from '../controller.ts';
import type { PacketQueue } from '../hardware/packetQueue.ts';
import { ScanPause } from '../hardware/scanPause.ts';
import type {
  DeviceStatus, Driver, DriverConfig, DriverInfo, LightConfig, Settings, SwitchConfig, TrainConfig,
} from './types.ts';

const PAIRING_MS = 3500;
const MIN_PULSE_MS = 10;
const MAX_PULSE_MS = 2000;

/** Percent per output, by its letter. */
type Levels = Record<string, number>;

/** What differs between the kinds of boxes that listen to advertisements. */
export interface BroadcastBox {
  info: DriverInfo;
  /** Names the kind of box in messages. */
  label: string;
  outputs: readonly string[];
  pairing: readonly string[];
  /** The packet for a speed in percent per output, in the order of `outputs`. */
  packet(...percents: number[]): string[];
}

/** The part of a packet a train, switch or light uses: an output, on all boxes together. */
export function channelOf(item: { settings: Settings }): string {
  return String(item.settings.output);
}

/** Adds `id` to `ids` or takes it out. */
function set(ids: Set<string>, id: string, on: boolean): void {
  if (on) ids.add(id);
  else ids.delete(id);
}

// Every packet carries all outputs and every paired box obeys it, so one driver holds
// the train speeds and lights for all boxes and sends them with each packet. A packet is built when it
// goes on the air, not when it is queued, so a stopped train stays stopped in waiting pulses.
// A pulse that is already on the air is sent again, so the train does not wait for it to end.
export class BroadcastDriver implements Driver {
  readonly info: DriverInfo;
  #box: BroadcastBox;
  #queue: PacketQueue;
  #pause: ScanPause;
  #devices: string[] = [];
  #paired = new Set<string>();
  /** Pairings that are queued or on the air. */
  #pairing = 0;
  #speeds: Levels;
  #lights: LightConfig[] = [];
  /** Ids of the lights that are on, with the changes still queued. Packets are built with these. */
  #lit = new Set<string>();
  /**
   * The same once each change's own packet was built. stopAll goes back to these: a light change
   * it cancels in the queue must not stay on the box, as its caller is told it did not happen.
   */
  #aired = new Set<string>();
  /** The latest send of the speeds. */
  #sent: Promise<void> = Promise.resolve();
  /** What is on the air is not known, so the speeds have to be sent even when unchanged. */
  #unsent = true;
  #listeners: (() => void)[] = [];
  #faults: ((fault: { message: string }) => void)[] = [];

  constructor(queue: PacketQueue, box: BroadcastBox, pause = new ScanPause()) {
    this.#queue = queue;
    this.#pause = pause;
    this.#box = box;
    this.info = box.info;
    this.#speeds = this.#zero();
  }

  async start(): Promise<void> {}

  async close(): Promise<void> {}

  check({ trains, switches, lights }: DriverConfig): string | null {
    const problems: string[] = [];
    const { label, outputs } = this.#box;
    for (const output of outputs) {
      const onIt = (item: { settings: Settings }) => channelOf(item) === output;
      const driven = trains.filter(onIt).length;
      const lamps = lights.filter(onIt).length;
      const switched = switches.some(onIt);
      if (driven > 1) problems.push(`${label} output ${output} is used by two trains`);
      if (driven && switched) problems.push(`${label} output ${output} is used by a train and a switch`);
      if (lamps > 1) problems.push(`${label} output ${output} is used by two lights`);
      if (lamps && switched) problems.push(`${label} output ${output} is used by a light and a switch`);
      if (lamps && driven) problems.push(`${label} output ${output} is used by a light and a train`);
    }
    return problems.join('\n') || null;
  }

  configure({ devices, lights }: DriverConfig): void {
    const before = this.#idle().join();
    this.#lights = lights;
    for (const lit of [this.#lit, this.#aired]) {
      for (const id of lit) if (!lights.some((light) => light.id === id)) lit.delete(id);
    }
    this.#devices = devices.map((device) => device.id);
    for (const id of this.#paired) if (!this.#devices.includes(id)) this.#paired.delete(id);
    this.#keep();
    if (this.#idle().join() === before) return;
    // What is on the air is out of date: with no box paired, the next speed has to be sent even
    // when unchanged; else it goes out now (a new power, a light moved or deleted).
    if (!this.#paired.size) {
      this.#unsent = true;
      return;
    }
    this.#unsent = false;
    this.#sent = this.#queue.run([], () => this.#idle(), () => {
      this.#unsent = true;
    });
    this.#sent.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== 'cancelled') for (const cb of this.#faults) cb({ message: `could not update the lights: ${message}` });
    });
    this.#queue.refresh();
  }

  status(): { devices: Record<string, DeviceStatus>; found: { id: string; name: string }[] } {
    const devices = Object.fromEntries(
      this.#devices.map((id) => {
        const ready = this.#paired.has(id);
        return [id, { ready, status: ready ? 'paired' : 'notPaired' }];
      }),
    );
    return { devices, found: [] };
  }

  async deviceAction(deviceId: string, action: string): Promise<void> {
    if (action !== 'pair') throw new Error(`unknown action: ${action}`);
    if (!this.#devices.includes(deviceId)) throw new Error('unknown device');
    // Pairing takes the air for a few seconds, and a train could not be told to stop.
    if (Object.values(this.#speeds).some(Boolean)) throw new Error(`stop the ${this.#box.label} trains first`);
    this.#pairing++;
    this.#keep();
    try {
      await this.#queue.run([{ uuids: this.#box.pairing, ms: PAIRING_MS }], () => this.#idle());
      // Unless it was removed in the meantime.
      if (this.#devices.includes(deviceId)) this.#paired.add(deviceId);
    } finally {
      this.#pairing--;
      this.#keep();
    }
    for (const cb of this.#listeners) cb();
  }

  async driverAction(action: string): Promise<void> {
    throw new Error(`unknown action: ${action}`);
  }

  setSpeed(train: TrainConfig, percent: number): Promise<void> {
    const output = train.settings.output as string;
    // Not -0 for a reversed train that stops.
    const speed = train.settings.reverse && percent !== 0 ? -percent : percent;
    if (speed === this.#speeds[output] && !this.#unsent) return this.#sent;
    this.#speeds[output] = speed;
    this.#unsent = false;
    const failed = () => {
      this.#unsent = true;
      // Else a later packet would start a train that was reported as not started.
      if (this.#speeds[output] === speed) this.#speeds[output] = 0;
    };
    this.#sent = this.#queue.run([], () => this.#idle(), failed);
    this.#queue.refresh();
    return this.#sent;
  }

  async throwSwitch(item: SwitchConfig, position: Position): Promise<void> {
    if (!this.#paired.has(item.deviceId)) throw new Error('box not paired');
    const { output, power, ms, straightIsForward } = item.settings;
    const forward = (position === 'straight') === straightIsForward;
    const pulse = forward ? Number(power) : -Number(power);
    const uuids = () => this.#packet({ ...this.#running(), [String(output)]: pulse });
    const held = Math.max(MIN_PULSE_MS, Math.min(MAX_PULSE_MS, Number(ms)));
    await this.#pause.during(() => this.#queue.run([{ uuids, ms: held }], () => this.#idle()));
  }

  async setLight(light: LightConfig, on: boolean): Promise<void> {
    if (!this.#paired.has(light.deviceId)) throw new Error('box not paired');
    // Read now: a `configure` that follows must not move this send.
    const { id } = light;
    const output = channelOf(light);
    const power = Number(light.settings.power);
    const was = this.#lit.has(id);
    const aired = this.#aired.has(id);
    set(this.#lit, id, on);
    let built = false;
    let undone = false;
    // Built when it goes on the air, after the commands queued before it.
    const idle = () => {
      if (undone) return this.#idle();
      built = true;
      set(this.#aired, id, on);
      const levels = this.#levels(id);
      if (on) levels[output] = power;
      return this.#idle(levels);
    };
    const failed = () => {
      undone = true;
      // Unless a later call has changed it, or the light is gone.
      const kept = this.#lights.some((item) => item.id === id);
      if (this.#lit.has(id) === on) set(this.#lit, id, was && kept);
      if (built) set(this.#aired, id, aired && kept);
    };
    const sent = this.#queue.run([], idle, failed);
    // A pulse on the air is sent again with the new level for the rest of its time.
    this.#queue.refresh();
    try {
      await sent;
    } catch (error) {
      // Cancelled once its packet was on the air: stopAll keeps that packet, so it took effect.
      if (built && !undone && error instanceof Error && error.message === 'cancelled') return;
      throw error;
    }
  }

  stopAll(): Promise<void> {
    this.#speeds = this.#zero();
    // The light changes this cancels did not happen.
    this.#lit = new Set(this.#aired);
    this.#unsent = false;
    this.#sent = this.#queue.cancel(this.#idle()).catch((error: unknown) => {
      this.#unsent = true;
      throw error;
    });
    return this.#sent;
  }

  onChange(cb: () => void): void {
    this.#listeners.push(cb);
  }

  onFault(cb: (fault: { message: string }) => void): void {
    this.#faults.push(cb);
  }

  // A box does not report switch positions.
  onPosition(): void {}

  // Another kind of box may use the same radio: this one's packet only has to come back when a
  // box listens to it.
  #keep(): void {
    this.#queue.keep(this.#paired.size > 0 || this.#pairing > 0);
  }

  // Per output, the power of its lit light, else 0. `except` is left out.
  #levels(except?: string): Levels {
    const levels = this.#zero();
    for (const light of this.#lights) {
      if (light.id !== except && this.#lit.has(light.id)) levels[channelOf(light)] = Number(light.settings.power);
    }
    return levels;
  }

  // Each output: the train speed, else the light level.
  #running(levels = this.#levels()): Levels {
    return Object.fromEntries(this.#box.outputs.map((output) => [output, this.#speeds[output] || levels[output]!]));
  }

  #idle(levels = this.#levels()): string[] {
    return this.#packet(this.#running(levels));
  }

  #packet(levels: Levels): string[] {
    return this.#box.packet(...this.#box.outputs.map((output) => levels[output]!));
  }

  #zero(): Levels {
    return Object.fromEntries(this.#box.outputs.map((output) => [output, 0]));
  }
}
