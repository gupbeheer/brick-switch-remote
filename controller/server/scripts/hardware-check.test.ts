import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASeriesDriver } from '../src/drivers/aseries/driver.ts';
import { PoweredUpDriver } from '../src/drivers/poweredUp/driver.ts';
import { FakeAdvertiser } from '../src/hardware/advertiser.ts';
import { PAIRING, STOP, packet } from '../src/hardware/aSeries.ts';
import { FakeHubs } from '../src/hardware/hubs.ts';
import { PacketQueue } from '../src/hardware/packetQueue.ts';
import { parseArgs, runHardwareCheck } from './hardware-check.ts';

const clock = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

describe('hardware check', () => {
  let hubs: FakeHubs;
  let advertiser: FakeAdvertiser;
  let abort: AbortController;
  let lines: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    hubs = new FakeHubs();
    advertiser = new FakeAdvertiser();
    abort = new AbortController();
    lines = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const addHub = (id: string) => hubs.add({ id, name: `Hub ${id}`, connected: false, battery: 80 });
  const sent = () => advertiser.sent.map((s) => s.uuids);
  const output = () => lines.join('\n');

  function run(hubCount = 2, seconds = 9) {
    const done = vi.fn<(code: number) => void>();
    void runHardwareCheck({
      hubCount,
      seconds,
      trains: new PoweredUpDriver(hubs),
      points: new ASeriesDriver(new PacketQueue(advertiser)),
      clock,
      signal: abort.signal,
      log: (line) => lines.push(line),
    }).then(done);
    return done;
  }

  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('runs the trains, pulses the switch and stops everything', async () => {
    addHub('AA');
    addHub('BB');
    addHub('CC');
    const done = run();
    await pass(4000);
    expect([...hubs.power]).toEqual([
      ['AA/A', 30],
      ['BB/A', 30],
    ]);
    await pass(10000);
    expect(done).toHaveBeenCalledWith(0);
    expect([...hubs.power.values()]).toEqual([0, 0]);
    expect(sent()).toEqual([PAIRING, STOP, packet(60, 0), STOP, packet(-60, 0), STOP, packet(60, 0), STOP, STOP]);
    // Pulses start every 3 s, after 3500 ms of pairing.
    expect([2, 4, 6].map((i) => advertiser.sent[i]!.at)).toEqual([3500, 6500, 9500]);
    expect(output()).toContain('Hub AA (AA)');
    expect(output()).toContain('Hub BB (BB)');
    expect(output()).toContain('Pairing… switch the box on now');
    expect(output()).toContain('Pulse +60: 50 ms on air');
    expect(output()).toContain('Pulse -60: 50 ms on air');
    expect(output()).toContain('Hubs still connected: 2 of 2');
    expect(output()).toContain('Pulses sent: 3');
    expect(output()).toContain('Pulse time min/avg/max: 50/50/50 ms');
  });

  it('waits for hubs that show up later', async () => {
    const done = run();
    await pass(1000);
    addHub('AA');
    await pass(1000);
    expect(sent()).toEqual([]);
    addHub('BB');
    await pass(20000);
    expect(done).toHaveBeenCalledWith(0);
    expect([...hubs.power.keys()]).toEqual(['AA/A', 'BB/A']);
  });

  it.each([
    ['scanning', 0, 100],
    ['pairing', 1, 100],
    ['running', 1, 5000],
  ])('stops everything when interrupted while %s', async (_phase, found, after) => {
    if (found) addHub('AA');
    const done = run(1, 30);
    await pass(after);
    abort.abort('interrupted');
    await pass(1000);
    expect(done).toHaveBeenCalledWith(0);
    expect(sent().at(-1)).toEqual(STOP);
    expect([...hubs.power.values()].every((power) => power === 0)).toBe(true);
    const count = advertiser.sent.length;
    await pass(10000);
    expect(advertiser.sent).toHaveLength(count);
    expect(output()).toContain('Interrupted');
  });

  it('stops everything and fails on a pulse that cannot be sent', async () => {
    addHub('AA');
    const done = run(1, 30);
    await pass(4000);
    advertiser.failNext = true;
    await pass(4000);
    expect(done).toHaveBeenCalledWith(1);
    expect(hubs.power.get('AA/A')).toBe(0);
    expect(sent().at(-1)).toEqual(STOP);
    expect(output()).toContain('Error: advertise failed');
    expect(output()).toContain('Pulses sent: 1');
  });

  it('stops everything and fails when a hub is lost', async () => {
    addHub('AA');
    addHub('BB');
    const done = run(2, 30);
    await pass(4000);
    hubs.drop('AA');
    await pass(1000);
    expect(done).toHaveBeenCalledWith(1);
    expect(hubs.power.get('BB/A')).toBe(0);
    expect(output()).toContain('Error: hub disconnected: Hub AA');
    expect(output()).toContain('Hubs still connected: 1 of 2');
  });

  it('fails when a train cannot be started', async () => {
    addHub('AA');
    vi.spyOn(hubs, 'setPower').mockRejectedValue(new Error('no motor on port A'));
    const done = run(1, 30);
    await pass(10000);
    expect(done).toHaveBeenCalledWith(1);
    expect(output()).toContain('Error: no motor on port A');
  });

  it('fails when a train cannot be stopped', async () => {
    addHub('AA');
    const real = hubs.setPower.bind(hubs);
    vi.spyOn(hubs, 'setPower').mockImplementation((id, port, percent) =>
      percent === 0 ? Promise.reject(new Error('radio gone')) : real(id, port, percent),
    );
    const done = run(1, 3);
    await pass(10000);
    expect(done).toHaveBeenCalledWith(1);
    expect(output()).toContain('Error: could not stop hub Hub AA: radio gone');
  });

  it('does not hang on a stop that never ends', async () => {
    addHub('AA');
    advertiser.advertise = () => new Promise<void>(() => {});
    const done = run(1, 3);
    await pass(100);
    abort.abort('interrupted');
    await pass(6000);
    expect(done).toHaveBeenCalledWith(1);
    expect(output()).toContain('Error: stopping timed out');
  });

  it('reads the arguments', () => {
    expect(parseArgs([])).toEqual({ hubCount: 3, seconds: 30 });
    expect(parseArgs(['2', '60'])).toEqual({ hubCount: 2, seconds: 60 });
    for (const args of [['0'], ['1.5'], ['x'], ['2', '0'], ['2', 'x'], ['2', '3', '4']]) {
      expect(() => parseArgs(args)).toThrow('usage');
    }
  });
});
