import { useCallback, useEffect, useRef, useState } from 'react';
import type { State } from '../../server/src/controller.ts';
import type { ClientMessage, ServerMessage } from '../../server/src/protocol.ts';

const RECONNECT_MS = 2000;
/** The server sends at least a heartbeat every 5 s, so a connection silent for this long is dead. */
const SILENCE_MS = 15_000;
/** At most 10 speed messages per second per train. */
const SPEED_INTERVAL_MS = 100;
const PIN_KEY = 'seinhuis-tms-pin';

export type Status = 'connecting' | 'open' | 'closed' | 'authRequired';
export type Send = (m: ClientMessage) => void;

function defaultUrl(): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
}

// Storage can be unavailable, for instance when the browser blocks it.
function storedPin(): string | null {
  try {
    return localStorage.getItem(PIN_KEY);
  } catch {
    return null;
  }
}

function storePin(pin: string | null): void {
  try {
    if (pin === null) localStorage.removeItem(PIN_KEY);
    else localStorage.setItem(PIN_KEY, pin);
  } catch {
    // The PIN is then asked again after a reconnect.
  }
}

/**
 * Sends the first speed of a train at once and then only the latest one per interval.
 * A stop goes out at once and drops what is waiting, so no older speed follows it.
 */
function speedThrottle(transmit: Send) {
  const trains = new Map<string, { sentAt: number; waiting?: ClientMessage; timer?: ReturnType<typeof setTimeout> }>();

  function forget(trainId: string): void {
    clearTimeout(trains.get(trainId)?.timer);
    trains.delete(trainId);
  }

  function reset(): void {
    for (const trainId of [...trains.keys()]) forget(trainId);
  }

  function send(message: ClientMessage): void {
    if (message.type === 'stopAll') reset();
    if (message.type !== 'setSpeed') return transmit(message);
    if (message.percent === 0) {
      forget(message.trainId);
      return transmit(message);
    }
    const train = trains.get(message.trainId) ?? { sentAt: -Infinity };
    trains.set(message.trainId, train);
    const wait = train.sentAt + SPEED_INTERVAL_MS - Date.now();
    if (train.timer === undefined && wait <= 0) {
      train.sentAt = Date.now();
      return transmit(message);
    }
    train.waiting = message;
    train.timer ??= setTimeout(() => {
      train.timer = undefined;
      train.sentAt = Date.now();
      transmit(train.waiting!);
    }, wait);
  }

  return { send, reset };
}

/**
 * The connection with the server, reconnecting while it is closed. A message that cannot be
 * sent now is dropped: nothing may start moving later, when the connection is back.
 */
export function useServer(url = defaultUrl()) {
  const [state, setState] = useState<State | null>(null);
  /** When `state` came in, on `performance.now()`. */
  const [receivedAt, setReceivedAt] = useState(0);
  const [status, setStatus] = useState<Status>('connecting');
  const [error, setError] = useState<string | null>(null);
  /** Whether the PIN screen is up because another browser changed the PIN. */
  const [pinChanged, setPinChanged] = useState(false);
  const sender = useRef<Send>(() => {});

  useEffect(() => {
    let socket: WebSocket;
    let retry: ReturnType<typeof setTimeout>;
    let silence: ReturnType<typeof setTimeout>;
    /** The PIN sent on this connection, not yet accepted. */
    let pin: string | null = null;
    /** Whether the stored PIN is being tried without the user asking. */
    let automatic = false;

    const throttle = speedThrottle((message) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (message.type === 'auth') pin = message.pin;
      // It would be refused after the next reconnect.
      if (message.type === 'setPin') storePin(null);
      socket.send(JSON.stringify(message));
    });
    sender.current = (message) => {
      setError(null);
      throttle.send(message);
    };

    function receive(message: ServerMessage): void {
      if (message.type === 'state') {
        if (pin !== null) storePin(pin);
        pin = null;
        automatic = false;
        setPinChanged(false);
        setState(message.state);
        setReceivedAt(performance.now());
        setStatus('open');
      } else if (message.type === 'authRequired' && message.pinChanged) {
        // Trying the old PIN would only count as a wrong one, and nothing that waits may follow.
        storePin(null);
        throttle.reset();
        setError(null);
        setPinChanged(true);
        setStatus('authRequired');
      } else if (message.type === 'authRequired') {
        const known = storedPin();
        if (known === null) return setStatus('authRequired');
        automatic = true;
        pin = known;
        socket.send(JSON.stringify({ type: 'auth', pin: known } satisfies ClientMessage));
      } else if (message.type === 'error') {
        if (message.message === 'wrong PIN') storePin(null);
        if (automatic) setStatus('authRequired');
        automatic = false;
        pin = null;
        setError(message.message);
      }
    }

    // A dead connection can take minutes to report that it is closed, so it is not waited for.
    function drop(): void {
      clearTimeout(silence);
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    }

    function lost(): void {
      drop();
      throttle.reset();
      setStatus('closed');
      retry = setTimeout(connect, RECONNECT_MS);
    }

    function connect(): void {
      pin = null;
      automatic = false;
      socket = new WebSocket(url);
      socket.onmessage = (event) => {
        clearTimeout(silence);
        silence = setTimeout(lost, SILENCE_MS);
        receive(JSON.parse(String(event.data)) as ServerMessage);
      };
      socket.onclose = lost;
      silence = setTimeout(lost, SILENCE_MS);
    }

    connect();
    return () => {
      clearTimeout(retry);
      throttle.reset();
      drop();
    };
  }, [url]);

  const send = useCallback<Send>((message) => sender.current(message), []);
  const clearError = useCallback(() => setError(null), []);
  return { state, receivedAt, status, send, error, clearError, pinChanged };
}
