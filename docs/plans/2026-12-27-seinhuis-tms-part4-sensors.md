# Seinhuis TMS Part 4 (sensors) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trackside sensors correct the timings of running trains: hits anchor the schedule, a missed sensor stops its train, an unexplained hit stops all, and measured gaps offer new times.
**Architecture:** A `sensor` driver role (MQTT boards, Simulated driver) reports hits; the controller debounces them and passes them to `Engine.sensorHit`. A new pure `engine/sensors.ts` works out pass times, picks the train and scales timings; `TimingSource.shift` moves a leg's pending events. The engine keeps anchors, windows, lost trains and suggestions; test mode fires simulated hits through a `SensorSimulation` fed by the engine.
**Tech Stack:** Node 24 (runs `.ts` directly, `.ts` import extensions, erasable syntax only), `ws`, `mqtt`/`aedes`, Vite 8 + React 19, Vitest.
**Spec:** `docs/specs/2026-12-27-seinhuis-tms-part4-sensors-design.md`
**Assumptions:**
- Assumes `onSensor` is a registration method like `onPosition`/`onFault`, and both `configureSensors` and `onSensor` are optional on `Driver` — will NOT force drivers without the role to implement them.
- Assumes `DriverConfig` gains `sensors` so that the MQTT `check` can see them; the controller still calls `configureSensors(part.sensors)` right after `configure` — will NOT work if a driver reads sensors only from one of the two.
- Assumes `debounceMs` is one shared field list `SENSOR_FIELDS` (in `drivers/fields.ts`) put before each driver's `sensorFields`; sensor labels live at `drivers.<id>.sensorFields.<key>` because the MQTT switch and sensor fields are both called `index` — will NOT label sensor fields from `drivers.<id>.fields.*`.
- Assumes "saveConfig accepts sensors" means new commands `saveSensor`/`deleteSensor`, like lights (there is no `saveConfig` message) — will NOT accept sensors inside other messages.
- Assumes the route's path through a block is walked again in `sensors.ts` from the route's ports and `route.switches` — will NOT change `Route`/`RouteStep`.
- Assumes a sensor counts once per leg (its first pass); a pass before an anchored one is dropped; on arrival, passes whose window is still open are dropped, not lost — will NOT anchor the same sensor twice in a looping leg.
- Assumes engine state `lost` is `{ sensorId: string } | null` instead of a boolean, so the card can name the sensor.
- Assumes "Adjust times" scales only `kind: 'block'` timings of the suggestion's blocks ("those of the same speed" read as: those blocks at their own class speed) — will NOT touch `start`/`stop` timings.
- Assumes two moving trains never hold one block (reservations are exclusive), so "the closest pass time wins" is tested on the pure `pickTrain`.
- Assumes one fixed colour for every sensor mark (`SensorConfig` has no colour).
- Other readings of the spec, decided in the tasks: the ignore rule for calibrating or hand-driven trains holds layout-wide; "a block where a train stands" means a placed train without a moving leg; "a block whose pass is less than `debounceMs` ago" means the last accepted hit in that block (Task 6). A lost train's release-margin timers are cancelled so those blocks stay held; Place is allowed on a held block while its plan is paused, Resume is refused while it is lost, Remove is `unplaceTrain` and ends the plan (Task 7). "<train> (lost)" is a marker label on each held block (Task 13). A driver throwing in `configureSensors` is reported as `<driver>: <message>` (Task 10). The Sensor tool is a third tool in the Lights mode (Task 11). The simulation lives in `drivers/simulated/simulation.ts`, fed through optional `EngineHost.legStarted`/`legEnded`; `broken` is checked in `SimulatedDriver.hit` (Task 9). A speed error is an integer multiple of 5 (Task 10). Retained MQTT hits are ignored (Task 8). `sensorHits` holds engine-clock times; the page flashes when a value changes (Task 13).

## Global Constraints

- Everything in the repository is in English. UI text goes in both `controller/web/src/i18n/en.json` and `nl.json`, placeholders as `{name}`; the i18n test checks both have the same keys.
- Don't use "LEGO" in names of files, folders or identifiers.
- Tests never touch Bluetooth; they use fake drivers, `FakeClock`, a local `aedes` broker on 127.0.0.1. Never run `npm start`, `dev:server` or hardware checks.
- `layout/geometry.ts`, `engine/graph.ts`, `engine/timing.ts`, `engine/estimate.ts` and the new `engine/sensors.ts` stay pure (only `import type` plus imports from the other pure files). `drivers/types.ts`, `drivers/fields.ts` and every `info.ts` import only types (checked by `drivers/info.test.ts`). `main.ts`'s static imports reach no hardware code (checked by `main.test.ts`).
- Run commands from `controller/`. One test file: `npx vitest run <path>`. Full suite: `npm test`. Types: `npx tsc -p server` and `npx tsc -p web`. Build: `npm run build:web`.
- Every new command needs the PIN, like all except `auth` and `stopAll`.
- Exact values: config version 5, backup `config.v4.json.bak`; `debounceMs` 200–10000 step 100 unit ms default 2000; MQTT sensor `index` 0–31 step 1 default 0; topic `seinhuis/<board>/sensor/<n>/hit`, payload `hit`, QoS 0, not retained; Simulated sensor field `broken` boolean default false `tuning`; window `max(1500 ms, 25% of (p − last anchor))`; suggestion threshold `|measured / predicted − 1| > 0.15`; speed error −50..50 step 5 default 0; flash 1 s.
- Exact texts: "sensor <name> at x,y is not on plain track in a block", "sensor <name> is drawn twice", "x,y has two sensors", "sensor <id> is not in Settings", "board b1 sensor 3 is used twice", "Sensor <name> saw a train no plan expects. Every train is stopped.", "<train> did not pass sensor <name>", "Sensor <name> is not on the track drawing", "only in test mode", "Release the blocks of <train>? Make sure it is off the track.", "<train> ran <n>% slower|faster than its times between <A> and <B>", "Runs <n>% slower or faster than its times".
- Commit after each task, staging by path. End messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- A sensor hit arriving while the train is still switching or waiting (leg not moving) on a block it holds: must not anchor; it is unexpected unless the block has a standing train (that train stands there) — test in Task 6.
- A retained `hit` replayed by the broker after a server restart: must be ignored, never an emergency stop — test in Task 8.
- A shift that moves `atStop` into the past while `sensorHit` runs: the leg arrives inside `shift`; the engine must not touch the finished leg afterwards — test in Task 6.
- Emergency stop or Stop plan while a train is lost: the blocks stay held and the train stays lost until Place or Remove — test in Task 7.
- Deleting a sensor that is drawn, or a device that still has sensors: refused with a message, nothing saved — test in Task 10.

---

### Task 1: Driver contract and config version 5

**Files:**
- Modify: `controller/server/src/drivers/types.ts`, `drivers/fields.ts`, `drivers/contract.ts`, `drivers/poweredUp/info.ts`, `drivers/aseries/info.ts`, `drivers/mqtt/info.ts`, `drivers/simulated/info.ts`, `controller/server/src/config.ts`, `controller/server/src/controller.ts` (only `partFor`)
- Modify: every test fixture that builds a `DriverConfig`, `DriverInfo` or `Config` literal (server and web) so `tsc` passes
- Test: `controller/server/src/config.test.ts`, `controller/server/src/drivers/info.test.ts`, `controller/server/src/drivers/fields.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces (in `drivers/types.ts`):
  - `type Role = 'train' | 'switch' | 'light' | 'sensor'`
  - `interface SensorConfig { id: string; name: string; deviceId: string; settings: Settings }`
  - `DriverInfo.sensorFields: Field[]` (empty without the role; all four infos get `[]` here — MQTT and Simulated get theirs in Tasks 8 and 9)
  - `DriverConfig.sensors: SensorConfig[]`
  - `Driver.configureSensors?(sensors: SensorConfig[]): void` and `Driver.onSensor?(cb: (sensorId: string) => void): void` (only for drivers with the role; reports hits as they arrive, no debouncing)
- Produces (in `drivers/fields.ts`): `const SENSOR_FIELDS: readonly Field[] = [{ key: 'debounceMs', type: 'number', min: 200, max: 10000, step: 100, unit: 'ms', default: 2000 }]`; `function sensorFieldsOf(info: Pick<DriverInfo, 'sensorFields'>): Field[]` → `[...SENSOR_FIELDS, ...info.sensorFields]`
- Produces (in `config.ts`): `Config.version: 5`, `Config.sensors: SensorConfig[]` (after `lights`); `export type { SensorConfig }`; `emptyConfig()` has `sensors: []`
- Modifies: `partFor` in `controller.ts` also returns `sensors` of the driver's devices.

**Security flag:** `security` (input validation of the saved file and of browser-sent items)

**Does NOT cover:** checking a sensor against the layout (Task 2), cross-item MQTT rules (Task 8).

- [ ] **Step 1: Write failing tests**
  - `config.test.ts` `parses a version 5 config with sensors`: a v5 config with an MQTT-role-capable fake info (use an info literal with `roles: ['switch', 'sensor']`, `sensorFields: [{ key: 'index', type: 'number', min: 0, max: 31, step: 1, default: 0 }]`) and `sensors: [{ id: 'g1', name: 'Gate', deviceId: 'm1', settings: { index: 3 } }]` round-trips with `settings: { debounceMs: 2000, index: 3 }`.
  - `refuses bad sensors`: `debounceMs` 100, 10001, 250 (not a multiple of 100) each throw naming `sensors[0].settings.debounceMs`; a sensor on a device whose driver lacks the role throws `sensors[0].deviceId: driver aseries has no sensors`; duplicate id throws `sensors[1].id: duplicate`.
  - `converts version 4 on load`: a v4 file loads as v5 with `sensors: []`, is saved, and the original bytes are in `config.v4.json.bak`; a second conversion does not overwrite it (it goes to the next `backupPath`). A v3 file converts to v5 and keeps `config.v3.json.bak`; a v2 file keeps `config.v2.json.bak`.
  - `info.test.ts`: every info has `sensorFields.length > 0` exactly when `roles` includes `'sensor'`; the summary test gains `sensor: []` for all three real drivers (MQTT changes in Task 8).
  - `fields.test.ts` `sensorFieldsOf puts debounceMs first`: `sensorFieldsOf({ sensorFields: [indexField] }).map((f) => f.key)` is `['debounceMs', 'index']`; `defaults(SENSOR_FIELDS)` is `{ debounceMs: 2000 }`.
  - `contract.ts` gains: `has sensor fields only for its role` (without the role `sensorFields` is `[]`); `has configureSensors and onSensor with the sensor role` (both are functions when `roles` includes `'sensor'`).
- [ ] **Step 2:** `npx vitest run server/src/config.test.ts server/src/drivers/info.test.ts server/src/drivers/fields.test.ts` → FAIL (version 5 unknown, `sensorFields` missing).
- [ ] **Step 3: Implement** the types and constants above. In `parseConfig`: version must be 5; `items` accepts role `'sensor'` with key `'sensors'`, and its fields map gets `sensor: sensorFieldsOf(info)`. `loadConfig`: `converted` becomes `1 | 2 | 3 | 4`; v2 and v3 go through `toVersionFour` then a new `toVersionFive(root)` (`{ ...root, version: 5, sensors: [] }`), v4 through `toVersionFive`; the v4 copy goes to `await backupPath(join(dirname(path), 'config.v4.json'))`. Update the `loadConfig` doc comment. `partFor` adds `sensors: config.sensors.filter((item) => own.has(item.deviceId))`.
- [ ] **Step 4:** the Step 2 command → PASS. Then `npm test && npx tsc -p server && npx tsc -p web` → all pass (shared contract changed; fix fixtures that now miss `sensors`, `sensorFields` or say `version: 4`).
- [ ] **Step 5: Commit**
```bash
git add controller/server/src controller/web/src
git commit -m "Config version 5: sensors and the sensor driver role

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: Sensors in the layout

**Files:**
- Modify: `controller/server/src/layout/geometry.ts`, `controller/server/src/layout/layout.ts`, `controller/server/src/controller.ts` (only `saveLayout`'s `parseLayout` call)
- Modify: every test fixture that builds a `Layout` literal (34 places; `grep -rn "lamps: \[" server web/src`) and `web/src/pages/TrackEditor.tsx`'s `ToolIcon` layout literal
- Test: `controller/server/src/layout/layout.test.ts`

**Interfaces:**
- Consumes: `SensorConfig` from Task 1.
- Produces (in `geometry.ts`): `interface LayoutSensor { x: number; y: number; sensorId: string }`; `Layout.sensors: LayoutSensor[]`; `const PLAIN_TRACK: readonly SymbolKind[] = ['straight', 'curve']`.
- Produces (in `layout.ts`): `parseLayout(json, switchIds?, links?: { lightIds; signalIds; sensorNames?: ReadonlyMap<string, string> })` — `sensorNames` maps id to name; `emptyLayout()` has `sensors: []`.

**Security flag:** `security` (validation of browser-sent layout)

**Does NOT cover:** the editor's own refusals (Task 11); a sensor whose config is deleted after the save (the delete is refused, Task 10).

Rules: a missing `sensors` key gives `[]`. Each entry: `x`, `y` integers in the grid, `sensorId` non-empty text. Names in messages come from `sensorNames`, else the id. Messages are exactly: `sensor <name> at x,y is not on plain track in a block` (no cell, a kind outside `PLAIN_TRACK`, or the cell in no block), `x,y has two sensors`, `sensor <name> is drawn twice`, and with `links.sensorNames` given, `sensor <id> is not in Settings`.

- [ ] **Step 1: Write failing tests** in `layout.test.ts`:
  - `keeps sensors on plain track in a block`: the sample plus `sensors: [{ x: 0, y: 0, sensorId: 'g1' }]` round-trips; a layout without `sensors` parses to `sensors: []`.
  - `refuses a sensor on a switch`: at (1,0) with names `{ g1: 'Gate' }` → throws `sensor Gate at 1,0 is not on plain track in a block`.
  - `refuses a sensor on a cell without a block` (cell (3,0) after removing block k2) and on an empty square, same message.
  - `refuses a sensor drawn twice` → `sensor Gate is drawn twice`; `two sensors on one cell` → `0,0 has two sensors`.
  - `refuses a sensor not in Settings` → `sensor g9 is not in Settings`; without `sensorNames` an unknown id is accepted (loading a file).
- [ ] **Step 2:** `npx vitest run server/src/layout/layout.test.ts` → FAIL.
- [ ] **Step 3: Implement** the parsing after blocks (it needs block cells). `controller.saveLayout` passes `sensorNames: new Map(this.#config.sensors.map((s) => [s.id, s.name || s.id]))`.
- [ ] **Step 4:** the Step 2 command → PASS. Then `npm test && npx tsc -p server && npx tsc -p web` (shared contract `Layout` changed).
- [ ] **Step 5: Commit**
```bash
git add controller/server/src controller/web/src
git commit -m "Layout: sensors on plain track in a block

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 3: Pass times and other pure sensor rules

**Files:**
- Create: `controller/server/src/engine/sensors.ts`
- Test: `controller/server/src/engine/sensors.test.ts`

**Interfaces:**
- Consumes: `Route`, `Place`, `exits`, `blockOf` from `graph.ts`; `Schedule` from `timing.ts`; `Layout`, `cellAt`, `neighbour`, `opposite` from `geometry.ts`; `Timing` (type).
- Produces:
  - `interface SensorPass { sensorId: string; blockId: string; step: number; at: number }` — `at` in ms from departure, unshifted; `step` is the route step index.
  - `function pathThrough(layout: Layout, route: Route, step: number, from: Place): Array<{ x: number; y: number }>` — cells of that step in travel order.
  - `function shareOf(kind: 'start' | 'middle' | 'target', index: number, cells: number): number`
  - `function passTimes(layout: Layout, route: Route, from: Place, schedule: Schedule): SensorPass[]` — sorted by `at`, each sensor id once (its first pass).
  - `function windowMs(passAt: number, lastAnchorAt: number): number` → `Math.max(1500, 0.25 * (passAt - lastAnchorAt))`
  - `function pickTrain(candidates: ReadonlyArray<{ trainId: string; passAt: number; lastAnchorAt: number }>, at: number): string | null` — among those with `|at − passAt| ≤ windowMs(passAt, lastAnchorAt)`, the closest `passAt`; ties go to the first.
  - `function scaleTimings(timings: readonly Timing[], blockIds: readonly string[], ratio: number): Timing[]` — `kind: 'block'` timings of those blocks get `ms = Math.max(1, Math.round(ms * ratio))` and lose `estimated`; others unchanged.

**Security flag:** `none`

**Does NOT cover:** sensors on switch, crossing or buffer cells (the layout refuses them); a sensor in the start cell (share 0 is skipped: the train stands on it).

Rules:
- `pathThrough`: step 0 starts at `from`'s cell and leaves through `from.toward`; other steps start at `wayIn`'s cell entered at `wayIn.point`. Walk with `exits(cell, entry)`; where it gives two ways, take the one whose `role` equals `route.switches`' position for that cell. Stop after the `wayOut` cell, or for the last step after `route.end`'s cell.
- `shareOf` with `n` cells and index `i` (0-based), as in `estimate.ts` (a stop point's cell counts half, diagonals count as one): `start` → `i / (n − 0.5)`; `middle` → `(i + 0.5) / n`; `target` → `(i + 0.5) / (n − 0.5)`.
- `passTimes`: span = `leaveAt − enterAt`, or `stopAt − enterAt` for the last entry; `at = enterAt + share × span`. Start-step sensors at index 0 are left out.

- [ ] **Step 1: Write failing tests** (build the oval of `engine.test.ts` in this file: north cells (1,0),(2,0),(3,0) stop (2,0,2); east (4,1),(4,2),(4,3); south (3,4),(2,4),(1,4) stop (2,4,6); schedule start 1000, east 2000, stop 1500 → entries 0/1000/3000, stopAt 4500):
  - `shareOf`: `start` 1 of 3 → 0.4, 2 of 3 → 0.8; `middle` first/middle/last of 3 → 1/6, 0.5, 5/6; `target` 0 of 2 → 1/3, last of 2 → 1.
  - `passTimes` for NORTH → south with sensors at (3,0), (4,1), (4,2), (4,3), (3,4), (2,4): `at` ≈ 666.67 (straight start block), 1333.33 (curve cell first), 2000, 2666.67, 3500, 4500 (stop cell = stopAt); a sensor at (2,0) (start cell) is left out; a sensor at (1,4) (past the stop) is left out.
  - `pathThrough` on the siding layout of `engine.test.ts`, route HOME → siding: step 0 is (4,4),(3,4),(2,4),(1,4),(0,3),(0,2),(1,1),(2,1); step 1 is (3,2),(4,2) (it ends at the stop cell); the oval's east step is (4,1),(4,2),(4,3).
  - `windowMs(2000, 0)` → 1500; `windowMs(10000, 0)` → 2500.
  - `pickTrain`: two candidates with passAt 2000 and 2600 and a hit at 2400 → the second; a hit at 2000 − 1501 with lastAnchorAt 0 → null.
  - `scaleTimings`: `[east block 2000 estimated, east stop 1500, north block 1000]` with `['east'], 1.2` → east block 2400 without `estimated`, the others unchanged; ratio 0.0001 gives ms 1.
- [ ] **Step 2:** `npx vitest run server/src/engine/sensors.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** `sensors.ts` with only `import type` plus value imports from `graph.ts` and `geometry.ts`.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit**
```bash
git add controller/server/src/engine/sensors.ts controller/server/src/engine/sensors.test.ts
git commit -m "Engine: pass times of sensors on a route

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 4: Shifting a leg's events

**Files:**
- Modify: `controller/server/src/engine/positions.ts`
- Test: `controller/server/src/engine/positions.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `PositionSource.shift(trainId: string, deltaMs: number): void`, implemented by `TimingSource`.
- Modifies: `PositionSource` (existing name; its only implementer is `TimingSource`).

**Security flag:** `none`

**Does NOT cover:** ramp timers already set by the engine; release-margin timers.

Rules: `TimingSource` keeps, per train, each pending event's absolute due time (`clock.now()` at `follow` + its offset) and handle; a fired event leaves the list. `shift` clears the pending handles, adds `deltaMs` to every due time, fires those now due (`≤ clock.now()`) synchronously in their original order, then sets timers for the rest. If an emitted event replaces or cancels the train's list (its handler calls `follow` or `cancel`), the rest of that shift stops.

- [ ] **Step 1: Write failing tests** in `positions.test.ts`, using `leg` and `setup()` there:
  - `a later shift moves every pending event`: follow, advance 1500, `shift('t1', 500)`, advance to 20000 → log equals `whole('t1')` with every event after 1500 moved by 500 (`3500 entered c 2`, `3500 left b 1`, `4000 brake`, `4500 atStop`); the 1000 events are not repeated.
  - `an earlier shift`: advance 1500, `shift('t1', -1000)` → entered c and left b at 2000, brake 2500, atStop 3000.
  - `an event moved into the past fires at once, in order`: advance 2000, `shift('t1', -1500)` → at once (time still 2000) the log gains `2000 entered c 2`, `2000 left b 1`, `2000 brake` in that order; atStop at 2500.
  - `after cancel there is nothing to shift`: follow, cancel, `shift('t1', 100)`, advance 10000 → log empty; shifting an unknown train does nothing.
- [ ] **Step 2:** `npx vitest run server/src/engine/positions.test.ts` → FAIL (`shift` is not a function).
- [ ] **Step 3: Implement** `shift` as above.
- [ ] **Step 4:** same command → PASS; then `npx vitest run server/src/engine` (users of `PositionSource`).
- [ ] **Step 5: Commit**
```bash
git add controller/server/src/engine/positions.ts controller/server/src/engine/positions.test.ts
git commit -m "Engine: shift the pending events of a leg

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 5: Engine host and state for sensors

**Files:**
- Modify: `controller/server/src/engine/engine.ts`, `controller/server/src/controller.ts` (`#engineHost`), the fake hosts in `engine/engine.test.ts`, `engine/calibration.test.ts`, `engine/plans.test.ts`, and `web/src/pages/Drive.tsx` (`IDLE`) plus web state fixtures
- Test: `controller/server/src/engine/sensorHits.test.ts` (new; its own `setup` modelled on `engine.test.ts`'s, with the oval layout, a sensor config list and the new host members)

**Interfaces:**
- Consumes: `SensorPass` from Task 3.
- Produces (in `engine.ts`):
  - `EngineHost.speeds(): Record<string, number>`; `EngineHost.emergencyStop(message: string): void`; `EngineHost.legStarted?(trainId: string, passes: readonly SensorPass[]): void`; `EngineHost.legEnded?(trainId: string): void`
  - `TrainEngineState` gains `lost: { sensorId: string } | null`, `suggestion: { ratio: number; from: string; to: string } | null`, `speedError?: number` (only the controller sets it, in test mode)
  - `Engine.sensorHit(sensorId: string, at: number): void` (stub here: does nothing; Tasks 6–7 fill it)
- Modifies: `EngineHost` and `TrainEngineState` (existing names).

**Security flag:** `none`

**Does NOT cover:** any hit logic (Task 6).

- [ ] **Step 1: Write failing test** in `sensorHits.test.ts`: `state shows no lost train and no suggestion` — after `place`, `engine.state().trains.t1` has `lost: null, suggestion: null` and no `speedError` key; `legStarted is told the passes at departure and legEnded at arrival` — with sensor `s1` at (4,2) and NORTH→south timings, `legStarted` gets `[{ sensorId: 's1', blockId: 'east', step: 1, at: 2000 }]` when the leg departs, and `legEnded('t1')` is called once at 4500.
- [ ] **Step 2:** `npx vitest run server/src/engine/sensorHits.test.ts` → FAIL.
- [ ] **Step 3: Implement**: in `depart`, compute `passTimes(layout, leg.route, record.place!, leg.schedule)` before `follow`, keep it on the leg with `departedAt = clock.now()`, and call `host.legStarted?.(trainId, passes)` (guarded). Call `host.legEnded?.(trainId)` (guarded) wherever a moving leg ends: `arrive`, `stopTrain`, and the lost path of Task 7. The controller's host gets `speeds: () => Object.fromEntries(this.#speeds)` and `emergencyStop: (message) => void this.stopAll(message)`.
- [ ] **Step 4:** the Step 2 command → PASS. Then `npm test && npx tsc -p server && npx tsc -p web` (shared contracts `EngineHost`, `TrainEngineState` changed).
- [ ] **Step 5: Commit**
```bash
git add controller/server/src controller/web/src
git commit -m "Engine: host and state fields for sensors

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 6: Whose hit it is, and anchoring

**Files:**
- Modify: `controller/server/src/engine/engine.ts`
- Test: `controller/server/src/engine/sensorHits.test.ts`

**Interfaces:**
- Consumes: `Engine.sensorHit`, `EngineHost.speeds`, `EngineHost.emergencyStop` (Task 5); `pickTrain`, `windowMs`, `SensorPass` (Task 3); `PositionSource.shift` (Task 4).
- Produces: the behaviour of `Engine.sensorHit(sensorId, at)`.

**Security flag:** `none`

**Does NOT cover:** missed windows (Task 7), the timing check (Task 7), debouncing repeated hits of one sensor (the controller, Task 10).

Rules (decided here):
- Per moving leg, keep `pending: SensorPass[]` (not yet anchored, in order), `shift` (sum of shifts), and `lastAnchor: { sensorId: string; at: number; pass: SensorPass } | null`. A pass's clock time is `departedAt + pass.at + shift`; the last anchor time is `lastAnchor?.at ?? departedAt`.
- A sensor not in `config.sensors` is ignored silently. One not in `layout.sensors` is ignored and reported once per sensor id (until the next `layoutChanged`): `Sensor <name> is not on the track drawing`.
- Candidates: every train whose leg phase is `moving` and whose `pending` has this sensor id; `pickTrain` decides. The winner anchors: `source.shift(trainId, at − p)`, `leg.shift += at − p`, passes up to and including this one leave `pending`, `lastAnchor` is set, and `blockHits.set(blockId, at)`. After `shift` returns, stop if `record.leg !== leg` (it may have arrived).
- No winner → ignored (no report) when any train calibrates, or any configured train has `speeds()[id] !== 0` and neither a leg nor a calibration; or when the sensor's block has a standing train (a train whose place is in that block and that has no moving leg and no calibration); or when `at − blockHits.get(block) < debounceMs` of the sensor. Otherwise `host.emergencyStop('Sensor <name> saw a train no plan expects. Every train is stopped.')`.

- [ ] **Step 1: Write failing tests** (sensor `s1` named `Gate` at (4,2), `debounceMs` 2000; t1 at NORTH with a plan `[driveTo south]` and NORTH→south timings: east entered 1000, brake 4000, stop 4500, pass of s1 at 2000):
  - `an expected hit anchors and moves the brake and stop`: hit at 2300 → t1's first drive toward 0 at 4300, the 0 at 4800, then place is south's stop point; an early hit at 1700 → brake 3700, stop 4200.
  - `a hit just outside the window stops everything`: hit at 499 (2000 − 1501) → `emergencyStop` called once with `Sensor Gate saw a train no plan expects. Every train is stopped.`.
  - `a hit while the train still switches is unexpected`: siding layout, sensor drawn at (3,2) in Siding, t1 at HOME driving to siding with a held throw (`switchGate`); a hit then → emergency stop.
  - `a hit during calibration is ignored` and `a hit while a train is driven by hand is ignored` (`speeds` returns `{ t2: 30 }`, t2 with no leg) → no emergency stop, no report.
  - `a hit in a block where a train stands is ignored` (s1 drawn in north, t1 standing at NORTH).
  - `a long train's second hit is ignored`: hit at 2000, again at 3000 → one anchor, no emergency stop; again at 4100 (past `debounceMs`, train in south) → emergency stop.
  - `a sensor that is not drawn is reported once`: config sensor `s2` named `Gate 2` without a layout entry; two hits → reports `['Sensor Gate 2 is not on the track drawing']`, no emergency stop.
  - `a shift into the past ends the leg inside sensorHit`: only sensor `s3` drawn, at (2,4) (pass 4500 = stopAt); a hit at 4400 anchors with shift −100, `atStop` fires inside `shift`, the leg arrives at 4400, no report, and nothing throws.
- [ ] **Step 2:** `npx vitest run server/src/engine/sensorHits.test.ts` → FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4:** same command → PASS; then `npx vitest run server/src/engine`.
- [ ] **Step 5: Commit**
```bash
git add controller/server/src/engine/engine.ts controller/server/src/engine/sensorHits.test.ts
git commit -m "Engine: sensor hits anchor the expected train

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 7: Lost trains and the timing check

**Files:**
- Modify: `controller/server/src/engine/engine.ts`
- Test: `controller/server/src/engine/sensorHits.test.ts`

**Interfaces:**
- Consumes: Tasks 3–6.
- Produces (in `engine.ts`):
  - `type LegResult = 'arrived' | 'stopped' | 'lost'`
  - `Engine.takeSuggestion(trainId: string): { ratio: number; blockIds: string[] }` — removes and returns it; throws `<train> has no suggestion`
  - `Engine.dismissSuggestion(trainId: string): void` — same throw
  - changed `Engine.place`, `Engine.unplace`, `Engine.resumePlan` for lost trains; `layoutChanged` drops all suggestions; `startCalibration` drops the train's suggestion

**Security flag:** `none`

**Does NOT cover:** saving scaled timings (the controller, Task 10); a lost train whose held blocks are deleted by a layout save (its reservations of gone blocks are simply dropped).

Rules:
- Window timer: while a leg moves, one engine timer is set at `p + windowMs(p, lastAnchorTime)` for the first `pending` pass; it is reset after each anchor and cleared when the leg ends. On arrival any `pending` passes are dropped.
- When it fires with that pass still pending, the train is lost: clear the ramp, send 0 through `callDrive` (as `stopTrain` does), `source.cancel`, `legEnded`; clear the train's release-margin timers but keep every block it reserves; `place = null`, `arrival = null`, `lost = { sensorId }`, `record.leg = null`, `leg.finish('lost')`; report once `<train> did not pass sensor <name>`; `reservationsChanged()`.
- `runPlan`: a `driveTo` that returns `'lost'` sets `run = 'paused'`, waits for `run.wake`, then runs the same step index again (if the plan still runs).
- `place` on a lost train: allowed while its plan is paused; the block must be one it reserves, else throws `<block> is not held by <train>`; then as now (releases the rest), and `lost = null`. `resumePlan` on a lost train throws `<train> is not placed`. `unplace` (Remove) on a lost train: allowed while paused; ends the plan, releases all, `lost = null`. Stop plan and emergency stop leave `lost` and the blocks as they are.
- Timing check: when an anchor B follows an anchor A in the same leg, `measured = tB − tA`, `predicted = passB.at − passA.at`; if `predicted > 0` and `|measured / predicted − 1| > 0.15`, keep `{ trainId, ratio: measured / predicted, blockIds, from: A, to: B }` (`blockIds`: the route's blocks from A's step to B's step, once each), replacing an older one for that train. State shows `{ ratio, from, to }`.

- [ ] **Step 1: Write failing tests** (setup as Task 6; t2 at WEST with plan `[driveTo east]` and WEST→east timings; extra timings for `place('east', 4, 2, 4)` → south):
  - `a missed window makes the train lost`: no hit; at 3501 t1 gets 0, `state().trains.t1` has `place: null`, `lost: { sensorId: 's1' }`, `run: 'paused'`; `reserved` has east and south for t1 (north released at 3000); reports contain `Train 1 did not pass sensor Gate` once; t2's plan, started after that, shows `waiting for East (Train 1)` and its leg does not depart.
  - `Place on a held block releases the rest and Resume reruns the step`: `place('t1', 'east', 4, 2, 4)` → reserved east only, `lost: null`; `resumePlan('t1')` → t1 drives east→south and arrives.
  - `Place on a block the lost train does not hold is refused` → `North is not held by Train 1`; `resumePlan` while lost → `Train 1 is not placed`.
  - `Remove releases the blocks and ends the plan`: `unplace('t1')` → no blocks for t1, `run: 'idle'`, `lost: null`.
  - `Stop plan and emergency stop keep a lost train's blocks`: `stopPlan('t1')` and `stopAll()` → east and south still t1's, `lost` set.
  - `ratio 1.10 gives no suggestion and 1.20 does`: sensors s1 (4,1) (pass 1333.33) and s2 (4,3) (pass 2666.67), predicted gap 1333.33; s1 hit at 1333, s2 at 2800 (ratio 1.100) → no suggestion; in a fresh run s2 at 2933 (ratio 1.200) → `suggestion` `{ ratio: ≈1.2, from: 's1', to: 's2' }` and `takeSuggestion('t1')` gives `blockIds: ['east']` and clears it; a second `takeSuggestion` throws `Train 1 has no suggestion`.
  - `a layout change and a calibration drop the suggestion`; `dismissSuggestion` clears it.
- [ ] **Step 2:** `npx vitest run server/src/engine/sensorHits.test.ts` → FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4:** same command → PASS; then `npx vitest run server/src/engine` (existing users of `place`, `unplace`, `runPlan`, `LegResult`).
- [ ] **Step 5: Commit**
```bash
git add controller/server/src/engine/engine.ts controller/server/src/engine/sensorHits.test.ts
git commit -m "Engine: lost trains and suggested times

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 8: MQTT sensors

**Files:**
- Modify: `controller/server/src/drivers/mqtt/info.ts`, `drivers/mqtt/driver.ts`, `drivers/mqtt/broker.ts`
- Test: `controller/server/src/drivers/mqtt/driver.test.ts`, `drivers/mqtt/broker.test.ts`, `drivers/info.test.ts`

**Interfaces:**
- Consumes: `SensorConfig`, `Driver.configureSensors`, `Driver.onSensor` (Task 1).
- Produces: `MQTT_INFO.roles = ['switch', 'sensor']`, `MQTT_INFO.sensorFields = [{ key: 'index', type: 'number', min: 0, max: 31, step: 1, default: 0 }]`; `MqttDriver.configureSensors`, `MqttDriver.onSensor`.

**Security flag:** `security` (broker topic permissions)

**Does NOT cover:** debouncing (controller); hits from an offline board (it must be logged in to publish).

Rules: subscribe also to `seinhuis/+/sensor/+/hit`. In `receive`, kind `sensor`: only payload `hit`, only not retained; the key `<board>/<index>` picks the configured sensor(s) on that board's device; none → ignored. `check` adds `board <board> sensor <index> is used twice`. The broker's publish rule also allows `seinhuis/<own board>/sensor/<1–2 digits>/hit`.

- [ ] **Step 1: Write failing tests**:
  - `driver.test.ts` `passes on a sensor hit`: config with `sensors: [{ id: 'g1', name: 'Gate', deviceId: 'd1', settings: { debounceMs: 2000, index: 3 } }]`; the fake board publishes `seinhuis/b1/sensor/3/hit` `hit` at QoS 0, not retained → `onSensor` got `['g1']`. Payload `clear` → nothing; index 4 → nothing; a retained `hit` → nothing.
  - `names every problem` gains a sensor index used twice → `board b1 sensor 3 is used twice`.
  - `broker.test.ts`: the board's own `seinhuis/b1/sensor/3/hit` passes; `seinhuis/b2/sensor/3/hit` is added to the dropped list.
  - `info.test.ts`: the MQTT summary has `roles: ['switch', 'sensor']`, `sensor: ['index']`; `defaults(MQTT_INFO.sensorFields)` is `{ index: 0 }`.
- [ ] **Step 2:** `npx vitest run server/src/drivers/mqtt server/src/drivers/info.test.ts` → FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit**
```bash
git add controller/server/src/drivers
git commit -m "MQTT: sensor hits from the boards

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 9: Simulated sensors

**Files:**
- Modify: `controller/server/src/drivers/simulated/info.ts`, `drivers/simulated/driver.ts`
- Create: `controller/server/src/drivers/simulated/simulation.ts`
- Test: `controller/server/src/drivers/simulated/driver.test.ts`, `controller/server/src/drivers/simulated/simulation.test.ts`

**Interfaces:**
- Consumes: `SensorPass` (Task 3, type only); `Clock`, `FakeClock` from `engine/positions.ts`.
- Produces:
  - `SIMULATED_INFO.roles = ['train', 'switch', 'light', 'sensor']`, `sensorFields = [{ key: 'broken', type: 'boolean', default: false, tuning: true }]`
  - `SimulatedDriver.configureSensors`, `SimulatedDriver.onSensor`, `SimulatedDriver.hit(sensorId: string): void` (calls the callback unless the sensor is unknown or `broken`)
  - `class SensorSimulation { constructor(clock: Clock, hit: (sensorId: string) => void); setError(trainId: string, percent: number): void; errorOf(trainId: string): number; departed(trainId: string, passes: readonly SensorPass[]): void; ended(trainId: string): void }` — `departed` sets one timer per pass at `pass.at × (1 + error / 100)`; `ended` and a new `departed` clear that train's timers. Default error 0.

**Security flag:** `none`

**Does NOT cover:** checking the percent's range (the controller, Task 10).

- [ ] **Step 1: Write failing tests**:
  - `simulation.test.ts` `with +20% the hits come 20% late`: FakeClock; `setError('t1', 20)`; `departed('t1', [s1 at 1000, s2 at 2000])` → `hit` at 1200 and 2400; `ended` after 1500 → no s2; `errorOf('t2')` is 0.
  - `driver.test.ts` `sends no hit for a broken sensor`: `configureSensors([g1 broken: true, g2 broken: false])`; `hit('g1')`, `hit('g2')`, `hit('nope')` → callback got only `['g2']`. The `driverContract` still passes.
- [ ] **Step 2:** `npx vitest run server/src/drivers/simulated` → FAIL.
- [ ] **Step 3: Implement** with only type imports in `simulation.ts` (so `main.test.ts` stays green).
- [ ] **Step 4:** same command → PASS; then `npx vitest run server/src/drivers server/src/main.test.ts`.
- [ ] **Step 5: Commit**
```bash
git add controller/server/src/drivers/simulated
git commit -m "Simulated driver: sensors that fire at the true pass times

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 10: Controller, protocol and test-mode wiring

**Files:**
- Modify: `controller/server/src/controller.ts`, `controller/server/src/protocol.ts`, `controller/server/src/server.ts`, `controller/server/src/main.ts`
- Test: `controller/server/src/controller.test.ts`, `controller/server/src/protocol.test.ts`, `controller/server/src/server.test.ts`

**Interfaces:**
- Consumes: Tasks 1–9.
- Produces:
  - `State.sensors: SensorConfig[]` (from the config) and `State.sensorHits: Record<string, number>` (the engine clock's time of each sensor's last hit passed on)
  - `Controller.saveSensor(s: SensorConfig)`, `deleteSensor(id: string)`, `acceptSuggestion(trainId: unknown)`, `dismissSuggestion(trainId: unknown)`, `setSpeedError(trainId: unknown, percent: unknown)`
  - controller deps `simulation?: { clock: ScaledClock; hit?: (sensorId: string) => void }`
  - messages `saveSensor {sensor}`, `deleteSensor {id}`, `acceptSuggestion {trainId}`, `dismissSuggestion {trainId}`, `setSpeedError {trainId, percent}`
- Modifies: `State` (existing shared contract).

**Security flag:** `security` (new commands: PIN and input checks)

**Does NOT cover:** the pages (Tasks 11–13).

Rules:
- Each driver's `onSensor` → `#sensorHit(driver, id)`: ignore an id that is not a sensor of that driver's devices; drop it when `clock.now() − last < debounceMs` (last = the last hit passed on for that sensor); else record it in `sensorHits`, call `engine.sensorHit(id, now)` and `#changed()`. The controller keeps the clock it gives the engine.
- After every `driver.configure(part)` (constructor and `#apply`), call `driver.configureSensors?.(part.sensors)` in a try/catch that reports `<driver id>: <message>`.
- `deleteSensor` refuses `sensor is used in the track layout` while drawn; `deleteDevice` also counts sensors: `device still has trains, switches, lights or sensors`.
- `acceptSuggestion`: `engine.takeSuggestion`, then `#edit` replaces the train's timings with `scaleTimings(train.timings, blockIds, ratio)`.
- `setSpeedError`: outside test mode `only in test mode`; unknown train `no such train`; percent must be an integer multiple of 5 from −50 to 50, else `percent must be -50 to 50 in steps of 5`. State shows it as `engine.trains[id].speedError` (every train, 0 by default) only in test mode.
- In test mode with `hit` given, a `SensorSimulation(clock, hit)` gets `legStarted` → `departed` and `legEnded` → `ended` through the engine host.
- `main.ts`: in test mode keep the `SimulatedDriver` in a variable and pass `simulation: { clock, hit: (id) => simulated.hit(id) }`.

- [ ] **Step 1: Write failing tests**:
  - `controller.test.ts` `debounces sensor hits`: a fake driver with the sensor role (a `FakeDriver` on an info with `roles: ['switch', 'sensor']`, `sensorFields: []`, with an `onSensor` that stores the callback), sensor `g1` with `debounceMs` 2000, FakeClock; hits at 0, 500, 2100 → `sensorHits.g1` is 0 then 2100, and the engine got two hits (spy on `sensorHit`). A hit for an unknown id or for another driver's sensor changes nothing.
  - `reports a driver that throws in configureSensors` → errors contain `mqtt: boom`.
  - `saves and deletes sensors`; `refuses to delete a drawn sensor`; `refuses to delete a device with sensors`.
  - `accepts a suggestion`: with a suggestion made through the engine (drive the oval as in Task 7, or stub `takeSuggestion` returning `{ ratio: 1.2, blockIds: ['east'] }`), `acceptSuggestion('t1')` saves east's block timing ×1.2 without `estimated`; `dismissSuggestion` with none refused `Train 1 has no suggestion`.
  - `setSpeedError`: refused `only in test mode` without simulation; in test mode 20 shows `speedError: 20`, 7 and 55 refused.
  - `test mode fires simulated hits`: simulation with a `hit` spy, a planned leg with a drawn sensor and error 20 → `hit` called at 1.2 × pass time; stopping the leg cancels the rest.
  - `protocol.test.ts`: the five new messages are accepted; `setSpeedError` with a string percent and `saveSensor` without id are refused.
  - `server.test.ts`: the new commands need the PIN.
- [ ] **Step 2:** `npx vitest run server/src/controller.test.ts server/src/protocol.test.ts server/src/server.test.ts` → FAIL.
- [ ] **Step 3: Implement** as above; `server.ts` dispatches each new message to its controller method. Update the existing `deleteDevice` test to the new message.
- [ ] **Step 4:** the Step 2 command → PASS. Then `npm test && npx tsc -p server && npx tsc -p web` (shared contract `State` changed; `main.test.ts` must stay green).
- [ ] **Step 5: Commit**
```bash
git add controller/server/src controller/web/src
git commit -m "Server: sensor hits, suggestions and simulated sensors

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 11: Sensor marks and the Sensor tool

**Files:**
- Modify: `controller/web/src/track/TrackDrawing.tsx`, `controller/web/src/track/draft.ts`, `controller/web/src/pages/TrackEditor.tsx`, `controller/web/src/i18n/en.json`, `nl.json`
- Test: `controller/web/src/track/TrackDrawing.test.tsx`, `track/draft.test.ts`, `pages/TrackEditor.test.tsx`

**Interfaces:**
- Consumes: `Layout.sensors`, `PLAIN_TRACK` (Task 2); `State.sensors` (Task 10).
- Produces:
  - `TrackDrawing` props `flashing?: ReadonlySet<string>` (sensor ids drawn lit) and draws every `layout.sensors` entry as `<circle data-sensor={id}>` at `((x + 0.8) × SIZE, (y + 0.8) × SIZE)`, radius 4, fill `SENSOR_COLOR = '#f08c00'`, class `flash` when flashing; `export const SENSOR_COLOR`. `drawnBounds` includes sensors.
  - `Edit` gains `{ type: 'sensor'; x: number; y: number; sensorId: string | null }`.

**Security flag:** `none`

**Does NOT cover:** the flash timing (Task 13).

Rules: `placeSensor` refuses `empty cell`, `not plain track` (a kind outside `PLAIN_TRACK`) and `not in a block`; one sensor per cell, each sensor on one cell (it moves); `null` removes. After every other edit, sensors whose cell is no longer plain track in a block are dropped (undo brings them back). The editor's Lights mode gets a third tool `sensor` (label `toolSensor`); tapping a cell selects it and shows `Choices` of `state.config.sensors` (label `sensor`); tapping the selected cell again when it has a sensor removes it; "None" removes too. Missing sensors (not in Settings) are counted like lamps (`missingSensors`) and block Save (`fixMissingLightsFirst` covers them). New keys (en / nl): `toolSensor` Sensor / Sensor; `sensor` Sensor / Sensor; `chooseSensor` "Tap plain track in a block, then choose a sensor." / "Tik op recht of gebogen spoor in een blok en kies een sensor."; `refusedPlainTrack` "A sensor goes on straight or curved track." / "Een sensor komt op recht of gebogen spoor."; `missingSensors` "Missing sensors: {count}" / "Ontbrekende sensoren: {count}".

- [ ] **Step 1: Write failing tests**:
  - `TrackDrawing.test.tsx` `draws a sensor dot in the sensor colour, lit when flashing`.
  - `draft.test.ts`: places, moves and removes a sensor; refuses on a switch (`not plain track`), on an empty cell, outside a block; erasing the cell drops its sensor and undo restores it.
  - `TrackEditor.test.tsx` `the Sensor tool places and removes a mark`: Lights mode → Sensor → tap (0,0) → choose `Gate` → `[data-sensor="g1"]` exists; tap (0,0) again → gone; tapping a switch shows `A sensor goes on straight or curved track.`.
- [ ] **Step 2:** `npx vitest run web/src/track web/src/pages/TrackEditor.test.tsx` → FAIL.
- [ ] **Step 3: Implement** as above, matching the lamp code's style.
- [ ] **Step 4:** same command → PASS; `npx vitest run web/src/i18n`.
- [ ] **Step 5: Commit**
```bash
git add controller/web/src
git commit -m "Web: sensor marks and the Sensor tool

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 12: Sensors and speed error in Settings

**Files:**
- Modify: `controller/web/src/components/FieldsForm.tsx`, `controller/web/src/pages/Settings.tsx`, `controller/web/src/i18n/en.json`, `nl.json`
- Test: `controller/web/src/pages/Settings.test.tsx`, `controller/web/src/components/FieldsForm.test.tsx`, `controller/web/src/i18n/drivers.test.ts`

**Interfaces:**
- Consumes: `sensorFieldsOf` (Task 1); messages `saveSensor`, `deleteSensor`, `setSpeedError`; `engine.trains[id].speedError` (Task 10).
- Produces: `FieldsForm` prop `labels?: 'fields' | 'sensorFields'` (default `'fields'`; the label key is `drivers.<id>.<labels>.<key>`).

**Security flag:** `none`

**Does NOT cover:** nothing beyond the forms.

Rules: `ITEMS` gains `sensor: { list: 'sensors', title: 'newSensor', unnamed: 'sensor' }`; its fields are `sensorFieldsOf(driver)` with `labels="sensorFields"`; save sends `saveSensor`, delete `deleteSensor`. `<Items role="sensor" title={t('sensors')} …/>` goes after Lights. In test mode, under each train's estimate form, a `SpeedErrorForm` with a number input −50..50 step 5 labelled `speedError` sends `setSpeedError` and shows a refusal under it. The form's heading is `speedError` with `{n}` = the train's current `speedError`; its input is labelled `speedErrorPercent`. New keys (en / nl): `sensors` Sensors / Sensoren; `newSensor` New sensor / Nieuwe sensor; `speedError` "Runs {n}% slower or faster than its times" / "Rijdt {n}% langzamer of sneller dan zijn tijden"; `speedErrorPercent` "Speed error (%)" / "Snelheidsafwijking (%)"; `drivers.mqtt.sensorFields.debounceMs` / `drivers.simulated.sensorFields.debounceMs` "Ignore repeats within" / "Herhalingen negeren binnen"; `drivers.mqtt.sensorFields.index` "Sensor number" / "Sensornummer"; `drivers.simulated.sensorFields.broken` "Broken" / "Kapot".

- [ ] **Step 1: Write failing tests**:
  - `Settings.test.tsx` `adds a sensor on a device whose driver has the role` (only MQTT devices offered; fields Ignore repeats within (ms) 2000 and Sensor number; sends `saveSensor` with `settings: { debounceMs: 2000, index: 0 }`); `deletes a sensor`; `shows the speed error only in test mode and sends setSpeedError`.
  - `FieldsForm.test.tsx` `takes labels from sensorFields`.
  - `drivers.test.ts`: every key `drivers.<id>.sensorFields.<key>` of `sensorFieldsOf(info)` exists in both languages.
- [ ] **Step 2:** `npx vitest run web/src/pages/Settings.test.tsx web/src/components web/src/i18n` → FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit**
```bash
git add controller/web/src
git commit -m "Web: sensors and speed error in Settings

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 13: Drive: flash, lost card and suggestion line

**Files:**
- Modify: `controller/web/src/pages/Drive.tsx`, `controller/web/src/track/DriveTrack.tsx`, `controller/web/src/i18n/en.json`, `nl.json`
- Test: `controller/web/src/pages/Drive.test.tsx`, `controller/web/src/track/DriveTrack.test.tsx`

**Interfaces:**
- Consumes: `State.sensorHits`, `engine.trains[id].lost`, `.suggestion` (Tasks 5, 7, 10); `TrackDrawing` `flashing` (Task 11); messages `acceptSuggestion`, `dismissSuggestion`, `placeTrain`, `unplaceTrain`.
- Produces: nothing.

**Security flag:** `none`

**Does NOT cover:** the server's refusals (shown as usual errors).

Rules:
- `DriveTrack` remembers the last `sensorHits` it saw; a sensor whose value changed flashes for 1000 ms (a timer per sensor; the first state seen does not flash).
- For each block reserved by a lost train, `DriveTrack` adds a `TrainMarker` without `toward` at the block's first cell, label `drive.lostMarker`.
- Train card, lost train: `drive.lost` text; Place (also while the plan is paused); Remove after `window.confirm(t('drive.removeLostConfirm', { name }))`; the plan buttons as now.
- Under the timings line (`drive.recalibrate`), when `suggestion` is set: `drive.suggestion` with `{ n }` = `Math.round(|ratio − 1| × 100)` and `slower` when ratio > 1, else `faster`; buttons `drive.adjustTimes` (sends `acceptSuggestion`) and `dismiss` (sends `dismissSuggestion`).
- New keys (en / nl): `drive.lost` "{name} did not pass sensor {sensor}" / "{name} is sensor {sensor} niet gepasseerd"; `drive.lostMarker` "{name} (lost)" / "{name} (kwijt)"; `drive.removeLostConfirm` "Release the blocks of {name}? Make sure it is off the track." / "De blokken van {name} vrijgeven? Zorg dat hij van het spoor is."; `drive.suggestionSlower` "{name} ran {n}% slower than its times between {from} and {to}" / "{name} reed {n}% langzamer dan zijn tijden tussen {from} en {to}"; `drive.suggestionFaster` "{name} ran {n}% faster than its times between {from} and {to}" / "{name} reed {n}% sneller dan zijn tijden tussen {from} en {to}"; `drive.adjustTimes` "Adjust times" / "Tijden aanpassen".

- [ ] **Step 1: Write failing tests**:
  - `DriveTrack.test.tsx` `flashes a sensor for 1 s on a hit` (fake timers: a new `sensorHits` value lights `[data-sensor]`, 1000 ms later it is not lit; the first render does not flash); `marks the blocks of a lost train` (label `Train 1 (lost)`).
  - `Drive.test.tsx` `the lost card`: text `Train 1 did not pass sensor Gate`, Place and Remove; Remove asks `Release the blocks of Train 1? Make sure it is off the track.` and sends `unplaceTrain` only when confirmed. `the suggestion line and its buttons`: ratio 1.2 → `Train 1 ran 20% slower than its times between Gate and Exit`; Adjust times sends `acceptSuggestion`, Dismiss `dismissSuggestion`; ratio 0.8 → `20% faster`.
- [ ] **Step 2:** `npx vitest run web/src/pages/Drive.test.tsx web/src/track/DriveTrack.test.tsx` → FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4:** same command → PASS; `npx vitest run web/src/i18n`.
- [ ] **Step 5: Commit**
```bash
git add controller/web/src
git commit -m "Web: sensor flash, lost trains and suggested times on Drive

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 14: Docs and final checks

**Files:**
- Modify: `controller/CLAUDE.md`, `README.md`, `docs/specs/2026-12-27-seinhuis-tms-part4-sensors-design.md`

**Interfaces:**
- Consumes: everything.
- Produces: nothing.

**Security flag:** `none`

- [ ] **Step 1:** `controller/CLAUDE.md`, after the Plans paragraph, add: `Sensors (part 4, [spec](../docs/specs/2026-12-27-seinhuis-tms-part4-sensors-design.md)): \`sensor\` is a driver role (\`sensorFields\`, \`configureSensors\`, \`onSensor\`); every sensor also has \`debounceMs\` (\`SENSOR_FIELDS\`). The controller debounces hits and passes them to \`Engine.sensorHit\`; pass times, windows and scaling are pure, in \`server/src/engine/sensors.ts\`. A hit anchors the expected train (\`PositionSource.shift\`), a missed window makes it lost, any other hit is an emergency stop. In test mode \`drivers/simulated/simulation.ts\` fires hits at the true pass times, with the train's speed error.` Also in the Test mode list: `- Sensors: a train's speed error (Settings, −50 to 50%) makes its simulated hits come late or early; a sensor marked broken sends none, so its train gets lost.`
- [ ] **Step 2:** `README.md` feature list, after the Plans bullet: `- Sensors: hall sensors or light gates on ESP32 boards correct the timings of running trains, stop a train that went missing and suggest new times.` Spec: add `Status: built on branch tms-sensors` as the line after the title.
- [ ] **Step 3:** `npm test && npx tsc -p server && npx tsc -p web && npm run build:web` → all pass; `git ls-files | grep -i lego` → nothing.
- [ ] **Step 4: Commit**
```bash
git add controller/CLAUDE.md README.md docs/specs/2026-12-27-seinhuis-tms-part4-sensors-design.md
git commit -m "Docs: sensors

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
- [ ] **Step 5:** Browser check by the controller session in test mode (`npm run simulate`): draw an oval with two sensors, estimate times, run a plan at 5× with speed error +20%, see the marks flash and the arrival move; mark a sensor broken and see the train get lost; Place and Resume.
