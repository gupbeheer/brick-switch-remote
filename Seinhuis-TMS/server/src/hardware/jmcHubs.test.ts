import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { command, command6 } from './jmc.ts';
import { NobleJmcHubs } from './jmcHubs.ts';

const NAME = 'JG_JMC-B034                   ';

class FakeCharacteristic extends EventEmitter {
  uuid: string;
  written: string[] = [];
  /** What each write does, by default nothing special. */
  answer: () => Promise<void> = async () => {};
  constructor(uuid: string) {
    super();
    this.uuid = uuid;
  }
  async writeAsync(data: Buffer, withoutResponse: boolean): Promise<void> {
    expect(withoutResponse).toBe(false);
    this.written.push(data.toString('hex'));
    await this.answer();
  }
  async subscribeAsync(): Promise<void> {}
}

class FakePeripheral extends EventEmitter {
  id = 'h1';
  state = 'disconnected';
  advertisement: { localName?: string } = { localName: NAME };
  reports = new FakeCharacteristic('fff1');
  commands = new FakeCharacteristic('fff2');
  reachable = true;
  connects = 0;
  async connectAsync(): Promise<void> {
    this.connects++;
    if (!this.reachable) throw new Error('out of reach');
    this.state = 'connected';
  }
  cancelConnect(): void {
    this.state = 'disconnected';
  }
  async disconnectAsync(): Promise<void> {
    this.drop();
  }
  drop(): void {
    this.state = 'disconnected';
    this.emit('disconnect');
  }
  async discoverSomeServicesAndCharacteristicsAsync() {
    return { characteristics: [this.reports, this.commands] };
  }
}

class FakeNoble extends EventEmitter {
  starts = 0;
  stops = 0;
  async waitForPoweredOnAsync(): Promise<void> {}
  async startScanningAsync(): Promise<void> {
    this.starts++;
  }
  async stopScanningAsync(): Promise<void> {
    this.stops++;
  }
}

const hex = (...percents: number[]) => command(percents).toString('hex');
const STOP = hex(0, 0, 0, 0);
const STOP6 = command6([]).toString('hex');
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('NobleJmcHubs', () => {
  let noble: FakeNoble;
  let hubs: NobleJmcHubs;
  let hub: FakePeripheral;

  beforeEach(async () => {
    vi.useFakeTimers();
    noble = new FakeNoble();
    hubs = new NobleJmcHubs(noble);
    hub = new FakePeripheral();
    hubs.scan();
    await pass(0);
    noble.emit('discover', hub);
  });

  afterEach(async () => {
    const closing = hubs.close();
    await pass(5000);
    await closing;
    vi.useRealTimers();
  });

  const written = () => hub.commands.written;

  it('lists only JG_JMC hubs, with the padding off the name', () => {
    const other = new FakePeripheral();
    other.id = 'x';
    other.advertisement = { localName: 'Hobbykamer' };
    noble.emit('discover', other);
    expect(hubs.list()).toEqual([{ id: 'h1', name: 'JG_JMC-B034', connected: false, battery: null }]);
  });

  it('finds a hub whose name comes later', () => {
    const late = new FakePeripheral();
    late.id = 'h2';
    late.advertisement = {};
    noble.emit('discover', late);
    expect(hubs.list()).toHaveLength(1);
    late.advertisement = { localName: 'JG_JMC-1' };
    noble.emit('discover', late);
    expect(hubs.list()).toHaveLength(2);
  });

  it('ends a scan after a while', async () => {
    await pass(60_000);
    expect(noble.stops).toBe(1);
  });

  it('pauses a scan and resumes it', async () => {
    hubs.pauseScan(true);
    expect([noble.starts, noble.stops]).toEqual([1, 1]);
    hubs.pauseScan(false);
    expect([noble.starts, noble.stops]).toEqual([2, 1]);
  });

  it('does not resume a scan whose time is over, or that was never asked for', async () => {
    hubs.pauseScan(true);
    await pass(60_000);
    hubs.pauseScan(false);
    expect([noble.starts, noble.stops]).toEqual([1, 1]);
    hubs.pauseScan(true);
    hubs.pauseScan(false);
    expect([noble.starts, noble.stops]).toEqual([1, 1]);
  });

  it('starts a scan that is asked for during the pause after it', async () => {
    await pass(60_000);
    hubs.pauseScan(true);
    hubs.scan();
    await pass(0);
    expect(noble.starts).toBe(1);
    hubs.pauseScan(false);
    expect(noble.starts).toBe(2);
  });

  it('does not resume after close', async () => {
    hubs.pauseScan(true);
    await hubs.close();
    hubs.pauseScan(false);
    expect(noble.starts).toBe(1);
  });

  it('starts again on a second press, as Bluetooth may have been off', async () => {
    hubs.scan();
    await pass(0);
    expect(noble.starts).toBe(2);
  });

  it('sends three stops before anything else, then repeats the state', async () => {
    await hubs.connect('h1', 4);
    const done = hubs.setPower('h1', [50, 0, 0, 0]);
    await pass(0);
    await done;
    const moving = written().indexOf(hex(50, 0, 0, 0));
    expect(moving).toBeGreaterThanOrEqual(3);
    expect(written().slice(0, moving).every((frame) => frame === STOP)).toBe(true);
    hub.commands.written = [];
    await pass(1000);
    expect(written()).toEqual(Array(5).fill(hex(50, 0, 0, 0)));
  });

  it('reads the battery', async () => {
    await hubs.connect('h1', 4);
    hub.reports.emit('data', Buffer.from('5A6B010001551C', 'hex'));
    expect(hubs.list()[0]!.battery).toBe(0x55);
  });

  it('connects a lost hub again and stops it, and forgets its speed', async () => {
    const lost = vi.fn();
    const linked = vi.fn();
    hubs.onDisconnect(lost);
    await hubs.connect('h1', 4);
    hubs.onConnect(linked);
    await Promise.all([hubs.setPower('h1', [50, 0, 0, 0]), pass(0)]);
    hub.reachable = false;
    hub.commands.written = [];
    hub.drop();
    expect(lost).toHaveBeenCalledExactlyOnceWith('h1');
    expect(hubs.list()[0]!.connected).toBe(false);
    await expect(hubs.setPower('h1', [50, 0, 0, 0])).rejects.toThrow('hub not connected');
    await pass(5000);
    hub.reachable = true;
    await pass(2000);
    expect(linked).toHaveBeenCalledExactlyOnceWith('h1');
    expect(written().length).toBeGreaterThan(3);
    expect(new Set(written())).toEqual(new Set([STOP]));
  });

  it('never sends the short command to a hub with six outputs: even its stop starts E and F', async () => {
    await hubs.connect('h1', 6);
    await Promise.all([hubs.setPower('h1', [0, 0, 0, 0, 30, 0]), pass(0)]);
    expect(written().at(-1)).toBe(command6([0, 0, 0, 0, 30, 0]).toString('hex'));
    hub.drop();
    await pass(2000);
    expect(hub.connects).toBe(2);
    expect(written().at(-1)).toBe(STOP6);
    await Promise.all([hubs.close(), pass(1000)]);
    // The fifth byte is the length: 8 for six outputs.
    expect(written().filter((frame) => frame.slice(8, 10) !== '08')).toEqual([]);
  });

  it('gives up looking for a lost hub after two minutes', async () => {
    await hubs.connect('h1', 4);
    hub.reachable = false;
    hub.drop();
    await pass(130_000);
    const { connects } = hub;
    await pass(60_000);
    expect(hub.connects).toBe(connects);
  });

  it('counts a hub that no longer answers as lost', async () => {
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    await hubs.connect('h1', 4);
    hub.commands.answer = () => new Promise(() => {});
    const stopping = expect(hubs.setPower('h1', [0, 0, 0, 0])).rejects.toThrow('no answer from the hub');
    await pass(5000);
    await stopping;
    expect(lost).toHaveBeenCalled();
  });

  it('reports a hub that does not take the first stop as not connected', async () => {
    hub.commands.answer = async () => {
      throw new Error('write failed');
    };
    await expect(hubs.connect('h1', 4)).rejects.toThrow('write failed');
    expect(hubs.list()[0]!.connected).toBe(false);
    expect(hub.state).toBe('disconnected');
  });

  it('stops and disconnects the hub on close, and leaves it alone after', async () => {
    await hubs.connect('h1', 4);
    await Promise.all([hubs.setPower('h1', [50, 0, 0, 0]), pass(0)]);
    await Promise.all([hubs.close(), pass(1000)]);
    expect(written().at(-1)).toBe(STOP);
    expect(hub.state).toBe('disconnected');
    const { connects } = hub;
    await pass(10_000);
    expect(hub.connects).toBe(connects);
  });
});
