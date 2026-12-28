import type { Controller } from './controller.ts';

/** How long the stop packet stays on the air before the process ends. */
const STOP_ON_AIR_MS = 500;
/** A hub that does not answer must not keep the server from ending. */
const SHUTDOWN_TIMEOUT_MS = 5000;

/** Stops everything and ends the process with the given code. Only the first call does anything. */
export function createShutdown(deps: {
  controller: Pick<Controller, 'stopAll' | 'lightsOff' | 'close'>;
  server: { close(): Promise<void> };
  exit: (code: number) => void;
}): (code: number) => Promise<void> {
  const { controller, server, exit } = deps;
  let stopping = false;
  return async (code) => {
    // npm passes a signal on, so one Ctrl-C can arrive twice.
    if (stopping) return;
    stopping = true;
    const late = setTimeout(() => exit(1), SHUTDOWN_TIMEOUT_MS);
    try {
      // Both start right away, so no command gets in after the stop.
      await Promise.all([controller.stopAll('shutdown'), server.close()]);
      // After the stop, so nothing that moves waits for a light; it settles within 1 s too.
      await controller.lightsOff();
      await new Promise((resolve) => setTimeout(resolve, STOP_ON_AIR_MS));
      await controller.close();
    } finally {
      clearTimeout(late);
      exit(code);
    }
  };
}
