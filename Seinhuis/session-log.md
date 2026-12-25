## 2026-12-25 09:50 [saved] [superseded by 2026-12-25 10:45]
Goal: First compile and simulator check of Seinhuis.
Decisions:
- Verify message bytes with a standalone `swiftc` script against KastProtocol.swift; no test target exists, so none added.
- Test UI on the simulator in demo mode only; it has no Bluetooth.
Rejected: Don't treat simulator results as proof of pulse timing or box behaviour.
Open: Real box test still to do; iPad layout unchecked.
Open: Headermap warning (ALWAYS_SEARCH_USER_PATHS) left unfixed; harmless.

## 2026-12-25 10:45 [saved]
Goal: Automated tests for Seinhuis; public repo set up.
Decisions:
- Swift Testing target `SeinhuisTests`, run on a real simulator; replaces the earlier standalone swiftc check.
- `Motorkast(opslag:)` injects UserDefaults so tests never touch the app's own settings.
- Bluetooth send path left untested; needs CoreBluetooth behind a protocol, user chose not to.
- Repo public as gupbeheer/brick-switch-remote: MIT code, CC BY 4.0 designs, no "LEGO" in names.
Rejected: CI on GitHub Actions (user chose local only).
Open: Box not found when scanning; check Power Box closed, name filter, nameless devices.
Open: Xcode raised deployment target to iOS 17; docs still say 16.

## 2026-12-25 12:10 [saved]
Goal: English repo, Dutch/English app, A Series broadcast support.
Decisions:
- A Series box driven by advertisements; protocol reverse-engineered, golden tests from Power Box captures.
- Box kind in settings, default A Series (outputs A/B only); Powerbox connect mode kept.
- English source strings in Localizable.xcstrings with Dutch; app follows device language, else English.
- Settings key `switches` with per-field defaults; old Dutch settings deliberately not migrated.
- iOS 17 pinned as deployment target (two-parameter onChange).
Rejected: Unit test reading .stringsdata; test process can't find the build folder, use tools/check-strings.sh.
Open: Done 2026-12-25: scanner confirmed UUID order and the A Series box works. Powerbox mode untested.
