// The status and the action buttons of a device, the same on the Drive and Settings pages.
import type { State } from '../../../server/src/controller.ts';
import type { DeviceConfig } from '../../../server/src/drivers/types.ts';
import { isReady } from '../device.ts';
import { t } from '../i18n/i18n.ts';
import type { Send } from '../useServer.ts';

/** The driver's status of a device, with its battery when it has one. */
export function DeviceStatusLine({ device, state }: { device: DeviceConfig; state: State }) {
  const status = state.devices[device.id];
  if (!status) return null;
  return (
    <p>
      {t(`drivers.${device.driver}.status.${status.status}`)}
      {status.battery != null && ` · ${t('battery', { percent: status.battery })}`}
    </p>
  );
}

/** The device's actions that fit its status. */
export function fittingActions(state: State, device: DeviceConfig): string[] {
  const driver = state.drivers.find(({ id }) => id === device.driver)!;
  const status = state.devices[device.id]?.status;
  return driver.deviceActions.filter((action) => !status || (driver.actionWhen?.[action]?.includes(status) ?? true));
}

/** The buttons for those actions, with what is running while the device is busy. */
export function DeviceActions({ device, state, send }: { device: DeviceConfig; state: State; send: Send }) {
  const busy = state.busy.includes(device.id);
  const label = (action: string) => {
    if (action === 'connect' && busy) return t('connecting');
    if (action === 'pair' && busy) return t('pairing');
    if (action === 'pair' && isReady(state, device.id)) return t('pairAgain');
    return t(`drivers.${device.driver}.actions.${action}`);
  };
  return fittingActions(state, device).map((action) => (
    <button
      key={action}
      type="button"
      disabled={busy}
      onClick={() => send({ type: 'deviceAction', deviceId: device.id, action })}
    >
      {label(action)}
    </button>
  ));
}
