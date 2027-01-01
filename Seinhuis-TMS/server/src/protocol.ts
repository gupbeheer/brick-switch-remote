import type { Position, State } from './controller.ts';
import type {
  Aspect, DeviceConfig, LightConfig, SensorConfig, Settings, SignalConfig, SwitchConfig, TrainConfig,
  TimingKey,
} from './drivers/types.ts';
import type { Point } from './layout/geometry.ts';
import { SPEED_UPS, type SpeedUp } from './engine/scaledClock.ts';
import { ASPECTS } from './lights.ts';

export const MARKS = ['start', 'passing', 'atStop', 'stop'] as const;
export type Mark = (typeof MARKS)[number];

export type ClientMessage =
  | { type: 'auth'; pin: string }
  | { type: 'setSpeed'; trainId: string; percent: number }
  | { type: 'stopAll' }
  | { type: 'throwSwitch'; switchId: string; position: Position }
  | { type: 'setSwitchPosition'; switchId: string; position: Position }
  | { type: 'deviceAction'; deviceId: string; action: string }
  | { type: 'driverAction'; driver: string; action: string }
  | { type: 'saveTrain'; train: TrainConfig }
  | { type: 'deleteTrain'; id: string }
  | { type: 'saveSwitch'; switch: SwitchConfig }
  | { type: 'deleteSwitch'; id: string }
  | { type: 'saveDevice'; device: DeviceConfig }
  | { type: 'deleteDevice'; id: string }
  | { type: 'saveDriverSettings'; driver: string; settings: Settings }
  | { type: 'setPin'; pin: string | null }
  | { type: 'dismissError'; index: number }
  | { type: 'saveLayout'; layout: unknown; baseVersion: number }
  | { type: 'setManualSwitch'; x: number; y: number; position: Position }
  | { type: 'setLight'; lightId: string; on: boolean }
  | { type: 'setSignal'; signalId: string; aspect: Aspect }
  | { type: 'saveLight'; light: LightConfig }
  | { type: 'deleteLight'; id: string }
  | { type: 'saveSignal'; signal: SignalConfig }
  | { type: 'deleteSignal'; id: string }
  | { type: 'placeTrain'; trainId: string; blockId: string; x: number; y: number; toward: Point }
  | { type: 'unplaceTrain'; trainId: string }
  | { type: 'startPlan'; trainId: string }
  | { type: 'pausePlan'; trainId: string }
  | { type: 'resumePlan'; trainId: string }
  | { type: 'stopPlan'; trainId: string }
  | { type: 'savePlan'; plan: unknown }
  | { type: 'deletePlan'; trainId: string }
  | { type: 'calibrate'; trainId: string; mark: Mark }
  | { type: 'confirmManualSwitch'; trainId: string }
  | { type: 'saveEngineSettings'; marginMs: number }
  | { type: 'setSpeedUp'; factor: SpeedUp }
  | { type: 'estimateTimings'; trainId: string; cellsPerSecond: number }
  | { type: 'saveSensor'; sensor: SensorConfig }
  | { type: 'deleteSensor'; id: string }
  | { type: 'acceptSuggestion'; trainId: string }
  | { type: 'dismissSuggestion'; trainId: string }
  | { type: 'adjustTiming'; trainId: string; timing: TimingKey; byMs: number }
  | { type: 'setSpeedError'; trainId: string; percent: number };

export type ServerMessage =
  | { type: 'state'; state: State }
  /** `pinChanged`: this browser was signed out, so a PIN it remembers is no longer the right one. */
  | { type: 'authRequired'; pinChanged?: true }
  /** Sent regularly: a client that hears nothing for a while knows the connection is dead. */
  | { type: 'heartbeat' }
  | { type: 'error'; message: string };

/** Room for a full 64 x 64 layout. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

type Check = (value: unknown) => boolean;

const string: Check = (value) => typeof value === 'string';
const number: Check = (value) => typeof value === 'number' && Number.isFinite(value);
const integer: Check = (value) => Number.isInteger(value);
const position: Check = (value) => value === 'straight' || value === 'turn';
const boolean: Check = (value) => typeof value === 'boolean';
const aspect: Check = (value) => (ASPECTS as readonly unknown[]).includes(value);
const pin: Check = (value) => value === null || typeof value === 'string';
// The controller checks the whole layout, and all settings, before it saves.
const object: Check = (value) => typeof value === 'object' && value !== null;
// The id is all that is needed here; the controller checks the rest before it saves.
const item: Check = (value) => typeof (value as { id?: unknown } | null | undefined)?.id === 'string';
const plan: Check = (value) => object(value) && typeof (value as { trainId?: unknown }).trainId === 'string';
const point: Check = (value) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 7;
const mark: Check = (value) => (MARKS as readonly unknown[]).includes(value);
const speedUp: Check = (value) => (SPEED_UPS as readonly unknown[]).includes(value);

const fields: Record<ClientMessage['type'], Record<string, Check>> = {
  auth: { pin: string },
  setSpeed: { trainId: string, percent: number },
  stopAll: {},
  throwSwitch: { switchId: string, position },
  setSwitchPosition: { switchId: string, position },
  deviceAction: { deviceId: string, action: string },
  driverAction: { driver: string, action: string },
  saveTrain: { train: item },
  deleteTrain: { id: string },
  saveSwitch: { switch: item },
  deleteSwitch: { id: string },
  saveDevice: { device: item },
  deleteDevice: { id: string },
  saveDriverSettings: { driver: string, settings: object },
  setPin: { pin },
  dismissError: { index: number },
  saveLayout: { layout: object, baseVersion: number },
  setManualSwitch: { x: integer, y: integer, position },
  setLight: { lightId: string, on: boolean },
  setSignal: { signalId: string, aspect },
  saveLight: { light: item },
  deleteLight: { id: string },
  saveSignal: { signal: item },
  deleteSignal: { id: string },
  placeTrain: { trainId: string, blockId: string, x: integer, y: integer, toward: point },
  unplaceTrain: { trainId: string },
  startPlan: { trainId: string },
  pausePlan: { trainId: string },
  resumePlan: { trainId: string },
  stopPlan: { trainId: string },
  savePlan: { plan },
  deletePlan: { trainId: string },
  calibrate: { trainId: string, mark },
  confirmManualSwitch: { trainId: string },
  saveEngineSettings: { marginMs: number },
  setSpeedUp: { factor: speedUp },
  // The controller checks the range.
  estimateTimings: { trainId: string, cellsPerSecond: number },
  saveSensor: { sensor: item },
  deleteSensor: { id: string },
  acceptSuggestion: { trainId: string },
  dismissSuggestion: { trainId: string },
  // The controller looks the time up and checks the range.
  adjustTiming: { trainId: string, timing: object, byMs: integer },
  // The controller checks the range and the steps.
  setSpeedError: { trainId: string, percent: number },
};

/** Throws an `Error` with the reason. The reason never quotes the message, which may hold the PIN. */
export function parseClientMessage(raw: string): ClientMessage {
  if (Buffer.byteLength(raw) > MAX_MESSAGE_BYTES) throw new Error('message too large');
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    throw new Error('not JSON');
  }
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    throw new Error('not an object');
  }
  const values = message as Record<string, unknown>;
  const type = values.type;
  if (typeof type !== 'string' || !Object.hasOwn(fields, type)) throw new Error('unknown type');
  for (const [field, check] of Object.entries(fields[type as ClientMessage['type']])) {
    if (!check(values[field])) throw new Error(`${type}: missing or invalid ${field}`);
  }
  return message as ClientMessage;
}
