# brick-switch-remote

Throw toy-train track switches from an iPhone or iPad.

<p>
  <img src="switch-drive/images/assembly-left.png" alt="The drive next to a left-hand train switch" width="480">
  <img src="Seinhuis/images/main-en.png" alt="The Seinhuis app with two switches" width="200">
</p>

A small 3D-printed drive clips onto the baseplate next to a plastic LEGO® train
switch. A motor inside turns a gear that moves a slider, and the slider pushes
the switch's own rod over. The switch itself is not modified: only its lever is
taken off. The iOS app **Seinhuis** (Dutch for *signal box*) sends a short
motor pulse over Bluetooth, and the motor stops by itself.

## How it works

1. You tap **Straight** or **Diverging** in the app.
2. The app tells a Bluetooth motor box to run one output for a short time
   (default 50 ms at 60% power), then sends stop.
3. The motor turns about 83 degrees, the slider moves about 6 mm, and the
   switch snaps over.

The motor does not report its position. Only pulse length and power can be set,
per output. The main screen only lets you tap the other direction than the one
chosen last; the test buttons in the settings throw the switch either way.

> **Warning: a motor that pushes a switch to where it already is, pushes against the end
> stop. A LEGO gear has already broken from that.** While the app does not know the
> position, such as on first use, it asks how the switch is **now**. Look at the switch and tap
> **Now straight** or **Now diverging**: this only records the position, the motor does not
> run. The test buttons in the settings always run the motor. Keep the power and run time
> as low as still throws the switch.

## What you need

| Item | Notes |
|---|---|
| Plastic LEGO train switch | 53407 (left) or 53404 (right) |
| LEGO gear, 8 teeth | 3647 or 10928 |
| LEGO axle, 2 studs long | 32062 |
| LEGO plate 2x4 | 3020, under the open end of the drive |
| Mould King M motor | Size of a LEGO Power Functions M motor |
| Bluetooth motor box | An "A Serial" or "powerbox" box that works with the *Power Box* app, see [Motor boxes](Seinhuis/README.md#motor-boxes) |
| iPhone or iPad | iOS 17 or newer |
| 3D printer | PETG, 0.2 mm layers, no supports |

## Getting started

1. Print and assemble the drive: [`switch-drive/`](switch-drive/README.md).
2. Install the app and set the pulse: [`Seinhuis/`](Seinhuis/README.md).

## Seinhuis TMS

In development: a server for a Raspberry Pi (or a Mac) with a web page that
drives trains and throws the switches from any browser on the home network.
Trains and switches each use a driver: Powered Up hubs, XP Block hubs
(JG_JMC), A Series boxes, Xinlijie boxes, or boards such as an ESP32 that talk MQTT to a broker built into the server.
The A Series and Xinlijie boxes work on real hardware; the rest is not confirmed there yet. Setup: [`Seinhuis-TMS/`](Seinhuis-TMS/README.md).
Step by step: [user guide](Seinhuis-TMS/docs/user-guide.md).

- Lights and signals on XP Block, A Series or Xinlijie outputs, or LEDs on an ESP32 or ESP8266: by hand, from the drawing, or following a switch or train.
- Plans: trains drive to blocks, wait and reverse on their own, with routes, block reservation and switch setting, positioned by times you measure once per train.
- Sensors: hall sensors or light gates on ESP32 or ESP8266 boards correct the timings of running trains, stop a train that went missing and suggest new times. Firmware and wiring: [`sensor-board/`](sensor-board/README.md).
- Test mode: try a track, its switches, signals and plans on simulated hardware before you build it (`npm run simulate`).

## Status

Work in progress.

- The app works with real A Series and Xinlijie boxes, and with Powered Up and
  XP Block hubs. The Powerbox mode has not been tried on a real box.
- The left-hand drive has been printed and throws the switch at 60% and 50 ms.
  The lid and the base stay in place; how they hold up after long use is not
  yet known. The files now hold an improved lid and base, not printed yet.
- The right-hand version is a mirror image and has never been printed.
- Strength figures in the design are calculated, not tested.

## Repository layout

| Folder | Contents |
|---|---|
| [`Seinhuis/`](Seinhuis/) | SwiftUI app for iPhone and iPad |
| [`Seinhuis-TMS/`](Seinhuis-TMS/) | Seinhuis TMS: Node server and web page |
| [`switch-drive/`](switch-drive/) | The switch drive: design source, print files, STEP files and export scripts |
| [`mh-b-sensor-holder/`](mh-b-sensor-holder/) | 3D-printed holder for an infrared sensor beside the track |
| [`d1-mini-housing/`](d1-mini-housing/) | 3D-printed housing for a D1 mini (ESP8266), with studs to build on |
| [`track-signal/`](track-signal/) | 3D-printed signal with three LEDs, after the Dutch ones |
| [`sensor-board/`](sensor-board/) | Firmware for an ESP32 or ESP8266 that reports track sensors to Seinhuis TMS and switches LEDs |
| [`docs/`](docs/) | Design notes, including the A Series protocol |

## Licenses

- Code (the app and the scripts): [MIT](LICENSE)
- 3D designs in `switch-drive/`, `mh-b-sensor-holder/`, `d1-mini-housing/` and `track-signal/`: [CC BY 4.0](switch-drive/LICENSE)

## Credits

- The Powerbox Bluetooth protocol is described in
  [julienrat/Powerbox_Block](https://github.com/julienrat/Powerbox_Block)
  (`docs/protocole.md`). The app is an independent implementation; no code was
  copied. The A Series protocol was worked out for this project from recorded
  advertisements.

## Trademarks

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or
endorse this project. Mould King and Power Box are named only to describe
compatibility; this project is not affiliated with them.
