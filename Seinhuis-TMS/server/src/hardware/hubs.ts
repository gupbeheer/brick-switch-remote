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
  /** Every time the scan finds a hub that is not linked or being linked. */
  onFound(cb: (id: string) => void): void;
  onDisconnect(cb: (id: string) => void): void;
}

interface MotorLike {
  readonly portId: number;
  /** Resolves when the hub has confirmed the Bluetooth write. */
  send(data: Buffer): Promise<unknown>;
}

interface CharacteristicLike {
  on(event: 'data', listener: (data: Buffer) => void): unknown;
  subscribe(callback: (error?: Error | null) => void): void;
}

interface HubLike {
  readonly uuid: string;
  readonly name: string;
  readonly batteryLevel: number;
  connect(): Promise<unknown>;
  disconnect(): Promise<unknown>;
  waitForDeviceAtPort(port: string): Promise<MotorLike>;
  /** Internals of the library, for `catchLostErrors`. */
  send?(message: Buffer, uuid: string): Promise<unknown>;
  _bleDevice?: {
    _characteristics: Record<string, CharacteristicLike>;
    subscribeToCharacteristic(uuid: string, callback: (data: Buffer) => void): void;
  };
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
/** How long a hub gets to confirm a write. */
const WRITE_TIMEOUT_MS = 1000;
const CONNECT_TIMEOUT_MS = 15000;
const CONNECT_TIMED_OUT = 'connect timed out';
/** The library reports a discover 1 s after it has stripped the listeners of the hub's peripheral. */
const DISCOVER_SETTLE_MS = 1200;

function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function clamp(percent: number): number {
  return Math.max(-100, Math.min(100, percent));
}

/**
 * "Port output command": run at once (0x10), no feedback, direct write (0x51) to mode 0, the power.
 * Not the library's `setPower`: that waits for the hub's feedback, and blocks for good without
 * an error when the feedback comes before the confirmation of the write.
 */
function powerCommand(portId: number, percent: number): Buffer {
  return Buffer.from([0x81, portId, 0x10, 0x51, 0x00, clamp(percent)]);
}

/**
 * A hub that goes off while it is being connected makes the library lose two errors: it does not
 * await the writes that ask for the hub's properties, and it throws from the callback of the
 * subscribe. Either would end the server. The connect itself then fails on its timeout.
 */
function catchLostErrors(hub: HubLike): void {
  const send = hub.send?.bind(hub);
  if (send) {
    hub.send = (message, uuid) => {
      const sent = send(message, uuid);
      // Whoever does await it still gets the error.
      sent.catch(() => {});
      return sent;
    };
  }
  const device = hub._bleDevice;
  if (device) {
    device.subscribeToCharacteristic = (uuid, callback) => {
      const characteristic = device._characteristics[uuid.replace(/-/g, '')]!;
      characteristic.on('data', (data) => callback(data));
      characteristic.subscribe((error) => {
        if (error) console.error('Bluetooth subscribe failed', error);
      });
    };
  }
}

interface ScannerLike {
  startScanning(...args: unknown[]): unknown;
}

/** node-poweredup starts its scan again 1 s after every stop, also one it was told to make. */
export function onlyScanWhen(noble: ScannerLike, wanted: () => boolean): void {
  const start = noble.startScanning.bind(noble);
  noble.startScanning = (...args) => (wanted() ? start(...args) : undefined);
}

class Listeners {
  private changeCallbacks: (() => void)[] = [];
  private disconnectCallbacks: ((id: string) => void)[] = [];
  private foundCallbacks: ((id: string) => void)[] = [];

  onChange(cb: () => void): void {
    this.changeCallbacks.push(cb);
  }

  onDisconnect(cb: (id: string) => void): void {
    this.disconnectCallbacks.push(cb);
  }

  onFound(cb: (id: string) => void): void {
    this.foundCallbacks.push(cb);
  }

  protected found(id: string): void {
    for (const cb of this.foundCallbacks) cb(id);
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

  /** The scan finds a hub that was added. */
  find(id: string): void {
    this.found(id);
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
  /** The object that is linked, or being linked: commands go here. */
  hub: HubLike;
  /** The last object discovered for this hub; the next link uses it. */
  newest: HubLike;
  connected: boolean;
  connecting?: Promise<void>;
  motors: Map<Port, Promise<MotorLike>>;
  /** Number of the latest `setPower` call per port. */
  latest: Map<Port, number>;
  /** Settles, never rejects, when the last write in line is done. */
  writes: Promise<unknown>;
}

export class PoweredUpHubs extends Listeners implements Hubs {
  private hubs = new Map<string, Entry>();
  private poweredUp?: Promise<PoweredUPLike>;
  /** Whether `scan` was requested and not stopped since. */
  private scanning = false;
  /** Whether the library is scanning now. */
  private radioScanning = false;
  private connects = 0;
  /** A switch is being thrown. */
  private paused = false;

  constructor(poweredUp?: PoweredUPLike) {
    super();
    if (poweredUp) this.poweredUp = Promise.resolve(this.listen(poweredUp));
  }

  scan(): void {
    this.scanning = true;
    this.updateScan();
  }

  stopScan(): void {
    this.scanning = false;
    this.updateScan();
  }

  /** Holds the scan, if there is one, until it is called with false. */
  pauseScan(paused: boolean): void {
    this.paused = paused;
    this.updateScan();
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
    if (!entry.connecting) {
      const attempt: Promise<void> = this.link(entry)
        .catch((error: Error) => {
          // A newer attempt on this entry must not be thrown away by an old one.
          const current = entry.connecting === attempt || !entry.connecting;
          if (error.message === CONNECT_TIMED_OUT && current) this.forget(id, entry);
          throw error;
        })
        .finally(() => {
          if (entry.connecting === attempt) entry.connecting = undefined;
        });
      entry.connecting = attempt;
    }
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
    // One write at a time per hub, both ports together: the Bluetooth library forgets to report
    // a write when the next one starts before it is confirmed.
    const write = entry.writes.then(async () => {
      if (!entry.connected || entry.motors !== motors) throw new Error('hub not connected');
      // A newer call wins, so a late motor never starts after it was told to stop.
      if (latest.get(port) !== call) return;
      await within(device.send(powerCommand(device.portId, percent)), WRITE_TIMEOUT_MS, 'hub did not answer');
    });
    entry.writes = write.catch(() => {});
    await write;
  }

  private async link(entry: Entry): Promise<void> {
    // A repeat discover during a connect makes the library drop its listeners, so do not scan now.
    this.connects++;
    this.updateScan();
    try {
      // A discover from before the pause may still be on its way.
      await new Promise((resolve) => setTimeout(resolve, DISCOVER_SETTLE_MS));
      entry.hub = entry.newest;
      await within(entry.hub.connect(), CONNECT_TIMEOUT_MS, CONNECT_TIMED_OUT);
      entry.connected = true;
      this.changed();
    } finally {
      this.connects--;
      this.updateScan();
    }
  }

  private forget(id: string, entry: Entry): void {
    if (this.hubs.get(id) !== entry || entry.connected) return;
    this.hubs.delete(id);
    // A half-made link would keep the hub from advertising again.
    entry.hub.disconnect().catch((error: unknown) => console.error('Bluetooth disconnect failed', error));
    this.changed();
  }

  private updateScan(): void {
    // Nothing to pause or resume, and no reason to load the library.
    if (!this.scanning && !this.poweredUp) return;
    this.withPoweredUp(async (poweredUp) => {
      const wanted = this.scanning && this.connects === 0 && !this.paused;
      if (wanted === this.radioScanning) return;
      this.radioScanning = wanted;
      if (wanted) await poweredUp.scan();
      else poweredUp.stop();
    });
  }

  private withPoweredUp(action: (poweredUp: PoweredUPLike) => unknown): void {
    // Loaded on first use, so that importing this file does not load the native Bluetooth module.
    this.poweredUp ??= Promise.all([import('node-poweredup'), import('@stoprocent/noble')]).then(
      ([{ PoweredUP }, { default: noble }]) => {
        onlyScanWhen(noble as unknown as ScannerLike, () => this.radioScanning);
        return this.listen(new PoweredUP());
      },
    );
    this.poweredUp.then(action).catch((error: unknown) => console.error('Bluetooth scan failed', error));
  }

  private listen(poweredUp: PoweredUPLike): PoweredUPLike {
    poweredUp.on('discover', (hub) => this.discovered(hub));
    return poweredUp;
  }

  private discovered(hub: HubLike): void {
    catchLostErrors(hub);
    const id = hub.uuid;
    const known = this.hubs.get(id);
    // Replacing a linked hub would lose its state. The library has stripped the old object's link to the
    // peripheral, though, so only the new one is sure to report a disconnect. It is not linked itself.
    if (known?.connected || known?.connecting) {
      known.newest = hub;
      this.watch(id, known, hub);
      return;
    }
    const entry: Entry = { hub, newest: hub, connected: false, motors: new Map(), latest: new Map(), writes: Promise.resolve() };
    this.hubs.set(id, entry);
    this.watch(id, entry, hub);
    this.changed();
    this.found(id);
  }

  private watch(id: string, entry: Entry, hub: HubLike): void {
    hub.on('batteryLevel', () => this.changed());
    // A re-plugged motor is a new device; the old one silently drops commands.
    hub.on('detach', ({ portName }) => entry.motors.delete(portName as Port));
    hub.on('disconnect', () => {
      // More than one object can report the same loss.
      if (this.hubs.get(id) !== entry || (!entry.connected && !entry.connecting)) return;
      entry.connected = false;
      // A connect cut off by the drop may never settle; let a rediscovery replace it.
      entry.connecting = undefined;
      // New maps, so calls still waiting from before cannot move a reconnected hub.
      entry.motors = new Map();
      entry.latest = new Map();
      entry.writes = Promise.resolve();
      this.disconnected(id);
    });
  }
}
