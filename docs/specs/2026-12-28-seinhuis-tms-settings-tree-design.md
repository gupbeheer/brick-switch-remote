# Seinhuis TMS: Settings as a tree

Date: 2026-12-28. Status: approved in conversation.

## Goal

The Settings page is one long list: devices per driver, driver settings,
switches, trains, lights, sensors, signals, plans, safety margin and PIN, with
the track editor on a second tab. That is hard to work with. Replace it with a
tree on the left and the chosen item on the right.

## Decisions (from the user)

1. The tree goes down to single items: every device, switch, train, light,
   sensor and signal is its own row.
2. A train's plan is shown with the train, not under a separate Plans heading.
3. On a narrow screen the tree and the item are shown one at a time, with a
   Back button (drill-down, as in the iOS Settings app).
4. The track editor is a row in the tree. While it is shown the tree can be
   folded away, so the drawing gets the full width.

## The tree

English labels, Dutch in brackets.

```
Hardware (Hardware)
  <driver>            one row per driver: Powered Up, A Series, MQTT
    <device>          one row per device of that driver
    New device        (Nieuw apparaat)
Layout (Baan)
  Drawing (Tekening)  the track editor
  Switches (Wissels)
    <switch>
    New switch
  Lights (Lampen)
    <light>
    New light
  Signals (Seinen)
    <signal>
    New signal
  Sensors (Sensoren)
    <sensor>
    New sensor
Trains (Treinen)
  <train>
  New train
System (Systeem)
  Safety margin (Veiligheidsmarge)
  PIN (Pincode)
```

- Every driver is listed, so a hub can be searched for before any device exists.
- A row without a name uses the same "unnamed" text the forms use now.
- A group row (Hardware, Layout, Switches, Trains, …) folds open and closed.
  All groups start folded; selecting a row unfolds the groups above it. Clicking a
  group row selects it, without folding it open or closed.
- Every row has an icon for its kind in front of its label. The rows that add an
  item (New device, New switch, …) have a plus and blue text instead, and are
  smaller because they are rarely used; also as links in an overview. A line shows which rows are under a group.
- The selected row is marked (`aria-current="page"`). The tree is a `nav`
  with the label "Settings sections" (nl "Onderdelen van de instellingen"),
  made of nested lists of buttons. It is not an ARIA `tree` widget: buttons in
  lists work with the keyboard and screen readers without extra code.

## What the right side shows

| Selected | Shown |
|---|---|
| Hardware, Layout, Trains, System | An overview: the rows below it as links, as in the tree |
| A group of items (Switches, …) | Its items as links, and the New button |
| A driver | Its actions (such as Scan for hubs), the found hubs, its driver settings form if it has fields, and its devices as links |
| A device | The device form, as now |
| New device under a driver | The add-device form with that driver chosen |
| A switch, light, sensor or signal | Its form, as now |
| New … | The empty form, as now |
| A train | Its form; in test mode the estimate and speed error forms; then its plan form |
| Drawing | The track editor |
| Safety margin, PIN | Their forms, as now |

The forms themselves do not change: same fields, labels, buttons and refusals.

## Selection

- The selection is an id: `hardware`, `driver:<driverId>`,
  `device:<id>`, `newDevice:<driverId>`, `layout`, `drawing`, `switches`,
  `switch:<id>`, `newSwitch`, and so on for lights, signals and sensors,
  `trains`, `train:<id>`, `newTrain`, `system`, `margin`, `pin`.
- It starts at `hardware`.
- It is kept while the page is open, not in the URL, and not after a reload.
- An id whose item is not in the state (deleted here or in another browser)
  shows its parent row as it was, if that is still there, else its group (a
  deleted device shows its driver).
- Saving a New form keeps that New form shown, with any refusal under it, and
  remembers the id it sent (its id is made in the page, as now). As soon as the
  server sends a state with that item, the item is selected. A refused save
  never selects anything, so the refusal stays in view. Deleting an item shows
  the row above it.

## Keeping edits

Every form stays mounted while Settings is shown; only the selected one is
visible (`hidden`). Moving to another row does not lose typed edits, as on the
long page now. The only exception is the track editor: it is only mounted while
Drawing is selected, and leaving it asks first when the drawing has unsaved
changes (`mayLeaveEditor`, as the Track tab does now).

## Layout and narrow screens

- Settings gets a wider page than Drive: the tree column is about 17rem, the
  item column takes the rest, up to about 64rem in all.
- Below 700 px wide only one of the two is shown. With nothing chosen yet (the
  start, or after Back) the tree is shown. Choosing a row shows its item with a
  "← Back" (nl "← Terug") button above it. A group row on a narrow screen
  opens its overview, and its links lead further.
- Drawing has a "Hide list" / "Show list" (nl "Lijst verbergen" /
  "Lijst tonen") button that folds the tree away on a wide screen.

## Code

- `web/src/settings/tree.ts`: pure. Builds the rows from the state and finds
  what a selection shows (the item, or its group when the item is missing).
- `web/src/settings/forms.tsx`: the existing forms, moved out of
  `pages/Settings.tsx` unchanged, plus a callback so a New form can say which
  id it created.
- `web/src/settings/SettingsTree.tsx`: the tree `nav`.
- `web/src/settings/RowIcon.tsx`: the icon per kind of row.
- `web/src/settings/panels.tsx`: the panels of the table above.
- `web/src/pages/Settings.tsx`: the selection, the two columns, the narrow-screen
  switch and the editor guard.
- Styles in `web/index.html`, where all styles are.
- New labels in `web/src/i18n/en.json` and `nl.json`. `tabGeneral` and
  `tabTrack` go.

## Testing

- `tree.test.ts`: rows for a state with devices of each driver and items of
  each kind; unnamed items; what a missing id shows.
- The existing tests in `Settings.test.tsx` keep their assertions. They first
  select the row of the form they use, with one helper.
- New tests: choosing a row shows only its form; edits survive moving away and
  back; a New form selects its item once it is in the state; a deleted item
  shows the row above it; a driver row offers Scan and the driver settings; a train
  shows its plan; the editor guard asks when leaving Drawing with changes;
  Back on a narrow screen; Dutch labels.
- `App.test.tsx` and `TrackEditor.test.tsx` open the editor through the
  Drawing row instead of the Track tab.

## Failure modes

1. A hidden form with unsaved edits is forgotten. This is how the long page
   works now too. Not handled in this version (see non-goals).
2. A form is lost in the split. The existing tests find every form by name
   and keep their assertions, so a lost form fails them.
3. A hub that is found but not added has no device row yet. The driver row
   is always there and shows the found hubs.

## Non-goals

- Remembering the selection after a reload (in the URL).
- Status marks in the tree (offline, times out of date, unsaved edits).
- Search.
- Changes to the Drive page.
