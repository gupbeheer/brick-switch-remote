import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../../../server/src/controller.ts';
import type { Cell } from '../../../server/src/layout/geometry.ts';
import { Drive } from '../pages/Drive.tsx';
import { DriveTrack } from './DriveTrack.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const linked: Cell = { x: 1, y: 1, kind: 'switch', rotation: 0, hand: 'right', switchId: 's1' };
const manual: Cell = { x: 2, y: 1, kind: 'manualSwitch', rotation: 0, hand: 'right', manualPosition: 'straight' };

const item = (id: string, name: string) => ({
  id, name, boxId: 'b', output: 'A' as const, power: 60, ms: 50, straightIsForward: true,
});

function state(cells: Cell[] = [linked, manual], changes: Partial<State> = {}): State {
  return {
    config: {
      boxes: [{ id: 'b', name: 'Box' }] as State['config']['boxes'],
      switches: [item('s1', 'Yard entry'), item('s2', 'Yard exit')],
      trains: [],
      hasPin: false,
    },
    layout: { version: 1, width: 24, height: 16, cells, blocks: [] },
    hubs: [],
    speeds: {},
    switchPositions: { s1: 'straight' },
    pairedBoxes: ['b'],
    busy: [],
    errors: [],
    ...changes,
  };
}

function drawing(cells?: Cell[], changes?: Partial<State>) {
  const send = vi.fn();
  return { ...render(<DriveTrack state={state(cells, changes)} send={send} />), send };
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
    ['en', 'Straight', 'Turn'],
    ['nl', 'Rechtdoor', 'Afbuigen'],
  ])('asks for the position when it is unknown (%s)', (language, straightName, turnName) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    const { send } = drawing(undefined, { switchPositions: {} });
    tap(1, 1);
    expect(send).not.toHaveBeenCalled();
    expect(button(straightName)).toBeTruthy();
    click(turnName);
    expect(send.mock.calls).toEqual([[{ type: 'throwSwitch', switchId: 's1', position: 'turn' }]]);
    expect(screen.queryByRole('button', { name: turnName })).toBeNull();
  });

  it('sends nothing when the choice is closed', () => {
    const { send } = drawing(undefined, { switchPositions: {} });
    tap(1, 1);
    click('Dismiss');
    expect(screen.queryByRole('button', { name: 'Turn' })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('outlines a switch with an unpaired box and asks to pair instead', () => {
    const { send } = drawing(undefined, { pairedBoxes: [] });
    expect(cell(1, 1).querySelector('[data-outline]')!.getAttribute('stroke')).toBe('#b00020');
    expect(cell(2, 1).querySelector('[data-outline]')).toBeNull();
    tap(1, 1);
    expect(screen.getByRole('alert').textContent).toBe('Pair the box first');
    expect(send).not.toHaveBeenCalled();
  });

  it('drops "Pair the box first" once the box is paired', () => {
    const { send, rerender } = drawing(undefined, { pairedBoxes: [] });
    tap(1, 1);
    rerender(<DriveTrack state={state()} send={send} />);
    expect(screen.queryByRole('alert')).toBeNull();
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
    expect(screen.queryByRole('button', { name: 'Turn' })).toBeNull();
  });

  it('records a manual switch, labelled as by hand', () => {
    const { send } = drawing(undefined, { pairedBoxes: [] });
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
        <DriveTrack state={state()} send={send} />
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
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => areaWidth);
    drawing();
    expect(width()).toBe(600);
    areaWidth = 320;
    act(() => resize());
    expect(width()).toBe(320);
  });

  it('leaves a switch card on the Drive page only for switches that are not in the drawing', () => {
    const view = render(<Drive state={state()} send={vi.fn()} stops={0} />);
    expect(screen.queryByRole('group', { name: 'Yard entry' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Yard exit' })).toBeTruthy();
    view.rerender(<Drive state={state([linked, { ...linked, x: 3, switchId: 's2' }])} send={vi.fn()} stops={0} />);
    expect(screen.queryByRole('group', { name: 'Yard exit' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Switches' })).toBeNull();
  });
});
