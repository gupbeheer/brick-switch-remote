import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { basename, extname, resolve, sep } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { createApi } from './api.ts';
import type { Controller } from './controller.ts';
import { MAX_MESSAGE_BYTES, parseClientMessage } from './protocol.ts';
import type { ClientMessage, ServerMessage } from './protocol.ts';

// A PIN has as few as 4 digits, so guessing has to be slow.
const WRONG_PINS_PER_CLIENT = 5;
const WRONG_PINS_PER_WINDOW = 10;
const WRONG_PIN_WINDOW_MS = 60_000;
const WRONG_PIN_DELAY_MS = 1000;

/** Above the limit of the protocol, so that a message just over it gets an error and not a close. */
const MAX_PAYLOAD_BYTES = 2 * MAX_MESSAGE_BYTES;

const HEARTBEAT_MS = 5000;
/** A client that has not answered a ping for this long is gone. */
const PONG_TIMEOUT_MS = 15_000;

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

interface Client {
  authorised: boolean;
  wrongPins: number;
  pongAt: number;
}

type Command = Exclude<ClientMessage, { type: 'auth' }>;

async function run(controller: Controller, message: Command): Promise<void> {
  switch (message.type) {
    case 'setSpeed':
      return controller.setSpeed(message.trainId, message.percent);
    case 'stopAll':
      return controller.stopAll();
    case 'throwSwitch':
      return controller.throwSwitch(message.switchId, message.position);
    case 'setSwitchPosition':
      return controller.setSwitchPosition(message.switchId, message.position);
    case 'deviceAction':
      return controller.deviceAction(message.deviceId, message.action);
    case 'driverAction':
      return controller.driverAction(message.driver, message.action);
    case 'saveTrain':
      return controller.saveTrain(message.train);
    case 'deleteTrain':
      return controller.deleteTrain(message.id);
    case 'saveSwitch':
      return controller.saveSwitch(message.switch);
    case 'deleteSwitch':
      return controller.deleteSwitch(message.id);
    case 'saveDevice':
      return controller.saveDevice(message.device);
    case 'deleteDevice':
      return controller.deleteDevice(message.id);
    case 'saveDriverSettings':
      return controller.saveDriverSettings(message.driver, message.settings);
    case 'setPin':
      return controller.setPin(message.pin);
    case 'dismissError':
      return controller.dismissError(message.index);
    case 'saveLayout':
      return controller.saveLayout(message.layout, message.baseVersion);
    case 'setManualSwitch':
      return controller.setManualSwitch(message.x, message.y, message.position);
    case 'setLight':
      return controller.setLight(message.lightId, message.on);
    case 'setSignal':
      return controller.setSignal(message.signalId, message.aspect);
    case 'saveLight':
      return controller.saveLight(message.light);
    case 'deleteLight':
      return controller.deleteLight(message.id);
    case 'saveSignal':
      return controller.saveSignal(message.signal);
    case 'deleteSignal':
      return controller.deleteSignal(message.id);
    case 'placeTrain':
      return controller.placeTrain(message.trainId, message.blockId, message.x, message.y, message.toward);
    case 'unplaceTrain':
      return controller.unplaceTrain(message.trainId);
    case 'startPlan':
      return controller.startPlan(message.trainId);
    case 'pausePlan':
      return controller.pausePlan(message.trainId);
    case 'resumePlan':
      return controller.resumePlan(message.trainId);
    case 'stopPlan':
      return controller.stopPlan(message.trainId);
    case 'savePlan':
      return controller.savePlan(message.plan);
    case 'deletePlan':
      return controller.deletePlan(message.trainId);
    case 'calibrate':
      return controller.calibrate(message.trainId, message.mark);
    case 'confirmManualSwitch':
      return controller.confirmManualSwitch(message.trainId);
    case 'saveEngineSettings':
      return controller.saveEngineSettings(message.marginMs);
    case 'setSpeedUp':
      return controller.setSpeedUp(message.factor);
    case 'estimateTimings':
      return controller.estimateTimings(message.trainId, message.cellsPerSecond);
    case 'saveSensor':
      return controller.saveSensor(message.sensor);
    case 'deleteSensor':
      return controller.deleteSensor(message.id);
    case 'acceptSuggestion':
      return controller.acceptSuggestion(message.trainId);
    case 'dismissSuggestion':
      return controller.dismissSuggestion(message.trainId);
    case 'adjustTiming':
      return controller.adjustTiming(message.trainId, message.timing, message.byMs);
    case 'setSpeedError':
      return controller.setSpeedError(message.trainId, message.percent);
  }
}

function isOwnHost(host: string): boolean {
  // An IPv6 address is in brackets; the port is optional.
  const match = /^(?:\[([^\]]*)\]|([^:[\]]*))(?::\d+)?$/.exec(host);
  if (!match) return false;
  const [, v6, name] = match;
  if (v6 !== undefined) return isIPv6(v6);
  const own = hostname().toLowerCase();
  // macOS may already report the name with .local.
  return isIPv4(name!) || ['localhost', own, own.endsWith('.local') ? own : `${own}.local`].includes(name!);
}

/**
 * Browsers let any web page open a WebSocket or send a POST to any server, so this one checks who asks.
 * Origin must name the same host as Host, or a foreign page could send commands. Host must be
 * a name of this machine, or a foreign name pointed at it (DNS rebinding) would pass that.
 * The Vite dev proxy must keep `changeOrigin` false, so that Host stays equal to Origin.
 */
function mayConnect({ headers }: IncomingMessage): boolean {
  const host = headers.host?.toLowerCase() ?? '';
  if (!isOwnHost(host)) return false;
  // Only browsers send an Origin.
  if (headers.origin === undefined) return true;
  return URL.parse(headers.origin)?.host === host;
}

async function read(path: string): Promise<Buffer | undefined> {
  return readFile(path).catch(() => undefined);
}

async function serve(root: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' }).end();
    return;
  }
  let path: string;
  try {
    path = decodeURIComponent(request.url!.split('?')[0]!);
  } catch {
    response.writeHead(404).end();
    return;
  }
  let file = resolve(root, `.${path}`);
  if (path.includes('\0') || (file !== root && !file.startsWith(root + sep))) {
    response.writeHead(404).end();
    return;
  }
  let body = await read(file);
  // The web page does its own routing.
  if (body === undefined && !basename(path).includes('.')) {
    file = resolve(root, 'index.html');
    body = await read(file);
  }
  if (body === undefined) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'content-length': body.length,
  });
  response.end(body);
}

/** Serves the web page from `webDir` and the controller on `/ws` and `/api`. */
export async function startServer(opts: {
  controller: Controller;
  port: number;
  webDir: string;
}): Promise<{ close(): Promise<void>; port: number }> {
  const { controller } = opts;
  const root = resolve(opts.webDir);
  const clients = new Map<WebSocket, Client>();
  /** Times of the recent wrong PINs of all clients together. */
  let wrongPins: number[] = [];
  let closed = false;

  function send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  function refuse(socket: WebSocket, message: string): void {
    send(socket, { type: 'error', message });
  }

  function authorise(socket: WebSocket, client: Client, pin: string): void {
    const now = Date.now();
    wrongPins = wrongPins.filter((at) => now - at < WRONG_PIN_WINDOW_MS);
    // The right PIN is refused too, or guessing could just go on.
    if (wrongPins.length >= WRONG_PINS_PER_WINDOW) return refuse(socket, 'too many wrong PINs, try again later');
    if (controller.checkPin(pin)) {
      client.authorised = true;
      send(socket, { type: 'state', state: controller.state() });
      return;
    }
    // Counted now, not after the delay, so guesses sent all at once count too.
    wrongPins.push(now);
    const last = ++client.wrongPins >= WRONG_PINS_PER_CLIENT;
    setTimeout(() => {
      refuse(socket, 'wrong PIN');
      if (last) socket.close(1008, 'too many wrong PINs');
    }, WRONG_PIN_DELAY_MS);
  }

  async function receive(socket: WebSocket, client: Client, raw: string): Promise<void> {
    if (closed) return;
    // A client that guessed too often is only still heard when it stops the trains.
    const lockedOut = client.wrongPins >= WRONG_PINS_PER_CLIENT;
    try {
      const message = parseClientMessage(raw);
      // The emergency stop works from every browser, also without the PIN.
      if (message.type === 'stopAll') await run(controller, message);
      else if (lockedOut) return;
      else if (message.type === 'auth') authorise(socket, client, message.pin);
      else if (!client.authorised) refuse(socket, 'PIN required');
      else {
        await run(controller, message);
        if (message.type === 'setPin' && message.pin !== null) signOutOthers(socket);
      }
    } catch (error) {
      if (!lockedOut) refuse(socket, error instanceof Error ? error.message : String(error));
    }
  }

  /** A new PIN counts at once: every browser but the one that set it has to enter it. */
  function signOutOthers(own: WebSocket): void {
    for (const [socket, client] of clients) {
      if (socket === own || !client.authorised) continue;
      client.authorised = false;
      send(socket, { type: 'authRequired', pinChanged: true });
    }
  }

  const api = createApi({ controller, mayAsk: mayConnect, closed: () => closed });
  const http = createServer((request, response) => {
    const isApi = /^\/api(?:[/?]|$)/.test(request.url!);
    (isApi ? api(request, response) : serve(root, request, response)).catch((error: unknown) => {
      console.error('Request failed', error);
      response.destroy();
    });
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });

  http.on('upgrade', (request, stream, head) => {
    const reject = (status: string) => {
      stream.on('error', () => {});
      stream.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    };
    if (request.url!.split('?')[0] !== '/ws') return reject('404 Not Found');
    if (!mayConnect(request)) return reject('403 Forbidden');
    sockets.handleUpgrade(request, stream, head, (socket) => {
      // checkPin is true for anything when no PIN is set.
      const client: Client = { authorised: !controller.state().config.hasPin, wrongPins: 0, pongAt: Date.now() };
      clients.set(socket, client);
      // Without a listener, a message over the limit would crash the server.
      socket.on('error', () => {});
      socket.on('close', () => clients.delete(socket));
      socket.on('pong', () => (client.pongAt = Date.now()));
      socket.on('message', (data) => void receive(socket, client, String(data)));
      send(socket, client.authorised ? { type: 'state', state: controller.state() } : { type: 'authRequired' });
    });
  });

  controller.onChange((state) => {
    for (const [socket, client] of clients) {
      if (client.authorised) send(socket, { type: 'state', state });
    }
  });

  await new Promise<void>((done, fail) => {
    http.once('error', fail);
    http.listen(opts.port, () => {
      http.removeListener('error', fail);
      done();
    });
  });

  const heartbeat = setInterval(() => {
    for (const [socket, client] of clients) {
      if (Date.now() - client.pongAt >= PONG_TIMEOUT_MS) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) {
        socket.ping();
        send(socket, { type: 'heartbeat' });
      }
    }
  }, HEARTBEAT_MS);

  return {
    port: (http.address() as AddressInfo).port,
    close: () => {
      closed = true;
      clearInterval(heartbeat);
      for (const socket of clients.keys()) socket.terminate();
      return new Promise((done) => {
        http.close(() => done());
        http.closeAllConnections();
      });
    },
  };
}
