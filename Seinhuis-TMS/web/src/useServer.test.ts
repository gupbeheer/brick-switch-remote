import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useServer } from './useServer.ts';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class MockSocket {
  static OPEN = 1;
  static all: MockSocket[] = [];
  url: string;
  readyState = 0;
  sent: unknown[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockSocket.all.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  receive(message: unknown): void {
    this.readyState = 1;
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const state = { speeds: { one: 30 } };
const socket = () => MockSocket.all.at(-1)!;
const speed = (percent: number, trainId = 'one') => ({ type: 'setSpeed' as const, trainId, percent });
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('useServer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockSocket.all = [];
    const stored = new Map<string, string>();
    vi.stubGlobal('WebSocket', MockSocket);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function open() {
    const hook = renderHook(() => useServer());
    act(() => socket().receive({ type: 'state', state }));
    return hook;
  }

  it('connects to /ws on the host of the page', () => {
    renderHook(() => useServer());
    expect(socket().url).toBe(`ws://${location.host}/ws`);
  });

  it('keeps the last state and reports closed, then reconnects after 2 s', () => {
    const { result } = open();
    expect(result.current.status).toBe('open');
    const { receivedAt } = result.current;
    expect(receivedAt).toBe(performance.now());
    act(() => socket().close());
    expect(result.current.status).toBe('closed');
    expect(result.current.state).toEqual(state);
    wait(1999);
    expect(result.current.receivedAt).toBe(receivedAt);
    expect(MockSocket.all).toHaveLength(1);
    wait(1);
    expect(MockSocket.all).toHaveLength(2);
    expect(result.current.status).toBe('closed');
  });

  it('stops reconnecting when unmounted', () => {
    const { unmount } = open();
    unmount();
    wait(10_000);
    expect(MockSocket.all).toHaveLength(1);
  });

  it('gives up a connection after 15 s without a message and reconnects', () => {
    const { result } = open();
    const dead = socket();
    // A dead connection does not report that it has closed.
    dead.close = vi.fn();
    wait(14_999);
    expect(result.current.status).toBe('open');
    wait(1);
    expect(result.current.status).toBe('closed');
    expect(dead.close).toHaveBeenCalledOnce();
    wait(2000);
    expect(MockSocket.all).toHaveLength(2);
    // What still comes in on the old one is ignored.
    act(() => dead.receive({ type: 'state', state }));
    expect(result.current.status).toBe('closed');
  });

  it('keeps a connection with a heartbeat, which is not an error', () => {
    const { result } = open();
    for (let i = 0; i < 5; i++) {
      wait(5000);
      act(() => socket().receive({ type: 'heartbeat' }));
    }
    expect(result.current.status).toBe('open');
    expect(result.current.error).toBeNull();
    expect(MockSocket.all).toHaveLength(1);
  });

  it('gives up a connection that never answers', () => {
    const { result } = renderHook(() => useServer());
    wait(15_000);
    expect(result.current.status).toBe('closed');
    wait(2000);
    expect(MockSocket.all).toHaveLength(2);
  });

  it('reports an error from the server', () => {
    const { result } = open();
    act(() => socket().receive({ type: 'error', message: 'box still has switches' }));
    expect(result.current.error).toBe('box still has switches');
    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });

  it('sends at most 10 speeds per second per train, ending with the last one', () => {
    const { result } = open();
    act(() => {
      result.current.send(speed(10));
      result.current.send(speed(20));
      result.current.send(speed(30));
      result.current.send(speed(40, 'two'));
    });
    expect(socket().sent).toEqual([speed(10), speed(40, 'two')]);
    wait(100);
    expect(socket().sent).toEqual([speed(10), speed(40, 'two'), speed(30)]);
  });

  it.each([{ type: 'stopAll' as const }, speed(0)])('never sends a waiting speed after %o', (stop) => {
    const { result } = open();
    act(() => {
      result.current.send(speed(10));
      result.current.send(speed(50));
      result.current.send(stop);
    });
    wait(1000);
    expect(socket().sent).toEqual([speed(10), stop]);
  });

  it('drops what cannot be sent instead of sending it after reconnecting', () => {
    const { result } = open();
    act(() => {
      result.current.send(speed(10));
      result.current.send(speed(50));
      socket().close();
      result.current.send(speed(60));
    });
    wait(2000);
    act(() => socket().receive({ type: 'state', state }));
    wait(1000);
    expect(socket().sent).toEqual([]);
  });

  it('forgets the PIN and sends nothing by itself when the PIN was changed', () => {
    const { result } = renderHook(() => useServer());
    act(() => socket().receive({ type: 'authRequired' }));
    act(() => result.current.send({ type: 'auth', pin: '1234' }));
    act(() => socket().receive({ type: 'state', state }));
    act(() => {
      result.current.send(speed(40));
      result.current.send(speed(60));
    });
    const sent = socket().sent.length;

    act(() => socket().receive({ type: 'authRequired', pinChanged: true }));
    expect(result.current.status).toBe('authRequired');
    expect(result.current.pinChanged).toBe(true);
    wait(1000);
    expect(socket().sent).toHaveLength(sent);

    act(() => socket().close());
    wait(2000);
    act(() => socket().receive({ type: 'authRequired' }));
    expect(socket().sent).toEqual([]);
    expect(result.current.pinChanged).toBe(true);

    act(() => result.current.send({ type: 'auth', pin: '5678' }));
    act(() => socket().receive({ type: 'state', state }));
    expect(result.current.pinChanged).toBe(false);
  });

  it('remembers an accepted PIN and forgets a refused one', () => {
    const { result } = renderHook(() => useServer());
    act(() => socket().receive({ type: 'authRequired' }));
    expect(result.current.status).toBe('authRequired');
    act(() => result.current.send({ type: 'auth', pin: '1234' }));
    act(() => socket().receive({ type: 'state', state }));

    act(() => socket().close());
    wait(2000);
    act(() => socket().receive({ type: 'authRequired' }));
    expect(socket().sent).toEqual([{ type: 'auth', pin: '1234' }]);
    act(() => socket().receive({ type: 'error', message: 'wrong PIN' }));
    expect(result.current.status).toBe('authRequired');

    act(() => socket().close());
    wait(2000);
    act(() => socket().receive({ type: 'authRequired' }));
    expect(socket().sent).toEqual([]);
  });
});
