# Seinhuis TMS

Seinhuis TMS (Traffic Management System) drives LEGO® trains and throws track
switches from a web page. A server runs on a Raspberry Pi or a Mac. Any phone,
tablet or computer on the home network can open the page.

**In development:** the A Series and Xinlijie boxes and the XC-5 hub work on real hardware; the
rest has not been confirmed there yet. Keep your hand near the
trains the first time.

## What it does

- **Drive:** set the speed of each train and throw the switches by hand.
- **Track drawing:** draw your layout, with blocks, stop points, switches and links.
- **Lights and signals:** switch lights by hand, from the drawing, or let them
  follow a switch, a train or a signal rule.
- **Plans:** trains drive to blocks, wait and reverse on their own. Routes are
  found, blocks reserved and switches set for them. Positions come from times
  you measure once per train.
- **Sensors:** hall sensors on ESP32 or ESP8266 boards correct those times while trains
  drive, stop a train that went missing and suggest new times.
- **Home Assistant:** throw switches and stop everything over a small HTTP API.
- **Test mode:** try a track, its switches, signals and plans on simulated
  hardware before you build it.

The page is in English, or in Dutch when the browser is set to Dutch.

## Hardware

| Box or board | Trains | Switches | Lights | Sensors |
|---|---|---|---|---|
| Powered Up hub (88009) | yes | no | no | no |
| JG_JMC hub, of the XP Block app, such as the XC-5 (outputs A to F, or A to D) | yes | yes | yes | no |
| "A Series" box (outputs A to D) | yes | yes | yes | no |
| Xinlijie box, of the "新立捷" app (outputs A to D) | yes | yes | yes | no |
| MQTT board, such as an ESP32 | no | yes | yes | yes |

Each kind of box is a driver, so more can be added later. Firmware for an ESP32 or ESP8266
sensor board is in [`sensor-board/`](../sensor-board/README.md). The printed
switch drive is in [`switch-drive/`](../switch-drive/README.md).

## Quick start

You need Node 24 or newer (`node --version`).

```sh
git clone https://github.com/gupbeheer/brick-switch-remote.git
cd brick-switch-remote/Seinhuis-TMS
npm install
npm run build:web
```

Then one of:

- `npm run simulate`: test mode, no hardware and no Bluetooth.
- `npm start`: the real thing, with Bluetooth.

The server prints the addresses to open, such as `http://<hostname>.local:8080`.

> **Warning:** a motor that pushes a switch to where it already is can break a gear; this
> has happened. After a restart the server does not know how the motor switches are, so
> first tell it: the page asks for it and does not run the motor. See
> [Using the Drive page](docs/user-guide.md#using-the-drive-page).

## More

- [User guide](docs/user-guide.md): step by step, from installing to plans and sensors.
- [`CLAUDE.md`](CLAUDE.md): for developers. Commands, structure, Raspberry Pi
  service and Bluetooth on Linux.
- [Design](../docs/specs/2026-12-25-seinhuis-tms-design.md) and the later specs in [`docs/specs/`](../docs/specs/).

## Folders

| Folder | Contents |
|---|---|
| `server/` | Node server: drivers, Bluetooth, MQTT broker, plan engine |
| `web/` | Web page (Vite + React) |
| `docs/` | User guide |

## License and trademarks

MIT, see [`LICENSE`](../LICENSE).

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or
endorse this project. Mould King and Power Box are named only to describe
compatibility; this project is not affiliated with them.
