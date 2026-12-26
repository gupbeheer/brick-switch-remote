# Seinhuis TMS Lights and Signals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lights on A Series outputs, switched by hand, from lamps in the drawing, by following a switch or train, or grouped into signals with stop / go / caution aspects.
**Architecture:** `light` becomes a third driver role (`lightFields`, `setLight`). The A Series driver adds light levels to the packet it builds on send and checks channels with one `channelOf` function. Pure rules (follow, signal aspects) live in `server/src/lights.ts`; the controller keeps a wanted and an actual state per light and syncs them whenever positions, speeds or device readiness change. Config goes to version 3 (`lights`, `signals`); the layout gains `lamps` and `signals`.
**Tech Stack:** as before: Node 24 running `.ts`, TypeScript erasable syntax, `ws`, Vite 8 + React 19, Vitest. No new dependencies.
**Spec:** `docs/specs/2026-12-26-seinhuis-tms-lights-design.md` (drivers, part 1 and part 2 specs for everything it does not change).
**Assumptions:**
- Assumes the A Series packet has no box address — `channelOf` returns the output letter. Will NOT give per-box lights until part 1 Task 1 shows boxes can be told apart; then only `channelOf` and the packet change.
- Assumes Power Functions lights light at any power sign; the driver always sends a positive level. If the hand check shows one way round stays dark, add a `reverse` field then.
- Assumes `tsc -p web` may fail between Task 6 and Task 9 (State changes shape); each task's own tests stay green.

## Global Constraints

- No "LEGO" in names of folders, files, packages or the app. The app name is "Seinhuis TMS".
- Everything in code, comments and docs is English. UI text is English (source) and Dutch; every UI string exists in both `en.json` and `nl.json`.
- Dutch wording: Lamp / Lampen, Sein / Seinen, Stop, Rijden (go), Voorzichtig (caution), Volgt … (follows …), Handmatig (manual), Automatisch (auto), Regel / Regels (rule), Aan / Uit, Vermogen (power, as for switches; not "Helderheid"), Rijdt / Staat stil (moving / stopped); Rechtdoor / Afbuigen as in part 2.
- Node 24; TypeScript with `erasableSyntaxOnly`; imports use `.ts` / `.tsx` extensions.
- `drivers/types.ts`, `drivers/fields.ts`, every `drivers/*/info.ts`, `layout/geometry.ts` and the new `lights.ts` import nothing at runtime except each other (type-only imports otherwise).
- Switch positions are `'straight' | 'turn'` (the spec's "curved" is `turn`).
- `stopAll` does not change lights; it sets manual signals to stop. It still returns within about 1 s.
- Every new message needs the PIN.
- Tests never touch real Bluetooth.

## Review Focus

1. A switch pulse on output A while a light is on on B, and `stopAll` during it → every packet, including the one `stopAll` sends, keeps B at the light's power (Task 3 test).
2. A following light or auto signal whose device is not paired yet → nothing is sent; once the device becomes ready the wanted state is sent once (Task 6 test).
3. A signal changing from stop to go → `setLight(red, false)` resolves before `setLight(green, true)` is called (Task 6 test).
4. A version 2 `config.json` with a PIN → converted once to version 3 with `lights: []`, `signals: []`, `config.v2.json.bak` written, PIN kept (Task 2 test).
5. Deleting a switch that a light follows or a signal rule uses, a light a signal uses or a lamp shows → refused with the spec's messages; nothing saved (Task 6 test).

## File Structure

```
controller/server/src/
  drivers/types.ts          Role 'light', LightConfig, Follow, Aspect, Condition, SignalConfig, lightFields, setLight
  drivers/aseries/info.ts   light role and lightFields
  drivers/aseries/driver.ts light levels, channelOf, check rules, setLight
  drivers/poweredUp/…, drivers/mqtt/…   lightFields: [], setLight rejects
  drivers/contract.ts       light cases
  config.ts                 version 3, lights, signals, v2 conversion
  lights.ts                 pure: followWanted, signalAspect, aspectLights, nextAspect
  layout/geometry.ts        Lamp, LayoutSignal; Layout.lamps, Layout.signals
  layout/layout.ts          parse lamps and signals
  controller.ts             light state, sync, signals, refusals, lightsOff
  shutdown.ts               lights off after stop all
  protocol.ts, server.ts    six new messages
controller/web/src/
  pages/Settings.tsx        Lights (with Follow) and Signals sections
  pages/Drive.tsx           Lights and Signals cards
  track/TrackDrawing.tsx    lamp and signal symbols
  track/DriveTrack.tsx      click a lamp or signal
  track/draft.ts, pages/TrackEditor.tsx   Lights mode: lamp and signal tools
  i18n/en.json, nl.json
```

---

### Task 1: Light role in the driver interface

**Files:**
- Modify: `controller/server/src/drivers/types.ts`, `drivers/aseries/info.ts`, `drivers/poweredUp/info.ts`, `drivers/mqtt/info.ts`, `drivers/poweredUp/driver.ts`, `drivers/mqtt/driver.ts`, `drivers/aseries/driver.ts`, `drivers/contract.ts`, `controller.ts` (only `partFor` returning `lights: []`)
- Test: `controller/server/src/drivers/info.test.ts`, and the driver tests that run `driverContract`

**Interfaces:**
- Consumes: nothing
- Produces (in `drivers/types.ts`):
  - `type Role = 'train' | 'switch' | 'light'`
  - `DriverInfo.lightFields: Field[]`
  - `type Follow = { kind: 'manual' } | { kind: 'switch'; switchId: string; onWhen: Position } | { kind: 'train'; trainId: string; onWhen: 'moving' | 'stopped' }`
  - `interface LightConfig { id: string; name: string; deviceId: string; settings: Settings; follow: Follow }`
  - `type Aspect = 'stop' | 'go' | 'caution'`; `ASPECTS` is not here (types only) — see Task 4.
  - `type Condition = { kind: 'switch'; switchId: string; position: Position } | { kind: 'train'; trainId: string; state: 'moving' | 'stopped' }`
  - `interface SignalConfig { id: string; name: string; lights: Partial<Record<Aspect, string>>; mode: 'manual' | 'auto'; rules: Array<{ aspect: Aspect; when: Condition[] }> }`
  - `DriverConfig.lights: LightConfig[]`
  - `Driver.setLight(light: LightConfig, on: boolean): Promise<void>` — reads `light` before its first await.
- Modifies existing: `DriverInfo`, `DriverConfig`, `Driver`, `Role` (users: every driver, `config.ts`, `controller.ts`, web Settings).

**Security flag:** none

- [x] **Step 1: Write failing tests**

In `info.test.ts`: `it('has light fields only for the light role')` — for every info in `DRIVER_INFOS`, `info.lightFields.length > 0` equals `info.roles.includes('light')`; `POWERED_UP_INFO.lightFields` and `MQTT_INFO.lightFields` are `[]`.
In `contract.ts` add: `it('rejects setLight without the light role')` — when `!info.roles.includes('light')`, `driver.setLight({ id: 'l', name: 'l', deviceId: config.devices[0].id, settings: {}, follow: { kind: 'manual' } }, true)` rejects with `unknown role: light`. Extend the existing "fields only for its roles" case to `lightFields`.

- [x] **Step 2: Run to verify they fail**

Run: `npx vitest run server/src/drivers`
Expected: FAIL (type errors / `lightFields` undefined)

- [x] **Step 3: Implement**

Add the types above. `lightFields: []` in poweredUp and mqtt infos; `setLight` in their drivers is `async () => { throw new Error('unknown role: light'); }`. In `aseries/info.ts` leave `roles` and `lightFields: []` for now (Task 3 fills them) and give `ASeriesDriver.setLight` the same rejecting body. In the controller, `partFor` must return `lights: []` so it compiles (Task 6 fills it).

- [x] **Step 4: Run all tests and both type checks**

Run: `npm test && npx tsc -p server`
Expected: PASS, no type errors. (`tsc -p web` may fail where web code builds `DriverConfig`; fix only type errors in files this task touches.)

- [x] **Step 5: Commit**

```bash
git add controller/server/src/drivers controller/server/src/controller.ts
git commit -m "Add the light role to the driver interface"
```

---

### Task 2: Config version 3

**Files:**
- Modify: `controller/server/src/config.ts`
- Test: `controller/server/src/config.test.ts`

**Interfaces:**
- Consumes: `LightConfig`, `SignalConfig`, `Follow`, `Condition`, `Aspect`, `Role` (Task 1)
- Produces: `Config.version: 3`, `Config.lights: LightConfig[]`, `Config.signals: SignalConfig[]`; `emptyConfig()` returns both as `[]`; `parseConfig` checks them; `loadConfig` converts version 2.
- Modifies existing: `Config` (users: controller, server, startup, tests). Run their tests.

**Security flag:** `security` (input validation of a saved file and of client edits)

**Does NOT cover:** cross-driver channel rules (Task 3, driver `check`).

- [x] **Step 1: Write failing tests** in `config.test.ts`

- `converts a version 2 file`: a v2 file with a PIN `1234` and one switch → loaded config has `version: 3`, `lights: []`, `signals: []`, the same switch, `pin` kept; `config.v2.json.bak` holds the original bytes; the file on disk now has `"version": 3`.
- `parses a light`: device on `aseries`, light `{ id: 'l1', name: 'Station', deviceId, settings: {}, follow: { kind: 'manual' } }` → settings filled with the driver's `lightFields` defaults (use a test info with a `power` field default 100).
- `refuses a light on a driver without the light role` → `invalid config: lights[0].deviceId: driver poweredUp has no lights`.
- `refuses a follow target that does not exist` → `lights[0].follow.switchId: no such switch`; same for `trainId`; refuses `onWhen` values other than `straight` / `turn` and `moving` / `stopped`.
- `parses a signal`: `{ id: 's1', name: 'S1', lights: { stop: 'l1', go: 'l2' }, mode: 'auto', rules: [{ aspect: 'go', when: [{ kind: 'switch', switchId: 'w1', position: 'straight' }] }] }` → kept as is.
- Refusals, each with its field path: a signal with no lights (`signals[0].lights: at least one light`); an unknown aspect key; a light id that does not exist; one light in two signals (`signals[1].lights.stop: already in signal S1`); a signal light whose follow is not manual (`signals[0].lights.stop: light follows something`); a rule condition to an unknown switch or train; `mode` other than manual / auto; a manual signal with rules is accepted and keeps them.
- `version 2 passed to parseConfig is refused` → `invalid config: version` (only `loadConfig` converts).

- [x] **Step 2: Run to verify they fail**

Run: `npx vitest run server/src/config.test.ts`
Expected: FAIL

- [x] **Step 3: Implement**

`items()` gains the `light` role (key `lights`, fields `info.lightFields`) and parses `follow` after `trains` and `switches` are known. Signals are parsed last. `loadConfig`: a file with `version: 2` gets `lights: []` and `signals: []` and version 3, then the same save path as the v1 conversion, with `config.v2.json.bak`. A v1 file converts straight to version 3. Name length and id rules as for switches.

- [x] **Step 4: Run tests of the config and its users**

Run: `npx vitest run server/src/config.test.ts server/src/controller.test.ts server/src/server.test.ts server/src/startup.test.ts && npx tsc -p server`
Expected: PASS (update fixtures that build a version 2 config to version 3 with `lights: [], signals: []`).

- [x] **Step 5: Commit**

```bash
git add controller/server/src
git commit -m "Config version 3 with lights and signals"
```

---

### Task 3: A Series lights

**Files:**
- Modify: `controller/server/src/drivers/aseries/info.ts`, `drivers/aseries/driver.ts`
- Test: `controller/server/src/drivers/aseries/driver.test.ts`

**Interfaces:**
- Consumes: `LightConfig`, `DriverConfig.lights`, `Driver.setLight` (Task 1)
- Produces: `ASERIES_INFO.roles = ['train', 'switch', 'light']`; `lightFields = [{ key: 'output', type: 'choice', options: ['A', 'B'], default: 'A' }, { key: 'power', type: 'number', min: 1, max: 100, step: 1, unit: '%', default: 100, tuning: true }]`; exported `channelOf(item: { settings: Settings }): string` in `driver.ts`.

**Security flag:** none

**Does NOT cover:** per-box channels (box addresses do not exist yet); a negative light level.

- [x] **Step 1: Write failing tests** in `driver.test.ts` (FakeAdvertiser, as the existing tests)

- `lights a light on its output`: paired box, light on B at power 30 → `setLight(light, true)` resolves; last packet is `packet(0, 30)`; `setLight(light, false)` → `packet(0, 0)`.
- `keeps a light lit during a pulse on the other output`: light on B on (100) → `throwSwitch` on A straight, power 60 → packets sent are `packet(60, 100)` then `packet(0, 100)`.
- `keeps a light lit with a train`: train on A at 40 and light on B → `packet(40, 100)`.
- `stopAll keeps lights`: light on B, train on A at 40 → after `stopAll`, the packet on the air is `packet(0, 100)`.
- `moves a light to its new output`: light on B on, `configure` with it on A → after the next send the packet is `packet(100, 0)`.
- `changes power and stays on`: `configure` with power 50 → next idle packet `packet(0, 50)`.
- `forgets a deleted light`: `configure` without it → `packet(0, 0)`.
- `refuses setLight when not paired` → rejects `box not paired`.
- `setLight reads its config before the first await` (contract-style: call, then `configure` moving it, the packet uses the old output).
- `check`: light and switch on B → `A Series output B is used by a light and a switch`; light and train on B → `… by a light and a train`; two lights on B → `… by two lights`; light on A, switch on B → `null`. Each written with `channelOf`, so a per-box case can be added next to it later.
- Pairing with a light on → allowed; after pairing the idle packet carries the light again.

- [x] **Step 2: Run to verify they fail**

Run: `npx vitest run server/src/drivers/aseries`
Expected: FAIL

- [x] **Step 3: Implement**

The driver keeps `#lights: LightConfig[]` from `configure` and `#lit: Set<string>` (light ids that are on; ids no longer configured are dropped). The level of an output is the power of its lit light, else 0. Each output of a packet takes, in order: the running pulse, the train speed (if not 0), the light level, 0. `#idle()` uses the same rule, and `stopAll` calls `this.#queue.cancel(this.#idle())` after zeroing the speeds instead of `STOP`. `setLight` checks paired, updates `#lit`, then sends exactly as `setSpeed` does (run with `[]`, refresh); on failure it reverts `#lit`. `channelOf` returns `String(item.settings.output)`. Existing train / switch rules move onto `channelOf` too.

- [x] **Step 4: Run**

Run: `npx vitest run server/src/drivers`
Expected: PASS (contract included)

- [x] **Step 5: Commit**

```bash
git add controller/server/src/drivers/aseries
git commit -m "Lights on A Series outputs"
```

---

### Task 4: Follow and signal rules

**Files:**
- Create: `controller/server/src/lights.ts`
- Test: `controller/server/src/lights.test.ts`

**Interfaces:**
- Consumes: `Follow`, `SignalConfig`, `Aspect`, `Condition` (Task 1); `Position` (type from `controller.ts`)
- Produces (pure, type-only imports):
  - `ASPECTS: readonly Aspect[] = ['stop', 'go', 'caution']`
  - `interface World { positions: Record<string, Position | null>; speeds: Record<string, number> }`
  - `followWanted(follow: Follow, world: World): boolean | null` — `null` for `manual`.
  - `signalAspect(signal: SignalConfig, world: World): Aspect` — auto only.
  - `aspectLights(signal: SignalConfig, aspect: Aspect): Record<string, boolean>` — every light of the signal, true only for the aspect's light.
  - `nextAspect(signal: SignalConfig, aspect: Aspect): Aspect` — next in `ASPECTS` order among the signal's *offered* aspects, wrapping. Offered: `stop` and `go` always; `caution` only when it has a light.

**Security flag:** none

**Does NOT cover:** block occupancy conditions (reserved).

- [x] **Step 1: Write failing tests**

- `followWanted`: switch w1 `onWhen: 'turn'` → `true` when position `turn`, `false` when `straight`, `false` when `null` or missing; train t1 `onWhen: 'moving'` → `true` at speed -20, `false` at 0 and when missing; `onWhen: 'stopped'` the opposite; manual → `null`.
- `signalAspect`: rules `[go when w1 straight and t1 stopped, caution when w1 turn]` → `go` for straight + 0, `stop` for straight + 30, `caution` for turn, `stop` for `null` position; first matching rule wins when two match; no rules → `stop`; a rule with empty `when` always matches.
- `aspectLights`: `{ stop: 'r', go: 'g' }` with `go` → `{ r: false, g: true }`; with `caution` (no light) → `{ r: false, g: false }`.
- `nextAspect`: lights stop + go → stop→go→stop; stop + go + caution → stop→go→caution→stop; only a stop light → stop→go→stop (go turns it off); only a go light → stop→go→stop.

- [x] **Step 2: Run to verify they fail**

Run: `npx vitest run server/src/lights.test.ts`
Expected: FAIL (module not found)

- [x] **Step 3: Implement** the four functions in `lights.ts`.

- [x] **Step 4: Run**

Run: `npx vitest run server/src/lights.test.ts`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add controller/server/src/lights.ts controller/server/src/lights.test.ts
git commit -m "Pure follow and signal rules"
```

---

### Task 5: Lamps and signals in the layout

**Files:**
- Modify: `controller/server/src/layout/geometry.ts`, `controller/server/src/layout/layout.ts`
- Test: `controller/server/src/layout/layout.test.ts`

**Interfaces:**
- Consumes: `Point` (geometry)
- Produces:
  - `interface Lamp { x: number; y: number; lightId: string }`
  - `interface LayoutSignal { x: number; y: number; signalId: string; toward: Point }`
  - `Layout.lamps: Lamp[]`, `Layout.signals: LayoutSignal[]`
  - `parseLayout(json, switchIds?, links?: { lightIds: ReadonlySet<string>; signalIds: ReadonlySet<string> })`
- Modifies existing: `Layout` (users: controller, web track code, draft). Run their tests.

**Security flag:** `security` (input validation)

- [x] **Step 1: Write failing tests**

- A layout without `lamps` / `signals` parses with both `[]` (old files).
- A lamp on an empty square and on a track square both parse.
- Refused, with path and reason: lamp outside the grid; two lamps on one square (`lamps[1]: duplicate position`); one light on two lamps (`lamps[1].lightId: already on another lamp`); unknown light with `links` given (`lamps[0].lightId: no such light`); signal on a square without track (`signals[0]: no track there`); two signals on one square; one signal id twice; `toward` not 0–7; unknown signal id with `links`.

- [x] **Step 2: Run to verify they fail**

Run: `npx vitest run server/src/layout`
Expected: FAIL

- [x] **Step 3: Implement** in `parseLayout`, after `cells`, using the same `integer`, `text`, `invalid` helpers. `emptyLayout()` (or whatever creates a new layout) includes `lamps: []`, `signals: []`.

- [x] **Step 4: Run tests of the layout and its users**

Run: `npx vitest run server/src/layout web/src/track && npx tsc -p server`
Expected: PASS (add `lamps: [], signals: []` to layout fixtures where types need it)

- [x] **Step 5: Commit**

```bash
git add controller/server/src/layout controller/web/src/track
git commit -m "Lamps and signals in the layout"
```

---

### Task 6: Controller: lights, follow, signals

**Files:**
- Modify: `controller/server/src/controller.ts`, `controller/server/src/shutdown.ts`
- Test: `controller/server/src/controller.test.ts`, `controller/server/src/shutdown.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1, 2, 4, 5
- Produces (Controller methods):
  - `setLight(lightId: string, on: boolean): Promise<void>`
  - `setSignal(signalId: string, aspect: Aspect): Promise<void>`
  - `saveLight(l: LightConfig)`, `deleteLight(id: string)`, `saveSignal(s: SignalConfig)`, `deleteSignal(id: string)`: `Promise<void>`
  - `lightsOff(): Promise<void>` — every light off, settles within 1 s.
  - `State.lights: Array<{ id: string; name: string; on: boolean; follow: Follow; ready: boolean }>`
  - `State.signals: Array<{ id: string; name: string; aspect: Aspect; mode: 'manual' | 'auto' }>`
  - `partFor` includes `lights` of the driver's devices.
- Modifies existing: `State`, `stopAll`, `createShutdown` deps (`controller: Pick<Controller, 'stopAll' | 'lightsOff' | 'close'>`).

**Security flag:** none

**Does NOT cover:** remembering lights between runs (all start off); lights on drivers other than A Series (the fake driver in tests stands in).

- [x] **Step 1: Write failing tests** in `controller.test.ts`, with a fake driver that has the `light` role and records `setLight` calls

- `switches a manual light`: `setLight('l1', true)` → driver called with `true`, state `on: true`; failing driver → `on` stays false, error in `errors`.
- `refuses a light that is not ready` → error `<device> is not ready`, no driver call.
- `refuses a following light by hand` → `this light follows <switch name>`; `refuses a light in a signal by hand` → `this light belongs to <signal name>`.
- `follows a switch`: light following w1 `onWhen: 'turn'` → after `throwSwitch('w1', 'turn')` resolves, driver got `setLight(l, true)`; after a reported `null` position → `false`; the same result twice sends nothing the second time.
- `follows a train`: `onWhen: 'moving'` → `setSpeed(t1, 30)` → on; `stopAll()` → off.
- `waits for the device`: light following w1, device not ready → no call; device becomes ready (driver `onChange`) → one call.
- `manual signal`: starts `stop` (state); `setSignal('s1', 'go')` → `setLight(red, false)` resolved before `setLight(green, true)` is called; `setSignal` with `caution` on a signal without a caution light → refused; on an auto signal → refused `signal is automatic`.
- `auto signal`: rule go when w1 straight → `throwSwitch(w1, straight)` → aspect `go`, lights switched in order (old off first).
- `stopAll sets manual signals to stop` and leaves auto signals and plain lights as they were.
- Refusals (nothing saved): delete a switch a light follows → `light <name> follows this`; delete a switch or train a signal rule uses, or a light a signal uses → `signal <name> uses this`; delete a light shown by a lamp → `light is used in the track layout`; delete a signal placed in the layout → `signal is used in the track layout`.
- `saveLayout` with an unknown `lightId` or `signalId` → refused.
- Config change: a light deleted, or moved to another device or output, while on → the driver gets `setLight(<old config>, false)` before `configure` (as trains get speed 0), and the light is off in state; a light whose follow changes is synced right away; a change of power alone keeps it on and sends nothing from the controller.
- `lightsOff`: two lights on → both get `false`; a hanging driver → returns within about 1.2 s.

In `shutdown.test.ts`: `turns lights off after stop all` — call order `stopAll`, then `lightsOff`, then `close`.

- [x] **Step 2: Run to verify they fail**

Run: `npx vitest run server/src/controller.test.ts server/src/shutdown.test.ts`
Expected: FAIL

- [x] **Step 3: Implement**

The controller keeps `#lightOn: Map<string, boolean>` (actual) and `#aspects: Map<string, Aspect>` (signals; manual ones set by `setSignal`, start `stop`). `#syncLights()` runs after every `#changed()` cause that can matter (position set or reported, speed set, `stopAll`, config applied, driver `onChange`): it works out each light's wanted state — signal lights from `aspectLights` of their signal's aspect (auto aspect from `signalAspect`), following lights from `followWanted`, manual lights keep their actual state — and for each light whose wanted differs from actual and whose device is ready, calls the driver. Per signal, the lights that go off are sent and awaited before the ones that go on. Calls for one light are serialised so results arrive in order. `lightsOff` sets every light wanted off, sends them in parallel, and races a 1 s limit as `#stop` does. A `setLight` that rejects with `cancelled` (a stop all came in) is not an error: the actual state stays as it was and the next sync tries again; any other rejection is reported once and not retried until the wanted state changes. Delete refusals go into the existing `#edit` change functions. `saveLayout` passes the light and signal ids to `parseLayout`.

- [x] **Step 4: Run**

Run: `npx vitest run server/src && npx tsc -p server`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add controller/server/src/controller.ts controller/server/src/controller.test.ts controller/server/src/shutdown.ts controller/server/src/shutdown.test.ts
git commit -m "Controller: lights, follow and signals"
```

---

### Task 7: Protocol and server messages

**Files:**
- Modify: `controller/server/src/protocol.ts`, `controller/server/src/server.ts`, `controller/server/src/main.ts` (if the shutdown deps need it)
- Test: `controller/server/src/protocol.test.ts`, `controller/server/src/server.test.ts`

**Interfaces:**
- Consumes: Controller methods from Task 6; `Aspect`
- Produces: `ClientMessage` gains
  - `{ type: 'setLight'; lightId: string; on: boolean }`
  - `{ type: 'setSignal'; signalId: string; aspect: Aspect }`
  - `{ type: 'saveLight'; light: LightConfig }`, `{ type: 'deleteLight'; id: string }`
  - `{ type: 'saveSignal'; signal: SignalConfig }`, `{ type: 'deleteSignal'; id: string }`

**Security flag:** `security` (PIN gate, input validation)

- [x] **Step 1: Write failing tests**

- protocol: each new type parses; `setLight` with `on: 'yes'` → `setLight: missing or invalid on`; `setSignal` with aspect `red` → `setSignal: missing or invalid aspect`; `saveLight` without an id → refused.
- server: each new message without the PIN gets `authRequired` and does not reach the controller; with the PIN it calls the matching controller method.

- [x] **Step 2: Run to verify they fail**

Run: `npx vitest run server/src/protocol.test.ts server/src/server.test.ts`
Expected: FAIL

- [x] **Step 3: Implement** with a `boolean` and an `aspect` check in `fields`, and six `case`s in `server.ts`.

- [x] **Step 4: Run**

Run: `npx vitest run server/src/protocol.test.ts server/src/server.test.ts server/src/shutdown.test.ts`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add controller/server/src
git commit -m "Light and signal messages"
```

---

### Task 8: Settings page: lights and signals

**Files:**
- Modify: `controller/web/src/pages/Settings.tsx`, `controller/web/src/i18n/en.json`, `controller/web/src/i18n/nl.json`
- Test: `controller/web/src/pages/Settings.test.tsx`

**Interfaces:**
- Consumes: `State.lights`, `State.signals`, `State.config.lights`, `State.config.signals`, the save/delete messages (Task 7), `ASPECTS` (Task 4)
- Produces: nothing

**Security flag:** none

- [x] **Step 1: Write failing tests**

- A Lights section lists `config.lights`; a new light picks a device whose driver has the `light` role (others not offered) and shows the driver's light fields (Output, Power).
- The Follow choice: Manual / Switch / Train; Switch shows a switch list and Straight / Turn; Train shows a train list and Moving / Stopped. Saving sends `saveLight` with `follow: { kind: 'switch', switchId: 'w1', onWhen: 'turn' }`.
- A Signals section: name, a light list per aspect (Stop, Go, Caution, each with "none"), Manual / Auto; Auto shows rules: add a rule, pick its aspect, add conditions (switch + position, or train + moving/stopped), remove a rule or condition. Saving sends `saveSignal` with exactly what was chosen. Lights that follow something or are in another signal are not offered.
- Delete sends `deleteLight` / `deleteSignal`.
- Every new key exists in both language files (the existing i18n test covers it).

- [x] **Step 2: Run to verify they fail**

Run: `npx vitest run web/src/pages/Settings.test.tsx`
Expected: FAIL

- [x] **Step 3: Implement**

Lights reuse the existing `Items` / `ItemForm` with role `light`, plus a `FollowField`. Signals get a `SignalForm`. New keys: `lights`, `noLights`, `newLight`, `light`, `follow`, `followManual`, `followSwitch`, `followTrain`, `moving`, `stopped`, `signals`, `noSignals`, `newSignal`, `signal`, `aspect.stop`, `aspect.go`, `aspect.caution`, `none`, `signalManual`, `signalAuto`, `rules`, `addRule`, `addCondition`, `remove`, `on`, `off`, `follows` ("follows {{name}}"), `drivers.aseries.fields.power` already exists. Dutch per Global Constraints.

- [x] **Step 4: Run**

Run: `npx vitest run web/src/pages/Settings.test.tsx`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add controller/web/src
git commit -m "Settings: lights and signals"
```

---

### Task 9: Drive page cards

**Files:**
- Modify: `controller/web/src/pages/Drive.tsx`, `controller/web/src/i18n/en.json`, `nl.json`
- Test: `controller/web/src/pages/Drive.test.tsx` (create if missing)

**Interfaces:**
- Consumes: `State.lights`, `State.signals`, `setLight`, `setSignal` (Task 7), `ASPECTS`
- Produces: nothing

**Security flag:** none

- [ ] **Step 1: Write failing tests**

- Lights card: a manual light shows a toggle; clicking sends `setLight` with the opposite of `on`; a light that is not ready has the toggle disabled; a following light shows "follows Switch 3" and no toggle; a light in a signal shows "in signal S1" and no toggle. No lights → the card is not shown.
- Signals card: each signal shows its aspect; a manual signal has one button per offered aspect (stop and go always, caution when it has a light), the current one pressed (`aria-pressed`), clicking sends `setSignal`; an auto signal has no buttons.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run web/src/pages/Drive.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement** two cards below the switches. New key: `inSignal` ("in signal {{name}}"), Dutch "in sein {{name}}".

- [ ] **Step 4: Run**

Run: `npx vitest run web/src/pages/Drive.test.tsx && npx tsc -p web`
Expected: PASS, no type errors

- [ ] **Step 5: Commit**

```bash
git add controller/web/src
git commit -m "Drive: lights and signals cards"
```

---

### Task 10: Lamps and signals in the drawing

**Files:**
- Modify: `controller/web/src/track/TrackDrawing.tsx`, `controller/web/src/track/DriveTrack.tsx`
- Test: `controller/web/src/track/TrackDrawing.test.tsx`, `controller/web/src/track/DriveTrack.test.tsx`

**Interfaces:**
- Consumes: `Layout.lamps`, `Layout.signals` (Task 5); `State.lights`, `State.signals`; `nextAspect` (Task 4)
- Produces: `TrackDrawing` props gain `lights?: Record<string, boolean | undefined>` (id → on; missing id = broken) and `aspects?: Record<string, { aspect: Aspect; has: Aspect[] } | undefined>`.

**Security flag:** none

- [ ] **Step 1: Write failing tests**

- A lamp draws a circle in the square's top-left corner with `data-lamp="<lightId>"`: class `on` when on, `off` when off, `broken` (dashed red) when the light does not exist.
- A signal draws a mast beside the track facing `toward`, one dot per aspect in `has` (stop red, go green, caution yellow), the shown aspect lit (`data-aspect` on the group); unknown signal → `broken`.
- Drive track: click on a manual lamp sends `setLight` with the opposite state; a following lamp sends nothing and has a `<title>` "follows …"; click on a manual signal sends `setSignal` with `nextAspect`; on an auto signal nothing.
- Lamps and signals win over the switch under them only when the click is in their own symbol area (corner for a lamp, mast for a signal); elsewhere the switch click still works.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run web/src/track`
Expected: FAIL

- [ ] **Step 3: Implement** as SVG groups drawn after the track, so they are on top.

- [ ] **Step 4: Run**

Run: `npx vitest run web/src/track`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add controller/web/src/track
git commit -m "Draw lamps and signals and click them while driving"
```

---

### Task 11: Track editor: Lights mode

**Files:**
- Modify: `controller/web/src/track/draft.ts`, `controller/web/src/pages/TrackEditor.tsx`, `i18n/en.json`, `nl.json`
- Test: `controller/web/src/track/draft.test.ts`, `controller/web/src/pages/TrackEditor.test.tsx`

**Interfaces:**
- Consumes: `Lamp`, `LayoutSignal` (Task 5)
- Produces: `Edit` gains `{ type: 'lamp'; x: number; y: number; lightId: string | null }` and `{ type: 'signal'; x: number; y: number; signalId: string | null; toward: Point }` (null removes).

**Security flag:** none

- [ ] **Step 1: Write failing tests**

- draft: placing a lamp adds it; placing the same light elsewhere moves it (one lamp per light); placing on a square with a lamp replaces it; `null` removes; a signal needs track (refused with `refusedNoTrack` otherwise); the eraser on a square removes the cell, its lamp and its signal; shrinking the grid is refused when a lamp or signal would fall outside (`refusedShrink`); undo and redo work for both.
- TrackEditor: a fifth mode "Lights" with a lamp tool and a signal tool; the lamp tool asks for a light (list of `config.lights`), the signal tool for a signal and a direction (8 arrows); lights and signals already placed are marked "placed elsewhere".

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run web/src/track/draft.test.ts web/src/pages/TrackEditor.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement.** TrackEditor passes `lights` and `aspects` to `TrackDrawing` (from `State.lights` / `State.signals`), so placed lamps and signals are not drawn as broken. New keys: `modeLights` (Lampen en seinen), `toolLamp`, `toolSignal`, `chooseLight`, `chooseSignal`, `direction`, `placedElsewhere`, `refusedNoTrack`.

- [ ] **Step 4: Run**

Run: `npx vitest run web/src && npx tsc -p web`
Expected: PASS, no type errors

- [ ] **Step 5: Commit**

```bash
git add controller/web/src
git commit -m "Track editor: place lamps and signals"
```

---

### Task 12: Docs, full checks, hand check

**Files:**
- Modify: `controller/CLAUDE.md`, `README.md`, `docs/specs/2026-12-26-seinhuis-tms-lights-design.md` (Status line)

**Interfaces:**
- Consumes: everything
- Produces: nothing

**Security flag:** none

- [ ] **Step 1: Docs.** In `controller/CLAUDE.md`, after the Drivers paragraph, add:

```
Lights and signals ([spec](../docs/specs/2026-12-26-seinhuis-tms-lights-design.md)): `light` is a driver role (`lightFields`, `setLight`); a light driver needs nothing else. Follow and signal rules are pure, in `server/src/lights.ts`; the controller syncs wanted and actual light states. On A Series boxes a light holds its output: no switch, train or second light may share it (`channelOf`).
```

In `README.md`, in the list of what the TMS does, add: `- Lights and signals on A Series outputs: by hand, from the drawing, or following a switch or train.`
Set the spec's Status to `built on branch tms-lights; hand check pending`.

- [ ] **Step 2: Full checks**

Run: `npm test && npx tsc -p server && npx tsc -p web && npm run build:web`
Expected: all pass, no type errors, build succeeds.

Run: `git ls-files | grep -i lego`
Expected: no output.

- [ ] **Step 3: Commit**

```bash
git add controller/CLAUDE.md README.md docs/specs/2026-12-26-seinhuis-tms-lights-design.md
git commit -m "Document lights and signals"
```

- [ ] **Step 4: Hand check (user, at home, Bluetooth)**

The spec's four hand checks: brightness at 100 % and 30 % and through a pulse; plug turned round; what a box does after Ctrl-C and after `kill -9`; with two boxes, whether a light on box 1 output B lights box 2's light on B. Record the results in `Seinhuis/session-log.md`.
