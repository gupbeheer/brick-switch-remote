import dbus from 'dbus-next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BlenoAdvertiser } from './blenoAdvertiser.ts';
import { adaptBus, BluezAdvertiser, type Advertisement, type BusLike } from './bluezAdvertiser.ts';
import { createAdvertiser } from './createAdvertiser.ts';

// The real one loads the native module as soon as it is constructed.
vi.mock('./blenoAdvertiser.ts', () => ({ BlenoAdvertiser: class {} }));

const PATH = '/nl/seinhuis/tms/adv0';

// Stands in for BlueZ: logs the calls; a register or unregister fails or waits on request.
class FakeBus implements BusLike {
  log: string[] = [];
  exported = new Map<string, Advertisement>();
  registered = false;
  registerError: Error | undefined;
  unregisterError: Error | undefined;
  holdRegister: Promise<void> | undefined;

  export(path: string, advertisement: Advertisement): void {
    this.exported.set(path, advertisement);
  }

  unexport(path: string): void {
    this.exported.delete(path);
  }

  async getProxyObject(name: string, path: string) {
    this.log.push(`proxy ${name} ${path}`);
    return {
      getInterface: (iface: string) => {
        this.log.push(`interface ${iface}`);
        return {
          RegisterAdvertisement: async (objectPath: string, options: object) => {
            const uuids = this.exported.get(objectPath)?.ServiceUUIDs;
            this.log.push(`register ${objectPath} ${JSON.stringify(options)} ${uuids?.join()}`);
            await this.holdRegister;
            if (this.registerError) throw this.registerError;
            this.registered = true;
          },
          UnregisterAdvertisement: async (objectPath: string) => {
            this.log.push(`unregister ${objectPath}`);
            if (this.unregisterError) throw this.unregisterError;
            this.registered = false;
          },
        };
      },
    };
  }

  // Only the advertisement calls, without the lookup of the manager.
  calls(): string[] {
    return this.log.filter((line) => /^(un)?register/.test(line));
  }
}

describe('BluezAdvertiser', () => {
  let bus: FakeBus;
  let advertiser: BluezAdvertiser;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    bus = new FakeBus();
    advertiser = new BluezAdvertiser(bus);
  });

  it('registers a broadcast advertisement with the UUIDs in order', async () => {
    await advertiser.advertise(['19C8', 'B401']);
    const advertisement = bus.exported.get(PATH);
    expect(advertisement?.interfaceName).toBe('org.bluez.LEAdvertisement1');
    expect(advertisement?.Type).toBe('broadcast');
    expect(advertisement?.ServiceUUIDs).toEqual(['19C8', 'B401']);
    expect(advertisement).toMatchObject({ MinInterval: 20, MaxInterval: 20 });
    expect(bus.log).toEqual([
      'proxy org.bluez /org/bluez/hci0',
      'interface org.bluez.LEAdvertisingManager1',
      `register ${PATH} {} 19C8,B401`,
    ]);
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/registered in \d+ ms/));
  });

  it('uses the given advertising interval', async () => {
    await new BluezAdvertiser(bus, '/org/bluez/hci0', 100).advertise(['19C8']);
    expect(bus.exported.get(PATH)).toMatchObject({ MinInterval: 100, MaxInterval: 100 });
  });

  it('uses the given adapter', async () => {
    await new BluezAdvertiser(bus, '/org/bluez/hci1').advertise(['19C8']);
    expect(bus.log[0]).toBe('proxy org.bluez /org/bluez/hci1');
  });

  it('unregisters before registering a new list', async () => {
    await advertiser.advertise(['19C8']);
    await advertiser.advertise(['B401']);
    expect(bus.calls()).toEqual([
      `register ${PATH} {} 19C8`,
      `unregister ${PATH}`,
      `register ${PATH} {} B401`,
    ]);
  });

  it('unregisters on stop', async () => {
    await advertiser.advertise(['19C8']);
    await advertiser.stop();
    expect(bus.calls().at(-1)).toBe(`unregister ${PATH}`);
    expect(bus.registered).toBe(false);
    expect(bus.exported.size).toBe(0);
  });

  it('leaves nothing registered after a failed advertise', async () => {
    bus.registerError = new Error('refused');
    await expect(advertiser.advertise(['19C8'])).rejects.toThrow('refused');
    expect(bus.registered).toBe(false);
    expect(bus.exported.size).toBe(0);
  });

  it.each(['advertise', 'stop'] as const)('supersedes a pending advertise by %s', async (next) => {
    let release = () => {};
    bus.holdRegister = new Promise((resolve) => (release = resolve));
    const first = expect(advertiser.advertise(['19C8'])).rejects.toThrow('superseded');
    await vi.waitFor(() => expect(bus.calls()).toHaveLength(1));
    const second = next === 'stop' ? advertiser.stop() : advertiser.advertise(['B401']);
    release();
    await Promise.all([first, second]);
    expect(bus.calls().slice(1)).toEqual(
      next === 'stop' ? [`unregister ${PATH}`] : [`unregister ${PATH}`, `register ${PATH} {} B401`],
    );
    expect(bus.registered).toBe(next === 'advertise');
  });

  it('does not send an advertise that is superseded before it starts', async () => {
    const first = expect(advertiser.advertise(['19C8'])).rejects.toThrow('superseded');
    await advertiser.advertise(['B401']);
    await first;
    expect(bus.calls()).toEqual([`register ${PATH} {} B401`]);
  });

  it('keeps the advertisement when unregistering fails, and tries again', async () => {
    await advertiser.advertise(['19C8']);
    bus.unregisterError = new Error('busy');
    await expect(advertiser.stop()).rejects.toThrow('busy');
    bus.unregisterError = undefined;
    await advertiser.stop();
    expect(bus.registered).toBe(false);
  });

  it('accepts that BlueZ no longer knows the advertisement', async () => {
    await advertiser.advertise(['19C8']);
    bus.unregisterError = Object.assign(new Error('gone'), { type: 'org.bluez.Error.DoesNotExist' });
    await advertiser.stop();
    expect(bus.exported.size).toBe(0);
  });

  it('forgets the advertisement when BlueZ releases it', async () => {
    await advertiser.advertise(['19C8']);
    bus.exported.get(PATH)?.Release();
    await advertiser.stop();
    expect(bus.calls()).toEqual([`register ${PATH} {} 19C8`]);
    expect(bus.exported.size).toBe(0);
  });
});

describe('adaptBus', () => {
  it('exports the advertisement as a dbus-next interface', () => {
    const exported: dbus.interface.Interface[] = [];
    const unexported: dbus.interface.Interface[] = [];
    const real = {
      export: (_path: string, iface: dbus.interface.Interface) => void exported.push(iface),
      unexport: (_path: string, iface: dbus.interface.Interface) => void unexported.push(iface),
      getProxyObject: async () => ({}),
    };
    const release = vi.fn();
    const bus = adaptBus(dbus, real as unknown as dbus.MessageBus);
    bus.export(PATH, {
      interfaceName: 'org.bluez.LEAdvertisement1',
      Type: 'broadcast',
      ServiceUUIDs: ['19C8', 'B401'],
      MinInterval: 20,
      MaxInterval: 20,
      Release: release,
    });
    const iface = exported[0] as dbus.interface.Interface & Record<string, any>;
    const xml = (iface as any).$introspect();
    expect(xml.$.name).toBe('org.bluez.LEAdvertisement1');
    expect(xml.property.map((p: any) => p.$)).toEqual([
      { name: 'Type', type: 's', access: 'read' },
      { name: 'ServiceUUIDs', type: 'as', access: 'read' },
      { name: 'MinInterval', type: 'u', access: 'read' },
      { name: 'MaxInterval', type: 'u', access: 'read' },
    ]);
    expect(xml.method.map((m: any) => m.$.name)).toEqual(['Release']);
    expect([iface.Type, iface.ServiceUUIDs]).toEqual(['broadcast', ['19C8', 'B401']]);
    expect([iface.MinInterval, iface.MaxInterval]).toEqual([20, 20]);
    iface.Release();
    expect(release).toHaveBeenCalled();
    bus.unexport(PATH);
    expect(unexported).toEqual([iface]);
  });
});

describe('createAdvertiser', () => {
  it('picks BlueZ on Linux and bleno on macOS or on request', () => {
    expect(createAdvertiser('linux', {})).toBeInstanceOf(BluezAdvertiser);
    expect(createAdvertiser('linux', { SEINHUIS_ADVERTISER: 'bleno' })).toBeInstanceOf(BlenoAdvertiser);
    expect(createAdvertiser('darwin', {})).toBeInstanceOf(BlenoAdvertiser);
  });

  it('refuses other platforms', () => {
    expect(() => createAdvertiser('win32', {})).toThrow('unsupported platform');
  });
});
