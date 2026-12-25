# brick-switch-remote

Throw toy-train track switches from an iPhone or iPad. A 3D-printed drive clips
next to a plastic LEGO® train switch (53404 / 53407); a small motor pushes the
switch's own rod over with a short pulse sent over Bluetooth.

The project documentation is in Dutch.

| Folder | What |
|---|---|
| [`Seinhuis/`](Seinhuis/) | SwiftUI app for iPhone and iPad (iOS 16+). Sends the pulse to a "powerbox"-type Bluetooth motor box. |
| [`wissel-aandrijving/`](wissel-aandrijving/) | The 3D-printed switch drive: Partdown CAD source, 3MF/STL print files and STEP files, left and right. |

## Status

Work in progress. The app builds and runs in demo mode in the iOS Simulator but
has not yet been tested with a real motor box. The left-hand drive has been
printed and throws the switch; the right-hand version has never been printed.

## Licenses

- Code (the app and the scripts): [MIT](LICENSE)
- 3D designs in `wissel-aandrijving/`: [CC BY 4.0](wissel-aandrijving/LICENSE)

## Credits

- Bluetooth protocol of the motor box as described in
  [julienrat/Powerbox_Block](https://github.com/julienrat/Powerbox_Block) (`docs/protocole.md`).
  The app is an independent implementation; no code was copied.

## Trademarks

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or
endorse this project. Mould King and Power Box are named only to describe
compatibility; this project is not affiliated with them.
