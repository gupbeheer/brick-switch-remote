# Seinhuis TMS Pluggable Drivers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trains and switches are driven through one driver interface, with drivers for Powered Up (trains), A Series (switches and trains) and MQTT boards (switches, broker built in), and Settings forms drawn from each driver's field lists.
**Architecture:** `server/src/drivers/types.ts` holds the interface and field types (pure, shared with the web page). Each driver lives in `server/src/drivers/<id>/` with a pure `info.ts` (its `DriverInfo`) and a `driver.ts` (the `Driver`). `config.ts` moves to version 2 (devices with a driver, trains and switches with a device and settings) and converts part 1 files. The `Controller` holds the drivers and no longer imports any hardware. The page builds device, train and switch forms from `State.drivers`.
**Tech Stack:** as before (Node 24 running `.ts`, TypeScript erasable syntax, `ws`, Vite + React 19, Vitest), plus `aedes` ^2.2.1 (MQTT broker, Node ≥ 22.19) and `mqtt` ^5.18.1 (mqtt.js client).
**Spec:** `docs/specs/2026-12-26-seinhuis-tms-drivers-design.md` (part 1 and part 2 specs for everything it does not change).
**Assumptions:**
- Assumes the A Series packet has no box address (part 1 Task 1 not done) — the driver treats all boxes as one radio. If Task 1 later shows boxes can be told apart, `check` and the idle packet change; nothing else.
- Assumes `aedes` 2 runs under Node 24 and its `authenticate` / `authorizePublish` / `authorizeSubscribe` hooks behave as in its v2 docs — will NOT hold if a v2 hook signature differs; Task 5 Step 1 checks this first.
- Assumes the web bundle can import `server/src/drivers/types.ts` and every `drivers/*/info.ts` at runtime — they must stay pure (type-only imports).
- Assumes `tsc -p web` may fail between Task 6 and Task 8 (State changes shape in Task 6; the page follows in Tasks 7 and 8). Each task's own tests stay green.

## Global Constraints

- No "LEGO" in names of folders, files, packages or the app. The app name is "Seinhuis TMS".
- Everything in code, comments and docs is English. UI text is English (source) and Dutch; every UI string exists in both `en.json` and `nl.json`.
- Dutch wording: Apparaat / Apparaten (device), Stuurprogramma (driver), Koppelen (pair), Verbinden (connect), Zoeken (scan), Gekoppeld / Niet gekoppeld, Verbonden / Niet verbonden, Online / Offline, Uitgang (output), Vermogen (power), Achteruit (reverse), Bordwachtwoord (board password), Ingesteld / Niet ingesteld, Wissen (clear), plus part 2's words (Wissel, Rechtdoor / Afbuigen, …).
- Node 24; TypeScript with `erasableSyntaxOnly` (no enums, no namespaces, no parameter properties); imports use `.ts` / `.tsx` extensions.
- `server/src/drivers/types.ts`, `server/src/drivers/fields.ts` and every `server/src/drivers/*/info.ts` import nothing at runtime except each other (type-only imports otherwise).
- Driver ids: `poweredUp`, `aseries`, `mqtt`. MQTT topics, payloads, QoS and retain exactly as the spec's table. MQTT port env `MQTT_PORT` (default 1883); outside broker `MQTT_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD`. Server's broker user `seinhuis-server`.
- `stopAll` reaches every driver at once and returns within about 1 s even when a driver hangs.
- Every message except `auth` and `stopAll` needs the PIN, as before.
- Nothing moves without an explicit command. The server never publishes a retained `set`.
- Tests never touch real Bluetooth; MQTT tests use a real Aedes on a free port on `127.0.0.1`.

## Review Focus

1. A part 1 `config.json` (boxes, switches, two trains on one hub and one on another, a PIN) → converted once, `config.v1.json.bak` written, PIN kept, the same switches and trains reachable (Task 2 test).
2. An A Series train running on output B while a switch on output A is thrown → every packet sent during and after the pulse keeps B's speed; no STOP in between (Task 3 test).
3. A board that logs in with a wrong password, an unknown name, or publishes to another board's topic or to a `set` topic → refused; nothing reaches the server's switch state (Task 5 test).
4. Stop all with one driver whose `stopAll` never settles → the controller returns within about 1.2 s and the other drivers were stopped (Task 6 test).
5. A secret (the board password) → never in any `state` message; saving `""` keeps it, `null` clears it (Tasks 1, 6 tests).

## File Structure

```
controller/server/src/
  drivers/types.ts              Driver interface, Field, Settings, DriverInfo, DeviceStatus, config item types (pure)
  drivers/fields.ts             parseSettings, defaults, blankSecrets (pure)
  drivers/contract.ts           driverContract(): shared test cases for every driver (test helper)
  drivers/index.ts              DRIVER_INFOS (pure list of infos)
  drivers/aseries/info.ts       ASERIES_INFO (pure)
  drivers/aseries/driver.ts     ASeriesDriver (owns the PacketQueue; replaces hardware/aSeriesBox.ts)
  drivers/poweredUp/info.ts     POWERED_UP_INFO (pure)
  drivers/poweredUp/driver.ts   PoweredUpDriver (wraps hardware/hubs.ts)
  drivers/mqtt/info.ts          MQTT_INFO (pure)
  drivers/mqtt/broker.ts        startBroker(): Aedes with the login and topic rules
  drivers/mqtt/driver.ts        MqttDriver (mqtt.js client)
  config.ts                     (rewrite) version 2, conversion from part 1
  controller.ts                 (modify) drivers instead of hubs and boxes
  protocol.ts, server.ts, main.ts  (modify) new messages and wiring
controller/web/src/
  components/FieldsForm.tsx     draws a Field[] list
  pages/Settings.tsx            (modify) devices, driver settings, switches, trains from State.drivers
  pages/Drive.tsx, track/DriveTrack.tsx, useServer.ts, App.tsx  (modify) device status instead of hubs/pairedBoxes
  i18n/en.json, nl.json         (modify) driver labels
```

---

### Task 1: Driver types and field checks

**Files:**
- Create: `controller/server/src/drivers/types.ts`, `controller/server/src/drivers/fields.ts`, `controller/server/src/drivers/contract.ts`
- Test: `controller/server/src/drivers/fields.test.ts`

**Interfaces:**
- Consumes: `Position` from `controller/server/src/controller.ts` (type-only)
- Produces (in `types.ts`, exactly as the spec's "Driver interface" block): `Role`, `Field`, `Settings`, `DriverInfo`, `DeviceStatus`, `DriverConfig`, `Driver`, plus `DeviceConfig { id; name; driver: string; settings: Settings }`, `TrainConfig { id; name; deviceId; settings }`, `SwitchConfig { id; name; deviceId; settings }`.
- Produces (in `fields.ts`):
  - `parseSettings(value: unknown, fields: readonly Field[], at: string, old?: Settings): Settings` — throws `Error("<at>.<key>: <reason>")`; drops unknown keys; fills defaults; for a secret, `""` keeps `old[key]` (or `""`), `null` clears to `""`.
  - `defaults(fields: readonly Field[]): Settings`
  - `blankSecrets(settings: Settings, fields: readonly Field[]): { settings: Settings; set: string[] }`
- Produces (in `contract.ts`): `driverContract(name: string, make: () => Promise<{ driver: Driver; config: DriverConfig; cleanup(): Promise<void> }>): void` — registers Vitest cases: `info.trainFields` empty unless `roles` has `train` (same for switch); `deviceAction(id, 'nope')` and `driverAction('nope')` reject with "unknown action"; `stopAll()` settles within 1000 ms; `close()` resolves.

**Security flag:** `security` (validates user-supplied settings; secrets)

**Does NOT cover:** cross-item rules (driver `check`, Task 3), found-list membership (checked when used).

- [x] **Step 1: Failing tests** in `fields.test.ts`:
  - number: below `min`, above `max`, `1.5` with `step: 1`, a string → refused naming `at.key`; missing → default.
  - boolean: `"true"` refused; missing → default.
  - choice: a value not in `options` refused.
  - text: not matching `pattern` as a whole string, or longer than `maxLength`, refused; `pattern: "[a-z]+"` refuses `"ab1"`.
  - secret text: `""` allowed (not set); `""` with `old` `{pw: "abcdefgh"}` keeps `"abcdefgh"`; `null` → `""`; a value of 7 characters with pattern `.{8,64}` refused.
  - found: `""` refused ("must be chosen"), 65 characters refused, `"hub-1"` accepted.
  - unknown keys dropped; a non-object refused.
  - `blankSecrets({pw: "x", a: 1}, fields)` → `{ settings: {pw: "", a: 1}, set: ["pw"] }`; with `pw: ""` → `set: []`.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/drivers/fields.test.ts` — Expected: FAIL (module not found).
- [x] **Step 3: Implement** `types.ts` (types only), `fields.ts` (hand-written checks, the style of `config.ts`), `contract.ts`.
- [x] **Step 4: Run** the same command — Expected: PASS. Then `npx tsc -p server`.
- [x] **Step 5: Commit** `git commit -m "Add the TMS driver interface and field checks"`

### Task 2: Config version 2 and conversion from part 1

**Files:**
- Create: `controller/server/src/drivers/index.ts`, `controller/server/src/drivers/aseries/info.ts`, `controller/server/src/drivers/poweredUp/info.ts`, `controller/server/src/drivers/mqtt/info.ts`
- Modify: `controller/server/src/config.ts`
- Test: `controller/server/src/config.test.ts` (rewrite the cases that use the part 1 shape), `controller/server/src/drivers/info.test.ts`

**Interfaces:**
- Consumes: Task 1's types and `parseSettings`, `defaults`
- Produces:
  - `ASERIES_INFO`, `POWERED_UP_INFO`, `MQTT_INFO: DriverInfo` with exactly the spec's fields, defaults, actions and roles (aseries: roles train+switch, deviceActions `['pair']`; poweredUp: train, deviceFields `hubId` found, trainFields `port`, deviceActions `['connect']`, driverActions `['scan']`; mqtt: switch, driverFields `boardPassword` secret, deviceFields `board`, `answerMs`, switchFields `index`).
  - `DRIVER_INFOS: readonly DriverInfo[]` in `drivers/index.ts`.
  - `interface Config { version: 2; drivers: Record<string, Settings>; devices: DeviceConfig[]; trains: TrainConfig[]; switches: SwitchConfig[]; pin: string | null }`, `emptyConfig(): Config`.
  - `parseConfig(json: unknown, infos: readonly DriverInfo[], old?: Config): Config` — field checks per item, `deviceId` must exist and its driver must have the role, unique ids, unknown driver refused.
  - `convertV1(json: unknown): Config` (throws when it is not a part 1 shape).
  - `loadConfig(path: string, infos: readonly DriverInfo[]): Promise<{ config: Config; warning: string | null }>` — a file without `version` is converted: copied to `config.v1.json.bak`, then saved in the new shape; anything unreadable goes to `config.json.bak` as before (keep part 1's behaviour and file mode 0600).
  - `saveConfig(path: string, config: Config, infos: readonly DriverInfo[]): Promise<void>`.
  - `newSwitch` is removed; its defaults now come from `defaults(ASERIES_INFO.switchFields)`.

**Security flag:** `security` (parses a file and user data)

**Does NOT cover:** driver `check` rules (run by the controller, Task 6).

- [x] **Step 1: Failing tests:**
  - `info.test.ts`: each info's fields only for its roles; `DRIVER_INFOS` ids are `poweredUp`, `aseries`, `mqtt`; `info.ts` files import nothing at runtime (read the file text: every `import` line is `import type`).
  - `config.test.ts`: version 2 round trip; a train on an `aseries` device accepted, a switch on a `poweredUp` device refused (`switches[0].deviceId: driver poweredUp has no switches`); unknown driver refused; duplicate ids refused; a bad setting refused with its path.
  - Conversion: a part 1 file with two boxes, three switches, trains `t1` and `t2` on hub `AA:BB` and `t3` on hub `CC:DD`, and PIN `"1234"` → devices `box1`, `box2` (aseries), `hub-1` (name `AA:BB`, settings `{hubId: "AA:BB"}`), `hub-2`; `t1.deviceId === "hub-1"`, `t3.settings.port` kept; switch settings `{output, power, ms, straightIsForward}` kept; PIN kept; `config.v1.json.bak` equals the original bytes; the saved file has `version: 2`.
  - A second load of the converted file does not write `config.v1.json.bak` again.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/config.test.ts server/src/drivers/info.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement.** `config.ts` may break `controller.ts` and its tests; that is fixed in Task 6. Keep `tsc -p server` errors limited to `controller.ts`, `main.ts`, `protocol.ts`, `server.ts` and their tests, and list them in the report.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Move the TMS config to devices and drivers"`

### Task 3: A Series driver

**Files:**
- Create: `controller/server/src/drivers/aseries/driver.ts`
- (`hardware/aSeriesBox.ts` stays until Task 6, which still imports it from `controller.ts`.)
- Test: `controller/server/src/drivers/aseries/driver.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `driverContract`; `ASERIES_INFO` (Task 2); `PacketQueue`, `PAIRING`, `STOP`, `packet` from `hardware/`
- Produces: `class ASeriesDriver implements Driver` with `constructor(queue: PacketQueue)`.

**Security flag:** `none`

**Does NOT cover:** telling boxes apart (all boxes get every packet).

- [x] **Step 1: Failing tests** (with `FakeAdvertiser` and a `PacketQueue`, fake timers as the part 1 tests do):
  - `driverContract('aseries', …)`.
  - `pair` on a box: PAIRING for 3.5 s, then the idle packet; status `paired`, `ready: true`.
  - `throwSwitch` on an unpaired box rejects "box not paired".
  - Train `t` on output B at 50 %, then a switch on output A thrown straight: the packets sent are `packet(0, 50)`, then `packet(60, 50)` for the pulse, then `packet(0, 50)`. No `STOP` in between.
  - `setSpeed` during a running pulse is sent after the pulse, never cutting it short.
  - `check`: a train and a switch on output A → "A Series output A is used by a train and a switch"; two trains on B → "A Series output B is used by two trains"; two switches on A on different boxes → null.
  - `pair` while a train runs → rejects "stop the A Series trains first".
  - `stopAll`: both speeds 0 and `STOP` on air; a later `setSpeed(t, 0)` sends nothing new.
  - `reverse: true` on a train inverts the sign.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/drivers/aseries` — Expected: FAIL.
- [x] **Step 3: Implement.** The driver keeps `speedA`, `speedB`; every `queue.run` gets `packet(speedA, speedB)` as its idle packet. A switch pulse packet is built from the switch's output speed and the other output's train speed. Box `paired` state per device id, as `ASeriesBox` did.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add the A Series driver for switches and trains"`

### Task 4: Powered Up driver

**Files:**
- Create: `controller/server/src/drivers/poweredUp/driver.ts`
- Test: `controller/server/src/drivers/poweredUp/driver.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `driverContract`; `POWERED_UP_INFO` (Task 2); `Hubs`, `HubInfo`, `Port` from `hardware/hubs.ts` and its `FakeHubs`
- Produces: `class PoweredUpDriver implements Driver` with `constructor(hubs: Hubs)`.

**Security flag:** `none`

- [x] **Step 1: Failing tests** (with `FakeHubs`):
  - `driverContract('poweredUp', …)`.
  - `driverAction('scan')` calls `hubs.scan()`; `status().found` lists the scanned hubs by id and name.
  - Device `hub-1` with `hubId: "AA"`: status `disconnected` until `deviceAction('hub-1', 'connect')`, then `connected` with the hub's battery.
  - `setSpeed` calls `hubs.setPower("AA", "B", 40)` for a train with `port: "B"`.
  - `stopAll` sets power 0 on every connected hub's train ports at once; a hub that never answers does not delay the others past 1 s.
  - A hub disconnect emits `onChange`.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/drivers/poweredUp` — Expected: FAIL.
- [x] **Step 3: Implement** around the existing `Hubs`; keep `hubs.ts` unchanged.
- [x] **Step 4: Run** the same command — Expected: PASS.
- [x] **Step 5: Commit** `git commit -m "Add the Powered Up train driver"`

### Task 5: MQTT broker and driver

**Files:**
- Modify: `controller/server/package.json`, `controller/package-lock.json` (add `aedes` ^2.2.1, `mqtt` ^5.18.1)
- Create: `controller/server/src/drivers/mqtt/broker.ts`, `controller/server/src/drivers/mqtt/driver.ts`
- Test: `controller/server/src/drivers/mqtt/broker.test.ts`, `controller/server/src/drivers/mqtt/driver.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `driverContract`; `MQTT_INFO` (Task 2)
- Produces:
  - `startBroker(options: { port: number; host?: string; serverPassword: string; boards: () => { names: Set<string>; password: string } }): Promise<{ port: number; close(): Promise<void> }>` — `port: 0` picks a free port.
  - `class MqttDriver implements Driver` with `constructor(options: { url: string; username: string; password: string; broker?: { close(): Promise<void> } })`.
  - `createMqtt(env: NodeJS.ProcessEnv, boards: () => { names: Set<string>; password: string }): Promise<MqttDriver>` — built-in broker on `MQTT_PORT` (default 1883) with a random 32-byte server password, or `MQTT_URL`/`MQTT_USERNAME`/`MQTT_PASSWORD` when set.

**Security flag:** `security` (a network listener with login and topic rules)

**Does NOT cover:** TLS; firmware.

- [ ] **Step 1: Check the libraries** before writing code: `npm view aedes@2 version` and read its v2 `authenticate`, `authorizePublish`, `authorizeSubscribe` and `createBroker` docs (Context7 `/moscajs/aedes`, version v2.1.0 or later); note in the report any difference from the spec's assumptions.
- [ ] **Step 2: Failing tests** (`broker.test.ts`, real Aedes on `127.0.0.1` port 0, mqtt.js clients):
  - The server user with the right password connects; with a wrong one it is refused.
  - A board `b1` (configured) with the board password connects; a wrong password, an unknown name, or no board password configured → refused, and the refusal arrives after about 1 s.
  - Board `b1` may publish `seinhuis/b1/status` and `seinhuis/b1/switch/3/state`; publishing `seinhuis/b2/status` or `seinhuis/b1/switch/3/set` is dropped (the server client never receives it); subscribing to `seinhuis/#` is refused, to `seinhuis/b1/switch/+/set` granted.
- [ ] **Step 3: Failing tests** (`driver.test.ts`, the driver against a test broker, a fake board client):
  - `driverContract('mqtt', …)`.
  - Status `offline` until the board publishes retained `online`; `offline` again when the board's connection drops (last will).
  - `throwSwitch` (index 3, position turn) publishes `turn` on `seinhuis/b1/switch/3/set` with QoS 1 and retain false; resolves when the board publishes `turn` on `…/3/state`.
  - No answer within `answerMs` (set to 500) → rejects "<switch name> did not answer".
  - Throw while the board is offline → rejects "<device name> is offline" and publishes nothing.
  - A `state` sent on its own → `onPosition('s1', 'straight')`; `unknown` → `onPosition('s1', null)`; the board going offline → `onPosition` null for its switches.
  - After a server restart (new driver, same broker) the retained `state` gives the position again.
- [ ] **Step 4: Run** `cd controller && npx vitest run server/src/drivers/mqtt` — Expected: FAIL.
- [ ] **Step 5: Implement.**
- [ ] **Step 6: Run** the same command — Expected: PASS. Then `npm audit --omit=dev` and list new findings in the report.
- [ ] **Step 7: Commit** `git commit -m "Add the MQTT switch driver with a built-in broker"`

### Task 6: Controller, protocol, server and main on drivers

**Files:**
- Modify: `controller/server/src/controller.ts`, `controller/server/src/protocol.ts`, `controller/server/src/server.ts`, `controller/server/src/main.ts`
- Delete: `controller/server/src/hardware/aSeriesBox.ts` and `aSeriesBox.test.ts`, after moving its PacketQueue cases (cancel, advertise failure, double cancel) into `controller/server/src/hardware/packetQueue.test.ts`
- Test: `controller/server/src/controller.test.ts`, `controller/server/src/protocol.test.ts`, `controller/server/src/server.test.ts`, `controller/server/src/hardware/packetQueue.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–5
- Produces (modifies the existing `Controller`, `State`, `ClientMessage` contracts):
  - `Controller` deps: `{ config, layout, drivers: Driver[], save, saveLayout, layoutWarning? }` (no `hubs`, no `queue`).
  - `State` as the spec: drops `hubs`, `pairedBoxes`; adds `drivers: DriverInfo[]`, `devices: Record<string, DeviceStatus>`, `found: Record<string, {id, name}[]>`, `secretsSet: Record<string, string[]>`; `config` has secrets blanked.
  - Methods: `saveDevice(d)`, `deleteDevice(id)` ("device still has trains or switches"), `deviceAction(deviceId, action)`, `driverAction(driver, action)`, `saveDriverSettings(driver, settings)`; `saveTrain`, `saveSwitch`, `setSpeed`, `throwSwitch`, `stopAll` keep their names. `pairBox`, `scanHubs`, `connectHub`, `saveBox`, `deleteBox` are removed.
  - `ClientMessage` swaps the old messages for `saveDevice`, `deleteDevice`, `deviceAction`, `driverAction`, `saveDriverSettings` (spec table).

**Security flag:** `security` (PIN rules for the new messages; secrets in state)

**Does NOT cover:** the web page (Tasks 7, 8).

- [ ] **Step 1: Failing tests** (fake drivers built in the test file; port the existing controller tests to them):
  - Every config change runs `parseConfig` and then each driver's `check` on its part; a `check` message refuses the change, names the driver and saves nothing; then `configure` is called with the new part.
  - `throwSwitch` on a device whose status is not ready → error "<device name> is not ready", driver not called.
  - `stopAll` with one driver whose `stopAll` never settles → resolves within 1.2 s, the other drivers' `stopAll` were called, an error names the late driver.
  - A driver's `onPosition` sets `switchPositions`; a driver's `onChange` sends a new state.
  - `state().config.drivers.mqtt.boardPassword === ""` and `state().secretsSet.mqtt` contains `boardPassword` after `saveDriverSettings('mqtt', {boardPassword: "abcdefgh"})`; saving `{boardPassword: ""}` keeps it.
  - `deleteDevice` with a switch on it refused; a switch linked in the layout still cannot be deleted.
  - Protocol: each new message parsed and refused without the PIN; the removed message types are unknown.
  - Server: no `state` message ever contains the board password (send one, search the JSON text).
- [ ] **Step 2: Run** `cd controller && npx vitest run server/src` — Expected: FAIL.
- [ ] **Step 3: Implement.** `main.ts` builds `new ASeriesDriver(new PacketQueue(createAdvertiser()))`, `new PoweredUpDriver(new PoweredUpHubs())` and `await createMqtt(process.env, boards)` (where `boards` reads the current config's mqtt devices and board password), starts each (one failing `start` is reported, the others still run), loads the config with `DRIVER_INFOS`, prints the MQTT port next to the URLs, and closes all drivers on shutdown after `stopAll`.
- [ ] **Step 4: Run** `cd controller && npx vitest run server/src` — Expected: PASS. Then `npx tsc -p server`.
- [ ] **Step 5: Commit** `git commit -m "Drive trains and switches through drivers"`

### Task 7: Settings page from driver fields

**Files:**
- Create: `controller/web/src/components/FieldsForm.tsx`
- Modify: `controller/web/src/pages/Settings.tsx`, `controller/web/src/i18n/en.json`, `controller/web/src/i18n/nl.json`
- Test: `controller/web/src/components/FieldsForm.test.tsx`, `controller/web/src/pages/Settings.test.tsx`, `controller/web/src/i18n/drivers.test.ts`

**Interfaces:**
- Consumes: `Field`, `Settings`, `DriverInfo` (Task 1, type-only); `DRIVER_INFOS` (Task 2, runtime, for the label test); `State` and messages (Task 6); `t`
- Produces: `FieldsForm(props: { driver: string; fields: readonly Field[]; value: Settings; found?: {id: string; name: string}[]; secretsSet?: string[]; onChange(s: Settings): void }): JSX.Element`

**Security flag:** `none`

- [ ] **Step 1: Failing tests:**
  - `FieldsForm`: number input with min/max/step and the unit shown; checkbox; select with translated option labels; text input; a secret as a password input showing "set"/"not set" and a Clear button that sends `null`; a found field as a select from `found` that also shows a current value missing from the list.
  - `Settings`: "Add device" asks for the driver, then sends `saveDevice` with the driver's default settings plus what was typed; each device shows its translated status and its action buttons (`deviceAction`); Scan sends `driverAction('poweredUp', 'scan')`; the switch form lists only devices whose driver has `switch`; changing the device of a switch to another driver resets its settings to that driver's defaults; the MQTT board password section sends `saveDriverSettings`.
  - `drivers.test.ts`: for every info in `DRIVER_INFOS`, every label key in the spec's list (`drivers.<id>.name`, `.fields.<key>`, `.status.<status>`, `.actions.<action>`, `.options.<key>.<value>`) exists in `en.json` and `nl.json`. Statuses per driver: aseries `paired`, `notPaired`; poweredUp `connected`, `disconnected`; mqtt `online`, `offline`.
- [ ] **Step 2: Run** `cd controller && npx vitest run web/src/components/FieldsForm.test.tsx web/src/pages/Settings.test.tsx web/src/i18n/drivers.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** A missing label falls back to the key. Track tab and PIN section unchanged.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Build the TMS hardware settings from driver fields"`

### Task 8: Drive page and the rest of the web page on device status

**Files:**
- Modify: `controller/web/src/pages/Drive.tsx`, `controller/web/src/track/DriveTrack.tsx`, `controller/web/src/useServer.ts`, `controller/web/src/App.tsx`, `controller/web/src/i18n/en.json`, `controller/web/src/i18n/nl.json`, and any other web file `tsc -p web` names
- Test: the existing web tests that use `hubs` / `pairedBoxes`

**Interfaces:**
- Consumes: `State` (Task 6)
- Produces: nothing new

**Security flag:** `none`

- [ ] **Step 1: Failing tests:** a train card whose device is not ready shows "<device name> is not ready" (Dutch: "<naam> is niet gereed") and its slider is disabled; a tap on a drawn switch whose device is not ready sends nothing and shows the same message (replaces "Pair the box first"); the train card shows the device's battery when it has one.
- [ ] **Step 2: Run** `cd controller && npx vitest run web/src` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `cd controller && npm test` — Expected: all pass. Then `npx tsc -p server && npx tsc -p web && npm run build:web`.
- [ ] **Step 5: Commit** `git commit -m "Show device status on the TMS Drive page"`

### Task 9: Docs and final check

**Files:**
- Modify: `controller/CLAUDE.md`, `controller/server/deploy/seinhuis-tms.service`

**Interfaces:**
- Consumes: everything above
- Produces: nothing

**Security flag:** `none`

- [ ] **Step 1: `controller/CLAUDE.md`:** a short "Drivers" section: where drivers live, how to add one (folder with `info.ts` and `driver.ts`, one line in `drivers/index.ts`, labels in both language files, run `driverContract`); the MQTT port and env vars; the topic table by reference to the spec; `config.v1.json.bak`.
- [ ] **Step 2: Unit file:** add `Environment=MQTT_PORT=1883`.
- [ ] **Step 3: Run the whole suite:** `cd controller && npm test` — Expected: all pass.
- [ ] **Step 4: Typecheck and build:** `cd controller && npx tsc -p server && npx tsc -p web && npm run build:web` — Expected: no errors.
- [ ] **Step 5: Purity and names:** `grep -n "^import" controller/server/src/drivers/types.ts controller/server/src/drivers/fields.ts controller/server/src/drivers/*/info.ts` — Expected: only `import type` lines or imports of each other; `git ls-files controller | grep -i lego` — Expected: no output; `grep -rn "aSeriesBox\|pairedBoxes" controller/server/src controller/web/src` — Expected: no output.
- [ ] **Step 6: By hand** (the user, in Terminal; Bluetooth): start the server on the existing part 1 config and see it converted; throw an A Series switch; drive the Powered Up train; put a train motor on an A Series output and drive it while throwing a switch on the other output; with `npx mqtt sub -h <mac> -u b1 -P <password> -t 'seinhuis/b1/switch/+/set'` and `npx mqtt pub … -t seinhuis/b1/switch/0/state -m straight -r` act as a board and throw a switch from the page.
- [ ] **Step 7: Commit** `git commit -m "Document the TMS drivers"`
