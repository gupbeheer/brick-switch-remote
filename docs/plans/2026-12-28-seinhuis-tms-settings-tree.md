# Seinhuis TMS Settings Tree Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the long Settings list and its two tabs with a tree on the left and the chosen item on the right.
**Architecture:** A pure `tree.ts` builds the rows from the state and resolves a selection. The existing forms move unchanged to `settings/forms.tsx`. `Settings.tsx` holds the selection and renders every panel mounted but `hidden` except the chosen one; only the track editor is mounted on demand behind `mayLeaveEditor`. Below 700 px a drill-down shows the tree or the item.
**Tech Stack:** Vite 8 + React 19, Vitest + Testing Library (jsdom), styles in `web/index.html`.
**Spec:** docs/specs/2026-12-28-seinhuis-tms-settings-tree-design.md
**Assumptions:** Assumes every New form makes its item's id in the page with `newId()` — will NOT select a new item whose id the server makes (none does now). Assumes `window.matchMedia` may be missing (jsdom): treated as a wide screen.

## Global Constraints
- Everything in English except the UI, which is localized in English (source) and Dutch (`web/src/i18n/en.json`, `nl.json`); every new key goes in both.
- No "LEGO" in file names.
- Tests never touch Bluetooth; never run `npm start` or `dev:server`. Test mode (`SIMULATE=1`) with a scratch `DATA_DIR` is allowed.
- Forms keep their fields, labels, `aria-label`s, buttons and refusals; existing test assertions stay as they are.
- Selection ids exactly: `hardware`, `driver:<driverId>`, `device:<id>`, `newDevice:<driverId>`, `layout`, `drawing`, `switches`, `switch:<id>`, `newSwitch`, `lights`, `light:<id>`, `newLight`, `signals`, `signal:<id>`, `newSignal`, `sensors`, `sensor:<id>`, `newSensor`, `trains`, `train:<id>`, `newTrain`, `system`, `margin`, `pin`. Start: `hardware`.
- Narrow screen: `(max-width: 699px)`. Tree column about 14rem; Settings page up to about 64rem wide.
- New labels (en / nl): `settingsSections` "Settings sections" / "Onderdelen van de instellingen"; `hardware` "Hardware" / "Hardware"; `layout` "Layout" / "Baan"; `drawing` "Drawing" / "Tekening"; `system` "System" / "Systeem"; `newDevice` "New device" / "Nieuw apparaat"; `back` "← Back" / "← Terug"; `hideList` "Hide list" / "Lijst verbergen"; `showList` "Show list" / "Lijst tonen". Reuse existing keys where they exist (`switches`, `lights`, `signals`, `sensors`, `trains`, `safetyMargin`, `pin`, `newTrain`, `newSwitch`, `newLight`, `newSensor`, `newSignal`, `unnamed`, `switch`, `light`, `sensor`, `signal`). Remove `tabGeneral` and `tabTrack`.

## Review Focus
- A selected item deleted in another browser: the page shows its group and does not crash or show an empty column.
- Saving a New form that the server refuses: the New form stays shown with its refusal; nothing is selected; a later accepted save of the same form selects the new item.
- Leaving Drawing with unsaved changes by a tree row, a Back button or the Drive button: asks once, and stays when cancelled.
- A hidden form must not be reachable by Tab or by screen readers (`hidden`, not only CSS).
- Narrow screen after a rotation from wide to narrow: shows the item that was selected, with Back.

---

### Task 1: The tree model

**Files:** Create `Seinhuis-TMS/web/src/settings/tree.ts`; Test `Seinhuis-TMS/web/src/settings/tree.test.ts`

**Interfaces:**
- Consumes: `State` from `server/src/controller.ts`; `t` from `i18n/i18n.ts`.
- Produces:
  - `type Selection = string`
  - `interface Row { id: Selection; label: string; children?: Row[] }`
  - `function settingsRows(state: State): Row[]` — the tree of the spec, in that order; group rows have `children`.
  - `function groupOf(id: Selection): Selection` — `device:*`, `driver:*` → `hardware`; `newDevice:<d>` → `driver:<d>`; `switch:*`, `newSwitch` → `switches` (same for lights, signals, sensors); `drawing`, `switches`, `lights`, `signals`, `sensors` → `layout`; `train:*`, `newTrain` → `trains`; `margin`, `pin` → `system`; top-level ids → themselves.
  - `function shown(rows: Row[], id: Selection): Selection` — `id` if a row has it, else `shown(rows, groupOf(id))`.
  - `function findRow(rows: Row[], id: Selection): Row | undefined`
  - `const driverName = (id: string) => t(\`drivers.${id}.name\`)` (moved here from `pages/Settings.tsx`).

**Security flag:** none

**Does NOT cover:** what a selection renders (Task 4).

- [x] **Step 1: Write failing tests** (with the `state()` helper copied from `pages/Settings.test.tsx`):
  - top rows are `hardware`, `layout`, `trains`, `system` with labels "Hardware", "Layout", "Trains", "System";
  - `hardware` has one `driver:<id>` row per `state.drivers` entry, each with its devices as `device:<id>` (label = device name, or the driver name when empty) and last `newDevice:<id>` "New device";
  - `layout` children are `drawing`, `switches`, `lights`, `signals`, `sensors`; `switches` holds `switch:s1` "Yard entry" then `newSwitch`; an unnamed switch is labelled "Switch", unnamed light "Light", sensor "Sensor", signal "Signal", train "Unnamed";
  - `trains` holds `train:<id>` rows then `newTrain`; `system` holds `margin`, `pin`;
  - `shown(rows, 'switch:gone')` is `switches`; `shown(rows, 'device:gone')` is `hardware`; `shown(rows, 'newDevice:nope')` is `hardware`; `shown(rows, 'train:t1')` is `train:t1` when present;
  - labels are Dutch after `setLanguage('nl')` ("Baan", "Systeem", "Nieuw apparaat"), as `i18n.test.ts` does.
- [x] **Step 2:** `npx vitest run web/src/settings/tree.test.ts` (from `Seinhuis-TMS/`) → FAIL, module not found.
- [x] **Step 3:** implement; add the new en/nl keys of Global Constraints that this task uses (`hardware`, `layout`, `drawing`, `system`, `newDevice`).
- [x] **Step 4:** same command → PASS; `npx vitest run web/src/i18n` → PASS (both files have the same keys).
- [x] **Step 5:** `git add web/src/settings/tree.ts web/src/settings/tree.test.ts web/src/i18n/en.json web/src/i18n/nl.json && git commit -m "Settings tree: rows and selection"`

### Task 2: Move the forms out of Settings.tsx

**Files:** Create `Seinhuis-TMS/web/src/settings/forms.tsx`; Modify `Seinhuis-TMS/web/src/pages/Settings.tsx`

**Interfaces:**
- Consumes: `driverName` from `settings/tree.ts`.
- Produces (exported from `forms.tsx`, bodies moved as they are): `Replies`, `DeviceForm`, `NewDeviceForm`, `DriverSettingsForm`, `ItemForm`, `ITEMS`, `type ItemRole`, `formKey`, `EstimateForm`, `SpeedErrorForm`, `SignalForm`, `PlanForm`, `MarginForm`, `PinForm` (the inline PIN form of `Hardware`, as a component `PinForm({ hasPin, send })`). `Settings.tsx` keeps rendering the same long page from these.

**Security flag:** none

This is a pure move (refactoring): no behavior change, no test changes.

- [x] **Step 1:** `npx vitest run web/src/pages` → PASS (baseline).
- [x] **Step 2:** move the code; `Settings.tsx` imports it.
- [x] **Step 3:** `npx vitest run web/src/pages` → PASS, same test count; `npx tsc -p web` → no errors.
- [x] **Step 4:** `git add web/src/settings/forms.tsx web/src/pages/Settings.tsx && git commit -m "Settings: move the forms to settings/forms.tsx"`

### Task 3: New forms say what they created

**Files:** Modify `Seinhuis-TMS/web/src/settings/forms.tsx`; Test `Seinhuis-TMS/web/src/settings/forms.test.tsx`

**Interfaces:**
- Consumes: Task 2's forms.
- Produces: optional prop `onCreated?: (id: string) => void` on `NewDeviceForm`, `ItemForm` (when `item` is absent) and `SignalForm` (when `item` is absent), called with the id it sends, right after `send`. `NewDeviceForm` gets an optional `driver?: string` that starts the form with that driver chosen (its defaults filled, the driver select still there).

**Security flag:** none

- [x] **Step 1: Write failing tests:** submitting the new-train `ItemForm` calls `onCreated` with the `id` of the sent `saveTrain`; the same for the new switch, a new signal with one light, and `NewDeviceForm`; `NewDeviceForm` with `driver="mqtt"` shows the MQTT fields at once and sends `driver: 'mqtt'`; a new signal without a light (refused by the server) still calls `onCreated`, as it is sent.
- [x] **Step 2:** `npx vitest run web/src/settings/forms.test.tsx` → FAIL.
- [x] **Step 3:** add the props.
- [x] **Step 4:** same command → PASS; `npx vitest run web/src/pages` → PASS.
- [x] **Step 5:** `git add web/src/settings/forms.tsx web/src/settings/forms.test.tsx && git commit -m "Settings forms: report the id a new item gets"`

### Task 4: Tree and panels on a wide screen

**Files:** Create `Seinhuis-TMS/web/src/settings/SettingsTree.tsx`, `Seinhuis-TMS/web/src/settings/panels.tsx`; Modify `Seinhuis-TMS/web/src/pages/Settings.tsx`, `Seinhuis-TMS/web/index.html`, `Seinhuis-TMS/web/src/i18n/en.json`, `nl.json`; Test `Seinhuis-TMS/web/src/pages/Settings.test.tsx`, `Seinhuis-TMS/web/src/pages/TrackEditor.test.tsx`, `Seinhuis-TMS/web/src/App.test.tsx`

**Interfaces:**
- Consumes: `settingsRows`, `shown`, `findRow`, `groupOf`, `Selection`, `Row` (Task 1); the forms and `onCreated`, `driver` (Tasks 2–3); `TrackEditor`, `mayLeaveEditor` from `pages/TrackEditor.tsx`.
- Produces:
  - `SettingsTree({ rows, selected, onSelect }: { rows: Row[]; selected: Selection; onSelect: (id: Selection) => void })` — a `nav` labelled `t('settingsSections')`, nested `ul`s of buttons; the selected button has `aria-current="page"`; a group row has a fold button (`aria-expanded`) next to its select button.
  - `Panel({ id, state, send, onSelect, … })` in `panels.tsx`, per the spec table; an overview lists its child rows as buttons.
  - `Settings({ state, send, serverError, connected })` unchanged in signature.

**Security flag:** none

**Does NOT cover:** narrow screens and the Hide list button (Task 5).

- [ ] **Step 1: Update existing tests first.** In `Settings.test.tsx` add `const open = (...names: string[]) => names.forEach((name) => fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name })))` and call it before each test uses a form (e.g. `open('Trains', 'New train')`). In `TrackEditor.test.tsx` replace the tab helpers with the Drawing row (`open('Drawing')`) and the leave test with leaving to another row. In `App.test.tsx` replace `click('Track')` with clicking the Drawing row. Assertions stay.
- [ ] **Step 2: Write failing new tests** in `Settings.test.tsx`:
  - at first the Hardware overview is shown, with a button per driver;
  - choosing a switch row shows only that switch's form (the train and other switch forms are not in the accessibility tree);
  - an edited name survives moving to another row and back;
  - after saving the New train form, the New train form stays shown; once rerendered with that train in the state, the train's form shows and its row is `aria-current`; then Delete shows the Trains overview;
  - a refused new signal (server error, no new state with it) keeps the New signal form and its refusal shown;
  - a selected switch that is gone from a new state shows the Switches overview;
  - the Powered Up row offers "Scan for hubs" (the existing action label), the found hubs, and no driver settings form; the MQTT row shows the MQTT driver settings form;
  - "New device" under MQTT shows the add-device form with MQTT chosen;
  - a train row shows its form and its plan form ("Plan for …"); in test mode also the estimate and speed error forms;
  - the Drawing row shows the editor; leaving it with an unsaved change asks, and a cancel keeps the editor shown and the row selected;
  - the tree and overviews are Dutch after `setLanguage('nl')`.
- [ ] **Step 3:** `npx vitest run web/src/pages web/src/App.test.tsx` → FAIL.
- [ ] **Step 4: Implement.** `Settings.tsx`: `selected` in `useState('hardware')`; `rows = settingsRows(state)`; `const visible = shown(rows, selected)`; render `SettingsTree` and one `<div hidden={id !== visible}>` per row (the `Replies` provider around them as now), except `drawing`, which renders `TrackEditor` only when visible. `onSelect` goes through `mayLeaveEditor()` when leaving `drawing`. `onCreated` stores a `pending` id (`train:<id>`, `switch:<id>`, `device:<id>`, …); when `findRow(rows, pending)` exists, select it and clear `pending`; choosing another row clears `pending`. Give each `NewDeviceForm` a `key` of its driver id (it reads `driver` only on mount). A delete in a form needs no callback: the item leaves the state and `shown` falls back to its group. Styles: a two-column grid on `.settings` (14rem tree, rest item), Settings `main` up to 64rem; the tree's selected row in the `aria-pressed` blue. Add the keys `settingsSections`; remove `tabGeneral`, `tabTrack`.
- [ ] **Step 5:** same command → PASS; `npx vitest run web` → PASS; `npx tsc -p web`.
- [ ] **Step 6:** `git add web/src/settings web/src/pages web/src/App.test.tsx web/index.html web/src/i18n && git commit -m "Settings: a tree on the left, the chosen item on the right"`

### Task 5: Narrow screens, Hide list, and the final check

**Files:** Modify `Seinhuis-TMS/web/src/pages/Settings.tsx`, `Seinhuis-TMS/web/index.html`, `Seinhuis-TMS/web/src/i18n/en.json`, `nl.json`, `Seinhuis-TMS/CLAUDE.md`, `Seinhuis-TMS/docs/user-guide.md`; Test `Seinhuis-TMS/web/src/pages/Settings.test.tsx`

**Interfaces:**
- Consumes: Task 4's `Settings`, `SettingsTree`.
- Produces: `function useNarrow(): boolean` in `pages/Settings.tsx` (matches `(max-width: 699px)`, follows changes, false without `matchMedia`).

**Security flag:** none

**Does NOT cover:** remembering the selection after a reload.

- [ ] **Step 1: Write failing tests** (mock `window.matchMedia` to match, with a `change` listener the test can fire):
  - narrow: at first only the tree is shown, no form; choosing a switch shows its form and "← Back", and no tree; Back shows the tree with that switch still `aria-current`;
  - narrow, Back from Drawing with unsaved changes asks first;
  - a change from wide to narrow with a switch selected shows that switch's form with Back;
  - wide, Drawing: "Hide list" hides the tree (`hidden`), "Show list" brings it back; leaving Drawing shows the tree again;
  - "← Terug", "Lijst verbergen" in Dutch.
- [ ] **Step 2:** `npx vitest run web/src/pages/Settings.test.tsx` → FAIL.
- [ ] **Step 3: Implement** `useNarrow`, a `showItem` flag (false at start; true after a choice; false after Back; on narrow only one column), the Back button above the item, and Hide/Show list on Drawing. Add the keys `back`, `hideList`, `showList`. CSS: under 700 px the grid is one column.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Docs.** `CLAUDE.md`: one line in the web part on `web/src/settings/` (tree model, forms, panels, all mounted but hidden except the editor). `user-guide.md`: replace the General/Track tab wording with the tree rows (Hardware, Layout > Drawing, Trains, System), in the guide's style.
- [ ] **Step 6: Full check.** From `Seinhuis-TMS/`: `npm test` → all pass; `npx tsc -p web`; `npm run build:web` → built. Then start test mode with a scratch folder (`DATA_DIR=<scratch> PORT=8091 npm run simulate`, in the background, stopped by its PID afterwards), open `http://localhost:8091` in the browser pane, and check by screenshot at 1280 px and 375 px wide: the tree, a train with its plan, Drawing with Hide list, and Back on the narrow view.
- [ ] **Step 7:** `git add web/src/pages web/index.html web/src/i18n CLAUDE.md docs/user-guide.md && git commit -m "Settings: drill-down on narrow screens, Hide list in the editor"`
