import type { DriverInfo } from '../types.ts';

/** Stands in for all hardware in test mode. */
export const SIMULATED_INFO: DriverInfo = {
  id: 'simulated',
  roles: ['train', 'switch', 'light'],
  driverFields: [],
  deviceFields: [],
  trainFields: [],
  switchFields: [],
  lightFields: [],
  sensorFields: [],
  deviceActions: [],
  driverActions: [],
  statuses: ['online'],
};
