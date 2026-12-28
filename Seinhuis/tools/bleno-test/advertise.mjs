// Tests whether bleno on macOS can drive the A Series box: it advertises the nine
// 16-bit service UUIDs the box listens to, in order.
//
// Usage (run in Terminal, it asks for Bluetooth access the first time):
//   node advertise.mjs selftest            checks the packet code against known packets, no Bluetooth
//   node advertise.mjs stop [seconds]      advertises the stop packet (default 60 s), for a scanner on another device
//   node advertise.mjs box [A|B|C|D] [percent] [ms]
//                                          pairs with the box (3.5 s), then one pulse on the output
//                                          (default A, 60 %, 50 ms; negative percent = backward), then stop
//
// A Mac does not see its own advertisements: check the order with a scanner on another
// device (for example nRF Connect on the iPhone), or with the box itself.

// Same data as BoxProtocol.ASeries in the app.
const STOP_DATA = [0x19c8, 0xb401, 0x4230, 0xfa27, 0x21c7, 0x94d2, 0x0abe, 0x86ed];
const PAIRING_DATA = [0x19c8, 0xb401, 0x4230, 0xfa27, 0x2123, 0x14d2, 0x8a3e, 0x62ed];
const PAIRING_TIME_MS = 3500;

// CRC-16 (poly 0x1021, reflected, init 0) over the 16 data bytes as sent (little-endian), XOR 0x919C.
function finish(data) {
  let crc = 0;
  for (const value of data) {
    for (const byte of [value & 0xff, value >> 8]) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
  }
  return [...data, crc ^ 0x919c].map((v) => v.toString(16).padStart(4, "0"));
}

function step(percent) {
  const size = Math.min(100, Math.abs(percent));
  if (size === 0) return 0;
  return Math.max(1, Math.min(7, Math.round((size * 7) / 100)));
}

// Speeds in percent for A, B, C and D.
function packet(speeds) {
  const nibble = (i) => {
    const percent = speeds[i] ?? 0;
    const s = step(percent);
    return s > 0 && percent > 0 ? s | 0x8 : s;
  };
  const data = [...STOP_DATA];
  data[5] ^= ((nibble(0) << 4) | nibble(1)) << 8;
  data[6] ^= (nibble(2) << 4) | nibble(3);
  return finish(data);
}

const stopPacket = finish(STOP_DATA);
const pairingPacket = finish(PAIRING_DATA);
const show = (uuids) => uuids.join(" ").toUpperCase();

function selftest() {
  const expect = (name, got, want) => {
    const ok = show(got) === want;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${show(got)}`);
    if (!ok) { console.log(`     want: ${want}`); process.exitCode = 1; }
  };
  expect("stop", stopPacket, "19C8 B401 4230 FA27 21C7 94D2 0ABE 86ED E3F9");
  expect("pairing", pairingPacket, "19C8 B401 4230 FA27 2123 14D2 8A3E 62ED E739");
  expect("speed 0 equals stop", packet([0, 0]), show(stopPacket));
  expect("A 57%, captured", packet([57]), "19C8 B401 4230 FA27 21C7 54D2 0ABE 86ED A88E");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const time = () => new Date().toISOString().slice(11, 23);

async function main() {
  const [mode = "selftest", ...args] = process.argv.slice(2);
  if (mode === "selftest") return selftest();

  // Loaded only here, so the self-test needs no Bluetooth.
  const { default: bleno } = await import("@stoprocent/bleno");
  bleno.on("stateChange", (s) => console.log(`${time()} Bluetooth state: ${s}`));
  bleno.on("advertisingStartError", (e) => console.log(`${time()} advertising error: ${e}`));
  console.log(`${time()} waiting for Bluetooth...`);
  await bleno.waitForPoweredOnAsync(10000);

  // bleno's mac binding silently ignores a start while CoreBluetooth still reports
  // isAdvertising (no callback, so a promise never settles). That flag can stay set for a
  // moment after a stop, so: stop first, then retry the start until it is confirmed.
  // The gap this adds is measured and printed.
  let advertising = false;
  const off = async () => {
    if (!advertising) return;
    await bleno.stopAdvertisingAsync();
    advertising = false;
  };
  const RETRY_MS = 20;
  const GIVE_UP_MS = 3000;
  const startConfirmed = (uuids) => new Promise((resolve, reject) => {
    let tries = 0;
    let timer;
    const done = (error) => {
      clearInterval(timer);
      bleno.removeListener("advertisingStart", done);
      if (error) reject(error); else resolve(tries);
    };
    bleno.on("advertisingStart", done);
    const attempt = () => {
      if (tries * RETRY_MS > GIVE_UP_MS) return done(new Error("advertising start never confirmed"));
      tries++;
      bleno._bindings.startAdvertising("", uuids);
    };
    timer = setInterval(attempt, RETRY_MS);
    attempt();
  });
  // Empty name: nine UUIDs (18 bytes) plus headers already fill most of the 31-byte packet.
  const advertise = async (label, uuids) => {
    const begin = performance.now();
    await off();
    const tries = await startConfirmed(uuids);
    advertising = true;
    const gap = (performance.now() - begin).toFixed(0);
    console.log(`${time()} ${label.padEnd(8)} ${show(uuids)}  (switch took ${gap} ms, ${tries} tries)`);
  };
  const stopAll = async () => {
    await advertise("stop", stopPacket);
    await sleep(500);
    await off();
    console.log(`${time()} advertising off`);
  };
  let quitting = false;
  process.on("SIGINT", async () => {
    if (quitting) process.exit(1); // second Ctrl-C: quit at once
    quitting = true;
    await stopAll();
    process.exit(0);
  });

  if (mode === "stop") {
    const seconds = Number(args[0] ?? 60);
    await advertise("stop", stopPacket);
    console.log(`Advertising for ${seconds} s. Check the order on the other device. Ctrl-C ends.`);
    await sleep(seconds * 1000);
    await off();
  } else if (mode === "box") {
    const output = (args[0] ?? "A").toUpperCase();
    const percent = Number(args[1] ?? 60);
    const ms = Number(args[2] ?? 50);
    if (!["A", "B", "C", "D"].includes(output)) throw new Error("output must be A, B, C or D");
    console.log("The box must be on already; it pairs with whatever sends the pairing packet first.");
    await advertise("pairing", pairingPacket);
    await sleep(PAIRING_TIME_MS);
    await advertise("stop", stopPacket);
    await sleep(1000);
    const pulse = packet(["A", "B", "C", "D"].map((name) => (name === output ? percent : 0)));
    // macOS drops repeated UUIDs; the app and the server then go one step slower.
    if (new Set(pulse).size < pulse.length) throw new Error("this speed gives a repeated UUID; use a lower percent");
    await advertise(`pulse ${output}`, pulse);
    await sleep(ms);
    await stopAll();
    console.log(`Did output ${output} move? Yes: bleno works for the A Series box.`);
  } else {
    throw new Error(`unknown mode ${mode}; use selftest, stop or box`);
  }
  process.exit(0);
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
