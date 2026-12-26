import { ASERIES_INFO } from './aseries/info.ts';
import { MQTT_INFO } from './mqtt/info.ts';
import { POWERED_UP_INFO } from './poweredUp/info.ts';
import type { DriverInfo } from './types.ts';

/** The drivers there are. Adding one is a folder next to this file and a line here. */
export const DRIVER_INFOS: readonly DriverInfo[] = [POWERED_UP_INFO, ASERIES_INFO, MQTT_INFO];
