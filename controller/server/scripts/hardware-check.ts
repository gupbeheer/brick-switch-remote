// Runs Powered Up trains and an A Series switch together, to see whether this machine's
// Bluetooth can do both. Run from controller/, in a terminal with Bluetooth access:
//   node server/scripts/hardware-check.ts [hubCount=3] [seconds=30]
import { ASeriesDriver } from '../src/drivers/aseries/driver.ts';
import { PoweredUpDriver } from '../src/drivers/poweredUp/driver.ts';
import type { DeviceConfig, Driver, SwitchConfig, TrainConfig } from '../src/drivers/types.ts';
import { createAdvertiser } from '../src/hardware/createAdvertiser.ts';
import { PoweredUpHubs } from '../src/hardware/hubs.ts';
import { PacketQueue } from '../src/hardware/packetQueue.ts';

const TRAIN_PERCENT = 30;
const POWER = 60;
const PULSE_MS = 50;
const PULSE_EVERY_MS = 3000;
/** How long the stop packet stays on the air before the process ends. */
const STOP_ON_AIR_MS = 500;
/** A hub or radio that does not answer must not keep the check from ending. */
const STOP_TIMEOUT_MS = 5000;

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface HardwareCheck {
  hubCount: number;
  seconds: number;
  trains: Driver; // Powered Up
  points: Driver; // A Series
  clock: Clock;
  /** Aborted with an Error for a failure, with anything else on a request to end. */
  signal: AbortSignal;
  log(line: string): void;
}

export function parseArgs(args: string[]): { hubCount: number; seconds: number } {
  const [hubCount = 3, seconds = 30] = args.map(Number);
  if (args.length > 2 || !Number.isInteger(hubCount) || hubCount < 1 || !(seconds > 0)) {
    throw new Error('usage: hardware-check.ts [hubCount=3] [seconds=30]');
  }
  return { hubCount, seconds };
}

/** Runs the check and stops everything again. Returns the exit code. */
export async function runHardwareCheck(check: HardwareCheck): Promise<number> {
  const { hubCount, seconds, trains, points, clock, log } = check;
  const box: DeviceConfig = { id: 'box', name: 'A Series box', driver: 'aseries', settings: {} };
  const point: SwitchConfig = {
    id: 'point',
    name: 'Switch',
    deviceId: box.id,
    settings: { output: 'A', power: POWER, ms: PULSE_MS, straightIsForward: true },
  };
  const hubs: DeviceConfig[] = [];
  const running: TrainConfig[] = [];
  const times: number[] = [];
  let failed = false;

  const fail = (message: string) => {
    failed = true;
    log(`Error: ${message}`);
  };

  // Ends the sequence, on request or because something failed.
  const end = new AbortController();
  const requested = () => end.abort(check.signal.reason);
  if (check.signal.aborted) requested();
  else check.signal.addEventListener('abort', requested, { once: true });

  /** Runs one step, and gives up on it as soon as the check ends. */
  function step<T>(work: () => Promise<T>): Promise<T> {
    end.signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const ended = () => reject(end.signal.reason);
      end.signal.addEventListener('abort', ended, { once: true });
      void work()
        .then(resolve, reject)
        .finally(() => end.signal.removeEventListener('abort', ended));
    });
  }

  let found = () => {};
  trains.onChange(() => found());
  trains.onFault?.((fault) => {
    // A lost hub ends the check; a failed stop is only reported.
    if (fault.stopAll && !end.signal.aborted) end.abort(new Error(fault.message));
    else fail(fault.message);
  });
  points.configure({ settings: {}, devices: [box], trains: [], switches: [point] });

  async function sequence(): Promise<void> {
    log(`Scanning for ${hubCount} hubs. Switch them on now.`);
    await step(() => trains.driverAction('scan'));
    while (hubs.length < hubCount) {
      const hub = trains.status().found.find(({ id }) => !hubs.some((item) => item.id === id));
      if (!hub) {
        await step(() => new Promise<void>((resolve) => (found = resolve)));
        continue;
      }
      hubs.push({ id: hub.id, name: hub.name, driver: 'poweredUp', settings: { hubId: hub.id } });
      running.push({ id: hub.id, name: hub.name, deviceId: hub.id, settings: { port: 'A' } });
      trains.configure({ settings: {}, devices: hubs, trains: running, switches: [] });
      await step(() => trains.deviceAction(hub.id, 'connect'));
      log(`Connected: ${hub.name} (${hub.id})`);
    }
    // Ends the scan.
    await step(() => trains.close());

    log('Pairing… switch the box on now');
    await step(() => points.deviceAction(box.id, 'pair'));
    log('Pairing sent.');

    await step(() => Promise.all(running.map((train) => trains.setSpeed(train, TRAIN_PERCENT))));
    log(`Trains at ${TRAIN_PERCENT} %. Pulsing the switch for ${seconds} s. Ctrl-C stops.`);

    const stopAt = clock.now() + seconds * 1000;
    for (let next = clock.now(); next < stopAt; next += PULSE_EVERY_MS) {
      const wait = next - clock.now();
      if (wait > 0) await step(() => clock.sleep(wait));
      const forward = times.length % 2 === 0;
      const started = clock.now();
      await step(() => points.throwSwitch(point, forward ? 'straight' : 'turn'));
      const took = Math.round(clock.now() - started);
      times.push(took);
      log(`Pulse ${forward ? '+' : '-'}${POWER}: ${took} ms on air`);
    }
    await step(() => clock.sleep(Math.max(0, stopAt - clock.now())));
  }

  try {
    await sequence();
  } catch (error) {
    if (error instanceof Error) fail(error.message);
    else log('Interrupted.');
  }

  const connected = Object.values(trains.status().devices).filter((device) => device.ready).length;
  log('Stopping.');
  const stop = async () => {
    const results = await Promise.allSettled([points.stopAll(), trains.stopAll()]);
    for (const result of results) {
      if (result.status === 'rejected') fail(`could not stop: ${(result.reason as Error).message}`);
    }
    await trains.close();
    await clock.sleep(STOP_ON_AIR_MS);
    return true;
  };
  if (!(await Promise.race([stop(), clock.sleep(STOP_TIMEOUT_MS).then(() => false)]))) {
    fail('stopping timed out');
  }

  log(`Hubs still connected: ${connected} of ${hubCount}`);
  log(`Pulses sent: ${times.length}`);
  if (times.length > 0) {
    const average = Math.round(times.reduce((sum, time) => sum + time, 0) / times.length);
    log(`Pulse time min/avg/max: ${Math.min(...times)}/${average}/${Math.max(...times)} ms`);
  }
  return failed ? 1 : 0;
}

if (import.meta.main) {
  let args: { hubCount: number; seconds: number };
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  const end = new AbortController();
  // Kept installed: npm passes a signal on, so one Ctrl-C can arrive twice.
  process.on('SIGINT', () => end.abort('interrupted'));
  process.on('SIGTERM', () => end.abort('interrupted'));
  // Errors thrown by the Bluetooth libraries outside any call must not leave trains running.
  const crashed = (error: unknown) => {
    console.error(error);
    end.abort(error instanceof Error ? error : new Error(String(error)));
    process.exitCode = 1;
  };
  process.on('uncaughtException', crashed);
  process.on('unhandledRejection', crashed);

  const code = await runHardwareCheck({
    ...args,
    // Built as in main.ts, so the same environment variables work.
    trains: new PoweredUpDriver(new PoweredUpHubs()),
    points: new ASeriesDriver(new PacketQueue(createAdvertiser())),
    clock: {
      now: () => performance.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    signal: end.signal,
    log: (line) => console.log(line),
  });
  process.exit(code || Number(process.exitCode ?? 0));
}
