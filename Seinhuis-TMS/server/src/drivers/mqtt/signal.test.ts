import { connectAsync } from 'mqtt';
import { afterEach, expect, it } from 'vitest';
import type { Config } from '../../config.ts';
import { Controller } from '../../controller.ts';
import { emptyLayout } from '../../layout/layout.ts';
import type { Aspect, LightConfig } from '../types.ts';
import { startBroker } from './broker.ts';
import { MqttDriver } from './driver.ts';

// A signal with three LEDs on a board, from the controller to what the board gets.

const PASSWORD = 'board-password';
const led = (id: string, light: number): LightConfig => ({ id, name: id, deviceId: 'd1', settings: { light }, follow: { kind: 'manual' } });
const config: Config = {
  version: 5,
  drivers: { mqtt: { boardPassword: PASSWORD } },
  devices: [{ id: 'd1', name: 'Yard board', driver: 'mqtt', settings: { board: 'b1', answerMs: 2000 } }],
  trains: [],
  switches: [],
  lights: [led('green', 0), led('yellow', 1), led('red', 2)],
  sensors: [],
  signals: [{ id: 's1', name: 'Exit', lights: { go: 'green', caution: 'yellow', stop: 'red' }, mode: 'manual', rules: [] }],
  plans: [],
  engine: { marginMs: 2000 },
  pin: null,
};

let cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function setup() {
  const broker = await startBroker({
    port: 0, host: '127.0.0.1', serverPassword: 'server-token', boards: () => ({ names: new Set(['b1']), password: PASSWORD }),
  });
  cleanups.push(() => broker.close());
  const driver = new MqttDriver({ url: `mqtt://127.0.0.1:${broker.port}`, username: 'seinhuis-server', password: 'server-token' });
  const controller = new Controller({
    drivers: [driver], config, save: async () => {}, layout: emptyLayout(), saveLayout: async () => {},
  });
  await driver.start();
  cleanups.push(() => driver.close());
  return { controller, port: broker.port };
}

/** Like the firmware: dark at the start, and `online` right behind the subscription, without waiting. */
async function board(port: number) {
  const client = await connectAsync(`mqtt://127.0.0.1:${port}`, {
    username: 'b1', password: PASSWORD, reconnectPeriod: 0,
    will: { topic: 'seinhuis/b1/status', payload: Buffer.from('offline'), qos: 1, retain: true },
  });
  cleanups.push(() => client.endAsync(true));
  const on = new Set<number>();
  let most = 0;
  client.on('message', (topic, payload) => {
    const light = Number(topic.split('/')[3]);
    if (String(payload) === 'on') on.add(light);
    else on.delete(light);
    most = Math.max(most, on.size);
    client.publish(topic.replace(/set$/, 'state'), payload, { qos: 0, retain: true });
  });
  client.subscribe('seinhuis/b1/light/+/set', { qos: 1 });
  client.publish('seinhuis/b1/status', 'online', { qos: 0, retain: true });
  return { lit: () => [...on], most: () => most, drop: () => client.stream.destroy() };
}

it('shows each aspect with one LED, and stop from the start', async () => {
  const { controller, port } = await setup();
  const leds = await board(port);
  await expect.poll(leds.lit).toEqual([2]);
  for (const [aspect, light] of [['go', 0], ['caution', 1], ['stop', 2]] as [Aspect, number][]) {
    await controller.setSignal('s1', aspect);
    await expect.poll(leds.lit).toEqual([light]);
  }
  expect(leds.most()).toBe(1);
});

it('shows the right aspect on a board that restarts, also when it changed in the meantime', async () => {
  const { controller, port } = await setup();
  const first = await board(port);
  await controller.setSignal('s1', 'go');
  await expect.poll(first.lit).toEqual([0]);
  first.drop();
  await expect.poll(() => controller.state().lights[0]!.ready).toBe(false);
  const second = await board(port);
  await expect.poll(second.lit).toEqual([0]);

  second.drop();
  await expect.poll(() => controller.state().lights[0]!.ready).toBe(false);
  await controller.setSignal('s1', 'caution');
  const third = await board(port);
  await expect.poll(third.lit).toEqual([1]);
});
