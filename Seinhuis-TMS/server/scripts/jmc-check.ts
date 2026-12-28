// Runs one motor on a JG_JMC hub at several speeds, with the command for six outputs, or for four.
// Do not use 4 on a hub with six: the short command can start E and F. Run by hand, in a terminal
// with Bluetooth access:
//   node server/scripts/jmc-check.ts [A-F] [6|4]
import type { NobleLike, PeripheralLike } from '../src/hardware/jmcHubs.ts';
import { COMMAND, command, command6, NAME_PREFIX, REPORT, SERVICE } from '../src/hardware/jmc.ts';

const OUTPUTS = 'ABCDEF';
const RUN_MS = 2500;
const PAUSE_MS = 1500;
const REPEAT_MS = 100;

const output = (process.argv[2] ?? 'A').toUpperCase();
const index = OUTPUTS.indexOf(output);
const outputs = process.argv[3] ?? '6';
if (output.length !== 1 || index < 0 || !['4', '6'].includes(outputs) || index >= Number(outputs)) {
  console.error('Usage: node server/scripts/jmc-check.ts [A-F] [6|4]');
  process.exit(1);
}

const build = outputs === '6' ? command6 : command;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const only = (percent: number) => [...OUTPUTS].map((_, i) => (i === index ? percent : 0));

const { default: library } = await import('@stoprocent/noble');
const noble = (library as unknown as { withBindings(): NobleLike }).withBindings();
await noble.waitForPoweredOnAsync();
console.log('Looking for the hub. Switch it on, and close the XP Block app and Seinhuis TMS.');
const hub = await new Promise<PeripheralLike>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('no hub found in 60 s')), 60_000);
  noble.on('discover', (peripheral) => {
    if (!peripheral.advertisement.localName?.startsWith(NAME_PREFIX)) return;
    clearTimeout(timer);
    resolve(peripheral);
  });
  noble.startScanningAsync([], true).catch(reject);
});
await noble.stopScanningAsync();
await hub.connectAsync();
const { characteristics } = await hub.discoverSomeServicesAndCharacteristicsAsync([SERVICE], [REPORT, COMMAND]);
const commands = characteristics.find(({ uuid }) => uuid === COMMAND);
if (!commands) throw new Error('this hub has no command characteristic');
console.log(`Connected to ${hub.advertisement.localName!.trim()}.`);

const reports = characteristics.find(({ uuid }) => uuid === REPORT);
let lastReport = '';
reports?.on('data', (data) => {
  const text = data.toString('hex');
  if (text !== lastReport) console.log(`  report from the hub: ${text}`);
  lastReport = text;
});
await reports?.subscribeAsync().catch(() => {});

let stopping = false;
/** Sends a command over and over, as the app does. */
async function send(bytes: Buffer, ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end && !stopping; await sleep(REPEAT_MS)) {
    await commands!.writeAsync(bytes, false);
  }
}

async function finish(code: number): Promise<never> {
  stopping = true;
  // The hub keeps its motors running without a stop.
  for (let i = 0; i < 3; i++) await commands!.writeAsync(build([]), false).catch(() => {});
  await Promise.race([hub.disconnectAsync().catch(() => {}), sleep(1000)]);
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void finish(1));

try {
  await send(build([]), 500);
  console.log(`\nMotor on output ${output}. Watch it: does it turn, and does the speed change?`);
  for (const [i, percent] of [20, 50, 100, -50].entries()) {
    if (stopping) break;
    const bytes = build(only(percent));
    console.log(`Test ${i + 1}: ${percent}%   (${bytes.toString('hex')})`);
    await send(bytes, RUN_MS);
    await send(build([]), PAUSE_MS);
  }
  if (!stopping) console.log('\nDone. Note per test: no movement, slow, medium or fast.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  await finish(1);
}
if (!stopping) await finish(0);
