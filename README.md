# brick-switch-remote

Throw toy-train track switches from an iPhone or iPad.

A small 3D-printed drive clips onto the baseplate next to a plastic LEGO® train
switch. A motor inside turns a gear that moves a slider, and the slider pushes
the switch's own rod over. The switch itself is not modified: only its lever is
taken off. The iOS app **Seinhuis** (Dutch for *signal box*) sends a short
motor pulse over Bluetooth, and the motor stops by itself. The app is in
English and Dutch and follows the language of the device.

## How it works

1. You tap **Straight** or **Diverging** in the app.
2. The app tells a Bluetooth motor box to run one output for a short time
   (default 50 ms at 60% power), then sends stop.
3. The motor turns about 83 degrees, the slider moves about 6 mm, and the
   switch snaps over.

The motor does not report its position. Only pulse length and power can be set,
per output.

## Motor boxes

The app supports two kinds of box that work with the *Power Box* app. Choose
yours under **Settings > Box**.

| Box | In the Power Box app | How the app talks to it | Outputs |
|---|---|---|---|
| **A Series** (default) | "A Serial" | Bluetooth advertising, no connection | A and B |
| **Powerbox** | a box named `powerbox` | Bluetooth connection | A to D |

With an A Series box, switch the box on, close the Power Box app, and tap
**Start** in Seinhuis. The app pairs for a few seconds and then shows
**Ready**.

Keep in mind how an A Series box behaves:

- **The screen stays on** while Seinhuis is pairing or ready. iOS can only
  send these Bluetooth signals while the app is on screen, and the box switches
  itself off after a while when it hears nothing. Tap **Stop** to let the
  screen lock again.
- **When Seinhuis goes to the background** (another app, or the side button),
  it stops the motors and stops sending. Tap **Start** again when you return.
- **The app can't tell whether the box is on.** The box only listens and sends
  nothing back, so if it has switched itself off or is out of range, Seinhuis
  still shows **Ready**. If nothing moves, switch the box on and tap
  **Pair again**.

With a Powerbox the app keeps a connection, notices when it is lost and says
so; the screen locks as usual.

The A Series protocol was worked out by recording the Power Box app's
advertisements with the Mac scanner in [`Seinhuis/tools/scanner/`](Seinhuis/tools/scanner/).
The packets Seinhuis sends match those recordings, and they work with a real
A Series box.

## What you need

| Item | Notes |
|---|---|
| Plastic LEGO train switch | 53407 (left) or 53404 (right) |
| LEGO gear, 8 teeth | 3647 or 10928 |
| LEGO axle, 2 studs long | 32062 |
| LEGO plate 2x4 | 3020, under the open end of the drive |
| Mould King M motor | Size of a LEGO Power Functions M motor |
| Bluetooth motor box | An "A Serial" or "powerbox" box that works with the *Power Box* app, see [Motor boxes](#motor-boxes) |
| iPhone or iPad | iOS 17 or newer |
| 3D printer | PETG, 0.2 mm layers, no supports |

## Printing the drive

Print files are in [`switch-drive/print-files/`](switch-drive/print-files/),
in `left/` (left switch) and `right/` (right switch). Each part comes as 3MF
(with walls, infill and orientation set) and as STL. `switch-drive-*.3mf`
holds all parts together.

| Part | Walls | Infill | PETG | Size on the bed (mm) |
|---|---|---|---|---|
| `base` | 3 | 25% | about 23 g | 80 x 32 x 31 |
| `lid` | 3 | 25% | about 12 g | 78.8 x 40.3 x 33.8 |
| `slider` | 4 | 60% | about 3 g | 33.8 x 20.8 x 14.4 |

Print the base first and check that it fits on your track. STEP files for
editing in other CAD programs are in [`switch-drive/step/`](switch-drive/step/).

## Installing the app

You need a Mac with Xcode 16 or newer.

1. Open `Seinhuis/Seinhuis.xcodeproj`.
2. Under *Signing & Capabilities*, choose your own team, and change the bundle
   identifier if Xcode asks for a unique one.
3. Connect your iPhone or iPad and press Run.

The iOS Simulator has no Bluetooth. Use **View without a box** there to try
the app in demo mode.

### First settings

Open the settings (sliders icon, top right) and choose your box. For each
output in use, set a name, the pulse length (*Run time*, in steps of 10 ms) and
the power. Use **Test straight** and **Test diverging** to try it.

An A Series box has eight speed steps per direction, so the power is rounded to
a step; the settings show it, for example "60% (step 4)".

Start with the default, 50 ms and 60%: that works with the left drive on an A Series box. If the switch does not snap over, raise the power in
steps of 10% first, then the time in steps of 20 ms. Keep pulses short: for the
rest of the pulse the motor stalls against the end stop and gets warm.

## Status

Work in progress.

- The app works with a real A Series box. The Powerbox mode has not been
  tried on a real box.
- The left-hand drive has been printed and throws the switch. Whether the
  current lid (rigid, with two hooks) holds over time is not yet known.
- The right-hand version is a mirror image and has never been printed.
- Strength figures in the design are calculated, not tested.

## Repository layout

| Folder | Contents |
|---|---|
| [`Seinhuis/`](Seinhuis/) | SwiftUI app for iPhone and iPad |
| [`switch-drive/`](switch-drive/) | The switch drive: design source, print files, STEP files and export scripts |
| [`docs/`](docs/) | Design notes, including the A Series protocol |

The drive was designed with Claude's 3D Builds. Its source in
`switch-drive/source/` is plain text in the Partdown CAD language. The
program that turns it into print files is not included in this repository, so
`switch-drive/tools/` only works where that program is installed.
The print and STEP files can be used without it.

## Licenses

- Code (the app and the scripts): [MIT](LICENSE)
- 3D designs in `switch-drive/`: [CC BY 4.0](switch-drive/LICENSE)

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
