import type { DriverInfo } from '../types.ts';

/** Switches, trains and lights on JG_JMC hubs (XP Block app, such as the XC-5). */
export const JMC_INFO: DriverInfo = {
  id: 'jmc',
  roles: ['train', 'switch', 'light'],
  driverFields: [],
  deviceFields: [
    { key: 'hubId', type: 'found', default: '' },
    { key: 'outputs', type: 'choice', options: ['6', '4'], default: '6' },
  ],
  trainFields: [
    { key: 'output', type: 'choice', options: ['A', 'B', 'C', 'D', 'E', 'F'], default: 'A' },
    { key: 'reverse', type: 'boolean', default: false },
  ],
  switchFields: [
    { key: 'output', type: 'choice', options: ['A', 'B', 'C', 'D', 'E', 'F'], default: 'A' },
    { key: 'power', type: 'number', min: 1, max: 100, step: 1, unit: '%', default: 60, tuning: true },
    { key: 'ms', type: 'number', min: 10, max: 2000, step: 1, unit: 'ms', default: 100, tuning: true },
    { key: 'straightIsForward', type: 'boolean', default: true },
  ],
  lightFields: [
    { key: 'output', type: 'choice', options: ['A', 'B', 'C', 'D', 'E', 'F'], default: 'A' },
    { key: 'power', type: 'number', min: 1, max: 100, step: 1, unit: '%', default: 100, tuning: true },
  ],
  sensorFields: [],
  deviceActions: ['connect'],
  actionWhen: { connect: ['disconnected'] },
  driverActions: ['scan'],
  statuses: ['connected', 'disconnected'],
};
