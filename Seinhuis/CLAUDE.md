# Seinhuis

iPhone and iPad app (SwiftUI, iOS 17+, Xcode 16+) that drives LEGO trains and throws track switches with Bluetooth motor boxes. Public, under the MIT license (`../LICENSE`).

## Goal
- A motor runs briefly (a pulse) to throw a switch and stops by itself. No back and forth.
- Replaces the "Power Box" app (App Store id1613357195) for this purpose.
- The drive is 3D-printed, with a Mould King motor.

## Status (25 December 2026)
- Builds with Xcode 27.3; tests pass on the iPhone 17 Pro simulator.
- Several boxes and trains (1 January 2027, [spec](../docs/specs/2027-01-01-seinhuis-boxes-trains-design.md)): work on the real A Series and Xinlijie boxes, also both at once (user, 1 January 2027).
- Powered Up and XP Block hubs (1 January 2027): work on the real hubs (user, 2 January 2027). The messages are those of Seinhuis TMS.
- Broadcast kinds and Powerbox (default A Series). Tested on a real A Series box: pairing and both directions work. The scanner showed iOS keeps the order of the service UUIDs.
- The Xinlijie mode works on the real box (25 December 2026). The motor used there needed a longer run time than the 50 ms default; the value was not recorded.
- The Powerbox connect mode has never been tried on a real box. The iPad layout was only looked at in the simulator.
- With everything connected, an A Series box sometimes did not push a switch far enough (user, 2 January 2027). A search never ended then. Searches now end after a minute and pause during a pulse, and since then it throws every time (user, 2 January 2027).
- While pairing or ready the app keeps the screen on (`MotorBox.keepsScreenOn`): with the screen locked iOS stops advertising and the box switches itself off.
- The real pulse on the air is somewhat longer than set: switching advertisements takes time. The scanner (about 300 ms resolution) can't measure it.
- Tested setting on the A Series box with the left drive: 60% power and 50 ms run time throws the switch.
- The drive's stroke is about 83 degrees (roughly 60 ms at 60% without load). After that the motor stalls against the end stop, so keep pulses short.

## Commands
- Build: `xcodebuild -project Seinhuis.xcodeproj -scheme Seinhuis -destination 'generic/platform=iOS Simulator' build`
- Tests (Swift Testing, `SeinhuisTests/`; needs a real simulator, not a `generic/` destination):
  `xcodebuild test -project Seinhuis.xcodeproj -scheme Seinhuis -destination 'platform=iOS Simulator,name=iPhone 17 Pro'`
- Texts: `tools/check-strings.sh` lists texts in the code that are missing from `Localizable.xcstrings`. Run it after changing UI text and add the Dutch translation.
- Mac Bluetooth scanner: `tools/scanner/build.sh`, then the user runs `tools/scanner/scanner [min RSSI]` in Terminal. It crashes when started from Claude's shell (no Bluetooth permission there).
- bleno advertising test (can Node drive the A Series box from a Mac?): in `tools/bleno-test`, `npm install`, then `node advertise.mjs selftest` (no Bluetooth). The user runs `node advertise.mjs box [A|B|C|D] [percent] [ms]` or `node advertise.mjs stop [seconds]` in Terminal. A Mac doesn't see its own advertisements: check with the box or a scanner on another device. Works on the real A Series box (25 December 2026), both directions. bleno's mac binding drops a start right after a stop, so the script retries; each switch costs 20-30 ms on the air.
- Mac advertiser (Swift, sends exactly what the app sends, built with `Seinhuis/BoxProtocol.swift`): `tools/advertiser/build.sh`, then the user runs `tools/advertiser/advertiser box [aseries|xinlijie] [A-D] [percent] [ms]` in Terminal. Works on the real A Series box; a switch costs about 1 ms.

## Rules
- Tests create `Boxes(store:advertiser:pairingTime:)` with `emptyStore()`, or one `MotorBox(settings:advertiser:pairingTime:)`, always with a `FakeAdvertiser`, and a `FakeLink` for boxes with a connection; never `.standard` in tests.
- UI text is English in the code; every new text needs a Dutch translation in `Localizable.xcstrings`.
- The simulator has no Bluetooth; use demo mode ("View without a box") there. The user picks their own team under Signing & Capabilities to install on a device.

## Files
- `BoxProtocol.swift`: Powerbox message, `BoxProtocol.ASeries` and `BoxProtocol.Xinlijie` packets
- `HubProtocol.swift`: messages of Powered Up and XP Block hubs
- `BoxLink.swift`: the Bluetooth connection of one box (`BoxLink` protocol, real one `BluetoothLink`)
- `Advertiser.swift`: Bluetooth advertising for the A Series and Xinlijie
- `SharedAdvertiser.swift`: lets the broadcast boxes take turns on the one advertisement
- `Boxes.swift`: the list of boxes, saving, and what concerns all of them (STOP, demo, background)
- `MotorBox.swift`: one box: connection, speeds, pulses, stop, all box kinds
- `BoxSettings.swift`: what is saved of a box, `BoxKind`, `OutputUse`, and taking over the settings of the version with one box
- `TrackSwitch.swift`, `Train.swift`: settings of what an output drives
- `Theme.swift`: colors and button titles
- `MainScreen.swift`, `SettingsScreen.swift`: screens (on iPad the trains and switches sit in a grid, with larger drawings and buttons)

## Protocol: A Series ("A Serial" in the Power Box app)
Reverse-engineered from the Power Box app with `tools/scanner`; details in `../docs/specs/2026-12-25-english-i18n-a-series-design.md`.
- No connection: the box listens to advertisements with nine 16-bit service UUIDs. Only works with the app in the foreground.
- After Start: pairing packet for 3.5 s, then the stop packet.
- Stop: `19C8 B401 4230 FA27 21C7 94D2 0ABE 86ED E3F9`. Pairing: `19C8 B401 4230 FA27 2123 14D2 8A3E 62ED E739`.
- Command: high byte of UUID 6 = `0x94 XOR (nibble(A) << 4 | nibble(B))`, nibble = forward bit 8 + step 0-7.
- UUID 9: CRC-16 (poly 0x1021, reflected, init 0) over the 16 data bytes as sent (little-endian), XOR `0x919C`.
- Outputs C and D: low byte of UUID 7 = `0xBE XOR (nibble(C) << 4 | nibble(D))`. Not captured, but both work on the real box (28 December 2026). Worked out by descrambling: the A Series uses the Xinlijie scramble two bytes further on, which makes the bytes after the A/B byte zero in the stop packet and `80 80` in the pairing packet.
- Some combinations with C or D repeat a UUID (C alone at 100% forward), which iOS and macOS drop; `packet(speeds:)` then lowers the last running output by one step.

## Protocol: Xinlijie (box of the "新立捷" app, App Store id6618140585)
Decoded from four `tools/scanner` captures of that app (25 December 2026).
- No connection, like the A Series, but thirteen 16-bit service UUIDs.
- After Start: pairing packet for 3.5 s (the original app: about 1.5 s), then the stop packet.
- Stop: `08F9 E249 5AC7 7C44 9B53 8AEC B96D 03B5 A92D AAEE 1514 1716 1918`. Pairing: `08F9 E249 5AC7 7C44 9BCB 8AEC B96D DFB5 3125 1312 1514 1716 1918`.
- Descrambled: address `C6 C5 C4 C3 C2`, command data `3D 0F 52 A B C D c5 c6 22`, pairing data `A5 0F 52 80 80 80 80 5C`. Speed: `80` = stop, `FF` / `01` = full forward / backward. Same framing as Mould King 6.0, other address and command byte. `0F 52` may be an ID of the phone or app.
- On the air, speed XOR a fixed byte: A = high byte of UUID 6 (`0x0A`), B = low byte of UUID 7 (`0xED`), C = high byte of UUID 7 (`0x39`), D = low byte of UUID 8 (`0x35`). All four were captured.
- UUID 10: the A Series CRC over the first 18 bytes, XOR `0xDA20`. UUIDs 11-13 are filler.
- Some combinations of speeds give a repeated UUID, which iOS drops; `packet(speeds:)` then lowers the last running output by one step.

## Hubs (Powered Up, XP Block)
- XP Block protocol and sources: `../Seinhuis-TMS/server/src/hardware/jmc.ts`. Powered Up: service `1623`, characteristic `1624`, "port output command" per port, as `hubs.ts` there.
- Never send the XP Block message for four outputs to a hub with six, not even a stop: motor F started. The hub does not tell how many it has, so it is a setting (default 6), locked while connected.
- Motors keep running when the link drops. So: three confirmed stops before a link counts as connected, reconnecting for two minutes after a loss, and disconnecting only after the stop was confirmed.
- The state is repeated every 0.2 s, also at a standstill: an XP Block hub that hears nothing goes to sleep.
- XP Block outputs A/B and C/D share a speed (`BoxKind.partner`): no train next to anything else, and pulses of two switches take turns.

## Protocol: Powerbox (connection)
Source: https://github.com/julienrat/Powerbox_Block (`docs/protocole.md`)
- Device name `powerbox`; write to `0000ffa1-0002-1000-8000-00805f9b34fb` (note the `0002`).
- 16 bytes: `FC 0F 01 A B C D`, 8 zeros, checksum (sum of the first 15 bytes, modulo 256).
- Per output: bit 7 = direction, bits 0-6 = speed 0-127.
- Stop all: `FC0F010000000000000000000000000C`
- The box accepts only one connection at a time.
