import { createHash, timingSafeEqual } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { Aedes, type Client } from 'aedes';

export const SERVER_USER = 'seinhuis-server';
const REFUSAL_DELAY_MS = 1000;
/** A wrong login waits before its refusal; this many may wait at the same time. */
const MAX_WAITING_LOGINS = 8;
/** Every message here is tiny; without a limit a stranger could send 256 MB before logging in. */
const MAX_PACKET_BYTES = 4096;

interface Login {
  board: string | null; // null is the server's own client
  password: string;
}

const same = (a: string, b: string) =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** The built-in MQTT broker: who may log in, and which topics a board may use. */
export async function startBroker(options: {
  port: number; // 0 picks a free port
  host?: string; // left out: all interfaces
  serverPassword: string;
  boards: () => { names: Set<string>; password: string };
}): Promise<{
  port: number;
  /** Cuts off every board whose login no longer holds; call after `boards` changed. */
  recheck(): void;
  close(): Promise<void>;
}> {
  const logins = new WeakMap<Client, Login>();
  const connected = new Set<Client>();
  const refusals = new Set<NodeJS.Timeout>();

  const boardAllowed = (name: string, password: string) => {
    const boards = options.boards();
    return boards.password !== '' && boards.names.has(name) && same(password, boards.password);
  };

  /** The board's name, `null` for the server, `undefined` when it may do nothing (any more). */
  const who = (client: Client | null): string | null | undefined => {
    const login = client && logins.get(client);
    if (!login) return undefined;
    if (login.board === null) return null;
    return boardAllowed(login.board, login.password) ? login.board : undefined;
  };

  const aedes = await Aedes.createBroker({
    maximumPacketSize: MAX_PACKET_BYTES,

    // No lasting sessions: a command must never wait for a board and move a switch later.
    preConnect: (_client, packet, done) => {
      packet.clean = true;
      if (packet.properties) delete packet.properties.sessionExpiryInterval;
      done(null, true);
    },

    authenticate: (client, username, password, done) => {
      const secret = password?.toString() ?? '';
      const fromServer = username === SERVER_USER && same(secret, options.serverPassword);
      // Refused before the password is looked at, so more connections give no more guesses. The
      // server's own password is random, and strangers must not be able to lock the server out.
      if (!fromServer && refusals.size >= MAX_WAITING_LOGINS) {
        done(null, false);
        return;
      }
      let login: Login | undefined;
      if (username === SERVER_USER) {
        if (fromServer) login = { board: null, password: secret };
      } else if (username !== undefined && boardAllowed(username, secret)) {
        login = { board: username, password: secret };
      }
      if (login) {
        // The broker drops the older of two connections with one client id, so the id follows
        // the login: nobody can push the server or another board off.
        client.id = login.board === null ? 'server' : `board:${login.board}`;
        logins.set(client, login);
        done(null, true);
        return;
      }
      const timer = setTimeout(() => {
        refusals.delete(timer);
        done(null, false);
      }, REFUSAL_DELAY_MS);
      refusals.add(timer);
    },

    authorizePublish: (client, packet, done) => {
      const board = who(client);
      const match = /^seinhuis\/([^/]+)\/(?:status|(?:switch|light)\/\d{1,2}\/state|sensor\/\d{1,2}\/hit)$/.exec(packet.topic);
      if (board === null || (board !== undefined && match?.[1] === board)) done(null);
      else done(new Error(`not allowed to publish ${packet.topic}`));
    },

    authorizeSubscribe: (client, subscription, done) => {
      const board = who(client);
      const own = [`seinhuis/${board}/switch/+/set`, `seinhuis/${board}/light/+/set`];
      const allowed = board === null || (board !== undefined && own.includes(subscription.topic));
      done(null, allowed ? subscription : null);
    },

    authorizeForward: (client, packet) => (who(client) === undefined ? null : packet),
  });
  // Only now is `clientDisconnect` certain to follow, also when the connection fails.
  aedes.on('client', (client) => {
    if (!logins.get(client)?.board) return;
    connected.add(client);
    // Its login may have been revoked while it was connecting.
    if (who(client) === undefined) client.close();
  });
  // A board that lost its login may not publish its will either, so the broker reports it gone.
  // Otherwise its retained `online` would stay for good.
  aedes.on('clientDisconnect', (client) => {
    connected.delete(client);
    const login = logins.get(client);
    if (!login?.board || boardAllowed(login.board, login.password)) return;
    const topic = `seinhuis/${login.board}/status`;
    aedes.publish({ cmd: 'publish', topic, payload: 'offline', qos: 1, retain: true, dup: false }, () => {});
  });
  // Not in Aedes' types; without a listener a storage error would end the process.
  (aedes as EventEmitter).on('error', (error: Error) => console.error('MQTT broker:', error.message));

  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    aedes.handle(socket);
  });
  const closeAedes = () => new Promise<void>((resolve) => aedes.close(() => resolve()));
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port, options.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await closeAedes();
    throw error;
  }
  server.on('error', (error) => console.error('MQTT broker:', error.message));

  let closed: Promise<void> | undefined;
  return {
    port: (server.address() as { port: number }).port,
    recheck: () => {
      for (const client of connected) if (who(client) === undefined) client.close();
    },
    close: () =>
      (closed ??= (async () => {
        for (const timer of refusals) clearTimeout(timer);
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
        await closeAedes();
        // Connections that never logged in are unknown to Aedes and would keep the port open.
        for (const socket of sockets) socket.destroy();
        await stopped;
      })()),
  };
}
