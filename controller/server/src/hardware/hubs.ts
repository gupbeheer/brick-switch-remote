export type Port = 'A' | 'B';

export interface HubInfo {
  id: string;
  name: string;
  connected: boolean;
  battery: number | null;
}

export interface Hubs {
  scan(): void;
  stopScan(): void;
  list(): HubInfo[];
  connect(id: string): Promise<void>;
  setPower(id: string, port: Port, percent: number): Promise<void>;
  onChange(cb: () => void): void;
  onDisconnect(cb: (id: string) => void): void;
}

interface MotorLike {
  setPower(power: number): Promise<unknown>;
}

interface HubLike {
  readonly uuid: string;
  readonly name: string;
  readonly batteryLevel: number;
  connect(): Promise<unknown>;
  waitForDeviceAtPort(port: string): Promise<MotorLike>;
  on(event: 'disconnect' | 'batteryLevel', listener: () => void): unknown;
  on(event: 'detach', listener: (device: { readonly portName: string }) => void): unknown;
}

/** The part of node-poweredup's `PoweredUP` that is used here. */
export interface PoweredUPLike {
  scan(): unknown;
  stop(): void;
  on(event: 'discover', listener: (hub: HubLike) => void): unknown;
}

/** How long `setPower` waits for a motor to show up on its port. */
const MOTOR_WAIT_MS = 2000;

function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function clamp(percent: number): number {
  return Math.max(-100, Math.min(100, percent));
}

class Listeners {
  private changeCallbacks: (() => void)[] = [];
  private disconnectCallbacks: ((id: string) => void)[] = [];

  onChange(cb: () => void): void {
    this.changeCallbacks.push(cb);
  }

  onDisconnect(cb: (id: string) => void): void {
    this.disconnectCallbacks.push(cb);
  }

  protected changed(): void {
    for (const cb of this.changeCallbacks) cb();
  }

  protected disconnected(id: string): void {
    for (const cb of this.disconnectCallbacks) cb(id);
    this.changed();
  }
}

export class FakeHubs extends Listeners implements Hubs {
  /** Last power per motor, keyed `"<id>/<port>"`. */
  power = new Map<string, number>();
  private hubs = new Map<string, HubInfo>();

  add(info: HubInfo): void {
    this.hubs.set(info.id, { ...info });
    this.changed();
  }

  drop(id: string): void {
    const hub = this.hubs.get(id);
    if (!hub) return;
    hub.connected = false;
    hub.battery = null;
    this.disconnected(id);
  }

  scan(): void {}

  stopScan(): void {}

  list(): HubInfo[] {
    return [...this.hubs.values()].map((hub) => ({ ...hub }));
  }

  async connect(id: string): Promise<void> {
    const hub = this.hubs.get(id);
    if (!hub) throw new Error('unknown hub');
    hub.connected = true;
    this.changed();
  }

  async setPower(id: string, port: Port, percent: number): Promise<void> {
    if (!this.hubs.get(id)?.connected) throw new Error('hub not connected');
    this.power.set(`${id}/${port}`, clamp(percent));
  }
}

interface Entry {
  hub: HubLike;
  connected: boolean;
  connecting?: Promise<void>;
  motors: Map<Port, Promise<MotorLike>>;
  /** Number of the latest `setPower` call per port. */
  latest: Map<Port, number>;
}

export class PoweredUpHubs extends Listeners implements Hubs {
  private hubs = new Map<string, Entry>();
  private poweredUp?: Promise<PoweredUPLike>;
  private scanning = false;

  constructor(poweredUp?: PoweredUPLike) {
    super();
    if (poweredUp) this.poweredUp = Promise.resolve(this.listen(poweredUp));
  }

  scan(): void {
    if (this.scanning) return;
    this.scanning = true;
    this.withPoweredUp(async (poweredUp) => {
      if (this.scanning) await poweredUp.scan();
    });
  }

  stopScan(): void {
    if (!this.scanning) return;
    this.scanning = false;
    this.withPoweredUp((poweredUp) => poweredUp.stop());
  }

  list(): HubInfo[] {
    return [...this.hubs].map(([id, { hub, connected }]) => ({
      id,
      name: hub.name,
      connected,
      battery: connected ? hub.batteryLevel : null,
    }));
  }

  async connect(id: string): Promise<void> {
    const entry = this.hubs.get(id);
    if (!entry) throw new Error('unknown hub');
    if (entry.connected) return;
    entry.connecting ??= (async () => {
      try {
        await entry.hub.connect();
        entry.connected = true;
        this.changed();
      } finally {
        entry.connecting = undefined;
      }
    })();
    return entry.connecting;
  }

  async setPower(id: string, port: Port, percent: number): Promise<void> {
    const entry = this.hubs.get(id);
    if (!entry?.connected) throw new Error('hub not connected');
    const { motors, latest } = entry;
    const call = (latest.get(port) ?? 0) + 1;
    latest.set(port, call);
    let motor = motors.get(port);
    if (!motor) {
      motor = entry.hub.waitForDeviceAtPort(port);
      motors.set(port, motor);
    }
    // A call that gives up here never sends, even if the motor is plugged in later.
    const device = await within(motor, MOTOR_WAIT_MS, `no motor on port ${port}`);
    if (!entry.connected || entry.motors !== motors) throw new Error('hub not connected');
    // A newer call wins, so a late motor never starts after it was told to stop.
    if (latest.get(port) !== call) return;
    await device.setPower(clamp(percent));
  }

  private withPoweredUp(action: (poweredUp: PoweredUPLike) => unknown): void {
    // Loaded on first use, so that importing this file does not load the native Bluetooth module.
    this.poweredUp ??= import('node-poweredup').then(({ PoweredUP }) => this.listen(new PoweredUP()));
    this.poweredUp.then(action).catch((error: unknown) => console.error('Bluetooth scan failed', error));
  }

  private listen(poweredUp: PoweredUPLike): PoweredUPLike {
    poweredUp.on('discover', (hub) => this.discovered(hub));
    return poweredUp;
  }

  private discovered(hub: HubLike): void {
    const id = hub.uuid;
    const known = this.hubs.get(id);
    // Replacing a linked hub would lose its state and its disconnect event.
    if (known?.connected || known?.connecting) return;
    const entry: Entry = { hub, connected: false, motors: new Map(), latest: new Map() };
    this.hubs.set(id, entry);
    hub.on('batteryLevel', () => this.changed());
    // A re-plugged motor is a new device; the old one silently drops commands.
    hub.on('detach', ({ portName }) => entry.motors.delete(portName as Port));
    hub.on('disconnect', () => {
      if (this.hubs.get(id) !== entry) return;
      entry.connected = false;
      // A connect cut off by the drop may never settle; let a rediscovery replace it.
      entry.connecting = undefined;
      // New maps, so calls still waiting from before cannot move a reconnected hub.
      entry.motors = new Map();
      entry.latest = new Map();
      this.disconnected(id);
    });
    this.changed();
  }
}
