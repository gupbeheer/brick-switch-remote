import { mkdir } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig } from './config.ts';
import { Controller } from './controller.ts';
import { driverInfos } from './drivers/index.ts';
import type { Driver } from './drivers/types.ts';
import { SimulatedDriver } from './drivers/simulated/driver.ts';
import { systemClock } from './engine/positions.ts';
import { ScaledClock } from './engine/scaledClock.ts';
import { loadLayout, saveLayout } from './layout/layout.ts';
import { startServer } from './server.ts';
import { createShutdown } from './shutdown.ts';
import { dataDir, mqttBoards, serverUrls, simulateMode, simulationDir } from './startup.ts';

const simulate = simulateMode(process.env);
// Test mode has a folder of its own: the real config and layout are never read or written.
const dir = simulate ? simulationDir(dataDir(process.env)) : dataDir(process.env);
const infos = driverInfos(simulate);
const configPath = join(dir, 'config.json');
const layoutPath = join(dir, 'layout.json');
await mkdir(dir, { recursive: true });
const { layout, warning } = await loadLayout(layoutPath);

const loaded = await loadConfig(configPath, infos);
/** The saved config, for the broker to check board logins against. */
let config = loaded.config;
/** Lines for the console once the server runs: how the drivers came up. */
const notes: string[] = [];

/** The real drivers. Loaded only outside test mode, so that test mode loads no hardware code at all. */
async function realDrivers(): Promise<Driver[]> {
  const [{ ASeriesDriver }, { createMqtt, MqttDriver }, { PoweredUpDriver }, { createAdvertiser }, { PoweredUpHubs }, { PacketQueue }, { SharedRadio }, { XinlijieDriver }, { JmcDriver }, { NobleJmcHubs }, { ScanPause }] =
    await Promise.all([
      import('./drivers/aseries/driver.ts'),
      import('./drivers/mqtt/driver.ts'),
      import('./drivers/poweredUp/driver.ts'),
      import('./hardware/createAdvertiser.ts'),
      import('./hardware/hubs.ts'),
      import('./hardware/packetQueue.ts'),
      import('./hardware/sharedRadio.ts'),
      import('./drivers/xinlijie/driver.ts'),
      import('./drivers/jmc/driver.ts'),
      import('./hardware/jmcHubs.ts'),
      import('./hardware/scanPause.ts'),
    ]);
  let mqttFailed = false;
  const mqtt = await createMqtt(process.env, () => mqttBoards(config)).catch((error: unknown) => {
    mqttFailed = true;
    console.error('MQTT:', error instanceof Error ? error.message : error);
    // It still holds the MQTT devices; starting it reports why they stay offline.
    const unused = new MqttDriver({ url: '', username: '', password: '' });
    return Object.assign(unused, { start: () => Promise.reject(error) });
  });
  // An outside broker's URL may hold its password, so it is not printed.
  if (process.env.MQTT_URL) notes.push('MQTT: outside broker');
  else if (!mqttFailed) notes.push(`MQTT port: ${process.env.MQTT_PORT || 1883}`);
  // Both kinds of broadcast boxes send through the same adapter.
  const radio = new SharedRadio(createAdvertiser());
  const poweredUpHubs = new PoweredUpHubs();
  const jmcHubs = new NobleJmcHubs();
  // Neither kind of hub is scanned for while a switch is thrown on any box.
  const pause = new ScanPause();
  pause.onChange((paused) => {
    poweredUpHubs.pauseScan(paused);
    jmcHubs.pauseScan(paused);
  });
  return [
    new PoweredUpDriver(poweredUpHubs),
    new JmcDriver(jmcHubs, pause),
    new ASeriesDriver(new PacketQueue(radio.port()), pause),
    new XinlijieDriver(new PacketQueue(radio.port()), pause),
    mqtt,
  ];
}

/** Test mode's only driver; the simulation fires its sensors. */
const simulated = simulate ? new SimulatedDriver() : null;
/** Test mode: the engine and the simulated sensors share this clock. */
const clock = simulate ? new ScaledClock(systemClock) : null;

const controller = new Controller({
  config,
  drivers: simulated ? [simulated] : await realDrivers(),
  save: async (next) => {
    await saveConfig(configPath, next, infos);
    config = next;
  },
  layout,
  layoutWarning: warning,
  saveLayout: (next) => saveLayout(layoutPath, next),
  simulation: simulated && clock ? { clock, hit: (id) => simulated.hit(id) } : undefined,
});
if (loaded.warning) controller.report(loaded.warning);
const server = await startServer({
  controller,
  port: Number(process.env.PORT ?? 8080),
  webDir: fileURLToPath(new URL('../../web/dist', import.meta.url)),
});

const shutdown = createShutdown({ controller, server, exit: (code) => process.exit(code) });
// SIGHUP: the terminal that runs the server was closed.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void shutdown(0));
// A crash must not leave a train running. An unhandled rejection arrives here too.
process.on('uncaughtException', (error) => {
  console.error(error);
  void shutdown(1);
});

if (simulate) console.log('Test mode: no hardware is used');
console.log('Seinhuis TMS on:');
for (const url of serverUrls(server.port, hostname(), networkInterfaces())) console.log(`  ${url}`);
for (const note of notes) console.log(note);
// Not awaited: an outside broker that is away must not keep the page from being served.
void controller.start();
