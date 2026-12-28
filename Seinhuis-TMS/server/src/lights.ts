import type { Position } from './controller.ts';
import type { Aspect, Condition, Follow, SignalConfig } from './drivers/types.ts';

/** The order in which a manual signal steps through its aspects. */
export const ASPECTS: readonly Aspect[] = ['stop', 'go', 'caution'];

/** What the rules look at: switch positions and train speeds by id, and the train holding each reserved block. */
export interface World {
  positions: Record<string, Position | null>;
  speeds: Record<string, number>;
  reserved: Record<string, string>;
}

/** An unknown position matches nothing; a train without a speed stands still. */
function holds(condition: Condition, world: World): boolean {
  if (condition.kind === 'switch') return world.positions[condition.switchId] === condition.position;
  if (condition.kind === 'block') return (world.reserved[condition.blockId] !== undefined) === (condition.state === 'reserved');
  const moving = (world.speeds[condition.trainId] ?? 0) !== 0;
  return moving === (condition.state === 'moving');
}

/** Whether a following light should be on; null for a manual light. */
export function followWanted(follow: Follow, world: World): boolean | null {
  switch (follow.kind) {
    case 'manual':
      return null;
    case 'switch':
      return holds({ kind: 'switch', switchId: follow.switchId, position: follow.onWhen }, world);
    case 'train':
      return holds({ kind: 'train', trainId: follow.trainId, state: follow.onWhen }, world);
  }
}

/** The aspect of an auto signal: the first rule whose conditions all hold, else stop. */
export function signalAspect(signal: SignalConfig, world: World): Aspect {
  return signal.rules.find((rule) => rule.when.every((c) => holds(c, world)))?.aspect ?? 'stop';
}

/** Every light of the signal, on only if it belongs to `aspect`. */
export function aspectLights(signal: SignalConfig, aspect: Aspect): Record<string, boolean> {
  const wanted = signal.lights[aspect];
  return Object.fromEntries(Object.values(signal.lights).map((id) => [id, id === wanted]));
}

/** The next aspect the signal offers, wrapping around: stop and go always, caution only with a light. */
export function nextAspect(signal: SignalConfig, aspect: Aspect): Aspect {
  const offered = ASPECTS.filter((a) => a !== 'caution' || signal.lights.caution !== undefined);
  return offered[(offered.indexOf(aspect) + 1) % offered.length];
}
