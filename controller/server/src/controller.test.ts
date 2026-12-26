import { timingSafeEqual } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from './config.ts';
import { emptyConfig, newSwitch, parseConfig } from './config.ts';
import { Controller } from './controller.ts';
import { PAIRING, STOP, packet } from './hardware/aSeries.ts';
import { FakeAdvertiser } from './hardware/advertiser.ts';
import { FakeHubs } from './hardware/hubs.ts';
import type { Cell, Layout } from './layout/geometry.ts';
import { emptyLayout } from './layout/layout.ts';
import { PacketQueue } from './hardware/packetQueue.ts';

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

function testConfig(): Config {
  return {
    boxes: [{ id: 'b1', name: 'Box', kind: 'aseries' }],
    switches: [{ ...newSwitch('s1', 'b1', 'A'), name: 'Yard' }],
    trains: [
      { id: 't1', name: 'Red', hubId: 'h1', port: 'A' },
      { id: 't2', name: 'Blue', hubId: 'h2', port: 'B' },
    ],
    pin: null,
  };
}

let hubs: FakeHubs;
let advertiser: FakeAdvertiser;
let queue: PacketQueue;
let saved: Config[];
let save: (c: Config) => Promise<void>;
let controller: Controller;
let savedLayouts: Layout[];
let saveLayout: (l: Layout) => Promise<void>;

function build(options: { config?: Config; layout?: Layout; layoutWarning?: string } = {}): Controller {
  return new Controller({
    hubs,
    queue,
    config: options.config ?? testConfig(),
    save: (c) => save(c),
    layout: options.layout ?? emptyLayout(),
    saveLayout: (l) => saveLayout(l),
    layoutWarning: options.layoutWarning,
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  hubs = new FakeHubs();
  advertiser = new FakeAdvertiser();
  queue = new PacketQueue(advertiser);
  saved = [];
  save = async (c) => void saved.push(c);
  savedLayouts = [];
  saveLayout = async (l) => void savedLayouts.push(l);
  controller = build();
  for (const [id, name] of [['h1', 'Hub one'], ['h2', 'Hub two']]) {
    hubs.add({ id: id!, name: name!, connected: true, battery: 90 });
  }
});

afterEach(() => {
  vi.useRealTimers();
});

async function pair(): Promise<void> {
  const pairing = controller.pairBox('b1');
  await vi.advanceTimersByTimeAsync(3500);
  await pairing;
}

const sent = () => advertiser.sent.map((entry) => entry.uuids);

describe('setSpeed', () => {
  it('sets the clamped speed on the hub and port of the train', async () => {
    await controller.setSpeed('t1', 150);
    expect(hubs.power.get('h1/A')).toBe(100);
    expect(controller.state().speeds.t1).toBe(100);
  });

  it.each([NaN, Infinity])('rejects a speed of %s', async (percent) => {
    await controller.setSpeed('t1', percent);
    expect(hubs.power.size).toBe(0);
    expect(controller.state().errors).toEqual(['invalid speed']);
  });

  it('reports an unknown train', async () => {
    await controller.setSpeed('nope', 10);
    expect(controller.state().errors).toEqual(['unknown train']);
  });

  it('reports a hub that is not connected', async () => {
    hubs.add({ id: 'h1', name: 'Hub one', connected: false, battery: null });
    await controller.setSpeed('t1', 10);
    expect(controller.state().errors).toEqual(['hub not connected']);
    expect(controller.state().speeds.t1).toBeUndefined();
  });

  it('does not record a speed that stopAll overtook', async () => {
    let finish = () => {};
    vi.spyOn(hubs, 'setPower').mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const speeding = controller.setSpeed('t1', 50);
    await controller.stopAll();
    finish();
    await speeding;
    expect(controller.state().speeds.t1).toBe(0);
  });
});

describe('throwSwitch', () => {
  it('pulses the output against the forward direction for a turn', async () => {
    await pair();
    advertiser.sent = [];
    const throwing = controller.throwSwitch('s1', 'turn');
    expect(controller.state().busy).toEqual(['s1']);
    await vi.advanceTimersByTimeAsync(50);
    await throwing;
    expect(sent()).toEqual([packet(-60, 0), STOP]);
    expect(advertiser.sent[1]!.at - advertiser.sent[0]!.at).toBe(50);
    expect(controller.state().switchPositions.s1).toBe('turn');
    expect(controller.state().busy).toEqual([]);
  });

  it('adds an error and sends nothing for an unknown switch or an unpaired box', async () => {
    await controller.throwSwitch('nope', 'turn');
    await controller.throwSwitch('s1', 'turn');
    expect(sent()).toEqual([]);
    expect(controller.state().errors).toEqual(['unknown switch', 'box not paired']);
  });

  it('rejects an unknown position', async () => {
    await pair();
    advertiser.sent = [];
    await controller.throwSwitch('s1', 'left' as 'turn');
    expect(sent()).toEqual([]);
    expect(controller.state().errors).toEqual(['invalid position']);
  });

  it.each(['power', 'ms'] as const)('sends nothing when %s is not a number', async (field) => {
    const config = testConfig();
    config.switches[0]![field] = NaN;
    controller = build({ config });
    await pair();
    advertiser.sent = [];
    await controller.throwSwitch('s1', 'turn');
    expect(sent()).toEqual([]);
    expect(controller.state().errors).toEqual(['invalid switch pulse']);
  });
});

describe('pairBox', () => {
  it('sends the pairing packet and then stop', async () => {
    await pair();
    expect(sent()).toEqual([PAIRING, STOP]);
    expect(controller.state().pairedBoxes).toEqual(['b1']);
  });

  it('reports an unknown box', async () => {
    await controller.pairBox('nope');
    expect(controller.state().errors).toEqual(['unknown box']);
  });
});

describe('stopAll', () => {
  it('stops every connected train, cancels the queue and empties busy', async () => {
    await controller.setSpeed('t1', 40);
    await controller.setSpeed('t2', -40);
    const pairing = controller.pairBox('b1');
    await vi.advanceTimersByTimeAsync(100);
    await controller.stopAll();
    await pairing;
    expect([...hubs.power.values()]).toEqual([0, 0]);
    expect(advertiser.sent.at(-1)!.uuids).toEqual(STOP);
    expect(controller.state()).toMatchObject({ busy: [], errors: [], pairedBoxes: [], speeds: { t1: 0, t2: 0 } });
  });

  it('ignores a cancelled pulse', async () => {
    await pair();
    const throwing = controller.throwSwitch('s1', 'turn');
    await vi.advanceTimersByTimeAsync(10);
    await controller.stopAll();
    await throwing;
    expect(controller.state().errors).toEqual([]);
    expect(controller.state().switchPositions.s1).toBeNull();
  });

  it('does not wait for a slow or failing hub or for the queue', async () => {
    const real = hubs.setPower.bind(hubs);
    vi.spyOn(hubs, 'setPower').mockImplementation((id, port, percent) =>
      id === 'h1' ? new Promise((_, reject) => setTimeout(() => reject(new Error('no motor on port A')), 2000)) : real(id, port, percent),
    );
    vi.spyOn(queue, 'cancel').mockReturnValue(new Promise((resolve) => setTimeout(resolve, 3000)));
    const stopping = controller.stopAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(hubs.power.get('h2/B')).toBe(0);
    await vi.advanceTimersByTimeAsync(3000);
    await stopping;
    expect(controller.state().errors).toEqual(['no motor on port A']);
  });

  it('reports a stop packet that was not sent', async () => {
    vi.spyOn(queue, 'cancel').mockRejectedValue(new Error('advertise failed'));
    await controller.stopAll();
    expect(controller.state().errors).toEqual(['advertise failed']);
  });

  it('runs when a hub disconnects', async () => {
    await controller.setSpeed('t1', 40);
    await controller.setSpeed('t2', 40);
    hubs.drop('h1');
    await vi.advanceTimersByTimeAsync(0);
    expect(hubs.power.get('h2/B')).toBe(0);
    expect(advertiser.sent.at(-1)!.uuids).toEqual(STOP);
    expect(controller.state().errors).toEqual(['hub disconnected: Hub one']);
    expect(controller.state().speeds).toEqual({ t1: 0, t2: 0 });
  });
});

describe('config edits', () => {
  it('saves a new train and notifies', async () => {
    const changes = vi.fn();
    controller.onChange(changes);
    await controller.saveTrain({ id: 't3', name: 'Green', hubId: 'h1', port: 'B' });
    expect(saved[0]!.trains).toHaveLength(3);
    expect(changes.mock.lastCall![0].config.trains).toHaveLength(3);
  });

  it('keeps both of two edits made at once', async () => {
    await Promise.all([
      controller.saveBox({ id: 'b2', name: 'Two', kind: 'aseries' }),
      controller.saveBox({ id: 'b3', name: 'Three', kind: 'aseries' }),
    ]);
    expect(saved.at(-1)!.boxes.map((box) => box.id)).toEqual(['b1', 'b2', 'b3']);
  });

  it('rejects deleting a box that has switches', async () => {
    await expect(controller.deleteBox('b1')).rejects.toThrow('box still has switches');
    expect(saved).toEqual([]);
    await controller.deleteSwitch('s1');
    await controller.deleteBox('b1');
    expect(controller.state().config.boxes).toEqual([]);
  });

  it('rejects an invalid switch and saves nothing', async () => {
    const bad = { ...newSwitch('s1', 'b1', 'A'), power: 0 };
    await expect(controller.saveSwitch(bad)).rejects.toThrow('power');
    expect(saved).toEqual([]);
    expect(controller.state().config.switches[0]!.power).toBe(60);
  });

  it('keeps the old config when saving fails', async () => {
    save = async () => {
      throw new Error('disk full');
    };
    await expect(controller.deleteTrain('t1')).rejects.toThrow('disk full');
    expect(controller.state().config.trains).toHaveLength(2);
    save = async () => {};
    await controller.deleteTrain('t2');
    expect(controller.state().config.trains.map((train) => train.id)).toEqual(['t1']);
  });

  it('stops the motor of a train that is deleted or moved', async () => {
    await controller.setSpeed('t1', 40);
    await controller.setSpeed('t2', 40);
    await controller.deleteTrain('t1');
    await controller.saveTrain({ id: 't2', name: 'Blue', hubId: 'h2', port: 'A' });
    expect(hubs.power.get('h1/A')).toBe(0);
    expect(hubs.power.get('h2/B')).toBe(0);
    expect(controller.state().speeds).toEqual({});
  });

  it('forgets the position of a switch that is rewired', async () => {
    await pair();
    const throwing = controller.throwSwitch('s1', 'turn');
    await vi.advanceTimersByTimeAsync(50);
    await throwing;
    await controller.saveSwitch({ ...newSwitch('s1', 'b1', 'B') });
    expect(controller.state().switchPositions.s1).toBeNull();
  });
});

describe('pin', () => {
  it('accepts anything when no PIN is set', () => {
    expect(controller.checkPin('')).toBe(true);
  });

  it('compares in constant time and never exposes the PIN', async () => {
    await controller.setPin('1234');
    expect(controller.checkPin('1234')).toBe(true);
    expect(controller.checkPin('1235')).toBe(false);
    expect(controller.checkPin('12345')).toBe(false);
    expect(controller.checkPin(undefined as unknown as string)).toBe(false);
    expect(timingSafeEqual).toHaveBeenCalled();
    expect(controller.state().config.hasPin).toBe(true);
    expect(controller.state().config).not.toHaveProperty('pin');
    expect(JSON.stringify(controller.state())).not.toContain('1234');
  });

  it('rejects an invalid PIN and can remove it', async () => {
    await expect(controller.setPin('12')).rejects.toThrow('pin');
    await controller.setPin('1234');
    await controller.setPin(null);
    expect(controller.state().config.hasPin).toBe(false);
  });
});

describe('errors and hubs', () => {
  it('keeps the last 20 errors and can dismiss one', async () => {
    for (let i = 0; i < 20; i++) await controller.setSpeed('t1', NaN);
    await controller.setSpeed('nope', 1);
    expect(controller.state().errors).toHaveLength(20);
    expect(controller.state().errors.at(-1)).toBe('unknown train');
    controller.dismissError(-1);
    controller.dismissError(19);
    expect(controller.state().errors).toHaveLength(19);
    expect(controller.state().errors).not.toContain('unknown train');
  });

  it('scans, connects and reports a failed connect', async () => {
    const scan = vi.spyOn(hubs, 'scan');
    controller.scanHubs();
    expect(scan).toHaveBeenCalled();
    hubs.add({ id: 'h3', name: 'Hub three', connected: false, battery: null });
    await controller.connectHub('h3');
    await controller.connectHub('nope');
    expect(controller.state().hubs.find((hub) => hub.id === 'h3')!.connected).toBe(true);
    expect(controller.state().errors).toEqual(['unknown hub']);
    expect(controller.state().busy).toEqual([]);
  });

  it('starts from a config that parseConfig accepts', () => {
    expect(() => parseConfig(testConfig())).not.toThrow();
    expect(build({ config: emptyConfig() }).state().config.hasPin).toBe(false);
  });
});

describe('layout', () => {
  const manual = (manualPosition: Cell['manualPosition']): Cell => (
    { x: 2, y: 3, kind: 'manualSwitch', rotation: 0, hand: 'left', manualPosition }
  );
  const linked: Cell = { x: 1, y: 1, kind: 'switch', rotation: 0, hand: 'right', switchId: 's1' };
  const unlinked: Cell = { x: 1, y: 1, kind: 'switch', rotation: 0, hand: 'right' };
  const layout = (...cells: Cell[]): Layout => ({ ...emptyLayout(), cells });

  it('is part of the state', () => {
    const initial = layout(linked);
    expect(build({ layout: initial }).state().layout).toEqual(initial);
  });

  it('saves with the next version and notifies', async () => {
    const changes = vi.fn();
    controller.onChange(changes);
    await controller.saveLayout(layout(linked), 0);
    expect(savedLayouts).toEqual([{ ...layout(linked), version: 1 }]);
    expect(changes.mock.lastCall![0].layout.version).toBe(1);
  });

  it('refuses a save on an old version, also when both are made at once', async () => {
    const first = controller.saveLayout(layout(linked), 0);
    await expect(controller.saveLayout(layout(), 0)).rejects.toThrow('the layout was changed elsewhere');
    await first;
    await expect(controller.saveLayout(layout(), 0)).rejects.toThrow('the layout was changed elsewhere');
    expect(controller.state().layout).toEqual({ ...layout(linked), version: 1 });
    expect(savedLayouts).toHaveLength(1);
  });

  it('rejects an invalid layout and saves nothing', async () => {
    await expect(controller.saveLayout({ ...layout(), width: 2 }, 0)).rejects.toThrow('width');
    await expect(controller.saveLayout(null, 0)).rejects.toThrow('layout');
    await expect(controller.saveLayout(layout({ ...linked, switchId: 'gone' }), 0)).rejects.toThrow('no such switch');
    expect(savedLayouts).toEqual([]);
    expect(controller.state().layout).toEqual(emptyLayout());
  });

  it('keeps the old layout when saving fails', async () => {
    saveLayout = async () => {
      throw new Error('disk full');
    };
    await expect(controller.saveLayout(layout(linked), 0)).rejects.toThrow('disk full');
    expect(controller.state().layout).toEqual(emptyLayout());
  });

  it('keeps the manual positions of the server, not those of the draft', async () => {
    controller = build({ layout: layout(manual('straight')) });
    const added: Cell = { ...manual('turn'), x: 4 };
    await controller.saveLayout(layout(manual('turn'), added), 0);
    expect(controller.state().layout.cells.map((cell) => cell.manualPosition)).toEqual(['straight', null]);
    expect(savedLayouts[0]!.cells).toEqual(controller.state().layout.cells);
  });

  it('starts a manual switch that replaces another symbol as unknown', async () => {
    controller = build({ layout: layout({ x: 2, y: 3, kind: 'straight', rotation: 0 }) });
    await controller.saveLayout(layout(manual('turn')), 0);
    expect(controller.state().layout.cells[0]!.manualPosition).toBeNull();
  });

  it('sets a manual switch, keeps the version and sends nothing', async () => {
    controller = build({ layout: layout(manual(null)) });
    const changes = vi.fn();
    controller.onChange(changes);
    await controller.setManualSwitch(2, 3, 'turn');
    expect(savedLayouts).toEqual([layout(manual('turn'))]);
    expect(changes.mock.lastCall![0].layout).toEqual(layout(manual('turn')));
    expect(sent()).toEqual([]);
  });

  it('rejects setting anything but a manual switch', async () => {
    controller = build({ layout: layout(linked) });
    await expect(controller.setManualSwitch(1, 1, 'turn')).rejects.toThrow('no manual switch there');
    await expect(controller.setManualSwitch(2, 3, 'turn')).rejects.toThrow('no manual switch there');
    expect(savedLayouts).toEqual([]);
  });

  it('rejects an unknown manual position', async () => {
    controller = build({ layout: layout(manual(null)) });
    await expect(controller.setManualSwitch(2, 3, 'left' as 'turn')).rejects.toThrow('manualPosition');
    expect(savedLayouts).toEqual([]);
  });

  it('refuses to delete a switch while a cell links to it', async () => {
    await controller.saveLayout(layout(linked), 0);
    await expect(controller.deleteSwitch('s1')).rejects.toThrow('switch is used in the track layout');
    expect(saved).toEqual([]);
    await controller.saveLayout(layout(unlinked), 1);
    await controller.deleteSwitch('s1');
    expect(controller.state().config.switches).toEqual([]);
  });

  it('does not let a delete and a link made at once leave a dangling link', async () => {
    const linking = controller.saveLayout(layout(linked), 0);
    await expect(controller.deleteSwitch('s1')).rejects.toThrow('switch is used in the track layout');
    await linking;
  });

  it('starts with the layout warning as an error', () => {
    expect(build({ layoutWarning: 'layout.json was corrupt' }).state().errors).toEqual(['layout.json was corrupt']);
  });
});
