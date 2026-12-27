# Seinhuis TMS

A Node server with a web page that drives trains and throws track switches through pluggable drivers (Powered Up, A Series boxes, MQTT boards). It runs on a Raspberry Pi, or on the Mac while developing. Design: [`docs/specs/2026-12-25-seinhuis-tms-design.md`](../docs/specs/2026-12-25-seinhuis-tms-design.md).

`server/` owns all Bluetooth and serves the page; `web/` is Vite + React. Node 24 runs the `.ts` files directly (check with `node --version`).

## Commands (from `controller/`)
- Install: `npm install`
- Test: `npm test`
- Server with restart on change: `npm run dev:server`
- Build the web page: `npm run build:web`
- Start: `npm start`
- Hardware check: `npm run hardware-check -- [hubCount=3] [seconds=30]`, run by the user in a terminal with Bluetooth access

Environment: `PORT` (default 8080), `DATA_DIR` (default `server/data`), `MQTT_PORT` (default 1883); `MQTT_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD` use an outside broker instead of the built-in one. `DATA_DIR` holds `config.json` (drivers, devices, trains, switches, PIN) and `layout.json` (the track drawing); a bad file is moved to `.bak`, and a part 1 config is converted once, with the original kept as `config.v1.json.bak`. A version 2 or 3 config is converted to version 4 (plans, timings, class speeds) in the same way, keeping the original as `config.v2.json.bak` or `config.v3.json.bak`; these copies never overwrite an earlier one.

Track layout (part 2, [spec](../docs/specs/2026-12-25-seinhuis-tms-part2-design.md)): `server/src/layout/geometry.ts` is shared with the web page and stays pure (only `import type`); `layout.ts` parses, loads and saves. The web side is `web/src/track/` (drawing, zoom, editor draft) and `web/src/pages/TrackEditor.tsx`.

Drivers ([spec](../docs/specs/2026-12-26-seinhuis-tms-drivers-design.md)): each lives in `server/src/drivers/<id>/` with a pure `info.ts` (roles, field lists, actions) and a `driver.ts` implementing `Driver` from `drivers/types.ts`. To add one: write both files, add its info to `drivers/index.ts`, build it in `main.ts`, add its labels (`drivers.<id>.…`) to both language files, and run `driverContract` in its test. A train driver's `setSpeed` reads everything it needs (device, settings) before its first `await`: the controller stops a train and calls `configure` right after. The Settings forms come from the field lists; no web code is needed. MQTT boards log in with their board name and the board password from Settings; topics are in the spec.

Lights and signals ([spec](../docs/specs/2026-12-26-seinhuis-tms-lights-design.md)): `light` is a driver role (`lightFields`, `setLight`); a light driver needs nothing else. Follow and signal rules are pure, in `server/src/lights.ts`; the controller syncs wanted and actual light states. On A Series boxes a light holds its output: no switch, train or second light may share it (`channelOf`).

Plans (part 3, [spec](../docs/specs/2026-12-26-seinhuis-tms-part3-design.md)): `server/src/engine/` holds the pure route finder (`graph.ts`) and leg schedule (`timing.ts`), the position events (`positions.ts`, timings now, sensors in part 4) and the `Engine`, which reaches hardware only through the controller's `EngineHost`. Tests use `FakeClock`. Positions are not saved: after a restart every train is placed again.

At startup the server prints its URLs. Open the page as `http://<hostname>.local:8080` or by IP address; other names (such as a router's `pi.lan`) are refused.

## Rules
- Tests never touch Bluetooth; they use `FakeAdvertiser` and `FakeHubs`.
- Anything that uses Bluetooth (`npm start`, `dev:server`, hardware checks) is run by the user, in a terminal with Bluetooth access, never in Claude's shell.

## Raspberry Pi
Pi 5 preferred, Pi 4 fine; use a network cable. The unit file assumes user `pi` and the folder `/home/pi/seinhuis-tms`; edit it if yours differ.

1. Install Node 24 so that it is at `/usr/bin/node` (the NodeSource package does this; nvm does not).
2. `git clone https://github.com/gupbeheer/brick-switch-remote.git /home/pi/seinhuis-tms`
3. `cd /home/pi/seinhuis-tms/controller && npm install && npm run build:web`
4. `sudo cp server/deploy/seinhuis-tms.service /etc/systemd/system/`
5. `sudo systemctl daemon-reload && sudo systemctl enable --now seinhuis-tms`

Logs: `journalctl -u seinhuis-tms -f`

## Bluetooth on Linux
**Provisional: option 1 has not been tried on a Pi.** The hardware check decides; take the first option that works.

1. **BlueZ over D-Bus** (in the unit file): `NOBLE_BINDINGS=dbus` for the hubs; the switch advertiser uses BlueZ by default. No root needed. The 20 ms advertising interval needs BlueZ 5.77+, or 5.66 with `bluetoothd --experimental`; check with `bluetoothd --version`.
2. **Raw HCI:** `NOBLE_MULTI_ROLE=1` and `SEINHUIS_ADVERTISER=bleno` instead of `NOBLE_BINDINGS`. Stop bluetoothd (`sudo systemctl disable --now bluetooth`) and run `sudo setcap cap_net_raw,cap_net_admin+eip $(readlink -f $(which node))`, again after every Node update.
3. **USB Bluetooth dongle** for the switch boxes: option 2 plus `BLENO_HCI_DEVICE_ID=1`.
