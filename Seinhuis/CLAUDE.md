# Seinhuis

iPhone and iPad app (SwiftUI, iOS 17+, Xcode 16+) that throws LEGO track switches with a Bluetooth motor box. Public, under the MIT license (`../LICENSE`).

## Goal
- A motor runs briefly (a pulse) to throw a switch and stops by itself. No back and forth.
- Replaces the "Power Box" app (App Store id1613357195) for this purpose.
- The drive is 3D-printed, with a Mould King motor.

## Status (25 December 2026)
- Builds with Xcode 27.3; tests pass on the iPhone 17 Pro simulator.
- Two box kinds, chosen in settings (default A Series). Tested on a real A Series box: pairing and both directions work. The scanner showed iOS keeps the order of the service UUIDs.
- The Powerbox connect mode has never been tried on a real box. The iPad layout is unchecked.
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

## Rules
- Tests create `MotorBox(store:advertiser:pairingTime:)` with their own `UserDefaults` and a `FakeAdvertiser`; never `.standard` in tests.
- UI text is English in the code; every new text needs a Dutch translation in `Localizable.xcstrings`.
- The simulator has no Bluetooth; use demo mode ("View without a box") there. The user picks their own team under Signing & Capabilities to install on a device.

## Files
- `BoxProtocol.swift`: Powerbox message and `BoxProtocol.ASeries` packets
- `Advertiser.swift`: Bluetooth advertising for the A Series
- `MotorBox.swift`: state, pulses, stop, both box kinds
- `TrackSwitch.swift`: settings per output, `Position`, `BoxKind`
- `Theme.swift`: colors and button titles
- `MainScreen.swift`, `SettingsScreen.swift`: screens (on iPad the switches sit in a grid, with larger drawings and buttons)

## Protocol: A Series ("A Serial" in the Power Box app)
Reverse-engineered from the Power Box app with `tools/scanner`; details in `../docs/specs/2026-12-25-english-i18n-a-series-design.md`.
- No connection: the box listens to advertisements with nine 16-bit service UUIDs. Only works with the app in the foreground.
- After Start: pairing packet for 3.5 s, then the stop packet.
- Stop: `19C8 B401 4230 FA27 21C7 94D2 0ABE 86ED E3F9`. Pairing: `19C8 B401 4230 FA27 2123 14D2 8A3E 62ED E739`.
- Command: high byte of UUID 6 = `0x94 XOR (nibble(A) << 4 | nibble(B))`, nibble = forward bit 8 + step 0-7.
- UUID 9: CRC-16 (poly 0x1021, reflected, init 0) over the 16 data bytes as sent (little-endian), XOR `0x919C`.
- Outputs A and B only.

## Protocol: Powerbox (connection)
Source: https://github.com/julienrat/Powerbox_Block (`docs/protocole.md`)
- Device name `powerbox`; write to `0000ffa1-0002-1000-8000-00805f9b34fb` (note the `0002`).
- 16 bytes: `FC 0F 01 A B C D`, 8 zeros, checksum (sum of the first 15 bytes, modulo 256).
- Per output: bit 7 = direction, bits 0-6 = speed 0-127.
- Stop all: `FC0F010000000000000000000000000C`
- The box accepts only one connection at a time.
