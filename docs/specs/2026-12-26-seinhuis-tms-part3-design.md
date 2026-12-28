# Seinhuis TMS part 3: plan runner on timings

Date: 2026-12-26
Status: built on branch tms-part3; hand check pending
Builds on: [main spec](2026-12-25-seinhuis-tms-design.md) (part 3 summary), [part 2](2026-12-25-seinhuis-tms-part2-design.md) (layout), [drivers](2026-12-26-seinhuis-tms-drivers-design.md), [lights](2026-12-26-seinhuis-tms-lights-design.md).

Trains drive plans on the drawn layout: the server finds routes, reserves blocks, throws
switches and positions trains on measured timings. Sensors (part 4) later replace the
timings without changing plans or layouts.

## Scope

- Placing a train on the drawing (block and direction).
- Class speeds per train, ramping on block entry.
- Calibration: measured times per train, per block, per way in and way out.
- Route finding, block reservation, switch setting, release after time plus margin.
- Plans per train: drive to block, wait, reverse; repeat; start, pause, stop.
- A signal rule condition on block reservation.
- Drive page: placing, plan controls, calibration, reservations and trains in the drawing.
- Settings: class speeds, plans, safety margin.

## Non-goals

- Real safety: timings drift as batteries run down, so a block can be released early.
  The margin and the emergency stop are the only protection until part 4.
- Deadlock resolution: two trains can each wait for the block the other stands in. The
  page shows what each waits for; the user resolves it (stop a plan, move a train).
- Exact stopping: braking starts half the ramp time before the measured stop point, so
  the train stops roughly there.
  (Changed 28 December 2026: that stopped 180 ms of driving short, and in a loop the error
  added up. Braking now starts 320 ms before the measured time and ends 180 ms after it.)
- Checking placements: the engine believes where the user placed a train.
- Positions surviving a restart: after a restart every train must be placed again.
- Routes turning around by themselves, choosing among plans, clock-time timetables.
- Driving over track that belongs to no block: such a route is refused.

## Terms

- **Port**: a cell and a point on its edge, `{x, y, point}`, written as the key `"x,y,point"`.
- **Way in / way out** of a block: the port where a route enters a block's cell (the
  entry point) or leaves it (the exit point).
- **Place**: where a train stands and which way it faces: `{ blockId, x, y, toward }`,
  the cell it stands on and the point it will leave that cell through. Placing by tapping
  uses a stop point of the block, so `x, y, toward` are that stop point's.
- **Leg**: the run from one place to the stop point of another block, along one route.

## Architecture

New folder `server/src/engine/`:

- `graph.ts` (pure): walks the track from cell to cell using `paths()` and `neighbour()`
  from `layout/geometry.ts`. `findRoute(layout, from: Place, toBlockId, switches)` returns
  the shortest route (fewest cells; ties broken by the first found in point order) as a
  list of `{ blockId, wayIn, wayOut }` steps, the switch positions it needs
  (`{ switchId | cell, position }`), and the target stop point. Routes never turn
  around. Motorised switches may be set either way; a manual switch's recorded position
  is used if known, otherwise both ways are tried and the needed position is reported.
  A route ends at the first cell of the target block, along the way, that has a stop
  point whose `toward` is the point the route leaves that cell through. A route to the
  train's own block must leave the block first (round a loop). No route, a cell in no block,
  or a target without a matching stop point gives an error naming why.
- `timing.ts` (pure): from a route, the train's timings and its class speeds, builds the
  schedule of a leg: for each block the time it is entered, the time it is left, and the
  time braking starts at the target. Missing timings give an error naming the block.
- `positions.ts`: the `PositionSource` interface (`follow(trainId, schedule, events)`,
  `cancel(trainId)`), the `PositionEvents` it calls (`entered(trainId, blockId, index)`,
  `left(trainId, blockId, index)`, `brake(trainId)`, `atStop(trainId)`; `index` is the
  block's place in the schedule), and `TimingSource`, which emits those events from a
  schedule with an injected clock (`setTimeout`-like). Part 4 adds a sensor source behind
  the same interface.
- `engine.ts`: owns places, reservations, plans and calibration runs. It uses the
  controller only through a small interface (`EngineHost`): `drive`, `throwSwitch`,
  `setManualSwitch`, `saveTimings`, the current config and layout, switch positions, and
  change and report callbacks. It never touches drivers.

The controller creates the engine, forwards the new protocol commands to it, adds the
engine's part to `State`, and gives the engine's reservations to the lights `World`.

## Speeds

- Each train config gets `classSpeeds: { fast, normal, slow, crawl }`, percent 1–100,
  defaults 80, 60, 40, 25. A negative direction comes from the train's own `reverse`
  setting, as with the slider.
- On entering a block (by the schedule) the train ramps from its speed to the block's
  class speed over 1000 ms in steps of 200 ms. Departing ramps up the same way; braking
  ramps down to 0 the same way.
- Direction: placing a train means its forward faces the place's `toward`. Each `reverse` step flips the train's direction (`backwards`), and the engine sends negative speeds while it is backwards. The controller passes that signed speed through unchanged; the A Series driver applies the train's own `reverse` setting.
- Class speeds only apply in plans and calibration. While a train runs a plan or a
  calibration its slider is locked: `setSpeed` for it is refused ("<train> runs a plan").
- Each train has at most one engine speed queued behind the one in flight; a newer one
  replaces it. After an emergency stop, nothing but 0 is sent. A command the driver
  rejects as "cancelled" is not reported.

## Timings and calibration

- Stored per train in config: `timings: Array<{ blockId, kind, from, to, ms }>`, ports as
  keys:
  - `block`: from way in to way out.
  - `stop`: from way in to the stop point reached in that direction (`to` is null).
  - `start`: from a stop point (`from` is its place key `x,y,toward`) to way out.
- Leaving the start block uses its `start` time. Without one, and when the train arrived
  there by a plan, it uses block time minus stop time of the way it came in.
- `timingsStale: boolean` per train: set when its class speeds change; shown as
  "recalibrate". Old timings stay usable.
- Calibration (Drive page, per placed train, no plan running):
  1. Calibrate: the train ramps up to the class speed of its block and drives, following
     the switches as they are now. The engine predicts the next block from the graph.
  2. "Passing": the train has just entered the next block. Records the time of the block
     it left (a `start` time for the starting block, a `block` time for later ones) and
     makes the next block current; the train ramps to that block's speed.
  3. "At stop point": records the stop time for the current block and way in.
  4. Stop: brakes. The train is no longer placed.
  A track end or a cell in no block ahead ends the run with a message; the train brakes.
  Calibration never drives toward a block another train has reserved. Calibrate is refused
  with "<block> is reserved by <train>" when the predicted next block is, and nothing is
  sent. At "Passing", when the block after the one just entered is reserved by another
  train, the train stops at once (speed 0 first) and the run ends with that message,
  saving what was measured. Unlike the other endings the train stays placed, in the
  cell where it entered that block and facing on, and keeps holding it.
  Measured times are saved in one go when the run ends by Stop, by such a message or by a
  failed speed command. Saving replaces older entries with the same key. `timingsStale` is
  cleared when a calibration run saves at least one entry.

## Routes, reservations and switches

- Before a leg departs, every block of the route is reserved for the train and every
  switch is set. The train's own current block counts as reserved by it.
- A block reserved by another train: the leg waits; the train shows "waiting for <block>
  (<train>)". It is retried whenever reservations change.
- Motorised switches are thrown one after another before departure; a failed throw
  ends the plan with the error.
- A manual switch whose recorded position is unknown or differs: the leg waits and the
  train shows "Throw the marked switch to {position} by hand" with a Done button, which records that
  position (as `setManualSwitch`) and retries. Recording that position another way (by
  tapping the switch) does the same: the prompt goes and the leg goes on.
- While reserved, a switch on the route cannot be thrown or a manual switch recorded
  differently: refused with "<switch> is on the route of <train>". Throwing or recording it
  to the position the route needs is accepted (`Engine.neededPosition(x, y)` gives that
  position and the train). When a held switch is already known to be in that position, the
  throw or record does nothing and succeeds: nothing goes to the driver, and its position
  does not become unknown for the while a throw takes.
- A calibrating train locks the switches on its path in the same way: those ahead of it,
  up to the next block, and those behind it until their block is released. It needs them
  in the position they had (as it follows them); one of unknown position cannot be thrown.
- A placed train that does not move (no leg under way, not calibrating) locks the switch
  or manual switch it stands on, in the position it has. One of unknown position is not
  locked: any throw is accepted, and the position thrown is then locked. A refusal for such
  a switch reads "<x>, <y> is under <train>" (cell counted from 1; route-held switches keep "is on the route
  of"). Its own leg may still throw it before departing. Another train's leg that
  needs it waits ("waiting for <switch> (<train>)"); it is free once the train departs or
  is unplaced (also by an emergency stop of a moving train).
- A calibrating train also holds the block it is heading into: another train's leg waits
  for it as for a reserved block, and placing a train there is refused as for one. A leg waits too before throwing a switch that a
  calibrating train holds ("waiting for <switch> (<train>)").
- Waiting for each other: a waiting leg waits for every train that holds a block of its
  route (its text names the first such block), or for every train holding the switch it
  waits at. A block kept only by its holder's release margin does not count: that ends by
  itself. Each time a train starts or keeps waiting, the engine works these waits out
  afresh. Trains whose waits lead back to each other form a stuck group: a strongly
  connected part of the wait graph with two or more trains (Tarjan, linear, no cap), so
  circles that share trains are one group. Every train in a group shows "<names> are
  waiting for each other" (for example "Green train, Red train and Blue train are waiting
  for each other") instead of its "waiting for …" text. The names start with the train
  whose wait formed or changed the group, then the others in config order; the order stays
  while the group's set of trains stays. Each group is reported once (`host.report`, so it
  reaches the error list), and again only when its set of trains changes. Nothing else happens: no train moves, no plan stops, and
  the legs keep retrying, so stopping a plan, unplacing or moving a train clears it. A train
  that waits on a group without being in it keeps its own text. A calibrating train never
  waits, so a chain ends there.
- Release: a block the train has left is released at the time it was left plus the
  safety margin (`config.engine.marginMs`, default 2000, 0–10000). The target block
  stays reserved while the train stands there.

## Plans

- Config: `plans: Array<{ trainId, steps: Step[], repeat: boolean }>`, at most one per
  train. `Step` is `{ kind: 'driveTo', blockId }`, `{ kind: 'wait', seconds }` (1–3600),
  or `{ kind: 'reverse' }`.
- Start (train placed, not calibrating): runs the steps from the first; with `repeat`
  it starts again after the last, otherwise it ends.
- `driveTo`: finds the route from the train's place, reserves, sets switches, departs,
  and ends at the target's stop point. A route error ends the plan with that error.
- `reverse`: the train stands; its place becomes the same cell facing the other end of
  its path through that cell. Driving on from there, the time to leave the block is the
  stop time of the way it came in (the same stretch, driven backwards), unless a `start`
  time for the new place exists. A train placed by hand and then reversed needs one.
  If the cell has no other end to face, the step fails: the plan ends with "cannot turn
  round at <x>, <y>" (counted from 1), and the train keeps its place and direction.
- Pause: the current step finishes (a drive ends at its stop point, a wait runs out),
  then the plan holds. Resume continues with the next step.
- Stop: brakes now; the plan ends; a train that was moving is no longer placed and its
  reservations are released. A standing train keeps its place.
- Emergency stop: every plan and calibration stops as with Stop. A calibration run ended
  this way (or with `stopPlan`) saves nothing.
- A train deleted, or a block on a reserved route changed by a layout save, stops its
  plan. A layout save that removes a placed train's block, or its cell from that block, unplaces it (with a message).
  A planned train that keeps its place is reported as "plan stopped by a layout change".
- A layout save that drops a block (by id) that a plan's `driveTo` step or a signal's block
  condition uses is refused with "block <name> is used by <users>", e.g. "block Main is
  used by plan Red, signal S1" (plans by their train's name, each user once; the name is
  the block's in the current layout; an empty name reads "(unnamed)"). Nothing is saved and the engine is not told. Renaming
  a block keeps its id and is accepted. The refusal shows as the page's error alert, and
  the editor keeps the draft.

## Signals

New condition kind for signal rules: `{ kind: 'block', blockId, state: 'reserved' |
'free' }`. `World` gains `reserved: Record<blockId, trainId>`. Config checks the block id
against the layout on save, as other references are checked.

## State and protocol

`State.engine`:
`{ trains: Record<trainId, { place: Place | null, at: blockId | null, run: 'idle' | 'plan' | 'paused' |
'calibrating', step: number | null, waiting: string | null, manualSwitch: {x, y,
position} | null, backwards: boolean }>, reserved: Record<blockId, trainId> }`.
`at` is the block the train is in (null when unplaced); while a train moves it differs from
the block of `place`.

Commands (PIN required): `placeTrain {trainId, blockId, x, y, toward}` (must be a stop point of the block), `unplaceTrain
{trainId}`, `startPlan {trainId}`, `pausePlan {trainId}`, `resumePlan {trainId}`, `stopPlan {trainId}`,
`savePlan {plan}`, `deletePlan {trainId}`, `calibrate {trainId, mark: 'start' |
'passing' | 'atStop' | 'stop'}`, `saveEngineSettings {marginMs}`,
`confirmManualSwitch {trainId}`. Class speeds are saved with `saveTrain`.

## Config version 4

Adds `plans: []`, `engine: { marginMs: 2000 }`, and per train `classSpeeds` (defaults)
, `timings: []`, `timingsStale: false`. A version 3 file is converted on load and the
original kept as `config.v3.json.bak`, as earlier conversions do.

## Pages

- **Drive, drawing**: reserved blocks shaded in their train's colour (one colour per
  train, from a fixed list), each placed train as a marker with an arrow at its place or
  last passed block. A "Place" button per train, then tapping a stop point places it.
- **Drive, per train**: plan controls (Start, Pause/Resume, Stop), the current step,
  the waiting reason, the manual-switch prompt with Done (the cell is also marked in the
  drawing), Calibrate with Passing, At
  stop point and Stop, and "recalibrate" when stale.
- **Settings, trains**: class speeds (four numbers).
- **Settings, plans**: per train a list of steps (add, remove, move up/down), repeat,
  save, delete.
- **Settings, general**: safety margin in seconds.
- All new text in `en.json` and `nl.json`.

## Errors

Refusals come back as `error` replies, as now: no route, cell in no block, no stop
point for that direction, missing timing ("calibrate <block>"), train not placed,
slider locked, switch on a route. Driver failures during a plan stop that plan and are
reported.

## Testing

- `graph.ts`: loops, switches both ways, manual switch known/unknown, a cell in no
  block, no matching stop point, a track end, no turning around, crossings.
- `timing.ts`: schedule times, missing timings, after a reverse.
- Engine with a fake clock, fake controller interface and the timing source: reserve,
  wait for another train, release after margin, switches thrown before departure,
  manual switch prompt, pause, stop, emergency stop, repeat, layout save, delete.
- Calibration sequence records the right entries.
- Config v3 to v4 conversion; validation of plans and timings.
- Web: placing, plan controls, calibration buttons, plan editor, class speeds, margin.
- Tests never touch Bluetooth.

## Hand checks

- Calibrate one train over a loop, run a two-block plan, check where it stops.
- Two trains on one loop: the second waits, then follows after the margin.
- A reverse step on a line with a buffer.
