# Seinhuis TMS Part 1 (Server, Hardware, Manual Control) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Node server that connects Powered Up hubs and throws switches on A Series boxes, with a web page for throttles, switch buttons, settings and an emergency stop, running on the Mac and on a Raspberry Pi.
**Architecture:** One Node process owns all Bluetooth: `Hubs` (node-poweredup) for trains, an `Advertiser` (bleno on macOS, BlueZ D-Bus on Linux) behind a `PacketQueue` for the switch boxes. A `Controller` holds all state and is the only thing the WebSocket layer calls. The browser gets the full state after every change and sends small JSON commands.
**Tech Stack:** Node 24 (runs `.ts` directly, erasable syntax only), TypeScript, `ws`, `node-poweredup` 10, `@stoprocent/bleno` 0.13, `dbus-next` (Linux only), Vite + React 19, Vitest.
**Spec:** `docs/specs/2026-12-25-seinhuis-tms-design.md` (part 1 section).
**Assumptions:**
- Assumes one advertisement at a time is enough for all boxes (pulses run one after another) — will NOT work if switches must move at exactly the same moment.
- Assumes several A Series boxes can be told apart (checked in Task 1) — if not, Tasks 3–5 still hold, but more than one A Series box cannot be used; see Task 1 for what to do.
- Assumes train motors on 88009 hubs, port A by default — will NOT drive other hub types without changes in `PoweredUpHubs`.
- Assumes the home network is trusted; the optional PIN only stops casual use, it is not real security.

## Global Constraints

- No "LEGO" in names of folders, files, packages or the app. The app name is "Seinhuis TMS".
- Everything in code, comments and docs is English. UI text is English (source) and Dutch; every UI string exists in both `en.json` and `nl.json`.
- License MIT (repository `LICENSE`); every new `package.json` has `"license": "MIT"`.
- Node 24; TypeScript with `erasableSyntaxOnly` (no enums, no namespaces, no parameter properties); imports use `.ts` extensions.
- Switch pulse defaults: power 60 %, run time 50 ms (tested on the real A Series box).
- A Series pairing: pairing packet for 3.5 s, then the stop packet. Packets as in `Seinhuis/CLAUDE.md`, section "Protocol: A Series".
- Nothing moves without an explicit command; no automatic retry of anything that moves.
- Speeds are percent, −100 to 100.
- Tests never touch real Bluetooth; they use `FakeAdvertiser` and `FakeHubs`.

## Review Focus

1. Malformed, unknown or oversized WebSocket messages → answered with an error, server keeps running (Task 11 test).
2. Speed NaN, missing or outside −100..100 → clamped to the range, NaN rejected (Task 10 test).
3. Throwing a switch with an unknown id, or whose box has no pairing yet → error in state, no packet sent (Task 10 test).
4. Emergency stop while pulses wait in the queue → queue emptied, stop packet on the air, every train at 0 (Task 5 and Task 10 tests).
5. Missing or corrupt `config.json` → server starts with an empty config and keeps the corrupt file as `config.json.bak` (Task 9 test).

## File Structure

```
controller/
  package.json                  npm workspace root (server, web), scripts
  tsconfig.base.json
  vitest.config.ts
  CLAUDE.md                     how to run, test, deploy
  server/
    package.json
    src/
      hardware/aSeries.ts       A Series packets (pure)
      hardware/advertiser.ts    Advertiser interface + FakeAdvertiser
      hardware/blenoAdvertiser.ts   macOS
      hardware/bluezAdvertiser.ts   Linux, BlueZ D-Bus
      hardware/createAdvertiser.ts  picks one by platform/env
      hardware/packetQueue.ts   one packet on the air at a time
      hardware/aSeriesBox.ts    pair, pulse
      hardware/hubs.ts          Hubs interface, FakeHubs, PoweredUpHubs
      config.ts                 types, defaults, validation, load/save
      controller.ts             state, commands, stop all
      protocol.ts               message types + parsing
      server.ts                 http (static files) + ws
      main.ts                   wiring, signals
    scripts/hardware-check.ts   risk test: hubs + switches together
    deploy/seinhuis-tms.service systemd unit
  web/
    package.json, vite.config.ts, index.html
    src/main.tsx, App.tsx, useServer.ts
    src/pages/Drive.tsx, Settings.tsx
    src/components/EmergencyStop.tsx
    src/i18n/en.json, nl.json, i18n.ts
```

---

### Task 1: Risk test — can two A Series boxes be told apart?

**Files:** none (manual test with the existing `Seinhuis/tools/bleno-test/advertise.mjs`).

**Interfaces:**
- Consumes: nothing
- Produces: a decision recorded in `Seinhuis/session-log.md`

**Security flag:** `none`

**Does NOT cover:** finding a per-box address in the protocol; that is separate research if this test fails.

- [ ] **Step 1: The user switches two A Series boxes on, each with a drive on output A, and closes Seinhuis on the iPhone.**
- [ ] **Step 2: Run in a terminal with Bluetooth access (not Claude's shell):** `cd Seinhuis/tools/bleno-test && node advertise.mjs box A 60 50`
- [ ] **Step 3: Then switch box 2 off, switch box 1 off and on again, run the same command, and switch box 2 on afterwards; send `node advertise.mjs box A -60 50` without pairing box 2 again.**
Expected outcome, one of:
  - (a) Step 2 moves both, step 3 moves only box 1: a box obeys only after pairing, but all paired boxes obey the same packets → A Series gives at most 2 switches per sender. Record it; continue with this plan (one A Series box), and plan protocol research (vary the pairing bytes) separately.
  - (b) Both move in step 3 as well: boxes need no pairing at all. Same consequence as (a).
  - (c) Only one box moves in step 2: pairing binds a box to something per run; record which.
- [ ] **Step 4: Append the outcome under a `## 2026-12-25 [saved]`-style entry in `Seinhuis/session-log.md` (Decisions: one line with the outcome).**

### Task 2: Workspace scaffold

**Files:**
- Create: `controller/package.json`, `controller/tsconfig.base.json`, `controller/vitest.config.ts`, `controller/server/package.json`, `controller/server/tsconfig.json`, `controller/web/package.json`, `controller/web/tsconfig.json`, `controller/server/src/smoke.test.ts`
- Modify: `.gitignore` (add `controller/server/data/` and `controller/web/dist/`)

**Interfaces:**
- Consumes: nothing
- Produces: scripts `npm test` (Vitest, all), `npm run dev:server` (`node --watch server/src/main.ts`), `npm run build:web` (`vite build` in web), `npm start` (`node server/src/main.ts`), all run from `controller/`

**Security flag:** `none`

- [x] **Step 1: Write the content.**
  - Root `package.json`: `"name": "seinhuis-tms"`, `"private": true`, `"license": "MIT"`, `"type": "module"`, `"workspaces": ["server", "web"]`, `"engines": {"node": ">=24"}`, the four scripts above, devDependencies `typescript`, `vitest`.
  - `tsconfig.base.json`: `"target": "es2023"`, `"module": "nodenext"`, `"strict": true`, `"noEmit": true`, `"allowImportingTsExtensions": true`, `"erasableSyntaxOnly": true`, `"verbatimModuleSyntax": true`, `"skipLibCheck": true`.
  - `server/package.json`: `"name": "@seinhuis-tms/server"`, dependencies `ws`, `node-poweredup@^10.1.0`, `@stoprocent/bleno@^0.13.1`; optionalDependencies `dbus-next`; devDependencies `@types/ws`, `@types/node`.
  - `web/package.json`: `"name": "@seinhuis-tms/web"`, dependencies `react@^19`, `react-dom@^19`; devDependencies `vite`, `@vitejs/plugin-react`, `@types/react`, `@types/react-dom`, `@testing-library/react`, `jsdom`.
  - `vitest.config.ts`: projects `server/src/**/*.test.ts` (environment node) and `web/src/**/*.test.tsx?` (environment jsdom).
  - `smoke.test.ts`: `expect(1 + 1).toBe(2)`.
- [x] **Step 2: Install.** Run: `cd controller && npm install` — Expected: exit 0.
- [x] **Step 3: Verify.** Run: `cd controller && npx vitest run server/src/smoke.test.ts` — Expected: 1 passed. Then delete `smoke.test.ts`.
- [x] **Step 4: Commit** `controller/`, `.gitignore`: `git commit -m "Scaffold Seinhuis TMS workspace"`

### Task 3: A Series packets

**Files:**
- Create: `controller/server/src/hardware/aSeries.ts`
- Test: `controller/server/src/hardware/aSeries.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `PAIRING: readonly string[]`, `STOP: readonly string[]`, `step(percent: number): number`, `packet(speedA: number, speedB: number): string[]` — UUIDs as 4-digit uppercase hex strings, in order.

**Security flag:** `none`

- [x] **Step 1: Write failing tests**

```ts
expect(STOP.join(" ")).toBe("19C8 B401 4230 FA27 21C7 94D2 0ABE 86ED E3F9");
expect(PAIRING.join(" ")).toBe("19C8 B401 4230 FA27 2123 14D2 8A3E 62ED E739");
expect(packet(0, 0)).toEqual([...STOP]);
expect(packet(60, 0).join(" ")).toBe("19C8 B401 4230 FA27 21C7 54D2 0ABE 86ED A88E"); // captured on the real box
expect(step(0)).toBe(0); expect(step(1)).toBe(1); expect(step(60)).toBe(4); expect(step(-100)).toBe(7); expect(step(250)).toBe(7);
// high byte of UUID 6 = 0x94 XOR (nibbleA << 4 | nibbleB), nibble = forward bit 8 + step
expect(packet(-60, 0)[5].slice(0, 2)).toBe((0x94 ^ 0x40).toString(16).toUpperCase());
expect(packet(0, 100)[5].slice(0, 2)).toBe((0x94 ^ 0x0F).toString(16).toUpperCase());
```

- [x] **Step 2: Run** `cd controller && npx vitest run server/src/hardware/aSeries.test.ts` — Expected: FAIL (module not found).
- [x] **Step 3: Implement** in `aSeries.ts`. Port `step`, `packet` and `finish` (CRC-16, poly 0x1021 reflected = 0x8408, init 0, over the 16 data bytes little-endian, XOR 0x919C) from `Seinhuis/tools/bleno-test/advertise.mjs`.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add A Series packets to the TMS server"`

### Task 4: Advertiser interface, fake and bleno

**Files:**
- Create: `controller/server/src/hardware/advertiser.ts`, `controller/server/src/hardware/blenoAdvertiser.ts`
- Test: `controller/server/src/hardware/advertiser.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `interface Advertiser { advertise(uuids: readonly string[]): Promise<void>; stop(): Promise<void>; }` — `advertise` resolves once the packet is on the air and replaces what was there.
  - `class FakeAdvertiser implements Advertiser { sent: Array<{ at: number; uuids: string[] | null }> }` — records `Date.now()` and the list (`null` for stop); `failNext: boolean` makes the next `advertise` reject with `Error("advertise failed")`.
  - `class BlenoAdvertiser implements Advertiser` — constructor `()`; waits for `poweredOn` (10 s timeout, then rejects).

**Security flag:** `none`

**Does NOT cover:** testing bleno itself; `BlenoAdvertiser` is checked by hand in Task 8.

- [x] **Step 1: Failing tests for `FakeAdvertiser`:** after `advertise(["19C8"])` then `stop()`, `sent.map(s => s.uuids)` equals `[["19C8"], null]`; with `failNext = true`, `advertise` rejects with "advertise failed" and nothing is recorded.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/hardware/advertiser.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement** `FakeAdvertiser`, then `BlenoAdvertiser`: stop before each start, then call the binding's start every 20 ms until `advertisingStart` fires (give up after 3 s with an error), with an empty name. This is the workaround from `Seinhuis/tools/bleno-test/advertise.mjs`: bleno's mac binding ignores a start while CoreBluetooth still reports advertising. Import bleno lazily inside the constructor so tests never load it.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add Advertiser with fake and bleno implementations"`

### Task 5: Packet queue and A Series box

**Files:**
- Create: `controller/server/src/hardware/packetQueue.ts`, `controller/server/src/hardware/aSeriesBox.ts`
- Test: `controller/server/src/hardware/aSeriesBox.test.ts`

**Interfaces:**
- Consumes: `Advertiser`, `FakeAdvertiser` (Task 4); `PAIRING`, `STOP`, `packet` (Task 3)
- Produces:
  - `class PacketQueue { constructor(advertiser: Advertiser); run(steps: Array<{ uuids: readonly string[]; ms: number }>, idle: readonly string[]): Promise<void>; cancel(idle: readonly string[]): Promise<void>; }` — jobs run one at a time in order; after a job its `idle` packet stays on the air; `cancel` drops waiting jobs (their promises reject with `Error("cancelled")`), cuts a running step short and puts `idle` on the air.
  - `type Output = "A" | "B"`
  - `class ASeriesBox { constructor(queue: PacketQueue); paired: boolean; pair(): Promise<void>; pulse(output: Output, percent: number, ms: number): Promise<void>; }` — `pair` = PAIRING for 3500 ms, then STOP; `pulse` rejects with `Error("box not paired")` before a pairing; `pulse` = `packet(...)` for `ms`, then STOP. `ms` is clamped to 10..2000.

**Security flag:** `none`

**Does NOT cover:** retrying a failed packet (by design, nothing that moves is retried).

- [x] **Step 1: Failing tests** (Vitest fake timers):
  - `pair()` sends PAIRING, and after 3500 ms STOP; `paired` becomes true.
  - `pulse("A", 60, 50)` before `pair()` rejects with "box not paired", nothing sent.
  - After pairing, `pulse("A", 60, 50)` sends `packet(60, 0)`, then STOP 50 ms later.
  - Two pulses started together are sent one after the other: `packet(60,0)`, STOP, `packet(0,-60)`, STOP.
  - `cancel(STOP)` while the second pulse waits: the second promise rejects with "cancelled", the last packet sent is STOP, and nothing is sent afterwards.
  - An advertiser failure rejects that pulse and the next pulse still runs.
  - `pulse("A", 60, 5000)` holds the packet for 2000 ms.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/hardware/aSeriesBox.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement** `PacketQueue` (a promise chain plus a cancel token; the sleep between steps uses `setTimeout` and can be cut short) and `ASeriesBox`.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add packet queue and A Series box"`

### Task 6: Hubs

**Files:**
- Create: `controller/server/src/hardware/hubs.ts`
- Test: `controller/server/src/hardware/hubs.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `type Port = "A" | "B"`
  - `interface HubInfo { id: string; name: string; connected: boolean; battery: number | null }`
  - `interface Hubs { scan(): void; stopScan(): void; list(): HubInfo[]; connect(id: string): Promise<void>; setPower(id: string, port: Port, percent: number): Promise<void>; onChange(cb: () => void): void; onDisconnect(cb: (id: string) => void): void; }`
  - `class FakeHubs implements Hubs` — `add(info: HubInfo)`, `drop(id)` (marks it disconnected and fires `onDisconnect`), `power: Map<string, number>` keyed `"<id>/<port>"`.
  - `class PoweredUpHubs implements Hubs` — constructor `(poweredUp?: PoweredUPLike)`. `PoweredUPLike` is the subset of node-poweredup's `PoweredUP` it uses: `scan()`, `stop()`, `on("discover", (hub) => void)`.

**Security flag:** `none`

**Does NOT cover:** hub types other than 88009 and devices other than a motor on the given port.

- [x] **Step 1: Failing tests:**
  - `PoweredUpHubs` with a fake `PoweredUPLike`: a discovered hub (uuid "h1", name "Train 1") appears in `list()` as not connected; after `connect("h1")` it is connected; the hub's `disconnect` event fires `onDisconnect("h1")`.
  - `setPower("h1", "A", 150)` calls the device's `setPower(100)`; `setPower` on an unknown id rejects with `Error("hub not connected")`.
  - `FakeHubs.drop` fires `onDisconnect`.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/hardware/hubs.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement.** Use `hub.uuid` as the id, then `hub.connect()`, `hub.waitForDeviceAtPort(port)` (cached per port), `device.setPower(clamped)` and `hub.batteryLevel`. Create `new PoweredUP()` lazily when no instance is passed in.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add Powered Up hubs with a fake"`

### Task 7: BlueZ advertiser and platform choice

**Files:**
- Create: `controller/server/src/hardware/bluezAdvertiser.ts`, `controller/server/src/hardware/createAdvertiser.ts`
- Test: `controller/server/src/hardware/bluezAdvertiser.test.ts`

**Interfaces:**
- Consumes: `Advertiser`, `BlenoAdvertiser` (Task 4)
- Produces:
  - `class BluezAdvertiser implements Advertiser` — constructor `(bus?: BusLike, adapterPath = "/org/bluez/hci0")`.
  - `createAdvertiser(platform = process.platform, env = process.env): Advertiser` — on `darwin`, `BlenoAdvertiser`; on `linux`, `BluezAdvertiser` unless `SEINHUIS_ADVERTISER=bleno`; otherwise it throws `Error("unsupported platform")`.

**Security flag:** `none`

**Does NOT cover:** BlueZ versions without LEAdvertisingManager1 (before 5.43); checked by hand on the Pi.

- [x] **Step 1: Failing tests with a fake `BusLike`:**
  - `advertise(["19C8","B401"])` exports an object at `/nl/seinhuis/tms/adv0` with interface `org.bluez.LEAdvertisement1`, properties `Type: "broadcast"` and `ServiceUUIDs: ["19C8","B401"]` (order kept), and calls `RegisterAdvertisement(path, {})`.
  - A second `advertise` first calls `UnregisterAdvertisement`, then registers again with the new list.
  - `stop()` unregisters.
  - `createAdvertiser("linux", {})` is a `BluezAdvertiser`; `createAdvertiser("win32", {})` throws.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/hardware/bluezAdvertiser.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement** with `dbus-next` (system bus), loaded lazily. The advertisement object implements `Release()`. Log the time each register takes.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add BlueZ advertiser for the Raspberry Pi"`

### Task 8: Risk test — hubs and switches together (Mac, then Pi)

**Files:**
- Create: `controller/server/scripts/hardware-check.ts`

**Interfaces:**
- Consumes: `createAdvertiser` (Task 7), `PacketQueue`, `ASeriesBox` (Task 5), `PoweredUpHubs` (Task 6)
- Produces: a decision on which Linux Bluetooth option to use, recorded in `Seinhuis/session-log.md`

**Security flag:** `none`

- [ ] **Step 1: Write the script.** (Written on branch `tms-drivers` as `controller/server/scripts/hardware-check.ts`, using the drivers, because the part 1 box code is replaced there.) `node server/scripts/hardware-check.ts [hubCount=3] [seconds=30]`:
  1. Scan and connect `hubCount` hubs, printing each one.
  2. Pair the box.
  3. Run every train at 30 %.
  4. Every 3 s, pulse A at +60 / −60 (50 ms), alternating, and print the advertise time.
  5. Then stop all and exit. Ctrl-C also stops all.
- [ ] **Step 2: Mac.** The user runs it in a terminal with Bluetooth access. Expected: all hubs stay connected, every pulse moves the switch, and the trains keep running.
- [ ] **Step 3: Pi** (Pi 5, network cable, Node 24, `cd controller && npm install`). Try in order and stop at the first that passes Step 2's expectations:
  - (1) `NOBLE_BINDINGS=dbus node server/scripts/hardware-check.ts`
  - (2) `sudo systemctl stop bluetooth`, `sudo setcap cap_net_raw+eip $(readlink -f $(which node))`, then `NOBLE_MULTI_ROLE=1 SEINHUIS_ADVERTISER=bleno node server/scripts/hardware-check.ts`
  - (3) The same as (2), with a USB adapter and `BLENO_HCI_DEVICE_ID=1`
- [ ] **Step 4: Record** the working option and the measured advertise times in `Seinhuis/session-log.md`, and as the default env in `deploy/seinhuis-tms.service` (Task 13).
- [ ] **Step 5: Commit** `git commit -m "Add hardware check script"`

### Task 9: Config

**Files:**
- Create: `controller/server/src/config.ts`
- Test: `controller/server/src/config.test.ts`

**Interfaces:**
- Consumes: `Port` (Task 6), `Output` (Task 5)
- Produces:
  - `interface BoxConfig { id: string; name: string; kind: "aseries" }`
  - `interface SwitchConfig { id: string; name: string; boxId: string; output: Output; power: number; ms: number; straightIsForward: boolean }`
  - `interface TrainConfig { id: string; name: string; hubId: string; port: Port }`
  - `interface Config { boxes: BoxConfig[]; switches: SwitchConfig[]; trains: TrainConfig[]; pin: string | null }`
  - `emptyConfig(): Config`, `parseConfig(json: unknown): Config` (throws `Error` naming the bad field)
  - `loadConfig(path: string): Promise<Config>`, `saveConfig(path: string, config: Config): Promise<void>`
  - `newSwitch(id: string, boxId: string, output: Output): SwitchConfig` (power 60, ms 50, `straightIsForward: true`, name `""`)

**Security flag:** `security` (parses a file and, through Task 10, user-supplied settings)

**Does NOT cover:** migrating older config versions (there are none).

- [x] **Step 1: Failing tests:**
  - A missing file gives `emptyConfig()`.
  - A corrupt JSON file gives `emptyConfig()` and the file is renamed to `config.json.bak`.
  - `parseConfig` rejects a switch with `output: "C"`, `power: 150`, `ms: 0`, or an unknown `boxId`, naming the field.
  - Names are trimmed and limited to 40 characters.
  - `saveConfig` then `loadConfig` round-trips. The save writes a temporary file, then renames it.
  - `newSwitch("s1","b1","A")` has power 60 and ms 50.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/config.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement** with hand-written checks (no schema library). Limits: power 1..100, ms 10..2000, pin null or 4–8 digits.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add TMS config with validation"`

### Task 10: Controller

**Files:**
- Create: `controller/server/src/controller.ts`
- Test: `controller/server/src/controller.test.ts`

**Interfaces:**
- Consumes: `Hubs`, `FakeHubs`, `HubInfo` (Task 6); `PacketQueue`, `ASeriesBox` (Task 5); `FakeAdvertiser` (Task 4); `STOP` (Task 3); `Config`, `parseConfig`, `newSwitch`, `TrainConfig`, `SwitchConfig`, `BoxConfig` (Task 9)
- Produces:
  - `type Position = "straight" | "turn"`
  - `interface State { config: Omit<Config, "pin"> & { hasPin: boolean }; hubs: HubInfo[]; speeds: Record<string, number>; switchPositions: Record<string, Position | null>; pairedBoxes: string[]; busy: string[]; errors: string[] }`
  - `class Controller { constructor(deps: { hubs: Hubs; queue: PacketQueue; config: Config; save: (c: Config) => Promise<void> }); state(): State; onChange(cb: (s: State) => void): void; setSpeed(trainId: string, percent: number): Promise<void>; throwSwitch(switchId: string, position: Position): Promise<void>; pairBox(boxId: string): Promise<void>; stopAll(reason?: string): Promise<void>; scanHubs(): void; connectHub(hubId: string): Promise<void>; saveTrain(t: TrainConfig): Promise<void>; deleteTrain(id: string): Promise<void>; saveSwitch(s: SwitchConfig): Promise<void>; deleteSwitch(id: string): Promise<void>; saveBox(b: BoxConfig): Promise<void>; deleteBox(id: string): Promise<void>; setPin(pin: string | null): Promise<void>; checkPin(pin: string): boolean; dismissError(index: number): void }`

**Security flag:** `security` (PIN check)

**Does NOT cover:** driving trains or switches on its own; that is part 3.

- [x] **Step 1: Failing tests** with `FakeHubs`, `FakeAdvertiser` and fake timers:
  - `setSpeed("t1", 150)` sets 100 on the train's hub and port.
  - `setSpeed("t1", NaN)` adds an error and sets no power.
  - `setSpeed` for a train whose hub is not connected adds the error "hub not connected".
  - `throwSwitch("s1", "turn")` with `straightIsForward: true` pulses the switch's output at `-power` for `ms`, and `switchPositions.s1` becomes "turn". With an unknown id or an unpaired box, an error is added and nothing is sent.
  - `stopAll()` sets every connected train to 0, cancels the queue (the last packet is STOP), and empties `busy`.
  - `FakeHubs.drop("h1")` triggers `stopAll` and the error "hub disconnected: <name>".
  - `deleteBox` with switches still linked to it rejects. `saveSwitch` with an invalid power rejects, and nothing is saved.
  - `checkPin` compares with `crypto.timingSafeEqual`, and is true when no PIN is set.
  - `state().config` never contains the PIN.
  - `errors` keeps the last 20 entries.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/controller.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement.** Use one `ASeriesBox` per box config, all sharing the one queue. Every change calls the `onChange` callbacks with a fresh `state()`. Config edits go through `parseConfig` before `save`.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add TMS controller"`

### Task 11: Protocol, server and wiring

**Files:**
- Create: `controller/server/src/protocol.ts`, `controller/server/src/server.ts`, `controller/server/src/main.ts`
- Test: `controller/server/src/protocol.test.ts`, `controller/server/src/server.test.ts`

**Interfaces:**
- Consumes: `Controller`, `State`, `Position` (Task 10); `loadConfig`, `saveConfig` (Task 9); `createAdvertiser` (Task 7); `PacketQueue` (Task 5); `PoweredUpHubs` (Task 6)
- Produces:
  - `type ClientMessage =` one of `{type:"auth", pin}`, `{type:"setSpeed", trainId, percent}`, `{type:"stopAll"}`, `{type:"throwSwitch", switchId, position}`, `{type:"pairBox", boxId}`, `{type:"scanHubs"}`, `{type:"connectHub", hubId}`, `{type:"saveTrain", train}`, `{type:"deleteTrain", id}`, `{type:"saveSwitch", switch}`, `{type:"deleteSwitch", id}`, `{type:"saveBox", box}`, `{type:"deleteBox", id}`, `{type:"setPin", pin}`, `{type:"dismissError", index}`
  - `type ServerMessage = {type:"state", state: State} | {type:"authRequired"} | {type:"error", message: string} | {type:"heartbeat"}` (heartbeat every 5 s; added in Task 12 fix round)
  - `parseClientMessage(raw: string): ClientMessage` (throws `Error` with the reason)
  - `startServer(opts: { controller: Controller; port: number; webDir: string }): Promise<{ close(): Promise<void>; port: number }>`
  - The web page connects to `ws(s)://<host>/ws`.

**Security flag:** `security` (network input, PIN gate)

**Does NOT cover:** TLS or access from outside the home network (non-goal in the spec).

- [x] **Step 1: Failing tests:**
  - `parseClientMessage` rejects non-JSON, an unknown `type`, a missing field and a message over 16 KB, each with a reason. It accepts every message type above.
  - `server.test.ts`, with a real `startServer` on port 0 and a controller built from fakes:
    - With no PIN set, a client receives `state` first.
    - With a PIN set, it receives `authRequired`, and every command except `auth` and `stopAll` is answered with an error (the emergency stop works from every browser; changed in Task 12 fix round).
    - A wrong PIN gives an error; the right one gives `state`.
    - A bad message gives `error` and the connection stays open.
    - `stopAll` from one client leads to the new `state` on two clients.
    - `GET /` serves `index.html` from `webDir`, and `GET /../config.json` gives 404.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/protocol.test.ts server/src/server.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement.**
  - `server.ts`: Node `http` serves static files from `webDir`. Resolve each path and refuse anything outside `webDir`; serve `index.html` for unknown paths without a dot. The `ws` server sits on `/ws` with `maxPayload` 16 KB, and every state change goes to every authorised client.
  - `main.ts`:
    1. Read `PORT` (default 8080) and `DATA_DIR` (default `server/data`).
    2. Run `loadConfig`, then `createAdvertiser`, `PacketQueue`, `PoweredUpHubs`, `Controller` and `startServer`.
    3. On SIGINT/SIGTERM, `await controller.stopAll("shutdown")`, then exit.
    4. Print the URL.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Run the whole suite** (this wires every unit): `cd controller && npm test` — Expected: all pass.
- [x] **Step 6: Commit** `git commit -m "Add TMS WebSocket server and wiring"`

### Task 12: Web UI

**Files:**
- Create: `controller/web/vite.config.ts`, `controller/web/index.html`, `controller/web/src/main.tsx`, `App.tsx`, `useServer.ts`, `pages/Drive.tsx`, `pages/Settings.tsx`, `components/EmergencyStop.tsx`, `i18n/en.json`, `i18n/nl.json`, `i18n/i18n.ts`
- Test: `controller/web/src/i18n/i18n.test.ts`, `controller/web/src/components/EmergencyStop.test.tsx`, `controller/web/src/useServer.test.ts`

**Interfaces:**
- Consumes: `ClientMessage`, `ServerMessage` (Task 11) and `State` (Task 10), imported as types from `../../server/src/protocol.ts` and `../../server/src/controller.ts`
- Produces:
  - `useServer(url?: string): { state: State | null; status: "connecting" | "open" | "closed" | "authRequired"; send(m: ClientMessage): void }` — reconnects every 2 s while closed.
  - `t(key: string, vars?: Record<string, string | number>): string` — uses `navigator.language` starting with "nl" for Dutch, otherwise English.

**Security flag:** `none`

**Does NOT cover:** the track drawing (part 2) and plans (part 3).

- [x] **Step 1: Failing tests:**
  - `en.json` and `nl.json` have exactly the same keys, and no value is empty.
  - `EmergencyStop` sends `{type:"stopAll"}` on click and on the space bar, but not when the focus is in an `input` or `textarea`.
  - `useServer`, with a mock WebSocket, keeps the last `state` and sets `status` to "closed" on close.
- [x] **Step 2: Run** `cd controller && npx vitest run web/src` — Expected: FAIL.
- [x] **Step 3: Implement.**
  - **Layout:** a header with the app name "Seinhuis TMS", the connection status and the `EmergencyStop` button, which is always visible, large and red.
  - **Drive page:**
    - A card per train with name, hub state and battery, a slider from −100 to 100 that sends `setSpeed` (throttled to 10 per second), and a Stop button.
    - A card per switch with two buttons (Straight / Turn) that show the last position and are disabled while the box isn't paired, plus a "Pair" button per box.
  - **Settings page:**
    - Boxes: add, rename, delete.
    - Switches: box, output, power, run time, "straight is forward".
    - Trains: "Scan for hubs", pick a found hub, name it, choose a port.
    - An optional PIN.
  - **Other screens:** when `status` is "authRequired", show a PIN field instead of the pages, and show errors from `state.errors` as dismissable lines.
  - **Translations:** all text goes through `t()`. Dutch translations follow the Seinhuis app's wording (Wissel, Rechtdoor, Afbuigen, Koppelen, Noodstop).
  - **Dev setup:** in `vite.config.ts`, proxy `/ws` to `localhost:8080` for `vite dev`.
- [x] **Step 4: Run** `cd controller && npx vitest run web/src` — Expected: PASS. Then `npm run build:web` — Expected: `web/dist/index.html` exists.
- [ ] **Step 5: By hand on the Mac.** The user runs `cd controller && npm run build:web && npm start` in a terminal with Bluetooth access and opens `http://localhost:8080`. Expected:
  - Add a box, pair it, and both buttons throw the switch.
  - Add a train from a scanned hub, and the slider drives it.
  - The space bar stops everything.
  - Changing the browser language to Dutch shows the Dutch UI.
- [x] **Step 6: Commit** `git commit -m "Add TMS web UI"`

### Task 13: Raspberry Pi deployment

**Files:**
- Create: `controller/server/deploy/seinhuis-tms.service`, `controller/CLAUDE.md`
- Modify: `README.md` (a short "Seinhuis TMS" section pointing to `controller/CLAUDE.md`), `CLAUDE.md` (add `controller/` under Folders)

**Interfaces:**
- Consumes: the Linux Bluetooth option recorded in Task 8; `npm start` (Task 2)
- Produces: nothing

**Security flag:** `none`

- [x] **Step 1: Write the systemd unit:**
  - `[Unit] After=bluetooth.target network-online.target`
  - `[Service]`: `User=pi`, `WorkingDirectory=/home/pi/seinhuis-tms/controller`, `ExecStart=/usr/bin/node server/src/main.ts`, `Environment=PORT=8080`, plus the env from Task 8 (for option 1: `NOBLE_BINDINGS=dbus`), `Restart=on-failure`
  - `[Install] WantedBy=multi-user.target`
- [x] **Step 2: Write `controller/CLAUDE.md`:**
  - What it is, with a link to the spec.
  - Commands: test, dev, build, start, hardware check.
  - Pi install steps: Node 24, clone, `npm install`, `npm run build:web`, copy the unit to `/etc/systemd/system/`, then `systemctl enable --now seinhuis-tms`.
  - The chosen Bluetooth option, and the rule that Bluetooth tests run in a terminal with Bluetooth access, never in Claude's shell.
- [ ] **Step 3: By hand on the Pi.** Install as written, reboot, and open `http://<pi-name>.local:8080` from the iPad. Expected: the page loads, hubs connect and switches throw.
- [x] **Step 4: Commit** `git commit -m "Add Raspberry Pi deployment for Seinhuis TMS"`

### Task 14: Final check

**Files:** none

**Interfaces:**
- Consumes: everything above
- Produces: nothing

**Security flag:** `none`

- [x] **Step 1: Run the whole suite:** `cd controller && npm test` — Expected: all pass.
- [x] **Step 2: Typecheck:** `cd controller && npx tsc -p server && npx tsc -p web` — Expected: no errors.
- [x] **Step 3: Check names:** `git ls-files controller | grep -i lego` — Expected: no output.
- [x] **Step 4: Check translations:** the i18n test from Task 12 passes (part of Step 1).
- [ ] **Step 5: Update `Seinhuis/session-log.md`** with a `[saved]` entry: part 1 done, the Bluetooth option on the Pi, and the Task 1 outcome.
