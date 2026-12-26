# Seinhuis TMS Part 2 (Track Editor) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The user draws the track layout on an 8-direction grid, groups cells into blocks with a speed class, places stop points, links switch cells to part 1's switches, and throws switches by tapping them in the drawing on the Drive page.
**Architecture:** A pure geometry module (`server/src/layout/geometry.ts`, no Node imports) holds the layout types, symbol paths, connections and open ends; the server uses it to validate, the web page to draw. `layout.ts` parses, loads and saves `layout.json`. The `Controller` owns the layout next to the config and gains `saveLayout` (version-checked) and `setManualSwitch`. The web page draws the layout as SVG (`TrackDrawing`), uses it on the Drive page with zoom buttons, and edits a local draft (pure reducer with undo) in Settings → Track.
**Tech Stack:** as part 1: Node 24 (runs `.ts` directly, erasable syntax only), TypeScript, `ws`, Vite + React 19, Vitest (jsdom for web).
**Spec:** `docs/specs/2026-12-25-seinhuis-tms-part2-design.md` (and `docs/specs/2026-12-25-seinhuis-tms-design.md` for part 1).
**Assumptions:**
- Assumes the web bundle may import runtime code from `../../server/src/layout/geometry.ts` — will NOT work if that file imports anything from Node; it must stay pure.
- Assumes manual switch positions do not raise the layout `version` — otherwise a tap on a manual switch would make every open editor's Save fail. `version` counts layout edits only.
- Assumes links are only checked against part 1's switches on save, not on load — so a lost or reset `config.json` does not throw the whole layout away; the drawing treats a link to an unknown switch as unlinked.
- Assumes a full 64 × 64 layout fits in one WebSocket message after raising the limit to 1 MiB.

## Global Constraints

- No "LEGO" in names of folders, files, packages or the app. The app name is "Seinhuis TMS".
- Everything in code, comments and docs is English. UI text is English (source) and Dutch; every UI string exists in both `en.json` and `nl.json`.
- Dutch wording: Spoor (track), Blok/Blokken, Stoppunt, Snelheid, Snel / Normaal / Langzaam / Kruipen, Recht (straight piece), Bocht, Wissel, Handwissel, Kruising, Stootblok, Spiegelen, Gum, Wissels toewijzen (links mode), Rechtdoor / Afbuigen (positions), Koppel eerst de box (pair first), met de hand (by hand), Passend (fit), Ongedaan maken, Opnieuw, Opslaan, Verwerpen.
- Node 24; TypeScript with `erasableSyntaxOnly` (no enums, no namespaces, no parameter properties); imports use `.ts` / `.tsx` extensions.
- `server/src/layout/geometry.ts` imports nothing at runtime (type-only imports allowed).
- Grid: default 24 × 16, limits 4..64 per side. Points numbered clockwise from the top: 0 N, 1 NE, 2 E, 3 SE, 4 S, 5 SW, 6 W, 7 NW. Rotation 0..7 in 45° steps clockwise.
- Block names 1–40 characters, trimmed. Speed classes `fast | normal | slow | crawl`, default `normal`. 12 block colours. At most 2 stop points per block.
- Zoom steps 0.5, 0.75, 1, 1.5, 2; 100 % = 48 px per cell; editor cells at least 32 px; touch targets (buttons, palette) at least 44 px.
- Undo/redo 50 steps.
- Nothing moves without an explicit command; a tap on a switch sends at most one `throwSwitch`.
- Tests never touch real Bluetooth.

## Review Focus

1. A layout with a cell outside the grid, two cells on one position, an unknown symbol or a block cell that holds no track → refused on save with the field named; on load the file goes to `layout.json.bak` (Task 2 tests).
2. Deleting a part 1 switch that is linked to a cell → refused, nothing saved (Task 3 test).
3. Two editors: the second Save after the first → refused with "the layout was changed elsewhere", server layout unchanged, the second browser keeps its draft and is offered the saved layout (Task 3 and Task 8 tests).
4. A full 64 × 64 layout (4096 cells) → accepted by `parseClientMessage` and `parseLayout`; a message above 1 MiB still refused (Task 4 test).
5. Tapping a switch whose box is not paired, whose position is unknown, or whose link points to a deleted switch → no `throwSwitch` sent; message, choice or plain drawing shown (Task 6 tests).

## File Structure

```
controller/
  server/src/
    layout/geometry.ts        types, symbol paths, connections, open ends, used bounds (pure, shared with web)
    layout/layout.ts          parseLayout, emptyLayout, loadLayout, saveLayout
    controller.ts             (modify) layout in state, saveLayout, setManualSwitch, linked-switch delete guard
    protocol.ts               (modify) saveLayout, setManualSwitch messages; 1 MiB limit
    server.ts                 (modify) dispatch the two new messages
    main.ts                   (modify) load and save layout.json
  web/src/
    track/zoom.ts             zoom steps, fit, localStorage
    track/TrackDrawing.tsx    SVG drawing of a layout
    track/DriveTrack.tsx      drawing on the Drive page: zoom buttons, tap to throw
    track/draft.ts            editor draft: edits, undo/redo (pure)
    pages/TrackEditor.tsx     the editor UI
    pages/Drive.tsx           (modify) drawing on top, cards only for unlinked switches
    pages/Settings.tsx        (modify) Track tab
    i18n/en.json, nl.json     (modify) new keys
```

---

### Task 1: Geometry

**Files:**
- Create: `controller/server/src/layout/geometry.ts`
- Test: `controller/server/src/layout/geometry.test.ts`

**Interfaces:**
- Consumes: `Position` from `controller/server/src/controller.ts` (type-only import)
- Produces:
  - `type Point = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7`
  - `type SymbolKind = 'straight' | 'curve' | 'switch' | 'manualSwitch' | 'crossing' | 'crossingDiagonal' | 'buffer'`
  - `type Hand = 'left' | 'right'`
  - `type SpeedClass = 'fast' | 'normal' | 'slow' | 'crawl'`
  - `interface Cell { x: number; y: number; kind: SymbolKind; rotation: Point; hand?: Hand; switchId?: string; manualPosition?: Position | null }` (`hand` only on switch kinds; `switchId` only on `switch`; `manualPosition` only on `manualSwitch`)
  - `interface StopPoint { x: number; y: number; toward: Point }`
  - `interface Block { id: string; name: string; color: string; speedClass: SpeedClass; cells: Array<{ x: number; y: number }>; stopPoints: StopPoint[] }`
  - `interface Layout { version: number; width: number; height: number; cells: Cell[]; blocks: Block[] }`
  - `const SYMBOL_KINDS: readonly SymbolKind[]`, `const SPEED_CLASSES: readonly SpeedClass[]`, `const BLOCK_COLORS: readonly string[]` (12 CSS hex colours, distinct, readable as a light tint)
  - `const GRID_MIN = 4`, `const GRID_MAX = 64`, `const GRID_DEFAULT = { width: 24, height: 16 }`
  - `interface Path { from: Point; to: Point; role: 'straight' | 'turn' | null }`
  - `paths(cell: Pick<Cell, 'kind' | 'rotation' | 'hand'>): Path[]`
  - `points(cell: Pick<Cell, 'kind' | 'rotation' | 'hand'>): Point[]` (every point the cell uses, ascending; a buffer has one)
  - `neighbour(x: number, y: number, p: Point): { x: number; y: number }`
  - `opposite(p: Point): Point`
  - `openEnds(layout: Pick<Layout, 'width' | 'height' | 'cells'>): Array<{ x: number; y: number; point: Point }>`
  - `usedBounds(layout: Pick<Layout, 'cells'>): { minX: number; minY: number; maxX: number; maxY: number } | null`
  - `cellAt(layout: Pick<Layout, 'cells'>, x: number, y: number): Cell | undefined`

**Security flag:** `none`

**Does NOT cover:** routes through the graph (part 3).

- [x] **Step 1: Failing tests:**
  - At rotation 0, `paths` gives exactly the spec's table: straight 6–2; curve 6–1; `switch` right: 6–2 `straight` and 6–3 `turn`; left: 6–2 `straight` and 6–1 `turn`; `manualSwitch` the same as `switch`; crossing 6–2 and 0–4; crossingDiagonal 6–2 and 7–3; buffer none. Non-switch paths have `role: null`.
  - Rotation adds to every point modulo 8: a straight at rotation 1 is 7–3; a right switch at rotation 2 is 0–4 straight and 0–5 turn.
  - `points` of a buffer at rotation 0 is `[6]`; of a straight at rotation 0 is `[2, 6]`.
  - `opposite(1) === 5`; `neighbour(3, 3, 1)` is `{x: 4, y: 2}`; `neighbour(3, 3, 6)` is `{x: 2, y: 3}`.
  - `openEnds`: two straights side by side (rotation 0 at (0,0) and (1,0)) have open ends only at (0,0) point 6 and (1,0) point 2; a diagonal straight at (0,1) rotation 3 (points 1 and 5) and one at (1,0) rotation 3 are joined (1↔5); a straight at (0,0) next to a straight rotated 2 (vertical) at (1,0) gives four open ends; a cell at the grid edge pointing out is an open end.
  - `usedBounds` of no cells is `null`; of cells at (2,3) and (5,1) is `{minX: 2, minY: 1, maxX: 5, maxY: 3}`.
  - `BLOCK_COLORS` has 12 distinct entries.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/layout/geometry.test.ts` — Expected: FAIL (module not found).
- [x] **Step 3: Implement** `geometry.ts` with a table of paths at rotation 0 per kind and hand, rotated on the fly. No runtime imports.
- [x] **Step 4: Run** the same command — Expected: PASS. Then `cd controller && npx tsc -p server`.
- [x] **Step 5: Commit** `git commit -m "Add TMS layout geometry"`

### Task 2: Layout parse, load and save

**Files:**
- Create: `controller/server/src/layout/layout.ts`
- Test: `controller/server/src/layout/layout.test.ts`

**Interfaces:**
- Consumes: everything in Task 1's Produces
- Produces:
  - `emptyLayout(): Layout` (version 0, 24 × 16, no cells, no blocks)
  - `parseLayout(json: unknown, switchIds?: ReadonlySet<string>): Layout` — throws `Error` naming the bad field (e.g. `"cells[3].rotation: must be 0..7"`). When `switchIds` is given, every `switchId` must be in it.
  - `loadLayout(path: string): Promise<{ layout: Layout; warning: string | null }>`
  - `saveLayout(path: string, layout: Layout): Promise<void>`

**Security flag:** `security` (parses a file and user-supplied data)

**Does NOT cover:** the version check against concurrent saves (Task 3).

- [x] **Step 1: Failing tests:**
  - A missing file gives `emptyLayout()` and `warning: null`.
  - Corrupt JSON, and valid JSON that fails `parseLayout`, give `emptyLayout()`, the file renamed to `layout.json.bak`, and a `warning` that names the reason.
  - `parseLayout` refuses, naming the field: width 3 or 65; a cell outside the grid; two cells on one position; unknown `kind`; rotation 8 or 1.5; `hand` on a straight; a switch kind without `hand`; `switchId` on a `manualSwitch`; `manualPosition` on a `switch`; `manualPosition` not `straight`, `turn` or `null`; a block name empty after trimming; duplicate block ids; a cell in two blocks; a block cell with no track cell there; unknown `speedClass`; a third stop point in a block; a stop point on a cell outside its block; a stop point whose `toward` is not one of its cell's points; two stop points on the same cell and point; the same `switchId` on two cells; with `switchIds`, a `switchId` not in it; `version` not a whole number ≥ 0.
  - Block names are trimmed and cut to 40 characters; extra fields are dropped from the result.
  - A full 64 × 64 layout of straights parses.
  - `saveLayout` then `loadLayout` round-trips. The save writes a temporary file and renames it; `saveLayout` runs `parseLayout` first and writes nothing for an invalid layout.
- [x] **Step 2: Run** `cd controller && npx vitest run server/src/layout/layout.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement** with hand-written checks, in the same style as `controller/server/src/config.ts` (read it: temporary file + rename, `.bak`, file mode 0600).
- [x] **Step 4: Run** the same command — Expected: PASS. Then `npx tsc -p server`.
- [x] **Step 5: Commit** `git commit -m "Add TMS layout parsing, load and save"`

### Task 3: Controller owns the layout

**Files:**
- Modify: `controller/server/src/controller.ts`
- Test: `controller/server/src/controller.test.ts` (add cases; update the helper that builds a Controller)

**Interfaces:**
- Consumes: `Layout`, `Position` (Task 1); `parseLayout`, `emptyLayout` (Task 2)
- Produces (modifies the existing `Controller` contract):
  - Constructor deps gain `layout: Layout`, `saveLayout: (l: Layout) => Promise<void>`, and optional `layoutWarning?: string | null` (added to `errors` at start when set).
  - `State` gains `layout: Layout`.
  - `saveLayout(layout: unknown, baseVersion: number): Promise<void>` — rejects with `Error("the layout was changed elsewhere")` when `baseVersion` is not the current version; otherwise runs `parseLayout(layout, <ids of config.switches>)` (rejects with its error), keeps the server's current `manualPosition` for every `manualSwitch` cell that was a `manualSwitch` on the same x,y before (new ones start `null`), sets `version` to current + 1, saves, then updates state. A failed save leaves the layout unchanged.
  - `setManualSwitch(x: number, y: number, position: Position): Promise<void>` — rejects with `Error("no manual switch there")` unless the cell is a `manualSwitch`; saves the layout without changing `version`.
  - `deleteSwitch` rejects with `Error("switch is used in the track layout")` while a cell links to it.

**Security flag:** `security` (user-supplied layout)

**Does NOT cover:** throwing switches from the layout; the web page uses the existing `throwSwitch`.

- [ ] **Step 1: Failing tests:**
  - `state().layout` equals the layout passed in.
  - `saveLayout(l, 0)` on a version-0 layout saves `version: 1`, calls `saveLayout` dep once, and notifies `onChange`.
  - A second `saveLayout(l2, 0)` rejects with "the layout was changed elsewhere"; the layout stays at version 1.
  - `saveLayout` with an invalid layout rejects with the field name and calls the dep not at all; a dep that rejects leaves `state().layout` unchanged.
  - `saveLayout` with a `switchId` that is not in the config rejects.
  - A client draft with `manualPosition: "turn"` on a manual switch that the server has at `"straight"` saves as `"straight"`; a new manual switch saves as `null`.
  - `setManualSwitch(2, 3, "turn")` sets it, saves, keeps the version; on a `switch` cell or an empty cell it rejects.
  - `deleteSwitch("s1")` rejects while a cell links to "s1"; after the link is removed it succeeds.
  - `layoutWarning: "layout.json was corrupt"` appears in `state().errors`.
- [ ] **Step 2: Run** `cd controller && npx vitest run server/src/controller.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Layout edits run through the same serialising queue as config edits (`#edit` chain), so a config edit and a layout save never interleave.
- [ ] **Step 4: Run** the same command — Expected: PASS. Then `npx tsc -p server`.
- [ ] **Step 5: Run the users' tests** (this changes the Controller's constructor and `State`): `cd controller && npm test` — Expected: all pass. Fix any test helper that builds a `Controller` or a `State` (e.g. in `server.test.ts`, web tests) by adding `layout: emptyLayout()`.
- [ ] **Step 6: Commit** `git commit -m "Keep the track layout in the TMS controller"`

### Task 4: Protocol, server and main

**Files:**
- Modify: `controller/server/src/protocol.ts`, `controller/server/src/server.ts`, `controller/server/src/main.ts`
- Test: `controller/server/src/protocol.test.ts`, `controller/server/src/server.test.ts` (add cases)

**Interfaces:**
- Consumes: `Controller.saveLayout`, `Controller.setManualSwitch`, the new deps (Task 3); `loadLayout`, `saveLayout` (Task 2)
- Produces (modifies existing names):
  - `ClientMessage` gains `{ type: 'saveLayout'; layout: unknown; baseVersion: number }` and `{ type: 'setManualSwitch'; x: number; y: number; position: Position }`.
  - `MAX_MESSAGE_BYTES` becomes `1024 * 1024`.

**Security flag:** `security` (network input)

**Does NOT cover:** compression of large states.

- [ ] **Step 1: Failing tests:**
  - `parseClientMessage` accepts both new messages; refuses `saveLayout` without a number `baseVersion`, and `setManualSwitch` with a non-integer `x` or a `position` other than straight/turn.
  - A `saveLayout` message holding a full 64 × 64 layout (build it in the test) is accepted; a message of 1 MiB + 1 byte is refused with "message too large".
  - Server: an authorised client's `saveLayout` leads to the new `state` with version 1 on two clients; a stale `baseVersion` gives that client `{type:"error", message: "the layout was changed elsewhere"}`; `setManualSwitch` from a client without the PIN is refused like other commands.
  - Update the existing test that sends a message just over 16 KB so it now uses just over 1 MiB.
- [ ] **Step 2: Run** `cd controller && npx vitest run server/src/protocol.test.ts server/src/server.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** In `main.ts`: `const layoutPath = join(dir, 'layout.json')`; `const { layout, warning } = await loadLayout(layoutPath)`; pass `layout`, `layoutWarning: warning` and `saveLayout: (l) => saveLayout(layoutPath, l)` to the Controller.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Run the whole suite** (shared contract and wiring changed): `cd controller && npm test` and `npx tsc -p server && npx tsc -p web` — Expected: all pass.
- [ ] **Step 6: Commit** `git commit -m "Carry the track layout over the TMS WebSocket"`

### Task 5: Track drawing and zoom

**Files:**
- Create: `controller/web/src/track/zoom.ts`, `controller/web/src/track/TrackDrawing.tsx`
- Test: `controller/web/src/track/zoom.test.ts`, `controller/web/src/track/TrackDrawing.test.tsx`

**Interfaces:**
- Consumes: `Layout`, `Cell`, `paths`, `points`, `openEnds`, `usedBounds`, `BLOCK_COLORS` (Task 1, imported from `../../../server/src/layout/geometry.ts`, runtime import); `Position` (type)
- Produces:
  - `type Zoom = number | 'fit'`; `const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2] as const`; `const BASE_CELL_PX = 48`
  - `zoomIn(z: Zoom, fitScale: number): number`, `zoomOut(z: Zoom, fitScale: number): number` — the next step up or down from the current scale (from `fitScale` when `z` is `'fit'`), clamped to the ends
  - `fitScale(columns: number, availablePx: number): number` — `availablePx / (columns * BASE_CELL_PX)`
  - `loadZoom(storage?: Storage): Zoom` (default `1`, key `seinhuis-tms.zoom`, unreadable value → `1`), `saveZoom(z: Zoom, storage?: Storage): void`
  - `TrackDrawing(props: { layout: Layout; cellPx: number; crop: boolean; positionOf?: (cell: Cell) => Position | null; outlined?: (cell: Cell) => boolean; markOpenEnds?: boolean; selected?: { x: number; y: number } | null; labelOf?: (cell: Cell) => string; onCellTap?: (x: number, y: number) => void }): JSX.Element`

**Security flag:** `none`

**Does NOT cover:** what a tap does (Tasks 6 and 8).

- [x] **Step 1: Failing tests:**
  - `zoomIn(1, 0.3) === 1.5`; `zoomIn(2, 0.3) === 2`; `zoomOut(0.5, 0.3) === 0.5`; `zoomIn('fit', 0.6) === 0.75`; `zoomOut('fit', 0.6) === 0.5`; `fitScale(20, 480) === 0.5`.
  - `loadZoom` with nothing stored is `1`; `saveZoom('fit')` then `loadZoom()` is `'fit'`; a stored `"abc"` loads as `1`.
  - `TrackDrawing` with `crop: true` on cells spanning (2..5, 1..3) draws a viewBox of 6 × 5 cells (one cell margin, clamped to the grid).
  - Each track cell is one element with role `button` when `onCellTap` is given, an `aria-label` from `labelOf` (default: the symbol kind), and calls `onCellTap(x, y)` on click and on Enter (not Space: Space is the app-wide emergency stop, part 1 spec).
  - A switch with `positionOf` → `"turn"` draws its turn path with the active style and its straight path faint; `null` draws both faint.
  - `outlined` cells get a red outline; `markOpenEnds` marks every open end from `openEnds`; block cells get their block's colour as a light tint.
  - Empty cells are tappable too when `onCellTap` is given and `crop` is false (the editor places on them).
- [x] **Step 2: Run** `cd controller && npx vitest run web/src/track` — Expected: FAIL.
- [x] **Step 3: Implement.** SVG, one `<g>` per cell. Point coordinates within a cell: sides at the middle of each edge, corners at the corners. A path is `M from Q centre to` (a straight becomes a line). Keep the stroke wide enough to see at 0.5 zoom. Colours with enough contrast on the existing page background.
- [x] **Step 4: Run** the same command — Expected: PASS. Then `npx tsc -p web`.
- [x] **Step 5: Commit** `git commit -m "Add the TMS track drawing and zoom"`

### Task 6: Drawing on the Drive page

**Files:**
- Create: `controller/web/src/track/DriveTrack.tsx`
- Modify: `controller/web/src/pages/Drive.tsx`, `controller/web/src/i18n/en.json`, `controller/web/src/i18n/nl.json`
- Test: `controller/web/src/track/DriveTrack.test.tsx`

**Interfaces:**
- Consumes: `TrackDrawing`, `Zoom`, `zoomIn`, `zoomOut`, `fitScale`, `loadZoom`, `saveZoom`, `BASE_CELL_PX` (Task 5); `State` with `layout` (Task 3); `Send`; `t`
- Produces: `DriveTrack(props: { state: State; send: Send }): JSX.Element | null` (null when the layout has no cells)

**Security flag:** `none`

**Does NOT cover:** editing (Task 8).

- [ ] **Step 1: Failing tests** (with a fake `send` and fake `localStorage`):
  - A linked switch at `"straight"` whose box is paired: a tap sends exactly `{type:"throwSwitch", switchId, position:"turn"}`.
  - Position unknown: a tap opens a choice with Straight and Turn (Dutch: Rechtdoor / Afbuigen); choosing Turn sends one `throwSwitch` with `"turn"`; closing the choice sends nothing.
  - Box not paired: the cell is outlined red and a tap shows "Pair the box first" and sends nothing.
  - A switch cell whose `switchId` is not in `state.config.switches`: drawn, a tap sends nothing.
  - A manual switch at `"straight"`: a tap sends `{type:"setManualSwitch", x, y, position:"turn"}`; its label includes "by hand"; unknown → the same choice as above, ending in `setManualSwitch`.
  - The zoom buttons −, + and Fit change the cell size by the steps in Task 5 and store the zoom; a stored `'fit'` is used on the next render.
  - The Drive page shows switch cards only for switches not linked to any cell.
- [ ] **Step 2: Run** `cd controller && npx vitest run web/src/track/DriveTrack.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement.** `DriveTrack` sits above the train cards. The drawing area scrolls when larger than its width; Fit measures the area's width (`ResizeObserver`, with a fallback of `window.innerWidth`). Buttons at least 44 px with labels (`aria-label`). New text in both `en.json` and `nl.json`. Pass a translated `labelOf` and `positionOf` to `TrackDrawing`; it already draws the "by hand" ring on manual switches. Its SVG cells are not disabled by the App's `<fieldset disabled>`, so ignore taps yourself when not connected. Cells react to click and Enter only (Space is the emergency stop).
- [ ] **Step 4: Run** `cd controller && npx vitest run web/src` — Expected: PASS (includes the i18n key test). Then `npx tsc -p web`.
- [ ] **Step 5: Commit** `git commit -m "Show the track on the TMS Drive page"`

### Task 7: Editor draft

**Files:**
- Create: `controller/web/src/track/draft.ts`
- Test: `controller/web/src/track/draft.test.ts`

**Interfaces:**
- Consumes: `Layout`, `Cell`, `Block`, `SymbolKind`, `Hand`, `SpeedClass`, `Point`, `points`, `cellAt`, `BLOCK_COLORS`, `GRID_MIN`, `GRID_MAX` (Task 1)
- Produces:
  - `type Tool = { kind: SymbolKind; hand?: Hand } | 'eraser'`
  - `type Edit = { type: 'tap'; x: number; y: number; tool: Tool } | { type: 'mirror'; x: number; y: number } | { type: 'addBlock'; id: string; name: string } | { type: 'updateBlock'; id: string; name?: string; color?: string; speedClass?: SpeedClass } | { type: 'deleteBlock'; id: string } | { type: 'toggleBlockCell'; blockId: string; x: number; y: number } | { type: 'tapStopPoint'; x: number; y: number } | { type: 'deleteStopPoint'; x: number; y: number } | { type: 'link'; x: number; y: number; switchId: string | null } | { type: 'resize'; width: number; height: number }`
  - `interface Draft { layout: Layout; past: Layout[]; future: Layout[] }`
  - `newDraft(layout: Layout): Draft`, `apply(d: Draft, e: Edit): Draft` (throws `Error` for a refused edit, leaving nothing changed), `undo(d: Draft): Draft`, `redo(d: Draft): Draft`, `canUndo(d)`, `canRedo(d)`, `isDirty(d: Draft, saved: Layout): boolean`

**Security flag:** `none`

**Does NOT cover:** sending or saving (Task 8).

- [x] **Step 1: Failing tests:**
  - Tap with `{kind:"straight"}` on an empty cell places it at rotation 0; the same tool again rotates it to 1, then 2 … 7, then 0.
  - Tap with a right switch on a left switch replaces it (rotation kept); tap with a curve on a switch drops its `switchId`; tap with a `switch` on a `manualSwitch` drops `manualPosition`.
  - `mirror` swaps `hand` on a switch kind and refuses on a straight.
  - Eraser removes the cell, its block membership, its stop points and its link; erasing an empty cell is a no-op that adds no undo step.
  - `addBlock` adds a block with colour `BLOCK_COLORS[n % 12]` (n = number of blocks) and `speedClass: "normal"`; `toggleBlockCell` adds a track cell to the block, removes it from any other block, and removes it when already in this block; on an empty cell it throws.
  - `deleteBlock` removes the block and its stop points; cells stay.
  - `tapStopPoint` on a block cell adds a stop point toward the cell's first point; again turns it to the next point (wrapping); a third stop point in a block throws; on a cell outside any block it throws.
  - `link` sets `switchId` on a `switch` cell and removes the same id from any other cell; on a non-`switch` cell it throws.
  - `resize` to 30 × 20 works; shrinking while a cell lies outside throws "cells outside the new size"; sizes outside 4..64 throw.
  - Undo/redo restore the exact previous layouts; a new edit after undo clears `future`; after 51 edits `past` holds 50.
  - `isDirty` is false for a new draft and true after an edit; false again after undoing it.
- [x] **Step 2: Run** `cd controller && npx vitest run web/src/track/draft.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement** as pure functions over immutable copies; `version` is never changed by the draft.
- [x] **Step 4: Run** the same command — Expected: PASS. Then `npx tsc -p web`.
- [x] **Step 5: Commit** `git commit -m "Add the TMS track editor draft"`

### Task 8: Track editor UI

**Files:**
- Create: `controller/web/src/pages/TrackEditor.tsx`
- Modify: `controller/web/src/pages/Settings.tsx`, `controller/web/src/i18n/en.json`, `controller/web/src/i18n/nl.json`, `controller/web/src/track/TrackDrawing.tsx` (new optional prop only)
- Test: `controller/web/src/pages/TrackEditor.test.tsx`, `controller/web/src/track/TrackDrawing.test.tsx` (one new test)

**Interfaces:**
- Consumes: `Draft`, `Edit`, `Tool`, `newDraft`, `apply`, `undo`, `redo`, `canUndo`, `canRedo`, `isDirty` (Task 7); `TrackDrawing` (Task 5); `openEnds`, `SPEED_CLASSES`, `BLOCK_COLORS`, `SYMBOL_KINDS` (Task 1); `State`, `Send`, `t`; the `error` value from `useServer` (read `controller/web/src/useServer.ts`)
- Produces: `TrackEditor(props: { state: State; send: Send; serverError: string | null }): JSX.Element`

**Security flag:** `none`

**Does NOT cover:** the Drive page (Task 6).

- [ ] **Step 1: Failing tests** (fake `send`):
  - Four mode buttons: Track, Blocks, Stop points, Links (Dutch: Spoor, Blokken, Stoppunten, Wissels toewijzen); the current mode is `aria-pressed`.
  - Track mode: picking "Straight" in the palette and tapping an empty cell shows a straight there; Undo removes it; Redo restores it.
  - A refused edit (e.g. Mirror on a straight) shows its message and changes nothing.
  - Save sends exactly `{type:"saveLayout", layout: <draft layout>, baseVersion: <saved version>}`; Save is disabled when the draft is not dirty.
  - When `state.layout.version` rises above the draft's base and the draft is not dirty, the editor loads the new layout; when the draft is dirty it keeps the draft and shows "The layout was changed elsewhere" with a "Load the saved layout" button that replaces the draft.
  - Discard asks first and then resets the draft to `state.layout`.
  - The open-end count shows next to Save.
  - Links mode: tapping a switch cell shows a list of part 1 switches, marking ones linked elsewhere; picking one applies a `link` edit.
  - Settings has a Track tab that shows the editor.
  - After a successful save (the server's `state.layout.version` reaches the sent `baseVersion + 1`), the editor starts a new draft from `state.layout`, so the next Save sends the new version.
  - A refused edit's message is shown in the current language (Dutch test), not as `apply`'s English text.
  - Links mode lists only switches that exist in `state.config.switches`.
  - A manual switch thrown on the Drive page while the draft is not dirty does not make the draft dirty.
  - `TrackDrawing` with `stopPoints={[{x, y, toward}]}` draws one arrow per stop point (`data-stop-point="x,y,toward"`) on that cell pointing toward the point; the editor passes every block's stop points.
- [ ] **Step 2: Run** `cd controller && npx vitest run web/src/pages/TrackEditor.test.tsx web/src/track/TrackDrawing.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Grid drawn with `TrackDrawing` (`crop: false`, `markOpenEnds: true`, cells at least 32 px, the grid scrolls), the selected cell highlighted.
  - Palette: straight, curve, switch left/right, manual switch left/right, crossing, crossing diagonal, buffer, eraser; each a button ≥ 44 px with a small drawing and a label.
  - Blocks mode: list with name field, colour choice from `BLOCK_COLORS`, speed class select, delete; selecting a block then tapping cells sends `toggleBlockCell` edits.
  - Stop points mode: tap adds or turns; a Delete button for the selected stop point.
  - Grid size fields with an Apply button (refusals shown).
  - Unsaved changes: a `beforeunload` handler while dirty, and the tab switch inside Settings asks first.
  - All text through `t()`, in both language files; `apply`'s errors are mapped to translated keys. Pass `labelOf` (translated) and `positionOf` to `TrackDrawing`.
  - `TrackDrawing` already draws the "by hand" ring on manual switches; do not add a second mark. Its SVG cells are not disabled by `<fieldset disabled>`: ignore taps yourself when not connected.
- [ ] **Step 4: Run** `cd controller && npx vitest run web/src` — Expected: PASS. Then `npx tsc -p web` and `npm run build:web`.
- [ ] **Step 5: By hand on the Mac** (the user runs `cd controller && npm run build:web && npm start` in Terminal, opens `http://localhost:8080`, and later the iPad): draw a small loop with two switches, make two blocks, place a stop point, link the switches, save; reload the page and see it kept; throw both switches from the Drive page; check Fit and zoom on a phone.
- [ ] **Step 6: Commit** `git commit -m "Add the TMS track editor"`

### Task 9: Final check

**Files:** none

**Interfaces:**
- Consumes: everything above
- Produces: nothing

**Security flag:** `none`

- [ ] **Step 1: Run the whole suite:** `cd controller && npm test` — Expected: all pass.
- [ ] **Step 2: Typecheck and build:** `cd controller && npx tsc -p server && npx tsc -p web && npm run build:web` — Expected: no errors; `web/dist/index.html` exists.
- [ ] **Step 3: Check names:** `git ls-files controller | grep -i lego` — Expected: no output.
- [ ] **Step 4: Check the shared module stays pure:** `grep -n "^import" controller/server/src/layout/geometry.ts` — Expected: only `import type` lines.
- [ ] **Step 5: Update `controller/CLAUDE.md`:** add `layout.json` next to `config.json` and the layout files to its file list (keep it short).
