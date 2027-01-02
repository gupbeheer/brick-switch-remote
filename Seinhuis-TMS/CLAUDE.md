# Seinhuis TMS

A Node server with a web page that drives trains and throws track switches through pluggable drivers (Powered Up and JG_JMC hubs, A Series and Xinlijie boxes, MQTT boards). It runs on a Raspberry Pi, or on the Mac while developing. Design: [`docs/specs/2026-12-25-seinhuis-tms-design.md`](../docs/specs/2026-12-25-seinhuis-tms-design.md).

`server/` owns all Bluetooth and serves the page; `web/` is Vite + React. Node 24 runs the `.ts` files directly (check with `node --version`).

## Commands (from `Seinhuis-TMS/`)
- Install: `npm install`
- Test: `npm test`
- Server with restart on change: `npm run dev:server`
- Build the web page: `npm run build:web`
- Start: `npm start`
- Test mode: `npm run simulate` (see [Test mode](#test-mode))
- Hardware check: `npm run hardware-check -- [hubCount=3] [seconds=30]`, run by the user in a terminal with Bluetooth access

Environment: `PORT` (default 8080), `DATA_DIR` (default `server/data`), `MQTT_PORT` (default 1883); `MQTT_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD` use an outside broker instead of the built-in one. `DATA_DIR` holds `config.json` (drivers, devices, trains, switches, PIN) and `layout.json` (the track drawing); a bad file is moved to `.bak`, and a part 1 config is converted once, with the original kept as `config.v1.json.bak`. A version 2, 3 or 4 config is converted to version 5 (plans, timings, class speeds, sensors) in the same way, keeping the original as `config.v2.json.bak`, `config.v3.json.bak` or `config.v4.json.bak`; these copies never overwrite an earlier one.

Track layout (part 2, [spec](../docs/specs/2026-12-25-seinhuis-tms-part2-design.md)): `server/src/layout/geometry.ts` is shared with the web page and stays pure (only `import type`); `layout.ts` parses, loads and saves. The web side is `web/src/track/` (drawing, zoom, editor draft) and `web/src/pages/TrackEditor.tsx`.

Settings page ([spec](../docs/specs/2026-12-28-seinhuis-tms-settings-tree-design.md)): `web/src/settings/` holds the tree model (`tree.ts`, pure), the forms and the panel per row; all panels stay mounted and hidden, so typed edits survive, except the track editor.

Drivers ([spec](../docs/specs/2026-12-26-seinhuis-tms-drivers-design.md)): each lives in `server/src/drivers/<id>/` with a pure `info.ts` (roles, field lists, actions) and a `driver.ts` implementing `Driver` from `drivers/types.ts`. To add one: write both files, add its info to `drivers/index.ts`, build it in `main.ts`, add its labels (`drivers.<id>.…`) to both language files, and run `driverContract` in its test. A train driver's `setSpeed` reads everything it needs (device, settings) before its first `await`: the controller stops a train and calls `configure` right after. The Settings forms come from the field lists; no web code is needed. MQTT boards log in with their board name and the board password from Settings; topics are in the spec.

Broadcast boxes (A Series, Xinlijie): `drivers/broadcastDriver.ts` holds what they share; `drivers/<id>/driver.ts` only gives the outputs and packets (`hardware/aSeries.ts`, `hardware/xinlijie.ts`; protocols in `../Seinhuis/CLAUDE.md`). An adapter sends one advertisement at a time, so in `main.ts` both send through a `SharedRadio` port: a change goes out at once unless another kind's change has had less than 100 ms, and the packets of paired kinds take turns. With one kind in use nothing changes. Both kinds work on real boxes, also paired at the same time (28 December 2026). With a train on each kind there was one stutter, with switches none. The cause is not confirmed; the gaps while the other kind has its turn (`SLOT_MS`) are the likely one.

JG_JMC hubs (XP Block app, such as the XC-5; driver `jmc`): `hardware/jmc.ts` holds the messages, `hardware/jmcHubs.ts` the connections. Tried on a real XC-5 (`JG_JMC-B034`, 28 December 2026): the driver works with the command for six outputs (`command6`). With the one for four it drove A to D at one speed. `node server/scripts/jmc-check.ts [A-F] [6|4]`, run by the user, tries one output.
- The device's `outputs` setting (6 or 4) picks the command: the hub does not tell. Never send the short command to a hub with six, not even a stop: motor F started on connecting (28 December 2026), probably as its checksum `CD` lands where the long command has the direction of E and F.
- It uses a noble instance of its own (`withBindings()`): node-poweredup removes the listeners of every device its instance sees. On Linux with raw HCI a second instance is untested.
- The hub has no watchdog: its motors keep running when the link drops. So a lost hub is connected again for two minutes, each link starts with three stops, and the state is repeated every 200 ms (else the hub goes to sleep).
- A and B share one speed, as do C and D; E and F have their own: `check` refuses a train next to anything else on a pair, and switch pulses on a pair take turns.
- Sources disagree on which way B and D run "forward"; the reverse settings cover it.

Scans and switch pulses: `hardware/scanPause.ts` pauses the scans for Powered Up and JG_JMC hubs while a switch is thrown on a broadcast box or JG_JMC hub, and until 0.5 s after. In the iPhone app an A Series box sometimes did not throw a switch fully with everything connected; with the same pause it did (2 January 2027). node-poweredup starts its scan again 1 s after every stop, so `onlyScanWhen` in `hubs.ts` blocks that. Works on the real hubs (user, 2 January 2027).

Lights and signals ([spec](../docs/specs/2026-12-26-seinhuis-tms-lights-design.md)): `light` is a driver role (`lightFields`, `setLight`); a light driver needs nothing else. Follow and signal rules are pure, in `server/src/lights.ts`; so is what a signal in mode `route` shows, in `engine/routeSignals.ts`, from `Engine.runs()` and its place in the drawing, with a timer in the controller (`#setPassTimer`) for the moment a train passes; the controller syncs wanted and actual light states. On A Series and Xinlijie boxes a light holds its output: no switch, train or second light may share it (`channelOf`). On an MQTT board the driver keeps the last command per light and sends it again at every `online`, as a board starts dark; a light resolves on the board's `state`.

Plans (part 3, [spec](../docs/specs/2026-12-26-seinhuis-tms-part3-design.md)): `server/src/engine/` holds the pure route finder (`graph.ts`) and leg schedule (`timing.ts`), the position events (`positions.ts`, timings now, sensors in part 4) and the `Engine`, which reaches hardware only through the controller's `EngineHost`. Tests use `FakeClock`. Positions are not saved: after a restart every train is placed again. Motor switch positions are not saved either: the user records them (`setSwitchPosition`), and a leg waits for that instead of throwing an unknown switch, as pushing one to where it already is can break a gear. A train on a leg has `travel` in its engine state (`engine/travel.ts`, pure: the cells with their times, and the time elapsed); the page works out the place in between and animates only that marker, so the server sends nothing extra while it moves.

Sensors (part 4, [spec](../docs/specs/2026-12-27-seinhuis-tms-part4-sensors-design.md)): `sensor` is a driver role (`sensorFields`, `configureSensors`, `onSensor`); every sensor also has `debounceMs` (`SENSOR_FIELDS`). The controller debounces hits and passes them to `Engine.sensorHit`; pass times, windows and scaling are pure, in `server/src/engine/sensors.ts`. A hit anchors the expected train (`PositionSource.shift`), a missed window makes it lost, and a hit no train explains is an emergency stop, unless it is one of the ignored cases in the spec. In test mode `drivers/simulated/simulation.ts` fires hits at the true pass times, with the train's speed error.

HTTP API (`server/src/api.ts`, for Home Assistant; requests and YAML in the [user guide](docs/user-guide.md#10-home-assistant)): throws switches through `Controller.requestSwitch`, which refuses an unknown position and never runs the motor of a switch that is already there, and does the emergency stop without a PIN. Its wrong-PIN limit is separate from that of the page. Its messages reach no page, so they need no Dutch.

At startup the server prints its URLs. Open the page as `http://<hostname>.local:8080` or by IP address; other names (such as a router's `pi.lan`) are refused.

## Test mode
To try a track, its switches, signals and plans before building it ([spec](../docs/specs/2026-12-27-seinhuis-tms-simulation-design.md)). Run `npm run build:web` once, then `npm run simulate`, which starts the server with `SIMULATE=1`. It uses no Bluetooth, unlike `npm start` and `dev:server`: there is no advertiser, no Powered Up scan and no MQTT broker.

- Data: its own `config.json` and `layout.json` (and so its own PIN) in `<dataDir>/simulation`, created if missing; the real ones are never read or written. `DATA_DIR` and `PORT` still apply (`<dataDir>` is `DATA_DIR`), so give one of the two another `PORT` to run test mode next to the real server.
- Hardware: the only driver is Simulated (`server/src/drivers/simulated/`), for trains, switches, lights and sensors. Every device is online, every command is done at once and a thrown switch reports its position. Manual switches still ask you to throw them by hand. `main.ts` loads the real drivers with `import()` only outside test mode; `main.test.ts` checks that its static imports reach no hardware code or Bluetooth/MQTT package, so keep hardware imports out of the files it loads.
- Speed-up: 1×, 2×, 5× or 10× in the banner. The engine then runs on a `ScaledClock`; the speeds sent to drivers are not scaled.
- Block times: "Estimate times from the drawing" in Settings, per train, works out times from the cells per second at 100% and the train's class speeds (`server/src/engine/estimate.ts`). They are marked `estimated: true` and a new estimate replaces them; measured times (no `estimated`) are kept, and calibrating replaces an estimated time. "Recalibrate" stays only while measured times remain. Calibrating by hand works as usual, but do it at 1×: the Passing presses are timed on the sped-up clock, so marks pressed at 10× give times 10 times too long.
- Sensors: a train's speed error (Settings, −50 to 50%, positive means slower) makes its simulated hits come late or early, from its next departure; a sensor marked broken sends none, so its train gets lost.

## Rules
- The server's messages are English; `web/src/i18n/serverText.ts` turns them into Dutch on the page. A new or changed message needs a line there; its test scans the server's code for missing ones.
- Tests never touch Bluetooth; they use `FakeAdvertiser` and `FakeHubs`.
- Anything that uses Bluetooth (`npm start`, `dev:server`, hardware checks) is run by the user, in a terminal with Bluetooth access, never in Claude's shell.

## Raspberry Pi
Pi 5 preferred, Pi 4 fine; use a network cable. Runs on a Pi 4 with 64-bit Debian 13 (2 January 2027).

1. `git clone https://github.com/gupbeheer/brick-switch-remote.git ~/seinhuis-tms`
2. `sudo bash ~/seinhuis-tms/Seinhuis-TMS/server/deploy/install-pi.sh`

To update: `git pull`, then the script again. It installs Node 24 (NodeSource), the packages and the service, builds the page, unblocks Bluetooth and restarts the server. It fills in the user and folder in the unit file and overwrites the installed one, so put own settings in `sudo systemctl edit seinhuis-tms`.

- Never run plain `npm install` or `npm rebuild` on the Pi, only `npm ci --ignore-scripts`. bleno's Linux prebuild is empty, so npm compiles it with an old node-gyp that fails on Node 24. A compiled `usocket` crashes `dbus-next` on Node 24 (`util.isError`); uncompiled, `dbus-next` falls back to a normal socket.
- Powered Up hub ids are Bluetooth addresses on Linux but ids of macOS on a Mac: after copying `config.json` between them, pick the hubs again in Settings.

Logs: `journalctl -u seinhuis-tms -f`

## Bluetooth on Linux
**Option 1 scans and registers advertisements on a Pi 4 with BlueZ 5.82 (2 January 2027); real hubs and boxes have not been tried yet.** Take the first option that works.

1. **BlueZ over D-Bus** (in the unit file): `NOBLE_BINDINGS=dbus` for the hubs; the switch advertiser uses BlueZ by default. No root needed. The 20 ms advertising interval needs BlueZ 5.77+, or 5.66 with `bluetoothd --experimental`; check with `bluetoothd --version`.
2. **Raw HCI:** `NOBLE_MULTI_ROLE=1` and `SEINHUIS_ADVERTISER=bleno` instead of `NOBLE_BINDINGS`. Stop bluetoothd (`sudo systemctl disable --now bluetooth`) and run `sudo setcap cap_net_raw,cap_net_admin+eip $(readlink -f $(which node))`, again after every Node update.
3. **USB Bluetooth dongle** for the switch boxes: option 2 plus `BLENO_HCI_DEVICE_ID=1`.
