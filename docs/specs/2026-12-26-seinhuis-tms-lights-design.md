# Seinhuis TMS: lights

Date: 2026-12-26
Status: built on branch tms-lights; hand check pending
Builds on: the drivers spec (`docs/specs/2026-12-26-seinhuis-tms-drivers-design.md`).
Branch: `tms-lights`, started from `tms-drivers`.

Lights with a Power Functions plug, plugged into an output of an A Series box. A light
is on at a set brightness or off. It can be switched by hand, from a lamp symbol in the
track drawing, or follow a switch or a train on its own. Several lights together make a
*signal* (for example a red and a green light) that shows stop or go, set by hand or by
rules on switch positions and trains.

## Scope

- A third role, `light`, beside `train` and `switch`, in the driver interface.
- The `aseries` driver fills it: a light holds its output at a steady power.
- Lights in `config.json`, on the Settings page, on the Drive page and in the track drawing.
- Optional automatic lights: follow a switch's position or whether a train is moving.
- Signals: lights grouped into aspects (stop, go, caution), manual or by rules.
- Lights stay pluggable: an ESP32 light driver later needs only a driver change (see
  *Other drivers later*).

## Non-goals

- Lights on MQTT boards or Powered Up hubs. The interface allows it and the MQTT topics
  are fixed below; it is not built now.
- Blinking, fading, timers, day and night.
- Signal rules on block occupancy ("next block free"). The server does not know where
  trains are until part 3 (timings) or part 4 (sensors); the condition kind is reserved.
- Interlocking: a signal shows an aspect; it does not stop a train or lock a switch.
- Telling two A Series boxes apart. Part 1 Task 1 decides whether that is possible; this
  spec only says what changes for lights when it is (see *Shared or per box*).

## Shared or per box

An A Series packet sets output A and output B. Whether a packet reaches one box or every
paired box is still open (part 1 Task 1). The rules below are written for a *channel*:

- **Shared (no box address), today:** a channel is an output letter, `A` or `B`, on all
  boxes together. The whole driver has two channels.
- **Per box (address found):** a channel is a box and an output. Each box has two.

The driver has one function, `channelOf(item)`, that gives the channel of a train, switch
or light. Today it returns the output letter. The work that adds box addresses changes
only that function and the packet; the light rules and their tests stay as they are and
get one extra test case per rule for two boxes.

A light holds its channel steady, so on its channel:

- no switch: the drive would be held against its end stop;
- no train;
- no second light: they could only go on and off together.

`check` refuses each of these, one problem per line, for example
`A Series output B is used by a light and a switch`. As before, only problems the saved
config did not already have block a change.

What this means in practice, shared: one light leaves one output for every switch drive;
two lights use both outputs, so switches go on MQTT boards. Per box: a box with a light
on B still has A for a switch.

## Driver interface

```ts
type Role = 'train' | 'switch' | 'light';

interface DriverInfo {
  // ... as before, plus:
  lightFields: Field[];            // empty when 'light' is not in roles
}

interface LightConfig {
  id: string;
  name: string;
  deviceId: string;
  settings: Settings;
  follow: Follow;                  // owned by the controller, not by the driver
}

interface DriverConfig {
  // ... as before, plus:
  lights: LightConfig[];
}

interface Driver {
  // ... as before, plus:
  /** Resolves once the light is on the air. Reads `light` before its first await. */
  setLight(light: LightConfig, on: boolean): Promise<void>;
}
```

Drivers without the `light` role reject `setLight` with `unknown role: light`; the
controller never calls it for them because a light's device must belong to a driver that
lists the role (checked like trains and switches).

`stopAll` does not touch lights: it stops what moves. A light that is on stays on.

## A Series driver

- `roles: ['train', 'switch', 'light']`.
- `lightFields`:
  - `output`: choice `A` | `B`, default `A`;
  - `power`: number 1–100 %, step 1, default 100, `tuning: true`.
- The driver keeps a level per output for lights, beside the train speeds. A packet is
  built when it goes on the air (as today), and each output gets, in this order: the
  running pulse, a train's speed, a light's level, 0. So a switch pulse on A keeps the
  light on B lit, and the idle packet carries the lights.
- `setLight` sets the level (`power` or 0) and sends the idle packet, the same way
  `setSpeed` does. If a pulse is on the air, it is sent again with the new level for the
  rest of its time.
- `configure` with a light's output changed moves its level to the new output; a change
  of `power` alone (a tuning field) keeps it on at the new power.
- Pairing sends the pairing packet, so lights are dark for its 3.5 s and come back after.
  Pairing is still refused while a train moves; lights do not block it.

## Follow

```ts
type Follow =
  | { kind: 'manual' }
  | { kind: 'switch'; switchId: string; onWhen: 'straight' | 'turn' }
  | { kind: 'train'; trainId: string; onWhen: 'moving' | 'stopped' };
```

- The controller owns `follow`. After every change of a switch position or a train speed
  it works out each following light and calls `setLight` only when the result changed.
- A switch position that is not known (`null`) makes the light off.
- A train is moving when its speed is not 0.
- A following light cannot be switched by hand: the command is refused with
  `this light follows <name>`. The Drive page shows what it follows instead of a toggle.
- `follow` must point to an existing switch or train; deleting that switch or train is
  refused while a light follows it, with `light <name> follows this`.

## Signals

```ts
type Aspect = 'stop' | 'go' | 'caution';

type Condition =
  | { kind: 'switch'; switchId: string; position: 'straight' | 'turn' }
  | { kind: 'train'; trainId: string; state: 'moving' | 'stopped' };
  // reserved for part 3/4: { kind: 'blockFree'; blockId: string }

interface SignalConfig {
  id: string;
  name: string;
  /** The light that is on for each aspect. An aspect without a light shows all lights off. */
  lights: Partial<Record<Aspect, string>>;
  mode: 'manual' | 'auto' | 'route'; // route: added 1 January 2027, see below
  /** Auto only: the first rule whose conditions all hold sets the aspect; none holds: stop. */
  rules: Array<{ aspect: Aspect; when: Condition[] }>;
}
```

- A signal has at least one light. One red LED for stop is a valid signal: stop lights it,
  go turns it off.
- A light belongs to at most one signal and then has `follow: { kind: 'manual' }`; the
  signal drives it. Switching it by hand is refused with `this light belongs to <signal>`.
- On a change of aspect the controller turns the old aspect's light off first, then the
  new one on, so two aspects are never lit together.
- Manual signals: the Drive page and a click on the signal in the drawing step through the
  aspects it offers: stop and go always, caution only when it has a light
  (stop → go → caution → stop).
- Auto signals: worked out after every change of a switch position or train speed, like
  following lights. A switch position that is not known makes its condition false.
- At start every signal shows stop; auto signals then get their worked-out aspect.
  **Stop all sets every manual signal to stop.** Auto signals keep following their rules.
- Deleting a light, switch or train that a signal uses is refused with
  `signal <name> uses this`.
- Channel rules still apply per light: on shared A Series outputs a red-and-green signal
  takes both outputs. On ESP32 boards each LED is its own channel.

### Mode `route`

Added on 1 January 2027. The signal goes by the trains that come past its place in the drawing, in its direction:

- **Stop** without a train on its way to it. It leaves stop when a leg departs: its blocks are reserved and its
  switches set. A timer on the engine's clock puts it back when the train passes, by its times and sensors. A sensor
  that puts a train back in time does not open a signal it already passed.
- **Caution** when the train goes over the turn of a switch, from the signal to the end of the next block or to the next
  signal; also when it stops in that block and the block after it is held by another train, or the track ends or is not known
  there. Without a caution light it shows go.
- **Go** otherwise.

Trains driven by hand, calibration runs and signals not in the drawing leave it at stop. Flashing aspects are not built.

## Other drivers later

Lights are a role, so a new kind of light is a driver change only:

- The driver adds `'light'` to `roles`, its own `lightFields` (an ESP32 might ask for a
  light number and nothing else) and `setLight`.
- Lamps, signals, follow rules and the pages use only `LightConfig.id`; they do not know
  which driver drives a light. One signal can mix an A Series light and an ESP32 LED.
- For the `mqtt` driver the topics are fixed now, so firmware can be written against them:
  - `seinhuis/<board>/light/<n>/set`, payload `on` or `off`, QoS 1, not retained;
  - `seinhuis/<board>/light/<n>/state`, payload `on` or `off`, retained, sent by the board
    after it switched;
  - `setLight` resolves when the state arrives, within the same timeout the switches use.
  - Built on 1 January 2027, with the firmware in `sensor-board/`. Added to this: a command for a board that is
    away is kept, and sent when it says `online`; a link that drops is no failure.
  - The light fields are `light`: number 0–31, and the same duplicate check as
    switch indexes.

## Config

Version 3: version 2 plus `lights: LightConfig[]` and `signals: SignalConfig[]`. A version 2 file is converted on load
by adding `lights: []` and `signals: []`, with the numbered backup as for earlier conversions.

## Controller and state

- The controller keeps `on: boolean` per light. At start every light is off; the server
  does not remember lights between runs.
- State gains `lights: Array<{ id, name, on, follow, ready }>`; `ready` comes from the
  light's device, as for switches. It also gains `signals: Array<{ id, name, aspect, mode }>`.
- A failed `setLight` keeps the previous `on` and adds an error, as a failed switch does.
- Clean shutdown (signal, uncaught exception) runs stop all, then sets every light off
  within the same 1 s, then exits. What a box does with its outputs when the server is
  gone without that is a hand check (below).

## Protocol

New messages, all behind the PIN:

- `{ type: 'setLight'; lightId: string; on: boolean }`
- `{ type: 'saveLight'; light: LightConfig }`
- `{ type: 'deleteLight'; id: string }`
- `{ type: 'setSignal'; signalId: string; aspect: Aspect }` (manual signals only)
- `{ type: 'saveSignal'; signal: SignalConfig }`
- `{ type: 'deleteSignal'; id: string }`

## Track drawing

- The layout gets `lamps: Array<{ x: number; y: number; lightId: string }>`, beside
  `cells` and `blocks`. A lamp sits on any grid square, with or without track; at most one
  lamp per square and one lamp per light.
- Drawn as a small circle in the square's top-left corner: filled when on, outlined when
  off, dashed red when its light no longer exists (as broken switch links).
- Editor: a lamp tool places a lamp and picks the light; the eraser removes it.
- Drive view: clicking a lamp toggles a manual light. A following lamp does nothing on
  click and shows what it follows in its tooltip.
- Signals: the layout gets `signals: Array<{ x: number; y: number; signalId: string;
  toward: Point }>`. A signal sits on a track square and faces `toward`, the direction of
  travel it is for. Drawn as a small mast beside the track with one dot per aspect it has,
  the shown aspect lit. Placed with a signal tool; a click toggles a manual signal.
- `parseLayout` checks `lightId` and `signalId` against the config as it does `switchId`.

## Pages

- **Settings:** a Lights section like Switches: name, device, the driver's light fields,
  and *Follow* (manual / a switch + straight or turn / a train + moving or stopped).
- **Settings:** a Signals section: name, a light per aspect, manual or auto, and for auto
  a list of rules (aspect, then one or more conditions).
- **Drive:** a Lights card with one row per light: name, on/off toggle or "follows …".
  A Signals card with one row per signal: name, the aspect, and for manual signals the
  aspect buttons.
- Strings in `en.json` and `nl.json` (Dutch: "Lampen", "Volgt …", "Seinen", "Stop",
  "Rijden", "Voorzichtig").

## Errors

| Case | Result |
| --- | --- |
| Light and switch, train or second light on one channel | `check` refuses the save |
| `setLight` for a following light | refused: `this light follows <name>` |
| Delete a switch or train a light follows | refused: `light <name> follows this` |
| Box not paired | light shown not ready; `setLight` refused as for switches |
| Sending fails | `on` unchanged, error in the list |
| Hand toggle of a light in a signal | refused: `this light belongs to <signal>` |
| Delete something a signal uses | refused: `signal <name> uses this` |
| `setSignal` on an auto or route signal, or caution without a caution light | refused |

## Testing

- Driver: packet contents with a light on B during a pulse on A, with a train on A, after
  `stopAll`, after an output change, after a power change; `check` rules per channel, with
  `channelOf` written so the per-box cases can be added beside the shared ones.
- Contract test: `setLight` reads its config before the first await.
- Controller: follow rules (straight/turn/unknown, moving/stopped), only changed results
  are sent, manual toggle refused while following, delete refused while followed,
  shutdown turns lights off.
- Signals: first matching rule wins, none → stop, unknown switch position is false; old
  light off before new on; manual stepping skips aspects without a light; stop all sets
  manual signals to stop and leaves auto ones; a one-light signal.
- Config: version 2 → 3 conversion; light and signal items checked; a light in two
  signals refused.
- Layout: lamp parse rules, broken lamp links.
- Web: lamp drawing states and click, Settings follow form, Drive toggle.

## Hand checks

1. Light on output B, steady: is the brightness at 100 % and at 30 % right, and does it
   stay lit through a switch pulse on A?
2. Plug a light in both ways round: does it light both ways (the Power Functions lights
   normally do)?
3. Stop the server with Ctrl-C, then kill it with `kill -9`: what does the box do with a
   light that was on? Record it in the session log.
4. After part 1 Task 1: with two boxes, does a light on box 1 output B also light a light
   on box 2 output B? This tells whether the shared or per-box rules apply.
