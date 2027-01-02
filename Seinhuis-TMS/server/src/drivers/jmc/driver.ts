import type { Position } from '../../controller.ts';
import type { JmcHubs } from '../../hardware/jmcHubs.ts';
import { ScanPause } from '../../hardware/scanPause.ts';
import type {
  DeviceConfig, DeviceStatus, Driver, DriverConfig, LightConfig, Settings, SwitchConfig, TrainConfig,
} from '../types.ts';
import { JMC_INFO } from './info.ts';

/** How long `stopAll` waits for the hubs; the limit is 1 s. */
const STOP_WAIT_MS = 900;
const MIN_PULSE_MS = 10;
const MAX_PULSE_MS = 2000;
const OUTPUTS = ['A', 'B', 'C', 'D', 'E', 'F'];
/** The outputs of a group run at one speed. */
const GROUPS = [['A', 'B'], ['C', 'D'], ['E'], ['F']];

type Fault = { message: string; stopAll?: boolean };

/** What runs on a hub, in percent per output. Lights come from the config. */
interface Running {
  speeds: Map<string, number>;
  pulses: Map<string, number>;
}

/** Shared by all pulses that were asked for before the same `stopAll`. */
interface Token {
  cancelled: boolean;
  wake: Set<() => void>;
}

const outputOf = (item: { settings: Settings }) => String(item.settings.output);
const outputsOf = (device: DeviceConfig | undefined) => OUTPUTS.slice(0, device?.settings.outputs === '4' ? 4 : 6);

// A command always holds all outputs of a hub, so the driver keeps what runs on each and sends the whole.
export class JmcDriver implements Driver {
  readonly info = JMC_INFO;
  #hubs: JmcHubs;
  #pause: ScanPause;
  #config: DriverConfig = { settings: {}, devices: [], trains: [], switches: [], lights: [], sensors: [] };
  #running = new Map<string, Running>();
  /** Ids of the lights that are on. */
  #lit = new Set<string>();
  /** Per group of a hub, its latest pulse: pulses that share a speed take turns. */
  #pulses = new Map<string, Promise<unknown>>();
  #token: Token = { cancelled: false, wake: new Set() };
  #faultCallbacks: ((fault: Fault) => void)[] = [];

  constructor(hubs: JmcHubs, pause = new ScanPause()) {
    this.#hubs = hubs;
    this.#pause = pause;
    hubs.onDisconnect((id) => {
      // It stops when it is connected again; only its lights come back.
      this.#running.delete(id);
      // The other trains must not run into the one that was lost.
      void this.stopAll();
      this.#fault({ message: `hub disconnected: ${this.#hubName(id)}`, stopAll: true });
    });
    // Its lights must come back.
    hubs.onConnect((id) => this.#update(id));
  }

  async start(): Promise<void> {}

  async close(): Promise<void> {
    await this.#hubs.close();
  }

  check({ devices, trains, switches, lights }: DriverConfig): string | null {
    const problems: string[] = [];
    for (const [i, device] of devices.entries()) {
      const { hubId } = device.settings;
      if (hubId && devices.findIndex((other) => other.settings.hubId === hubId) < i) {
        problems.push(`${device.name}: this hub is already used by another device`);
      }
      const uses = (item: { deviceId: string; settings: Settings }, outputs: string[]) =>
        item.deviceId === device.id && outputs.includes(outputOf(item));
      const has = outputsOf(device);
      for (const output of OUTPUTS.filter((other) => !has.includes(other))) {
        if ([...trains, ...switches, ...lights].some((item) => uses(item, [output]))) {
          problems.push(`${device.name}: this hub has no output ${output}`);
        }
      }
      for (const group of GROUPS) {
        const driven = trains.filter((item) => uses(item, group)).length;
        const lamps = lights.filter((item) => uses(item, group)).length;
        const switched = switches.some((item) => uses(item, group));
        const names =
          group.length > 1
            ? `${device.name}: outputs ${group.join(' and ')} share one speed, so they`
            : `${device.name}: output ${group[0]}`;
        if (driven > 1) problems.push(`${names} cannot serve two trains`);
        if (driven && switched) problems.push(`${names} cannot serve a train and a switch`);
        if (driven && lamps) problems.push(`${names} cannot serve a train and a light`);
        if (lamps && switched) problems.push(`${names} cannot serve a light and a switch`);
      }
      for (const output of OUTPUTS) {
        if (lights.filter((item) => uses(item, [output])).length > 1) {
          problems.push(`${device.name}: output ${output} is used by two lights`);
        }
      }
    }
    return problems.join('\n') || null;
  }

  configure(config: DriverConfig): void {
    const connected = [...this.#connected()];
    const before = connected.map((id) => this.#levels(id).join());
    this.#config = config;
    for (const id of this.#lit) if (!config.lights.some((light) => light.id === id)) this.#lit.delete(id);
    // A light has a new power, was moved or deleted.
    connected.forEach((id, i) => {
      if (this.#levels(id).join() !== before[i]) this.#update(id);
    });
  }

  status(): { devices: Record<string, DeviceStatus>; found: { id: string; name: string }[] } {
    const hubs = this.#hubs.list();
    const devices = this.#config.devices.map((device): [string, DeviceStatus] => {
      const hub = hubs.find(({ id }) => id === device.settings.hubId);
      const ready = hub?.connected ?? false;
      return [device.id, { ready, status: ready ? 'connected' : 'disconnected', battery: ready ? hub!.battery : null }];
    });
    return { devices: Object.fromEntries(devices), found: hubs.map(({ id, name }) => ({ id, name })) };
  }

  async deviceAction(deviceId: string, action: string): Promise<void> {
    if (action !== 'connect') throw new Error(`unknown action: ${action}`);
    await this.#hubs.connect(this.#hubOf(deviceId), outputsOf(this.#deviceOf(deviceId)).length);
  }

  async driverAction(action: string): Promise<void> {
    if (action !== 'scan') throw new Error(`unknown action: ${action}`);
    this.#hubs.scan();
  }

  async setSpeed(train: TrainConfig, percent: number): Promise<void> {
    const id = this.#hubOf(train.deviceId);
    const { speeds } = this.#on(id);
    const output = outputOf(train);
    // Not -0 for a reversed train that stops.
    const speed = train.settings.reverse && percent !== 0 ? -percent : percent;
    speeds.set(output, speed);
    try {
      await this.#send(id);
    } catch (error) {
      // The state is repeated, which would start a train that was reported as not started.
      if (speed !== 0 && speeds.get(output) === speed) {
        speeds.set(output, 0);
        this.#send(id).catch(() => {});
      }
      throw error;
    }
  }

  async throwSwitch(item: SwitchConfig, position: Position): Promise<void> {
    const id = this.#hubOf(item.deviceId);
    const output = outputOf(item);
    const { power, ms, straightIsForward } = item.settings;
    const forward = (position === 'straight') === straightIsForward;
    const token = this.#token;
    const run = async () => {
      if (token.cancelled) throw new Error('cancelled');
      const { pulses } = this.#on(id);
      pulses.set(output, forward ? Number(power) : -Number(power));
      try {
        await this.#send(id);
        await this.#hold(Math.max(MIN_PULSE_MS, Math.min(MAX_PULSE_MS, Number(ms))), token);
      } finally {
        pulses.delete(output);
        // Also after a failure: the hub may have heard the pulse.
        if (!token.cancelled) await this.#send(id);
      }
      if (token.cancelled) throw new Error('cancelled');
    };
    const group = `${id}/${GROUPS.findIndex((outputs) => outputs.includes(output))}`;
    await this.#pause.during(() => {
      const pulse = (this.#pulses.get(group) ?? Promise.resolve()).then(run);
      this.#pulses.set(group, pulse.catch(() => {}));
      return pulse;
    });
  }

  async setLight(light: LightConfig, on: boolean): Promise<void> {
    const id = this.#hubOf(light.deviceId);
    const was = this.#lit.has(light.id);
    this.#light(light.id, on);
    try {
      await this.#send(id);
    } catch (error) {
      if (this.#lit.has(light.id) === on) {
        this.#light(light.id, was && this.#config.lights.some((item) => item.id === light.id));
        this.#send(id).catch(() => {});
      }
      throw error;
    }
  }

  async stopAll(): Promise<void> {
    this.#token.cancelled = true;
    for (const wake of this.#token.wake) wake();
    this.#token = { cancelled: false, wake: new Set() };
    for (const { speeds, pulses } of this.#running.values()) {
      speeds.clear();
      pulses.clear();
    }
    // All at once: a slow hub must not delay the others.
    await Promise.all([...this.#connected()].map((id) => this.#stop(id)));
  }

  onChange(cb: () => void): void {
    this.#hubs.onChange(cb);
  }

  // The hub does not report switch positions.
  onPosition(): void {}

  onFault(cb: (fault: Fault) => void): void {
    this.#faultCallbacks.push(cb);
  }

  async #stop(id: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('no answer')), STOP_WAIT_MS);
    });
    try {
      await Promise.race([this.#send(id), late]);
    } catch (error) {
      this.#fault({ message: `could not stop hub ${this.#hubName(id)}: ${(error as Error).message}` });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Ends early when the token is cancelled. */
  #hold(ms: number, token: Token): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        token.wake.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      token.wake.add(done);
    });
  }

  #light(id: string, on: boolean): void {
    if (on) this.#lit.add(id);
    else this.#lit.delete(id);
  }

  #on(id: string): Running {
    let running = this.#running.get(id);
    if (!running) this.#running.set(id, (running = { speeds: new Map(), pulses: new Map() }));
    return running;
  }

  #send(id: string): Promise<void> {
    return this.#hubs.setPower(id, this.#levels(id));
  }

  /** Sends what changed without a command: lights, or a new link. */
  #update(id: string): void {
    this.#send(id).catch((error: Error) => this.#fault({ message: `could not update hub ${this.#hubName(id)}: ${error.message}` }));
  }

  /** Percent per output: a pulse, else the train, else the light. */
  #levels(id: string): number[] {
    const running = this.#running.get(id);
    const device = this.#config.devices.find((item) => item.settings.hubId === id);
    return outputsOf(device).map((output) => {
      const light = this.#config.lights.find(
        (item) => this.#lit.has(item.id) && outputOf(item) === output && this.#deviceOf(item.deviceId)?.settings.hubId === id,
      );
      return running?.pulses.get(output) ?? (running?.speeds.get(output) || Number(light?.settings.power ?? 0));
    });
  }

  #connected(): Set<string> {
    return new Set(this.#hubs.list().filter((hub) => hub.connected).map((hub) => hub.id));
  }

  #fault(fault: Fault): void {
    for (const cb of this.#faultCallbacks) cb(fault);
  }

  #hubName(id: string): string {
    return this.#hubs.list().find((hub) => hub.id === id)?.name ?? id;
  }

  #deviceOf(id: string): DeviceConfig | undefined {
    return this.#config.devices.find((item) => item.id === id);
  }

  #hubOf(deviceId: string): string {
    const device = this.#deviceOf(deviceId);
    if (!device) throw new Error('unknown device');
    return String(device.settings.hubId);
  }
}
