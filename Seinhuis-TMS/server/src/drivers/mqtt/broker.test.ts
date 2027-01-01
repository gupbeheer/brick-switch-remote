import { Aedes, type Client } from 'aedes';
import { connect as open, connectAsync, type IClientOptions, type MqttClient } from 'mqtt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startBroker } from './broker.ts';

const SERVER = { username: 'seinhuis-server', password: 'server-token' };
const BOARD = { username: 'b1', password: 'board-password' };
const WRONG = { code: 5 };

let broker: Awaited<ReturnType<typeof startBroker>>;
let boards: { names: Set<string>; password: string };
let clients: MqttClient[];

beforeEach(async () => {
  clients = [];
  boards = { names: new Set(['b1', 'b2']), password: BOARD.password };
  broker = await startBroker({ port: 0, host: '127.0.0.1', serverPassword: SERVER.password, boards: () => boards });
});

afterEach(async () => {
  await Promise.all(clients.map((client) => client.endAsync(true)));
  await broker.close();
});

async function connect(options: IClientOptions): Promise<MqttClient> {
  const client = await connectAsync(`mqtt://127.0.0.1:${broker.port}`, { reconnectPeriod: 0, ...options });
  clients.push(client);
  client.on('error', () => {});
  return client;
}

/** The server's own client, collecting every `seinhuis/#` message. */
async function listen(): Promise<{ server: MqttClient; got: string[] }> {
  const server = await connect(SERVER);
  const got: string[] = [];
  server.on('message', (topic, payload) => got.push(`${topic} ${payload}`));
  await server.subscribeAsync('seinhuis/#', { qos: 1 });
  return { server, got };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('MQTT broker login', () => {
  it('lets the server in with its password and refuses a wrong one', async () => {
    await expect(connect(SERVER)).resolves.toBeDefined();
    await expect(connect({ ...SERVER, password: 'wrong' })).rejects.toMatchObject(WRONG);
  });

  it('lets a configured board in with the board password', async () => {
    await expect(connect(BOARD)).resolves.toBeDefined();
  });

  it.each([
    ['a wrong password', { ...BOARD, password: 'wrong-password' }, BOARD.password],
    ['an unknown name', { ...BOARD, username: 'b9' }, BOARD.password],
    ['no login at all', {}, BOARD.password],
    ['no board password configured', { ...BOARD, password: '' }, ''],
  ])('refuses %s after about 1 s', async (_, options, configured) => {
    boards.password = configured;
    const start = Date.now();
    await expect(connect(options)).rejects.toMatchObject(WRONG);
    expect(Date.now() - start).toBeGreaterThanOrEqual(950);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('closes at once while a refusal is still waiting', async () => {
    const refused = open(`mqtt://127.0.0.1:${broker.port}`, { ...BOARD, password: 'wrong-password', reconnectPeriod: 0 });
    clients.push(refused);
    const cut = new Promise((resolve) => refused.once('close', () => resolve(undefined)));
    await pause(200);
    const start = Date.now();
    await broker.close();
    await cut;
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe('MQTT broker login limit', () => {
  const attempt = (options: IClientOptions) => {
    const client = open(`mqtt://127.0.0.1:${broker.port}`, { reconnectPeriod: 0, ...options });
    clients.push(client);
    client.on('error', () => {});
    return client;
  };

  it('refuses a ninth login at once while eight are being checked', async () => {
    const guesses = Array.from({ length: 8 }, () => connect({ ...BOARD, password: 'wrong-password' }).catch(() => 'refused'));
    await pause(200);
    for (const options of [{ ...BOARD, password: 'wrong-password' }, BOARD]) {
      const start = Date.now();
      await expect(connect(options)).rejects.toMatchObject(WRONG);
      expect(Date.now() - start).toBeLessThan(500);
    }
    // The server itself is not locked out by strangers.
    await expect(connect(SERVER)).resolves.toBeDefined();
    await Promise.all(guesses);
    await expect(connect(BOARD)).resolves.toBeDefined();
  });

  it('still delays the eighth login', async () => {
    for (let i = 0; i < 7; i++) attempt({ ...BOARD, password: 'wrong-password' });
    await pause(200);
    const start = Date.now();
    await expect(connect({ ...BOARD, password: 'wrong-password' })).rejects.toMatchObject(WRONG);
    expect(Date.now() - start).toBeGreaterThanOrEqual(950);
  });
});

describe('MQTT broker connections that fail after the password check', () => {
  // Storing the will is a step between the password check and the client being connected.
  async function ownBroker(putWill: (client: Client) => Promise<never> | Promise<void>) {
    const create = vi.spyOn(Aedes, 'createBroker');
    await broker.close();
    broker = await startBroker({ port: 0, host: '127.0.0.1', serverPassword: SERVER.password, boards: () => boards });
    const aedes = await (create.mock.results[0]!.value as Promise<Aedes>);
    create.mockRestore();
    const persistence = (aedes as unknown as { persistence: { putWill(client: Client): Promise<unknown> } }).persistence;
    vi.spyOn(persistence, 'putWill').mockImplementation(putWill);
  }

  const will = { topic: 'seinhuis/b1/status', payload: Buffer.from('offline'), qos: 1 as const, retain: true };

  it('leaves nothing behind', async () => {
    let closed: ReturnType<typeof vi.spyOn> | undefined;
    await ownBroker(async (client) => {
      closed = vi.spyOn(client, 'close');
      throw new Error('storage failed');
    });
    const client = open(`mqtt://127.0.0.1:${broker.port}`, { ...BOARD, will, reconnectPeriod: 0 });
    clients.push(client);
    client.on('error', () => {});
    await new Promise((resolve) => client.once('close', () => resolve(undefined)));
    await pause(200);
    closed!.mockClear();
    boards.password = 'another-password';
    broker.recheck();
    expect(closed).not.toHaveBeenCalled();
  });

  it('cuts off a board that lost its login while it was connecting', async () => {
    await ownBroker(async () => {
      boards.password = 'another-password';
      broker.recheck();
    });
    const client = open(`mqtt://127.0.0.1:${broker.port}`, { ...BOARD, will, reconnectPeriod: 0 });
    clients.push(client);
    client.on('error', () => {});
    await new Promise((resolve) => client.once('close', () => resolve(undefined)));
  });
});

describe('MQTT broker topic rules', () => {
  it('passes a board its own status, switch and light state and sensor hits', async () => {
    const { got } = await listen();
    const board = await connect(BOARD);
    await board.publishAsync('seinhuis/b1/status', 'online', { qos: 1, retain: true });
    await board.publishAsync('seinhuis/b1/switch/3/state', 'turn', { qos: 1, retain: true });
    await board.publishAsync('seinhuis/b1/light/3/state', 'on', { qos: 1, retain: true });
    await board.publishAsync('seinhuis/b1/sensor/3/hit', 'hit', { qos: 0 });
    await expect
      .poll(() => got)
      .toEqual(['seinhuis/b1/status online', 'seinhuis/b1/switch/3/state turn', 'seinhuis/b1/light/3/state on', 'seinhuis/b1/sensor/3/hit hit']);
  });

  it.each(['seinhuis/b2/status', 'seinhuis/b1/switch/3/set', 'seinhuis/b1/light/3/set', 'seinhuis/b2/switch/3/state', 'seinhuis/b2/sensor/3/hit', 'other/topic'])(
    'drops a board publishing %s',
    async (topic) => {
      const { got } = await listen();
      const board = await connect(BOARD);
      board.publish(topic, 'online', { qos: 1, retain: true });
      await pause(200);
      expect(got).toEqual([]);
    },
  );

  it('drops a last will on a topic the board may not publish', async () => {
    const { got } = await listen();
    const board = await connect({ ...BOARD, will: { topic: 'seinhuis/b1/switch/3/set', payload: Buffer.from('turn'), qos: 1, retain: false } });
    board.stream.destroy();
    await pause(200);
    expect(got).toEqual([]);
  });

  it('lets a board subscribe only to its own set topics', async () => {
    const board = await connect(BOARD);
    for (const topic of ['seinhuis/#', 'seinhuis/b2/switch/+/set', 'seinhuis/b2/light/+/set', 'seinhuis/b1/switch/+/state']) {
      const granted = await board.subscribeAsync(topic, { qos: 1 }).then((g) => g[0]!.qos, () => 128);
      expect(granted, topic).toBe(128);
    }
    const lights = await board.subscribeAsync('seinhuis/b1/light/+/set', { qos: 1 });
    expect(lights[0]!.qos).toBe(1);
    const granted = await board.subscribeAsync('seinhuis/b1/switch/+/set', { qos: 1 });
    expect(granted[0]!.qos).toBe(1);
  });

  it('does not let a board take over the connection of the server or another board', async () => {
    const server = await connect({ ...SERVER, clientId: 'same' });
    const other = await connect({ ...BOARD, username: 'b2', clientId: 'same' });
    await connect({ ...BOARD, clientId: 'same' });
    await connect({ ...BOARD, clientId: 'server' });
    await connect({ ...BOARD, clientId: 'board:b2' });
    await pause(200);
    expect(server.connected).toBe(true);
    expect(other.connected).toBe(true);
  });

  it('keeps no commands for a board that was away, even if it asks for a lasting session', async () => {
    const { server } = await listen();
    const session = { ...BOARD, clientId: 'esp', clean: false };
    const first = await connect(session);
    await first.subscribeAsync('seinhuis/b1/switch/+/set', { qos: 1 });
    await first.endAsync();
    await server.publishAsync('seinhuis/b1/switch/3/set', 'turn', { qos: 1 });
    const got: string[] = [];
    // Listening before the connection is up: a queued message follows the CONNACK at once.
    const again = open(`mqtt://127.0.0.1:${broker.port}`, { reconnectPeriod: 0, ...session });
    clients.push(again);
    again.on('message', (topic) => got.push(topic));
    await new Promise((resolve) => again.once('connect', resolve));
    await pause(200);
    expect(got).toEqual([]);
  });

  it('stops serving a board once the board password is changed', async () => {
    const { server, got } = await listen();
    const board = await connect(BOARD);
    const received: string[] = [];
    board.on('message', (topic) => received.push(topic));
    await board.subscribeAsync('seinhuis/b1/switch/+/set', { qos: 1 });
    boards.password = 'another-password';
    await server.publishAsync('seinhuis/b1/switch/3/set', 'turn', { qos: 1 });
    board.publish('seinhuis/b1/status', 'online', { qos: 1 });
    await pause(200);
    expect(received).toEqual([]);
    // Its status publish is dropped; the `offline` is the broker reporting it cut off.
    expect(got).toEqual(['seinhuis/b1/switch/3/set turn', 'seinhuis/b1/status offline']);
  });
  it.each([
    ['the board password is changed', () => (boards.password = 'another-password')],
    ['the board password is cleared', () => (boards.password = '')],
    ['the board is removed or renamed', () => (boards.names = new Set(['b2']))],
  ])('cuts a silent board off and reports it offline when %s', async (_, revoke) => {
    const { got } = await listen();
    const board = await connect({
      ...BOARD,
      will: { topic: 'seinhuis/b1/status', payload: Buffer.from('offline'), qos: 1, retain: true },
    });
    await board.publishAsync('seinhuis/b1/status', 'online', { qos: 1, retain: true });
    await expect.poll(() => got).toEqual(['seinhuis/b1/status online']);
    revoke();
    broker.recheck();
    await expect.poll(() => got, { timeout: 1000 }).toEqual(['seinhuis/b1/status online', 'seinhuis/b1/status offline']);
    expect(board.connected).toBe(false);
  });

  it('keeps the boards that may still log in', async () => {
    const board = await connect(BOARD);
    broker.recheck();
    await pause(200);
    expect(board.connected).toBe(true);
  });

  it.each([
    ['the board password is changed', () => (boards.password = 'another-password')],
    ['the board is removed or renamed', () => (boards.names = new Set(['b2']))],
  ])('leaves a retained offline when a board drops after %s', async (_, revoke) => {
    const { got } = await listen();
    const board = await connect({
      ...BOARD,
      will: { topic: 'seinhuis/b1/status', payload: Buffer.from('offline'), qos: 1, retain: true },
    });
    await board.publishAsync('seinhuis/b1/status', 'online', { qos: 1, retain: true });
    revoke();
    board.stream.destroy();
    await expect.poll(() => got).toEqual(['seinhuis/b1/status online', 'seinhuis/b1/status offline']);
    const later = await listen();
    await expect.poll(() => later.got).toEqual(['seinhuis/b1/status offline']);
  });

});
