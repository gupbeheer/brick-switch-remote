# Seinhuis TMS, part 2: track editor

Date: 2026-12-25
Status: approved (2026-12-25)
Builds on: `docs/specs/2026-12-25-seinhuis-tms-design.md` (part 1 and "Later parts").
Branch: `tms-part2`, started from `tms-part1`.

The user draws the layout on a grid with signal-box symbols, groups cells into blocks
with a speed class, places stop points, links switch cells to the motorised switches
from part 1, and throws switches by tapping them in the drawing on the Drive page.

## Scope

- A layout model on the server: grid, cells, blocks, stop points, switch links, manual
  switch positions. Saved in its own JSON file.
- A track editor in the web page (Settings → Track), usable with mouse and with touch.
- The drawing on the Drive page, with tap to throw and zoom buttons.

## Non-goals

- Real scale or real piece shapes: the drawing is schematic. Any track type works,
  flexible track included; the user draws the path it follows.
- Routes, reservations, train speeds per speed class, calibration and plans: part 3.
  Part 2 only stores each block's speed class.
- Pinch zoom on the drawing. The browser's own page zoom is not blocked.
- Dragging cells, copy and paste, several layouts, import from other programs.
- Editing the layout while a plan runs (part 3 decides how that is handled).

## Grid and symbols

- The grid is `width × height` cells, 24 × 16 by default, from 4 × 4 up to 64 × 64.
- Each cell has 8 connection points, numbered clockwise from the top:
  0 N, 1 NE, 2 E, 3 SE, 4 S, 5 SW, 6 W, 7 NW. Corners are the diagonal points.
- A cell holds one symbol with a rotation `0..7` (steps of 45° clockwise) and, for
  switches, `hand: "left" | "right"`. At rotation 0:

| Symbol | Paths through the cell (point pairs) |
|---|---|
| `straight` | 6–2 |
| `curve` | 6–1 (a 45° bend; a quarter turn takes two cells) |
| `switch`, `manualSwitch`, hand right | straight 6–2, turn 6–3 |
| `switch`, `manualSwitch`, hand left | straight 6–2, turn 6–1 |
| `crossing` (square) | 6–2 and 0–4 |
| `crossingDiagonal` | 6–2 and 7–3 |
| `buffer` | end at 6 (one point, no path) |

  Rotation adds `r` to every point, modulo 8. Point 6 of a switch is the trunk.
- Two neighbouring cells are connected when each has a point facing the other: side
  points with the side neighbour (2↔6, 0↔4), corner points with the diagonal neighbour
  (1↔5, 3↔7). Nothing else connects; diagonals that only touch at a corner and have no
  matching points are not joined.
- An open end (a point that faces an empty cell, a cell without the matching point, or
  the grid edge) is shown as a warning in the editor. It is allowed: a layout is often
  half drawn.

## Blocks, stop points and links

- A block: `id`, `name` (1–40 characters, trimmed), `color` (picked automatically from a
  fixed palette of 12, the user can change it), `speedClass: "fast" | "normal" | "slow" |
  "crawl"` (default `normal`), and its cells. A cell belongs to at most one block. Cells
  without a block are allowed.
- A stop point: a cell of the block plus `toward`, a point of that cell (the direction
  of travel). At most two per block, not both on the same cell and point. The editor
  shows it as an arrow. Part 3 uses them; part 2 only stores and checks them.
- A switch link: a `switch` cell may name one switch id from part 1's config. Straight
  and turn in the drawing are part 1's `Position` (`"straight" | "turn"`). Each part 1
  switch is linked to at most one cell. A `manualSwitch` cell has no link.
- A manual switch's position (`"straight" | "turn" | null`, null = unknown until set) is
  stored in the layout file, keyed by its cell, so it survives a restart. Tapping it
  records the position; nothing is sent to any box.
- Part 1's `deleteSwitch` is refused while the switch is linked to a cell, like a box
  that still has switches.

## Data and server

- File `<DATA_DIR>/layout.json`, separate from `config.json`. Missing → an empty
  24 × 16 layout. Invalid or corrupt → moved to `layout.json.bak`, empty layout, an
  error in `state.errors`. Saves write a temporary file and rename it, as for config.
- `parseLayout(json)` checks everything above and names the bad field: grid limits,
  cells inside the grid and unique per position, known symbols, rotation `0..7`, `hand`
  only on switches, block names and unique ids, each cell in at most one block, stop
  points on a cell of their block with a point the cell has, links to existing switch
  ids used once, manual positions only on `manualSwitch` cells.
- The layout has a `version` number. The server raises it on every save.
- New client messages:
  - `saveLayout { layout, baseVersion }`: refused with an error when `baseVersion` is
    not the current version ("the layout was changed elsewhere"), or when
    `parseLayout` fails. Links to switch ids that no longer exist are refused too.
  - `setManualSwitch { x, y, position }`: records the position of a manual switch.
- `State` gains `layout` (the saved layout, including `version` and manual positions).
- Switch cells use the existing `throwSwitch`, so the pulse, pairing and error rules of
  part 1 stay as they are.
- The layout's connection points, paths and open ends come from one shared module
  used by the server (validation) and the web page (drawing, warnings).

## Editor (Settings → Track)

- Four modes: Track, Blocks, Stop points, Links.
- Track mode: a palette with the symbols (switches and manual switches each left and
  right) and an eraser. Pick a symbol, tap a cell to place it. Tap a placed cell with the
  same symbol to rotate it 45° clockwise. A Mirror button swaps left and right on the
  selected switch. The eraser removes a cell, and its block membership, stop points,
  link and manual position with it.
- Blocks mode: a list of blocks (add, rename, color, speed class, delete). With a block
  selected, tapping a cell adds it to that block, or removes it when it is already in it.
  Each block's cells are tinted in its color.
- Stop points mode: tap a cell of a block to add a stop point; tap it again to turn the
  arrow to the cell's next point; a Delete button removes it.
- Links mode: tap a switch cell and choose one of part 1's switches (or none) from a
  list that shows which ones are linked already.
- Grid size can be changed; shrinking is refused while cells lie outside the new size.
- Undo and Redo buttons, 50 steps, for everything in the draft.
- Edits are a draft in this browser until Save. Discard drops the draft. Leaving the
  page with unsaved changes asks first. When the layout was saved elsewhere meanwhile,
  Save shows the server's error and offers "Load the saved layout" (the draft is lost).
- Open ends are marked on the drawing; the warning count shows next to Save.
- Mouse and touch: every action is a tap or click, no dragging. Touch targets at least
  44 px (palette, buttons); grid cells at least 32 px, the grid scrolls when larger than
  the screen.

## Drive page

- The drawing sits at the top of the Drive page, cropped to the cells in use plus one
  cell of margin. Train cards stay below it.
- Zoom buttons on the drawing: −, +, and Fit. Steps: 50, 75, 100, 150 and 200 % of the
  normal size, where 100 % is 48 px per cell. Fit scales the whole layout to the width of
  the drawing area, even below 32 px per cell. The chosen zoom is remembered per browser
  (localStorage). Larger than the area → the drawing scrolls.
- Tap a linked switch: throws it to its other position. When its position is unknown,
  a small choice opens: Straight / Turn. While its box is not paired, the switch shows a
  red outline and a tap shows "Pair the box first" instead of throwing.
  (Replaced by "<device name> is not ready"; see the drivers spec.)
- Tap a manual switch: records the other position (or asks when unknown), with a
  "by hand" mark so it never looks like a motorised switch.
- The drawing shows each switch's position (the active path drawn solid, the other
  faint), unknown positions as both faint, and block colors as a light tint.
- Switch cards remain only for part 1 switches that are not linked to a cell, so no
  switch becomes unreachable.

## Errors

- A corrupt layout file never blocks start-up; the server starts with an empty layout and
  says so in `state.errors`.
- A refused save leaves the server's layout unchanged and the browser's draft intact.
- A tap on a switch whose throw fails shows part 1's error, as today.

## Testing

- Unit (server): symbol paths for all symbols and rotations, connections between
  neighbours including diagonals, open ends, `parseLayout` for every rule above, the
  version check, manual positions, refused `deleteSwitch` while linked, load/save with
  `.bak` on a corrupt file.
- Unit (web): the editor's draft and undo/redo, placing and rotating, block painting,
  zoom steps and Fit, tap to throw (with a fake `send`), the unknown-position choice,
  i18n keys for English and Dutch.
- By hand: draw a small layout on the iPad and the Mac, link two switches, throw them
  from the Drive page; check the phone with Fit and zoom.
