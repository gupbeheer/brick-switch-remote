// Test mode promises that no hardware code is loaded. main.ts loads the real drivers with
// import() only outside test mode, so everything its static imports reach must be free of them.
// The files are parsed, not run: running main would start a server.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = dirname(fileURLToPath(import.meta.url));

/** The modules a file imports when it runs, without `import()` and without type-only imports. */
function staticImports(file: string): string[] {
  // Type-only imports are gone once the types are stripped, as when Node runs the file.
  const code = stripTypeScriptTypes(readFileSync(file, 'utf8'));
  const specifiers: string[] = [];
  // At the start of a line, so comments and import() calls do not count.
  const patterns = [/^\s*(?:import|export)\b[^'"`()]*?\bfrom\s*['"]([^'"]+)['"]/gm, /^\s*import\s*['"]([^'"]+)['"]/gm];
  for (const pattern of patterns) for (const match of code.matchAll(pattern)) specifiers.push(match[1]!);
  return specifiers;
}

/** The files (relative to src/) and npm packages reached from `entry` through static imports. */
function staticGraph(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [resolve(src, entry)];
  for (const file of queue) {
    const name = relative(src, file);
    if (files.has(name)) continue;
    files.add(name);
    for (const specifier of staticImports(file)) {
      if (specifier.startsWith('.')) queue.push(resolve(dirname(file), specifier));
      else if (!specifier.startsWith('node:')) {
        const parts = specifier.split('/');
        packages.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!);
      }
    }
  }
  return { files, packages };
}

/** Bluetooth, Powered Up, MQTT and the MQTT broker. */
const HARDWARE_PACKAGES = ['@stoprocent/bleno', '@stoprocent/noble', 'node-poweredup', 'dbus-next', 'mqtt', 'aedes'];
const HARDWARE_FOLDERS = ['hardware/', 'drivers/aseries/', 'drivers/xinlijie/', 'drivers/broadcastDriver.ts', 'drivers/jmc/', 'drivers/poweredUp/', 'drivers/mqtt/'];
/** The pure driver infos, which test mode refuses configs with; they have no runtime imports. */
const INFOS = ['drivers/aseries/info.ts', 'drivers/xinlijie/info.ts', 'drivers/jmc/info.ts', 'drivers/poweredUp/info.ts', 'drivers/mqtt/info.ts'];

describe("main.ts's static imports", () => {
  const { files, packages } = staticGraph('main.ts');

  it('are found by parsing', () => {
    expect(files).toContain('drivers/simulated/driver.ts');
    expect(files).toContain('drivers/simulated/simulation.ts');
    expect(files).toContain('server.ts');
    expect(packages).toContain('ws');
  });

  it('reach no hardware code', () => {
    const hardware = [...files].filter(
      (file) => HARDWARE_FOLDERS.some((folder) => file.startsWith(folder)) && !INFOS.includes(file),
    );
    expect(hardware).toEqual([]);
  });

  it('reach no Bluetooth, MQTT or broker package', () => {
    expect([...packages].filter((name) => HARDWARE_PACKAGES.includes(name))).toEqual([]);
  });

  it.each(INFOS)('reach %s, which loads nothing at run time', (info) => {
    expect([...staticGraph(info).files]).toEqual([info]);
    expect(staticGraph(info).packages.size).toBe(0);
  });

  it('would see hardware code reached from a real driver', () => {
    const real = staticGraph('drivers/aseries/driver.ts');
    expect([...real.files].some((file) => file.startsWith('hardware/'))).toBe(true);
    expect(staticGraph('drivers/mqtt/driver.ts').packages).toContain('mqtt');
  });
});
