# English codebase, localized app, and A Series broadcast mode

Date: 2026-12-25
Status: approved (including the items marked *new*, reviewed 2026-12-25)

## Goals

1. Everything except the app's own screens is in English: docs, CLAUDE.md files, the
   session log, code comments, Swift names, and file and folder names.
2. The app's screens support Dutch and English. The OS language decides; any other
   language falls back to English. The app name stays "Seinhuis" in every language.
3. Seinhuis can drive the user's "A Serial" motor box, which accepts no Bluetooth
   connection and is controlled by Bluetooth advertisements (what the Power Box app
   calls its broadcast mode). The existing connect mode ("powerbox" boxes) stays.

## Non-goals

- Other broadcast series than A Serial (their encodings are unknown).
- Outputs C and D on an A Serial box. (Corrected 2026-12-28: the box has four outputs; see
  "Protocol: A Series" in `Seinhuis/CLAUDE.md`.)
- Feedback from the box: in broadcast mode nothing comes back.
- Testing CoreBluetooth itself; only the logic around it is unit-tested.
- Migrating settings saved by earlier builds (see Persistence).

## 1. A Series broadcast protocol (reverse-engineered 2026-12-25)

Captured with `Seinhuis/tools/scanner` while Power Box (series "A Serial") drove the box.

- Power Box advertises a list of nine 16-bit service UUIDs and no name.
- On air, 16-bit UUIDs are little-endian, so the 18 payload bytes are each UUID's low
  byte, then its high byte, in list order.
- Bytes 0-15 are data; bytes 16-17 are a CRC-16.
- Stop packet: `19C8 B401 4230 FA27 21C7 94D2 0ABE 86ED E3F9`.
- Pairing packet (sent for about 3.5 s after connecting in Power Box, then the stop
  packet): `19C8 B401 4230 FA27 2123 14D2 8A3E 62ED E739`.
- Command: the high byte of UUID 6 (data byte 11) is `0x94 XOR c`, where
  `c = (nibble(A) << 4) | nibble(B)` and `nibble = (forward ? 0x8 : 0) | step`,
  `step` in 0...7. Stop is `c = 0`.
- Checksum: CRC-16 with polynomial 0x1021, input and output bit-reflected, computed
  over data bytes 0-15 with init 0, then XOR `0x919C`. It reproduces all 11 distinct
  captured packets (stop, pairing, A and B both directions, A at steps 2-7).
- The seven fixed UUIDs were identical in two separate Power Box sessions.

## 2. Architecture

### Packets: `BoxProtocol`
- `BoxProtocol.message(_:)`: unchanged connect-mode message (16 bytes, `FC 0F 01 …`).
- `BoxProtocol.ASeries.pairingPacket: [CBUUID]` and
  `BoxProtocol.ASeries.packet(speeds: [Int]) -> [CBUUID]`: speeds are -100...100 percent
  for A and B; C and D are ignored.
- `BoxProtocol.ASeries.step(percent:) -> Int`: `round(|percent| * 7 / 100)`, clamped to
  0...7, and at least 1 when the percent is not 0.

### Sending: `Advertiser`
- Protocol `Advertiser` with `advertise(_ uuids: [CBUUID])`, `stopAdvertising()`,
  `isReady`, and a callback when an advertisement has started or the state changes.
- `BluetoothAdvertiser` implements it with `CBPeripheralManager`.
- Advertising a list equal to the one already on air reports "started" at once
  without restarting, so repeats cost nothing.

### `MotorBox` (was `Motorkast`)
- New setting `boxKind: BoxKind` (`.aSeries` or `.powerbox`), stored in `UserDefaults`.
  *New:* the default is `.aSeries`, the box the project is built for.
- New status `.pairing`. A Series: **Start** sends the pairing packet for 3.5 s, then
  the stop packet, and the status becomes `.connected` ("Ready"). "Pair again" repeats
  that, for when the box was switched off and on.
- `send()` for A Series advertises `packet(speeds:)`. Pulses start when the advertiser
  reports "started", like the existing rule that a pulse counts from sending.
- The repeat timer and triple stop of connect mode cost nothing in A Series mode,
  because equal packets are not re-advertised.
- Leaving the foreground: stop all, keep advertising the stop packet for 0.5 s, then stop
  advertising (in the background iOS moves service UUIDs to an area the box cannot read).
- Injected for tests: `MotorBox(store: UserDefaults, advertiser: Advertiser, pairingTime:)`.

### Screens
- Settings, top: a box-kind picker, "A Series (no connection)" / "Powerbox (connection)".
- A Series: only outputs A and B are shown, in settings and on the main screen.
- A Series power label: "Power: 60% (step 4)".
- Main screen, A Series: **Start** instead of Search; status "Pairing…", then "Ready";
  "Pair again" while ready. The demo mode stays.

### Debug aids (*new*)
- Keep the `DEBUG` compilation condition for Debug builds.
- Keep showing nameless devices with "Show all Bluetooth devices" (it is tested).
- Remove the device-discovery logging added for diagnosis; keep a short log line when a
  connection fails, in Debug builds only.

## 3. English names

| Dutch | English |
|---|---|
| `Motorkast`, `Motorkast.swift` | `MotorBox`, `MotorBox.swift` |
| `KastProtocol` | `BoxProtocol` |
| `Wissel`, `Wissel.swift` | `TrackSwitch`, `TrackSwitch.swift` |
| `Stand.rechtdoor/.afbuigen` | `Position.straight/.diverging` |
| `GevondenKast` | `FoundBox` |
| `HoofdScherm`, `InstellingenScherm` | `MainScreen`, `SettingsScreen` |
| `VerbindingPaneel`, `WisselPaneel`, `SpoorTekening` | `ConnectionPanel`, `SwitchPanel`, `TrackDrawing` |
| `Thema` | `Theme` |
| `Seinhuis/gereedschap/` | `Seinhuis/tools/` |
| `wissel-aandrijving/` | `switch-drive/` |
| `bron/`, `printbestanden/`, `gereedschap/` | `source/`, `print-files/`, `tools/` |
| `links/`, `rechts/`, `*-links.*`, `*-rechts.*` | `left/`, `right/`, `*-left.*`, `*-right.*` |
| `samenstelling-*`, `wissel-aandrijving-*.3mf` | `assembly-*`, `switch-drive-*.3mf` |
| `exporteer.sh`, `bouw.sh` | `export.sh`, `build.sh` |

Members and locals follow the same rule (`zet(_:op:)` → `set(_:to:)`, `kracht` → `power`,
`duur` → `duration`, `omgekeerd` → `reversed`, and so on).

### Persistence (*new*)
- Switch settings move to the key `switches` with English field names.
- Decoding uses defaults for missing fields, so adding a setting later no longer resets
  everything (fixes the weakness recorded by `WisselTests.ontbrekendVeldLuktNietInTeLezen`).
- Settings under the old key `wissels` are not migrated: the app was only used for
  testing so far. Users see the defaults once.

## 4. Localization

- A String Catalog `Localizable.xcstrings` with English as the source language and a
  Dutch translation for every string; `InfoPlist.xcstrings` for the Bluetooth permission
  text.
- The project's development region becomes `en`; known regions `en`, `nl`, `Base`.
- SwiftUI literals localize automatically; strings built in code (status, messages) use
  `String(localized:)`.
- Track positions in English: "Straight" / "Diverging".

## 5. Error handling

- Bluetooth off or not allowed: same messages as connect mode, for the advertiser too.
- Advertising fails to start: message "Could not start sending", status back to
  disconnected.
- Duplicate UUIDs in one packet (iOS may merge them): checked for all 256 command bytes,
  none occur. A unit test keeps it that way.

## 6. Testing

- Golden tests: the builder reproduces every captured packet exactly.
- Step rounding: 0 → 0, 1% → 1, 60% → 4, 100% → 7, clamping above 100.
- No packet for any of the 256 command bytes contains a duplicate UUID.
- `MotorBox` with a fake advertiser: pairing then stop packet and ready; a pulse
  advertises the right packet and stops after its duration; pulses start only after the
  advertiser reports "started"; stop all; leaving the foreground.
- Localization: every key in the compiled English strings has a Dutch translation.
- Existing tests keep passing after the renames.
- By hand: screenshots in Dutch and English on the simulator; the scanner on the Mac
  shows Seinhuis sending the same packets as Power Box; finally a test with the box.

## 7. Rollout

- The public repo gets the renamed folders in one commit, so links in the README change
  together with the files.
- The README describes both box kinds and how to choose.
