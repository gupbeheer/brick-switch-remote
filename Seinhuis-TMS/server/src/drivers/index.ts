import { ASERIES_INFO } from './aseries/info.ts';
import { JMC_INFO } from './jmc/info.ts';
import { MQTT_INFO } from './mqtt/info.ts';
import { POWERED_UP_INFO } from './poweredUp/info.ts';
import { SIMULATED_INFO } from './simulated/info.ts';
import { XINLIJIE_INFO } from './xinlijie/info.ts';
import type { DriverInfo } from './types.ts';

/** The drivers there are. Adding one is a folder next to this file and a line here. */
export const DRIVER_INFOS: readonly DriverInfo[] = [POWERED_UP_INFO, JMC_INFO, ASERIES_INFO, XINLIJIE_INFO, MQTT_INFO];

/** The drivers to offer: in test mode only the Simulated one, which is not offered otherwise. */
export function driverInfos(simulate: boolean): readonly DriverInfo[] {
  return simulate ? [SIMULATED_INFO] : DRIVER_INFOS;
}
