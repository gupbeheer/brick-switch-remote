import { mkdir } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig } from './config.ts';
import { Controller } from './controller.ts';
import { createAdvertiser } from './hardware/createAdvertiser.ts';
import { PoweredUpHubs } from './hardware/hubs.ts';
import { PacketQueue } from './hardware/packetQueue.ts';
import { loadLayout, saveLayout } from './layout/layout.ts';
import { startServer } from './server.ts';
import { dataDir, serverUrls } from './startup.ts';

/** How long the stop packet stays on the air before the process ends. */
const STOP_ON_AIR_MS = 500;
/** A hub that does not answer must not keep the server from ending. */
const SHUTDOWN_TIMEOUT_MS = 5000;

const dir = dataDir(process.env);
const configPath = join(dir, 'config.json');
const layoutPath = join(dir, 'layout.json');
await mkdir(dir, { recursive: true });
const { layout, warning } = await loadLayout(layoutPath);

const controller = new Controller({
  config: await loadConfig(configPath),
  queue: new PacketQueue(createAdvertiser()),
  hubs: new PoweredUpHubs(),
  save: (config) => saveConfig(configPath, config),
  layout,
  layoutWarning: warning,
  saveLayout: (next) => saveLayout(layoutPath, next),
});
const server = await startServer({
  controller,
  port: Number(process.env.PORT ?? 8080),
  webDir: fileURLToPath(new URL('../../web/dist', import.meta.url)),
});

let stopping = false;
async function shutdown(): Promise<void> {
  // npm passes a signal on, so one Ctrl-C can arrive twice.
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS);
  // Both start right away, so no command gets in after the stop.
  await Promise.all([controller.stopAll('shutdown'), server.close()]);
  await sleep(STOP_ON_AIR_MS);
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

console.log('Seinhuis TMS on:');
for (const url of serverUrls(server.port, hostname(), networkInterfaces())) console.log(`  ${url}`);
