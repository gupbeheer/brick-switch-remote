import { describe, expect, it } from 'vitest';
import { FakeClock, TimingSource, type Clock, type PositionEvents } from './positions.ts';
import { ScaledClock } from './scaledClock.ts';
import type { Schedule } from './timing.ts';

const leg: Schedule = {
  entries: [
    { blockId: 'a', enterAt: 0, leaveAt: 1000, speed: 40 },
    { blockId: 'b', enterAt: 1000, leaveAt: 3000, speed: 80 },
    { blockId: 'c', enterAt: 3000, leaveAt: null, speed: 25 },
  ],
  brakeAt: 3500,
  stopAt: 4000,
  haltAt: 4000,
};

function setup() {
  const clock = new FakeClock();
  const source = new TimingSource(clock);
  const log: string[] = [];
  const events: PositionEvents = {
    entered: (train, block, index) => log.push(`${clock.now()} ${train} entered ${block} ${index}`),
    left: (train, block, index) => log.push(`${clock.now()} ${train} left ${block} ${index}`),
    brake: (train) => log.push(`${clock.now()} ${train} brake`),
    atStop: (train) => log.push(`${clock.now()} ${train} atStop`),
  };
  return { clock, source, log, events };
}

const whole = (train: string, at = 0): string[] => [
  `${at + 1000} ${train} entered b 1`,
  `${at + 1000} ${train} left a 0`,
  `${at + 3000} ${train} entered c 2`,
  `${at + 3000} ${train} left b 1`,
  `${at + 3500} ${train} brake`,
  `${at + 4000} ${train} atStop`,
];

describe('TimingSource', () => {
  it('emits the events of a leg at their times, in time order', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    clock.advance(999);
    expect(log).toEqual([]);
    clock.advance(10_000);
    expect(log).toEqual(whole('t1'));
  });

  it('reports entering a block before braking at the same time', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', { ...leg, brakeAt: 3000 }, events);
    clock.advance(3000);
    expect(log.slice(-3)).toEqual(['3000 t1 entered c 2', '3000 t1 left b 1', '3000 t1 brake']);
  });

  it('counts from the moment of follow', () => {
    const { clock, source, log, events } = setup();
    clock.advance(500);
    source.follow('t1', leg, events);
    clock.advance(4000);
    expect(log).toEqual(whole('t1', 500));
  });

  it('cancel stops the later events of that train only', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    source.follow('t2', leg, events);
    clock.advance(1000);
    source.cancel('t1');
    clock.advance(10_000);
    expect(log.filter((line) => line.includes(' t1 '))).toEqual(whole('t1').slice(0, 2));
    expect(log.filter((line) => line.includes(' t2 '))).toEqual(whole('t2'));
  });

  it('cancel from a handler also stops events due at the same time', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, { ...events, entered: (train) => source.cancel(train) });
    clock.advance(10_000);
    expect(log).toEqual([]);
  });

  it('follows two trains independently', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    clock.advance(200);
    source.follow('t2', leg, events);
    clock.advance(10_000);
    expect(log.filter((line) => line.includes(' t1 '))).toEqual(whole('t1'));
    expect(log.filter((line) => line.includes(' t2 '))).toEqual(whole('t2', 200));
  });

  it('follow replaces the leg the train was on', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    clock.advance(500);
    source.follow('t1', leg, events);
    clock.advance(10_000);
    expect(log).toEqual(whole('t1', 500));
  });

  it('can start the next leg from atStop and cancel it', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, { ...events, atStop: (train) => source.follow(train, leg, events) });
    clock.advance(5000);
    expect(log.slice(-2)).toEqual(['5000 t1 entered b 1', '5000 t1 left a 0']);
    source.cancel('t1');
    const count = log.length;
    clock.advance(10_000);
    expect(log).toHaveLength(count);
  });
  it('a later shift moves every pending event', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    clock.advance(1500);
    source.shift('t1', 500);
    clock.advance(20_000);
    expect(log).toEqual([
      ...whole('t1').slice(0, 2),
      '3500 t1 entered c 2',
      '3500 t1 left b 1',
      '4000 t1 brake',
      '4500 t1 atStop',
    ]);
  });

  it('an earlier shift', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    clock.advance(1500);
    source.shift('t1', -1000);
    clock.advance(20_000);
    expect(log).toEqual([
      ...whole('t1').slice(0, 2),
      '2000 t1 entered c 2',
      '2000 t1 left b 1',
      '2500 t1 brake',
      '3000 t1 atStop',
    ]);
  });

  it('an event moved into the past fires at once, in order', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    clock.advance(2000);
    source.shift('t1', -1500);
    const atOnce = [...whole('t1').slice(0, 2), '2000 t1 entered c 2', '2000 t1 left b 1', '2000 t1 brake'];
    expect(log).toEqual(atOnce);
    clock.advance(20_000);
    expect(log).toEqual([...atOnce, '2500 t1 atStop']);
  });

  it('a second shift counts from the shifted times', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    source.shift('t1', 500);
    clock.advance(100);
    source.shift('t1', 200);
    clock.advance(20_000);
    expect(log).toEqual(whole('t1', 700));
  });

  it('shift stops when an event it fires cancels the leg', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, {
      ...events,
      brake: (train) => {
        events.brake(train);
        source.cancel(train);
      },
    });
    clock.advance(2000);
    source.shift('t1', -10_000);
    clock.advance(20_000);
    expect(log.at(-1)).toBe('2000 t1 brake');
  });

  it('shift stops when an event it fires starts another leg', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, {
      ...events,
      entered: (train, block, index) => {
        events.entered(train, block, index);
        // The new leg gets the plain events, so it does not start another.
        if (block === 'c') source.follow(train, leg, events);
      },
    });
    clock.advance(2000);
    source.shift('t1', -10_000);
    clock.advance(20_000);
    expect(log).toEqual([...whole('t1').slice(0, 2), '2000 t1 entered c 2', ...whole('t1', 2000)]);
  });

  it('a shift from an event fired by a shift fires nothing twice', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, {
      ...events,
      entered: (train, block, index) => {
        events.entered(train, block, index);
        if (block === 'c') source.shift(train, 600);
      },
    });
    clock.advance(2000);
    source.shift('t1', -1500);
    clock.advance(20_000);
    expect(log).toEqual([
      ...whole('t1').slice(0, 2),
      '2000 t1 entered c 2',
      '2100 t1 left b 1',
      '2600 t1 brake',
      '3100 t1 atStop',
    ]);
  });

  it.each(['follow', 'shift'])('keeps events due together in order on a scaled clock, after %s', (how) => {
    // Time passes unevenly while the timers are set: each read moves it on, by ever less.
    const fake = new FakeClock();
    let drift = 0;
    let step = 8;
    const base: Clock = {
      now: () => fake.now() + (drift += step *= 0.8),
      setTimeout: (fn, ms) => fake.setTimeout(fn, ms),
      clearTimeout: (handle) => fake.clearTimeout(handle),
    };
    const source = new TimingSource(new ScaledClock(base));
    const log: string[] = [];
    const events: PositionEvents = {
      entered: () => log.push('entered'),
      left: () => log.push('left'),
      brake: () => log.push('brake'),
      atStop: () => log.push('atStop'),
    };
    source.follow(
      't1',
      {
        entries: [
          { blockId: 'a', enterAt: 0, leaveAt: 1000, speed: 40 },
          { blockId: 'b', enterAt: 1000, leaveAt: null, speed: 25 },
        ],
        brakeAt: 1000,
        stopAt: 4000,
        haltAt: 4000,
      },
      events,
    );
    if (how === 'shift') {
      step = 8;
      source.shift('t1', 500);
    }
    fake.advance(10_000);
    expect(log).toEqual(['entered', 'left', 'brake', 'atStop']);
  });

  it('after cancel there is nothing to shift', () => {
    const { clock, source, log, events } = setup();
    source.follow('t1', leg, events);
    source.cancel('t1');
    source.shift('t1', 100);
    source.shift('t2', 100);
    clock.advance(10_000);
    expect(log).toEqual([]);
  });
});

describe('FakeClock', () => {
  it('runs due timers in time order, including ones they schedule', () => {
    const clock = new FakeClock();
    const ran: string[] = [];
    clock.setTimeout(() => ran.push(`late ${clock.now()}`), 300);
    clock.setTimeout(() => {
      ran.push(`first ${clock.now()}`);
      clock.setTimeout(() => ran.push(`nested ${clock.now()}`), 100);
      clock.setTimeout(() => ran.push(`beyond ${clock.now()}`), 1000);
    }, 100);
    clock.advance(500);
    expect(ran).toEqual(['first 100', 'nested 200', 'late 300']);
    expect(clock.now()).toBe(500);
  });

  it('does not run a cleared timer', () => {
    const clock = new FakeClock();
    let ran = false;
    clock.clearTimeout(clock.setTimeout(() => (ran = true), 10));
    clock.advance(10);
    expect(ran).toBe(false);
  });
});
