import { EventEmitter } from 'node:events';
import { TrainMotor } from 'node-poweredup/dist/devices/trainmotor.js';
import { Hub } from 'node-poweredup/dist/hubs/hub.js';
import { NobleDevice } from 'node-poweredup/dist/nobleabstraction.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHubs, onlyScanWhen, PoweredUpHubs } from './hubs.ts';

class FakeMotor {
  powers: number[] = [];
  /** What `send` waits for: the hub's answer to the Bluetooth write. */
  answer: () => Promise<void> = async () => {};
  portId = 0;
  send(data: Buffer): Promise<void> {
    expect([...data.subarray(0, 5)]).toEqual([0x81, this.portId, 0x10, 0x51, 0x00]);
    this.powers.push(data.readInt8(5));
    return this.answer();
  }
}

class FakeHub extends EventEmitter {
  uuid = 'h1';
  name = 'Train 1';
  batteryLevel = 80;
  motor = new FakeMotor();
  waits = 0;
  attached: Promise<FakeMotor> = Promise.resolve(this.motor);
  disconnects = 0;
  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {
    this.disconnects++;
  }
  waitForDeviceAtPort(_port: string): Promise<FakeMotor> {
    this.waits++;
    return this.attached;
  }
}

class FakePoweredUp extends EventEmitter {
  scans = 0;
  stops = 0;
  async scan(): Promise<void> {
    this.scans++;
  }
  stop(): void {
    this.stops++;
  }
}

/** Connects and lets the wait before the link pass. */
async function connect(hubs: PoweredUpHubs, id = 'h1'): Promise<void> {
  const attempt = hubs.connect(id);
  await vi.advanceTimersByTimeAsync(1200);
  await attempt;
}

function setup() {
  const poweredUp = new FakePoweredUp();
  const hubs = new PoweredUpHubs(poweredUp);
  const hub = new FakeHub();
  hubs.scan();
  poweredUp.emit('discover', hub);
  return { poweredUp, hubs, hub };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PoweredUpHubs', () => {
  it('lists a discovered hub as not connected, then connects it', async () => {
    const { hubs } = setup();
    expect(hubs.list()).toEqual([{ id: 'h1', name: 'Train 1', connected: false, battery: null }]);
    await connect(hubs);
    expect(hubs.list()).toEqual([{ id: 'h1', name: 'Train 1', connected: true, battery: 80 }]);
  });

  it('reports a hub as found, but not one that is linked or being linked', async () => {
    const { poweredUp, hubs, hub } = setup();
    const found = vi.fn();
    hubs.onFound(found);
    poweredUp.emit('discover', new FakeHub());
    expect(found.mock.calls).toEqual([['h1']]);
    const connecting = hubs.connect('h1');
    poweredUp.emit('discover', hub);
    await vi.advanceTimersByTimeAsync(1200);
    await connecting;
    poweredUp.emit('discover', new FakeHub());
    expect(found).toHaveBeenCalledTimes(1);
    hub.emit('disconnect');
    poweredUp.emit('discover', new FakeHub());
    expect(found).toHaveBeenCalledTimes(2);
  });

  it('reports a disconnect', async () => {
    const { hubs, hub } = setup();
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    await connect(hubs);
    hub.emit('disconnect');
    expect(lost).toHaveBeenCalledWith('h1');
    expect(hubs.list()[0]).toMatchObject({ connected: false, battery: null });
    await expect(hubs.setPower('h1', 'A', 50)).rejects.toThrow('hub not connected');
  });

  it('reports a second disconnect after reconnecting', async () => {
    const { hubs, hub } = setup();
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    await connect(hubs);
    hub.emit('disconnect');
    await connect(hubs);
    hub.emit('disconnect');
    expect(lost).toHaveBeenCalledTimes(2);
  });

  it('clamps the power and looks up the motor once per port', async () => {
    const { hubs, hub } = setup();
    await connect(hubs);
    await hubs.setPower('h1', 'A', 150);
    await hubs.setPower('h1', 'A', -150);
    expect(hub.motor.powers).toEqual([100, -100]);
    expect(hub.waits).toBe(1);
  });

  it('rejects power for an unknown or unconnected hub', async () => {
    const { hubs } = setup();
    await expect(hubs.setPower('nope', 'A', 50)).rejects.toThrow(new Error('hub not connected'));
    await expect(hubs.setPower('h1', 'A', 50)).rejects.toThrow(new Error('hub not connected'));
  });

  it('sends only the latest power when the motor appears late', async () => {
    const { hubs, hub } = setup();
    let attach!: (motor: FakeMotor) => void;
    hub.attached = new Promise((resolve) => (attach = resolve));
    await connect(hubs);
    const start = hubs.setPower('h1', 'A', 50);
    const stop = hubs.setPower('h1', 'A', 0);
    attach(hub.motor);
    await Promise.all([start, stop]);
    expect(hub.motor.powers).toEqual([0]);
  });

  it('does not move a hub that disconnected while waiting for the motor', async () => {
    const { hubs, hub } = setup();
    let attach!: (motor: FakeMotor) => void;
    hub.attached = new Promise((resolve) => (attach = resolve));
    await connect(hubs);
    const start = hubs.setPower('h1', 'A', 50);
    hub.emit('disconnect');
    attach(hub.motor);
    await expect(start).rejects.toThrow('hub not connected');
    expect(hub.motor.powers).toEqual([]);
  });

  it('starts and stops scanning once', async () => {
    const { poweredUp, hubs } = setup();
    hubs.scan();
    await vi.waitFor(() => expect(poweredUp.scans).toBe(1));
    hubs.stopScan();
    hubs.stopScan();
    await vi.waitFor(() => expect(poweredUp.stops).toBe(1));
    expect(poweredUp.scans).toBe(1);
  });
});

describe('PoweredUpHubs motors and rediscovery', () => {
  it('finds a re-plugged motor again', async () => {
    const { hubs, hub } = setup();
    await connect(hubs);
    await hubs.setPower('h1', 'A', 40);
    const replugged = new FakeMotor();
    hub.emit('detach', { portName: 'A' });
    hub.attached = Promise.resolve(replugged);
    await hubs.setPower('h1', 'A', 60);
    expect(hub.motor.powers).toEqual([40]);
    expect(replugged.powers).toEqual([60]);
  });

  it('gives up after 2000 ms and never sends that power later', async () => {
    const { hubs, hub } = setup();
    let attach!: (motor: FakeMotor) => void;
    hub.attached = new Promise((resolve) => (attach = resolve));
    await connect(hubs);
    const outcome = vi.fn();
    hubs.setPower('h1', 'A', 50).then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(1999);
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toHaveBeenCalledWith(new Error('no motor on port A'));
    await vi.advanceTimersByTimeAsync(1000);
    attach(hub.motor);
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.motor.powers).toEqual([]);
    await hubs.setPower('h1', 'A', 20);
    expect(hub.motor.powers).toEqual([20]);
  });

  it.each(['connecting', 'connected'])('ignores a repeat discover while %s', async (state) => {
    const { poweredUp, hubs, hub } = setup();
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    let finish!: () => void;
    hub.connect = () => new Promise<void>((resolve) => (finish = resolve));
    const connecting = hubs.connect('h1');
    await vi.advanceTimersByTimeAsync(1200);
    if (state === 'connected') {
      finish();
      await connecting;
    }
    poweredUp.emit('discover', new FakeHub());
    finish();
    await connecting;
    expect(hubs.list()).toMatchObject([{ id: 'h1', connected: true }]);
    hub.emit('disconnect');
    expect(lost).toHaveBeenCalledWith('h1');
  });

  it('accepts a rediscovery after the hub drops during connect', async () => {
    const { poweredUp, hubs, hub } = setup();
    hub.connect = () => new Promise<void>(() => {});
    void hubs.connect('h1');
    await vi.advanceTimersByTimeAsync(1200);
    hub.emit('disconnect');
    poweredUp.emit('discover', new FakeHub());
    await connect(hubs);
    expect(hubs.list()[0].connected).toBe(true);
  });
});

describe('PoweredUpHubs connecting', () => {
  it('times out after 15000 ms, after which the hub can be added and connected again', async () => {
    const { poweredUp, hubs, hub } = setup();
    hub.connect = () => new Promise<void>(() => {});
    const outcome = vi.fn();
    hubs.connect('h1').then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(1200 + 14999);
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toHaveBeenCalledWith(new Error('connect timed out'));
    expect(hubs.list()).toEqual([]);
    expect(hub.disconnects).toBe(1);
    poweredUp.emit('discover', new FakeHub());
    await connect(hubs);
    expect(hubs.list()).toMatchObject([{ id: 'h1', connected: true }]);
  });

  it('pauses an active scan while connecting and resumes it afterwards', async () => {
    const { poweredUp, hubs, hub } = setup();
    await vi.waitFor(() => expect(poweredUp.scans).toBe(1));
    let finish!: () => void;
    hub.connect = () => new Promise<void>((resolve) => (finish = resolve));
    const connecting = hubs.connect('h1');
    await vi.advanceTimersByTimeAsync(1200);
    hubs.scan();
    await vi.waitFor(() => expect(poweredUp.stops).toBe(1));
    expect(poweredUp.scans).toBe(1);
    finish();
    await connecting;
    await vi.waitFor(() => expect(poweredUp.scans).toBe(2));
  });

  it('stays paused until the last connect is done', async () => {
    const { poweredUp, hubs, hub } = setup();
    const other = new FakeHub();
    other.uuid = 'h2';
    poweredUp.emit('discover', other);
    await vi.waitFor(() => expect(poweredUp.scans).toBe(1));
    const finish: (() => void)[] = [];
    hub.connect = other.connect = () => new Promise<void>((resolve) => finish.push(resolve));
    const first = hubs.connect('h1');
    const second = hubs.connect('h2');
    await vi.advanceTimersByTimeAsync(1200);
    finish[0]();
    await first;
    expect(poweredUp.scans).toBe(1);
    finish[1]();
    await second;
    await vi.waitFor(() => expect(poweredUp.scans).toBe(2));
  });

  it('does not resume a scan that was stopped during the connect', async () => {
    const { poweredUp, hubs, hub } = setup();
    await vi.waitFor(() => expect(poweredUp.scans).toBe(1));
    let finish!: () => void;
    hub.connect = () => new Promise<void>((resolve) => (finish = resolve));
    const connecting = hubs.connect('h1');
    await vi.advanceTimersByTimeAsync(1200);
    hubs.stopScan();
    finish();
    await connecting;
    await vi.advanceTimersByTimeAsync(0);
    expect([poweredUp.scans, poweredUp.stops]).toEqual([1, 1]);
  });
});

describe('PoweredUpHubs scan pause', () => {
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it('pauses an active scan and resumes it', async () => {
    const { poweredUp, hubs } = setup();
    await settle();
    hubs.pauseScan(true);
    await settle();
    expect([poweredUp.scans, poweredUp.stops]).toEqual([1, 1]);
    hubs.pauseScan(false);
    await settle();
    expect([poweredUp.scans, poweredUp.stops]).toEqual([2, 1]);
  });

  it('starts a scan that is asked for during the pause after it', async () => {
    const poweredUp = new FakePoweredUp();
    const hubs = new PoweredUpHubs(poweredUp);
    hubs.pauseScan(true);
    hubs.scan();
    await settle();
    expect(poweredUp.scans).toBe(0);
    hubs.pauseScan(false);
    await settle();
    expect(poweredUp.scans).toBe(1);
  });

  it('does not start a scan nobody asked for, or one that was stopped', async () => {
    const { poweredUp, hubs } = setup();
    await settle();
    hubs.pauseScan(true);
    hubs.stopScan();
    hubs.pauseScan(false);
    await settle();
    expect([poweredUp.scans, poweredUp.stops]).toEqual([1, 1]);
  });

  it('stays paused when a connect ends during the pause', async () => {
    const { poweredUp, hubs } = setup();
    await settle();
    const connecting = hubs.connect('h1');
    hubs.pauseScan(true);
    await vi.advanceTimersByTimeAsync(1200);
    await connecting;
    await settle();
    expect(poweredUp.scans).toBe(1);
    hubs.pauseScan(false);
    await settle();
    expect(poweredUp.scans).toBe(2);
  });

  it('keeps the library from starting a stopped scan again by itself', () => {
    const starts: unknown[][] = [];
    const noble = { startScanning: (...args: unknown[]) => void starts.push(args) };
    let wanted = true;
    onlyScanWhen(noble, () => wanted);
    noble.startScanning(['a']);
    wanted = false;
    noble.startScanning(['b']);
    expect(starts).toEqual([[['a']]]);
  });
});

describe('PoweredUpHubs sending', () => {
  // The library's own `setPower` blocks for good when the hub's feedback beats the write's answer.
  it('keeps sending when the feedback comes before the answer to the write', async () => {
    const { hubs, hub } = setup();
    const sent: number[] = [];
    const libraryHub = Object.assign(new EventEmitter(), {
      type: 2,
      isPortVirtual: () => false,
      getPortNameForPortId: () => 'A',
      send: async (data: Buffer) => {
        sent.push(data.readInt8(5));
        motor.finish(0x0a);
      },
    });
    const motor = new TrainMotor(libraryHub as never, 0);
    hub.attached = Promise.resolve(motor as never);
    await connect(hubs);
    const done = vi.fn();
    void (async () => {
      for (const power of [0, 50, -80, 0]) await hubs.setPower('h1', 'A', power);
      done();
    })();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([0, 50, -80, 0]);
    expect(done).toHaveBeenCalled();
  });

  it('writes one at a time per hub, also for two ports, and then only the latest power', async () => {
    const { hubs, hub } = setup();
    const answers: (() => void)[] = [];
    hub.motor.answer = () => new Promise((resolve) => answers.push(resolve));
    await connect(hubs);
    const calls = [
      hubs.setPower('h1', 'A', 10),
      hubs.setPower('h1', 'B', 20),
    ];
    await vi.advanceTimersByTimeAsync(0);
    calls.push(hubs.setPower('h1', 'A', 30), hubs.setPower('h1', 'A', 40));
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.motor.powers).toEqual([10]);
    for (let i = 0; i < 3; i++) {
      answers[i]();
      await vi.advanceTimersByTimeAsync(0);
    }
    await Promise.all(calls);
    expect(hub.motor.powers).toEqual([10, 20, 40]);
  });

  it('reports a write without an answer after 1000 ms and sends the next one', async () => {
    const { hubs, hub } = setup();
    await connect(hubs);
    hub.motor.answer = () => new Promise(() => {});
    const outcome = vi.fn();
    hubs.setPower('h1', 'A', 50).then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(0);
    hub.motor.answer = async () => {};
    const stop = hubs.setPower('h1', 'A', 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(outcome).toHaveBeenCalledWith(new Error('hub did not answer'));
    await stop;
    expect(hub.motor.powers).toEqual([50, 0]);
  });

  it('does not send a waiting power after the hub dropped', async () => {
    const { hubs, hub } = setup();
    await connect(hubs);
    hub.motor.answer = () => new Promise(() => {});
    const calls = Promise.allSettled([hubs.setPower('h1', 'A', 50), hubs.setPower('h1', 'B', 60)]);
    await vi.advanceTimersByTimeAsync(0);
    hub.emit('disconnect');
    await vi.advanceTimersByTimeAsync(1000);
    expect((await calls).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(hub.motor.powers).toEqual([50]);
  });
});

describe('PoweredUpHubs re-handled hubs', () => {
  it.each(['during', 'after'])('reports a disconnect after a repeat discover %s connect', async (when) => {
    const { poweredUp, hubs, hub } = setup();
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    let finish!: () => void;
    hub.connect = () => new Promise<void>((resolve) => (finish = resolve));
    const connecting = hubs.connect('h1');
    await vi.advanceTimersByTimeAsync(1200);
    if (when === 'after') {
      finish();
      await connecting;
    }
    const again = new FakeHub();
    hub.removeAllListeners();
    poweredUp.emit('discover', again);
    finish();
    await connecting;
    // The new object is not linked, so commands stay on the linked one.
    await hubs.setPower('h1', 'A', 30);
    expect([hub.motor.powers, again.motor.powers]).toEqual([[30], []]);
    again.emit('disconnect');
    expect(lost).toHaveBeenCalledWith('h1');
    expect(hubs.list()).toMatchObject([{ connected: false }]);
  });

  it('reports a disconnect once when both objects report it', async () => {
    const { poweredUp, hubs, hub } = setup();
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    await connect(hubs);
    const again = new FakeHub();
    poweredUp.emit('discover', again);
    hub.emit('disconnect');
    again.emit('disconnect');
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it('waits 1200 ms after pausing the scan and connects the newest object', async () => {
    const { poweredUp, hubs, hub } = setup();
    await vi.waitFor(() => expect(poweredUp.scans).toBe(1));
    const oldConnect = vi.spyOn(hub, 'connect');
    const connecting = hubs.connect('h1');
    await vi.advanceTimersByTimeAsync(500);
    expect(poweredUp.stops).toBe(1);
    const again = new FakeHub();
    const newConnect = vi.spyOn(again, 'connect');
    poweredUp.emit('discover', again);
    await vi.advanceTimersByTimeAsync(699);
    expect(newConnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await connecting;
    expect(newConnect).toHaveBeenCalledTimes(1);
    expect(oldConnect).not.toHaveBeenCalled();
    await hubs.setPower('h1', 'A', 30);
    expect(again.motor.powers).toEqual([30]);
  });
});

describe('PoweredUpHubs with the hub of the library', () => {
  /** The library's own hub on a fake peripheral, whose write number `failingWrite` or subscribe fails. */
  function libraryHub(fails: { write?: number; subscribe?: boolean }) {
    let writes = 0;
    const later = (cb: (error?: Error) => void, failed: boolean) =>
      setTimeout(() => {
        // Not thrown into the timer: noble's caller is native code, so there it ends the server too.
        try {
          cb(failed ? new Error('hub went off') : undefined);
        } catch (error) {
          uncaught(error);
        }
      }, 10);
    const characteristic = Object.assign(new EventEmitter(), {
      uuid: '000016241212efde1623785feabcd123',
      subscribe: (cb: (error?: Error) => void) => later(cb, fails.subscribe === true),
      write: (_data: Buffer, _withoutResponse: boolean, cb: (error?: Error) => void) => later(cb, ++writes === fails.write),
    });
    const service = { discoverCharacteristics: (_uuids: string[], cb: (error: null, found: unknown[]) => void) => cb(null, [characteristic]) };
    const peripheral = Object.assign(new EventEmitter(), {
      uuid: 'h1',
      advertisement: { localName: 'Train 1' },
      connect: (cb: () => void) => cb(),
      disconnect: () => {},
      discoverServices: (_uuids: string[], cb: (error: null, found: unknown[]) => void) => cb(null, [service]),
    });
    return { peripheral, characteristic, hub: new Hub(new NobleDevice(peripheral as never) as never) };
  }
  const uncaught = vi.fn();
  beforeEach(() => {
    uncaught.mockReset();
    process.on('unhandledRejection', uncaught);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    process.off('unhandledRejection', uncaught);
    vi.restoreAllMocks();
  });

  // Write 1 is awaited by the library, write 2 (asking the firmware version) is not.
  it.each([{ write: 1 }, { write: 2 }, { subscribe: true }])('survives a hub that goes off while connecting: %o', async (fails) => {
    const poweredUp = new FakePoweredUp();
    const hubs = new PoweredUpHubs(poweredUp);
    const { hub, peripheral } = libraryHub(fails);
    poweredUp.emit('discover', hub);
    const outcome = vi.fn();
    hubs.connect('h1').then(() => outcome('connected'), () => outcome('failed'));
    await vi.advanceTimersByTimeAsync(1300);
    peripheral.emit('disconnect');
    await vi.advanceTimersByTimeAsync(15_000);
    // Node reports an unhandled rejection only after its own turn of the event loop.
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(uncaught).not.toHaveBeenCalled();
    expect(outcome.mock.calls).toEqual([['failed']]);
  });

  it('still passes on what the hub reports', async () => {
    const poweredUp = new FakePoweredUp();
    const hubs = new PoweredUpHubs(poweredUp);
    const { hub, characteristic } = libraryHub({});
    poweredUp.emit('discover', hub);
    hubs.connect('h1').catch(() => {});
    await vi.advanceTimersByTimeAsync(1300);
    // Battery level 42.
    characteristic.emit('data', Buffer.from([0x06, 0x00, 0x01, 0x06, 0x06, 42]));
    expect(hub.batteryLevel).toBe(42);
  });
});

describe('FakeHubs', () => {
  it('records power and fires onDisconnect when a hub drops', async () => {
    const hubs = new FakeHubs();
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    hubs.add({ id: 'h1', name: 'Train 1', connected: false, battery: null });
    await hubs.connect('h1');
    await hubs.setPower('h1', 'A', 150);
    expect(hubs.power.get('h1/A')).toBe(100);
    hubs.drop('h1');
    expect(lost).toHaveBeenCalledWith('h1');
    expect(hubs.list()[0].connected).toBe(false);
    await expect(hubs.setPower('h1', 'A', 10)).rejects.toThrow('hub not connected');
  });
});
