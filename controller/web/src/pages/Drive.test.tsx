import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../../../server/src/controller.ts';
import { DRIVER_INFOS } from '../../../server/src/drivers/index.ts';
import type { LightConfig, SignalConfig } from '../../../server/src/drivers/types.ts';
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
      version: 4, drivers: {}, plans: [], engine: { marginMs: 2000 }, devices: [box], trains: [], switches: [points], lights, signals, hasPin: false,
    },
    layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [] },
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
    engine: { trains: {}, reserved: {} },
    errors: [],
  };
}

function drive(shown: State) {
  const send = vi.fn();
  render(<Drive state={shown} send={send} stops={0} />);
  return send;
}

const row = (name: string) => within(screen.getByRole('group', { name }));

beforeEach(() => void vi.spyOn(navigator, 'language', 'get').mockReturnValue('en'));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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

  it('only shows the aspect of an auto signal', () => {
    drive(state([], [signal({ mode: 'auto' })]));
    expect(row('S1').getByText('Aspect: Stop')).toBeTruthy();
    expect(row('S1').queryByRole('button')).toBeNull();
  });
});
