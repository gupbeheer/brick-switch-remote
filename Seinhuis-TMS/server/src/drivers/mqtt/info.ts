import type { DriverInfo } from '../types.ts';

/** Switches, lights and sensors on boards that speak MQTT, such as an ESP32. */
export const MQTT_INFO: DriverInfo = {
  id: 'mqtt',
  roles: ['switch', 'light', 'sensor'],
  driverFields: [{ key: 'boardPassword', type: 'text', pattern: '.{8,64}', maxLength: 64, default: '', secret: true }],
  deviceFields: [
    { key: 'board', type: 'text', pattern: '[a-z0-9-]{1,32}', maxLength: 32, default: '' },
    { key: 'answerMs', type: 'number', min: 500, max: 10000, step: 100, unit: 'ms', default: 2000 },
  ],
  trainFields: [],
  switchFields: [{ key: 'index', type: 'number', min: 0, max: 31, step: 1, default: 0 }],
  // Not `index`: labels go by key, and the light form shares its labels with the switch form.
  lightFields: [{ key: 'light', type: 'number', min: 0, max: 31, step: 1, default: 0 }],
  sensorFields: [{ key: 'index', type: 'number', min: 0, max: 31, step: 1, default: 0 }],
  deviceActions: [],
  driverActions: [],
  statuses: ['online', 'offline'],
};
