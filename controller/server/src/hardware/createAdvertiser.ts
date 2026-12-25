import type { Advertiser } from './advertiser.ts';
import { BlenoAdvertiser } from './blenoAdvertiser.ts';
import { BluezAdvertiser } from './bluezAdvertiser.ts';

// On Linux bleno needs an adapter of its own, so BlueZ is the default there.
export function createAdvertiser(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Advertiser {
  if (platform === 'darwin') return new BlenoAdvertiser();
  if (platform === 'linux') {
    return env.SEINHUIS_ADVERTISER === 'bleno' ? new BlenoAdvertiser() : new BluezAdvertiser();
  }
  throw new Error('unsupported platform');
}
