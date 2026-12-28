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

## 2026-12-25 [saved]
Goal: Control a whole train set (Powered Up trains plus switches) from a Mac.
Decisions:
- Electron considered: node-poweredup (uses @stoprocent/noble) drives Powered Up hubs; Powerbox mode is a plain connection, easy in Node.
- A Series box needs advertising; test @stoprocent/bleno first (tools/bleno-test) before choosing Electron or SwiftUI.
- Train position feedback planned via color/distance sensor on trains reading colored track tiles.
- bleno mac drops a start right after a stop (isAdvertising lags); advertise.mjs retries every 20 ms.
Rejected: Time/speed-only train positioning; drifts with battery and curves.
- Tested on the A Series box: both bleno and the Swift advertiser drive it from a Mac, so Electron needs no helper.
Rejected: Assuming "no movement" means a protocol fault; earlier runs failed because the box was off or the wrong box.
Open: Choose Electron or SwiftUI for the Mac train controller.

## 2026-12-25 [saved]
Goal: Alternative for the 新立捷 app (box of unknown brand).
Decisions:
- Added as box kind `xinlijie` in Seinhuis; protocol decoded from scanner captures, works on the real box.
- Its framing matches Mould King / A Series in the J0EK3R BrickController2 fork, with another address and command byte.
Rejected: The BrickController2 fork as is; it lacks this address and command byte.
Open: Record the run time this motor needs.

## 2026-12-25 [saved]
Goal: Design Seinhuis TMS: whole train set from a server, spec in docs/specs.
Decisions:
- Node server with web UI, not Electron: runs on a Raspberry Pi 4/5 in the room, any browser controls it.
- Grid editor with signal-box symbols; plans are repeating step lists; timings per train per block first.
- Sensors later: ESP32 trackside hall sensors or light gates, emitting the same position events as timings.
- Linux Bluetooth: BlueZ D-Bus for noble and advertising first, raw HCI with NOBLE_MULTI_ROLE second, USB dongle last.
Rejected: Electron (not needed once a server exists); Web Bluetooth (cannot advertise); LEGO color sensor (unavailable).
- Spec approved incl. *new* points; part 1 plan in docs/plans/2026-12-25-seinhuis-tms-part1.md (Node 24 native TS, no framework, one shared packet queue).
Open: Execute part 1; Task 1 (two A Series boxes) and Task 8 (Pi Bluetooth option) need the user.

## 2026-12-25 [saved]
Goal: Seinhuis TMS part 1, tasks 2-7 built on branch tms-part1 (worktree .claude/worktrees/tms-part1).
Decisions:
- Advertisers serialize calls themselves; a newer advertise/stop supersedes a pending one ("superseded"), so a stop always wins.
- Hubs: setPower gives up after 2 s without a motor, connect after 15 s; scanning pauses while connecting; listeners re-attached on rediscovery.
- BlueZ advertiser sets a 20 ms interval; BlueZ 5.66 needs bluetoothd --experimental for it (check on the Pi).
Open: Task 1 (two boxes) and Task 8 (hardware check) need the user at home; carry-forward notes in .superpowers/sdd/2026-12-25-seinhuis-tms-part1/carry-forward.md.

## 2026-12-25 20:25 [saved]
Goal: Seinhuis TMS part 1, tasks 9-12 (config, controller, server, web UI) on branch tms-part1.
Decisions:
- Emergency stop accepted without PIN, per spec "reachable from every browser"; all other commands need the PIN.
- WebSocket refuses foreign Origin and any Host except IP literals, localhost, os.hostname() and .local (DNS rebinding).
- Server heartbeat every 5 s; web client reconnects after 15 s of silence.
- Section speeds (parts 2-3): speed class per block (Fast/Normal/Slow/Crawl), per-train percentage per class, 1 s ramp on block entry.
Rejected: braking ahead of a slow block (needs per-train braking time, fragile on timings).
Open: hardware tasks 1, 8, 12 step 5; final review list in .superpowers/sdd/.../carry-forward.md.

## 2026-12-25 21:30 [saved]
Goal: Design Seinhuis TMS part 2 (track editor) on branch tms-part2 from tms-part1.
Decisions:
- 8-direction grid, 8 connection points per cell; curve is a 45° bend, like a signal-box panel.
- Blocks painted by tapping cells; speed class stored per block, train percentages come in part 3.
- Drawing on the Drive page replaces linked switch cards; unlinked switches keep a card.
- Manual switch position stored in layout.json; crossing is one block, one train at a time.
- Editor works by tap only (mouse and touch); draft until Save, version check against concurrent saves.
Rejected: pinch zoom on the drawing (gesture conflicts on iOS); zoom buttons plus browser page zoom instead.
Open: user review of the spec's new detail points; then writing-plans for part 2.

## 2026-12-25 21:50 [saved]
Goal: Plan Seinhuis TMS part 2 (track editor), docs/plans/2026-12-25-seinhuis-tms-part2.md on tms-part2.
Decisions:
- Manual switch positions do not raise layout version, so taps never break an open editor's Save.
- Switch links checked on save only, not on load, so a lost config.json keeps the drawing.
- geometry.ts stays pure (type-only imports) because the web bundle imports it at runtime.
- WebSocket message limit raised from 16 KB to 1 MiB so a 64x64 layout fits.
Open: user's go to execute part 2; part 1 hardware tasks still waiting.

## 2026-12-26 10:50 [saved]
Goal: Build Seinhuis TMS part 2 (track editor) via subagent-driven development.
Decisions:
- Track cells react to click and Enter, not Space; Space stays the app-wide emergency stop.
- Stop-point arrows go in TrackDrawing as an optional `stopPoints` prop, added in Task 8.
- Block colours must come from the 12-colour palette; parseLayout refuses others.
- Editor starts a fresh draft after each save, so baseVersion never goes stale.
Rejected: Space as cell-tap key (would stop all trains and throw a switch at once).
Open: Task 8 waits on Task 3's State.layout; part 1 hardware checks still pending.

## 2026-12-26 11:05 [saved]
Goal: Finish TMS part 2 tasks and record late decisions.
Decisions:
- Leaving the editor by any route (top nav, Settings tab, browser close) asks first; spec line 113 wins over the brief.
- A save refusal only counts while this draft's save is pending; Load/Discard/own save clear it.
- setManualSwitch uses flat x, y; the spec was corrected to match the plan.
Open: final whole-branch review running; by-hand check on Mac/iPad by the user.

## 2026-12-26 12:00 [saved]
Goal: Design pluggable drivers for TMS trains and switches (branch tms-drivers).
Decisions:
- Drivers are repo folders with a pure info.ts plus driver.ts; forms come from driver field lists.
- ESP32 switches over MQTT with an Aedes broker in the server; boards log in, topic rules per board.
- A Series driver owns the one radio; idle packet carries train speeds, output clashes refused.
- Config v2 (devices/trains/switches with settings); part 1 file converted, copy kept as config.v1.json.bak.
Rejected: plain WebSocket to ESP32 (needs board IPs, own offline logic); drivers as npm packages.
Open: spec draft awaits user review; ESP32 firmware is a later part.

## 2026-12-26 15:30 [saved]
Goal: TMS pluggable drivers built on branch tms-drivers (on tms-part2), reviewed ready to merge.
Decisions:
- Drivers live in Seinhuis-TMS/server/src/drivers/<id>/ (pure info.ts + driver.ts); Settings forms come from field lists.
- setSpeed must read its config before its first await; contract test enforces it (old motor stops before configure).
- A Series packets built when sent, so a Stop reaches queued pulses; a pulse on air is never cut short.
- Fields marked tuning (A Series power, ms) keep a switch's position when changed.
- Built-in broker closes boards whose login became invalid, publishing retained offline.
Rejected: TLS for MQTT for now (password plain on LAN).
Open: hand checks (part1 T1/T8, part2 T8 S5, drivers T9 S6); merge order part1→part2→drivers.

## 2026-12-26 17:30 [saved]
Goal: everything not needing hardware done on the TMS stack; part 1 reviewed as a whole.
Decisions:
- Fixes for part 1 code land on tms-drivers (top of stack), not on tms-part1.
- stopAll always passes, also after 5 wrong PINs; PIN change signs out other browsers without auto-resend.
- Hub (re)connect sends 0 first; crash/SIGHUP stops all; backups numbered, never overwritten.
- Only new driver-check problems block an edit; max 8 MQTT logins checked at once.
- Last browser disconnecting keeps trains running (user confirmed 2026-12-26).
Rejected: save acknowledgement in protocol for now (page forgets typed secret at first state).
Open: hand checks incl. hub behaviour on link loss.

## 2026-12-26 19:00 [saved]
Goal: Mould King Power Functions lights on A Series outputs in Seinhuis TMS.
Decisions:
- Lights are a third driver role; the aseries driver holds the output at steady power.
- Rules keyed on a channel (output today, box+output if Task 1 finds addresses), so both outcomes work.
- A light's channel allows no switch, train or second light; without box addresses that leaves two channels total.
- Spec on branch tms-lights (docs/specs/2026-12-26-seinhuis-tms-lights-design.md); its 9 extra choices await user review.
Rejected:
- Dropping train power does not free outputs: no box address means all boxes share A and B.
Open: user review of the lights spec, then the plan; Task 1 box-address test at home.

## 2026-12-26 20:00 [saved]
Goal: Lights and signals spec and plan approved (branch tms-lights).
Decisions:
- Signals added: lights per aspect (stop/go/caution), manual or first-matching rule; stop all sets manual signals to stop.
- Lights stay pluggable: role `light`; MQTT light topics fixed in spec for later ESP32 LEDs.
- Controller syncs wanted vs actual light state, so lights wait for a device to be ready.
- Plan: 12 tasks in docs/plans/2026-12-26-seinhuis-tms-lights.md; switch position word is `turn`, not curved.
Rejected:
- Block-occupancy signal rules before parts 3/4 provide train positions.
Open: execute the plan (subagent-driven) when the user says go.

## 2026-12-26 23:30 [saved]
Goal: Lights and signals built on branch tms-lights; final review ready.
Decisions:
- A lit light moved to another output is switched off on the old one, then on at the new one.
- Stop and go are always offered aspects; caution only with a light, so one-LED signals toggle.
- Lights in a signal cannot be tapped or given a Follow; deleting a device with lights is refused.
Rejected:
- Holding a light change until a running pulse ends: spec says the pulse is resent with the new level.
Open: hand checks (brightness, plug direction, Ctrl-C vs kill -9, two-box test); merge stack.

## 2026-12-26 23:59 [saved]
Goal: Design and start building Seinhuis TMS part 3, the plan runner on timings.
Decisions:
- Trains placed by tapping a stop point; positions in memory only, re-placed after restart or emergency stop.
- Plans step "reverse" only; routes never turn around by themselves.
- Timings per train keyed by block plus ports: block, stop and start times, so switches inside blocks get own times.
- Engine in server/src/engine/ reaches hardware only via EngineHost; pure graph/timing, injected clock.
- Signal rules gain a block reserved/free condition.
Rejected: half-block stop estimate; auto turning at buffers; fixed home blocks.
Open: part 3 build on tms-part3 in progress; hand checks pending at home.

## 2026-12-27 00:30 [saved]
Goal: Part 3 build decisions taken while reviewing tasks 1–5.
Decisions:
- Routes needing one switch both ways (reversing loops) are refused; all switches are set before departure.
- A motorised switch cell without a linked motor stops routing with a clear error, never treated as manual.
- Train saves keep server-stored timings; only class-speed changes mark them stale.
- Timing fallback refuses when stop time is not shorter than block time.
Rejected: setting switches during a leg; trusting browser-sent timings.
Open: tasks 5–13 of part 3 still running on tms-part3.

## 2026-12-27 14:00 [saved]
Goal: Finish part 3 safety rules and start a hardware-free test mode.
Decisions:
- Calibrating trains hold their next block; planned trains wait, placement and other calibrations are refused.
- Held switches accept only their needed position; standing trains lock the switch under them unless its position is unknown.
- Layout saves that drop a block used by a plan or signal are refused (user's choice).
- Test mode: separate data folder, Simulated driver only, estimated plus hand times, 1/2/5/10× clock (user's choices).
- ScaledClock uses one base timer so equal-time timers keep their set order.
Rejected: mixing simulated devices into the real setup; per-timer base setTimeout in ScaledClock.
Open: tms-part3 and tms-sim unmerged; hand checks at home.

## 2026-12-27 16:00 [saved]
Goal: Merge part 3 and test mode; detect plans that wait for each other.
Decisions:
- tms-part3 and tms-sim merged into main locally (user's OK); not pushed.
- Estimated times carry an `estimated` flag; re-estimating replaces only those, measured times stay.
- Circular waits are detected and reported only; trains stay put, the user resolves it (user's choice).
Rejected: auto-stopping the later plan on a circular wait.
Open: tms-deadlock in review; hand checks on real trains at home.

## 2026-12-27 18:00 [saved]
Goal: Part 4 sensors design, small fixes and user guide while the user is away.
Decisions:
- Sensors correct timings (anchor: shift remaining events), do not replace them; braking stays timed.
- Missed sensor: only that train stops, is "lost", keeps its held blocks; plan pauses.
- Unexpected hit: emergency stop for all, except while calibrating or hand driving (ignored).
- Timing check: >15% off between two sensors gives a suggestion; the user accepts or dismisses.
Rejected: sensors replacing timings (needs a sensor before every stop point).
Open: user approval of the extra part 4 choices; 0- vs 1-based cell numbers in messages.

## 2026-12-27 19:30 [saved]
Goal: Merge fixes and guide; start building part 4 sensors.
Decisions:
- Stuck trains are reported per strongly connected group, once per set of trains; no circle listing.
- Part 4 approved as designed; sensors read from state.config, no separate State.sensors.
Rejected: listing every circle with a cap (could hide a circle and flooded reports).
Open: 0- vs 1-based cell numbers in messages vs editor labels.

## 2026-12-27 21:30 [saved]
Goal: Finish, check and merge part 4 sensors; decide cell numbering.
Decisions:
- A hit in an arriving train's target block completes its arrival, never an emergency stop.
- A layout save recomputes the sensor passes of every moving leg; the simulation follows.
- Test-mode speed error is a fixed true speed: accepting a suggestion divides it by the ratio.
- Messages count cells from 1, like the editor; stored data and keys stay 0-based (user's choice).
Rejected: speed error relative to the current times (endless suggestions in test mode).
Open: tms-cells in progress; hand checks at home (rear magnet window, Bluetooth delay).

## 2026-12-27 22:30 [saved]
Goal: ESP32 firmware for hall sensor boards; cell numbers from 1.
Decisions:
- Messages write cells counted from 1 as "3, 5" with a space; "3,5" reads as 3.5 in Dutch.
- Sensor board is an Arduino sketch with PubSubClient; pure pass logic in sensor_logic.h, tested on the Mac.
- Hits are never queued while offline: the server times hits on arrival, a late hit misplaces the train.
- Recommend A1120 (continuous, 3 V, open collector); DRV5032 samples at 5-80 Hz and misses trains.
- Magnets: 4x2 mm fits a 1x1 round underside (4.8 mm); 5x2 mm does not.
Rejected: PlatformIO layout (test folder clashes with src_dir); queuing hits; KY-003 modules (5 V pull-up).
Open: firmware not yet compiled with the ESP32 core or run on a board.

## 2026-12-28 15:10 [saved]
Goal: Xinlijie box (新立捷 app) in Seinhuis TMS.
Decisions:
- A Series and Xinlijie share drivers/broadcastDriver.ts; each driver only gives its outputs and packets.
- One adapter sends one advertisement, so both go through SharedRadio: a change gets 100 ms before another kind's change, paired kinds take turns.
- Run time defaults to 100 ms: 50 ms was too short for the motor tried on the real box.
Rejected: one shared PacketQueue (a train stop would wait for the other kind's pulse, and two stops would overwrite each other).
Result: works on the real Xinlijie box (user, 2026-12-28).
Result: also works with an A Series box paired at the same time, with one stutter, only with a train on each kind, not with switches (user, 2026-12-28).
Open: cause of the stutter, if it comes back.

## 2026-12-28 15:00 [saved]
Goal: Replace the long Settings list with a tree left, chosen item right.
Decisions:
- Folder controller/ renamed to Seinhuis-TMS/ with its own README; clearer name for the TMS part.
- Tree goes down to single items; a train's plan shows with the train, no separate Plans heading.
- All forms stay mounted but hidden; only the editor mounts on demand, so edits survive navigation.
- Narrow screens (<700 px) drill down with Back; Drawing can fold the tree away.
Rejected: ARIA tree widget (buttons in lists work without extra code); a separate editor page.
Open: selection in URL, status marks in tree, search are non-goals for now.

## 2026-12-28 16:30 [saved]
Goal: Settings tree: how a newly saved item gets selected.
Decisions:
- After a New form's save the New form stays shown; the item is selected once the server's state has it, so a refusal stays visible.
- Hardware overview keeps a generic "Add device" form; driver rows get one with that driver chosen.
Rejected: selecting the new id at once (a refused save hid its refusal behind the group overview).

## 2026-12-28 16:00 [saved]
Goal: XC-5 hub (XP Block app, shows up as JG_JMC-B034) in Seinhuis TMS, branch tms-jmc-hub.
Decisions:
- Protocol from brickremote (MIT) and StudRailMaster; no capture of our own needed.
- Own noble instance: node-poweredup strips the listeners of every device it sees.
- No watchdog in the hub: reconnect for two minutes after a loss, each link starts with three stops, in the command for its number of outputs (the short stop started motor F of the XC-5).
- Outputs A/B and C/D share a speed: a train gets a pair of its own. E and F have their own speed.
- The XC-5 has six outputs and needs the longer command: with the short one it had one speed and no E/F. Chosen per device (outputs 6 or 4), as the hub does not tell.
Result: the driver with six outputs works on the real XC-5, and no motor starts on connecting any more (user, 2026-12-28).
Open: try with a Powered Up hub at the same time; which way B and D run; not in the Seinhuis app.
