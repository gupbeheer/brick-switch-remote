import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

function setup() {
  const poweredUp = new FakePoweredUp();
  const hubs = new PoweredUpHubs(poweredUp);
  const hub = new FakeHub();
  hubs.scan();
  poweredUp.emit('discover', hub);
  return { poweredUp, hubs, hub };
}

describe('PoweredUpHubs', () => {
  it('lists a discovered hub as not connected, then connects it', async () => {
    const { hubs } = setup();
    expect(hubs.list()).toEqual([{ id: 'h1', name: 'Train 1', connected: false, battery: null }]);
    await hubs.connect('h1');
    expect(hubs.list()).toEqual([{ id: 'h1', name: 'Train 1', connected: true, battery: 80 }]);
  });

  it('reports a disconnect', async () => {
    const { hubs, hub } = setup();
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    await hubs.connect('h1');
    hub.emit('disconnect');
    expect(lost).toHaveBeenCalledWith('h1');
    expect(hubs.list()[0]).toMatchObject({ connected: false, battery: null });
    await expect(hubs.setPower('h1', 'A', 50)).rejects.toThrow('hub not connected');
  });

  it('reports a second disconnect after reconnecting', async () => {
    const { hubs, hub } = setup();
    const lost = vi.fn();
    hubs.onDisconnect(lost);
    await hubs.connect('h1');
    hub.emit('disconnect');
    await hubs.connect('h1');
    hub.emit('disconnect');
    expect(lost).toHaveBeenCalledTimes(2);
  });

  it('clamps the power and looks up the motor once per port', async () => {
    const { hubs, hub } = setup();
    await hubs.connect('h1');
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
    await hubs.connect('h1');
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
    await hubs.connect('h1');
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
  afterEach(() => {
    vi.useRealTimers();
  });

  it('finds a re-plugged motor again', async () => {
    const { hubs, hub } = setup();
    await hubs.connect('h1');
    await hubs.setPower('h1', 'A', 40);
    const replugged = new FakeMotor();
    hub.emit('detach', { portName: 'A' });
    hub.attached = Promise.resolve(replugged);
    await hubs.setPower('h1', 'A', 60);
    expect(hub.motor.powers).toEqual([40]);
    expect(replugged.powers).toEqual([60]);
  });

  it('gives up after 2000 ms and never sends that power later', async () => {
    vi.useFakeTimers();
    const { hubs, hub } = setup();
    let attach!: (motor: FakeMotor) => void;
    hub.attached = new Promise((resolve) => (attach = resolve));
    await hubs.connect('h1');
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
    hub.emit('disconnect');
    poweredUp.emit('discover', new FakeHub());
    await hubs.connect('h1');
    expect(hubs.list()[0].connected).toBe(true);
  });
});

describe('PoweredUpHubs connecting', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('times out after 15000 ms, after which the hub can be added and connected again', async () => {
    vi.useFakeTimers();
    const { poweredUp, hubs, hub } = setup();
    hub.connect = () => new Promise<void>(() => {});
    const outcome = vi.fn();
    hubs.connect('h1').then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(14999);
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toHaveBeenCalledWith(new Error('connect timed out'));
    expect(hubs.list()).toEqual([]);
    expect(hub.disconnects).toBe(1);
    poweredUp.emit('discover', new FakeHub());
    await hubs.connect('h1');
    expect(hubs.list()).toMatchObject([{ id: 'h1', connected: true }]);
  });

  it('pauses an active scan while connecting and resumes it afterwards', async () => {
    const { poweredUp, hubs, hub } = setup();
    await vi.waitFor(() => expect(poweredUp.scans).toBe(1));
    let finish!: () => void;
    hub.connect = () => new Promise<void>((resolve) => (finish = resolve));
    const connecting = hubs.connect('h1');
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
    hubs.stopScan();
    finish();
    await connecting;
    await new Promise((resolve) => setTimeout(resolve));
    expect([poweredUp.scans, poweredUp.stops]).toEqual([1, 1]);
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
