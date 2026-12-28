import type { MessageBus } from 'dbus-next';
import type { Advertiser } from './advertiser.ts';

const PATH = '/nl/seinhuis/tms/adv0';
const REPLY_TIMEOUT_MS = 10000;

// The advertisement object BlueZ reads, without anything of dbus-next.
export interface Advertisement {
  interfaceName: 'org.bluez.LEAdvertisement1';
  Type: 'broadcast';
  ServiceUUIDs: string[];
  // In milliseconds. BlueZ's default is too slow for a pulse of 50 ms.
  MinInterval: number;
  MaxInterval: number;
  Release(): void;
}

interface AdvertisingManager {
  RegisterAdvertisement(path: string, options: Record<string, never>): Promise<void>;
  UnregisterAdvertisement(path: string): Promise<void>;
}

// The members of the bus that are used here, so tests can pass a fake.
export interface BusLike {
  export(path: string, advertisement: Advertisement): void;
  unexport(path: string): void;
  getProxyObject(name: string, path: string): Promise<{ getInterface(name: string): unknown }>;
}

export class BluezAdvertiser implements Advertiser {
  #adapterPath: string;
  #intervalMs: number;
  #bus: BusLike | undefined;
  #manager: AdvertisingManager | undefined;
  #registered = false;
  #slowestMs = -1;
  // Calls run one after another on this chain.
  #tail: Promise<unknown> = Promise.resolve();
  // Counts the calls; an advertise that is no longer the newest one is superseded.
  #latest = 0;

  constructor(bus?: BusLike, adapterPath = '/org/bluez/hci0', intervalMs = 20) {
    this.#bus = bus;
    this.#adapterPath = adapterPath;
    this.#intervalMs = intervalMs;
  }

  advertise(uuids: readonly string[]): Promise<void> {
    const call = ++this.#latest;
    const superseded = () => call !== this.#latest;
    const serviceUuids = [...uuids];
    return this.#enqueue(async () => {
      if (superseded()) throw new Error('superseded');
      const { bus, manager } = await this.#connect();
      await this.#unregister();
      if (superseded()) throw new Error('superseded');
      bus.export(PATH, {
        interfaceName: 'org.bluez.LEAdvertisement1',
        Type: 'broadcast',
        ServiceUUIDs: serviceUuids,
        MinInterval: this.#intervalMs,
        MaxInterval: this.#intervalMs,
        // BlueZ calls this when it drops the advertisement by itself.
        Release: () => {
          this.#registered = false;
          bus.unexport(PATH);
        },
      });
      const started = performance.now();
      try {
        await withTimeout(manager.RegisterAdvertisement(PATH, {}));
      } catch (error) {
        // After a timeout BlueZ may still register it, so take it back.
        await withTimeout(manager.UnregisterAdvertisement(PATH)).catch(() => {});
        bus.unexport(PATH);
        throw error;
      }
      this.#registered = true;
      // Two kinds of boxes take turns many times a second, so only a new slowest time is logged.
      const took = Math.round(performance.now() - started);
      if (took > this.#slowestMs) {
        this.#slowestMs = took;
        console.log(`BlueZ: advertisement registered in ${took} ms`);
      }
      if (superseded()) {
        await this.#unregister();
        throw new Error('superseded');
      }
    });
  }

  stop(): Promise<void> {
    this.#latest++;
    return this.#enqueue(() => this.#unregister());
  }

  #enqueue(task: () => Promise<void>): Promise<void> {
    const result = this.#tail.then(task);
    this.#tail = result.catch(() => {});
    return result;
  }

  // Nothing is registered before the first advertise, so this needs no bus then.
  async #unregister(): Promise<void> {
    if (!this.#registered) return;
    try {
      await withTimeout(this.#manager!.UnregisterAdvertisement(PATH));
    } catch (error) {
      // bluetoothd was restarted, for example: then there is nothing left to remove.
      if ((error as { type?: string }).type !== 'org.bluez.Error.DoesNotExist') throw error;
    }
    this.#registered = false;
    this.#bus!.unexport(PATH);
  }

  async #connect(): Promise<{ bus: BusLike; manager: AdvertisingManager }> {
    const bus = (this.#bus ??= await systemBus());
    if (!this.#manager) {
      const adapter = await withTimeout(bus.getProxyObject('org.bluez', this.#adapterPath));
      this.#manager = adapter.getInterface(
        'org.bluez.LEAdvertisingManager1',
      ) as AdvertisingManager;
    }
    return { bus, manager: this.#manager };
  }
}

// A broken D-Bus connection gives no reply at all, which would block every later call.
function withTimeout<T>(reply: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no reply from BlueZ')), REPLY_TIMEOUT_MS);
    reply.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// Loaded here and not at the top: dbus-next is optional and only needed on Linux.
async function systemBus(): Promise<BusLike> {
  const { default: dbus } = await import('dbus-next');
  const bus = dbus.systemBus();
  // Without a listener a lost connection would end the process.
  bus.on('error', (error) => console.error('BlueZ: D-Bus error', error));
  return adaptBus(dbus, bus);
}

// Turns the plain advertisement into the interface object dbus-next can export.
export function adaptBus(dbus: typeof import('dbus-next'), bus: MessageBus): BusLike {
  const { Interface } = dbus.interface;

  class AdvertisementInterface extends Interface {
    #advertisement: Advertisement;

    constructor(advertisement: Advertisement) {
      super(advertisement.interfaceName);
      this.#advertisement = advertisement;
    }

    get Type() {
      return this.#advertisement.Type;
    }

    get ServiceUUIDs() {
      return this.#advertisement.ServiceUUIDs;
    }

    get MinInterval() {
      return this.#advertisement.MinInterval;
    }

    get MaxInterval() {
      return this.#advertisement.MaxInterval;
    }

    Release() {
      this.#advertisement.Release();
    }
  }
  // Instead of decorators, which Node cannot strip.
  AdvertisementInterface.configureMembers({
    properties: {
      Type: { signature: 's', access: 'read' },
      ServiceUUIDs: { signature: 'as', access: 'read' },
      MinInterval: { signature: 'u', access: 'read' },
      MaxInterval: { signature: 'u', access: 'read' },
    },
    methods: { Release: {} },
  });

  const exported = new Map<string, InstanceType<typeof Interface>>();
  return {
    export(path, advertisement) {
      const iface = new AdvertisementInterface(advertisement);
      bus.export(path, iface);
      exported.set(path, iface);
    },
    unexport(path) {
      const iface = exported.get(path);
      if (!iface) return;
      exported.delete(path);
      bus.unexport(path, iface);
    },
    getProxyObject: (name, path) => bus.getProxyObject(name, path),
  };
}
