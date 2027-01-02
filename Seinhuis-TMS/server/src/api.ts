import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Controller, Position } from './controller.ts';

// Limits of their own, apart from those of the page: a home automation that keeps asking with
// an old PIN must not lock the people at the page out.
const WRONG_PINS_PER_WINDOW = 10;
const WRONG_PIN_WINDOW_MS = 60_000;
const WRONG_PIN_DELAY_MS = 1000;

const MAX_BODY_BYTES = 4096;

interface Answer {
  status: number;
  body: unknown;
  allow?: string;
}

const refusal = (status: number, error: string): Answer => ({ status, body: { error } });
const notAllowed = (allow: string): Answer => ({ ...refusal(405, 'method not allowed'), allow });

/** The body, or undefined when it is too large; then the rest is read and dropped, so that the answer arrives. */
async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size <= MAX_BODY_BYTES ? Buffer.concat(chunks).toString() : undefined;
}

function parsePosition(body: string): Position | undefined {
  try {
    const position: unknown = JSON.parse(body)?.position;
    return position === 'straight' || position === 'turn' ? position : undefined;
  } catch {
    return undefined;
  }
}

function switches(controller: Controller) {
  const state = controller.state();
  return state.config.switches.map(({ id, name, deviceId }) => ({
    id,
    name,
    position: state.switchPositions[id] ?? null,
    busy: state.busy.includes(id),
    ready: state.devices[deviceId]?.ready ?? false,
  }));
}

function switchIdOf(path: string): string | undefined {
  const match = /^\/api\/switches\/([^/]+)$/.exec(path);
  try {
    return match ? decodeURIComponent(match[1]!) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The HTTP API under `/api`, for home automation. `mayAsk` tells whether the request may come
 * in at all (see `mayConnect`), `closed` whether the server is shutting down.
 */
export function createApi(opts: {
  controller: Controller;
  mayAsk: (request: IncomingMessage) => boolean;
  closed: () => boolean;
}): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const { controller } = opts;
  let wrongPins: number[] = [];

  async function refusePin(request: IncomingMessage): Promise<Answer | undefined> {
    if (!controller.state().config.hasPin) return undefined;
    const pin = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (pin === undefined) return refusal(401, 'PIN required');
    const now = Date.now();
    wrongPins = wrongPins.filter((at) => now - at < WRONG_PIN_WINDOW_MS);
    // The right PIN is refused too, or guessing could just go on.
    if (wrongPins.length >= WRONG_PINS_PER_WINDOW) return refusal(429, 'too many wrong PINs, try again later');
    if (controller.checkPin(pin)) return undefined;
    // Counted now, not after the delay, so guesses sent all at once count too.
    wrongPins.push(now);
    await new Promise((resolve) => setTimeout(resolve, WRONG_PIN_DELAY_MS));
    return refusal(401, 'wrong PIN');
  }

  async function answer(request: IncomingMessage): Promise<Answer> {
    if (!opts.mayAsk(request)) return refusal(403, 'not allowed from here');
    const path = request.url!.split('?')[0]!;
    if (path === '/api/stop') {
      if (request.method !== 'POST') return notAllowed('POST');
      // Like on the page, the emergency stop needs no PIN.
      await controller.stopAll();
      return { status: 200, body: { stopped: true } };
    }
    const refused = await refusePin(request);
    if (refused) return refused;

    if (path === '/api/switches') {
      return request.method === 'GET' ? { status: 200, body: switches(controller) } : notAllowed('GET');
    }
    const id = switchIdOf(path);
    if (id === undefined) return refusal(404, 'not found');
    const find = () => switches(controller).find((item) => item.id === id);
    const found = find();
    if (!found) return refusal(404, 'unknown switch');
    if (request.method === 'GET') return { status: 200, body: found };
    if (request.method !== 'POST') return notAllowed('GET, POST');

    const body = await readBody(request);
    if (body === undefined) return refusal(413, 'message too large');
    const position = parsePosition(body);
    if (!position) return refusal(400, 'position must be "straight" or "turn"');
    // The shutdown has stopped everything; nothing may start after that.
    if (opts.closed()) return refusal(503, 'shutting down');
    try {
      await controller.requestSwitch(id, position);
    } catch (error) {
      return refusal(409, error instanceof Error ? error.message : String(error));
    }
    return { status: 200, body: find() };
  }

  return async (request, response) => {
    const { status, body, allow } = await answer(request);
    const text = JSON.stringify(body);
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(text),
      'cache-control': 'no-store',
      ...(allow && { allow }),
    });
    response.end(text);
  };
}
