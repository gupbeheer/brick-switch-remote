# Seinhuis TMS part 3 (plan runner on timings) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trains drive plans on the drawn layout: routes, block reservation, switch setting and positions from measured timings.
**Architecture:** A new `server/src/engine/` folder: pure `graph.ts` (routes) and `timing.ts` (schedules), `positions.ts` (position events from a clock), and `engine.ts` (places, reservations, plans, calibration), which reaches hardware only through an `EngineHost` the controller implements. The web page gets placing, plan controls and calibration on Drive, and class speeds, plans and the margin in Settings.
**Tech Stack:** Node 24 (runs `.ts` directly, `.ts` import extensions, erasable syntax only), `ws`, Vite 8 + React 19, Vitest.
**Spec:** `docs/specs/2026-12-26-seinhuis-tms-part3-design.md`
**Assumptions:**
- Assumes the layout's `paths()`, `points()`, `neighbour()`, `opposite()` and `cellAt()` (in `server/src/layout/geometry.ts`) describe all track — will NOT route over anything they don't describe.
- Assumes one plan per train — will NOT support choosing among several plans.
- Assumes the engine's clock is injected — tests never wait in real time.

## Global Constraints

- Everything in the repository is in English: code, comments, docs, file and folder names. UI text goes in both `controller/web/src/i18n/en.json` and `nl.json`, placeholders as `{name}`.
- Don't use "LEGO" in names of files, folders or identifiers.
- Tests never touch Bluetooth; they use `FakeAdvertiser` and `FakeHubs` or fake drivers. Never run `npm start`, `dev:server` or hardware checks.
- `server/src/layout/geometry.ts` stays pure (only `import type`); `server/src/engine/graph.ts` and `timing.ts` are pure too (only `import type` plus imports from `geometry.ts`), because the web page may load them.
- Run commands from `controller/`. One test file: `npx vitest run <path>`. Full suite: `npm test`. Types: `npx tsc -p server` and `npx tsc -p web`. Build: `npm run build:web`.
- Class speed defaults: fast 80, normal 60, slow 40, crawl 25 (each 1–100). Ramp: 1000 ms in steps of 200 ms. Margin default 2000 ms, 0–10000. Wait step 1–3600 s.
- Every new command needs the PIN, like all existing ones except `auth` and `stopAll`.
- Commit after each task, staging by path. End messages with `Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>`.

## Review Focus

- A layout without blocks, or a train whose block was deleted: every command answers with a refusal, nothing throws out of a timer.
- Emergency stop during a leg's switch-throwing phase: the leg must not depart afterwards.
- Two trains whose routes share only a crossing block: the second waits.
- A plan started with timings missing on a later step: the plan ends with "calibrate <block>" at that step, the train stands, reservations released.
- A browser sending commands for an unknown train id: refused with a message, no state change.

---

### Task 1: Config version 4

**Files:**
- Modify: `controller/server/src/drivers/types.ts`, `controller/server/src/config.ts`
- Modify: `controller/web/src/App.test.tsx` and any other test fixture that builds a `Config` or `TrainConfig` (make them compile with the new fields)
- Test: `controller/server/src/config.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces (in `drivers/types.ts`, exported):
  - `type SpeedClass` is already in `layout/geometry.ts`; import it with `import type`.
  - `type ClassSpeeds = Record<SpeedClass, number>`
  - `interface Timing { blockId: string; kind: 'block' | 'stop' | 'start'; from: string; to: string | null; ms: number }` (`from`/`to` are port keys `"x,y,point"`; `to` is null only for `stop`)
  - `TrainConfig` gains `classSpeeds: ClassSpeeds; timings: Timing[]; timingsStale: boolean`
  - `type Step = { kind: 'driveTo'; blockId: string } | { kind: 'wait'; seconds: number } | { kind: 'reverse' }`
  - `interface PlanConfig { trainId: string; steps: Step[]; repeat: boolean }`
  - `Condition` gains `| { kind: 'block'; blockId: string; state: 'reserved' | 'free' }`
- Produces (in `config.ts`): `Config.version: 4`, `Config.plans: PlanConfig[]`, `Config.engine: { marginMs: number }`; `export const DEFAULT_CLASS_SPEEDS: ClassSpeeds = { fast: 80, normal: 60, slow: 40, crawl: 25 }`; `export const DEFAULT_MARGIN_MS = 2000`.

**Security flag:** `security` (input validation of a saved file and of browser-sent items)

**Does NOT cover:** checking a plan's or condition's block ids against the layout (the controller does that in Task 9); config never sees the layout.

- [x] **Step 1: Write failing tests** in `config.test.ts`:
  - `parses a version 4 config with plans, engine and train fields` — round-trips `plans: [{ trainId: 't1', steps: [{ kind: 'driveTo', blockId: 'b1' }, { kind: 'wait', seconds: 5 }, { kind: 'reverse' }], repeat: true }]`, `engine: { marginMs: 3000 }`, and a train with `classSpeeds`, `timings: [{ blockId: 'b1', kind: 'block', from: '1,2,6', to: '4,2,2', ms: 4200 }]`, `timingsStale: true`.
  - `fills train defaults`: a v4 train without `classSpeeds`/`timings`/`timingsStale` gets `DEFAULT_CLASS_SPEEDS`, `[]`, `false`; missing `engine` gets `{ marginMs: 2000 }`; missing `plans` gets `[]`.
  - `refuses bad values` (each throws naming the field): class speed 0 or 101 or 50.5; margin -1 or 10001; wait 0 or 3601 or 1.5; unknown step kind; plan for an unknown train id; two plans for one train; timing with kind `stop` and a non-null `to`, kind `block` with `to: null`, a port key that isn't three integers with point 0–7, `ms` ≤ 0 or not an integer; condition `{ kind: 'block', blockId: '', state: 'reserved' }` and state `'busy'`.
  - `converts version 3 on load`: a v3 file loads as v4 with the defaults above, is saved, and the original bytes are in `config.v3.json.bak` (use `backupPath` like the v2 conversion, never overwriting an earlier copy). A v2 file converts all the way to v4 and keeps `config.v2.json.bak`.
  - `deleting a train drops its plan` is NOT here (controller, Task 9).
- [x] **Step 2:** `npx vitest run server/src/config.test.ts` → FAIL (version 4 unknown).
- [x] **Step 3: Implement** the types above, the parsing in `parseConfig` (same `invalid(field)` style, unknown fields dropped), and the conversion in `loadConfig`: v2 → v3 as now, then v3 → v4 by adding `plans: []`, `engine: { marginMs: 2000 }` and train defaults; `converted` becomes `1 | 2 | 3`, and v3 backups go to `config.v3.json.bak` via `backupPath`. `emptyConfig()` returns version 4 with `plans: []`, `engine: { marginMs: DEFAULT_MARGIN_MS }`. The Settings page and other web code that build a `TrainConfig` must include the new fields (fill defaults where a new train is made).
- [x] **Step 4:** `npx vitest run server/src/config.test.ts` → PASS. Then `npm test && npx tsc -p server && npx tsc -p web` → all pass (shared contract changed).
- [x] **Step 5: Commit** `Config version 4: plans, class speeds, timings, margin`.

### Task 2: Route finding

**Files:**
- Create: `controller/server/src/engine/graph.ts`
- Test: `controller/server/src/engine/graph.test.ts`

**Interfaces:**
- Consumes: from `layout/geometry.ts`: `Layout`, `Cell`, `Point`, `paths`, `neighbour`, `opposite`, `cellAt`; `Position` (type) from `controller.ts`.
- Produces:
  - `interface Port { x: number; y: number; point: Point }`; `function portKey(p: Port): string` → `"x,y,point"`.
  - `interface Place { blockId: string; x: number; y: number; toward: Point }`; `function placeKey(p: Place): string` → `"x,y,toward"`.
  - `interface RouteStep { blockId: string; wayIn: Port | null; wayOut: Port | null }` (wayIn null only for the first step, wayOut null only for the last).
  - `interface NeededSwitch { x: number; y: number; switchId: string | null; position: Position }` (switchId null = manual switch).
  - `interface Route { steps: RouteStep[]; switches: NeededSwitch[]; end: Place }`
  - `function blockOf(layout: Layout, x: number, y: number): string | null`
  - `function findRoute(layout: Layout, from: Place, toBlockId: string): Route | { error: string }`
  - `function nextBlock(layout: Layout, from: Place | { entered: Port }, positions: Record<string, Position | null>): { wayOut: Port; blockId: string; wayIn: Port } | { error: string }`
  - `function reversed(layout: Layout, place: Place, positions: Record<string, Position | null>): Place`

**Security flag:** `none`

**Does NOT cover:** reservations, timings, whether a motorised switch is busy.

Rules (decided here, not in the spec's words):
- A walk leaves cell (x,y) through point p into `neighbour(x,y,p)`, entering it at `opposite(p)`. In that cell, the usable paths are those with `from` or `to` equal to the entry point; the exit is the path's other end. A buffer or a missing cell ends the walk.
- Path `role` `'straight'|'turn'` belongs to a switch or manual switch. In `findRoute`, a motorised switch (`kind: 'switch'`) may take either path and the needed position is recorded; a manual switch with known `manualPosition` takes only that path; with `null` either path, recorded. A switch path whose `from`/`to` don't include the entry (the trailing direction): if you enter on a branch end, only that branch's path fits, and its role is still recorded (the switch must be set for a trailing move too).
- From a `Place`, the walk starts by leaving `(x,y)` through `toward`; the start cell belongs to `from.blockId`.
- Breadth-first over states `(x, y, exit point)`, cost = cells walked, neighbours explored in ascending exit point; each state visited once. The route ends at the first cell reached that is in block `toBlockId` (and, if `toBlockId === from.blockId`, only after the walk has been in another block) and has a stop point whose `toward` equals the exit point being used; `end` is that stop point as a `Place`.
- A cell in no block stops that branch. Errors when no route: `"track at x,y is in no block"` if any branch stopped on such a cell, else `"<block id> has no stop point in this direction"` if the target block was reached at all, else `"no route to <block id>"`. An unknown target: `"no such block"`.
- `steps`: one per block passed, in order, with the ports where the walk entered (entry point on the entered cell) and left (exit point on the left cell).
- `nextBlock` follows the switches as they are (`positions` by switch id, manual switches by their `manualPosition`); an unknown position gives `"switch at x,y has no known position"`, a track end `"track ends at x,y"`, a cell in no block `"track at x,y is in no block"`. From `{ entered }` the walk starts inside that cell at that entry point.
- `reversed`: in the place's cell, the path that has `toward` as an end (for a switch's shared end, the path of its current position, `'straight'` if unknown) → the place with `toward` set to that path's other end.

- [x] **Step 1: Write failing tests** (build small layouts in the test with a helper; blocks list their cells and stop points):
  - `oval of four blocks, route to the opposite block`: steps visit the two blocks between in order, wayIn/wayOut ports match the cells, `end` is the target's stop point in the travel direction, `switches` empty.
  - `does not turn around`: on a line A–B–C with buffers, from A facing away from B, a route to B errors `"no route to B"`.
  - `motorised switch either way`: a loop with a passing siding; a route into the siding records `{ switchId: 'w1', position: 'turn' }` for the facing switch and the trailing switch at the far end.
  - `manual switch known` takes only its recorded branch; `manual switch unknown` records the needed position with `switchId: null`.
  - `cell in no block` → `"track at x,y is in no block"`; `no stop point in direction` → that error; `own block on a loop` → route goes round and ends at the own block's stop point.
  - `crossing`: a figure eight through a crossing cell; the route goes straight over.
  - `nextBlock` from a place and from an entered port; errors for a buffer ahead and a switch with unknown position.
  - `reversed` on a straight cell flips the direction; on a switch's shared end uses the current position.
- [x] **Step 2:** `npx vitest run server/src/engine/graph.test.ts` → FAIL (module missing).
- [x] **Step 3: Implement** `graph.ts` with only `import type` plus value imports from `../layout/geometry.ts`.
- [x] **Step 4:** same command → PASS.
- [x] **Step 5: Commit** `Engine: find routes on the layout`.

### Task 3: Leg schedule

**Files:**
- Create: `controller/server/src/engine/timing.ts`
- Test: `controller/server/src/engine/timing.test.ts`

**Interfaces:**
- Consumes: `Route`, `RouteStep`, `Place`, `portKey`, `placeKey` from `engine/graph.ts`; `Timing`, `ClassSpeeds` from `drivers/types.ts`; `Layout`, `SpeedClass` from `layout/geometry.ts`.
- Produces:
  - `const RAMP_MS = 1000; const RAMP_STEP_MS = 200;`
  - `interface Arrival { wayIn: string; stopMs: number }` (how the train reached its place in a plan; null when placed by hand)
  - `interface LegEntry { blockId: string; enterAt: number; leaveAt: number | null; speed: number }` (ms from departure; `enterAt` 0 and the first block's speed for the start block; `leaveAt` null for the target)
  - `interface Schedule { entries: LegEntry[]; brakeAt: number; stopAt: number }`
  - `function schedule(layout: Layout, route: Route, from: Place, arrival: Arrival | null, timings: readonly Timing[], speeds: ClassSpeeds): Schedule | { error: string }`

**Security flag:** `none`

**Does NOT cover:** the direction sign of a speed (the controller applies the train's own `reverse`), real time.

Rules:
- Start block: leave time = the `start` timing with `from === placeKey(from)` and `to === portKey(wayOut)`; else, if `arrival`, `block(arrival.wayIn → wayOut) − arrival.stopMs` if that block timing exists, else, if the place is reversed (`arrival.wayIn` equals `wayOut` as a port), `arrival.stopMs`; else error `"calibrate <block name>"`.
- Middle blocks: `block` timing `wayIn → wayOut`. Target: `stop` timing from its `wayIn`. Any missing → `"calibrate <block name>"` (block name from the layout).
- `speed` = `speeds[block.speedClass]`. `stopAt` = target `enterAt` + stop ms; `brakeAt` = `max(target enterAt, stopAt − RAMP_MS / 2)`.

- [x] **Step 1: Write failing tests**: a three-block route with timings gives exact `enterAt`/`leaveAt`/`brakeAt`/`stopAt` numbers (e.g. start 1500, block 4000, stop 1200 → entries at 0, 1500, 5500; stopAt 6700; brakeAt 6200); speeds follow each block's class; a missing middle timing errors with that block's name; the arrival fallback; the reversed fallback (`stopMs` reused); `brakeAt` never before the target's entry.
- [x] **Step 2:** `npx vitest run server/src/engine/timing.test.ts` → FAIL.
- [x] **Step 3: Implement** `timing.ts` (pure).
- [x] **Step 4:** → PASS.
- [x] **Step 5: Commit** `Engine: schedule a leg from measured times`.

### Task 4: Clock and timing source

**Files:**
- Create: `controller/server/src/engine/positions.ts`
- Test: `controller/server/src/engine/positions.test.ts`

**Interfaces:**
- Consumes: `Schedule` from `engine/timing.ts`.
- Produces:
  - `interface Clock { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }`; `const systemClock: Clock`.
  - `class FakeClock implements Clock` with `advance(ms: number): void` (runs due timers in time order, including ones they schedule) — exported for tests.
  - `interface PositionEvents { entered(trainId: string, blockId: string, index: number): void; left(trainId: string, blockId: string, index: number): void; brake(trainId: string): void; atStop(trainId: string): void }`
  - `interface PositionSource { follow(trainId: string, schedule: Schedule, events: PositionEvents): void; cancel(trainId: string): void }`
  - `class TimingSource implements PositionSource { constructor(clock: Clock) }`

**Security flag:** `none`

**Does NOT cover:** sensors (part 4).

- [x] **Step 1: Write failing tests** with `FakeClock`: `follow` emits `entered` for each entry after the first at its `enterAt`, `left` at each `leaveAt`, `brake` at `brakeAt`, `atStop` at `stopAt`, in time order; `cancel` stops all later events of that train only; two trains are independent; `FakeClock.advance` runs timers scheduled by timers.
- [x] **Step 2:** `npx vitest run server/src/engine/positions.test.ts` → FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4:** → PASS.
- [x] **Step 5: Commit** `Engine: timing source of position events`.

### Task 5: Engine core: places, reservations, legs

**Files:**
- Create: `controller/server/src/engine/engine.ts`
- Test: `controller/server/src/engine/engine.test.ts`

**Interfaces:**
- Consumes: Task 2 (`findRoute`, `blockOf`, `Place`, `Route`, `portKey`), Task 3 (`schedule`, `Arrival`, `RAMP_MS`, `RAMP_STEP_MS`), Task 4 (`Clock`, `FakeClock`, `PositionSource`, `TimingSource`), `Config`, `Layout`, `Position`.
- Produces:
  - `interface EngineHost { config(): Config; layout(): Layout; positions(): Record<string, Position | null>; drive(trainId: string, percent: number): Promise<void>; throwSwitch(switchId: string, position: Position): Promise<void>; setManualSwitch(x: number, y: number, position: Position): Promise<void>; saveTimings(trainId: string, timings: Timing[]): Promise<void>; changed(): void; report(message: string): void }` (`drive` sets speed without the slider lock and applies the train's own `reverse`; `saveTimings` merges by key `blockId+kind+from+to`, replacing older ones, and clears `timingsStale`)
  - `type Run = 'idle' | 'plan' | 'paused' | 'calibrating'`
  - `interface TrainEngineState { place: Place | null; run: Run; step: number | null; waiting: string | null; manualSwitch: { x: number; y: number; position: Position } | null }`
  - `interface EngineState { trains: Record<string, TrainEngineState>; reserved: Record<string, string> }`
  - `class Engine { constructor(host: EngineHost, clock?: Clock, source?: PositionSource); state(): EngineState; place(trainId: string, blockId: string, x: number, y: number, toward: Point): void; unplace(trainId: string): void; isRunning(trainId: string): boolean; routeOf(switchId: string): string | null; stopAll(): Promise<void>; layoutChanged(): void; trainDeleted(trainId: string): void }` — plus `drive(trainId, toBlockId): Promise<'arrived' | 'stopped'>` used by Task 6 (export it as a public method).

**Security flag:** `none`

**Does NOT cover:** plans, reverse, pause (Task 6); calibration (Task 7).

Behaviour:
- `place` refuses (throws `Error` with message) an unknown train, an unknown block, a cell/toward that isn't a stop point of the block, a running train, or a block reserved by another train. It reserves the block for the train. `unplace` releases its reservations (refused while running).
- `drive(trainId, toBlockId)`: finds the route and the schedule (errors throw with their message). Then it reserves: if any route block is reserved by another train, sets `waiting` to `"waiting for <block name> (<train name>)"` and retries whenever reservations change; once all are free it reserves them all at once. Then sets switches in route order: motorised ones via `host.throwSwitch`, one after another, skipping ones already in position; for a manual switch whose `manualPosition` differs, sets `manualSwitch` and waits for `confirmManualSwitch` (Task 6 wires the command; expose `confirmManualSwitch(trainId): Promise<void>` here, which calls `host.setManualSwitch` and resumes). Then departs: ramps from 0 to the start block speed (steps every `RAMP_STEP_MS` over `RAMP_MS`, via `host.drive`), follows the schedule through the source, ramps to each block's speed on `entered`, releases a block `marginMs` after its `left`, ramps down on `brake`, and on `atStop` sets speed 0, sets the place to `route.end`, remembers the arrival (`{ wayIn, stopMs }`) and resolves `'arrived'`. The target block stays reserved.
- `stopAll()`: for every moving or waiting train: cancels its source, sets speed 0, unplaces a moving train (releases all its reservations), keeps a standing train's place and block; resolves pending `drive` calls with `'stopped'`.
- `routeOf(switchId)`: the train whose reserved route needs that switch, else null.
- `layoutChanged()`: stops (as in `stopAll`, per train) any train whose route contains a block that no longer exists, and unplaces trains whose block or stop point is gone. `trainDeleted` stops and forgets the train.
- Every state change calls `host.changed()`. A timer callback never throws: errors go to `host.report`.

- [x] **Step 1: Write failing tests** with `FakeClock`, a fake host recording `drive`/`throwSwitch` calls, and an oval layout of four blocks with timings:
  - `place reserves the block`; `place refuses a non-stop-point` and `a block of another train`.
  - `drive throws switches before departure, in route order, then ramps up`: the first `drive` call with a non-zero percent comes after the last `throwSwitch` resolves; percents ramp 0→speed in 5 steps 200 ms apart.
  - `drive follows the schedule`: speed changes to each block's class speed at its `enterAt`; arrives at `stopAt` with place = route end and speed 0.
  - `release after margin`: the start block is still reserved at `leaveAt + marginMs - 1` and free at `leaveAt + marginMs`.
  - `second train waits`: its `waiting` names the block and train; it departs when that block is released.
  - `manual switch prompt` and `confirmManualSwitch` resumes.
  - `stopAll while moving` unplaces and frees; `stopAll during switch throwing` never departs (Review Focus).
  - `missing timing` → `drive` rejects with `"calibrate <block>"`, nothing reserved, no speed sent.
  - `routeOf` returns the train for a switch on its reserved route.
  - `layoutChanged` with a removed block stops the train.
- [x] **Step 2:** `npx vitest run server/src/engine/engine.test.ts` → FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4:** → PASS.
- [x] **Step 5: Commit** `Engine: place trains, reserve blocks and drive legs`.

### Task 6: Plans

**Files:**
- Modify: `controller/server/src/engine/engine.ts`
- Test: `controller/server/src/engine/plans.test.ts`

**Interfaces:**
- Consumes: `Engine` and its `drive`, `reversed` from `engine/graph.ts`, `PlanConfig`, `Step`.
- Produces on `Engine`: `startPlan(trainId: string): void`, `pausePlan(trainId: string): void`, `resumePlan(trainId: string): void`, `stopPlan(trainId: string): Promise<void>`. `TrainEngineState.step` is the index of the running step; `run` is `'plan'` or `'paused'`.

**Security flag:** `none`

**Does NOT cover:** calibration; plans of trains not placed (refused).

Behaviour:
- `startPlan` refuses: no plan for the train, train not placed, already running or calibrating, empty plan, or a plan without any `driveTo` or `wait` step (`"plan needs a drive or wait step"`, so a repeating plan of only `reverse` steps never loops without pause). Runs steps from 0; `driveTo` uses `drive`; `wait` waits `seconds` on the clock; `reverse` replaces the place with `reversed(...)` (the arrival is kept, so the timing fallback works). After the last step: with `repeat` back to step 0, else `run` becomes `'idle'`, `step` null.
- `pausePlan`: the current step finishes, then `run` is `'paused'` and nothing else starts. `resumePlan` (only when paused) continues with the next step. Pausing a paused plan or resuming a running one is refused.
- `stopPlan`: as `stopAll` for that one train; `run` `'idle'`.
- A step error (route, timing, switch throw) ends the plan: `host.report("<train>: <message>")`, train stands, reservations other than its own block released, `run` `'idle'`.
- `stopAll` also ends every plan.

- [x] **Step 1: Write failing tests**: a repeating plan driveTo B, wait 5, driveTo A runs twice round with the expected timeline; `reverse` on a line with a buffer then `driveTo` back uses the stop time (fallback); pause during a drive holds after arrival, resume continues; pause during a wait holds after the wait; stop during a drive unplaces; a later step with a missing timing ends the plan with `"calibrate <block>"` reported and reservations released (Review Focus); refusals listed above.
- [x] **Step 2:** `npx vitest run server/src/engine/plans.test.ts` → FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4:** → PASS, and `npx vitest run server/src/engine/` → PASS.
- [x] **Step 5: Commit** `Engine: run plans with drive, wait and reverse steps`.

### Task 7: Calibration

**Files:**
- Modify: `controller/server/src/engine/engine.ts`
- Test: `controller/server/src/engine/calibration.test.ts`

**Interfaces:**
- Consumes: `Engine`, `nextBlock`, `portKey`, `placeKey`, `EngineHost.saveTimings`.
- Produces on `Engine`: `calibrate(trainId: string, mark: 'start' | 'passing' | 'atStop' | 'stop'): Promise<void>`.

**Security flag:** `none`

**Does NOT cover:** checking that the user pressed at the right moment.

Behaviour:
- `start`: train placed and idle, else refused. `run` = `'calibrating'`; computes `nextBlock` from the place (an error ends the run with the error reported and the train never moves); ramps to the start block's class speed; remembers the time.
- `passing`: records for the block left: a `start` timing (`from` = place key, `to` = wayOut) if it was the starting block, else a `block` timing (`wayIn → wayOut`), with the ms since the block was entered (or since departure). Makes the next block current (entered at its wayIn now), ramps to its class speed, computes the following `nextBlock`; an error there brakes, ends the run and reports it (timings so far are saved).
- `atStop`: records a `stop` timing for the current block from its wayIn (refused in the starting block, which has no wayIn).
- All calibration speeds go through the engine's signed-speed helper (negative while the train is `backwards`).
- `stop`: brakes to 0, saves all recorded timings in one `host.saveTimings` call (only if any), unplaces the train, `run` `'idle'`.
- Calibration does not reserve blocks beyond the train's own current block; `stopAll` ends it as `stop` without saving.

- [ ] **Step 1: Write failing tests**: start, passing, atStop, passing, stop on the oval saves exactly `[start, stop, block]` entries with the fake clock's ms; speeds ramp to each block's class; refusals (not placed, plan running, `atStop` in the starting block); a buffer ahead ends the run with the error; `stopAll` saves nothing.
- [ ] **Step 2:** `npx vitest run server/src/engine/calibration.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Commit** `Engine: calibrate block times by hand`.

### Task 8: Block condition in signal rules

**Files:**
- Modify: `controller/server/src/lights.ts`
- Test: `controller/server/src/lights.test.ts`

**Interfaces:**
- Consumes: `Condition` with `kind: 'block'` (Task 1).
- Produces: `World` gains `reserved: Record<string, string>` (block id → train id).

**Security flag:** `none`

- [x] **Step 1: Write failing tests**: a rule with `{ kind: 'block', blockId: 'b1', state: 'reserved' }` holds when `reserved.b1` is set, `'free'` when not; existing tests get `reserved: {}` in their worlds.
- [x] **Step 2:** `npx vitest run server/src/lights.test.ts` → FAIL.
- [x] **Step 3: Implement** in `holds`.
- [x] **Step 4:** → PASS.
- [x] **Step 5: Commit** `Lights: signal rules on block reservation`.

### Task 9: Controller, protocol and server wiring

**Files:**
- Modify: `controller/server/src/controller.ts`, `controller/server/src/protocol.ts`, `controller/server/src/server.ts`
- Test: `controller/server/src/controller.test.ts` (new `describe('engine')`), `controller/server/src/protocol.test.ts`, `controller/server/src/server.test.ts`

**Interfaces:**
- Consumes: `Engine`, `EngineHost`, `EngineState`, `Clock` (Tasks 5–7), `World.reserved` (Task 8), `PlanConfig`.
- Produces:
  - Controller constructor deps gain optional `clock?: Clock` (tests pass a `FakeClock`).
  - `State.engine: EngineState`.
  - Controller methods: `placeTrain(trainId, blockId, x, y, toward)`, `unplaceTrain(trainId)`, `startPlan(trainId)`, `pausePlan(trainId)`, `resumePlan(trainId)`, `stopPlan(trainId)`, `savePlan(plan: unknown)`, `deletePlan(trainId)`, `calibrate(trainId, mark)`, `confirmManualSwitch(trainId)`, `saveEngineSettings(marginMs: unknown)`.
  - `ClientMessage` gains: `placeTrain {trainId, blockId, x, y, toward}`, `unplaceTrain {trainId}`, `startPlan {trainId}`, `pausePlan {trainId}`, `resumePlan {trainId}`, `stopPlan {trainId}`, `savePlan {plan}` (`plan` checked as object with string `trainId`), `deletePlan {trainId}`, `calibrate {trainId, mark}` (mark one of the four), `confirmManualSwitch {trainId}`, `saveEngineSettings {marginMs}`.

**Security flag:** `security` (new commands; all need the PIN)

**Does NOT cover:** web pages.

Behaviour:
- The controller implements `EngineHost` privately (`drive` = the existing speed path without the lock; `saveTimings` edits the train's config).
- `setSpeed` for a train with `engine.isRunning` → refused `"<train> runs a plan"`. `throwSwitch` and `setManualSwitch` for a switch with `routeOf` → refused `"<switch> is on the route of <train>"`.
- `stopAll` calls `engine.stopAll()` before stopping drivers.
- `saveTrain` always keeps the stored `timings` and `timingsStale` of an existing train (the browser's values are ignored, so a save without them never wipes measured times); with changed `classSpeeds` it sets `timingsStale: true`. Test both. `deleteTrain` drops its plan and calls `engine.trainDeleted`.
- `savePlan`/`saveSignal`: a step's or condition's block id not in the layout → refused `"no such block"`.
- A layout save calls `engine.layoutChanged()`.
- Lights `World.reserved` = `engine.state().reserved`; lights are synced on every engine change.
- The engine's own `host.throwSwitch`/`host.setManualSwitch` calls bypass the route check (only browser commands are checked). Manual switches have no id: the check for `setManualSwitch` looks up the cell in the engine's reserved routes (add `Engine.routeOfCell(x: number, y: number): string | null` in engine.ts, tested there).
- `host.drive` delivers speeds per train in call order (a later speed is never overtaken by an earlier one still in flight); `host.changed` never throws (it catches broadcast errors). Test the order with a slow fake driver.
- `host.drive(trainId, percent)` gets a signed percent from the engine; the controller multiplies by -1 when the train's own `reverse` setting is on, exactly as the slider path does.
- `savePlan`/`deletePlan` for a train whose plan is running or paused → refused `"stop the plan first"`.
- `deleteTrain` calls `engine.trainDeleted` before removing the train from the config.
- Unknown train ids in all new commands → refused (Review Focus); errors from the engine become `error` replies like existing refusals.

- [ ] **Step 1: Write failing tests**: protocol accepts each new message and rejects a bad `mark`/`toward`; server needs the PIN for each; controller: slider locked during a plan, switch on a route refused, stopAll stops plans, class speed change marks stale, delete train drops plan, `savePlan` with unknown block refused, an auto signal with a block rule turns `go` when a placed train reserves the block, `State.engine` present; an unknown train id in `startPlan` refused.
- [ ] **Step 2:** `npx vitest run server/src/controller.test.ts server/src/protocol.test.ts server/src/server.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** same → PASS; `npm test && npx tsc -p server && npx tsc -p web` → PASS.
- [ ] **Step 5: Commit** `Controller: run the engine and accept its commands`.

### Task 10: Drive drawing: reservations, trains, placing

**Files:**
- Modify: `controller/web/src/track/DriveTrack.tsx`, `controller/web/src/track/TrackDrawing.tsx`, `controller/web/src/i18n/en.json`, `nl.json`
- Test: `controller/web/src/track/DriveTrack.test.tsx`, `TrackDrawing.test.tsx`

**Interfaces:**
- Consumes: `State.engine` (Task 9), `placeTrain` message.
- Produces: `export const TRAIN_COLORS: readonly string[]` (six distinct colours, a train's colour = by its index in `config.trains`), `DriveTrack` props gain `placing: string | null` (train id being placed) and `onPlaced: () => void`.

**Security flag:** `none`

- [ ] **Step 1: Write failing tests**: reserved block cells get the train's colour as a shade (test the rendered `fill`/class on the block cells); a placed train draws a marker with an arrow pointing `toward` at its place cell; with `placing` set, tapping a stop point sends `placeTrain` with that block, cell and toward, then calls `onPlaced`; tapping elsewhere does nothing; while placing, tapping a switch does not throw it.
- [ ] **Step 2:** `npx vitest run web/src/track` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Commit** `Web: show reservations and trains, place a train by tapping`.

### Task 11: Drive page: plan and calibration controls

**Files:**
- Modify: `controller/web/src/pages/Drive.tsx`, i18n files
- Test: `controller/web/src/pages/Drive.test.tsx`

**Interfaces:**
- Consumes: `State.engine`, messages from Task 9, `DriveTrack` `placing`/`onPlaced` (Task 10).

**Security flag:** `none`

Per train card:
- "Place" (toggles placing for that train; text "Tap a stop point") and "Remove" (`unplaceTrain`) when placed and idle.
- With a plan in config: Start (placed, idle), Pause (running) or Resume (paused), Stop (running or paused); the current step as text ("Step 2: drive to Station", "wait 5 s", "reverse").
- `waiting` text; the manual-switch prompt "Throw the switch at x,y to straight by hand" with Done (`confirmManualSwitch`).
- Calibrate (placed, idle); while calibrating: Passing, At stop point, Stop.
- "Recalibrate" note when `timingsStale`.
- The slider is disabled while `run` is not `'idle'`.

- [ ] **Step 1: Write failing tests** for each control's visibility per `run`/place and the message each sends; slider disabled while running; Dutch labels exist (the i18n test that compares key sets passes).
- [ ] **Step 2:** `npx vitest run web/src/pages/Drive.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Commit** `Web: plan and calibration controls when driving`.

### Task 12: Settings: class speeds, plans, margin, block condition

**Files:**
- Modify: `controller/web/src/pages/Settings.tsx`, i18n files
- Test: `controller/web/src/pages/Settings.test.tsx`

**Interfaces:**
- Consumes: `TrainConfig.classSpeeds`, `PlanConfig`, `Step`, `Condition` `block` kind, messages `savePlan`, `deletePlan`, `saveEngineSettings`.

**Security flag:** `none`

- Train form: four number fields (Fast, Normal, Slow, Crawl), 1–100, saved with the train.
- Plans section: one card per train with a plan, and "New plan" for a train without one; steps as rows (kind select, block select for driveTo, seconds for wait), add, remove, move up, move down; Repeat checkbox; Save (`savePlan`), Delete (`deletePlan`). Refusals show under the form as other forms do.
- General: safety margin in seconds (0–10, one decimal), saved as ms with `saveEngineSettings`.
- Signal rule editor: condition kind "Block" with a block select (from `state.layout.blocks`) and Reserved/Free.

- [ ] **Step 1: Write failing tests**: class speeds round-trip in `saveTrain`; building a plan of three steps and saving sends the exact `PlanConfig`; move up/down reorders; margin 2.5 sends 2500; a block condition is sent as `{ kind: 'block', blockId, state }`.
- [ ] **Step 2:** `npx vitest run web/src/pages/Settings.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Commit** `Web: class speeds, plans, safety margin and block rules in settings`.

### Task 13: Docs and final checks

**Files:**
- Modify: `controller/CLAUDE.md`, `README.md`, `docs/specs/2026-12-26-seinhuis-tms-part3-design.md` (Status line)

- [ ] **Step 1:** In `controller/CLAUDE.md`, after the "Lights and signals" paragraph, add:

```
Plans (part 3, [spec](../docs/specs/2026-12-26-seinhuis-tms-part3-design.md)): `server/src/engine/` holds the pure route finder (`graph.ts`) and leg schedule (`timing.ts`), the position events (`positions.ts`, timings now, sensors in part 4) and the `Engine`, which reaches hardware only through the controller's `EngineHost`. Tests use `FakeClock`. Positions are not saved: after a restart every train is placed again.
```

- [ ] **Step 2:** In `README.md`'s Seinhuis TMS section, add a bullet: `Plans: trains drive to blocks, wait and reverse on their own, with routes, block reservation and switch setting, positioned by times you measure once per train.`
- [ ] **Step 3:** Spec status line → `Status: built on branch tms-part3; hand check pending`.
- [ ] **Step 4:** `npm test && npx tsc -p server && npx tsc -p web && npm run build:web` → all pass; `git ls-files | grep -i lego` → nothing.
- [ ] **Step 5:** Hand check (user, at home): the three checks in the spec's "Hand checks".
- [ ] **Step 6: Commit** `Docs: part 3 plans`.
