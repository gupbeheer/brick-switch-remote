# Seinhuis TMS part 4: sensors

Status: built on branch tms-sensors

Part 4 of [Seinhuis TMS](2026-12-25-seinhuis-tms-design.md). Trackside sensors tell the server
when a train passes a point on the track. They correct the timings of part 3
([spec](2026-12-26-seinhuis-tms-part3-design.md)); they do not replace them.

## Scope

- A new driver role `sensor`. The `mqtt` driver gets it (ESP32 boards with hall sensors or
  light gates); the Simulated driver gets it for test mode.
- Sensors are drawn on track cells in the track editor, like lamps and signals.
- While a train drives a leg, every sensor on its route has a predicted pass time. A hit
  close to it moves the rest of the leg's events by the difference ("anchoring").
- A sensor that should have seen a train and did not stops that train ("lost").
- A hit that no train explains stops every train (emergency stop).
- Two hits of one leg are compared with the timings. When they differ by more than 15%, the
  server offers new times; the user accepts or dismisses them.
- In test mode, simulated sensors fire at the times a train with a set speed error would
  pass them, and a sensor can be marked as broken to try the "lost" case.

## Non-goals

- Sensors that tell which train passed (RFID, colour). Which train it is follows from the
  reservations, as the main spec says.
- Occupancy detection (current sensing, a block that reports "occupied" while a train stands
  in it). A sensor only reports a pass.
- Firmware for the ESP32. This spec fixes only the MQTT topics and payloads.
- Braking on a sensor. Braking and stopping stay timed, counted from the last anchor.
- Sensors on switch, crossing or buffer cells. Only plain track cells (straight, curve)
  that belong to a block can carry one.
- More than one sensor on one cell.
- Correcting hand-driven trains (speed slider, no plan) or calibration runs. Their hits are
  ignored (see "Whose hit is it").

## Terms

- **Hit**: one report from a sensor that a train passed. A hall sensor sends one when a
  magnet passes, a light gate when its beam is broken.
- **Pass time**: when the schedule predicts the front of the train at the sensor's cell.
- **Anchor**: a hit accepted for a leg. The leg's remaining events move by
  `hit time − pass time`.
- **Window**: how far from its pass time a hit is still accepted for a train.
- **Lost**: a train whose sensor did not see it in time. It is stopped, and where it stands
  is not known.

## Config and layout

**Config version 5.** It adds `sensors: SensorConfig[]`, next to `switches` and `lights`:

```ts
interface SensorConfig { id: string; name: string; deviceId: string; settings: Settings }
```

A version 4 file is converted once to version 5 with `sensors: []` and backed up as
`config.v4.json.bak`. As before, this copy never overwrites an earlier one.

Sensor fields for every driver with the role, in addition to that driver's own fields:
- `debounceMs`: a number from 200 to 10000, in steps of 100, unit ms, default 2000. Hits
  from the same sensor closer together than this count as one.

**Layout.** It gains `sensors: { x: number; y: number; sensorId: string }[]`. Without the
key, the list is empty. On a save, a sensor is refused in these cases:
- Its cell has no track, is not plain track, or is not in a block: "sensor <name> at x, y is
  not on plain track in a block".
- Two cells use the same sensor, or one cell has two: "sensor <name> is drawn twice" or
  "x, y has two sensors". In messages, x and y are counted from 1.
- The sensor is not in the config: "sensor <id> is not in Settings".

The rule from part 3 that a save may not drop blocks used by plans stays.

A save while a leg moves works out that leg's passes again from the same route and schedule.
Passes already anchored (or skipped) stay done. A pending pass whose sensor is gone or moved
is dropped. A pass that is new, or moved, is added only when its time is still to come. The
window timer is set again, and the host is told the new list (`legPassesChanged`), so test
mode drops the removed sensors and fires the new ones, without firing one twice. A train that
waits at its stop for a pass that is dropped arrives.

## Drivers

`Role` gains `'sensor'`. `DriverInfo` gains `sensorFields: Field[]`, which is empty when the
driver lacks the role.

`Driver` gains these, only for drivers with the role:
- `configureSensors(sensors: SensorConfig[]): void`
- the callback `onSensor(sensorId: string): void`, given at construction in the same way as
  `onPosition`.

A driver reports hits as they arrive. It does no debouncing; the controller does that.

**mqtt**
- Roles: switch, sensor.
- Sensor field: `index`, a number from 0 to 31, step 1, default 0.
- `check` refuses two sensors on the same board with the same index: "board b1 sensor 3 is
  used twice".
- New topic `seinhuis/<board>/sensor/<n>/hit`, payload `hit`, sent by the board, QoS 0,
  not retained. A board may also publish to this topic.
- Other payloads are ignored. A board can send `hit` when the beam breaks and nothing when
  it is restored.
- A hit for an index with no configured sensor is ignored.
- A hit from an offline board cannot happen: the board must be logged in to publish.

**simulated**: roles train, switch, light, sensor. Sensor field: `broken` (boolean, default
false, `tuning`). The driver fires hits only on demand from the simulation (see "Test mode").

## Whose hit is it

The controller passes each hit to `Engine.sensorHit(sensorId, at)`. Before that, it drops
any hit closer than `debounceMs` to the last hit it passed on for that sensor.

The engine looks for an expected train: one whose current leg is moving, whose remaining
route passes the sensor's cell, which has not anchored that sensor yet in this leg, and whose
pass time for it lies within the window. When several trains match, the one whose pass time
is closest wins. The window around a pass time `p` is `|hit − p| ≤ max(1500 ms, 25% of
(p − last anchor))`. Before the first anchor, the leg's departure counts as the last anchor.

If no train is expected, the hit is ignored in these cases:
- A train calibrates, or a train moves without a plan (speed is not 0 and it has no leg or
  calibration). Their positions are not known well enough to judge.
- The sensor is in a block where a train stands, or in a block whose pass is less than
  `debounceMs` ago. That covers a long train, or a second magnet passing a hall sensor. A train
  that drives off still counts as standing in its start block until it has left it and the
  safety margin has passed.

A hit ignored for either reason is shown on the sensor's mark (it flashes) but not reported.
Any other unexpected hit is an emergency stop, the same as the button: "Sensor <name> saw a
train no plan expects. Every train is stopped."

## Anchoring

`PositionSource` gains `shift(trainId: string, deltaMs: number): void`. It moves every event
of the train that has not fired yet by `deltaMs`; an event that becomes due in the past fires
at once, in order.

On an accepted hit for leg L with pass time p at time t:
- `shift(train, t − p)`.
- Record `{sensorId, at: t}` as the leg's last anchor.
- Pass times still to come are counted from the shifted schedule.

`TimingSource` implements `shift` by cancelling and re-setting the pending timers. The
ScaledClock of test mode needs nothing new.

Pass time of a sensor: the leg's schedule entry for the block that holds the sensor cell
gives `enterAt` and the time spent in the block (`leaveAt − enterAt`, or `stopAt − enterAt`
for the target). The time to the sensor is that span times the sensor's share of the
route's path through the block: cells from the way in up to the middle of the sensor cell,
divided by the cells in that path. Diagonal and straight cells count the same, as in
`estimate.ts`. A stop point in the block counts as in `estimate.ts`. This lives in a new pure
module `engine/sensors.ts`.

## Lost trains

When a window closes (`p + window` is past) and the sensor has not anchored for an expected
train:
- That train is sent speed 0 at once, through the same path as a stopped leg.
- Its leg ends as `lost`. The train is unplaced. Every block it held and had not yet released
  stays held, as "<train> (lost)".
- Its plan pauses at the current step, and its card shows "<train> did not pass sensor
  <name>". This is reported once, through the host's report path.
- Other trains go on. A train that waits for a block the lost train holds shows the usual
  "waiting for <block> (<train>)".
- For the length of the window that just closed (at least 1500 ms) after the loss, a hit on
  a sensor in a block the lost train holds is taken as that train coasting on: the mark
  flashes, with no report and no emergency stop. After that, such a hit is an emergency stop
  as usual.

A train can reach its stop point by the schedule while a pass is still pending, for example
for a sensor just before the stop point whose window is still open. It is then sent speed 0
(no ramp step follows), but it does not arrive yet: it holds every block of its leg, the
release margins of blocks behind it wait, and it is not placed at the stop. A hit for that
pass completes the arrival as usual: the train is placed and the waiting margins go on. If
the window closes first, the train is lost as above.
Only passes before the stop point count here. A sensor on or after the stop point is not
checked for a miss: the train arrives as usual, and a hit there afterwards is ignored, because
the train stands in that block. While the train waits like this, a hit on any sensor in its
target block (for example one on the stop cell) that is not one of its pending passes also
completes the arrival: the train is where it should be, and the pass still pending is dropped.
So one bad sensor before the stop does not stop every train.

From there the user can:
- **Place** the train, which now has to be on one of the blocks it still holds. The
  other blocks are released, and Resume runs the current step again from the new place.
  If it was placed in the target block of the current drive step, that step counts as done
  and Resume goes on with the next one.
- **Remove** the train: it asks "Release the blocks of <train>? Make sure it is off the
  track." first. Then the blocks are released and the plan ends.
- **Stop** the plan: the plan ends, but the blocks stay held until Place or Remove.

Deleting the train in Settings is deliberate too: it releases the lost train's blocks, as
Remove does. A layout save drops a lost train's hold on blocks that are no longer drawn.

## Timing check

When a leg anchors two sensors in a row, A and then B:
- `measured` = the time between the two hits.
- `predicted` = the time between their pass times in the schedule before any shift.

If `|measured − predicted| > 0.15 × predicted` (so exactly 0.85 or 1.15 is not enough), the server keeps one suggestion per train, held in
memory and not saved: `{ trainId, ratio, blockIds }`. `blockIds` are the blocks from A's
block up to B's block, and the suggestion only covers their `block` timings (all of them,
whatever the direction). A newer suggestion for the same train replaces the older one.

The train's card shows: "<train> ran <n>% slower|faster than its times between <A> and
<B>". It has two buttons:
- **Adjust times** multiplies the `ms` of those timings by `ratio` (rounded, at least 1),
  removes `estimated`, and saves.
- **Dismiss**.

A layout save, calibrating the train, or "Estimate times" for it drops its suggestion.

## Test mode

- Settings, per train in test mode: "Speed error in test mode (%)", from −50 to 50 in steps
  of 5, default 0, where positive means slower. It reads "Runs <n>% slower than its times",
  "Runs <n>% faster than its times" or "Runs on its times". It is kept in memory, and the
  state shows it.
- The error is kept as a factor, `1 + error/100`: the train's true speed. When a suggestion
  is accepted, the factor is divided by its ratio, so the train runs that much closer to its
  new times, and the state shows the error left, rounded to a whole percent. Setting a speed
  error sets the factor afresh.
- When a leg departs, the simulation works out every sensor's true pass time:
  `pass time × factor`, counted from departure, at the current speed-up. It fires
  `onSensor` at those times, but not for a sensor marked `broken`.
- The train's own events still come from the timings, so the anchors visibly pull them to
  the true times. A broken sensor gives a lost train.
- The banner gains nothing new. The sensor marks flash on a hit, as on real hardware.

## State and protocol

`State` gains these fields:
- `sensorHits: Record<sensorId, number>`: the time of each sensor's last hit, for the flash.
- per train in `engine`: `lost: {sensorId} | null`, `suggestion: {ratio, from, to} | null`,
  and in test mode `speedError`.

New commands, all needing the PIN:
- `acceptSuggestion {trainId}` and `dismissSuggestion {trainId}`.
- `setSpeedError {trainId, percent}`, test mode only, otherwise refused with "only in test
  mode".

`saveConfig` accepts `sensors`. `saveLayout` accepts `sensors`.

## Pages

- **Track editor**: a new "Sensor" tool. Tap a plain track cell in a block, then pick a
  sensor from the list. Tap again to remove it.
  - The drawing shows a small dot beside the track, in the sensor's colour, the same mark
    on every page.
  - On the Drive page the dot flashes for 1 s on a hit.
- **Settings, General tab**: a "Sensors" list next to Switches and Lights. Each sensor has a
  name, a device (only devices whose driver has the role) and the driver's sensor fields.
- **Drive**:
  - A lost train's card shows its message, with Place, Remove and the plan buttons.
  - The suggestion line and its two buttons go under the train's timings line.
- All new text is English and Dutch.

## Errors

- Unexpected hit: an emergency stop and a report, as above.
- A missed window: the train is lost, as above.
- A hit for a sensor that is not drawn on the layout is ignored and reported once per
  sensor: "Sensor <name> is not on the track drawing".
- A driver that throws in `configureSensors`: reported, the same as `configure` for other
  roles.

## Testing

- `sensors.ts` (pure):
  - pass times for a straight block, a curved block, a block with a stop point and the
    target block;
  - share of the path at the first, middle and last cell.
- `TimingSource.shift`, with FakeClock:
  - a later and an earlier shift;
  - an event moved into the past fires at once, in order;
  - after `cancel` there is nothing to shift.
- Engine, with FakeClock and a fake host:
  - an expected hit anchors, and the brake and stop events move with it;
  - a hit just outside the window is unexpected, so emergency stop;
  - a hit during calibration, or during hand driving, is ignored;
  - the debounce;
  - a long train's second hit;
  - a missed window: the train is lost, its blocks stay held, another train waits, Place on
    a held block releases the rest, and Resume reruns the step;
  - Remove asks first, then releases the blocks;
  - two trains near one sensor: the closest pass time wins.
- Timing check:
  - ratio 1.10 gives no suggestion and 1.20 does;
  - Adjust times scales only those blocks and removes `estimated`;
  - a layout save drops the suggestion.
- Config: v4 to v5 conversion and its backup; `check` for a sensor index used twice.
- Layout: a sensor on a switch, on a cell without a block, or drawn twice is refused.
- mqtt: a fake board publishes `hit` and the driver calls `onSensor`. A board may not
  publish another board's sensor topic.
- Simulated: with an error of +20% the hits come 20% late, and a broken sensor sends none.
- Web: the Sensor tool places and removes a mark; the suggestion line and its buttons; the
  lost card.

## Hand checks (at home, with hardware)

1. An ESP32 with one hall sensor publishes a hit when a train with a magnet passes.
2. With a plan running, a train shows the timings being corrected: the stop point is hit
   more exactly over several rounds.
3. Covering a light gate (or unplugging the sensor) makes that train lost; the other train
   keeps running.
4. Moving a train by hand over a sensor while a plan runs stops everything.
5. A reversing train may have its magnet at the rear, so its hits come a train length late.
   Check that they still fall within the window (at least 1500 ms).
6. Bluetooth writes take time. Drive a train by hand (speed slider) over a sensor while a
   plan runs, start and stop it close to the sensor, and check that the "driven by hand" rule
   does not give a false emergency stop.
