import type { DriverInfo } from '../types.ts';

/** Trains on Powered Up hubs (88009). */
export const POWERED_UP_INFO: DriverInfo = {
  id: 'poweredUp',
  roles: ['train'],
  driverFields: [],
  deviceFields: [{ key: 'hubId', type: 'found', default: '' }],
  trainFields: [{ key: 'port', type: 'choice', options: ['A', 'B'], default: 'A' }],
  switchFields: [],
  lightFields: [],
  sensorFields: [],
  deviceActions: ['connect'],
  actionWhen: { connect: ['disconnected'] },
  driverActions: ['scan'],
  statuses: ['connected', 'disconnected'],
};
