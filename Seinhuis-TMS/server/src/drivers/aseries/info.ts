import type { DriverInfo } from '../types.ts';

/** Switches, trains and lights on the outputs of A Series boxes. */
export const ASERIES_INFO: DriverInfo = {
  id: 'aseries',
  roles: ['train', 'switch', 'light'],
  driverFields: [],
  deviceFields: [],
  trainFields: [
    { key: 'output', type: 'choice', options: ['A', 'B', 'C', 'D'], default: 'A' },
    { key: 'reverse', type: 'boolean', default: false },
  ],
  switchFields: [
    { key: 'output', type: 'choice', options: ['A', 'B', 'C', 'D'], default: 'A' },
    { key: 'power', type: 'number', min: 1, max: 100, step: 1, unit: '%', default: 60, tuning: true },
    { key: 'ms', type: 'number', min: 10, max: 2000, step: 1, unit: 'ms', default: 50, tuning: true },
    { key: 'straightIsForward', type: 'boolean', default: true },
  ],
  lightFields: [
    { key: 'output', type: 'choice', options: ['A', 'B', 'C', 'D'], default: 'A' },
    { key: 'power', type: 'number', min: 1, max: 100, step: 1, unit: '%', default: 100, tuning: true },
  ],
  sensorFields: [],
  deviceActions: ['pair'],
  driverActions: [],
  statuses: ['paired', 'notPaired'],
};
