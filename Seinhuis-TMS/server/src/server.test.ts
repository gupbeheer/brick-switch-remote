import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { get, request } from 'node:http';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { Config } from './config.ts';
import { DEFAULT_CLASS_SPEEDS, emptyConfig } from './config.ts';
import { Controller } from './controller.ts';
import { ASeriesDriver } from './drivers/aseries/driver.ts';
import { MqttDriver } from './drivers/mqtt/driver.ts';
import { PoweredUpDriver } from './drivers/poweredUp/driver.ts';
import { FakeAdvertiser } from './hardware/advertiser.ts';
import { FakeHubs } from './hardware/hubs.ts';
import { PacketQueue } from './hardware/packetQueue.ts';
import { emptyLayout } from './layout/layout.ts';
import type { ServerMessage } from './protocol.ts';
import { startServer } from './server.ts';

let root: string;
let hubs: FakeHubs;
let controller: Controller;
let server: Awaited<ReturnType<typeof startServer>>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tms-server-'));
  await mkdir(join(root, 'web', 'assets'), { recursive: true });
  await writeFile(join(root, 'web', 'index.html'), '<title>TMS</title>');
  await writeFile(join(root, 'web', 'assets', 'app.js'), 'run();');
  await writeFile(join(root, 'config.json'), '{"pin":"1234"}');
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  await rm(root, { recursive: true, force: true });
});

async function start(pin: string | null = null): Promise<void> {
  const config: Config = {
    ...emptyConfig(),
    devices: [
      { id: 'b1', name: 'Box', driver: 'aseries', settings: {} },
      { id: 'd1', name: 'Hub', driver: 'poweredUp', settings: { hubId: 'h1' } },
    ],
    switches: [{
      id: 's1', name: 'Yard', deviceId: 'b1',
      settings: { output: 'A', power: 60, ms: 50, straightIsForward: true },
    }],
    trains: [{
      id: 't1', name: 'Red', deviceId: 'd1', settings: { port: 'A' },
      classSpeeds: DEFAULT_CLASS_SPEEDS, timings: [], timingsStale: false,
    }],
    pin,
  };
  hubs = new FakeHubs();
  hubs.add({ id: 'h1', name: 'Hub', connected: true, battery: 90 });
  controller = new Controller({
    // The MQTT driver is never started, so there is no broker and no connection.
    drivers: [
      new PoweredUpDriver(hubs),
      new ASeriesDriver(new PacketQueue(new FakeAdvertiser())),
      new MqttDriver({ url: '', username: '', password: '' }),
    ],
    config,
    save: async () => {},
    layout: emptyLayout(),
    saveLayout: async () => {},
  });
  server = await startServer({ controller, port: 0, webDir: join(root, 'web') });
}

// ::1 and not 127.0.0.1: port 0 can be one that another program holds on 127.0.0.1, which
// then gets the IPv4 connections.
async function connect(options: { autoPong?: boolean } = {}) {
  const socket = new WebSocket(`ws://[::1]:${server.port}/ws`, options);
  const inbox: ServerMessage[] = [];
  let wake: (() => void) | undefined;
  socket.on('message', (data) => {
    inbox.push(JSON.parse(String(data)));
    wake?.();
  });
  const closed = new Promise<number>((resolve) => socket.on('close', resolve));
  await new Promise((resolve, reject) => socket.on('open', resolve).on('error', reject));
  return {
    socket,
    closed,
    send: (message: object | string) =>
      socket.send(typeof message === 'string' ? message : JSON.stringify(message)),
    async next(): Promise<ServerMessage> {
      while (inbox.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      return inbox.shift()!;
    },
    /** The next state that matches; other messages are skipped. */
    async state(match: (s: Extract<ServerMessage, { type: 'state' }>['state']) => boolean = () => true) {
      for (;;) {
        const message = await this.next();
        if (message.type === 'state' && match(message.state)) return message.state;
      }
    },
  };
}

const error = (message: string) => ({ type: 'error', message });

const light = { id: 'l1', name: 'Lamp', deviceId: 'd1', settings: { port: 'B' }, follow: { kind: 'manual' } };
const signal = { id: 'g1', name: 'Exit', lights: { stop: 'l1' }, mode: 'manual', rules: [] };
const sensor = { id: 'q1', name: 'Gate', deviceId: 'd1', settings: { debounceMs: 2000 } };

/** Each light and signal message with the arguments its controller method gets. */
const lightMessages = [
  { method: 'setLight', message: { type: 'setLight', lightId: 'l1', on: true }, args: ['l1', true] },
  { method: 'setSignal', message: { type: 'setSignal', signalId: 'g1', aspect: 'go' }, args: ['g1', 'go'] },
  { method: 'saveLight', message: { type: 'saveLight', light }, args: [light] },
  { method: 'deleteLight', message: { type: 'deleteLight', id: 'l1' }, args: ['l1'] },
  { method: 'saveSignal', message: { type: 'saveSignal', signal }, args: [signal] },
  { method: 'deleteSignal', message: { type: 'deleteSignal', id: 'g1' }, args: ['g1'] },
  { method: 'saveSensor', message: { type: 'saveSensor', sensor }, args: [sensor] },
  { method: 'deleteSensor', message: { type: 'deleteSensor', id: 'q1' }, args: ['q1'] },
] as const;

const plan = { trainId: 't1', steps: [{ kind: 'wait', seconds: 5 }], repeat: false };
const engineMessages = [
  {
    method: 'placeTrain',
    message: { type: 'placeTrain', trainId: 't1', blockId: 'k1', x: 2, y: 3, toward: 6 },
    args: ['t1', 'k1', 2, 3, 6],
  },
  { method: 'unplaceTrain', message: { type: 'unplaceTrain', trainId: 't1' }, args: ['t1'] },
  { method: 'startPlan', message: { type: 'startPlan', trainId: 't1' }, args: ['t1'] },
  { method: 'pausePlan', message: { type: 'pausePlan', trainId: 't1' }, args: ['t1'] },
  { method: 'resumePlan', message: { type: 'resumePlan', trainId: 't1' }, args: ['t1'] },
  { method: 'stopPlan', message: { type: 'stopPlan', trainId: 't1' }, args: ['t1'] },
  { method: 'savePlan', message: { type: 'savePlan', plan }, args: [plan] },
  { method: 'deletePlan', message: { type: 'deletePlan', trainId: 't1' }, args: ['t1'] },
  { method: 'calibrate', message: { type: 'calibrate', trainId: 't1', mark: 'passing' }, args: ['t1', 'passing'] },
  { method: 'confirmManualSwitch', message: { type: 'confirmManualSwitch', trainId: 't1' }, args: ['t1'] },
  { method: 'saveEngineSettings', message: { type: 'saveEngineSettings', marginMs: 3000 }, args: [3000] },
  { method: 'setSpeedUp', message: { type: 'setSpeedUp', factor: 5 }, args: [5] },
  {
    method: 'estimateTimings',
    message: { type: 'estimateTimings', trainId: 't1', cellsPerSecond: 2 },
    args: ['t1', 2],
  },
  { method: 'acceptSuggestion', message: { type: 'acceptSuggestion', trainId: 't1' }, args: ['t1'] },
  { method: 'dismissSuggestion', message: { type: 'dismissSuggestion', trainId: 't1' }, args: ['t1'] },
  {
    method: 'adjustTiming',
    message: { type: 'adjustTiming', trainId: 't1', timing: { blockId: 'k1', kind: 'stop', from: '3,2,2', to: null }, byMs: 50 },
    args: ['t1', { blockId: 'k1', kind: 'stop', from: '3,2,2', to: null }, 50],
  },
  { method: 'setSpeedError', message: { type: 'setSpeedError', trainId: 't1', percent: 20 }, args: ['t1', 20] },
] as const;

describe('without a PIN', () => {
  it('sends the state first', async () => {
    await start();
    const client = await connect();
    expect(await client.next()).toEqual({ type: 'state', state: controller.state() });
  });

  it('answers a bad message with an error and keeps the connection', async () => {
    await start();
    const client = await connect();
    await client.next();
    client.send('nope{');
    expect(await client.next()).toEqual(error('not JSON'));
    client.send({ type: 'setSpeed', trainId: 't1', percent: 30 });
    expect((await client.state()).speeds).toEqual({ t1: 30 });
  });

  it('answers a rejected edit with an error', async () => {
    await start();
    const client = await connect();
    await client.next();
    client.send({ type: 'deleteDevice', id: 'b1' });
    expect(await client.next()).toEqual(error('device still has trains, switches, lights or sensors'));
    client.send({ type: 'saveTrain', train: { id: 't2' } });
    expect(await client.next()).toEqual(error('invalid config: trains[1].deviceId'));
  });

  it('answers a message over 1 MiB with an error and keeps the connection', async () => {
    await start();
    const client = await connect();
    await client.next();
    client.send('x'.repeat(1024 * 1024 + 1));
    expect(await client.next()).toEqual(error('message too large'));
    client.send('x'.repeat(2 * 1024 * 1024));
    expect(await client.next()).toEqual(error('message too large'));
    client.send({ type: 'stopAll' });
    expect((await client.state()).speeds).toEqual({ t1: 0 });
  });

  it('closes a client that sends more than 2 MiB and keeps serving', async () => {
    await start();
    const client = await connect();
    client.send('x'.repeat(2 * 1024 * 1024 + 1));
    expect(await client.closed).toBe(1009);
    expect((await (await connect()).next()).type).toBe('state');
  });

  it('sends a new state to every client', async () => {
    await start();
    const first = await connect();
    const second = await connect();
    await first.next();
    await second.next();
    first.send({ type: 'stopAll' });
    for (const client of [first, second]) {
      expect((await client.state()).speeds).toEqual({ t1: 0 });
    }
  });

  it('saves a layout for every client and refuses a stale one', async () => {
    await start();
    const first = await connect();
    const second = await connect();
    await first.next();
    await second.next();
    const layout = { ...emptyLayout(), cells: [{ x: 2, y: 3, kind: 'manualSwitch', rotation: 0, hand: 'left' }] };
    first.send({ type: 'saveLayout', layout, baseVersion: 0 });
    for (const client of [first, second]) {
      expect((await client.state()).layout).toMatchObject({ version: 1, cells: [{ x: 2, y: 3 }] });
    }
    second.send({ type: 'saveLayout', layout: emptyLayout(), baseVersion: 0 });
    expect(await second.next()).toEqual(error('the layout was changed elsewhere'));
    first.send({ type: 'setManualSwitch', x: 2, y: 3, position: 'turn' });
    expect((await second.state()).layout.cells[0]!.manualPosition).toBe('turn');
  });

  it('leaves trains running when their client disconnects', async () => {
    await start();
    const client = await connect();
    client.send({ type: 'setSpeed', trainId: 't1', percent: 50 });
    await client.state((s) => s.speeds.t1 === 50);
    client.socket.close();
    await client.closed;
    const other = await connect();
    expect((await other.state()).speeds).toEqual({ t1: 50 });
    expect(hubs.power.get('h1/A')).toBe(50);
  });
});

describe('the board password', () => {
  const password = 'correct-horse-battery';

  it('is in no message the server sends', async () => {
    await start();
    const client = await connect();
    const received: string[] = [];
    client.socket.on('message', (data) => received.push(String(data)));
    await client.next();
    client.send({ type: 'saveDriverSettings', driver: 'mqtt', settings: { boardPassword: password } });
    const state = await client.state((s) => s.secretsSet.mqtt!.includes('boardPassword'));
    expect(state.config.drivers.mqtt).toEqual({ boardPassword: '' });
    client.send({ type: 'saveDevice', device: { id: 'm1', name: 'Yard', driver: 'mqtt', settings: { board: 'yard' } } });
    await client.state((s) => s.config.devices.length === 3);
    client.send({ type: 'saveDriverSettings', driver: 'mqtt', settings: { boardPassword: `${password}${'x'.repeat(64)}` } });
    expect((await client.next()).type).toBe('error');
    const other = await connect();
    received.push(JSON.stringify(await other.next()));
    expect(received.length).toBeGreaterThan(3);
    expect(received.join()).not.toContain(password);
  });
});

it('records the position of a switch', async () => {
  await start();
  const client = await connect();
  await client.next();
  client.send({ type: 'setSwitchPosition', switchId: 's1', position: 'turn' });
  await vi.waitFor(() => expect(controller.state().switchPositions.s1).toBe('turn'));
});

describe('with a PIN', () => {
  it('asks for the PIN and refuses every command but the emergency stop', async () => {
    await start('1234');
    const client = await connect();
    expect(await client.next()).toEqual({ type: 'authRequired' });
    for (const message of [
      { type: 'setSpeed', trainId: 't1', percent: 30 },
      { type: 'throwSwitch', switchId: 's1', position: 'turn' },
      { type: 'setSwitchPosition', switchId: 's1', position: 'turn' },
      { type: 'setPin', pin: null },
      { type: 'saveLayout', layout: emptyLayout(), baseVersion: 0 },
      { type: 'setManualSwitch', x: 0, y: 0, position: 'turn' },
      { type: 'saveDevice', device: { id: 'b2', name: 'Two', driver: 'aseries', settings: {} } },
      { type: 'deleteDevice', id: 'b1' },
      { type: 'deviceAction', deviceId: 'b1', action: 'pair' },
      { type: 'driverAction', driver: 'poweredUp', action: 'scan' },
      { type: 'saveDriverSettings', driver: 'mqtt', settings: { boardPassword: 'abcdefgh' } },
    ]) {
      client.send(message);
      expect(await client.next()).toEqual(error('PIN required'));
    }
    expect(hubs.power.size).toBe(0);
    expect(controller.state().layout).toEqual(emptyLayout());
    expect(controller.state().config.devices).toHaveLength(2);
    expect(controller.state().busy).toEqual([]);
    expect(controller.state().secretsSet.mqtt).toEqual([]);
  });

  it.each(engineMessages)('runs $method only after the PIN', async ({ method, message, args }) => {
    await start('1234');
    const called = vi.spyOn(controller, method).mockImplementation((async () => {}) as never);
    const client = await connect();
    await client.next();
    client.send(message);
    expect(await client.next()).toEqual({ type: 'error', message: 'PIN required' });
    expect(called).not.toHaveBeenCalled();
    client.send({ type: 'auth', pin: '1234' });
    await client.state();
    client.send(message);
    await vi.waitFor(() => expect(called).toHaveBeenCalledExactlyOnceWith(...args));
  });

  it('answers an engine refusal with an error', async () => {
    await start('1234');
    const client = await connect();
    await client.next();
    client.send({ type: 'auth', pin: '1234' });
    await client.state();
    client.send({ type: 'startPlan', trainId: 'nope' });
    expect(await client.next()).toEqual(error('no such train'));
  });

  it('refuses the test mode commands outside test mode', async () => {
    await start('1234');
    const client = await connect();
    await client.next();
    client.send({ type: 'auth', pin: '1234' });
    await client.state();
    client.send({ type: 'setSpeedUp', factor: 5 });
    expect(await client.next()).toEqual(error('only in test mode'));
    client.send({ type: 'estimateTimings', trainId: 't1', cellsPerSecond: 2 });
    expect(await client.next()).toEqual(error('only in test mode'));
    client.send({ type: 'setSpeedError', trainId: 't1', percent: 20 });
    expect(await client.next()).toEqual(error('only in test mode'));
  });

  it.each(lightMessages)('runs $method only after the PIN', async ({ method, message, args }) => {
    await start('1234');
    const called = vi.spyOn(controller, method).mockResolvedValue();
    const client = await connect();
    await client.next();
    client.send(message);
    expect(await client.next()).toEqual({ type: 'error', message: 'PIN required' });
    expect(called).not.toHaveBeenCalled();
    client.send({ type: 'auth', pin: '1234' });
    await client.state();
    client.send(message);
    await vi.waitFor(() => expect(called).toHaveBeenCalledExactlyOnceWith(...args));
  });

  it('stops the trains for a client without the PIN, which gets no state', async () => {
    await start('1234');
    const client = await connect();
    await client.next();
    await controller.setSpeed('t1', 60);
    client.send({ type: 'stopAll' });
    // The reply to the next message comes after anything the stop would have sent.
    client.send({ type: 'driverAction', driver: 'poweredUp', action: 'scan' });
    expect(await client.next()).toEqual(error('PIN required'));
    expect(hubs.power.get('h1/A')).toBe(0);
    expect(controller.state().speeds).toEqual({ t1: 0 });
  });

  it('sends no state changes before the PIN', async () => {
    await start('1234');
    const client = await connect();
    await client.next();
    await controller.stopAll('test');
    client.send({ type: 'driverAction', driver: 'poweredUp', action: 'scan' });
    expect(await client.next()).toEqual(error('PIN required'));
  });

  it('answers a wrong PIN late with an error, and the right one with the state', async () => {
    await start('1234');
    const client = await connect();
    await client.next();
    const before = performance.now();
    client.send({ type: 'auth', pin: '0000' });
    expect(await client.next()).toEqual(error('wrong PIN'));
    expect(performance.now() - before).toBeGreaterThan(900);
    client.send({ type: 'auth', pin: '1234' });
    expect((await client.next()).type).toBe('state');
    client.send({ type: 'stopAll' });
    expect((await client.state()).speeds).toEqual({ t1: 0 });
  });

  it('closes a client after 5 wrong PINs and ignores what follows', async () => {
    await start('1234');
    const client = await connect();
    await client.next();
    for (let i = 0; i < 5; i++) client.send({ type: 'auth', pin: '0000' });
    client.send({ type: 'auth', pin: '1234' });
    await controller.setSpeed('t1', 60);
    // The emergency stop still counts.
    client.send({ type: 'stopAll' });
    await vi.waitFor(() => expect(hubs.power.get('h1/A')).toBe(0), { timeout: 500 });
    expect(controller.state().speeds).toEqual({ t1: 0 });
    for (let i = 0; i < 5; i++) expect(await client.next()).toEqual(error('wrong PIN'));
    expect(await client.closed).toBe(1008);
  });

  it('signs out every other browser when the PIN changes', async () => {
    await start('1234');
    const changer = await connect();
    const other = await connect();
    for (const client of [changer, other]) {
      await client.next();
      client.send({ type: 'auth', pin: '1234' });
      await client.state();
    }
    changer.send({ type: 'setPin', pin: '5678' });
    await changer.state();
    let message = await other.next();
    while (message.type === 'state') message = await other.next();
    expect(message).toEqual({ type: 'authRequired', pinChanged: true });
    // Being signed out is no wrong PIN: what it still sends does not lock this client out.
    for (let i = 0; i < 5; i++) {
      other.send({ type: 'setSpeed', trainId: 't1', percent: 30 });
      expect(await other.next()).toEqual(error('PIN required'));
    }
    changer.send({ type: 'setSpeed', trainId: 't1', percent: 40 });
    await changer.state((s) => s.speeds.t1 === 40);
    // No state went to the other one in between.
    other.send('nope{');
    expect(await other.next()).toEqual(error('not JSON'));
    other.send({ type: 'auth', pin: '5678' });
    expect((await other.next()).type).toBe('state');
  });

  it('signs out the browsers that were open before a PIN was set', async () => {
    await start();
    const changer = await connect();
    const other = await connect();
    await changer.next();
    await other.next();
    changer.send({ type: 'setPin', pin: '5678' });
    await changer.state((s) => s.config.hasPin);
    while ((await other.next()).type !== 'authRequired');
    changer.send({ type: 'stopAll' });
    await changer.state();
    other.send('nope{');
    expect(await other.next()).toEqual(error('not JSON'));
  });

  it('keeps every browser signed in when the PIN is refused', async () => {
    await start('1234');
    const changer = await connect();
    const other = await connect();
    for (const client of [changer, other]) {
      await client.next();
      client.send({ type: 'auth', pin: '1234' });
      await client.state();
    }
    changer.send({ type: 'setPin', pin: 'ab' });
    expect(await changer.next()).toEqual(error('invalid config: pin'));
    other.send({ type: 'stopAll' });
    expect((await other.state()).speeds).toEqual({ t1: 0 });
  });

  it('refuses every PIN for a minute after 10 wrong ones from all clients', async () => {
    await start('1234');
    const guessers = [await connect(), await connect()];
    for (const guesser of guessers) {
      await guesser.next();
      for (let i = 0; i < 5; i++) guesser.send({ type: 'auth', pin: '0000' });
    }
    await Promise.all(guessers.map((guesser) => guesser.closed));
    const client = await connect();
    await client.next();
    client.send({ type: 'auth', pin: '1234' });
    expect(await client.next()).toEqual(error('too many wrong PINs, try again later'));

    const later = Date.now() + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    client.send({ type: 'auth', pin: '1234' });
    expect((await client.next()).type).toBe('state');
  });
});

describe('dead connections', () => {
  // Only the server's clock: the sockets themselves need real timers.
  const fakeClock = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });

  it('sends a heartbeat every 5 s to every client, with or without the PIN', async () => {
    fakeClock();
    await start('1234');
    const authorised = await connect();
    const other = await connect();
    await authorised.next();
    await other.next();
    authorised.send({ type: 'auth', pin: '1234' });
    await authorised.state();
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(5000);
      for (const client of [authorised, other]) expect(await client.next()).toEqual({ type: 'heartbeat' });
    }
  });

  it('terminates a client that answers no ping for 15 s, and keeps one that does', async () => {
    fakeClock();
    await start();
    const alive = await connect();
    const dead = await connect({ autoPong: false });
    await alive.next();
    await dead.next();
    let deadClosed = false;
    void dead.closed.then(() => (deadClosed = true));
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(5000);
      expect(await alive.next()).toEqual({ type: 'heartbeat' });
      // The reply shows that the server has read the pong sent before it.
      alive.send('nope{');
      expect(await alive.next()).toEqual(error('not JSON'));
      if (i === 1) {
        expect(await dead.next()).toEqual({ type: 'heartbeat' });
        expect(await dead.next()).toEqual({ type: 'heartbeat' });
        expect(deadClosed).toBe(false);
      }
    }
    expect(await dead.closed).toBe(1006);
    expect(alive.socket.readyState).toBe(WebSocket.OPEN);
  });
});

describe('who may connect', () => {
  const local = hostname().toLowerCase().endsWith('.local') ? hostname() : `${hostname()}.local`;

  function upgrade(headers: { host?: string; origin?: string }): Promise<number> {
    const socket = new WebSocket(`ws://[::1]:${server.port}/ws`, { headers });
    return new Promise((resolve, reject) => {
      socket.on('open', () => {
        socket.close();
        resolve(101);
      });
      socket.on('unexpected-response', (request, response) => {
        request.destroy();
        resolve(response.statusCode!);
      });
      socket.on('error', reject);
    });
  }

  it.each([
    ['localhost:8080', 'http://localhost:8080'],
    ['192.168.1.20:8080', 'http://192.168.1.20:8080'],
    ['[fe80::1]:8080', 'http://[fe80::1]:8080'],
    ['localhost', 'http://localhost'],
    ['LocalHost:8080', 'http://localhost:8080'],
    [`${hostname()}:8080`, `http://${hostname().toLowerCase()}:8080`],
    [`${local}:8080`, `http://${local.toLowerCase()}:8080`],
    [local.toUpperCase(), undefined],
    ['127.0.0.1:8080', undefined],
  ])('accepts Host %s with Origin %s', async (host, origin) => {
    await start();
    expect(await upgrade(origin === undefined ? { host } : { host, origin })).toBe(101);
  });

  it.each(['http://evil.example', 'http://localhost:5173', 'null'])('refuses Origin %s', async (origin) => {
    await start();
    expect(await upgrade({ host: 'localhost:8080', origin })).toBe(403);
  });

  // A name that an attacker points at this machine (DNS rebinding): Origin and Host agree.
  it.each(['evil.example:8080', 'localhost.evil.example', '1.2.3.4.evil.example', '[evil.example]', 'evil@localhost'])(
    'refuses Host %s',
    async (host) => {
      await start();
      expect(await upgrade({ host, origin: `http://${host}` })).toBe(403);
      expect(await upgrade({ host })).toBe(403);
    },
  );
});

describe('the API', () => {
  function api(
    path: string,
    { method = 'GET', body, headers = {} }: { method?: string; body?: string; headers?: Record<string, string> } = {},
  ) {
    return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const call = request({ host: '::1', port: server.port, path: `/api${path}`, method, headers }, (response) => {
        let text = '';
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => resolve({ status: response.statusCode!, body: text && JSON.parse(text) }));
      });
      call.on('error', reject);
      call.end(body);
    });
  }
  const turn = { method: 'POST', body: '{"position":"turn"}' };
  const pin = (value: string) => ({ headers: { authorization: `Bearer ${value}` } });
  const yard = { id: 's1', name: 'Yard', position: null, busy: false, ready: true };

  /** With the A Series box paired; the packets take no time. */
  async function startBox(value: string | null = null): Promise<void> {
    await start(value);
    vi.spyOn(PacketQueue.prototype, 'run').mockResolvedValue();
    await controller.deviceAction('b1', 'pair');
  }

  it('lists the switches, and gives one', async () => {
    await startBox();
    expect(await api('/switches')).toEqual({ status: 200, body: [yard] });
    controller.setSwitchPosition('s1', 'turn');
    expect(await api('/switches/s1')).toEqual({ status: 200, body: { ...yard, position: 'turn' } });
    expect(await api('/switches/nope')).toEqual({ status: 404, body: { error: 'unknown switch' } });
  });

  it('throws a switch and answers once it is there', async () => {
    await startBox();
    controller.setSwitchPosition('s1', 'straight');
    expect(await api('/switches/s1', turn)).toEqual({ status: 200, body: { ...yard, position: 'turn' } });
  });

  it('refuses a switch whose position is unknown, with the reason', async () => {
    await startBox();
    expect(await api('/switches/s1', turn)).toEqual({
      status: 409, body: { error: 'the position of Yard is unknown, set it on the page first' },
    });
  });

  it('refuses a request it does not know', async () => {
    await startBox();
    for (const body of ['', 'nope{', 'null', '{}', '{"position":"left"}']) {
      expect((await api('/switches/s1', { method: 'POST', body })).status).toBe(400);
    }
    expect((await api('/switches/s1', { method: 'POST', body: 'x'.repeat(5000) })).status).toBe(413);
    expect((await api('/switches/nope', turn)).status).toBe(404);
    expect((await api('/switches/%', turn)).status).toBe(404);
    expect((await api('/other')).status).toBe(404);
    expect((await api('')).status).toBe(404);
    expect((await api('/switches', turn)).status).toBe(405);
    expect((await api('/stop')).status).toBe(405);
  });

  it('stops everything, also without the PIN', async () => {
    await start('1234');
    await controller.setSpeed('t1', 60);
    expect(await api('/stop', { method: 'POST' })).toEqual({ status: 200, body: { stopped: true } });
    expect(hubs.power.get('h1/A')).toBe(0);
  });

  it('asks for the PIN for everything else', async () => {
    await startBox('1234');
    controller.setSwitchPosition('s1', 'straight');
    expect(await api('/switches')).toEqual({ status: 401, body: { error: 'PIN required' } });
    expect((await api('/switches/s1', turn)).status).toBe(401);
    expect(controller.state().switchPositions.s1).toBe('straight');
    expect((await api('/switches', pin('1234'))).status).toBe(200);
    expect((await api('/switches/s1', { ...turn, ...pin('1234') })).status).toBe(200);
  });

  it('answers a wrong PIN late, and refuses every PIN for a minute after 10, but not on the page', async () => {
    await start('1234');
    const before = performance.now();
    const wrong = await Promise.all(Array.from({ length: 10 }, () => api('/switches', pin('0000'))));
    expect(performance.now() - before).toBeGreaterThan(900);
    expect(new Set(wrong.map(({ status }) => status))).toEqual(new Set([401]));
    expect((await api('/switches', pin('1234'))).status).toBe(429);
    expect((await api('/stop', { method: 'POST' })).status).toBe(200);
    const client = await connect();
    await client.next();
    client.send({ type: 'auth', pin: '1234' });
    expect((await client.next()).type).toBe('state');
    const later = Date.now() + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect((await api('/switches', pin('1234'))).status).toBe(200);
  });

  it('refuses other web pages and foreign names', async () => {
    await start();
    await controller.setSpeed('t1', 60);
    const foreign: Record<string, string>[] = [{ origin: 'http://evil.example' }, { host: 'evil.example:8080' }];
    for (const headers of foreign) {
      expect((await api('/stop', { method: 'POST', headers })).status).toBe(403);
      expect((await api('/switches', { headers })).status).toBe(403);
    }
    expect(controller.state().speeds).toEqual({ t1: 60 });
  });
});

describe('static files', () => {
  // http.get sends the path as it is; fetch would resolve the dots first.
  function request(path: string, method = 'GET') {
    return new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
      get({ host: '::1', port: server.port, path, method }, (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode!, type: String(response.headers['content-type']), body }),
        );
      }).on('error', reject);
    });
  }

  it('serves index.html, also for unknown paths without a dot', async () => {
    await start();
    for (const path of ['/', '/settings', '/assets', '/?x=1']) {
      expect(await request(path)).toEqual({
        status: 200,
        type: 'text/html; charset=utf-8',
        body: '<title>TMS</title>',
      });
    }
  });

  it('serves a file with its type', async () => {
    await start();
    expect(await request('/assets/app.js')).toEqual({
      status: 200,
      type: 'text/javascript; charset=utf-8',
      body: 'run();',
    });
  });

  it.each(['/../config.json', '/%2e%2e/config.json', '/..%2fconfig.json', '/../config', '/%', '/%00', '/no.js'])(
    'gives 404 for %s',
    async (path) => {
      await start();
      expect((await request(path)).status).toBe(404);
    },
  );

  it('refuses other methods', async () => {
    await start();
    expect((await request('/', 'DELETE')).status).toBe(405);
  });
});
