import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLASS_SPEEDS } from '../../../server/src/layout/geometry.ts';
import type { State } from '../../../server/src/controller.ts';
import { DRIVER_INFOS } from '../../../server/src/drivers/index.ts';
import type { Follow } from '../../../server/src/drivers/types.ts';
import type { Cell } from '../../../server/src/layout/geometry.ts';
import { Drive } from '../pages/Drive.tsx';
import { DriveTrack } from './DriveTrack.tsx';
import { TRAIN_COLORS } from './TrackDrawing.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const linked: Cell = { x: 1, y: 1, kind: 'switch', rotation: 0, hand: 'right', switchId: 's1' };
const manual: Cell = { x: 2, y: 1, kind: 'manualSwitch', rotation: 0, hand: 'right', manualPosition: 'straight' };

const item = (id: string, name: string) => ({
  id, name, deviceId: 'b', settings: { output: 'A', power: 60, ms: 50, straightIsForward: true },
});

const box = { id: 'b', name: 'Yard box', driver: 'aseries', settings: {} };
const hub = { id: 'h', name: 'Loco hub', driver: 'poweredUp', settings: { hubId: 'h1' } };

function state(cells: Cell[] = [linked, manual], changes: Partial<State> = {}): State {
  return {
    config: {
      version: 5,
      plans: [],
      engine: { marginMs: 2000 },
      lights: [],
      sensors: [],
      signals: [],
      drivers: {},
      devices: [box],
      switches: [item('s1', 'Yard entry'), item('s2', 'Yard exit')],
      trains: [],
      hasPin: false,
    },
    layout: { version: 1, width: 24, height: 16, cells, blocks: [], lamps: [], signals: [], sensors: [] },
    drivers: [...DRIVER_INFOS],
    devices: { b: { ready: true, status: 'paired' } },
    found: {},
    secretsSet: {},
    speeds: {},
    switchPositions: { s1: 'straight' },
    lights: [],
    signals: [],
    busy: [],
    sensorHits: {},
    engine: { trains: {}, reserved: {} },
    errors: [],
    simulation: null,
    ...changes,
  };
}

const unready = { devices: { b: { ready: false, status: 'notPaired' } } };

/** The Drive page with one train, on a Powered Up hub in the given state. */
function train(status: State['devices'][string], changes: Partial<State> = {}) {
  const base = state();
  const send = vi.fn();
  const next = state([], {
    config: { ...base.config, devices: [box, hub], switches: [], trains: [{
      id: 't', name: 'Loco', deviceId: 'h', settings: { port: 'A' },
      classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
    }] },
    devices: { b: { ready: true, status: 'paired' }, h: status },
    found: { poweredUp: [{ id: 'h1', name: 'Red hub' }] },
    ...changes,
  });
  render(<Drive state={next} send={send} stops={0} receivedAt={0} />);
  return send;
}

const slider = () => screen.getByRole('slider', { name: 'Speed Loco' }) as HTMLInputElement;

function drawing(cells?: Cell[], changes?: Partial<State>) {
  const send = vi.fn();
  return { ...render(<DriveTrack state={state(cells, changes)} send={send} receivedAt={0} />), send };
}

const cell = (x: number, y: number) => document.querySelector(`[data-cell="${x},${y}"]`)!;
const tap = (x: number, y: number) => fireEvent.click(cell(x, y));
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
/** The drawing of the cells [1, 2] with their margin is 4 cells wide. */
const width = () => Number(cell(0, 0).closest('svg')!.getAttribute('width'));

let stored: Map<string, string>;

describe('DriveTrack', () => {
  beforeEach(() => {
    stored = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    });
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en');
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is nothing without cells', () => {
    expect(drawing([]).container.innerHTML).toBe('');
  });

  it('throws a linked switch to its other position', () => {
    const { send } = drawing();
    tap(1, 1);
    expect(send.mock.calls).toEqual([[{ type: 'throwSwitch', switchId: 's1', position: 'turn' }]]);
  });

  it.each([
    ['en', 'Now straight', 'Now turn'],
    ['nl', 'Nu rechtdoor', 'Nu afbuigen'],
  ])('asks for the position when it is unknown (%s)', (language, straightName, turnName) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    const { send } = drawing(undefined, { switchPositions: {} });
    tap(1, 1);
    expect(send).not.toHaveBeenCalled();
    expect(button(straightName)).toBeTruthy();
    click(turnName);
    expect(send.mock.calls).toEqual([[{ type: 'setSwitchPosition', switchId: 's1', position: 'turn' }]]);
    expect(screen.queryByRole('button', { name: turnName })).toBeNull();
  });

  it('stops asking once the position becomes known', () => {
    const { send, rerender } = drawing(undefined, { switchPositions: {} });
    tap(1, 1);
    rerender(<DriveTrack state={state(undefined, { switchPositions: { s1: 'turn' } })} send={send} receivedAt={0} />);
    expect(screen.queryByRole('button', { name: 'Now turn' })).toBeNull();
  });

  it('asks for the position too while the device is not ready', () => {
    const { send } = drawing(undefined, { ...unready, switchPositions: {} });
    tap(1, 1);
    expect(screen.queryByRole('alert')).toBeNull();
    click('Now straight');
    expect(send.mock.calls).toEqual([[{ type: 'setSwitchPosition', switchId: 's1', position: 'straight' }]]);
  });

  it('sends nothing when the choice is closed', () => {
    const { send } = drawing(undefined, { switchPositions: {} });
    tap(1, 1);
    click('Dismiss');
    expect(screen.queryByRole('button', { name: 'Now turn' })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['en', 'Yard box is not ready'],
    ['nl', 'Yard box is niet gereed'],
  ])('outlines a switch whose device is not ready, and a tap only says so (%s)', (language, message) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    const { send } = drawing(undefined, unready);
    expect(cell(1, 1).querySelector('[data-outline]')!.getAttribute('stroke')).toBe('#b00020');
    expect(cell(2, 1).querySelector('[data-outline]')).toBeNull();
    tap(1, 1);
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(send).not.toHaveBeenCalled();
  });

  it('drops the message once the device is ready', () => {
    const { send, rerender } = drawing(undefined, unready);
    tap(1, 1);
    rerender(<DriveTrack state={state()} send={send} receivedAt={0} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['en', 'Loco hub is not ready', 'Not connected', 'Connect'],
    ['nl', 'Loco hub is niet gereed', 'Niet verbonden', 'Verbinden'],
  ])('says on a train card that its device is not ready (%s)', (language, message, status, action) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    const send = train({ ready: false, status: 'disconnected', battery: null });
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText(status)).toBeTruthy();
    expect((screen.getByRole('slider') as HTMLInputElement).disabled).toBe(true);
    click(action);
    expect(send.mock.calls).toEqual([[{ type: 'deviceAction', deviceId: 'h', action: 'connect' }]]);
  });

  it('shows the battery of the device on a train card', () => {
    train({ ready: true, status: 'connected', battery: 55 });
    expect(screen.getByText('Connected · Battery 55%')).toBeTruthy();
    expect(screen.queryByText('Loco hub is not ready')).toBeNull();
    expect(slider().disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('offers a scan, not a connect, for a train whose hub is not found', () => {
    const send = train({ ready: false, status: 'disconnected' }, { found: {} });
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    click('Scan for hubs');
    expect(send.mock.calls).toEqual([[{ type: 'driverAction', driver: 'poweredUp', action: 'scan' }]]);
  });

  it.each([
    [false, 'Not paired', 'Pair', []],
    [true, 'Paired', 'Pair again', []],
    [false, 'Not paired', 'Pairing…', ['b']],
  ])('pairs a box from the Drive page (ready %s, %s)', (ready, status, name, busy) => {
    const send = vi.fn();
    const devices = { b: { ready, status: ready ? 'paired' : 'notPaired' } };
    render(<Drive state={state(undefined, { devices, busy, switchPositions: { s2: 'turn' } })} send={send} stops={0} receivedAt={0} />);
    const card = within(screen.getByRole('group', { name: 'Yard box' }));
    expect(card.getByText(status)).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name }));
    expect(send.mock.calls).toEqual(busy.length ? [] : [[{ type: 'deviceAction', deviceId: 'b', action: 'pair' }]]);
    expect((screen.getByRole('group', { name: 'Yard exit' }).querySelector('button') as HTMLButtonElement).disabled).toBe(!ready);
  });

  it('stays on Fit when + cannot make it larger', () => {
    // 4 columns of 48 px in 480 px: Fit is 2.5.
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(480);
    stored.set('seinhuis-tms.zoom', 'fit');
    drawing();
    click('Zoom in');
    expect(width()).toBe(480);
    expect(button('Fit').getAttribute('aria-pressed')).toBe('true');
    expect(stored.get('seinhuis-tms.zoom')).toBe('fit');
  });

  it('numbers the columns and rows of the grid as in the times', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(480);
    stored.set('seinhuis-tms.zoom', 'fit');
    const send = vi.fn();
    const at = [{ ...linked, x: 5, y: 3 }, { ...manual, x: 6, y: 3 }];
    render(<DriveTrack state={state(at)} send={send} receivedAt={0} grid />);
    const numbers = (axis: string) =>
      [...document.querySelector(`[data-axis="${axis}"]`)!.children].map((item) => item.textContent);
    // Square x 5, y 3 is "6, 4"; around the track is a margin of one square.
    expect(numbers('columns')).toEqual(['5', '6', '7', '8']);
    expect(numbers('rows')).toEqual(['3', '4', '5']);
    // Fit leaves room for the row numbers.
    expect(Number(cell(5, 3).closest('svg')!.getAttribute('width'))).toBe(480 - 28);
  });

  it('sends nothing for a switch that is being thrown', () => {
    const { send } = drawing(undefined, { busy: ['s1'] });
    tap(1, 1);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([undefined, 'gone'])('draws a switch linked to %s, and a tap sends nothing', (switchId) => {
    const { send } = drawing([{ ...linked, switchId }]);
    expect(cell(1, 1).querySelectorAll('[data-path]')).toHaveLength(2);
    expect(cell(1, 1).querySelector('[data-outline]')).toBeNull();
    tap(1, 1);
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Now turn' })).toBeNull();
  });

  it('records a manual switch, labelled as by hand', () => {
    const { send } = drawing(undefined, unready);
    expect(cell(2, 1).getAttribute('aria-label')).toContain('by hand');
    tap(2, 1);
    expect(send.mock.calls).toEqual([[{ type: 'setManualSwitch', x: 2, y: 1, position: 'turn' }]]);
  });

  it('asks for the position of a manual switch when it is unknown', () => {
    const { send } = drawing([{ ...manual, manualPosition: null }]);
    tap(2, 1);
    click('Straight');
    expect(send.mock.calls).toEqual([[{ type: 'setManualSwitch', x: 2, y: 1, position: 'straight' }]]);
  });

  it('draws the position, and both ways faint when unknown', () => {
    drawing([linked, { ...manual, manualPosition: null }]);
    const active = (x: number) =>
      [...cell(x, 1).querySelectorAll('[data-path]')].map((path) => path.getAttribute('data-active'));
    expect(active(1)).toEqual(['false', 'true']);
    expect(active(2)).toEqual(['false', 'false']);
  });

  it('ignores a tap while not connected', () => {
    const send = vi.fn();
    render(
      <fieldset disabled>
        <DriveTrack state={state()} send={send} receivedAt={0} />
      </fieldset>,
    );
    tap(1, 1);
    fireEvent.keyDown(cell(2, 1), { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
  });

  it('reacts to Enter, not to Space', () => {
    const { send } = drawing();
    fireEvent.keyDown(cell(1, 1), { key: ' ', code: 'Space' });
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(cell(1, 1), { key: 'Enter' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('zooms in steps and stores the zoom', () => {
    drawing();
    expect(width()).toBe(4 * 48);
    click('Zoom in');
    expect([width(), stored.get('seinhuis-tms.zoom')]).toEqual([4 * 72, '1.5']);
    click('Zoom out');
    click('Zoom out');
    expect([width(), stored.get('seinhuis-tms.zoom')]).toEqual([4 * 36, '0.75']);
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('innerHeight', 2000);
    fireEvent(window, new Event('resize'));
    click('Fit');
    expect([width(), stored.get('seinhuis-tms.zoom')]).toEqual([800, 'fit']);
  });

  it('uses a stored fit, following the width of the drawing area', () => {
    stored.set('seinhuis-tms.zoom', 'fit');
    let resize = () => {};
    let areaWidth = 0;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    vi.stubGlobal('innerWidth', 600);
    // High enough for the width to decide.
    vi.stubGlobal('innerHeight', 2000);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => areaWidth);
    drawing();
    expect(width()).toBe(600);
    areaWidth = 320;
    act(() => resize());
    expect(width()).toBe(320);
  });

  describe('kept on the screen', () => {
    const pinned = () => document.querySelector<HTMLElement>('[data-pinned]');
    const area = () => cell(1, 1).closest('svg')!.closest<HTMLElement>('[data-area]')!;

    it('takes at most half the window, and Fit fits in that', () => {
      vi.stubGlobal('innerWidth', 800);
      vi.stubGlobal('innerHeight', 600);
      stored.set('seinhuis-tms.zoom', 'fit');
      drawing();
      expect(pinned()!.style.position).toBe('sticky');
      expect(area().style.maxHeight).toBe('300px');
      // 4 columns and 3 rows: the height decides.
      expect(width()).toBe(400);
    });

    it('scrolls with the page in a low window', () => {
      vi.stubGlobal('innerHeight', 300);
      drawing();
      expect(pinned()).toBeNull();
      expect(area().style.maxHeight).toBe('');
      vi.stubGlobal('innerHeight', 800);
      fireEvent(window, new Event('resize'));
      expect(pinned()).toBeTruthy();
    });

    it('asks for a position next to the drawing, so that it shows too', () => {
      drawing([{ ...manual, manualPosition: null }]);
      tap(2, 1);
      expect(pinned()!.contains(button('Straight'))).toBe(true);
    });
  });

  it('leaves a switch card on the Drive page only for switches that are not in the drawing', () => {
    const view = render(<Drive state={state()} send={vi.fn()} stops={0} receivedAt={0} />);
    expect(screen.queryByRole('group', { name: 'Yard entry' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Yard exit' })).toBeTruthy();
    view.rerender(<Drive state={state([linked, { ...linked, x: 3, switchId: 's2' }])} send={vi.fn()} stops={0} receivedAt={0} />);
    expect(screen.queryByRole('group', { name: 'Yard exit' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Switches' })).toBeNull();
  });

  const lamp = () => document.querySelector('[data-lamp="l1"]')!;
  const mast = () => document.querySelector('[data-signal="g1"]')!;

  /** A lamp and a signal on the square of the linked switch. */
  function symbols(follow: Follow = { kind: 'manual' }, mode: 'manual' | 'auto' | 'route' = 'manual', on = false, stop = 'r') {
    const base = state();
    const light = { id: 'l1', name: 'Porch', deviceId: 'b', settings: {}, follow };
    const signal = { id: 'g1', name: 'Exit', lights: { stop, go: 'g' }, mode, rules: [] };
    return drawing(undefined, {
      config: { ...base.config, lights: [light], signals: [signal] },
      layout: {
        ...base.layout,
        lamps: [{ x: 1, y: 1, lightId: 'l1' }],
        signals: [{ x: 1, y: 1, signalId: 'g1', toward: 2 }],
      },
      lights: [{ id: 'l1', name: 'Porch', on, follow, ready: true }],
      signals: [{ id: 'g1', name: 'Exit', aspect: 'go', mode }],
    });
  }

  it.each([
    [false, true],
    [true, false],
  ])('switches a manual lamp that is on: %s', (on, wanted) => {
    const { send } = symbols(undefined, undefined, on);
    expect(lamp().getAttribute('class')).toBe(on ? 'on' : 'off');
    fireEvent.click(lamp());
    fireEvent.keyDown(lamp(), { key: 'Enter' });
    fireEvent.keyDown(lamp(), { key: ' ', code: 'Space' });
    const message = { type: 'setLight', lightId: 'l1', on: wanted };
    expect(send.mock.calls).toEqual([[message], [message]]);
  });

  it.each([
    ['en', { kind: 'switch', switchId: 's1', onWhen: 'turn' }, 'follows Yard entry'],
    ['nl', { kind: 'train', trainId: 'gone', onWhen: 'moving' }, 'volgt Naamloos'],
  ] as const)('sends nothing for a following lamp, and says what it follows (%s)', (language, follow, title) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    const { send } = symbols(follow);
    expect(lamp().querySelector('title')!.textContent).toBe(title);
    expect(lamp().getAttribute('role')).toBe('img');
    fireEvent.click(lamp());
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['en', 'in signal Exit'],
    ['nl', 'in sein Exit'],
  ] as const)('sends nothing for the lamp of a light in a signal, and names the signal (%s)', (language, title) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    const { send } = symbols(undefined, undefined, true, 'l1');
    expect(lamp().querySelector('title')!.textContent).toBe(title);
    expect(lamp().getAttribute('role')).toBe('img');
    fireEvent.click(lamp());
    fireEvent.keyDown(lamp(), { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
  });

  it('steps a manual signal to its next aspect', () => {
    const { send } = symbols();
    expect(mast().getAttribute('aria-label')).toBe('Exit, Go');
    expect(mast().querySelectorAll('[data-dot]')).toHaveLength(2);
    fireEvent.click(mast());
    expect(send.mock.calls).toEqual([[{ type: 'setSignal', signalId: 'g1', aspect: 'stop' }]]);
  });

  it.each(['auto', 'route'] as const)('sends nothing for a signal in mode %s', (mode) => {
    const { send } = symbols(undefined, mode);
    fireEvent.click(mast());
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the switch under a lamp and a signal working', () => {
    const { send } = symbols();
    tap(1, 1);
    expect(send.mock.calls).toEqual([[{ type: 'throwSwitch', switchId: 's1', position: 'turn' }]]);
  });

  it('ignores a lamp while not connected', () => {
    const send = vi.fn();
    const current = state(undefined, {
      layout: { ...state().layout, lamps: [{ x: 1, y: 1, lightId: 'l1' }] },
      lights: [{ id: 'l1', name: 'Porch', on: false, follow: { kind: 'manual' }, ready: true }],
    });
    render(
      <fieldset disabled>
        <DriveTrack state={current} send={send} receivedAt={0} />
      </fieldset>,
    );
    fireEvent.click(lamp());
    expect(send).not.toHaveBeenCalled();
  });

  it('flashes a sensor for 1 s on a hit', () => {
    vi.useFakeTimers();
    try {
      const base = state();
      const hit = (sensorHits: State['sensorHits']) =>
        state(undefined, { layout: { ...base.layout, sensors: [
          { x: 1, y: 1, sensorId: 'n1' }, { x: 2, y: 1, sensorId: 'n2' },
        ] }, sensorHits });
      const send = vi.fn();
      const view = render(<DriveTrack state={hit({ n1: 100, n2: 100 })} send={send} receivedAt={0} />);
      const lit = () => ['n1', 'n2'].filter((id) => document.querySelector(`[data-sensor="${id}"].flash`));
      const show = (hits: State['sensorHits']) => view.rerender(<DriveTrack state={hit(hits)} send={send} receivedAt={0} />);
      const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

      expect(lit()).toEqual([]);
      show({ n1: 200, n2: 100 });
      expect(lit()).toEqual(['n1']);
      pass(600);
      // A later state with the same value does not flash again.
      show({ n1: 200, n2: 700 });
      expect(lit()).toEqual(['n1', 'n2']);
      pass(399);
      expect(lit()).toEqual(['n1', 'n2']);
      pass(1);
      expect(lit()).toEqual(['n2']);
      pass(600);
      expect(lit()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('trains', () => {
    const trainItem = (id: string, name: string) => ({
      id, name, deviceId: 'h', settings: { port: 'A' },
      classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
    });
    const stopped = {
      at: null, run: 'idle' as const, step: null, waiting: null, manualSwitch: null, backwards: false,
      lost: null, suggestion: null,
    };

    /** A block over the switch cells with one stop point each way on 1,1 and one on 2,1. */
    function railway(engine: Partial<State['engine']> = {}): Partial<State> {
      const base = state();
      return {
        config: { ...base.config, trains: [trainItem('t1', 'Loco'), trainItem('t2', 'Shunter')] },
        layout: {
          ...base.layout,
          blocks: [
            {
              id: 'k1', name: 'Home', color: '#e6194b', speedClass: 'normal',
              cells: [{ x: 1, y: 1 }], stopPoints: [{ x: 1, y: 1, toward: 2 }, { x: 1, y: 1, toward: 6 }],
            },
            {
              id: 'k2', name: 'Yard', color: '#f58231', speedClass: 'slow',
              cells: [{ x: 2, y: 1 }], stopPoints: [{ x: 2, y: 1, toward: 2 }],
            },
          ],
        },
        engine: { trains: {}, reserved: {}, ...engine },
      };
    }

    function placing(engine?: Partial<State['engine']>, id: string | null = 't2') {
      const send = vi.fn();
      const onPlaced = vi.fn();
      const current = state(undefined, railway(engine));
      const view = render(<DriveTrack state={current} send={send} placing={id} onPlaced={onPlaced} receivedAt={0} />);
      return { ...view, send, onPlaced };
    }

    it('has six distinct train colours', () => {
      expect(new Set(TRAIN_COLORS).size).toBe(6);
    });

    it('shades reserved blocks in the colour of their train', () => {
      drawing(undefined, railway({ reserved: { k1: 't2', k2: 't1' } }));
      const fill = (x: number) => cell(x, 1).querySelector('[data-reserved]')!.getAttribute('fill');
      expect([fill(1), fill(2)]).toEqual([TRAIN_COLORS[1], TRAIN_COLORS[0]]);
    });

    it('marks a placed train at its cell, pointing toward', () => {
      drawing(undefined, railway({ trains: {
        t1: { ...stopped, place: null },
        t2: { ...stopped, place: { blockId: 'k2', x: 2, y: 1, toward: 2 } },
      } }));
      expect(document.querySelectorAll('[data-train]')).toHaveLength(1);
      const marker = screen.getByRole('img', { name: 'Shunter, direction: Right' });
      expect(marker.getAttribute('transform')).toBe('translate(120 72) rotate(90)');
      expect(marker.querySelector('circle')!.getAttribute('fill')).toBe(TRAIN_COLORS[1]);
    });

    it('marks a moving train on the first cell of the block it is in, without an arrow', () => {
      drawing(undefined, railway({ trains: {
        t2: { ...stopped, run: 'plan', at: 'k2', place: { blockId: 'k1', x: 1, y: 1, toward: 6 } },
      } }));
      const marker = screen.getByRole('img', { name: 'Shunter' });
      expect(marker.getAttribute('transform')).toBe('translate(120 72) rotate(0)');
      expect(marker.querySelector('[data-arrow]')).toBeNull();
      expect(document.querySelectorAll('[data-train]')).toHaveLength(1);
    });

    describe('on a leg', () => {
      const moving = {
        ...stopped, run: 'plan' as const, at: 'k1', place: { blockId: 'k1', x: 1, y: 1, toward: 2 as const },
        travel: { path: [{ x: 1, y: 1, until: 1000 }, { x: 2, y: 1, until: 2000 }], elapsed: 500 },
      };
      const view = (changes: Partial<State> = {}, receivedAt = 0) => (
        <DriveTrack state={state(undefined, { ...railway({ trains: { t2: moving } }), ...changes })} send={vi.fn()} receivedAt={receivedAt} />
      );
      const at = () => screen.getByRole('img', { name: 'Shunter' }).getAttribute('transform');
      const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

      beforeEach(() => void vi.useFakeTimers({ now: 0 }));
      afterEach(() => void vi.useRealTimers());

      it('moves the train along the track, facing where it goes, and stops at the end', () => {
        const start = performance.now();
        render(view({}, start));
        expect(at()).toBe('translate(84 72) rotate(90)');
        expect(document.querySelector('[data-train] [data-arrow]')).not.toBeNull();
        pass(1008);
        const x = Number(/translate\((\S+)/.exec(at()!)![1]);
        expect(x).toBeGreaterThan(107);
        expect(x).toBeLessThan(110);
        pass(5000);
        expect(at()).toBe('translate(120 72) rotate(90)');
      });

      it('counts the time since the state came in, also when drawn later', () => {
        const start = performance.now();
        pass(500);
        render(view({}, start));
        expect(at()).toBe('translate(96 72) rotate(90)');
      });

      it('goes as fast as test mode', () => {
        const start = performance.now();
        pass(100);
        render(view({ simulation: { speedUp: 5 } }, start));
        expect(at()).toBe('translate(96 72) rotate(90)');
      });
    });

    it.each([
      ['en', 'Shunter: throw this switch by hand'],
      ['nl', 'Shunter: zet deze wissel met de hand om'],
    ])('outlines the switch a train waits for in its colour (%s)', (language, name) => {
      vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
      const waiting = { ...stopped, place: null, manualSwitch: { x: 2, y: 1, position: 'turn' as const } };
      const { send } = drawing(undefined, railway({ trains: { t2: waiting } }));
      const mark = screen.getByRole('img', { name });
      expect(mark.getAttribute('data-hand-switch')).toBe('2,1');
      expect(mark.getAttribute('pointer-events')).toBe('none');
      expect(mark.getAttribute('stroke')).toBe(TRAIN_COLORS[1]);
      expect(Number(mark.getAttribute('stroke-width'))).toBeGreaterThan(4);
      expect(mark.querySelector('animate')).not.toBeNull();
      expect(send).not.toHaveBeenCalled();
    });

    it('outlines no switch when no train waits for one', () => {
      drawing(undefined, railway());
      expect(document.querySelector('[data-hand-switch]')).toBeNull();
    });

    it('marks the blocks of a lost train', () => {
      drawing(undefined, railway({
        trains: { t1: { ...stopped, run: 'paused', place: null, lost: { sensorId: 'n1' } } },
        reserved: { k1: 't1', k2: 't1' },
      }));
      // The test trains are Loco and Shunter.
      const marks = screen.getAllByRole('img', { name: 'Loco (lost)' });
      expect(marks.map((mark) => mark.getAttribute('transform'))).toEqual([
        'translate(72 72) rotate(0)', 'translate(120 72) rotate(0)',
      ]);
      expect(marks[0].querySelector('[data-arrow]')).toBeNull();
      const circle = marks[0].querySelector('circle')!;
      expect(circle.getAttribute('stroke')).toBe(TRAIN_COLORS[0]);
    });

    it('draws a lost mark unlike a moving train, with its name in sight', () => {
      drawing(undefined, railway({
        trains: {
          t1: { ...stopped, run: 'paused', place: null, lost: { sensorId: 'n1' } },
          t2: { ...stopped, run: 'plan', at: 'k2', place: { blockId: 'k1', x: 1, y: 1, toward: 6 } },
        },
        reserved: { k1: 't1', k2: 't2' },
      }));
      const lost = screen.getByRole('img', { name: 'Loco (lost)' });
      const moving = screen.getByRole('img', { name: 'Shunter' });
      expect([...lost.querySelectorAll('text')].map((text) => text.textContent)).toEqual(['?', 'Loco (lost)']);
      expect(lost.querySelector('circle')!.getAttribute('stroke-dasharray')).not.toBeNull();
      expect(moving.querySelector('text')).toBeNull();
      expect(moving.querySelector('circle')!.getAttribute('stroke-dasharray')).toBeNull();
    });

    it('shows no stop points and places nothing when not placing', () => {
      const { onPlaced } = placing(undefined, null);
      expect(document.querySelector('[data-stop-point]')).toBeNull();
      expect(onPlaced).not.toHaveBeenCalled();
    });

    it.each([
      ['en', 'Place Shunter here, direction: Left'],
      ['nl', 'Zet Shunter hier neer, richting: Links'],
    ])('places the train at the tapped stop point (%s)', (language, name) => {
      vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
      const { send, onPlaced } = placing();
      click(name);
      expect(send.mock.calls).toEqual([[{ type: 'placeTrain', trainId: 't2', blockId: 'k1', x: 1, y: 1, toward: 6 }]]);
      expect(onPlaced).toHaveBeenCalledTimes(1);
    });

    it('places on a tap on a cell with a single stop point, without recording the manual switch', () => {
      const { send, onPlaced } = placing();
      tap(2, 1);
      expect(send.mock.calls).toEqual([[{ type: 'placeTrain', trainId: 't2', blockId: 'k2', x: 2, y: 1, toward: 2 }]]);
      expect(onPlaced).toHaveBeenCalledTimes(1);
    });

    it('does nothing for a tap elsewhere, on a switch or on a cell with two stop points', () => {
      const { send, onPlaced } = placing();
      tap(1, 1);
      fireEvent.keyDown(cell(1, 1), { key: 'Enter' });
      expect(send).not.toHaveBeenCalled();
      expect(onPlaced).not.toHaveBeenCalled();
    });

    it('lets a tap through lamps and signals while placing', () => {
      const send = vi.fn();
      const current = state(undefined, {
        ...railway(),
        lights: [{ id: 'l1', name: 'Porch', on: false, follow: { kind: 'manual' }, ready: true }],
      });
      current.layout.lamps = [{ x: 1, y: 1, lightId: 'l1' }];
      render(<DriveTrack state={current} send={send} placing="t2" onPlaced={vi.fn()} receivedAt={0} />);
      const lamp = document.querySelector('[data-lamp="l1"]')!;
      expect(lamp.getAttribute('pointer-events')).toBe('none');
      fireEvent.click(lamp);
      expect(send).not.toHaveBeenCalled();
    });

    it('drops an open position question when placing starts', () => {
      const send = vi.fn();
      const current = state(undefined, { ...railway(), switchPositions: {} });
      const { rerender } = render(<DriveTrack state={current} send={send} receivedAt={0} />);
      tap(1, 1);
      expect(button('Now turn')).toBeTruthy();
      rerender(<DriveTrack state={current} send={send} placing="t2" onPlaced={vi.fn()} receivedAt={0} />);
      expect(screen.queryByRole('button', { name: 'Now turn' })).toBeNull();
    });

    it('places nothing while not connected', () => {
      const send = vi.fn();
      const onPlaced = vi.fn();
      render(
        <fieldset disabled>
          <DriveTrack state={state(undefined, railway())} send={send} placing="t2" onPlaced={onPlaced} receivedAt={0} />
        </fieldset>,
      );
      tap(2, 1);
      expect(send).not.toHaveBeenCalled();
      expect(onPlaced).not.toHaveBeenCalled();
    });
  });
});
