# brick-switch-remote

Throw toy-train track switches from an iPhone or iPad.

A small 3D-printed drive clips onto the baseplate next to a plastic LEGO® train
switch. A motor inside turns a gear that moves a slider, and the slider pushes
the switch's own rod over. The switch itself is not modified: only its lever is
taken off. The iOS app **Seinhuis** (Dutch for *signal box*) sends a short
motor pulse over Bluetooth, and the motor stops by itself.

> The project documentation inside the folders is in Dutch.

## How it works

1. You tap **Rechtdoor** (straight) or **Afbuigen** (diverge) in the app.
2. The app tells a Bluetooth motor box to run one output for a short time
   (default 100 ms at 60% power), then sends stop.
3. The motor turns about 83 degrees, the slider moves about 6 mm, and the
   switch snaps over.

The motor does not report its position. Only pulse length and power can be set,
per output. Up to four switches can be driven from one box (outputs A to D).

## What you need

| Item | Notes |
|---|---|
| Plastic LEGO train switch | 53407 (left) or 53404 (right) |
| LEGO gear, 8 teeth | 3647 or 10928 |
| LEGO axle, 2 studs long | 32062 |
| LEGO plate 2x4 | 3020, under the open end of the drive |
| Mould King M motor | Size of a LEGO Power Functions M motor |
| Bluetooth motor box | A "powerbox"-type box that works with the *Power Box* app. Boxes that only work through Bluetooth advertising (such as Mould King's own) are **not** supported. |
| iPhone or iPad | iOS 16 or newer |
| 3D printer | PETG, 0.2 mm layers, no supports |

## Printing the drive

Print files are in [`wissel-aandrijving/printbestanden/`](wissel-aandrijving/printbestanden/),
in `links/` (left switch) and `rechts/` (right switch). Each part comes as 3MF
(with walls, infill and orientation set) and as STL. `wissel-aandrijving-*.3mf`
holds all parts together.

| Part | Walls | Infill | PETG | Size on the bed (mm) |
|---|---|---|---|---|
| `base` | 3 | 25% | about 23 g | 80 x 32 x 31 |
| `lid` | 3 | 25% | about 12 g | 78.8 x 40.3 x 33.8 |
| `slider` | 4 | 60% | about 3 g | 33.8 x 20.8 x 14.4 |

Print the base first and check that it fits on your track. STEP files for
editing in other CAD programs are in [`wissel-aandrijving/step/`](wissel-aandrijving/step/).

## Installing the app

You need a Mac with Xcode 16 or newer.

1. Open `Seinhuis/Seinhuis.xcodeproj`.
2. Under *Signing & Capabilities*, choose your own team, and change the bundle
   identifier if Xcode asks for a unique one.
3. Connect your iPhone or iPad and press Run.

The iOS Simulator has no Bluetooth. Use **Bekijk zonder kast** (view without
box) there to try the app in demo mode.

### First settings

Open the settings (sliders icon, top right). For each output in use, set a
name, the pulse length (*draaitijd*, in steps of 10 ms) and the power
(*kracht*). Use **Test rechtdoor** and **Test afbuigen** to try it.

Start with 100 ms and 60%. If the switch does not snap over, raise the power in
steps of 10% first, then the time in steps of 20 ms. Keep pulses short: for the
rest of the pulse the motor stalls against the end stop and gets warm.

## Status

Work in progress.

- The app builds and works in demo mode in the simulator, but has **not yet
  been tested with a real motor box**.
- The left-hand drive has been printed and throws the switch. Whether the
  current lid (rigid, with two hooks) holds over time is not yet known.
- The right-hand version is a mirror image and has never been printed.
- Strength figures in the design are calculated, not tested.

## Repository layout

| Folder | Contents |
|---|---|
| [`Seinhuis/`](Seinhuis/) | SwiftUI app for iPhone and iPad |
| [`wissel-aandrijving/`](wissel-aandrijving/) | The switch drive: design source, print files, STEP files and export scripts |

The drive was designed with Claude's 3D Builds. Its source in
`wissel-aandrijving/bron/` is plain text in the Partdown CAD language. The
program that turns it into print files is not included in this repository, so
`wissel-aandrijving/gereedschap/` only works where that program is installed.
The print and STEP files can be used without it.

## Licenses

- Code (the app and the scripts): [MIT](LICENSE)
- 3D designs in `wissel-aandrijving/`: [CC BY 4.0](wissel-aandrijving/LICENSE)

## Credits

- The motor box's Bluetooth protocol is described in
  [julienrat/Powerbox_Block](https://github.com/julienrat/Powerbox_Block)
  (`docs/protocole.md`). The app is an independent implementation; no code was
  copied.

## Trademarks

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or
endorse this project. Mould King and Power Box are named only to describe
compatibility; this project is not affiliated with them.
