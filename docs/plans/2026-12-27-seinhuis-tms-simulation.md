# Seinhuis TMS Test Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A test mode that runs the whole TMS on simulated hardware, with estimated or hand-measured times and a speed-up.
**Architecture:** A Simulated driver behind the existing driver contract; a ScaledClock handed to controller and engine; a pure time estimator; a SIMULATE startup flag that swaps the data folder and drivers; web banner and Settings controls.
**Tech Stack:** Node 24 (.ts run directly), ws, Vite 8 + React 19, Vitest.
**Spec:** docs/specs/2026-12-27-seinhuis-tms-simulation-design.md
**Assumptions:** Assumes the engine reaches time only through the `Clock` it is given — will NOT speed up any timer that calls global setTimeout directly (Task 4 checks this).

## Global Constraints
- Everything in English except the UI, which is localized in English (source) and Dutch (web i18n files).
- No "LEGO" in file names.
- Tests never touch real Bluetooth; never run `npm start` or `dev:server`.
- Every command except `auth` and `stopAll` needs the PIN.
- Exact values: speed-up factors 1, 2, 5, 10; cellsPerSecond default 2, range 0.1–20; data folder `<dataDir>/simulation`; env flag `SIMULATE=1`; script `npm run simulate`; banner text "Test mode: no hardware is used".

## Review Focus
- Changing speed-up during a running leg: reservations release and trains arrive at the same scaled times, no timer lost or fired twice.
- stopAll in test mode: everything stops at once, same as with real drivers.
- A real config dir is never opened in test mode (data folder check).
- estimateTimings keys match what `schedule` and calibration look up, so a plan runs right after estimating.
- A layout with switches inside a block: estimated paths follow every switch position.

---

### Task 1: ScaledClock

**Files:** Create `controller/server/src/engine/scaledClock.ts`; Test `controller/server/src/engine/scaledClock.test.ts`

**Interfaces:**
- Consumes: `Clock`, `FakeClock` from `engine/positions.ts`.
- Produces: `class ScaledClock implements Clock { constructor(base: Clock, factor?: SpeedUp); readonly factor: SpeedUp; setFactor(f: SpeedUp): void }`, `type SpeedUp = 1 | 2 | 5 | 10`, `const SPEED_UPS: readonly SpeedUp[] = [1, 2, 5, 10]`.

**Security flag:** none

- [x] **Step 1: Tests** (over a FakeClock base): at factor 5, `now()` advances 500 per 100 base ms; a 1000 ms timer fires after 200 base ms; changing 1→10 halfway through a 1000 ms timer (after 500 base ms) fires it 50 base ms later; 10→1 likewise; `now()` is continuous across a change; clearTimeout before and after a change cancels; two timers keep their order; a timer set inside a firing timer works.
- [x] **Step 2:** run `npx vitest run server/src/engine/scaledClock.test.ts` → FAIL.
- [x] **Step 3:** implement (rebase `now` at each change; keep own timer list with scaled due times and reschedule base timers on change).
- [x] **Step 4:** same command → PASS; `npx tsc -p server`.
- [x] **Step 5: Commit** `Engine: a clock that can run faster`.

### Task 2: Simulated driver

**Files:** Create `controller/server/src/drivers/simulated/info.ts`, `driver.ts`, `driver.test.ts`; Modify `controller/server/src/drivers/index.ts`

**Interfaces:**
- Produces: `SIMULATED_INFO: DriverInfo` (id `simulated`); `class SimulatedDriver implements Driver`; in index.ts `function driverInfos(simulate: boolean): readonly DriverInfo[]` (true → `[SIMULATED_INFO]`, false → today's list). `DRIVER_INFOS` stays as today's list.

**Security flag:** none

- [x] **Step 1: Tests:** `driverContract('simulated', …)` passes; devices are online right after start; `throwSwitch` resolves and then reports the position via `onPosition`; setSpeed/setLight resolve; `driverInfos(true)` is only Simulated, `driverInfos(false)` has no Simulated.
- [x] **Step 2:** `npx vitest run server/src/drivers/simulated` → FAIL.
- [x] **Step 3:** implement; `onChange` after configure so statuses refresh.
- [x] **Step 4:** → PASS; also `npx vitest run server/src/drivers` and `npx tsc -p server`.
- [x] **Step 5: Commit** `Drivers: a simulated driver for test mode`.

### Task 3: Time estimate from the drawing

**Files:** Create `controller/server/src/engine/estimate.ts`, `estimate.test.ts`

**Interfaces:**
- Consumes: graph.ts (ports, places, `placeKey`, `portKey`, walking cells), timing.ts `schedule`, `Timing`, `ClassSpeeds`.
- Produces: `estimateTimings(layout: Layout, speeds: ClassSpeeds, cellsPerSecond: number): Timing[]` (pure; no runtime imports but graph/timing, the web may load it).

**Security flag:** none

- [x] **Step 1: Tests:** on the oval and siding layouts used by engine tests: every timing key appears once, and `schedule` for every route between stop points finds all its times (no "calibrate …"); a block of 4 cells at speed 50 with cellsPerSecond 2 gives `block` 4000 ms; a stop point's cell counts half; a switch inside a block gives one `block` entry per switch position; ms ≥ 1 and whole.
- [x] **Step 2:** `npx vitest run server/src/engine/estimate.test.ts` → FAIL.
- [x] **Step 3:** implement with the graph's own walking rules (do not copy switch logic if graph.ts exports a walker; if it doesn't, export one from graph.ts without changing its behaviour).
- [x] **Step 4:** → PASS; `npx vitest run server/src/engine` and `npx tsc -p server`.
- [x] **Step 5: Commit** `Engine: estimate block times from the drawing`.

### Task 4: Test mode wiring (server)

**Files:** Modify `controller/server/src/startup.ts`, `main.ts`, `controller.ts`, `protocol.ts`, `config.ts` (only if driver infos are passed), `controller/package.json`; Tests in `startup.test.ts`, `controller.test.ts`, `protocol.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: `simulateMode(env): boolean` (`SIMULATE === '1'`), `simulationDir(dataDir): string`; controller deps `simulation?: { clock: ScaledClock }`; `State.simulation: { speedUp: SpeedUp } | null`; messages `setSpeedUp {factor}` and `estimateTimings {trainId, cellsPerSecond}`; script `"simulate": "SIMULATE=1 node server/src/main.ts"`.

**Security flag:** security (new commands: PIN and input checks)

- [x] **Step 1: Tests:** both new messages need the PIN and validate input (unknown train, factor not in SPEED_UPS, cellsPerSecond out of 0.1–20, non-numbers); both refused with "only in test mode" outside it; `setSpeedUp` changes `State.simulation.speedUp` and a running leg arrives sooner (FakeClock base); `estimateTimings` keeps existing times, adds missing ones, clears `timingsStale` only when nothing is missing ("missing" means a key `estimateTimings` produces that the train has no time for; turn-round departures that no time can cover do not count), then `startPlan` runs; cellsPerSecond is checked to be in 0.1–20 before `estimateTimings` is called; `State.simulation` is null outside test mode; `simulateMode`/`simulationDir`. A config naming the `simulated` driver is refused ("unknown driver") when loaded with `driverInfos(false)`, and a real driver is refused with `driverInfos(true)`.
- [x] **Step 2:** run those test files → FAIL.
- [x] **Step 3:** implement; main.ts in test mode: data dir = `simulationDir(dataDir(env))`, drivers `[new SimulatedDriver()]`, infos `driverInfos(true)`, a `ScaledClock(systemClock)` passed to the controller, no MQTT/advertiser created, and the console line. Grep the engine and controller for a global `setTimeout`/`Date.now`/`performance.now` on the engine's time path and route it through the clock.
- [x] **Step 4:** → PASS; `npm test && npx tsc -p server && npx tsc -p web` (shared contract: State).
- [x] **Step 5: Commit** `Server: test mode with simulated hardware and speed-up`.

### Task 5: Web: banner and estimate controls

**Files:** Modify `controller/web/src/App.tsx` (or the layout component holding the page header), `web/src/pages/Settings.tsx`, i18n `en.json`/`nl.json`; Tests alongside.

**Interfaces:**
- Consumes: `State.simulation`, messages `setSpeedUp`, `estimateTimings`.
- Produces: nothing.

**Security flag:** none

- [x] **Step 1: Tests:** banner only when `state.simulation` is set, shows "Test mode: no hardware is used", four buttons with the current one `aria-pressed`, a click sends `setSpeedUp`; Settings shows the cells-per-second field and Estimate button per train only in test mode, default 2, remembered in localStorage, sends `estimateTimings`, a refusal shows under it; Dutch texts exist.
- [x] **Step 2:** `npx vitest run web/src` → FAIL.
- [x] **Step 3:** implement, matching the existing styles.
- [x] **Step 4:** → PASS; `npx tsc -p web` and `npm run build:web`.
- [x] **Step 5: Commit** `Web: test mode banner, speed-up and time estimate`.

### Task 6: Docs and final checks

**Files:** Modify `controller/CLAUDE.md`, `README.md`, spec status line.

- [x] **Step 1:** controller/CLAUDE.md: a "Test mode" paragraph (how to start, data folder, what is simulated, that Claude may run `npm run simulate` because it uses no Bluetooth). README: a bullet `Test mode: try a track, its switches, signals and plans on simulated hardware before you build it (npm run simulate).`
- [x] **Step 2:** spec status → `Status: built on branch tms-sim`.
- [x] **Step 3:** `npm test && npx tsc -p server && npx tsc -p web && npm run build:web` → all pass; `git ls-files | grep -i lego` → nothing.
- [x] **Step 4: Commit** `Docs: test mode`.
- [x] **Step 5:** Browser check by the controller session in test mode (draw a small layout, estimate times, run a plan with two trains at 10×).
