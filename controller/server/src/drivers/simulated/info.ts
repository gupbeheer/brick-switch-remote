import type { DriverInfo } from '../types.ts';

/** Stands in for all hardware in test mode. */
export const SIMULATED_INFO: DriverInfo = {
  id: 'simulated',
  roles: ['train', 'switch', 'light', 'sensor'],
  driverFields: [],
  deviceFields: [],
  trainFields: [],
  switchFields: [],
  lightFields: [],
  sensorFields: [{ key: 'broken', type: 'boolean', default: false, tuning: true }],
  deviceActions: [],
  driverActions: [],
  statuses: ['online'],
};
