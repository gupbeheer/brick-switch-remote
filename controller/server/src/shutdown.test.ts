import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShutdown } from './shutdown.ts';

beforeEach(() => void vi.useFakeTimers());

afterEach(() => void vi.useRealTimers());

function setup(stopAll: () => Promise<void> = async () => {}, lightsOff: () => Promise<void> = async () => {}) {
  const steps: string[] = [];
  const shutdown = createShutdown({
    controller: {
      stopAll: (reason?: string) => {
        steps.push(`stopAll ${reason}`);
        return stopAll();
      },
      lightsOff: () => {
        steps.push('lightsOff');
        return lightsOff();
      },
      close: async () => void steps.push('close controller'),
    },
    server: { close: async () => void steps.push('close server') },
    exit: (code) => void steps.push(`exit ${code}`),
  });
  return { steps, shutdown };
}

describe('shutdown', () => {
  it.each([0, 1])('stops everything, leaves the stop on the air and exits %i', async (code) => {
    const { steps, shutdown } = setup();
    void shutdown(code);
    // Both at once, so no command gets in after the stop.
    expect(steps).toEqual(['stopAll shutdown', 'close server']);
    await vi.advanceTimersByTimeAsync(499);
    expect(steps).toEqual(['stopAll shutdown', 'close server', 'lightsOff']);
    await vi.advanceTimersByTimeAsync(1);
    expect(steps.slice(3)).toEqual(['close controller', `exit ${code}`]);
  });

  it('runs once', async () => {
    const { steps, shutdown } = setup();
    void shutdown(0);
    void shutdown(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(steps).toEqual(['stopAll shutdown', 'close server', 'lightsOff', 'close controller', 'exit 0']);
  });

  it('exits after 5 s when a stop never ends', async () => {
    const { steps, shutdown } = setup(() => new Promise<void>(() => {}));
    void shutdown(0);
    await vi.advanceTimersByTimeAsync(4999);
    expect(steps).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(steps.at(-1)).toBe('exit 1');
  });

  it('turns lights off after stop all', async () => {
    let stopped = () => {};
    const { steps, shutdown } = setup(() => new Promise<void>((resolve) => (stopped = resolve)));
    void shutdown(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(steps).not.toContain('lightsOff');
    stopped();
    await vi.advanceTimersByTimeAsync(500);
    expect(steps.filter((step) => step !== 'close server')).toEqual(['stopAll shutdown', 'lightsOff', 'close controller', 'exit 0']);
  });

  it('still exits when the lights fail', async () => {
    const { steps, shutdown } = setup(undefined, () => Promise.reject(new Error('radio gone')));
    await expect(shutdown(1)).rejects.toThrow('radio gone');
    expect(steps.at(-1)).toBe('exit 1');
  });

  it('still exits when the stop fails', async () => {
    const { steps, shutdown } = setup(() => Promise.reject(new Error('radio gone')));
    await expect(shutdown(1)).rejects.toThrow('radio gone');
    expect(steps.at(-1)).toBe('exit 1');
  });
});
