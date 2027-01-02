import type { HubInfo } from './hubs.ts';
import { battery, COMMAND, command, command6, NAME_PREFIX, REPORT, SERVICE } from './jmc.ts';

/** Connections to JG_JMC hubs. */
export interface JmcHubs {
  scan(): void;
  list(): HubInfo[];
  /**
   * `outputs` is how many the hub has, 4 or 6. It decides which command the hub gets, also for the
   * first stops: the short command, even a stop, can start E and F of a hub with six.
   */
  connect(id: string, outputs: number): Promise<void>;
  /** Sets all outputs, in percent: four or six, as the hub has. Resolves once the hub has confirmed them. */
  setPower(id: string, percents: readonly number[]): Promise<void>;
  close(): Promise<void>;
  onChange(cb: () => void): void;
  /** Every new link, also one that was restored. The hub was told to stop just before. */
  onConnect(cb: (id: string) => void): void;
  onDisconnect(cb: (id: string) => void): void;
}

// The part of noble that is used here, so tests can pass a fake.
interface CharacteristicLike {
  readonly uuid: string;
  writeAsync(data: Buffer, withoutResponse: boolean): Promise<void>;
  subscribeAsync(): Promise<void>;
  on(event: 'data', listener: (data: Buffer) => void): unknown;
}
export interface PeripheralLike {
  readonly id: string;
  readonly state: string;
  readonly advertisement: { localName?: string };
  connectAsync(): Promise<void>;
  cancelConnect(): void;
  disconnectAsync(): Promise<void>;
  discoverSomeServicesAndCharacteristicsAsync(
    services: string[],
    characteristics: string[],
  ): Promise<{ characteristics: CharacteristicLike[] }>;
  on(event: 'disconnect', listener: () => void): unknown;
}
export interface NobleLike {
  waitForPoweredOnAsync(timeout?: number): Promise<void>;
  startScanningAsync(services: string[], allowDuplicates: boolean): Promise<void>;
  stopScanningAsync(): Promise<void>;
  on(event: 'discover', listener: (peripheral: PeripheralLike) => void): unknown;
}

const SCAN_MS = 60_000;
const CONNECT_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 1000;
/** The state is sent again this often: a hub that hears nothing goes to sleep. */
const REPEAT_MS = 200;
/** A hub that was just switched on ignores commands until it has had a stop. */
const FIRST_STOPS = 3;
/** Failed writes in a row after which the link counts as lost. */
const MAX_FAILURES = 3;
const RETRY_MS = 1000;
/** How long a lost hub is looked for. */
const RETRY_FOR_MS = 120_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

interface Waiting {
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** One link; a new one is made for every connect. */
interface Link {
  write: (percents: readonly number[]) => Promise<void>;
  percents: readonly number[];
  waiting: Waiting[];
  failures: number;
  /** Ends the pause before the next repeat. */
  wake?: () => void;
}

interface Entry {
  peripheral: PeripheralLike;
  name: string;
  battery: number | null;
  /** How many the hub has, for the stops of a new link. */
  outputs: number;
  link?: Link;
  connecting?: Promise<void>;
  /** The lost hub is being looked for. */
  retrying: boolean;
}

/**
 * The hub has no watchdog: when the link drops, its motors keep running. So a lost hub is connected
 * again without being asked, and the first thing each link sends is a stop.
 */
export class NobleJmcHubs implements JmcHubs {
  #load: () => Promise<NobleLike>;
  #noble?: Promise<NobleLike>;
  #entries = new Map<string, Entry>();
  /** Set once Bluetooth is on. */
  #scanner?: NobleLike;
  #scanTimer?: NodeJS.Timeout;
  /** Whether `scan` was requested and its time is not over. */
  #scanning = false;
  /** Whether the radio is scanning now. */
  #radioScanning = false;
  /** A switch is being thrown. */
  #paused = false;
  #closed = false;
  #changed: (() => void)[] = [];
  #connected: ((id: string) => void)[] = [];
  #disconnected: ((id: string) => void)[] = [];

  constructor(noble?: NobleLike) {
    this.#load = noble ? async () => noble : loadNoble;
  }

  onChange(cb: () => void): void {
    this.#changed.push(cb);
  }

  onConnect(cb: (id: string) => void): void {
    this.#connected.push(cb);
  }

  onDisconnect(cb: (id: string) => void): void {
    this.#disconnected.push(cb);
  }

  list(): HubInfo[] {
    return [...this.#entries].map(([id, { name, link, battery }]) => ({
      id,
      name,
      connected: link !== undefined,
      battery: link ? battery : null,
    }));
  }

  scan(): void {
    void this.#scan().catch((error: unknown) => console.error('JG_JMC scan failed', error));
  }

  async #scan(): Promise<void> {
    // Loaded on first use, so that importing this file does not load the native Bluetooth module.
    this.#noble ??= this.#load().then((noble) => {
      noble.on('discover', (peripheral) => this.#discovered(peripheral));
      return noble;
    });
    const noble = await this.#noble;
    await noble.waitForPoweredOnAsync();
    if (this.#closed) return;
    this.#scanner = noble;
    this.#scanning = true;
    // Started again even if it runs: Bluetooth may have been off, which ends a scan.
    this.#radioScanning = false;
    this.#updateScan();
    clearTimeout(this.#scanTimer);
    this.#scanTimer = setTimeout(() => {
      this.#scanning = false;
      this.#updateScan();
    }, SCAN_MS);
  }

  /** Holds the scan, if there is one, until it is called with false. Its time runs on. */
  pauseScan(paused: boolean): void {
    this.#paused = paused;
    this.#updateScan();
  }

  #updateScan(): void {
    const wanted = this.#scanning && !this.#paused && !this.#closed;
    if (!this.#scanner || wanted === this.#radioScanning) return;
    this.#radioScanning = wanted;
    // All devices, as the hub advertises its service with the bytes swapped (F0FF). With
    // duplicates, as the name may only come with a later packet.
    if (wanted) this.#scanner.startScanningAsync([], true).catch((error: unknown) => console.error('JG_JMC scan failed', error));
    else this.#scanner.stopScanningAsync().catch(() => {});
  }

  #discovered(peripheral: PeripheralLike): void {
    // The hub pads its name with spaces.
    const name = (peripheral.advertisement.localName ?? '').replace(/[\s\0]+$/, '');
    if (!name.startsWith(NAME_PREFIX)) return;
    const { id } = peripheral;
    const known = this.#entries.get(id);
    if (known?.peripheral === peripheral) return;
    // Bluetooth was off and on: the old object is dead.
    if (known) {
      this.#lost(id, known);
      known.peripheral = peripheral;
    }
    const entry: Entry = known ?? { peripheral, name, battery: null, outputs: 6, retrying: false };
    this.#entries.set(id, entry);
    peripheral.on('disconnect', () => {
      if (entry.peripheral === peripheral) this.#lost(id, entry);
    });
    this.#emit(this.#changed);
  }

  async connect(id: string, outputs: number): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry) throw new Error('unknown hub');
    if (entry.link) return;
    entry.outputs = outputs;
    entry.connecting ??= this.#connect(id, entry).finally(() => {
      entry.connecting = undefined;
    });
    return entry.connecting;
  }

  async #connect(id: string, entry: Entry): Promise<void> {
    const { peripheral } = entry;
    try {
      if (peripheral.state !== 'connected') {
        await within(peripheral.connectAsync(), CONNECT_TIMEOUT_MS, 'connect timed out');
      }
      const { characteristics } = await within(
        peripheral.discoverSomeServicesAndCharacteristicsAsync([SERVICE], [REPORT, COMMAND]),
        CONNECT_TIMEOUT_MS,
        'connect timed out',
      );
      const commands = characteristics.find(({ uuid }) => uuid === COMMAND);
      if (!commands) throw new Error('this hub is not supported');
      const stop = Array<number>(entry.outputs).fill(0);
      const link: Link = {
        // The hub ignores a write without response.
        write: (percents) =>
          within(commands.writeAsync((percents.length > 4 ? command6 : command)(percents), false), WRITE_TIMEOUT_MS, 'no answer from the hub'),
        percents: stop,
        waiting: [],
        failures: 0,
      };
      // Before anything that can wait: its motors may still run.
      for (let i = 0; i < FIRST_STOPS; i++) await link.write(stop);
      if (this.#closed || peripheral.state !== 'connected') throw new Error('hub not connected');
      entry.link = link;
      void this.#repeat(id, entry, link);
      this.#listen(entry, characteristics.find(({ uuid }) => uuid === REPORT));
    } catch (error) {
      if (peripheral.state === 'connecting') peripheral.cancelConnect();
      else if (peripheral.state === 'connected') void peripheral.disconnectAsync().catch(() => {});
      throw error instanceof Error ? error : new Error(String(error));
    }
    this.#emit(this.#connected, id);
    this.#emit(this.#changed);
  }

  /** Only for the battery level, so a failure is no reason to give up the link. */
  #listen(entry: Entry, reports: CharacteristicLike | undefined): void {
    if (!reports) return;
    reports.on('data', (data) => {
      const level = battery(data);
      if (level === null || level === entry.battery) return;
      entry.battery = level;
      this.#emit(this.#changed);
    });
    reports.subscribeAsync().catch((error: unknown) => console.error('JG_JMC battery level', error));
  }

  setPower(id: string, percents: readonly number[]): Promise<void> {
    const entry = this.#entries.get(id);
    const link = entry?.link;
    if (!link) return Promise.reject(new Error('hub not connected'));
    entry!.outputs = percents.length;
    link.percents = [...percents];
    return new Promise((resolve, reject) => {
      link.waiting.push({ resolve, reject });
      link.wake?.();
    });
  }

  /** The only writer of a link, so that writes never overlap. */
  async #repeat(id: string, entry: Entry, link: Link): Promise<void> {
    while (entry.link === link) {
      const waiting = link.waiting.splice(0);
      try {
        await link.write(link.percents);
        link.failures = 0;
        for (const { resolve } of waiting) resolve();
      } catch (error) {
        for (const { reject } of waiting) reject(error);
        if (++link.failures >= MAX_FAILURES && entry.link === link) {
          void entry.peripheral.disconnectAsync().catch(() => {});
          this.#lost(id, entry);
        }
      }
      if (entry.link !== link) return;
      // A caller may have set something in the meantime.
      if (link.waiting.length === 0) await this.#pause(link);
    }
  }

  #pause(link: Link): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        link.wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, REPEAT_MS);
      link.wake = done;
    });
  }

  #lost(id: string, entry: Entry): void {
    const { link } = entry;
    if (!link) return;
    entry.link = undefined;
    entry.battery = null;
    for (const { reject } of link.waiting.splice(0)) reject(new Error('hub not connected'));
    link.wake?.();
    if (this.#closed) return;
    this.#emit(this.#disconnected, id);
    this.#emit(this.#changed);
    void this.#retry(id, entry);
  }

  async #retry(id: string, entry: Entry): Promise<void> {
    if (entry.retrying) return;
    entry.retrying = true;
    const until = Date.now() + RETRY_FOR_MS;
    while (!entry.link && !this.#closed && Date.now() < until) {
      await this.connect(id, entry.outputs).catch(() => sleep(RETRY_MS));
    }
    entry.retrying = false;
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#scanTimer);
    const noble = await this.#noble?.catch(() => undefined);
    const links = [...this.#entries.values()].flatMap((entry) => (entry.link ? [entry] : []));
    await Promise.all([
      noble && within(noble.stopScanningAsync(), WRITE_TIMEOUT_MS, 'late').catch(() => {}),
      ...links.map(async (entry) => {
        await this.setPower(entry.peripheral.id, entry.link!.percents.map(() => 0)).catch(() => {});
        entry.link = undefined;
        await within(entry.peripheral.disconnectAsync(), WRITE_TIMEOUT_MS, 'late').catch(() => {});
      }),
    ]);
  }

  #emit<T extends unknown[]>(callbacks: ((...args: T) => void)[], ...args: T): void {
    for (const cb of callbacks) cb(...args);
  }
}

// An instance of its own: node-poweredup removes the listeners of every device its instance sees,
// and starts its own scan again whenever one stops.
async function loadNoble(): Promise<NobleLike> {
  const { default: noble } = await import('@stoprocent/noble');
  return (noble as unknown as { withBindings(): NobleLike }).withBindings();
}

/** For tests of the driver. */
export class FakeJmcHubs implements JmcHubs {
  /** Every accepted `setPower`, oldest first. */
  sent: Array<{ id: string; percents: number[] }> = [];
  /** The number of outputs given with every `connect`. */
  connects: number[] = [];
  scans = 0;
  failNext = false;
  #hubs = new Map<string, HubInfo>();
  #changed: (() => void)[] = [];
  #connected: ((id: string) => void)[] = [];
  #disconnected: ((id: string) => void)[] = [];

  add(id: string, connected = true): void {
    this.#hubs.set(id, { id, name: `JG_JMC-${id}`, connected, battery: 80 });
    for (const cb of this.#changed) cb();
  }

  drop(id: string): void {
    this.#hubs.get(id)!.connected = false;
    for (const cb of this.#disconnected) cb(id);
    for (const cb of this.#changed) cb();
  }

  scan(): void {
    this.scans++;
  }

  list(): HubInfo[] {
    return [...this.#hubs.values()].map((hub) => ({ ...hub }));
  }

  async connect(id: string, outputs: number): Promise<void> {
    const hub = this.#hubs.get(id);
    if (!hub) throw new Error('unknown hub');
    this.connects.push(outputs);
    hub.connected = true;
    for (const cb of this.#connected) cb(id);
    for (const cb of this.#changed) cb();
  }

  async setPower(id: string, percents: readonly number[]): Promise<void> {
    if (!this.#hubs.get(id)?.connected) throw new Error('hub not connected');
    if (this.failNext) {
      this.failNext = false;
      throw new Error('no answer from the hub');
    }
    this.sent.push({ id, percents: [...percents] });
  }

  async close(): Promise<void> {}

  onChange(cb: () => void): void {
    this.#changed.push(cb);
  }

  onConnect(cb: (id: string) => void): void {
    this.#connected.push(cb);
  }

  onDisconnect(cb: (id: string) => void): void {
    this.#disconnected.push(cb);
  }
}
