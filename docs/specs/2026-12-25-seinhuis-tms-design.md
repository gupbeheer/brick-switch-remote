# Seinhuis TMS (Traffic Management System)

Date: 2026-12-25
Status: approved (including the items marked *new*, reviewed 2026-12-25)

Run a whole LEGO train set from one place: three Powered Up trains and six track
switches, driven by plans, on a track layout the user draws. The hardware sits in a
Node server that runs on a Raspberry Pi in the train room (or on the Mac while
developing); the UI is a web page, so any browser on the home network controls it.

## Goals

1. Drive 3 trains, each with a Powered Up hub (88009) and a train motor, from −100 to 100 %.
2. Throw 6 switches with the 3D-printed drives on A Series boxes (2 outputs each), with
   the same per-switch pulse settings as the Seinhuis app (power, run time, direction).
3. Manual control: a throttle per train, a button per switch, an emergency stop that is
   always visible (also the space bar).
4. Track editor: the user draws the layout on a grid with signal-box symbols.
5. Plans: per train a repeating list of steps ("drive to block X", "wait N s").
   First version positions trains on timings, measured per train per block.
6. Later: trackside sensors (ESP32 with hall sensors or light gates) replace timings
   without changing layouts or plans.
7. UI in English (source) and Dutch, like Seinhuis.

## Non-goals

- Real safety before sensors exist: with timings, block reservation is only as good as
  the timings. Mitigated by a safety margin before a block is released and the
  emergency stop; real occupancy comes with part 4.
- Track pieces at real LEGO scale; the editor is schematic.
- Clock-time timetables and trains choosing routes by themselves.
- Lights or other devices on the hubs (port B is free but unused).
- Access from outside the home network.

## Parts

Each part gets its own implementation plan; each is usable when done.

1. **Server, hardware and manual control** (this spec, in detail below).
2. **Track editor**: grid layout, blocks, stop points, switch-to-box links.
3. **Plan runner on timings**: routes, block reservation, calibration, plans.
4. **Sensors** (later): ESP32 trackside sensors feeding position events.

## Architecture

```
browser (Mac, iPad, phone)
   │  HTTP: the web page; WebSocket: commands and live state
   ▼
server (Node, TypeScript)  ── on a Raspberry Pi 4/5, or the Mac
   ├─ engine        plans, reservations, position events       (part 3)
   ├─ layout        grid, blocks, routes; JSON file            (part 2)
   ├─ trains        hub link, port, speed, timing table        (part 1, timings in part 3)
   ├─ hardware/hubs        node-poweredup (noble)
   ├─ hardware/switchBoxes A Series packets + an Advertiser
   │     Advertiser: bleno on macOS; BlueZ D-Bus on Linux
   └─ sensors       interface only until part 4
```

- One process owns all Bluetooth. The browser never talks to hardware.
- Position events (`train T reached stop point P`) are the only input the engine uses
  for where trains are. In part 3 a timing source produces them; in part 4 sensors do.
- State lives in the server; browsers are views. Several browsers may be open at once
  and all show the same state.
- Data files (layout, trains, switches, plans) are JSON in a data folder next to the
  server, so they survive restarts and can be backed up by copying.

### Stack *new*

- `controller/` in this repo: `controller/server` and `controller/web`, one npm
  workspace. TypeScript throughout.
- Server: Node 24, `ws` for WebSocket, Node's own `http` for the page. No framework.
- Web: Vite + React. The track editor (part 2) is SVG.
- Tests: Vitest, with a fake clock, fake hubs and a fake advertiser.
- Localization: one JSON file per language in `controller/web/src/i18n/`, English source.

### Running on the Pi

- Raspberry Pi 5 preferred, Pi 4 fine. Network cable recommended: Wi-Fi and Bluetooth
  share one antenna on the Pi.
- The server runs as a systemd service and starts at boot.
- Linux Bluetooth, in order of preference (decided by the first Pi test, task 1.2):
  1. noble's BlueZ D-Bus binding (`NOBLE_BINDINGS=dbus`) for the hubs, and our own
     BlueZ advertiser (LEAdvertisingManager1 over D-Bus) for the switch boxes.
     BlueZ shares the adapter; no root needed.
  2. Raw HCI for both, noble with `NOBLE_MULTI_ROLE=1` and bleno (`bluetoothd`
     stopped, `setcap cap_net_raw+eip` on node).
  3. Hardware fallback: a USB Bluetooth adapter for the switch boxes
     (`BLENO_HCI_DEVICE_ID=1`).

## Part 1: server, hardware and manual control

### Scope

- Server that finds and connects the hubs, pairs the switch boxes and throws switches.
- Web page: list of trains with connect state, throttle and stop; list of switches with
  two buttons (left/right, or straight/turn) and settings; emergency stop.
- Settings pages to add trains (pick a found hub, name it) and switches (box, output,
  power, run time, which direction is "straight").
- Runs on the Mac first, then on the Pi.

### Units and contracts

- `Hubs` — `scan()`, `on("found" | "connected" | "disconnected")`,
  `setPower(hubId, percent)`. Wraps node-poweredup; train motor on port A (set per train) *new*.
- `Advertiser` — `advertise(uuids: string[])`, `stop()`; resolves when the packet is
  on the air. Implementations: `BlenoAdvertiser` (macOS, with the start-after-stop
  retry from `Seinhuis/tools/bleno-test/advertise.mjs`), `BluezAdvertiser` (Linux),
  `FakeAdvertiser` (tests).
- `ASeriesBox` — `pair()` (pairing packet 3.5 s, then stop), `pulse(output, percent, ms)`.
  Packet code ported from `advertise.mjs`, tested against the known packets in
  `Seinhuis/CLAUDE.md`. One `Advertiser` is shared by all boxes; pulses are queued so
  only one packet is on the air at a time.
- `Switches` — `throw(switchId, position)`: looks up box, output, power and time.
- `StopAll` — sets every train to 0 and puts every box's stop packet on the air.
- WebSocket messages: JSON `{type, ...}`. Server → browser: full state on connect, then
  changes. Browser → server: `setSpeed`, `stopAll`, `throwSwitch`, `pairBox`, settings
  edits.

### Safety and errors

- A hub disconnects: all trains stop (emergency stop) and the UI shows which hub.
- The last browser disconnects: trains keep their speed (a plan may be running later);
  the emergency stop is also reachable from every browser *new*.
- A pulse that cannot be sent: shown in the UI; no automatic retry for anything that moves.
- Server shutdown (SIGINT/SIGTERM): stop all first.
- Optional PIN for the web page *new*: off by default; when set, a browser enters it once.

### Testing

- Unit: packet code, pulse queue, `Switches`, `StopAll`, disconnect handling, WebSocket
  message handling, with fakes.
- By hand on the set: Mac first, then the Pi.

### First tasks: risks to test before building on them

1. **Several A Series boxes**: pair two boxes, send one pulse to output A. If both move,
   the protocol has no box address; then find out whether pairing binds a box to one
   sender, or switch to another box kind (Xinlijie with 4 outputs, Powerbox with its own
   connection). The box driver is replaceable, so the rest of the design stays.
2. **Hubs and advertising together**: 3 hubs connected and switches thrown, on the Mac
   (noble + bleno) and on the Pi (the Linux options above, in order).

## Later parts, in short

- **Part 2, track editor**: grid cells with symbols (straight, curve, switch, manual
  switch *new*, crossing *new*, buffer) and rotation; cells grouped into named blocks; one
  stop point per block per direction *new*; each switch cell linked to a switch from
  part 1. Clicking a switch throws it. The editor is schematic, so any track type works,
  flexible track included: draw the path it follows.
  - Crossing: two tracks cross without a switch; a train goes straight over. It belongs
    to one block, so only one train can be on it at a time.
  - Manual switch: a switch without a motor, thrown by hand. Its position is whatever the
    user last set in the UI (clicking it there records it, nothing is sent); unknown
    until set.
  Each block has a speed class: Fast, Normal (default), Slow or Crawl *new*.
- **Part 3, plan runner**: routes found on the layout graph; before departure all
  blocks of the route are reserved and the switches are set; each train has its own
  percentage per speed class *new*, and on entering a block it ramps to that block's
  class speed over about 1 s *new*; a timing source emits position events from the per-train, per-block
  times; a block is released after its time plus a safety margin. Calibration: the user
  presses "passing" at each block boundary while a train drives at the block speeds, so
  the times fit those speeds; changing a train's class speeds asks for recalibration *new*.
  Section speeds only apply in plans: with the manual slider the user sets the speed.
  A route over a manual switch uses its recorded position. If it is unknown or wrong, the
  train waits before departure and the UI asks the user to throw it by hand and confirm
  *new*. Plans: start, pause, stop.
- **Part 4, sensors**: ESP32 with hall sensors (magnet under each train) or IR light
  gates at block ends, reporting over Wi-Fi to the server as position events; which train
  passed follows from the reservation.
