# English codebase, localized app, A Series broadcast — Implementation Plan

> **For agentic workers:** executed inline in the session that wrote it (user's choice). Steps use checkbox (`- [ ]`) syntax.

**Goal:** English names and docs everywhere, a Dutch/English app, and broadcast control of the A Serial box.
**Architecture:** Rename first with tests green, then localize, then add `BoxProtocol.ASeries` (pure packet builder), an `Advertiser` protocol with a CoreBluetooth implementation, and an A Series path in `MotorBox` selected by `boxKind`.
**Tech Stack:** Swift 5 mode, SwiftUI, CoreBluetooth, Swift Testing, Xcode 27.3, iOS 17 deployment target (set by Xcode's recommended settings).
**Spec:** `docs/specs/2026-12-25-english-i18n-a-series-design.md`
**Assumptions:**
- The seven fixed UUIDs are not tied to the phone — will NOT work if the box only accepts Power Box's own advertisements; then the box test fails and a new capture is needed.
- CoreBluetooth keeps the order of the advertised service UUID list — will NOT work otherwise; checked by the Mac scanner in Task 9.

## Global Constraints

- App name "Seinhuis" in every language; bundle ID `nl.gupbeheer.seinhuis`.
- English is the source language; Dutch translation for every string; other languages fall back to English.
- Default box kind `.aSeries`. A Series has outputs A and B only.
- Pairing packet for 3.5 s, then the stop packet. Leaving the foreground: stop packet for 0.5 s, then stop advertising.
- Settings key `switches`; missing fields decode to defaults; old key `wissels` ignored.
- No commits or pushes without the user's word.

## Review Focus

- Pressing a switch while pairing: nothing is sent (`canSend` is false while `.pairing`). Test in Task 5.
- Two outputs running at once in A Series: one packet carries both speeds. Test in Task 5.
- Changing box kind while connected or ready: stops all, disconnects or stops advertising, status `.disconnected`. Test in Task 5.
- Bluetooth off while ready in A Series: status `.off(...)`, pulses stopped. Test in Task 5 via fake advertiser state.
- Output C or D in use when switching to A Series: hidden and never sent. Test in Task 5.

## File Structure

- `Seinhuis/Seinhuis/BoxProtocol.swift`: connect-mode message and `BoxProtocol.ASeries`.
- `Seinhuis/Seinhuis/Advertiser.swift`: `Advertiser` protocol and `BluetoothAdvertiser`.
- `Seinhuis/Seinhuis/MotorBox.swift`: state, pulses, both transports.
- `Seinhuis/Seinhuis/TrackSwitch.swift`: per-output settings, `Position`, `BoxKind`.
- `Seinhuis/Seinhuis/MainScreen.swift`, `SettingsScreen.swift`, `Theme.swift`, `SeinhuisApp.swift`.
- `Seinhuis/Seinhuis/Localizable.xcstrings`, `InfoPlist.xcstrings`.
- `Seinhuis/SeinhuisTests/`: `BoxProtocolTests`, `ASeriesTests`, `TrackSwitchTests`, `MotorBoxTests`, `MotorBoxASeriesTests`, `SearchTests`, `LocalizationTests`.

Test command (whole suite, about 4 s): `cd Seinhuis && xcodebuild test -project Seinhuis.xcodeproj -scheme Seinhuis -destination 'platform=iOS Simulator,name=iPhone 17 Pro'`
Single suite: add `-only-testing:SeinhuisTests/<Suite>`.

---

### Task 1: Rename the app code to English

**Files:** rename every Swift file and type per spec §3; update tests to the new names.
**Interfaces:**
- Produces: `MotorBox(store: UserDefaults = .standard)`, `MotorBox.Status` cases `off(String), disconnected, searching, connecting, connected, pairing, demo`, `canSend`, `switches: [TrackSwitch]`, `speeds: [Int]`, `set(_ output: Int, to: Position)`, `stopAll()`, `disconnect()`, `startDemo()`, `search()`, `stopSearching()`, `connect(_: FoundBox)`, `message: String?`, `showAll: Bool`.
- Produces: `TrackSwitch { id, name, inUse, power = 60, duration = 0.1, reversed = false, position: Position? ; output: String; static defaults }`, `enum Position: String, Codable { straight, diverging }`.
- Produces: `FoundBox { id, name, signal, connectable, device; displayName; static shouldShow(name:connectable:showAll:); static displayName(name:id:) }`, `BoxProtocol.message(_ speeds: [Int]) -> Data`, `BoxProtocol.command` (CBUUID).
**Security flag:** none

- [x] Rename with `git mv` (files) and in-file edits; comments to English. `.pairing` is added to `Status` now but unused.
- [x] Persistence: key `switches`; `TrackSwitch.init(from:)` uses `decodeIfPresent` with the defaults; only `id` is required.
- [x] Replace test `ontbrekendVeldLuktNietInTeLezen` with `missingFieldsGetDefaults`: decoding `{"id":2,"name":"Yard"}` gives power 60, duration 0.1, reversed false, inUse false, position nil.
- [x] Remove the discovery debug logging (spec: debug aids); keep `#if DEBUG` print on `didFailToConnect`.
- [x] Run the whole suite. Expected: all tests pass (the 35 existing ones, renamed, plus `missingFieldsGetDefaults`).

### Task 2: Localize the app

**Files:** Create `Seinhuis/Seinhuis/Localizable.xcstrings`, `InfoPlist.xcstrings`; modify the project (`developmentRegion = en`, `knownRegions = (en, nl, Base)`), all screens and `MotorBox` messages; test `LocalizationTests.swift`.
**Interfaces:** Consumes Task 1 names. Produces nothing.
**Security flag:** none

- [x] *Changed while executing:* the code-vs-catalog check is `Seinhuis/tools/check-strings.sh`, because the test process cannot locate the build folder. The unit tests check the catalog's Dutch, the built `nl.lproj`, and the Bluetooth text.
- [x] Test `everyEnglishStringHasDutch`: for every key in the app bundle's `en.lproj/Localizable.strings`, `nl.lproj` has a value that differs from the key or is in an allow list (`"Seinhuis"`, `"STOP"`, `"%lld ms"`-style formats). Test `bluetoothPermissionTextIsLocalized`: `nl.lproj/InfoPlist.strings` contains `NSBluetoothAlwaysUsageDescription`.
- [x] Run it. Expected: FAIL (no `nl.lproj`).
- [x] UI literals in English; `String(localized:)` for status and messages; Dutch translations equal to the current Dutch texts. Bluetooth text EN: "Needed to control the motor box of the track switches."
- [x] Run `LocalizationTests`. Expected: PASS. Then the whole suite (project setting changed): all pass.
- [x] Screenshots in the simulator with `-AppleLanguages (nl)` and `(en)`: both fully translated.

### Task 3: A Series packet builder

**Files:** Modify `BoxProtocol.swift`; test `ASeriesTests.swift`.
**Interfaces:** Produces `BoxProtocol.ASeries.pairingPacket: [CBUUID]`, `BoxProtocol.ASeries.packet(speeds: [Int]) -> [CBUUID]`, `BoxProtocol.ASeries.step(percent: Int) -> Int`, `BoxProtocol.ASeries.outputs = 2`.
**Security flag:** none

- [x] Tests (UUIDs as 4-hex strings, spec §1):
  - `stopPacket`: `packet(speeds: [0,0,0,0])` == `19C8 B401 4230 FA27 21C7 94D2 0ABE 86ED E3F9`.
  - `pairingPacketMatchesCapture`: `19C8 B401 4230 FA27 2123 14D2 8A3E 62ED E739`.
  - `capturedCommands` (arguments, speeds → UUID 6, UUID 9): `[100,0]` → `64D2, 7C5F`; `[-72,0]` (step 5) → `C4D2, 969B`; `[-100,0]` → `E4D2, F60A`; `[0,100]` → `9BD2, 8905`; `[0,-100]` → `93D2, D325`; `[29,0]` (step 2) → `34D2, 093D`; `[43,0]` (step 3) → `24D2, BD7D`; `[57,0]` (step 4) → `54D2, A88E`; `[86,0]` (step 6) → `74D2, C81F`. The other seven UUIDs equal the stop packet's.
  - `steps`: 0→0, 1→1, -1→1, 60→4, 100→7, 150→7.
  - `cAndDIgnored`: `[0,0,100,-100]` == stop packet.
  - `noDuplicateUUIDs`: for every A and B in -7...7 steps, the 9 UUIDs are distinct.
- [x] Run `ASeriesTests`. Expected: FAIL to compile (`ASeries` missing).
- [x] Implement: data bytes are the fixed UUIDs little-endian; byte 11 = `0x94 ^ c`; CRC-16/0x1021 with reflected input and output, init 0, over bytes 0-15, XOR `0x919C`.
- [x] Run `ASeriesTests`. Expected: PASS.

### Task 4: Advertiser

**Files:** Create `Advertiser.swift`.
**Interfaces:** Produces
```swift
protocol Advertiser: AnyObject {
    var delegate: AdvertiserDelegate? { get set }
    var isReady: Bool { get }            // Bluetooth on and allowed
    func advertise(_ uuids: [CBUUID])    // equal to current: reports started at once
    func stopAdvertising()
}
protocol AdvertiserDelegate: AnyObject {
    func advertiserDidStart(_ advertiser: Advertiser)
    func advertiser(_ advertiser: Advertiser, failedWith message: String)
    func advertiserStateChanged(_ advertiser: Advertiser, state: CBManagerState)
}
final class BluetoothAdvertiser: NSObject, Advertiser
```
**Security flag:** none

- [x] Implement with `CBPeripheralManager(delegate:queue: .main)`; created lazily on first `advertise` so the permission prompt only shows when used; `advertise` stops the current advertisement and starts `[CBAdvertisementDataServiceUUIDsKey: uuids]`; delegate calls on `peripheralManagerDidStartAdvertising`.
- [x] Build. Expected: BUILD SUCCEEDED (behavior covered by Task 5 through a fake, and Task 9 on the device).

### Task 5: A Series in MotorBox

**Files:** Modify `MotorBox.swift`, `TrackSwitch.swift` (add `enum BoxKind: String, Codable { aSeries, powerbox }`); test `MotorBoxASeriesTests.swift` with `FakeAdvertiser` (records advertised lists; `start()` triggers `advertiserDidStart`; settable `isReady`).
**Interfaces:**
- Consumes Tasks 1, 3, 4.
- Produces `MotorBox(store:advertiser:pairingTime:)` (defaults `.standard`, `BluetoothAdvertiser()`, `3.5`), `boxKind: BoxKind` (stored under `boxKind`, default `.aSeries`), `availableSwitches: [TrackSwitch]` (A Series: outputs A and B), `startBroadcast()`, `leaveForeground()`.
**Security flag:** none
**Does NOT cover:** feedback from the box; outputs C/D in A Series.

- [x] Tests (pairingTime 0.05):
  - `defaultKindIsASeries`.
  - `startPairsThenReady`: `startBroadcast()` advertises the pairing packet, status `.pairing`, `canSend` false; after 0.2 s the last advertised list is the stop packet and status `.connected`.
  - `noSendingWhilePairing`: `set(0, to: .straight)` during `.pairing` advertises nothing new.
  - `pulseSendsPacketAndStops`: ready, power 60 → advertised `packet(speeds: [60,0,0,0])`; fake reports started; after 0.4 s the last list is the stop packet and position is `.straight`.
  - `pulseWaitsForStarted`: without the started callback, speeds stay set and after 1.2 s the pulse lapses with a message.
  - `bothOutputsInOnePacket`: A straight and B diverging (B duration 1.0) → last list `packet(speeds: [60,-60,0,0])`.
  - `stopAllSendsStop`.
  - `leaveForegroundStopsThenStopsAdvertising`: stop packet advertised, `stopAdvertising` called after about 0.5 s.
  - `switchingKindStops`: ready A Series → `boxKind = .powerbox` → status `.disconnected`, advertising stopped.
  - `bluetoothOffWhileReady`: fake state `.poweredOff` → status `.off(...)`, speeds zero.
  - `onlyAAndBInASeries`: switch C in use → `availableSwitches` has ids [0,1] only.
- [x] Run `MotorBoxASeriesTests`. Expected: FAIL to compile.
- [x] Implement; `send()` branches on `boxKind`; `startPulses()` runs from `advertiserDidStart`.
- [x] Run `MotorBoxASeriesTests`, then `MotorBoxTests` (existing users of `MotorBox`). Expected: PASS.

### Task 6: Screens

**Files:** `MainScreen.swift`, `SettingsScreen.swift`, `SeinhuisApp.swift` (calls `leaveForeground()`), `Localizable.xcstrings`.
**Interfaces:** Consumes Task 5. Produces nothing.
**Security flag:** none

- [x] Settings: picker "Box" with "A Series (no connection)" / "Powerbox (connection)"; A Series shows only A and B; power label "Power: %lld%% (step %lld)" in A Series.
- [x] Main screen A Series: "Start", "Pairing…", "Ready", "Pair again"; demo stays.
- [x] Dutch translations for all new strings; run `LocalizationTests`. Expected: PASS.
- [x] Simulator screenshots, Dutch and English, A Series and Powerbox settings: correct texts, only A/B for A Series.

### Task 7: Repository renames

**Files:** `wissel-aandrijving/` → `switch-drive/` and inside it per spec §3; `Seinhuis/gereedschap/` → `Seinhuis/tools/` (`bouw.sh` → `build.sh`, English output strings in the scanner); `switch-drive/tools/export.sh` with the new paths and names; `.gitignore` files.
**Interfaces:** none.
**Security flag:** none

- [x] `git mv` tracked files; plain `mv` for the untracked `.3d-builds/` along with its folder.
- [x] Run `switch-drive/tools/export.sh /private/tmp/…/export-check`. Expected: all `ok` lines, files named `*-left.*`/`*-right.*`, `switch-drive-*.3mf`, `assembly-*.step`.
- [x] `Seinhuis/tools/scanner/build.sh`. Expected: "Done: …/scanner".

### Task 8: Docs in English

**Files:** `README.md`, `CLAUDE.md`, `Seinhuis/CLAUDE.md`, `switch-drive/CLAUDE.md`, `switch-drive/LICENSE`, `Seinhuis/session-log.md`.
**Interfaces:** none.
**Security flag:** none

- [x] Translate; update every path; README describes both box kinds, the A Series findings in short, and the scanner. CLAUDE.md protocol section adds spec §1 and the iOS 17 target.
- [x] Check: `git grep -n -i -E "\b(de|het|een|wissel|kast|niet)\b" -- ':!*.xcstrings'` finds only intended Dutch (none expected); every relative link in README resolves.

### Task 9: Verify

- [x] Whole suite. Expected: all pass.
- [x] Release build for the device without signing. Expected: BUILD SUCCEEDED, no Swift warnings.
- [ ] Ask the user to run Seinhuis (A Series) on the iPhone with the Mac scanner running: Start, then A straight. Expected: pairing packet, stop packet, and `64D2`/`7C5F` in the command, identical to Power Box.
- [ ] Ask the user to test with the box.
