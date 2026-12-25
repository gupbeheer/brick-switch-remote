import type { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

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
