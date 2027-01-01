import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../../../server/src/controller.ts';
import { BLOCK_COLORS } from '../../../server/src/layout/geometry.ts';
import type { Cell, Layout } from '../../../server/src/layout/geometry.ts';
import { Settings } from './Settings.tsx';
import { TrackEditor, forgetDraft } from './TrackEditor.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const straight: Cell = { x: 1, y: 1, kind: 'straight', rotation: 0 };
const points: Cell = { x: 2, y: 1, kind: 'switch', rotation: 0, hand: 'right' };
const manual: Cell = { x: 3, y: 1, kind: 'manualSwitch', rotation: 0, hand: 'right', manualPosition: null };

function layout(cells: Cell[] = [], version = 3, blocks: Layout['blocks'] = []): Layout {
  return { version, width: 8, height: 6, cells, blocks, lamps: [], signals: [], sensors: [] };
}

const item = (id: string, name: string) => ({
  id, name, deviceId: 'b', settings: {},
});

const lamp = (id: string, name: string) => ({
  id, name, deviceId: 'b', settings: {}, follow: { kind: 'manual' as const },
});
const mast = (id: string, name: string) => ({
  id, name, lights: { stop: 'l1', go: 'l2' }, mode: 'manual' as const, rules: [],
});

function state(saved: Layout = layout()): State {
  return {
    config: {
      version: 5, drivers: {}, plans: [], engine: { marginMs: 2000 }, devices: [], trains: [], hasPin: false,
      lights: [lamp('l1', 'Platform'), lamp('l2', 'Shed')], sensors: [],
      signals: [mast('g1', 'Entry'), mast('g2', '')],
      switches: [item('s1', 'Yard entry'), item('s2', 'Yard exit')],
    },
    layout: saved,
    drivers: [],
    devices: {},
    found: {},
    secretsSet: {},
    speeds: {},
    switchPositions: {},
    lights: [
      { id: 'l1', name: 'Platform', on: true, follow: { kind: 'manual' }, ready: true },
      { id: 'l2', name: 'Shed', on: false, follow: { kind: 'manual' }, ready: true },
    ],
    signals: [{ id: 'g1', name: 'Entry', aspect: 'go', mode: 'manual' }, { id: 'g2', name: '', aspect: 'stop', mode: 'manual' }],
    busy: [],
    sensorHits: {},
    engine: { trains: {}, reserved: {} },
    errors: [],
    simulation: null,
  };
}

function editor(saved: Layout = layout()) {
  const send = vi.fn();
  const view = render(<TrackEditor state={state(saved)} send={send} serverError={null} />);
  const update = (next: Layout, serverError: string | null = null) =>
    view.rerender(<TrackEditor state={state(next)} send={send} serverError={serverError} />);
  return { ...view, send, update };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const click = (name: string | RegExp) => fireEvent.click(button(name));
/** A cell of the grid; the palette has drawings of its own. */
const cell = (x: number, y: number) =>
  screen.getByRole('group', { name: /^(Track drawing|Baantekening)$/ }).querySelector(`[data-cell="${x},${y}"]`)!;
const tap = (x: number, y: number) => fireEvent.click(cell(x, y));
const tracks = (x: number, y: number) => cell(x, y).querySelectorAll('path[data-path]').length;
const sentLayout = (send: ReturnType<typeof vi.fn>): Layout => send.mock.lastCall![0].layout;

describe('TrackEditor', () => {
  beforeEach(() => forgetDraft());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it.each([
    ['en', ['Track', 'Blocks', 'Stop points', 'Links', 'Trackside']],
    ['nl', ['Spoor', 'Blokken', 'Stoppunten', 'Wissels toewijzen', 'Langs het spoor']],
  ])('has five modes in %s, the current one pressed', (language, names) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    editor();
    expect(names.map((name) => button(name).getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false']);
    click(names[2]!);
    expect(names.map((name) => button(name).getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true', 'false', 'false']);
  });

  it('places a piece from the palette, and undoes and redoes it', () => {
    editor();
    click('Straight');
    tap(0, 0);
    expect(tracks(0, 0)).toBe(1);
    expect(cell(0, 0).querySelector('[data-selected]')).not.toBeNull();
    click('Undo');
    expect(tracks(0, 0)).toBe(0);
    click('Redo');
    expect(tracks(0, 0)).toBe(1);
  });

  it('has every piece and the eraser in the palette', () => {
    editor(layout([straight]));
    for (const name of [
      'Straight', 'Curve', 'Switch left', 'Switch right', 'Manual switch left', 'Manual switch right',
      'Crossing', 'Diagonal crossing', 'Buffer', 'Eraser',
    ]) expect(button(name).querySelector('svg')).not.toBeNull();
    click('Eraser');
    tap(1, 1);
    expect(tracks(1, 1)).toBe(0);
  });

  it('shows why an edit is refused and changes nothing', () => {
    const { send } = editor(layout([straight]));
    click('Straight');
    expect(button('Mirror').disabled).toBe(true);
    tap(0, 0);
    click('Mirror');
    expect(screen.getByRole('alert').textContent).toContain('Only a switch can be mirrored.');
    click('Save');
    expect(sentLayout(send).cells).toEqual([straight, { x: 0, y: 0, kind: 'straight', rotation: 0 }]);
  });

  it('shows a refusal in Dutch', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    editor();
    click('Stoppunten');
    tap(0, 0);
    expect(screen.getByRole('alert').textContent).toContain('Dit vak hoort bij geen blok.');
  });

  it('saves the draft with the saved version, only when something changed', () => {
    const { send } = editor();
    expect(button('Save').disabled).toBe(true);
    tap(0, 0);
    click('Save');
    expect(send.mock.calls).toEqual([
      [{ type: 'saveLayout', baseVersion: 3, layout: layout([{ x: 0, y: 0, kind: 'straight', rotation: 0 }]) }],
    ]);
  });

  it('starts a new draft after a successful save', () => {
    const { send, update } = editor();
    tap(0, 0);
    click('Save');
    update({ ...sentLayout(send), version: 4 });
    expect(button('Save').disabled).toBe(true);
    expect(button('Undo').disabled).toBe(true);
    expect(screen.queryByText('The layout was changed elsewhere')).toBeNull();
    tap(1, 0);
    click('Save');
    expect(send.mock.lastCall![0].baseVersion).toBe(4);
  });

  it('keeps edits made while the save was on its way', () => {
    const { send, update } = editor();
    tap(0, 0);
    click('Save');
    const sent = sentLayout(send);
    tap(1, 0);
    update({ ...sent, version: 4 });
    expect(tracks(1, 0)).toBe(1);
    expect(screen.queryByText('The layout was changed elsewhere')).toBeNull();
    click('Save');
    expect(send.mock.lastCall![0].baseVersion).toBe(4);
  });

  it('loads a layout saved elsewhere while there are no changes', () => {
    const { update } = editor();
    update(layout([straight], 4));
    expect(tracks(1, 1)).toBe(1);
    expect(button('Save').disabled).toBe(true);
  });

  it('keeps a changed draft when the layout was saved elsewhere, until asked to load it', () => {
    const { update } = editor();
    tap(0, 0);
    update(layout([straight], 4));
    expect(tracks(0, 0)).toBe(1);
    expect(tracks(1, 1)).toBe(0);
    expect(screen.getByText('The layout was changed elsewhere')).toBeTruthy();
    click('Load the saved layout');
    expect(tracks(0, 0)).toBe(0);
    expect(tracks(1, 1)).toBe(1);
    expect(screen.queryByText('The layout was changed elsewhere')).toBeNull();
  });

  it('offers the saved layout when the server refuses the save', () => {
    const { update } = editor();
    tap(0, 0);
    click('Save');
    update(layout(), 'the layout was changed elsewhere');
    expect(button('Load the saved layout')).toBeTruthy();
  });

  it('forgets a refused save once the saved layout is loaded', () => {
    const { update } = editor();
    tap(0, 0);
    click('Save');
    update(layout([straight], 4), 'the layout was changed elsewhere');
    click('Load the saved layout');
    // Loading sends nothing, so the refusal is still the last error.
    tap(0, 0);
    expect(screen.queryByText('The layout was changed elsewhere')).toBeNull();
  });

  it('sends one save for two quick taps', () => {
    const { send, update } = editor();
    tap(0, 0);
    click('Save');
    click('Save');
    expect(send).toHaveBeenCalledTimes(1);
    expect(button('Save').disabled).toBe(true);
    // More edits do not unblock it.
    tap(1, 0);
    expect(button('Save').disabled).toBe(true);
    update({ ...send.mock.calls[0]![0].layout, version: 4 });
    expect(button('Save').disabled).toBe(false);
  });

  it('can save again after a refusal, also once the alert is dismissed', () => {
    const { update } = editor();
    tap(0, 0);
    click('Save');
    update(layout(), 'no such switch');
    expect(button('Save').disabled).toBe(false);
    update(layout());
    expect(button('Save').disabled).toBe(false);
  });

  it('keeps the draft when the server refuses a save that drops a block in use', () => {
    const { update } = editor();
    tap(0, 0);
    click('Save');
    update(layout(), 'block Main is used by plan Red');
    expect(tracks(0, 0)).toBe(1);
    expect(button('Save').disabled).toBe(false);
    expect(screen.queryByText('The layout was changed elsewhere')).toBeNull();
  });

  it('can save again after the connection was lost', () => {
    const send = vi.fn();
    const view = (connected: boolean) => (
      <TrackEditor state={state()} send={send} serverError={null} connected={connected} />
    );
    const { rerender } = render(view(true));
    tap(0, 0);
    click('Save');
    rerender(view(false));
    rerender(view(true));
    expect(button('Save').disabled).toBe(false);
  });

  it('shows no banner after its own save', () => {
    const { send, update } = editor();
    tap(0, 0);
    click('Save');
    const next = { ...sentLayout(send), version: 4 };
    update(next);
    update(next, 'the layout was changed elsewhere');
    tap(1, 0);
    expect(screen.queryByText('The layout was changed elsewhere')).toBeNull();
  });

  it('asks before discarding the draft', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    editor(layout([straight]));
    tap(0, 0);
    click('Discard');
    expect(tracks(0, 0)).toBe(1);
    click('Discard');
    expect(tracks(0, 0)).toBe(0);
    expect(tracks(1, 1)).toBe(1);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('does not become dirty when a manual switch is thrown elsewhere', () => {
    const { update, container } = editor(layout([manual]));
    update(layout([{ ...manual, manualPosition: 'turn' }]));
    expect(button('Save').disabled).toBe(true);
    expect(cell(3, 1).querySelector('[data-path="turn"]')!.getAttribute('data-active')).toBe('true');
    expect(container.textContent).not.toContain('changed elsewhere');
  });

  it('warns before the page is left with unsaved changes', () => {
    const { unmount } = editor();
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    tap(0, 0);
    expect(leave()).toBe(true);
    // The draft outlives the editor, so the warning does too.
    unmount();
    expect(leave()).toBe(true);
    editor();
    expect(tracks(0, 0)).toBe(1);
    click('Undo');
    expect(leave()).toBe(false);
  });

  it('counts the open ends', () => {
    editor();
    expect(screen.getByText('Open ends: 0')).toBeTruthy();
    tap(0, 0);
    expect(screen.getByText('Open ends: 2')).toBeTruthy();
  });

  it('ignores taps on the grid while not connected', () => {
    render(
      <fieldset disabled>
        <TrackEditor state={state()} send={vi.fn()} serverError={null} />
      </fieldset>,
    );
    tap(0, 0);
    expect(tracks(0, 0)).toBe(0);
  });

  it('adds, fills, changes and deletes a block', () => {
    const { send } = editor(layout([straight]));
    click('Blocks');
    tap(1, 1);
    expect(screen.getByRole('alert').textContent).toContain('Choose a block first.');
    click('Add block');
    tap(1, 1);
    expect(cell(1, 1).querySelector('[data-tint]')!.getAttribute('fill')).toBe(BLOCK_COLORS[0]);
    const name = screen.getByLabelText('Name');
    fireEvent.change(name, { target: { value: ' Yard ' } });
    fireEvent.blur(name);
    click('Colour 4');
    fireEvent.change(screen.getByLabelText('Speed'), { target: { value: 'slow' } });
    click('Save');
    expect(sentLayout(send).blocks).toEqual([
      expect.objectContaining({ name: 'Yard', color: BLOCK_COLORS[3], speedClass: 'slow', cells: [{ x: 1, y: 1 }] }),
    ]);
    click('Delete block');
    expect(cell(1, 1).querySelector('[data-tint]')).toBeNull();
  });

  it('adds, turns and deletes a stop point', () => {
    const block = {
      id: 'b1', name: 'Yard', color: BLOCK_COLORS[0]!, speedClass: 'normal' as const,
      cells: [{ x: 1, y: 1 }], stopPoints: [],
    };
    editor(layout([straight], 3, [block]));
    click('Stop points');
    expect(button('Delete stop point').disabled).toBe(true);
    tap(1, 1);
    expect(cell(1, 1).querySelector('[data-stop-point="1,1,2"]')).not.toBeNull();
    tap(1, 1);
    expect(cell(1, 1).querySelector('[data-stop-point="1,1,6"]')).not.toBeNull();
    click('Delete stop point');
    expect(cell(1, 1).querySelector('[data-stop-point]')).toBeNull();
  });

  it('links a switch cell to one of the configured switches', () => {
    const taken: Cell = { ...points, x: 5, switchId: 's2' };
    const { send } = editor(layout([points, taken]));
    click('Links');
    tap(2, 1);
    const list = within(screen.getByRole('group', { name: 'Switch for this cell' }));
    expect(list.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'None', 'Yard entry', 'Yard exit (linked elsewhere)',
    ]);
    fireEvent.click(list.getByRole('button', { name: 'Yard entry' }));
    expect(list.getByRole('button', { name: 'Yard entry' }).getAttribute('aria-pressed')).toBe('true');
    click('Save');
    expect(sentLayout(send).cells[0]).toEqual({ ...points, switchId: 's1' });
  });

  const broken: Cell = { ...points, switchId: 'gone' };

  it('shows a switch cell whose linked switch is missing', () => {
    editor(layout([broken, { ...points, x: 4, switchId: 's1' }, { ...points, x: 5 }]));
    expect(cell(2, 1).querySelector('[data-outline]')).not.toBeNull();
    expect(cell(2, 1).getAttribute('aria-label')).toBe('Switch right, 3, 2, Linked switch is missing');
    expect(cell(4, 1).querySelector('[data-outline]')).toBeNull();
    expect(cell(5, 1).querySelector('[data-outline]')).toBeNull();
    expect(screen.getByText('Missing switches: 1')).toBeTruthy();
  });

  it('sends no save while a linked switch is missing', () => {
    const { send } = editor(layout([broken]));
    tap(0, 0);
    expect(screen.getByText('Unlink or relink the missing switches first')).toBeTruthy();
    expect(button('Save').disabled).toBe(true);
    click('Save');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['None', undefined],
    ['Yard entry', 's1'],
  ])('saves again after the missing link is set to %s', (choice, switchId) => {
    const { send } = editor(layout([broken]));
    click('Links');
    tap(2, 1);
    const list = within(screen.getByRole('group', { name: 'Switch for this cell' }));
    fireEvent.click(list.getByRole('button', { name: choice }));
    expect(screen.queryByText(/^Missing switches/)).toBeNull();
    expect(screen.queryByText('Unlink or relink the missing switches first')).toBeNull();
    expect(cell(2, 1).querySelector('[data-outline]')).toBeNull();
    click('Save');
    expect(send.mock.lastCall![0].type).toBe('saveLayout');
    expect(sentLayout(send).cells[0]!.switchId).toBe(switchId);
  });

  it('shows missing switches in Dutch', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    editor(layout([broken]));
    expect(cell(2, 1).getAttribute('aria-label')).toContain('De toegewezen wissel bestaat niet meer');
    expect(screen.getByText('Ontbrekende wissels: 1')).toBeTruthy();
    expect(screen.getByText('Wijs eerst een andere wissel of ‘Geen’ toe aan de ontbrekende wissels')).toBeTruthy();
  });

  const group = (name: string) => within(screen.getByRole('group', { name }));
  const choices = (name: string) => group(name).getAllByRole('button').map((b) => b.textContent);
  const pick = (name: string, choice: string | RegExp) =>
    fireEvent.click(group(name).getByRole('button', { name: choice }));
  const pressed = (name: string, choice: string | RegExp) =>
    group(name).getByRole('button', { name: choice }).getAttribute('aria-pressed');

  it('places a lamp for one of the configured lights', () => {
    const { send } = editor();
    click('Trackside');
    expect(button('Lamp').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Tap a square, then choose a light.')).toBeTruthy();
    tap(0, 0);
    expect(choices('Light')).toEqual(['None', 'Platform', 'Shed']);
    expect(pressed('Light', 'None')).toBe('true');
    pick('Light', 'Platform');
    expect(pressed('Light', 'Platform')).toBe('true');
    const drawn = document.querySelector('[data-lamp="l1"]')!;
    expect(drawn.getAttribute('class')).toBe('on');
    tap(1, 0);
    expect(choices('Light')).toEqual(['None', 'Platform (placed elsewhere)', 'Shed']);
    click('Save');
    expect(sentLayout(send).lamps).toEqual([{ x: 0, y: 0, lightId: 'l1' }]);
  });

  it('places a signal with a direction on track', () => {
    const { send } = editor(layout([straight, { ...straight, x: 2 }]));
    click('Trackside');
    click('Signal');
    expect(screen.getByText('Tap a square, then choose a signal.')).toBeTruthy();
    tap(0, 0);
    expect(screen.getByRole('alert').textContent).toContain('A signal needs track.');
    expect(screen.queryByRole('group', { name: 'Signal' })).toBeNull();
    tap(1, 1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(choices('Signal')).toEqual(['None', 'Entry', 'Signal']);
    expect(group('Direction').getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Up', 'Up right', 'Right', 'Down right', 'Down', 'Down left', 'Left', 'Up left',
    ]);
    expect(pressed('Direction', 'Right')).toBe('true');
    pick('Signal', 'Entry');
    const drawn = () => document.querySelector('[data-signal="g1"]')!;
    expect(drawn().getAttribute('data-aspect')).toBe('go');
    expect(drawn().getAttribute('class')).toBeNull();
    pick('Direction', 'Left');
    expect(pressed('Direction', 'Left')).toBe('true');
    tap(2, 1);
    expect(choices('Signal')).toEqual(['None', 'Entry (placed elsewhere)', 'Signal']);
    click('Save');
    expect(sentLayout(send).signals).toEqual([{ x: 1, y: 1, signalId: 'g1', toward: 6 }]);
    tap(1, 1);
    pick('Signal', 'None');
    expect(document.querySelector('[data-signal]')).toBeNull();
  });

  it('keeps the grid in place while choosing lamps and signals', () => {
    editor(layout([straight]));
    click('Trackside');
    const grid = () => screen.getByRole('group', { name: 'Track drawing' });
    const above = () => {
      const all = [...grid().parentElement!.children];
      return all.slice(0, all.indexOf(grid())).map((row) => row.textContent);
    };
    const before = above();
    const same = () => expect(above()).toEqual(before);
    tap(0, 0);
    same();
    pick('Light', 'Platform');
    same();
    click('Signal');
    same();
    // A square without track is refused.
    tap(2, 2);
    expect(screen.getByRole('alert')).toBeTruthy();
    same();
    tap(1, 1);
    same();
    pick('Signal', 'Entry');
    pick('Direction', 'Left');
    same();
    click('Lamp');
    same();
  });

  it.each([
    ['lamp', { lamps: [{ x: 1, y: 1, lightId: 'gone' }] }, 'Missing lights: 1', 'Lamp', 'Light'],
    ['signal', { signals: [{ x: 1, y: 1, signalId: 'gone', toward: 2 as const }] }, 'Missing signals: 1', 'Signal', 'Signal'],
  ])('sends no save while a placed %s is missing, until it is removed', (_, placed, count, tool, list) => {
    const { send } = editor({ ...layout([straight]), ...placed });
    tap(0, 0);
    expect(screen.getByText(count)).toBeTruthy();
    expect(screen.getByText('Remove or replace the missing lamps, signals and sensors first')).toBeTruthy();
    expect(button('Save').disabled).toBe(true);
    click('Trackside');
    click(tool);
    tap(1, 1);
    pick(list, 'None');
    expect(screen.queryByText(count)).toBeNull();
    expect(screen.queryByText('Remove or replace the missing lamps, signals and sensors first')).toBeNull();
    click('Save');
    expect(send.mock.lastCall![0].type).toBe('saveLayout');
  });

  const yard: Layout['blocks'][number] = {
    id: 'b1', name: 'Yard', color: BLOCK_COLORS[0]!, speedClass: 'normal',
    cells: [{ x: 0, y: 0 }, { x: 2, y: 1 }], stopPoints: [],
  };
  const gate = { id: 'g1', name: 'Gate', deviceId: 'b', settings: {} };

  it('the Sensor tool places and removes a mark', () => {
    const current = state(layout([{ ...straight, x: 0, y: 0 }, points, straight], 3, [yard]));
    current.config.sensors = [gate];
    const send = vi.fn();
    render(<TrackEditor state={current} send={send} serverError={null} />);
    const mark = () => document.querySelector('[data-sensor="g1"]');
    click('Trackside');
    click('Sensor');
    expect(screen.getByText('Tap plain track in a block, then choose a sensor.')).toBeTruthy();
    tap(0, 0);
    expect(choices('Sensor')).toEqual(['None', 'Gate']);
    pick('Sensor', 'Gate');
    expect(mark()).not.toBeNull();
    click('Save');
    expect(sentLayout(send).sensors).toEqual([{ x: 0, y: 0, sensorId: 'g1' }]);
    tap(0, 0);
    expect(mark()).toBeNull();
    pick('Sensor', 'Gate');
    pick('Sensor', 'None');
    expect(mark()).toBeNull();
    for (const [x, y, refusal] of [
      [2, 1, 'A sensor goes on straight or curved track.'],
      [5, 5, 'This cell is empty.'],
      [1, 1, 'This cell is not part of a block.'],
    ] as const) {
      tap(x, y);
      expect(screen.getByRole('alert').textContent).toContain(refusal);
      expect(screen.queryByRole('group', { name: 'Sensor' })).toBeNull();
    }
  });

  it('sends no save while a placed sensor is missing, until it is removed', () => {
    const { send } = editor({ ...layout([straight], 3, [{ ...yard, cells: [{ x: 1, y: 1 }] }]), sensors: [{ x: 1, y: 1, sensorId: 'gone' }] });
    tap(0, 0);
    expect(screen.getByText('Missing sensors: 1')).toBeTruthy();
    expect(screen.getByText('Remove or replace the missing lamps, signals and sensors first')).toBeTruthy();
    expect(button('Save').disabled).toBe(true);
    click('Trackside');
    click('Sensor');
    tap(1, 1);
    pick('Sensor', 'None');
    expect(screen.queryByText('Missing sensors: 1')).toBeNull();
    click('Save');
    expect(send.mock.lastCall![0].type).toBe('saveLayout');
  });

  it('resizes the grid, or says why not', () => {
    const { send } = editor(layout([straight]));
    const width = screen.getByLabelText('Width');
    fireEvent.change(width, { target: { value: '3' } });
    click('Apply');
    expect(screen.getByRole('alert').textContent).toContain('The grid is 4 to 64 cells per side.');
    fireEvent.change(width, { target: { value: '10' } });
    click('Apply');
    expect(screen.queryByRole('alert')).toBeNull();
    click('Save');
    expect(sentLayout(send).width).toBe(10);
  });
});

describe('Settings', () => {
  beforeEach(() => forgetDraft());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const open = (...names: string[]) =>
    names.forEach((name) =>
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name })),
    );

  it('shows the editor on the Drawing row', () => {
    render(<Settings state={state()} send={vi.fn()} serverError={null} />);
    expect(screen.queryByRole('group', { name: 'Track drawing' })).toBeNull();
    open('Rows under Layout', 'Drawing');
    expect(screen.getByRole('group', { name: 'Track drawing' })).toBeTruthy();
  });

  it('asks before another row drops unsaved changes', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<Settings state={state()} send={vi.fn()} serverError={null} />);
    open('Rows under Layout', 'Drawing');
    tap(0, 0);
    open('Hardware');
    expect(tracks(0, 0)).toBe(1);
    open('Hardware');
    expect(screen.queryByRole('group', { name: 'Track drawing' })).toBeNull();
    open('Drawing');
    expect(tracks(0, 0)).toBe(0);
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});
