// What the Drive page needs to know about a device.
import type { State } from '../../server/src/controller.ts';
import type { DeviceConfig } from '../../server/src/drivers/types.ts';
import { t } from './i18n/i18n.ts';

export function findDevice(state: State, id: string): DeviceConfig | undefined {
  return state.config.devices.find((device) => device.id === id);
}

/** Whether commands can be sent to the device now. */
export function isReady(state: State, id: string): boolean {
  return state.devices[id]?.ready ?? false;
}

export function deviceName(device: DeviceConfig): string {
  return device.name || t(`drivers.${device.driver}.name`);
}
