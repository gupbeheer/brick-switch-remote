import { describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../../engine/positions.ts';
import type { SensorPass } from '../../engine/sensors.ts';
import { SensorSimulation } from './simulation.ts';

const pass = (sensorId: string, at: number): SensorPass => ({ sensorId, blockId: 'b1', step: 0, at });

const make = () => {
  const clock = new FakeClock();
  const hit = vi.fn<(sensorId: string) => void>();
  return { clock, hit, simulation: new SensorSimulation(clock, hit) };
};

describe('SensorSimulation', () => {
  it('with +20% the hits come 20% late', () => {
    const { clock, hit, simulation } = make();
    simulation.setError('t1', 20);
    simulation.departed('t1', [pass('s1', 1000), pass('s2', 2000)]);
    clock.advance(1199);
    expect(hit).not.toHaveBeenCalled();
    clock.advance(1);
    expect(hit.mock.calls).toEqual([['s1']]);
    clock.advance(1200);
    expect(hit.mock.calls).toEqual([['s1'], ['s2']]);
    expect(simulation.errorOf('t2')).toBe(0);
  });

  it('sends nothing more once the leg has ended', () => {
    const { clock, hit, simulation } = make();
    simulation.setError('t1', 20);
    simulation.departed('t1', [pass('s1', 1000), pass('s2', 2000)]);
    clock.advance(1500);
    simulation.ended('t1');
    clock.advance(5000);
    expect(hit.mock.calls).toEqual([['s1']]);
  });

  it('forgets the previous leg on a new departure, only for that train', () => {
    const { clock, hit, simulation } = make();
    simulation.departed('t1', [pass('s1', 1000)]);
    simulation.departed('t2', [pass('s2', 1000)]);
    simulation.departed('t1', [pass('s3', 500)]);
    clock.advance(5000);
    expect(hit.mock.calls).toEqual([['s3'], ['s2']]);
  });

  it('a changed list drops removed sensors and adds new ones, without firing one twice', () => {
    const { clock, hit, simulation } = make();
    simulation.setError('t1', 20);
    simulation.departed('t1', [pass('s1', 1000), pass('s2', 2000)]);
    clock.advance(1500);
    expect(hit.mock.calls).toEqual([['s1']]);
    // s1 stays (fired), s2 is gone, s3 is new at 3000 (3600 true), s4 at 1000 is already past.
    simulation.passesChanged('t1', [pass('s1', 1000), pass('s4', 1000), pass('s3', 3000)]);
    clock.advance(5000);
    expect(hit.mock.calls).toEqual([['s1'], ['s3']]);
  });

  it('a pass that moved fires at its new time only', () => {
    const { clock, hit, simulation } = make();
    simulation.departed('t1', [pass('s1', 1000)]);
    clock.advance(500);
    simulation.passesChanged('t1', [pass('s1', 2000)]);
    clock.advance(1000);
    expect(hit).not.toHaveBeenCalled();
    clock.advance(500);
    expect(hit.mock.calls).toEqual([['s1']]);
    simulation.passesChanged('t2', [pass('s1', 2000)]);
    clock.advance(5000);
    expect(hit.mock.calls).toEqual([['s1']]);
  });

  it('an accepted ratio divides the error out: the true speed stays', () => {
    const { clock, hit, simulation } = make();
    simulation.setError('t1', 20);
    simulation.scale('t1', 1.2);
    expect(simulation.factorOf('t1')).toBeCloseTo(1, 10);
    expect(simulation.errorOf('t1')).toBeCloseTo(0, 10);
    simulation.departed('t1', [pass('s1', 1200)]);
    clock.advance(1199);
    expect(hit).not.toHaveBeenCalled();
    clock.advance(1);
    expect(hit.mock.calls).toEqual([['s1']]);
    // A new error sets the factor afresh.
    simulation.setError('t1', 10);
    expect(simulation.factorOf('t1')).toBe(1.1);
    simulation.scale('t1', 0);
    simulation.scale('t1', Number.NaN);
    expect(simulation.factorOf('t1')).toBe(1.1);
  });
});
