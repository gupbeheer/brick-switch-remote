# Remote LEGO track switches

Throw LEGO track switches with a motor, controlled from an iPhone or iPad. Public on GitHub as `gupbeheer/brick-switch-remote`.

## License and trademarks
- Code (app and scripts): MIT, see `LICENSE`. 3D designs in `switch-drive/`, `mh-b-sensor-holder/`, `d1-mini-housing/` and `track-signal/`: CC BY 4.0, see `switch-drive/LICENSE`.
- Don't use "LEGO" in names of the repo, the app or files. In text it may be used descriptively, with the trademark notice from `README.md`.

## Language
- Everything in the repository is in English: code, comments, docs, file and folder names.
- Only the app's user interface is localized: English (source) and Dutch, in `Seinhuis/Seinhuis/Localizable.xcstrings`. The app name stays "Seinhuis".

## Folders
- `Seinhuis/`: the app that drives the motor box over Bluetooth. See `Seinhuis/CLAUDE.md`.
- `Seinhuis-TMS/`: Seinhuis TMS, a Node server and web page that drives trains and switches. See `Seinhuis-TMS/CLAUDE.md`.
- `switch-drive/`: the 3D-printed housing with motor that throws the switch. See `switch-drive/CLAUDE.md`.
- `mh-b-sensor-holder/`: 3D-printed holder for an MH-B infrared sensor beside the track. Edit `source/`, then run `export.sh`; it uses the CAD program in `switch-drive/`.
- `d1-mini-housing/`: 3D-printed housing for a D1 mini (ESP8266), 6 x 8 studs, to build on. The board test of the current version was printed and passed; the whole housing and the lid are not printed yet. Same way of working as `mh-b-sensor-holder/`; `export.sh` also cuts the board test out of the housing.
- `track-signal/`: 3D-printed Dutch-style signal with three LEDs (green, yellow, red) beside the track, for 3 mm LEDs or, with the files of `source-5mm/` over those of `source/`, 5 mm. Only early heads were printed; lines that started in the air sagged, and the head and cover were redrawn, not printed again yet. After a change, slice the part and look for walls that start in the air. Same way of working as `mh-b-sensor-holder/`.
- `sensor-board/`: ESP32 and ESP8266 firmware (Arduino) that reports track sensors to Seinhuis TMS over MQTT and switches LEDs (signals) for it. `config.h` holds wifi and board passwords and is not committed; `sh sensor-board/test/run.sh` tests the pure logic in `sensor_logic.h`.

## How they fit together
- The app sends a short pulse. The motor pushes the switch's rod to one side with it and then runs into an end stop.
- The motor does not report its position. Only pulse length and power can be set.
- If the stroke or gear ratio of the drive changes, the pulse in the app has to be tuned again.
