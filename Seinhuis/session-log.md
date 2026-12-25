## 2026-12-25 09:50 [saved]
Goal: First compile and simulator check of Seinhuis.
Decisions:
- Verify message bytes with a standalone `swiftc` script against KastProtocol.swift; no test target exists, so none added.
- Test UI on the simulator in demo mode only; it has no Bluetooth.
Rejected: Don't treat simulator results as proof of pulse timing or box behaviour.
Open: Real box test still to do; iPad layout unchecked.
Open: Headermap warning (ALWAYS_SEARCH_USER_PATHS) left unfixed; harmless.
