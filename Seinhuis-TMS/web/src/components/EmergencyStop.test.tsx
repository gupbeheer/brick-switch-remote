import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmergencyStop } from './EmergencyStop.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const space = { key: ' ', code: 'Space' };

describe('EmergencyStop', () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  function setup() {
    const send = vi.fn();
    render(<EmergencyStop send={send} />);
    return send;
  }

  function add(tag: 'input' | 'textarea' | 'button', type?: string) {
    const element = document.createElement(tag);
    if (type) element.setAttribute('type', type);
    document.body.append(element);
    element.focus();
    return element;
  }

  it('stops everything on click', () => {
    const send = setup();
    fireEvent.click(screen.getByRole('button'));
    expect(send.mock.calls).toEqual([[{ type: 'stopAll' }]]);
  });

  it('stops everything once on the space bar, also while it repeats', () => {
    const send = setup();
    fireEvent.keyDown(document.body, space);
    fireEvent.keyDown(document.body, { ...space, repeat: true });
    expect(send.mock.calls).toEqual([[{ type: 'stopAll' }]]);
  });

  it.each(['input', 'textarea'] as const)('leaves the space bar alone in a %s', (tag) => {
    const send = setup();
    const notPrevented = fireEvent.keyDown(add(tag), space);
    expect(send).not.toHaveBeenCalled();
    expect(notPrevented).toBe(true);
  });

  it('stops while a speed slider has the focus', () => {
    const send = setup();
    fireEvent.keyDown(add('input', 'range'), space);
    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps the space bar from also pressing the focused button', () => {
    setup();
    const button = add('button');
    expect(fireEvent.keyDown(button, space)).toBe(false);
    expect(fireEvent.keyUp(button, space)).toBe(false);
  });
});
