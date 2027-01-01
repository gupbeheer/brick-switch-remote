import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIMULATED_INFO } from '../../server/src/drivers/simulated/info.ts';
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

/** Chooses a page in the menu. */
function goTo(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Menu' })).getByRole('button', { name }));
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
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Emergency stop' }));
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    expect(MockSocket.last.sent).toEqual([{ type: 'stopAll' }, { type: 'stopAll' }]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows an error of the server in Dutch when the browser is', () => {
    const language = vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    render(<App />);
    act(() => MockSocket.last.onmessage!({ data: JSON.stringify({ type: 'authRequired' }) }));
    act(() => MockSocket.last.onmessage!({ data: JSON.stringify({ type: 'error', message: 'wrong PIN' }) }));
    expect(screen.getByText('Fout: verkeerde pincode')).toBeTruthy();
    language.mockRestore();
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

    goTo('Settings');
    click('Rows under Layout');
    click('Drawing');
    fireEvent.click(grid()!.querySelector('[data-cell="0,0"]')!);
    goTo('Settings');
    expect(confirm).not.toHaveBeenCalled();
    goTo('Drive');
    expect(placed()).not.toBeNull();
    goTo('Drive');
    expect(grid()).toBeNull();
    goTo('Settings');
    click('Rows under Layout');
    click('Drawing');
    expect(placed()).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});

describe('App from a train to its plan', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', MockSocket);
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens the train in Settings at its plan, and Settings itself at the top', () => {
    const train = (id: string, name: string) => ({
      id, name, deviceId: 'd1', settings: {}, classSpeeds: { fast: 80, normal: 60, slow: 40, crawl: 25 }, timings: [], timingsStale: false,
    });
    const state = {
      config: {
        version: 5, devices: [{ id: 'd1', name: 'Hub', driver: 'simulated', settings: {} }], drivers: {}, switches: [],
        trains: [train('t1', 'Red'), train('t2', 'Blue')], lights: [], sensors: [], signals: [],
        plans: [{ trainId: 't2', steps: [{ kind: 'wait', seconds: 5 }], repeat: false }], engine: { marginMs: 2000 }, hasPin: false,
      },
      layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [], sensors: [] },
      drivers: [SIMULATED_INFO], devices: { d1: { ready: true, status: 'online' } }, found: {}, secretsSet: {}, speeds: {},
      switchPositions: {}, lights: [], signals: [], busy: [], sensorHits: {}, engine: { trains: {}, reserved: {} }, errors: [],
      simulation: null,
    };
    render(<App />);
    act(() => MockSocket.last.onmessage!({ data: JSON.stringify({ type: 'state', state }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan for Blue' }));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Blue');
    const plan = screen.getByRole('form', { name: 'Plan for Blue' });
    expect(document.activeElement!.contains(plan)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    // The tree is unfolded to the train.
    expect(document.querySelector('.tree [aria-current="page"]')!.textContent).toBe('Blue');

    goTo('Drive');
    goTo('Settings');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Hardware');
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

  const receive = (simulation: unknown, errors: string[] = []) => {
    const state = {
      config: {
        version: 5, devices: [], drivers: {}, switches: [], trains: [], lights: [], sensors: [], signals: [],
        plans: [], engine: { marginMs: 2000 }, hasPin: false,
      },
      layout: { version: 0, width: 8, height: 6, cells: [], blocks: [], lamps: [], signals: [], sensors: [] },
      drivers: [], devices: {}, found: {}, secretsSet: {}, speeds: {}, switchPositions: {}, lights: [], signals: [],
      busy: [], sensorHits: {}, engine: { trains: {}, reserved: {} }, errors, simulation,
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
    goTo('Settings');
    expect(banner()).not.toBeNull();
  });

  it('keeps only the menu, the title and the emergency stop in the header, which stays on the screen', () => {
    render(<App />);
    receive({ speedUp: 1 });
    const header = within(screen.getByRole('banner'));
    expect(header.getByRole('heading', { name: 'Seinhuis TMS' })).toBeTruthy();
    expect(header.getAllByRole('button').map((item) => item.getAttribute('aria-label') ?? item.textContent)).toEqual(['Menu', 'Emergency stop']);
    expect(header.queryByRole('status')).toBeNull();
    expect(banner()).not.toBeNull();
  });

  it('shows messages in the header, so that they are seen halfway down a page', () => {
    vi.useFakeTimers();
    render(<App />);
    receive(null, ['Hub lost']);
    const header = within(screen.getByRole('banner'));
    const texts = () => header.queryAllByRole('alert').map((item) => item.querySelector('span')!.textContent);
    expect(texts()).toEqual(['Hub lost']);
    fireEvent.click(header.getByRole('button', { name: 'Dismiss' }));
    expect(MockSocket.last.sent).toEqual([{ type: 'dismissError', index: 0 }]);

    act(() => MockSocket.last.onclose!());
    expect(texts()).toEqual(['Connection lost. Reconnecting…', 'Hub lost']);
    fireEvent.click(header.getByRole('button', { name: 'Emergency stop' }));
    expect(texts()[0]).toBe('Not connected: the emergency stop cannot be sent.');
    expect(within(document.querySelector('main')!).queryByRole('alert')).toBeNull();
    // It connects again after a while.
    act(() => vi.advanceTimersByTime(2000));
    receive(null);
    expect(texts()).toEqual([]);
    vi.useRealTimers();
  });

  it.each([['en', 'The server has stopped.'], ['nl', 'De server is gestopt.']])('says that the server stopped (%s)', (language, text) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    render(<App />);
    receive(null, ['shutdown']);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText('shutdown')).toBeNull();
  });

  it('has no Dismiss without a connection: only the server can drop its messages', () => {
    render(<App />);
    receive(null, ['Hub lost']);
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
    act(() => MockSocket.last.onclose!());
    expect(screen.getByText('Hub lost')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it('opens and closes the menu, with the current page pressed', () => {
    render(<App />);
    receive(null);
    const toggle = screen.getByRole('button', { name: 'Menu' });
    const menu = () => screen.queryByRole('navigation', { name: 'Menu' });
    expect(menu()).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(menu()!).getAllByRole('button').map((item) => [item.textContent, item.getAttribute('aria-pressed')])).toEqual([
      ['Drive', 'true'], ['Settings', 'false'],
    ]);
    fireEvent.click(toggle);
    expect(menu()).toBeNull();

    fireEvent.click(toggle);
    fireEvent.keyDown(within(menu()!).getByRole('button', { name: 'Drive' }), { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(toggle);

    fireEvent.click(toggle);
    fireEvent.pointerDown(document.querySelector('main')!);
    expect(menu()).toBeNull();

    goTo('Settings');
    expect(menu()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Hardware' })).toBeTruthy();
  });

  it('says it in Dutch', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    render(<App />);
    receive({ speedUp: 1 });
    expect(screen.getByText('Testmodus: er wordt geen hardware gebruikt')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Versnelling' })).toBeTruthy();
  });
});
