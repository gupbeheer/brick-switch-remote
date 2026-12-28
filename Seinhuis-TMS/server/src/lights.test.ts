import { describe, expect, it } from 'vitest';
import type { Follow, SignalConfig } from './drivers/types.ts';
import { ASPECTS, aspectLights, followWanted, nextAspect, signalAspect, type World } from './lights.ts';

const world = (
  positions: World['positions'] = {},
  speeds: World['speeds'] = {},
  reserved: World['reserved'] = {},
): World => ({ positions, speeds, reserved });
const signal = (over: Partial<SignalConfig> = {}): SignalConfig => ({
  id: 's1',
  name: 'Signal 1',
  lights: { stop: 'r', go: 'g' },
  mode: 'auto',
  rules: [],
  ...over,
});

describe('followWanted', () => {
  it('follows a switch position, off while unknown', () => {
    const follow: Follow = { kind: 'switch', switchId: 'w1', onWhen: 'turn' };
    expect(followWanted(follow, world({ w1: 'turn' }))).toBe(true);
    expect(followWanted(follow, world({ w1: 'straight' }))).toBe(false);
    expect(followWanted(follow, world({ w1: null }))).toBe(false);
    expect(followWanted(follow, world())).toBe(false);
  });

  it('follows a moving train', () => {
    const follow: Follow = { kind: 'train', trainId: 't1', onWhen: 'moving' };
    expect(followWanted(follow, world({}, { t1: -20 }))).toBe(true);
    expect(followWanted(follow, world({}, { t1: 0 }))).toBe(false);
    expect(followWanted(follow, world())).toBe(false);
  });

  it('follows a stopped train', () => {
    const follow: Follow = { kind: 'train', trainId: 't1', onWhen: 'stopped' };
    expect(followWanted(follow, world({}, { t1: -20 }))).toBe(false);
    expect(followWanted(follow, world({}, { t1: 0 }))).toBe(true);
    expect(followWanted(follow, world())).toBe(true);
  });

  it('wants nothing for a manual light', () => {
    expect(followWanted({ kind: 'manual' }, world())).toBeNull();
  });
});

describe('signalAspect', () => {
  const ruled = signal({
    rules: [
      {
        aspect: 'go',
        when: [
          { kind: 'switch', switchId: 'w1', position: 'straight' },
          { kind: 'train', trainId: 't1', state: 'stopped' },
        ],
      },
      { aspect: 'caution', when: [{ kind: 'switch', switchId: 'w1', position: 'turn' }] },
    ],
  });

  it('applies a rule only when all its conditions hold, else stop', () => {
    expect(signalAspect(ruled, world({ w1: 'straight' }, { t1: 0 }))).toBe('go');
    expect(signalAspect(ruled, world({ w1: 'straight' }, { t1: 30 }))).toBe('stop');
    expect(signalAspect(ruled, world({ w1: 'turn' }, { t1: 0 }))).toBe('caution');
    expect(signalAspect(ruled, world({ w1: null }, { t1: 0 }))).toBe('stop');
  });

  it('takes the first matching rule', () => {
    const both = signal({
      rules: [
        { aspect: 'caution', when: [{ kind: 'train', trainId: 't1', state: 'moving' }] },
        { aspect: 'go', when: [{ kind: 'train', trainId: 't1', state: 'moving' }] },
      ],
    });
    expect(signalAspect(both, world({}, { t1: 10 }))).toBe('caution');
  });

  it('follows whether a block is reserved', () => {
    const block = (state: 'reserved' | 'free') =>
      signal({ rules: [{ aspect: 'go', when: [{ kind: 'block', blockId: 'b1', state }] }] });
    const taken = world({}, {}, { b1: 't1' });
    expect(signalAspect(block('reserved'), taken)).toBe('go');
    expect(signalAspect(block('reserved'), world({}, {}, { b2: 't1' }))).toBe('stop');
    expect(signalAspect(block('free'), taken)).toBe('stop');
    expect(signalAspect(block('free'), world())).toBe('go');
  });

  it('shows stop without rules', () => {
    expect(signalAspect(signal(), world())).toBe('stop');
  });

  it('always matches a rule without conditions', () => {
    expect(signalAspect(signal({ rules: [{ aspect: 'go', when: [] }] }), world())).toBe('go');
  });
});

describe('aspectLights', () => {
  it('lights only the light of the aspect', () => {
    expect(aspectLights(signal(), 'go')).toEqual({ r: false, g: true });
  });

  it('turns everything off for an aspect without a light', () => {
    expect(aspectLights(signal(), 'caution')).toEqual({ r: false, g: false });
  });
});

describe('nextAspect', () => {
  it('lists the aspects in stepping order', () => {
    expect(ASPECTS).toEqual(['stop', 'go', 'caution']);
  });

  it('steps between stop and go', () => {
    expect(nextAspect(signal(), 'stop')).toBe('go');
    expect(nextAspect(signal(), 'go')).toBe('stop');
  });

  it('steps through three aspects', () => {
    const three = signal({ lights: { stop: 'r', go: 'g', caution: 'y' } });
    expect(nextAspect(three, 'stop')).toBe('go');
    expect(nextAspect(three, 'go')).toBe('caution');
    expect(nextAspect(three, 'caution')).toBe('stop');
  });

  it('offers go with only a stop light, and stop with only a go light', () => {
    for (const lights of [{ stop: 'r' }, { go: 'g' }]) {
      expect(nextAspect(signal({ lights }), 'stop')).toBe('go');
      expect(nextAspect(signal({ lights }), 'go')).toBe('stop');
    }
  });
});
