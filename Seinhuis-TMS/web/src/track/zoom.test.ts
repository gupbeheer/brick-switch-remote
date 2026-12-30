import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitScale, loadZoom, saveZoom, zoomIn, zoomOut, pinnedHeight } from './zoom.ts';

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  } as Storage;
}

describe('zoom steps', () => {
  it('goes to the next step, and stays at the ends', () => {
    expect(zoomIn(1, 0.3)).toBe(1.5);
    expect(zoomIn(2, 0.3)).toBe(2);
    expect(zoomOut(0.5, 0.3)).toBe(0.5);
    expect(zoomOut(1, 0.3)).toBe(0.75);
  });

  it('steps from the fit scale', () => {
    expect(zoomIn('fit', 0.6)).toBe(0.75);
    expect(zoomOut('fit', 0.6)).toBe(0.5);
  });

  it('never zooms against the button past the ends', () => {
    expect(zoomIn('fit', 2.2)).toBe(2.2);
    expect(zoomOut('fit', 2.2)).toBe(2);
    expect(zoomOut('fit', 0.3)).toBe(0.3);
    expect(zoomIn('fit', 0.3)).toBe(0.5);
  });

  it('fits the columns in the available width', () => {
    expect(fitScale(20, 480)).toBe(0.5);
  });
});

describe('remembered zoom', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('is 100 % when nothing is stored', () => {
    expect(loadZoom()).toBe(1);
  });

  it.each(['fit', 0.75] as const)('keeps %s', (zoom) => {
    saveZoom(zoom);
    expect(loadZoom()).toBe(zoom);
  });

  it.each(['abc', '', '3'])('reads an unknown value "%s" as 100 %%', (value) => {
    localStorage.setItem('seinhuis-tms.zoom', value);
    expect(loadZoom()).toBe(1);
  });

  it('does without a storage that refuses', () => {
    const refuse = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    expect(() => saveZoom('fit')).not.toThrow();
    expect(loadZoom()).toBe(1);
  });
});

describe('pinnedHeight', () => {
  it('is half the window, less when the header leaves little room, and null when there is too little', () => {
    expect(pinnedHeight(1000, 150)).toBe(500);
    // A phone: 516 px below the header, of which the page keeps 40 %.
    expect(pinnedHeight(812, 296)).toBe(309);
    expect(pinnedHeight(375, 150)).toBeNull();
  });
});
