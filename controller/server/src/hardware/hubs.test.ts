import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHubs, PoweredUpHubs } from './hubs.ts';

class FakeMotor {
  powers: number[] = [];
  async setPower(power: number): Promise<void> {
    this.powers.push(power);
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
