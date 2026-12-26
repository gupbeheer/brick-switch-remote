import type { Position } from '../../controller.ts';
import { PAIRING, STOP, packet } from '../../hardware/aSeries.ts';
import type { PacketQueue } from '../../hardware/packetQueue.ts';
import type { DeviceStatus, Driver, DriverConfig, LightConfig, SwitchConfig, TrainConfig } from '../types.ts';
import { ASERIES_INFO } from './info.ts';

const PAIRING_MS = 3500;
const MIN_PULSE_MS = 10;
const MAX_PULSE_MS = 2000;
const OUTPUTS = ['A', 'B'] as const;

type Output = (typeof OUTPUTS)[number];

// Every packet carries both outputs and every paired box obeys it, so one driver holds
// the train speeds for all boxes and sends them with each packet. A packet is built when it
// goes on the air, not when it is queued, so a stopped train stays stopped in waiting pulses.
// A pulse that is already on the air is sent again, so the train does not wait for it to end.
export class ASeriesDriver implements Driver {
  readonly info = ASERIES_INFO;
  #queue: PacketQueue;
  #devices: string[] = [];
  #paired = new Set<string>();
  #speeds: Record<Output, number> = { A: 0, B: 0 };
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

  check({ trains, switches }: DriverConfig): string | null {
    const problems: string[] = [];
    for (const output of OUTPUTS) {
      const driven = trains.filter((t) => t.settings.output === output).length;
      if (driven > 1) problems.push(`A Series output ${output} is used by two trains`);
      if (driven && switches.some((s) => s.settings.output === output)) {
        problems.push(`A Series output ${output} is used by a train and a switch`);
      }
    }
    return problems.join('\n') || null;
  }

  configure({ devices }: DriverConfig): void {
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
    const uuids = () => (output === 'A' ? packet(pulse, this.#speeds.B) : packet(this.#speeds.A, pulse));
    const held = Math.max(MIN_PULSE_MS, Math.min(MAX_PULSE_MS, Number(ms)));
    await this.#queue.run([{ uuids, ms: held }], () => this.#idle());
  }

  async setLight(_light: LightConfig, _on: boolean): Promise<void> {
    throw new Error('unknown role: light');
  }

  stopAll(): Promise<void> {
    this.#speeds = { A: 0, B: 0 };
    this.#unsent = false;
    this.#sent = this.#queue.cancel(STOP).catch((error: unknown) => {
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

  #idle(): string[] {
    return packet(this.#speeds.A, this.#speeds.B);
  }
}
