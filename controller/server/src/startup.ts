import type { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.ts';

/** `controller/server/data`, wherever the server is started from. */
export function defaultDataDir(): string {
  return fileURLToPath(new URL('../data', import.meta.url));
}

export function dataDir(env: NodeJS.ProcessEnv): string {
  return env.DATA_DIR || defaultDataDir();
}

/** The addresses to open the web page on. The Host check in server.ts has to accept them. */
export function serverUrls(
  port: number,
  hostname: string,
  interfaces: ReturnType<typeof networkInterfaces>,
): string[] {
  const addresses = Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address }) => address);
  const hosts = ['localhost', `${hostname.replace(/\.local$/i, '')}.local`, ...addresses];
  return hosts.map((host) => `http://${host}:${port}`);
}

/** The boards that may log in to the built-in MQTT broker, and their password ('' when none is set). */
export function mqttBoards(config: Config): { names: Set<string>; password: string } {
  const boards = config.devices.filter((device) => device.driver === 'mqtt');
  return {
    names: new Set(boards.map((device) => String(device.settings.board))),
    password: String(config.drivers.mqtt?.boardPassword ?? ''),
  };
}
