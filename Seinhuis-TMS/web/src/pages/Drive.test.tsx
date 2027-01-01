import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../../../server/src/controller.ts';
import { DRIVER_INFOS } from '../../../server/src/drivers/index.ts';
import type { LightConfig, SignalConfig } from '../../../server/src/drivers/types.ts';
import { TRAIN_COLORS } from '../track/TrackDrawing.tsx';
import { Drive } from './Drive.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const box = { id: 'd1', name: 'Yard box', driver: 'aseries', settings: {} };
const points = { id: 's1', name: 'Switch 3', deviceId: 'd1', settings: {} };
const light = (id: string, name: string, follow: LightConfig['follow'] = { kind: 'manual' }): LightConfig => ({
  id, name, deviceId: 'd1', settings: {}, follow,
});
const signal = (changes: Partial<SignalConfig>): SignalConfig => ({
  id: 'g1', name: 'S1', lights: { stop: 'red', go: 'green' }, mode: 'manual', rules: [], ...changes,
});

/** The state with these lights and signals; a light in `on` is on, one in `notReady` cannot be switched. */
function state(
  lights: LightConfig[],
  signals: SignalConfig[] = [],
  { on = [] as string[], notReady = [] as string[], aspect = 'stop' as State['signals'][number]['aspect'] } = {},
): State {
  return {
    config: {
      version: 5, drivers: {}, plans: [], engine: { marginMs: 2000 }, devices: [box], trains: [], switches: [points], lights, sensors: [], signals, hasPin: false,
    },
    layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [], sensors: [] },
    drivers: [...DRIVER_INFOS],
    devices: { d1: { ready: true, status: 'paired' } },
    found: {},
    secretsSet: {},
    speeds: {},
    switchPositions: {},
    lights: lights.map(({ id, name, follow }) => ({
      id, name, follow, on: on.includes(id), ready: !notReady.includes(id),
    })),
    signals: signals.map(({ id, name, mode }) => ({ id, name, mode, aspect })),
    busy: [],
    sensorHits: {},
    engine: { trains: {}, reserved: {} },
    errors: [],
    simulation: null,
  };
}

function drive(shown: State) {
  const send = vi.fn();
  render(<Drive state={shown} send={send} stops={0} receivedAt={0} />);
  return send;
}

const row = (name: string) => within(screen.getByRole('group', { name }));

beforeEach(() => void vi.spyOn(navigator, 'language', 'get').mockReturnValue('en'));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Drive switches', () => {
  const shown = (position: 'straight' | 'turn' | null): State => ({
    ...state([]), devices: { d1: { ready: true, status: 'paired' } }, switchPositions: { s1: position },
  });
  const button = (name: string) => row('Switch 3').getByRole('button', { name }) as HTMLButtonElement;

  it.each([
    ['straight', 'Straight', 'Turn', 'turn'],
    ['turn', 'Turn', 'Straight', 'straight'],
  ] as const)('only throws a switch that is %s the other way', (position, same, other, target) => {
    const send = drive(shown(position));
    expect(button(same).disabled).toBe(true);
    fireEvent.click(button(same));
    fireEvent.click(button(other));
    expect(send.mock.calls).toEqual([[{ type: 'throwSwitch', switchId: 's1', position: target }]]);
  });

  it('only records how a switch is now while its position is unknown, also with its device not ready', () => {
    const send = drive({ ...shown(null), devices: {} });
    expect(row('Switch 3').getByText('How is the switch now? The motor does not run.')).toBeTruthy();
    fireEvent.click(button('Now turn'));
    expect(send.mock.calls).toEqual([[{ type: 'setSwitchPosition', switchId: 's1', position: 'turn' }]]);
  });

  it('records nothing while the switch is being thrown', () => {
    drive({ ...shown(null), busy: ['s1'] });
    expect([button('Straight').disabled, button('Turn').disabled]).toEqual([true, true]);
  });
});

describe('Drive lights', () => {
  it('switches a manual light to the opposite of what it is', () => {
    const send = drive(state([light('l1', 'Lamp A'), light('l2', 'Lamp B')], [], { on: ['l2'] }));
    const off = row('Lamp A').getByRole('button', { name: 'On' });
    const on = row('Lamp B').getByRole('button', { name: 'On' });
    expect(off.getAttribute('aria-pressed')).toBe('false');
    expect(on.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(off);
    fireEvent.click(on);
    expect(send.mock.calls).toEqual([
      [{ type: 'setLight', lightId: 'l1', on: true }],
      [{ type: 'setLight', lightId: 'l2', on: false }],
    ]);
  });

  it('disables the toggle of a light that is not ready', () => {
    drive(state([light('l1', 'Lamp A')], [], { notReady: ['l1'] }));
    expect((row('Lamp A').getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says what a following light follows, without a toggle', () => {
    drive(state([light('l1', 'Lamp A', { kind: 'switch', switchId: 's1', onWhen: 'turn' })]));
    expect(row('Lamp A').getByText('follows Switch 3')).toBeTruthy();
    expect(row('Lamp A').queryByRole('button')).toBeNull();
  });

  it('says which signal a light is in, without a toggle', () => {
    drive(state([light('red', 'Red lamp')], [signal({ lights: { stop: 'red' } })]));
    expect(row('Red lamp').getByText('in signal S1')).toBeTruthy();
    expect(row('Red lamp').queryByRole('button')).toBeNull();
  });

  it('puts each light and signal on one line, with no row in a row', () => {
    drive(state(
      [light('l1', 'Lamp A'), light('l2', 'Lamp B', { kind: 'switch', switchId: 's1', onWhen: 'turn' })],
      [signal({})],
    ));
    for (const name of ['Lamp A', 'Lamp B', 'S1']) {
      const line = screen.getByRole('group', { name });
      expect(line.className).toBe('line');
      expect(line.querySelector('.row')).toBeNull();
      expect(line.firstElementChild?.tagName).toBe('H3');
    }
  });

  it('has no card without lights', () => {
    drive(state([]));
    expect(screen.queryByRole('heading', { name: 'Lights' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Signals' })).toBeNull();
  });
});

describe('Drive signals', () => {
  const buttons = (name: string) => row(name).getAllByRole('button').map((button) => button.textContent);

  it('has a button per aspect of a manual signal, with the current one pressed', () => {
    const send = drive(state([], [signal({})], { aspect: 'go' }));
    expect(row('S1').getByText('Aspect: Go')).toBeTruthy();
    expect(buttons('S1')).toEqual(['Stop', 'Go']);
    expect(row('S1').getByRole('button', { name: 'Go' }).getAttribute('aria-pressed')).toBe('true');
    expect(row('S1').getByRole('button', { name: 'Stop' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(row('S1').getByRole('button', { name: 'Stop' }));
    expect(send.mock.calls).toEqual([[{ type: 'setSignal', signalId: 'g1', aspect: 'stop' }]]);
  });

  it('offers caution when the signal has a light for it', () => {
    drive(state([], [signal({ lights: { stop: 'red', go: 'green', caution: 'yellow' } })]));
    expect(buttons('S1')).toEqual(['Stop', 'Go', 'Caution']);
  });

  it.each(['auto', 'route'] as const)('only shows the aspect of a signal in mode %s', (mode) => {
    drive(state([], [signal({ mode })]));
    expect(row('S1').getByText('Aspect: Stop')).toBeTruthy();
    expect(row('S1').queryByRole('button')).toBeNull();
  });
});

describe('Drive train plans and calibration', () => {
  const train = {
    id: 't1', name: 'Red', deviceId: 'd1', settings: {},
    classSpeeds: { fast: 80, normal: 60, slow: 40, crawl: 25 }, timings: [], timingsStale: false,
  };
  const stop = { x: 1, y: 0, toward: 2 as const };
  const place = { blockId: 'b1', x: 1, y: 0, toward: 2 as const };
  const steps = [
    { kind: 'wait' as const, seconds: 5 }, { kind: 'driveTo' as const, blockId: 'b1' }, { kind: 'reverse' as const },
  ];

  function shownTrain(
    engine: Partial<State['engine']['trains'][string]> = {},
    { plan = true, stale = false } = {},
  ): State {
    const shown = state([]);
    shown.config.trains = [{ ...train, timingsStale: stale }];
    shown.config.plans = plan ? [{ trainId: 't1', steps, repeat: false }] : [];
    shown.layout.cells = [{ x: 1, y: 0, kind: 'straight', rotation: 1 }];
    shown.layout.blocks = [
      { id: 'b1', name: 'Station', speedClass: 'normal', cells: [{ x: 1, y: 0 }], stopPoints: [stop] },
    ] as unknown as State['layout']['blocks'];
    shown.engine.trains = {
      t1: {
        place: null, at: engine.place?.blockId ?? null, run: 'idle', step: null, waiting: null,
        manualSwitch: null, backwards: false, lost: null, suggestion: null, ...engine,
      },
    };
    return shown;
  }

  function rendered(shown: State) {
    const send = vi.fn();
    const view = render(<Drive state={shown} send={send} stops={0} receivedAt={0} />);
    const update = (next: State) => view.rerender(<Drive state={next} send={send} stops={0} receivedAt={0} />);
    return { send, update, container: view.container };
  }

  const button = (name: string) => screen.queryByRole('button', { name }) as HTMLButtonElement | null;
  const shownButtons = () =>
    ['Place', 'Remove', 'Start', 'Pause', 'Resume', 'Stop', 'Calibrate', 'Passing', 'At stop point'].filter(button);
  const slider = () => screen.getByRole('slider') as HTMLInputElement;
  const stopPointShown = () => button('Place Red here, direction: Right');

  it('shows the colour each train has in the drawing', () => {
    const shown = shownTrain();
    shown.config.trains = [train, { ...train, id: 't2', name: 'Blue' }];
    shown.engine.trains.t2 = shown.engine.trains.t1;
    rendered(shown);
    const swatches = ['Red', 'Blue'].map(
      (name) => screen.getByRole('heading', { name }).querySelector('[aria-hidden="true"]') as HTMLElement,
    );
    const expected = TRAIN_COLORS.slice(0, 2).map((color) => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = color;
      return probe.style.backgroundColor;
    });
    expect(swatches.map((swatch) => swatch.style.backgroundColor)).toEqual(expected);
  });

  it.each([
    ['unplaced', {}, ['Place', 'Stop']],
    ['placed and idle', { place }, ['Place', 'Remove', 'Start', 'Stop', 'Calibrate']],
    ['running a plan', { place, run: 'plan' as const }, ['Pause', 'Stop']],
    ['paused', { place, run: 'paused' as const }, ['Resume', 'Stop']],
    ['calibrating', { place, run: 'calibrating' as const }, ['Stop', 'Passing', 'At stop point']],
  ])('shows the controls of a train that is %s', (_, engine, expected) => {
    rendered(shownTrain(engine));
    expect(shownButtons().sort()).toEqual([...expected].sort());
  });

  it('has no Start without a plan', () => {
    rendered(shownTrain({ place }, { plan: false }));
    expect(button('Start')).toBeNull();
    expect(button('Calibrate')).toBeTruthy();
  });

  it.each([
    ['idle', 'Remove', { type: 'unplaceTrain', trainId: 't1' }],
    ['idle', 'Start', { type: 'startPlan', trainId: 't1' }],
    ['idle', 'Calibrate', { type: 'calibrate', trainId: 't1', mark: 'start' }],
    ['idle', 'Stop', { type: 'setSpeed', trainId: 't1', percent: 0 }],
    ['plan', 'Pause', { type: 'pausePlan', trainId: 't1' }],
    ['plan', 'Stop', { type: 'stopPlan', trainId: 't1' }],
    ['paused', 'Resume', { type: 'resumePlan', trainId: 't1' }],
    ['paused', 'Stop', { type: 'stopPlan', trainId: 't1' }],
    ['calibrating', 'Passing', { type: 'calibrate', trainId: 't1', mark: 'passing' }],
    ['calibrating', 'At stop point', { type: 'calibrate', trainId: 't1', mark: 'atStop' }],
    ['calibrating', 'Stop', { type: 'calibrate', trainId: 't1', mark: 'stop' }],
  ] as const)('when %s, %s sends its message', (run, name, message) => {
    const { send } = rendered(shownTrain({ place, run }));
    fireEvent.click(button(name)!);
    expect(send.mock.calls).toEqual([[message]]);
  });

  describe('adjusting times', () => {
    const time = (kind: 'start' | 'stop' | 'block', from: string, to: string | null, ms: number) => ({ blockId: 'b1', kind, from, to, ms });
    function timed(engine: Parameters<typeof shownTrain>[0] = { place }): State {
      const shown = shownTrain(engine);
      shown.config.trains[0].timings = [
        time('block', '1,0,6', '1,0,2', 2403), time('start', '1,0,2', '1,0,2', 904), time('stop', '1,0,6', null, 2028),
        { ...time('stop', '9,9,0', null, 1), blockId: 'gone' },
      ];
      return shown;
    }

    it('lists the times of the blocks that are drawn, to the stop point first', () => {
      drive(timed());
      const rows = within(screen.getByText('Adjust times').closest('details')!).getAllByRole('group');
      expect(rows.map((item) => item.getAttribute('aria-label'))).toEqual([
        'Station: up to the stop point, from 2, 1', 'Station: from the stop point out, 2, 1 to 2, 1', 'Station: whole block, 2, 1 to 2, 1',
      ]);
      expect(rows[0].textContent).toContain('2.03 s');
    });

    it('makes a time longer or shorter, also while a plan runs', () => {
      const send = drive(timed({ place, run: 'plan', step: 0 }));
      const line = row('Station: up to the stop point, from 2, 1');
      fireEvent.click(line.getByRole('button', { name: 'Longer' }));
      fireEvent.click(line.getByRole('button', { name: 'Shorter' }));
      const timing = { blockId: 'b1', kind: 'stop', from: '1,0,6', to: null };
      expect(send.mock.calls).toEqual([
        [{ type: 'adjustTiming', trainId: 't1', timing, byMs: 50 }],
        [{ type: 'adjustTiming', trainId: 't1', timing, byMs: -50 }],
      ]);
    });

    describe('the grid', () => {
      const axes = () => document.querySelector('[data-axis="columns"]');
      const toggle = (open: boolean) => {
        const details = screen.getByText('Adjust times').closest('details')!;
        details.open = open;
        fireEvent(details, new Event('toggle'));
      };

      it('shows while the times are open', () => {
        rendered(timed());
        expect(axes()).toBeNull();
        toggle(true);
        expect(axes()).toBeTruthy();
        expect(button('Grid')!.getAttribute('aria-pressed')).toBe('true');
        toggle(false);
        expect(axes()).toBeNull();
      });

      it('goes with the times when these disappear', () => {
        const { update } = rendered(timed());
        toggle(true);
        update(timed({ place, run: 'calibrating' }));
        expect(axes()).toBeNull();
      });

      it('stays when it was already on, and can be hidden while the times are open', () => {
        rendered(timed());
        fireEvent.click(button('Grid')!);
        toggle(true);
        toggle(false);
        expect(axes()).toBeTruthy();
        toggle(true);
        fireEvent.click(button('Grid')!);
        expect(axes()).toBeNull();
      });

      it('stays while the times of another train are open', () => {
        const shown = timed();
        shown.config.trains = [...shown.config.trains, { ...shown.config.trains[0], id: 't2', name: 'Blue' }];
        rendered(shown);
        const all = screen.getAllByText('Adjust times').map((item) => item.closest('details')!);
        const set = (details: HTMLDetailsElement, open: boolean) => {
          details.open = open;
          fireEvent(details, new Event('toggle'));
        };
        set(all[0], true);
        set(all[1], true);
        set(all[0], false);
        expect(axes()).toBeTruthy();
        set(all[1], false);
        expect(axes()).toBeNull();
      });
    });

    describe('the squares of a time', () => {
      const marked = () => [...document.querySelectorAll('[data-marked]')].map((item) => item.closest('[data-cell]')!.getAttribute('data-cell'));
      const whole = 'Station: whole block, 2, 1 to 2, 1';
      const label = (name = whole) => row(name).getByRole('button', { name });
      const toggle = (open: boolean) => {
        const details = screen.getByText('Adjust times').closest('details')!;
        details.open = open;
        fireEvent(details, new Event('toggle'));
      };

      it('light up on a tap, until the next tap', () => {
        const { send } = rendered(timed());
        toggle(true);
        expect(marked()).toEqual([]);
        fireEvent.click(label());
        expect(marked()).toEqual(['1,0']);
        expect(label().getAttribute('aria-pressed')).toBe('true');
        const other = label('Station: up to the stop point, from 2, 1');
        fireEvent.click(other);
        expect([label(), other].map((item) => item.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
        fireEvent.click(other);
        expect(marked()).toEqual([]);
        expect(send).not.toHaveBeenCalled();
      });

      it('stay lit when the time is changed, and go out with the list', () => {
        const { update } = rendered(timed());
        toggle(true);
        fireEvent.click(label());
        const changed = timed();
        changed.config.trains[0].timings[0].ms += 50;
        update(changed);
        expect(marked()).toEqual(['1,0']);
        toggle(false);
        expect(marked()).toEqual([]);
        toggle(true);
        expect(marked()).toEqual([]);
        fireEvent.click(label());
        update(timed({ place, run: 'calibrating' }));
        expect(marked()).toEqual([]);
      });

      it('scroll into view only when they are not', () => {
        const scrollTo = vi.fn();
        vi.stubGlobal('scrollTo', scrollTo);
        let top = 100;
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, top, 48, 48));
        rendered(timed());
        toggle(true);
        fireEvent.click(label());
        expect(scrollTo).not.toHaveBeenCalled();
        fireEvent.click(label());
        top = -300;
        fireEvent.click(label());
        expect(scrollTo).toHaveBeenCalledTimes(1);
        // Another time about the same square.
        fireEvent.click(label('Station: up to the stop point, from 2, 1'));
        expect(scrollTo).toHaveBeenCalledTimes(2);
        vi.unstubAllGlobals();
      });
    });

    it('is not there without times or while calibrating', () => {
      drive(shownTrain({ place }));
      expect(screen.queryByText('Adjust times')).toBeNull();
      cleanup();
      drive(timed({ place, run: 'calibrating' }));
      expect(screen.queryByText('Adjust times')).toBeNull();
    });
  });

  describe('the plan', () => {
    const panel = () => screen.queryByText('Plan')?.closest('details') ?? null;
    const lines = () => within(panel()!).getAllByRole('listitem', { hidden: true });

    it('lists the steps, with only the one that runs in bold', () => {
      const { update } = rendered(shownTrain({ place }));
      expect(lines().map((line) => line.textContent)).toEqual(['wait 5 s', 'drive to Station', 'reverse']);
      const bold = () => lines().flatMap((line, index) => (line.querySelector('strong') ? [index] : []));
      const current = () => lines().map((line) => line.getAttribute('aria-current'));
      expect(bold()).toEqual([]);
      update(shownTrain({ place, run: 'plan', step: 1 }));
      expect(bold()).toEqual([1]);
      expect(current()).toEqual([null, 'step', null]);
      update(shownTrain({ place, run: 'paused', step: 2 }));
      expect(bold()).toEqual([2]);
    });

    it('says when it repeats, and is not there without a plan', () => {
      const shown = shownTrain();
      const { update } = rendered(shown);
      expect(within(panel()!).queryByText('Repeat')).toBeNull();
      update({ ...shown, config: { ...shown.config, plans: [{ trainId: 't1', steps, repeat: true }] } });
      expect(within(panel()!).getByText('Repeat')).toBeTruthy();
      update(shownTrain({}, { plan: false }));
      expect(panel()).toBeNull();
    });

    it.each([[true, 'Edit plan for Red'], [false, 'New plan for Red']])('with plan %s, has a button to it: %s', (plan, name) => {
      const onPlan = vi.fn();
      render(<Drive state={shownTrain({}, { plan })} send={vi.fn()} stops={0} receivedAt={0} onPlan={onPlan} />);
      fireEvent.click(button(name)!);
      expect(onPlan.mock.calls).toEqual([['t1']]);
    });
  });

  describe('calibration keys', () => {
    const mark = (name: string) => [[{ type: 'calibrate', trainId: 't1', mark: name }]];
    const calibrating = (): State => shownTrain({ place, run: 'calibrating' });

    it.each([
      ['Digit1', 'passing'],
      ['Numpad1', 'passing'],
      ['Digit2', 'atStop'],
      ['Numpad2', 'atStop'],
    ])('%s marks %s, once while held', (code, name) => {
      const send = drive(calibrating());
      fireEvent.keyDown(document.body, { code });
      fireEvent.keyDown(document.body, { code, repeat: true });
      expect(send.mock.calls).toEqual(mark(name));
    });

    it('are shown only while calibrating', () => {
      const view = render(<Drive state={calibrating()} send={vi.fn()} stops={0} receivedAt={0} />);
      expect(screen.getByText('Keys: 1 = Passing, 2 = At stop point')).toBeTruthy();
      view.rerender(<Drive state={shownTrain({ place })} send={vi.fn()} stops={0} receivedAt={0} />);
      expect(screen.queryByText(/^Keys:/)).toBeNull();
    });

    it('do nothing without a calibration, with a modifier, or while typing', () => {
      const idle = drive(shownTrain({ place }));
      fireEvent.keyDown(document.body, { code: 'Digit1' });
      expect(idle).not.toHaveBeenCalled();
      cleanup();
      const send = drive(calibrating());
      for (const held of ['ctrlKey', 'metaKey', 'altKey']) fireEvent.keyDown(document.body, { code: 'Digit1', [held]: true });
      const input = document.body.appendChild(document.createElement('input'));
      fireEvent.keyDown(input, { code: 'Digit1' });
      input.remove();
      expect(send).not.toHaveBeenCalled();
    });

    it('are off while two trains calibrate: they would not say which one', () => {
      const one = calibrating();
      const send = drive({
        ...one,
        config: { ...one.config, trains: [...one.config.trains, { ...one.config.trains[0], id: 't9', name: 'Other' }] },
        engine: { ...one.engine, trains: { ...one.engine.trains, t9: one.engine.trains.t1 } },
      });
      fireEvent.keyDown(document.body, { code: 'Digit1' });
      expect(send).not.toHaveBeenCalled();
      expect(screen.queryByText(/^Keys:/)).toBeNull();
    });
  });

  it('disables the slider while a plan or calibration runs', () => {
    const { update } = rendered(shownTrain({ place }));
    expect(slider().disabled).toBe(false);
    for (const run of ['plan', 'paused', 'calibrating'] as const) {
      update(shownTrain({ place, run }));
      expect(slider().disabled).toBe(true);
    }
  });

  it('says which step runs and what it waits for', () => {
    const { update } = rendered(shownTrain({ place, run: 'plan', step: 0 }));
    expect(screen.getByText('Step 1: wait 5 s')).toBeTruthy();
    update(shownTrain({ place, run: 'plan', step: 1, waiting: 'waiting for Yard (Blue)' }));
    expect(screen.getByText('Step 2: drive to Station')).toBeTruthy();
    expect(screen.getByText('waiting for Yard (Blue)')).toBeTruthy();
    update(shownTrain({ place, run: 'paused', step: 2 }));
    expect(screen.getByText('Step 3: reverse')).toBeTruthy();
  });

  it.each([
    ['en', 'waiting for the position of Points 1'],
    ['nl', 'wacht tot je de stand van Points 1 aangeeft'],
  ])('says what a train waits for in the language of the page (%s)', (language, text) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    rendered(shownTrain({ place, run: 'plan', waiting: 'waiting for the position of Points 1' }));
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('asks for a manual switch to be thrown and confirms it', () => {
    const { send } = rendered(shownTrain({ place, run: 'plan', manualSwitch: { x: 3, y: 4, position: 'straight' } }));
    expect(screen.getByText('Throw the marked switch to straight by hand')).toBeTruthy();
    fireEvent.click(button('Done')!);
    expect(send.mock.calls).toEqual([[{ type: 'confirmManualSwitch', trainId: 't1' }]]);
  });

  it('notes stale timings', () => {
    const { update } = rendered(shownTrain());
    expect(screen.queryByText('Recalibrate')).toBeNull();
    update(shownTrain({}, { stale: true }));
    expect(screen.getByText('Recalibrate')).toBeTruthy();
  });

  /** A state in which Gate and Exit are the sensors. */
  function withSensors(engine: Partial<State['engine']['trains'][string]>, options?: { stale?: boolean }): State {
    const shown = shownTrain(engine, options);
    shown.config.trains = [{ ...shown.config.trains[0], name: 'Train 1' }];
    shown.config.sensors = [
      { id: 'n1', name: 'Gate', deviceId: 'd1', settings: {} },
      { id: 'n2', name: 'Exit', deviceId: 'd1', settings: {} },
    ];
    return shown;
  }

  it('the lost card', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { send } = rendered(withSensors({ run: 'paused', lost: { sensorId: 'n1' } }));
    expect(screen.getByText('Train 1 did not pass sensor Gate')).toBeTruthy();
    expect(shownButtons().sort()).toEqual(['Place', 'Remove', 'Resume', 'Stop']);
    // The server refuses it until the train is placed again.
    expect(button('Resume')!.disabled).toBe(true);
    fireEvent.click(button('Remove')!);
    expect(confirm).toHaveBeenCalledWith('Release the blocks of Train 1? Make sure it is off the track.');
    expect(send).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(button('Remove')!);
    expect(send.mock.calls).toEqual([[{ type: 'unplaceTrain', trainId: 't1' }]]);
    fireEvent.click(button('Place')!);
    expect(screen.getByText('Tap a stop point')).toBeTruthy();
    expect(button('Place Train 1 here, direction: Right')).toBeTruthy();
  });

  it('keeps Place and Remove on a lost train whose plan is stopped', () => {
    rendered(withSensors({ lost: { sensorId: 'n1' } }));
    expect(shownButtons().sort()).toEqual(['Place', 'Remove', 'Stop']);
  });

  it('can resume a paused train that is not lost', () => {
    rendered(shownTrain({ place, run: 'paused' }));
    expect(button('Resume')!.disabled).toBe(false);
  });

  it('removes a train that is not lost without asking', () => {
    const confirm = vi.spyOn(window, 'confirm');
    rendered(shownTrain({ place }));
    fireEvent.click(button('Remove')!);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('the suggestion line and its buttons', () => {
    const suggestion = { ratio: 1.2, from: 'n1', to: 'n2' };
    const { send, update } = rendered(withSensors({ place, suggestion }, { stale: true }));
    const line = screen.getByText('Train 1 ran 20% slower than its times between Gate and Exit');
    expect(screen.getByText('Recalibrate').nextElementSibling).toBe(line);
    fireEvent.click(button('Adjust times')!);
    fireEvent.click(button('Dismiss')!);
    expect(send.mock.calls).toEqual([
      [{ type: 'acceptSuggestion', trainId: 't1' }],
      [{ type: 'dismissSuggestion', trainId: 't1' }],
    ]);
    update(withSensors({ place, suggestion: { ...suggestion, ratio: 0.8 } }));
    expect(screen.getByText('Train 1 ran 20% faster than its times between Gate and Exit')).toBeTruthy();
    update(withSensors({ place }));
    expect(button('Adjust times')).toBeNull();
    expect(button('Dismiss')).toBeNull();
  });

  it('places until the train shows a place, so a refused placement can be retried', () => {
    const { send, update } = rendered(shownTrain());
    expect(stopPointShown()).toBeNull();
    fireEvent.click(button('Place')!);
    expect(screen.getByText('Tap a stop point')).toBeTruthy();
    expect(button('Place')!.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(stopPointShown()!);
    expect(send.mock.calls).toEqual([
      [{ type: 'placeTrain', trainId: 't1', blockId: 'b1', x: 1, y: 0, toward: 2 }],
    ]);
    update(shownTrain());
    expect(stopPointShown()).toBeTruthy();
    update(shownTrain({ place }));
    expect(stopPointShown()).toBeNull();
    expect(screen.queryByText('Tap a stop point')).toBeNull();
    // Removing the train afterwards does not start placing again.
    update(shownTrain());
    expect(stopPointShown()).toBeNull();
  });

  it('keeps placing a placed train until its place changes, and cancels on a second press', () => {
    const { update } = rendered(shownTrain({ place }));
    fireEvent.click(button('Place')!);
    update(shownTrain({ place: { ...place } }));
    expect(stopPointShown()).toBeTruthy();
    update(shownTrain({ place: { ...place, toward: 6 } }));
    expect(stopPointShown()).toBeNull();
    fireEvent.click(button('Place')!);
    fireEvent.click(button('Place')!);
    expect(stopPointShown()).toBeNull();
  });

  it('has Dutch labels', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    const { update } = rendered(shownTrain({ place }, { stale: true }));
    for (const name of ['Neerzetten', 'Verwijderen', 'Starten', 'Kalibreren']) expect(button(name)).toBeTruthy();
    expect(screen.getByText('Opnieuw kalibreren')).toBeTruthy();
    update(shownTrain({ place, run: 'plan', step: 1, manualSwitch: { x: 3, y: 4, position: 'turn' } }));
    for (const name of ['Pauzeren', 'Klaar']) expect(button(name)).toBeTruthy();
    expect(screen.getByText('Stap 2: rijden naar Station')).toBeTruthy();
    expect(screen.getByText('Zet de gemarkeerde wissel met de hand op afbuigen')).toBeTruthy();
    update(shownTrain({ place, run: 'paused' }));
    expect(button('Hervatten')).toBeTruthy();
    update(shownTrain({ place, run: 'calibrating' }));
    for (const name of ['Passeert', 'Bij stoppunt']) expect(button(name)).toBeTruthy();
  });
});
