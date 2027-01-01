import { createServer, type Server } from 'node:net';
import { Aedes } from 'aedes';
import { connectAsync, type MqttClient } from 'mqtt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeviceConfig, DriverConfig, LightConfig, SensorConfig, SwitchConfig } from '../types.ts';
import { driverContract } from '../contract.ts';
import { startBroker } from './broker.ts';
import { createMqtt, MqttDriver } from './driver.ts';
import { MQTT_INFO } from './info.ts';

// createMqtt's built-in broker listens on every interface; in tests it stays on this machine.
const started: { port: number; serverPassword: string }[] = [];
vi.mock('./broker.ts', async (original) => {
  const real = await original<typeof import('./broker.ts')>();
  return {
    ...real,
    startBroker: (options: Parameters<typeof real.startBroker>[0]) => {
      started.push(options);
      return real.startBroker({ host: '127.0.0.1', ...options });
    },
  };
});

const PASSWORD = 'board-password';
const device: DeviceConfig = { id: 'd1', name: 'Yard board', driver: 'mqtt', settings: { board: 'b1', answerMs: 500 } };
const west: SwitchConfig = { id: 's1', name: 'West switch', deviceId: 'd1', settings: { index: 3 } };
const config: DriverConfig = { settings: { boardPassword: PASSWORD }, devices: [device], trains: [], switches: [west], lights: [], sensors: [] };
const gate: SensorConfig = { id: 'g1', name: 'Gate', deviceId: 'd1', settings: { debounceMs: 2000, index: 3 } };
const red: LightConfig = { id: 'l1', name: 'Red', deviceId: 'd1', settings: { light: 2 }, follow: { kind: 'manual' } };
const boards = () => ({ names: new Set(['b1']), password: PASSWORD });

let cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function broker() {
  const running = await startBroker({ port: 0, host: '127.0.0.1', serverPassword: 'server-token', boards });
  cleanups.push(() => running.close());
  return running;
}

const clientOptions = (port: number) => ({ url: `mqtt://127.0.0.1:${port}`, username: 'seinhuis-server', password: 'server-token' });

async function driver(port: number, settings = config) {
  const made = new MqttDriver(clientOptions(port));
  const positions: [string, string | null][] = [];
  made.onPosition((id, position) => positions.push([id, position]));
  made.configure(settings);
  await made.start();
  cleanups.push(() => made.close());
  return { driver: made, positions };
}

/** A fake board: retained `online` with `offline` as its last will; collects the `set` messages. */
async function board(port: number) {
  const client: MqttClient = await connectAsync(`mqtt://127.0.0.1:${port}`, {
    username: 'b1',
    password: PASSWORD,
    reconnectPeriod: 0,
    will: { topic: 'seinhuis/b1/status', payload: Buffer.from('offline'), qos: 1, retain: true },
  });
  cleanups.push(() => client.endAsync(true));
  const sets: { topic: string; payload: string; qos: number; retain: boolean }[] = [];
  let answers = true;
  client.on('message', (topic, payload, packet) => {
    sets.push({ topic, payload: String(payload), qos: packet.qos, retain: packet.retain });
    if (answers && topic.includes('/light/')) client.publish(topic.replace(/set$/, 'state'), payload, { qos: 0, retain: true });
  });
  await client.subscribeAsync(['seinhuis/b1/switch/+/set', 'seinhuis/b1/light/+/set'], { qos: 1 });
  const publish = (topic: string, payload: string) => client.publishAsync(`seinhuis/b1/${topic}`, payload, { qos: 1, retain: true });
  return {
    sets,
    online: () => publish('status', 'online'),
    state: (index: number, value: string) => publish(`switch/${index}/state`, value),
    offline: () => publish('status', 'offline'),
    /** From now on it does not say that it switched a light. */
    silence: () => (answers = false),
    drop: () => client.stream.destroy(),
  };
}

const status = (made: MqttDriver) => made.status().devices['d1'];

async function ready() {
  const { port } = await broker();
  const made = await driver(port);
  const fake = await board(port);
  await fake.online();
  await expect.poll(() => status(made.driver)?.ready).toBe(true);
  return { ...made, fake, port };
}

driverContract('mqtt', async () => {
  const running = await startBroker({ port: 0, host: '127.0.0.1', serverPassword: 'server-token', boards });
  return { driver: new MqttDriver(clientOptions(running.port)), config, cleanup: () => running.close() };
});

describe('MQTT driver', () => {
  it('has the MQTT info and accepts its config', async () => {
    const made = new MqttDriver(clientOptions(1));
    expect(made.info).toBe(MQTT_INFO);
    // The same index on two boards, and two indexes on one board, are fine.
    const second = { ...device, id: 'd2', settings: { ...device.settings, board: 'b2' } };
    const switches = [west, { ...west, id: 's2', deviceId: 'd2' }, { ...west, id: 's3', settings: { index: 4 } }];
    expect(made.check({ ...config, devices: [device, second], switches })).toBeNull();
  });

  it('names every problem, one per line', () => {
    const second = { ...device, id: 'd2' };
    const third = { ...device, id: 'd3', settings: { ...device.settings, board: 'b2' } };
    const made = new MqttDriver(clientOptions(1));
    const sensors = [gate, { ...gate, id: 'g2' }];
    const lights = [red, { ...red, id: 'l2' }];
    expect(made.check({ ...config, devices: [device, second, third, { ...third, id: 'd4' }], sensors, lights })).toBe(
      'board b1 is used twice\nboard b2 is used twice\nboard b1 sensor 3 is used twice\nboard b1 light 2 is used twice',
    );
  });

  it.each([
    ['two devices with one board', { devices: [device, { ...device, id: 'd2' }] }, 'board b1 is used twice'],
    ['two switches with one index', { switches: [west, { ...west, id: 's2' }] }, 'board b1 switch 3 is used twice'],
    [
      "the server's own name",
      { devices: [{ ...device, settings: { ...device.settings, board: 'seinhuis-server' } }] },
      'board name seinhuis-server is reserved',
    ],
  ])('refuses %s', (_, change, message) => {
    expect(new MqttDriver(clientOptions(1)).check({ ...config, ...change })).toBe(message);
  });

  it('waits the default answer time when the device has none', async () => {
    const { driver: made, fake } = await ready();
    made.configure({ ...config, devices: [{ ...device, settings: { board: 'b1' } }] });
    const thrown = made.throwSwitch(west, 'turn');
    thrown.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 200));
    await fake.state(3, 'turn');
    await thrown;
  });

  it('shows a board offline until it says online, and offline again when it drops', async () => {
    const { port } = await broker();
    const { driver: made } = await driver(port);
    const changed = vi.fn();
    made.onChange(changed);
    expect(made.status()).toEqual({ devices: { d1: { ready: false, status: 'offline' } }, found: [] });
    const fake = await board(port);
    expect(status(made)?.status).toBe('offline');
    await fake.online();
    await expect.poll(() => status(made)).toEqual({ ready: true, status: 'online' });
    fake.drop();
    await expect.poll(() => status(made)).toEqual({ ready: false, status: 'offline' });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('shows a silent board offline once a new config revokes its login', async () => {
    let password = PASSWORD;
    const running = await startBroker({
      port: 0,
      host: '127.0.0.1',
      serverPassword: 'server-token',
      boards: () => ({ names: new Set(['b1']), password }),
    });
    cleanups.push(() => running.close());
    const made = new MqttDriver({ ...clientOptions(running.port), broker: running });
    made.configure(config);
    await made.start();
    cleanups.push(() => made.close());
    const fake = await board(running.port);
    await fake.online();
    await expect.poll(() => status(made)?.ready).toBe(true);
    password = 'another-password';
    made.configure({ ...config, settings: { boardPassword: password } });
    await expect.poll(() => status(made), { timeout: 1000 }).toEqual({ ready: false, status: 'offline' });
  });

  it('publishes a throw and resolves when the board reports the position', async () => {
    const { driver: made, fake } = await ready();
    let done = false;
    const thrown = made.throwSwitch(west, 'turn').then(() => (done = true));
    await expect.poll(() => fake.sets).toEqual([{ topic: 'seinhuis/b1/switch/3/set', payload: 'turn', qos: 1, retain: false }]);
    await fake.state(3, 'straight');
    expect(done).toBe(false);
    await fake.state(3, 'turn');
    await thrown;
  });

  it('fails when the board does not answer', async () => {
    const { driver: made } = await ready();
    const start = Date.now();
    await expect(made.throwSwitch(west, 'turn')).rejects.toThrow('West switch did not answer');
    expect(Date.now() - start).toBeGreaterThanOrEqual(450);
  });

  it('refuses a throw while the board is offline and publishes nothing', async () => {
    const { port } = await broker();
    const { driver: made } = await driver(port);
    const fake = await board(port);
    await expect(made.throwSwitch(west, 'turn')).rejects.toThrow('Yard board is offline');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fake.sets).toEqual([]);
  });

  it('passes on states a board sends on its own', async () => {
    const { fake, positions } = await ready();
    await fake.state(3, 'straight');
    await expect.poll(() => positions).toEqual([['s1', 'straight']]);
    await fake.state(3, 'unknown');
    await expect.poll(() => positions.at(-1)).toEqual(['s1', null]);
  });

  it('passes on a sensor hit', async () => {
    const { port } = await broker();
    const settings = { ...config, sensors: [gate] };
    const { driver: made } = await driver(port, settings);
    const hits: string[] = [];
    made.onSensor((id) => hits.push(id));
    made.configureSensors(settings.sensors);
    const client = await connectAsync(`mqtt://127.0.0.1:${port}`, { username: 'b1', password: PASSWORD, reconnectPeriod: 0 });
    cleanups.push(() => client.endAsync(true));
    const publish = (index: number, payload: string, retain = false) =>
      client.publishAsync(`seinhuis/b1/sensor/${index}/hit`, payload, { qos: 0, retain });
    await publish(3, 'hit');
    await expect.poll(() => hits).toEqual(['g1']);
    await publish(3, 'clear');
    await publish(4, 'hit');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(hits).toEqual(['g1']);
  });

  it('keeps sensors with the same index on two boards apart', async () => {
    const running = await startBroker({
      port: 0,
      host: '127.0.0.1',
      serverPassword: 'server-token',
      boards: () => ({ names: new Set(['b1', 'b2']), password: PASSWORD }),
    });
    cleanups.push(() => running.close());
    const devices = [device, { ...device, id: 'd2', settings: { ...device.settings, board: 'b2' } }];
    const sensors = [gate, { ...gate, id: 'g2', deviceId: 'd2' }];
    const { driver: made } = await driver(running.port, { ...config, devices, sensors });
    const hits: string[] = [];
    made.onSensor((id) => hits.push(id));
    made.configureSensors(sensors);
    const client = await connectAsync(`mqtt://127.0.0.1:${running.port}`, { username: 'b2', password: PASSWORD, reconnectPeriod: 0 });
    cleanups.push(() => client.endAsync(true));
    await client.publishAsync('seinhuis/b2/sensor/3/hit', 'hit', { qos: 1 });
    await expect.poll(() => hits).toEqual(['g2']);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(hits).toEqual(['g2']);
  });

  it('ignores a retained sensor hit', async () => {
    const { port } = await broker();
    const client = await connectAsync(`mqtt://127.0.0.1:${port}`, { username: 'b1', password: PASSWORD, reconnectPeriod: 0 });
    cleanups.push(() => client.endAsync(true));
    await client.publishAsync('seinhuis/b1/sensor/3/hit', 'hit', { qos: 1, retain: true });
    // Configured before it subscribes, so the retained hit reaches a driver that knows the sensor.
    const made = new MqttDriver(clientOptions(port));
    const hits: string[] = [];
    made.onSensor((id) => hits.push(id));
    made.configure({ ...config, sensors: [gate] });
    made.configureSensors([gate]);
    await made.start();
    cleanups.push(() => made.close());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(hits).toEqual([]);
    await client.publishAsync('seinhuis/b1/sensor/3/hit', 'hit', { qos: 1 });
    await expect.poll(() => hits).toEqual(['g1']);
  });

  it('sets the switches of a board that goes offline to unknown', async () => {
    const { fake, positions } = await ready();
    await fake.state(3, 'turn');
    await expect.poll(() => positions.at(-1)).toEqual(['s1', 'turn']);
    fake.drop();
    await expect.poll(() => positions.at(-1)).toEqual(['s1', null]);
  });

  it('gets the position from the retained state after a server restart', async () => {
    const { port } = await broker();
    const fake = await board(port);
    await fake.online();
    await fake.state(3, 'turn');
    const { positions } = await driver(port);
    await expect.poll(() => positions).toEqual([['s1', 'turn']]);
  });

  it('gives no position for a board that is offline at a restart', async () => {
    const { port } = await broker();
    const fake = await board(port);
    await fake.state(3, 'turn');
    const { positions } = await driver(port);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(positions).toEqual([]);
  });

  it('reports the position of a switch that is added or moved later', async () => {
    const { driver: made, fake, positions } = await ready();
    await fake.state(4, 'turn');
    await new Promise((resolve) => setTimeout(resolve, 100));
    made.configure({ ...config, switches: [{ ...west, settings: { index: 4 } }] });
    await expect.poll(() => positions).toEqual([['s1', 'turn']]);
    made.configure({ ...config, switches: [{ ...west, settings: { index: 5 } }] });
    await expect.poll(() => positions.at(-1)).toEqual(['s1', null]);
  });

  it('fails a waiting throw when closed', async () => {
    const { driver: made } = await ready();
    const thrown = expect(made.throwSwitch(west, 'turn')).rejects.toThrow('server stopped');
    await made.close();
    await thrown;
  });

  it('does not send a command again after the connection to the broker was lost', async () => {
    // A broker that cuts the line on the first command, before acknowledging it.
    let sets = 0;
    const aedes = await Aedes.createBroker({
      authorizePublish: (client, packet, done) => {
        if (packet.topic.endsWith('/set') && ++sets === 1) client!.conn.destroy();
        else done(null);
      },
    });
    const server: Server = createServer(aedes.handle);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => aedes.close(() => server.close(resolve))));
    const port = (server.address() as { port: number }).port;

    const { driver: made } = await driver(port);
    const publisher = await connectAsync(`mqtt://127.0.0.1:${port}`);
    cleanups.push(() => publisher.endAsync(true));
    await publisher.publishAsync('seinhuis/b1/status', 'online', { qos: 1, retain: true });
    await expect.poll(() => status(made)?.ready).toBe(true);

    await expect(made.throwSwitch(west, 'turn')).rejects.toThrow('Yard board is offline');
    expect(status(made)?.ready).toBe(false);
    await expect.poll(() => status(made)?.ready, { timeout: 5000 }).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sets).toBe(1);
  });

  describe('lights', () => {
    const lit = { ...config, lights: [red] };
    const set = (index: number, payload: string) => ({ topic: `seinhuis/b1/light/${index}/set`, payload, qos: 1, retain: false });

    async function readyWithLight() {
      const made = await ready();
      made.driver.configure(lit);
      return made;
    }

    it('switches a light on and off', async () => {
      const { driver: made, fake } = await readyWithLight();
      await made.setLight(red, true);
      await made.setLight(red, false);
      await expect.poll(() => fake.sets).toEqual([set(2, 'on'), set(2, 'off')]);
    });

    it('fails when the board does not say that it switched', async () => {
      const { driver: made, fake } = await readyWithLight();
      fake.silence();
      await expect(made.setLight(red, true)).rejects.toThrow('Red did not answer');
    });

    it('is not a failure when the board goes away before it answers', async () => {
      const { driver: made, fake } = await readyWithLight();
      fake.silence();
      const switched = made.setLight(red, true);
      await expect.poll(() => fake.sets).toHaveLength(1);
      fake.drop();
      await switched;
    });

    it('sends the lights again when a board comes back', async () => {
      const { driver: made, fake } = await readyWithLight();
      await made.setLight(red, true);
      await fake.offline();
      await expect.poll(() => status(made)?.ready).toBe(false);
      await fake.online();
      await expect.poll(() => fake.sets).toEqual([set(2, 'on'), set(2, 'on')]);
    });

    it('sends the lights again when a board restarts before it was seen to be gone', async () => {
      const { driver: made, fake } = await readyWithLight();
      await made.setLight(red, true);
      await fake.online();
      await expect.poll(() => fake.sets).toEqual([set(2, 'on'), set(2, 'on')]);
    });

    it('keeps a command for a board that is away until it is back', async () => {
      const { driver: made, fake } = await readyWithLight();
      await fake.offline();
      await expect.poll(() => status(made)?.ready).toBe(false);
      await made.setLight(red, true);
      expect(fake.sets).toEqual([]);
      await fake.online();
      await expect.poll(() => fake.sets).toEqual([set(2, 'on')]);
    });

    it('forgets a light that is deleted or gets another number', async () => {
      const { driver: made, fake } = await readyWithLight();
      await made.setLight(red, true);
      made.configure({ ...config, lights: [{ ...red, settings: { light: 5 } }] });
      await fake.online();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fake.sets).toEqual([set(2, 'on')]);
    });
  });

  it('refuses to start when the broker cannot be reached', async () => {
    const running = await broker();
    const made = new MqttDriver({ ...clientOptions(running.port), password: 'wrong' });
    cleanups.push(() => made.close());
    made.configure(config);
    await expect(made.start()).rejects.toThrow('could not connect to the MQTT broker');
  });
});

describe('createMqtt', () => {
  it('runs a built-in broker on MQTT_PORT with a random server password', async () => {
    started.length = 0;
    for (let i = 0; i < 2; i++) {
      const made = await createMqtt({ MQTT_PORT: '0' }, boards);
      cleanups.push(() => made.close());
      made.configure(config);
      await made.start();
    }
    expect(started.map((o) => o.port)).toEqual([0, 0]);
    expect(Buffer.from(started[0]!.serverPassword, 'hex')).toHaveLength(32);
    expect(started[0]!.serverPassword).not.toBe(started[1]!.serverPassword);
  });

  it('refuses a MQTT_PORT that is not a port', async () => {
    await expect(createMqtt({ MQTT_PORT: 'abc' }, boards)).rejects.toThrow('MQTT_PORT');
  });

  it('uses the outside broker of MQTT_URL without starting one', async () => {
    const { port } = await broker();
    started.length = 0;
    const made = await createMqtt(
      { MQTT_URL: `mqtt://127.0.0.1:${port}`, MQTT_USERNAME: 'seinhuis-server', MQTT_PASSWORD: 'server-token' },
      boards,
    );
    cleanups.push(() => made.close());
    made.configure(config);
    await made.start();
    expect(started).toEqual([]);
  });
});
