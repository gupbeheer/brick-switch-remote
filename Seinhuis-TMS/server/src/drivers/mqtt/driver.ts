import { randomBytes } from 'node:crypto';
import { connect, type MqttClient } from 'mqtt';
import type { Position } from '../../controller.ts';
import type { DeviceStatus, Driver, DriverConfig, LightConfig, SensorConfig, SwitchConfig } from '../types.ts';
import { SERVER_USER, startBroker } from './broker.ts';
import { MQTT_INFO } from './info.ts';

const DEFAULT_PORT = 1883;
const DEFAULT_ANSWER_MS = Number(MQTT_INFO.deviceFields.find((field) => field.key === 'answerMs')?.default);

interface Options {
  url: string;
  username: string;
  password: string;
  /** The built-in broker; left out for an outside one. */
  broker?: { close(): Promise<void>; recheck(): void };
}

interface Waiter {
  key: string;
  position: Position;
  item: SwitchConfig;
  deviceName: string;
  done(error?: Error): void;
}

interface LightWaiter {
  key: string;
  on: boolean;
  done(error?: Error): void;
}

/** Switches, lights and sensors on boards that speak MQTT. The driver is a client of the built-in or an outside broker. */
export class MqttDriver implements Driver {
  readonly info = MQTT_INFO;
  private readonly options: Options;
  private client: MqttClient | undefined;
  private config: DriverConfig = { settings: {}, devices: [], trains: [], switches: [], lights: [], sensors: [] };
  private sensors: SensorConfig[] = [];
  private closing = false;
  /** What the boards said, by board name and by `board/index`; forgotten when the link drops. */
  private readonly online = new Set<string>();
  private readonly states = new Map<string, Position | null>();
  private readonly waiters = new Set<Waiter>();
  /** The last command per light id, with the board and number it was for: a board that (re)starts is dark. */
  private readonly lit = new Map<string, { key: string; on: boolean }>();
  private readonly lightWaiters = new Set<LightWaiter>();
  /** Commands the broker has not acknowledged; mqtt.js would send them again after a reconnect. */
  private readonly unsent = new Set<number>();
  private changed: () => void = () => {};
  private positioned: (switchId: string, position: Position | null) => void = () => {};
  private sensed: (sensorId: string) => void = () => {};

  constructor(options: Options) {
    this.options = options;
  }

  start(): Promise<void> {
    const { url, username, password } = this.options;
    const client = connect(url, {
      username: username || undefined,
      password: password || undefined,
      reconnectOnConnackError: true,
      resubscribe: false,
    });
    this.client = client;
    client.on('message', (topic, payload, packet) => this.receive(topic, payload.toString(), packet.retain));
    client.on('close', () => this.lost());
    client.on('error', (error) => console.error('MQTT:', error.message));
    // A first failure is reported, and the client keeps trying.
    return new Promise((resolve, reject) => {
      const fail = () => reject(new Error('could not connect to the MQTT broker'));
      client.once('close', fail);
      client.on('connect', () => {
        const topics = ['seinhuis/+/status', 'seinhuis/+/switch/+/state', 'seinhuis/+/light/+/state', 'seinhuis/+/sensor/+/hit'];
        client.subscribe(topics, { qos: 1 }, (error) => {
          if (error) return fail();
          client.off('close', fail);
          resolve();
        });
      });
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const waiter of this.waiters) waiter.done(new Error('server stopped'));
    for (const waiter of this.lightWaiters) waiter.done();
    await this.client?.endAsync(true);
    await this.options.broker?.close();
  }

  check(config: DriverConfig): string | null {
    const problems = new Set<string>();
    const boards = new Set<string>();
    for (const device of config.devices) {
      const board = String(device.settings['board']);
      // The broker takes this login for the server's own, so such a board never gets in.
      if (board === SERVER_USER) problems.add(`board name ${board} is reserved`);
      else if (boards.has(board)) problems.add(`board ${board} is used twice`);
      boards.add(board);
    }
    const switches = new Set<string>();
    for (const item of config.switches) {
      const device = config.devices.find((d) => d.id === item.deviceId);
      const key = `board ${device?.settings['board']} switch ${item.settings['index']}`;
      if (switches.has(key)) problems.add(`${key} is used twice`);
      switches.add(key);
    }
    const sensors = new Set<string>();
    for (const item of config.sensors) {
      const device = config.devices.find((d) => d.id === item.deviceId);
      const key = `board ${device?.settings['board']} sensor ${item.settings['index']}`;
      if (sensors.has(key)) problems.add(`${key} is used twice`);
      sensors.add(key);
    }
    const lights = new Set<string>();
    for (const item of config.lights) {
      const device = config.devices.find((d) => d.id === item.deviceId);
      const key = `board ${device?.settings['board']} light ${item.settings['light']}`;
      if (lights.has(key)) problems.add(`${key} is used twice`);
      lights.add(key);
    }
    return [...problems].join('\n') || null;
  }

  configure(config: DriverConfig): void {
    const before = new Map(this.config.switches.map((item) => [item.id, this.keyOf(item)]));
    this.config = config;
    // A board whose password or name no longer holds must not stay shown as online.
    this.options.broker?.recheck();
    for (const [id, { key }] of this.lit) {
      const light = config.lights.find((item) => item.id === id);
      if (!light || this.lightKey(light) !== key) this.lit.delete(id);
    }
    for (const item of config.switches) {
      const key = this.keyOf(item);
      const old = before.get(item.id);
      if (key === old) continue;
      const known = this.states.get(key);
      const position = known !== undefined && this.online.has(this.boardOf(item)) ? known : null;
      // Later, so that whoever is configuring is done with the change first.
      if (old !== undefined || position !== null) queueMicrotask(() => this.positioned(item.id, position));
    }
  }

  configureSensors(sensors: SensorConfig[]): void {
    this.sensors = sensors;
  }

  status(): { devices: Record<string, DeviceStatus>; found: { id: string; name: string }[] } {
    const devices: Record<string, DeviceStatus> = {};
    for (const device of this.config.devices) {
      const ready = this.online.has(String(device.settings['board']));
      devices[device.id] = { ready, status: ready ? 'online' : 'offline' };
    }
    return { devices, found: [] };
  }

  async deviceAction(_deviceId: string, action: string): Promise<void> {
    throw new Error(`unknown action "${action}"`);
  }

  async driverAction(action: string): Promise<void> {
    throw new Error(`unknown action "${action}"`);
  }

  async setSpeed(): Promise<void> {
    throw new Error('MQTT boards drive no trains');
  }

  throwSwitch(item: SwitchConfig, position: Position): Promise<void> {
    const device = this.config.devices.find((d) => d.id === item.deviceId);
    const board = this.boardOf(item);
    const client = this.client;
    const offline = () => new Error(`${device?.name ?? item.name} is offline`);
    if (!device || !client?.connected || !this.online.has(board)) return Promise.reject(offline());
    const answerMs = Number(device.settings['answerMs'] ?? DEFAULT_ANSWER_MS);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        key: this.keyOf(item),
        position,
        item,
        deviceName: device.name,
        done: (error) => {
          clearTimeout(timer);
          this.waiters.delete(waiter);
          if (error) reject(error);
          else resolve();
        },
      };
      const timer = setTimeout(() => waiter.done(new Error(`${item.name} did not answer`)), answerMs);
      this.waiters.add(waiter);
      let id = 0;
      client.publish(
        `seinhuis/${board}/switch/${item.settings['index']}/set`,
        position,
        { qos: 1, retain: false },
        (error) => {
          this.unsent.delete(id);
          if (error) waiter.done(offline());
        },
      );
      id = client.getLastMessageId();
      this.unsent.add(id);
    });
  }

  /**
   * Resolves when the board says it switched. A lost link is no failure: the command is kept, and
   * sent once the board is (back) online.
   */
  async setLight(light: LightConfig, on: boolean): Promise<void> {
    const key = this.lightKey(light);
    this.lit.set(light.id, { key, on });
    const device = this.config.devices.find((d) => d.id === light.deviceId);
    if (!device || !this.client?.connected || !this.online.has(this.boardOf(light))) return;
    const answerMs = Number(device.settings['answerMs'] ?? DEFAULT_ANSWER_MS);
    await new Promise<void>((resolve, reject) => {
      const waiter: LightWaiter = {
        key,
        on,
        done: (error) => {
          clearTimeout(timer);
          this.lightWaiters.delete(waiter);
          if (error) reject(error);
          else resolve();
        },
      };
      const timer = setTimeout(() => waiter.done(new Error(`${light.name} did not answer`)), answerMs);
      this.lightWaiters.add(waiter);
      this.sendLight(key, on);
    });
  }

  async stopAll(): Promise<void> {
    // Nothing to stop: a switch move is short and ends on its own.
  }

  onChange(cb: () => void): void {
    this.changed = cb;
  }

  onPosition(cb: (switchId: string, position: Position | null) => void): void {
    this.positioned = cb;
  }

  onSensor(cb: (sensorId: string) => void): void {
    this.sensed = cb;
  }

  private boardOf(item: { deviceId: string }): string {
    return String(this.config.devices.find((d) => d.id === item.deviceId)?.settings['board']);
  }

  private keyOf(item: SwitchConfig | SensorConfig): string {
    return `${this.boardOf(item)}/${item.settings['index']}`;
  }

  private lightKey(light: LightConfig): string {
    return `${this.boardOf(light)}/${light.settings['light']}`;
  }

  private sendLight(key: string, on: boolean): void {
    const client = this.client!;
    const [board, index] = key.split('/');
    let id = 0;
    client.publish(`seinhuis/${board}/light/${index}/set`, on ? 'on' : 'off', { qos: 1, retain: false }, () => {
      this.unsent.delete(id);
    });
    id = client.getLastMessageId();
    this.unsent.add(id);
  }

  private receive(topic: string, payload: string, retained: boolean): void {
    const [, board = '', kind, index] = topic.split('/');
    if (kind === 'status') {
      const online = payload === 'online';
      // Also from a board that restarted before it was missed, so before `setOnline`.
      if (online) {
        for (const { key, on } of this.lit.values()) if (key.startsWith(`${board}/`)) this.sendLight(key, on);
      }
      this.setOnline(board, online);
      return;
    }
    if (kind === 'sensor') {
      // A retained hit is an old pass, not one that happens now.
      if (payload !== 'hit' || retained) return;
      for (const item of this.sensors) {
        if (this.keyOf(item) === `${board}/${index}`) this.sensed(item.id);
      }
      return;
    }
    if (kind === 'light') {
      // A retained state is an old one, not the answer to a command.
      if (retained) return;
      for (const waiter of this.lightWaiters) {
        if (waiter.key === `${board}/${index}` && payload === (waiter.on ? 'on' : 'off')) waiter.done();
      }
      return;
    }
    if (payload !== 'straight' && payload !== 'turn' && payload !== 'unknown') return;
    const key = `${board}/${index}`;
    const position = payload === 'unknown' ? null : payload;
    this.states.set(key, position);
    if (!this.online.has(board)) return;
    for (const item of this.config.switches) {
      if (this.keyOf(item) === key) this.positioned(item.id, position);
    }
    // A retained message is an old state, not the answer to a command.
    if (retained) return;
    for (const waiter of this.waiters) {
      if (waiter.key === key && waiter.position === position) waiter.done();
    }
  }

  private setOnline(board: string, online: boolean): void {
    if (online === this.online.has(board)) return;
    if (online) this.online.add(board);
    else this.online.delete(board);
    for (const item of this.config.switches) {
      if (this.boardOf(item) !== board) continue;
      const known = this.states.get(this.keyOf(item));
      if (!online) this.positioned(item.id, null);
      else if (known !== undefined) this.positioned(item.id, known);
    }
    // What a board said before it went away no longer counts.
    if (!online) {
      // `lit` holds their commands until it is back.
      for (const waiter of this.lightWaiters) if (waiter.key.startsWith(`${board}/`)) waiter.done();
      for (const key of this.states.keys()) if (key.startsWith(`${board}/`)) this.states.delete(key);
    }
    this.changed();
  }

  /** The link to the broker dropped: nothing is known, and nothing may be sent later. */
  private lost(): void {
    if (this.closing) return;
    for (const id of this.unsent) this.client?.removeOutgoingMessage(id);
    this.unsent.clear();
    for (const waiter of this.waiters) waiter.done(new Error(`${waiter.deviceName} is offline`));
    for (const board of [...this.online]) this.setOnline(board, false);
    this.states.clear();
  }
}

/** The MQTT driver with its broker: built in, or the one `MQTT_URL` points to. */
export async function createMqtt(
  env: NodeJS.ProcessEnv,
  boards: () => { names: Set<string>; password: string },
): Promise<MqttDriver> {
  if (env['MQTT_URL']) {
    return new MqttDriver({
      url: env['MQTT_URL'],
      username: env['MQTT_USERNAME'] ?? '',
      password: env['MQTT_PASSWORD'] ?? '',
    });
  }
  const port = Number(env['MQTT_PORT'] || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('MQTT_PORT must be a port number');
  const serverPassword = randomBytes(32).toString('hex');
  const broker = await startBroker({ port, serverPassword, boards });
  return new MqttDriver({
    url: `mqtt://127.0.0.1:${broker.port}`,
    username: SERVER_USER,
    password: serverPassword,
    broker,
  });
}
