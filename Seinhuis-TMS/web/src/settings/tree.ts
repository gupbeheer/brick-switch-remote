// The tree on the left of Settings: its rows, and which of them a selection shows. Pure.
import type { State } from '../../../server/src/controller.ts';
import { deviceName } from '../device.ts';
import { t } from '../i18n/i18n.ts';

/** `hardware`, `driver:<id>`, `device:<id>`, `newDevice:<driver id>`, `switches`, `switch:<id>`, `newSwitch`, … */
export type Selection = string;

export interface Row {
  id: Selection;
  label: string;
  /** Only a group row has these. */
  children?: Row[];
}

/** Whether the row adds an item, instead of being one. */
export const isNew = (id: Selection) => id.startsWith('new');

export const driverName = (id: string) => t(`drivers.${id}.name`);

/** A row per item, with `fallback` for one without a name, and last the row to add one. */
function itemRows(kind: string, items: { id: string; name: string }[], fallback: string, newId: Selection, newLabel: string): Row[] {
  return [
    ...items.map(({ id, name }) => ({ id: `${kind}:${id}`, label: name || t(fallback) })),
    { id: newId, label: t(newLabel) },
  ];
}

export function settingsRows(state: State): Row[] {
  const { devices, switches, lights, signals, sensors, trains } = state.config;
  return [
    {
      id: 'hardware',
      label: t('hardware'),
      children: state.drivers.map((driver) => ({
        id: `driver:${driver.id}`,
        label: driverName(driver.id),
        children: [
          ...devices
            .filter((device) => device.driver === driver.id)
            .map((device) => ({ id: `device:${device.id}`, label: deviceName(device) })),
          { id: `newDevice:${driver.id}`, label: t('newDevice') },
        ],
      })),
    },
    {
      id: 'layout',
      label: t('layout'),
      children: [
        { id: 'drawing', label: t('drawing') },
        { id: 'switches', label: t('switches'), children: itemRows('switch', switches, 'switch', 'newSwitch', 'newSwitch') },
        { id: 'lights', label: t('lights'), children: itemRows('light', lights, 'light', 'newLight', 'newLight') },
        { id: 'signals', label: t('signals'), children: itemRows('signal', signals, 'signal', 'newSignal', 'newSignal') },
        { id: 'sensors', label: t('sensors'), children: itemRows('sensor', sensors, 'sensor', 'newSensor', 'newSensor') },
      ],
    },
    { id: 'trains', label: t('trains'), children: itemRows('train', trains, 'unnamed', 'newTrain', 'newTrain') },
    {
      id: 'system',
      label: t('system'),
      children: [
        { id: 'margin', label: t('safetyMargin') },
        { id: 'pin', label: t('pin') },
      ],
    },
  ];
}

/** By the id, or by the kind in front of its colon; the top rows are not listed. */
const GROUPS: Record<string, Selection> = {
  device: 'hardware',
  driver: 'hardware',
  switch: 'switches',
  newSwitch: 'switches',
  light: 'lights',
  newLight: 'lights',
  signal: 'signals',
  newSignal: 'signals',
  sensor: 'sensors',
  newSensor: 'sensors',
  drawing: 'layout',
  switches: 'layout',
  lights: 'layout',
  signals: 'layout',
  sensors: 'layout',
  train: 'trains',
  newTrain: 'trains',
  margin: 'system',
  pin: 'system',
};

/** The group a selection is in; a top row is its own group. */
export function groupOf(id: Selection): Selection {
  const [kind, item] = id.split(':');
  if (kind === 'newDevice') return `driver:${item}`;
  return GROUPS[kind!] ?? id;
}

export function findRow(rows: Row[], id: Selection): Row | undefined {
  for (const row of rows) {
    const found = row.id === id ? row : findRow(row.children ?? [], id);
    if (found) return found;
  }
  return undefined;
}

/** The ids from the top row down to `id`; empty when it has no row. */
export function pathTo(rows: Row[], id: Selection): Selection[] {
  for (const row of rows) {
    if (row.id === id) return [id];
    const below = pathTo(row.children ?? [], id);
    if (below.length > 0) return [row.id, ...below];
  }
  return [];
}

/**
 * `id` if it has a row. Else its item was deleted, or the server has not sent it yet: then the row
 * that was above it in `before`, if that is still there, else its group.
 */
export function shown(rows: Row[], id: Selection, before: Row[] = []): Selection {
  if (findRow(rows, id)) return id;
  const parent = pathTo(before, id).at(-2);
  if (parent && findRow(rows, parent)) return parent;
  const group = groupOf(id);
  // An id of no known kind is its own group; there is nothing above it to try.
  return group === id ? 'hardware' : shown(rows, group);
}
