import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAdvertiser, type Radio } from './advertiser.ts';
import { SharedRadio } from './sharedRadio.ts';

describe('SharedRadio', () => {
  let radio: FakeAdvertiser;
  let a: Radio;
  let b: Radio;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    radio = new FakeAdvertiser();
    const shared = new SharedRadio(radio);
    a = shared.port();
    b = shared.port();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const log = () => radio.sent.map((s) => `${s.at} ${s.uuids![0]}`);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('sends once and at once with one port in use', async () => {
    a.keep!(true);
    await a.advertise(['A1']);
    await pass(10);
    await a.advertise(['A2']);
    await pass(5000);
    expect(log()).toEqual(['0 A1', '10 A2']);
  });

  it('gives a change its time before that of another port', async () => {
    const both = Promise.all([a.advertise(['A stop']), b.advertise(['B stop'])]);
    await pass(100);
    await both;
    expect(log()).toEqual(['0 A stop', '100 B stop']);
  });

  it('lets kept packets take turns', async () => {
    a.keep!(true);
    b.keep!(true);
    void a.advertise(['A']);
    void b.advertise(['B']);
    await pass(350);
    expect(log()).toEqual(['0 A', '100 B', '200 A', '300 B']);
  });

  it('sends a change at once during the turn of another port', async () => {
    a.keep!(true);
    b.keep!(true);
    void a.advertise(['A']);
    void b.advertise(['B']);
    await pass(210);
    void b.advertise(['B stop']);
    await pass(0);
    expect(log()).toEqual(['0 A', '100 B', '200 A', '210 B stop']);
  });

  it('does not bring back a packet that is not kept', async () => {
    a.keep!(true);
    void a.advertise(['A']);
    void b.advertise(['B']);
    await pass(1000);
    expect(log()).toEqual(['0 A', '100 B', '200 A']);
  });

  it('ends a short pulse on time while another port waits', async () => {
    void a.advertise(['A pulse']);
    await pass(10);
    void b.advertise(['B']);
    await pass(40);
    void a.advertise(['A stop']);
    await pass(100);
    expect(log()).toEqual(['0 A pulse', '50 A stop', '150 B']);
  });

  it('does not let a stream of changes hold up another port', async () => {
    a.keep!(true);
    void a.advertise(['A']);
    const stop = b.advertise(['B stop']);
    for (let i = 0; i < 10; i++) {
      await pass(50);
      void a.advertise(['A']);
    }
    await stop;
    expect(radio.sent.find((s) => s.uuids![0] === 'B stop')!.at).toBe(200);
    // What A wanted last is heard in the end.
    await pass(1000);
    expect(log().at(-1)).toContain(' A');
  });

  it('rejects a failed change and does not send it later', async () => {
    a.keep!(true);
    b.keep!(true);
    await b.advertise(['B']);
    await pass(100);
    radio.failNext = true;
    await expect(a.advertise(['A'])).rejects.toThrow('advertise failed');
    await pass(1000);
    expect(log().filter((line) => line.endsWith(' A'))).toEqual([]);
    expect(log().at(-1)).toContain(' B');
  });

  it('goes on after a failed turn', async () => {
    a.keep!(true);
    b.keep!(true);
    void a.advertise(['A']);
    void b.advertise(['B']);
    await pass(150);
    radio.failNext = true;
    await pass(400);
    expect(log().slice(2).map((line) => line.split(' ')[1])).toEqual(expect.arrayContaining(['A', 'B']));
  });
});
