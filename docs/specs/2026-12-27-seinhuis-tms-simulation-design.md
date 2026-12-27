# Seinhuis TMS test mode (simulation) — design

Status: built on branch tms-sim

## Goal
Try a track, its switches, signals and plans before building it, with no real hardware.

## Decisions (approved by the user)
- A separate test mode with its own data, not a device mixed into the real setup.
- Block times come from the drawing (an estimate) and by hand (normal calibration).
- A speed-up control.

## Starting
- `npm run simulate` (in `controller/`) starts the server with `SIMULATE=1`.
- In test mode the data folder is `<dataDir>/simulation` (created if missing). The real `config.json` and `layout.json` are never read or written.
- Only the Simulated driver is created and offered (`driverInfos(true)`); no Bluetooth advertiser, no Powered Up scan, no MQTT broker. `main.ts` loads the real drivers with `import()` only outside test mode. A test (`main.test.ts`) parses the files that main.ts's static imports reach, without running it, and checks that none is in `hardware/`, `drivers/aseries`, `drivers/poweredUp` or `drivers/mqtt` (apart from their pure, import-free `info.ts`) and that no Bluetooth, Powered Up, MQTT or aedes package is among them. Outside test mode the Simulated driver is not offered and a config naming it is refused as today ("unknown driver").
- The console prints `Test mode: no hardware is used` before the URLs.

## Simulated driver (`server/src/drivers/simulated/`)
- id `simulated`, roles train, switch and light, no fields, no actions, no statuses beyond the standard online one.
- Every configured device is online at once. `setSpeed`, `throwSwitch`, `setLight` resolve at once (after a microtask). `throwSwitch` then reports the new position through `onPosition`. `stopAll` resolves at once. It passes `driverContract`.
- Manual switches still use the normal "throw by hand, then Done" prompt.

## Clock and speed-up
- `ScaledClock` (`server/src/engine/scaledClock.ts`) wraps a base `Clock` and has `factor` (1, 2, 5 or 10) and `setFactor(f)`.
  - `now()` = scaled time: it advances `factor` times as fast as the base clock, continuously across factor changes (rebased at each change).
  - `setTimeout(fn, ms)` fires after `ms` of scaled time; a NaN or negative `ms` counts as 0. On `setFactor` every pending timer is rescheduled so it still fires at the same scaled time.
- In test mode the controller and engine get this clock; outside it, `systemClock` as today. Speeds sent to drivers are not scaled.

## Times from the drawing
- A `Timing` has an optional `estimated: true` for a time from the drawing; a measured time has none. The config takes it as an optional boolean and keeps it, so an older file loads as it is (no new config version).
- Pure function `estimateTimings(layout, classSpeeds, cellsPerSecond): Timing[]` (`server/src/engine/estimate.ts`), every time marked `estimated: true`. For every block it gives:
  - `block` for each way in → way out through the block,
  - `stop` for each way in → the nearest stop point it reaches facing on (one stop time per way in, as the `stop` key has no stop place),
  - `start` for each stop point → each way out ahead of it,
  with the same keys `schedule` looks up (see timing.ts). `ms = max(1, round(cells × 1000 / (cellsPerSecond × speed / 100)))`, where `cells` is the number of cells along that path inside the block (a stop or start counts the stop point's cell as half) and `speed` is the block's class speed for that train.
- Command `estimateTimings {trainId, cellsPerSecond}` (PIN, test mode only, else refused with "only in test mode"; cellsPerSecond 0.1–20): estimates with the given cellsPerSecond and the train's current class speeds, replaces all of the train's earlier estimated times with them, keeps every measured time and adds no estimate for its key. Afterwards `timingsStale` is true only if it was true and the train still has measured times. Saves, broadcasts.
- A calibrated time for a key replaces an estimated one and has no `estimated`. Calibrate by hand at 1×: the Passing presses are timed on the sped-up clock, so presses at 10× give times 10 times too long, and the train then runs 10 times too slowly for them.

## State and messages
- `State.simulation: { speedUp: 1 | 2 | 5 | 10 } | null` (null outside test mode).
- `setSpeedUp {factor}` (PIN, test mode only; factor must be 1, 2, 5 or 10).

## Web page
- In test mode a banner on every page: "Test mode: no hardware is used", with buttons 1×, 2×, 5×, 10× (the current one pressed).
- Settings, per train, in test mode only: a "Cells per second at 100%" number field (default 2, remembered in the browser) and an "Estimate times from the drawing" button; refusals show under it. The form is there for every train, also one whose device fits no driver of the page (the estimate needs no device). Where nothing can be estimated the button is off with the reason under it: "Draw blocks first: times are estimated per block." for a drawing without blocks, "Save the class speeds first." while they have unsaved edits. Once the train in the state has the times the latest estimate gives, the form says how many estimated times that is, e.g. "12 times estimated" ("No times estimated" for none). The page works out those times itself, with `estimateTimings` and `withEstimate` from `estimate.ts` as the server does, so another change coming in first (such as another train's estimate) shows no earlier count. The line goes when the cells per second, the class speeds (also unsaved ones) or the drawing change.
- An estimate does not reset the train's form: the form starts again only when the train changes in other ways than its times. While the form has unsaved class speeds the estimate button is disabled, with "Save the class speeds first." under it, since the estimate uses the saved ones.
- English and Dutch texts.

## Not tested by the simulation
Real distances, train length, whether a train fits a block, radio range and lost packets.

The engine also does not detect two plans that wait for each other, in test mode or with real hardware. A browser test found such a case: each train waits for the block the other one stands in.
