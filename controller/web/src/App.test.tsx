import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';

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
});
