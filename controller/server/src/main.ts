import { mkdir } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig } from './config.ts';
import { Controller } from './controller.ts';
import { ASeriesDriver } from './drivers/aseries/driver.ts';
import { DRIVER_INFOS } from './drivers/index.ts';
import { createMqtt, MqttDriver } from './drivers/mqtt/driver.ts';
import { PoweredUpDriver } from './drivers/poweredUp/driver.ts';
import { createAdvertiser } from './hardware/createAdvertiser.ts';
import { PoweredUpHubs } from './hardware/hubs.ts';
import { PacketQueue } from './hardware/packetQueue.ts';
import { loadLayout, saveLayout } from './layout/layout.ts';
import { startServer } from './server.ts';
import { dataDir, mqttBoards, serverUrls } from './startup.ts';

/** How long the stop packet stays on the air before the process ends. */
const STOP_ON_AIR_MS = 500;
/** A hub that does not answer must not keep the server from ending. */
const SHUTDOWN_TIMEOUT_MS = 5000;

const dir = dataDir(process.env);
const configPath = join(dir, 'config.json');
const layoutPath = join(dir, 'layout.json');
await mkdir(dir, { recursive: true });
const { layout, warning } = await loadLayout(layoutPath);

const loaded = await loadConfig(configPath, DRIVER_INFOS);
/** The saved config, for the broker to check board logins against. */
let config = loaded.config;
let mqttFailed = false;
const mqtt = await createMqtt(process.env, () => mqttBoards(config)).catch((error: unknown) => {
  mqttFailed = true;
  console.error('MQTT:', error instanceof Error ? error.message : error);
  // It still holds the MQTT devices; starting it reports why they stay offline.
  const unused = new MqttDriver({ url: '', username: '', password: '' });
  return Object.assign(unused, { start: () => Promise.reject(error) });
});

const controller = new Controller({
  config,
  drivers: [new PoweredUpDriver(new PoweredUpHubs()), new ASeriesDriver(new PacketQueue(createAdvertiser())), mqtt],
  save: async (next) => {
    await saveConfig(configPath, next, DRIVER_INFOS);
    config = next;
  },
  layout,
  layoutWarning: warning,
  saveLayout: (next) => saveLayout(layoutPath, next),
});
if (loaded.warning) controller.report(loaded.warning);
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
  await controller.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

console.log('Seinhuis TMS on:');
for (const url of serverUrls(server.port, hostname(), networkInterfaces())) console.log(`  ${url}`);
// An outside broker's URL may hold its password, so it is not printed.
if (process.env.MQTT_URL) console.log('MQTT: outside broker');
else if (!mqttFailed) console.log(`MQTT port: ${process.env.MQTT_PORT || 1883}`);
// Not awaited: an outside broker that is away must not keep the page from being served.
void controller.start();
