import type { Position } from '../../controller.ts';
import { PAIRING, packet } from '../../hardware/aSeries.ts';
import type { PacketQueue } from '../../hardware/packetQueue.ts';
import type { DeviceStatus, Driver, DriverConfig, LightConfig, Settings, SwitchConfig, TrainConfig } from '../types.ts';
import { ASERIES_INFO } from './info.ts';

const PAIRING_MS = 3500;
const MIN_PULSE_MS = 10;
const MAX_PULSE_MS = 2000;
const OUTPUTS = ['A', 'B'] as const;

type Output = (typeof OUTPUTS)[number];
type Levels = Record<Output, number>;

/** The part of a packet a train, switch or light uses: an output, on all boxes together. */
export function channelOf(item: { settings: Settings }): string {
  return String(item.settings.output);
}

// Every packet carries both outputs and every paired box obeys it, so one driver holds
// the train speeds and lights for all boxes and sends them with each packet. A packet is built when it
// goes on the air, not when it is queued, so a stopped train stays stopped in waiting pulses.
// A pulse that is already on the air is sent again, so the train does not wait for it to end.
export class ASeriesDriver implements Driver {
  readonly info = ASERIES_INFO;
  #queue: PacketQueue;
  #devices: string[] = [];
  #paired = new Set<string>();
  #speeds: Record<Output, number> = { A: 0, B: 0 };
  #lights: LightConfig[] = [];
  /** Ids of the lights that are on. */
  #lit = new Set<string>();
  /** The latest send of the speeds. */
  #sent: Promise<void> = Promise.resolve();
  /** What is on the air is not known, so the speeds have to be sent even when unchanged. */
  #unsent = true;
  #listeners: (() => void)[] = [];

  constructor(queue: PacketQueue) {
    this.#queue = queue;
  }

  async start(): Promise<void> {}

  async close(): Promise<void> {}

  check({ trains, switches, lights }: DriverConfig): string | null {
    const problems: string[] = [];
    for (const output of OUTPUTS) {
      const onIt = (item: { settings: Settings }) => channelOf(item) === output;
      const driven = trains.filter(onIt).length;
      const lamps = lights.filter(onIt).length;
      const switched = switches.some(onIt);
      if (driven > 1) problems.push(`A Series output ${output} is used by two trains`);
      if (driven && switched) problems.push(`A Series output ${output} is used by a train and a switch`);
      if (lamps > 1) problems.push(`A Series output ${output} is used by two lights`);
      if (lamps && switched) problems.push(`A Series output ${output} is used by a light and a switch`);
      if (lamps && driven) problems.push(`A Series output ${output} is used by a light and a train`);
    }
    return problems.join('\n') || null;
  }

  configure({ devices, lights }: DriverConfig): void {
    const before = this.#idle().join();
    this.#lights = lights;
    for (const id of this.#lit) if (!lights.some((light) => light.id === id)) this.#lit.delete(id);
    // What is on the air is out of date, so the next speed has to be sent even when unchanged.
    if (this.#idle().join() !== before) this.#unsent = true;
    this.#devices = devices.map((device) => device.id);
    for (const id of this.#paired) if (!this.#devices.includes(id)) this.#paired.delete(id);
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
    if (this.#speeds.A || this.#speeds.B) throw new Error('stop the A Series trains first');
    await this.#queue.run([{ uuids: PAIRING, ms: PAIRING_MS }], () => this.#idle());
    this.#paired.add(deviceId);
    for (const cb of this.#listeners) cb();
  }

  async driverAction(action: string): Promise<void> {
    throw new Error(`unknown action: ${action}`);
  }

  setSpeed(train: TrainConfig, percent: number): Promise<void> {
    const output = train.settings.output as Output;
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
    const uuids = () => {
      const levels = this.#levels();
      return output === 'A'
        ? packet(pulse, this.#speeds.B || levels.B)
        : packet(this.#speeds.A || levels.A, pulse);
    };
    const held = Math.max(MIN_PULSE_MS, Math.min(MAX_PULSE_MS, Number(ms)));
    await this.#queue.run([{ uuids, ms: held }], () => this.#idle());
  }

  async setLight(light: LightConfig, on: boolean): Promise<void> {
    if (!this.#paired.has(light.deviceId)) throw new Error('box not paired');
    const { id } = light;
    const was = this.#lit.has(id);
    if (on) this.#lit.add(id);
    else this.#lit.delete(id);
    // The levels of this call: a `configure` that follows must not move this send.
    let levels: Levels | undefined = this.#levels();
    if (on) levels[channelOf(light) as Output] = Number(light.settings.power);
    const failed = () => {
      levels = undefined;
      // Unless a later call has changed it.
      if (this.#lit.has(id) !== on) return;
      if (was) this.#lit.add(id);
      else this.#lit.delete(id);
    };
    const sent = this.#queue.run([], () => this.#idle(levels), failed);
    this.#queue.refresh();
    return sent;
  }

  stopAll(): Promise<void> {
    this.#speeds = { A: 0, B: 0 };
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

  // A box does not report switch positions.
  onPosition(): void {}

  // Per output, the power of its lit light, else 0.
  #levels(): Levels {
    const levels: Levels = { A: 0, B: 0 };
    for (const light of this.#lights) {
      if (this.#lit.has(light.id)) levels[channelOf(light) as Output] = Number(light.settings.power);
    }
    return levels;
  }

  // Each output: the train speed, else the light level.
  #idle(levels = this.#levels()): string[] {
    return packet(this.#speeds.A || levels.A, this.#speeds.B || levels.B);
  }
}
