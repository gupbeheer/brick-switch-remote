import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { forgetDraft } from './pages/TrackEditor.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class MockSocket {
  static OPEN = 1;
  static last: MockSocket;
  readyState = 1;
  sent: unknown[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor() {
    MockSocket.last = this;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {}
}

describe('App on the PIN screen', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', MockSocket);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('has an emergency stop, on the button and the space bar, without a warning', () => {
    render(<App />);
    act(() => MockSocket.last.onmessage!({ data: JSON.stringify({ type: 'authRequired' }) }));
    expect(screen.getByLabelText('PIN')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Emergency stop' }));
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    expect(MockSocket.last.sent).toEqual([{ type: 'stopAll' }, { type: 'stopAll' }]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that the PIN was changed', () => {
    render(<App />);
    act(() => MockSocket.last.onmessage!({ data: JSON.stringify({ type: 'authRequired' }) }));
    expect(screen.queryByText('The PIN was changed. Enter the new PIN.')).toBeNull();
    act(() => MockSocket.last.onmessage!({ data: JSON.stringify({ type: 'authRequired', pinChanged: true }) }));
    expect(screen.getByText('The PIN was changed. Enter the new PIN.')).toBeTruthy();
  });
});

describe('App with unsaved track changes', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', MockSocket);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });

  afterEach(() => {
    cleanup();
    forgetDraft();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('asks before the Drive page replaces the editor', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const state = {
      config: {
        version: 5, devices: [], drivers: {}, switches: [], trains: [], lights: [], sensors: [], signals: [],
        plans: [], engine: { marginMs: 2000 }, hasPin: false,
      },
      layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [], sensors: [] },
      drivers: [], devices: {}, found: {}, secretsSet: {}, speeds: {}, switchPositions: {}, lights: [], signals: [], busy: [], sensorHits: {}, errors: [],
      simulation: null,
    };
    render(<App />);
    act(() => MockSocket.last.onmessage!({ data: JSON.stringify({ type: 'state', state }) }));
    const click = (name: string) => fireEvent.click(screen.getAllByRole('button', { name })[0]!);
    const grid = () => screen.queryByRole('group', { name: 'Track drawing' });
    const placed = () => grid()!.querySelector('[data-cell="0,0"] [data-path]');

    click('Settings');
    click('Rows under Layout');
    click('Drawing');
    fireEvent.click(grid()!.querySelector('[data-cell="0,0"]')!);
    click('Settings');
    expect(confirm).not.toHaveBeenCalled();
    click('Drive');
    expect(placed()).not.toBeNull();
    click('Drive');
    expect(grid()).toBeNull();
    click('Settings');
    click('Rows under Layout');
    click('Drawing');
    expect(placed()).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});

describe('App in test mode', () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    vi.stubGlobal('WebSocket', MockSocket);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null, setItem: () => {}, removeItem: () => {},
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const receive = (simulation: unknown) => {
    const state = {
      config: {
        version: 5, devices: [], drivers: {}, switches: [], trains: [], lights: [], sensors: [], signals: [],
        plans: [], engine: { marginMs: 2000 }, hasPin: false,
      },
      layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [], sensors: [] },
      drivers: [], devices: {}, found: {}, secretsSet: {}, speeds: {}, switchPositions: {}, lights: [], signals: [],
      busy: [], sensorHits: {}, engine: { trains: {}, reserved: {} }, errors: [], simulation,
    };
    act(() => MockSocket.last.onmessage!({ data: JSON.stringify({ type: 'state', state }) }));
  };
  const banner = () => screen.queryByText('Test mode: no hardware is used');
  const speedUps = () => within(screen.getByRole('group', { name: 'Speed-up' })).getAllByRole('button');

  it('has no banner on real hardware', () => {
    render(<App />);
    receive(null);
    expect(banner()).toBeNull();
    expect(screen.queryByRole('group', { name: 'Speed-up' })).toBeNull();
  });

  it('shows the banner on every page, with the current speed-up pressed', () => {
    render(<App />);
    receive({ speedUp: 2 });
    expect(banner()).not.toBeNull();
    expect(speedUps().map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
      ['1×', 'false'], ['2×', 'true'], ['5×', 'false'], ['10×', 'false'],
    ]);
    fireEvent.click(speedUps()[3]!);
    expect(MockSocket.last.sent).toEqual([{ type: 'setSpeedUp', factor: 10 }]);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(banner()).not.toBeNull();
  });

  it('says it in Dutch', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    render(<App />);
    receive({ speedUp: 1 });
    expect(screen.getByText('Testmodus: er wordt geen hardware gebruikt')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Versnelling' })).toBeTruthy();
  });
});
