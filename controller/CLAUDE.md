# Seinhuis TMS

A Node server with a web page that drives Powered Up trains and throws track switches on A Series boxes. It runs on a Raspberry Pi, or on the Mac while developing. Design: [`docs/specs/2026-12-25-seinhuis-tms-design.md`](../docs/specs/2026-12-25-seinhuis-tms-design.md).

`server/` owns all Bluetooth and serves the page; `web/` is Vite + React. Node 24 runs the `.ts` files directly (check with `node --version`).

## Commands (from `controller/`)
- Install: `npm install`
- Test: `npm test`
- Server with restart on change: `npm run dev:server`
- Build the web page: `npm run build:web`
- Start: `npm start`
- Hardware check: the script is not written yet.

Environment: `PORT` (default 8080), `DATA_DIR` (default `server/data`). `DATA_DIR` holds `config.json` (boxes, switches, trains, PIN) and `layout.json` (the track drawing); a bad file is moved to `.bak`.

Track layout (part 2, [spec](../docs/specs/2026-12-25-seinhuis-tms-part2-design.md)): `server/src/layout/geometry.ts` is shared with the web page and stays pure (only `import type`); `layout.ts` parses, loads and saves. The web side is `web/src/track/` (drawing, zoom, editor draft) and `web/src/pages/TrackEditor.tsx`.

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
