# Switch drive

3D-printed housing that clips onto the track next to a LEGO switch. A Mould King M motor turns a gear, which moves a yellow slider. The slider pushes the switch's own rod over. The switch itself is not modified: only the yellow lever comes off. Public, under CC BY 4.0 (`LICENSE`).

## Design
- Source: https://claude.ai/artifact/Qw5HCWyqgULzcU228AYKFE (private, 3D Builds on claude.ai). This folder was copied from it on 25 December 2026.
- Set to the **left switch** (`side = 1` in `source/main.asm.txt`). Right is the mirror image; the right-hand files are exported separately.

## Status (30 December 2026)
- Base, slider and lid have been printed (left), with the third lid. The base fits on the track and the motor fits inside. The motor throws the switch.
- That lid and base both stay in place without a hand on them, but the lid's tongue did not fit well in the base.
- The files now hold the fourth lid with a changed base, **not printed yet**. This lid does not fit the older base, nor the other way around.

## Folders
- `source/`: text files of the design in the Partdown CAD language. `main.asm.txt` is the entry point, `*.part.txt` the parts, `*.test.txt` the strength calculations, `*.tab.txt` the Try it and Build it tabs.
- `print-files/left` and `/right`: a 3MF and an STL per part, and everything together in `switch-drive-*.3mf`.
- `step/left` and `/right`: the same parts as STEP, plus `assembly-*.step` with motor and track included.
- `tools/`: `cad` runs the local 3D Builds program, `export.sh` rebuilds all files, `set-infill-pattern.py` sets cross hatch in the 3MF files (both exports run it; needs Python 3).
- `.3d-builds/`: that program itself, not in git.
- Left out of `source/`: `*.mesh.txt` and `*.stress.txt` (computed output).

## Changing and re-exporting
Via claude.ai:
1. Open the design and change a dimension under Parts, or ask Claude there for the change.
2. Check that "Track switch" is set correctly: 0 is right, 1 is left.
3. Download the print files from Build it > Parts and put them in `print-files/`, renamed to the names used here. Run `tools/set-infill-pattern.py` on the 3MF files: the design itself cannot set a pattern.
4. Update `source/`, `step/` and this file, so everything belongs to the same version.

In Claude Code:
1. Edit the text in `source/`. The language is described in `.3d-builds/artifact-type/v3/kernel/partdown.md`.
2. Check the model: copy `source/` to a temporary folder and run `tools/cad FOLDER --picture picture.png`. Fix new lines with `ERROR`. Help: `tools/cad --help options`.
3. Run `tools/export.sh`. It rebuilds all 3MF, STL and STEP files, left and right, in about half a minute. With a target folder as argument it writes there, handy to compare first.
4. Update this file and commit everything together.

- After a change here, the design on claude.ai is behind. Ask Claude there to take over `source/`, or make changes in one place only.
- Known message: `no_collisions()` reports the base against the plate and the track. Those are the ribs that clamp onto the studs.
- The strength calculations belong to the current dimensions. After a change to the lid or slider, rerun them: `tools/cad --help tests`.
- Don't edit an STL or 3MF by hand: the source gets out of step.

### The program in `.3d-builds/`
- This is Anthropic's 3D Builds program (about 33 MB). It is in `.gitignore`: no clear permission to redistribute it was found, and `source/` and the exports can be used without it.
- `tools/cad` checks all its files against `tools/3d-builds.sha256` on every start. Needs Node 22 or newer.
- After a fresh clone the folder is missing. Copy it from another computer, or ask Claude in the chat at the design to place it again. A newer version also needs a new `3d-builds.sha256`.
- The licenses of the components used are in the `THIRD_PARTY_NOTICES.txt` files there.

## Parts and print settings
Bambu Lab P2S with AMS 2 Pro, PETG, 0.2 mm layers, no supports. The 3MF holds walls, infill (cross hatch) and orientation; an STL only shape and orientation.

| Part | Walls | Infill | PETG | Size on the bed (mm) |
|---|---|---|---|---|
| Base | 3 | 25% | about 23 g | 80 x 32 x 31 |
| Lid | 3 | 25% | about 13 g | 78.7 x 40.3 x 33.8 |
| Slider (yellow) | 4 | 60% | about 3 g | 33.8 x 20.8 x 14.4 |

- In Bambu Studio, walls and infill are under Objects > Layers > Range. Empty fields on the part itself are normal; don't fill them in.
- The 3MF has one color. For a yellow slider: assign filament 2 to Slider and print by object, otherwise the printer changes color every layer.
- Print the base first and try it on the track.

## Also needed
- Plastic LEGO switch: 53407 (left) or 53404 (right)
- LEGO gear with 8 teeth: 3647 or 10928
- LEGO axle, 2 studs: 32062
- LEGO plate 2x4: 3020, under the open end of the base
- Mould King M motor
- Motor box: an "A Serial" box or a "powerbox" box that works with the Power Box app. See `../Seinhuis/CLAUDE.md`.

## Dimensions and sources
| Item | Value | Source |
|---|---|---|
| Slider stroke | 5.8 mm drawn, 6.4 mm from stop to stop | design |
| Travel per revolution | 25.13 mm (8 teeth, pitch 3.14 mm) | calculated |
| Rotation from side to side | about 83 degrees, up to 92 degrees at the stops | calculated |
| Motor | 48 x 23.2 x 23.6 mm | dimensions of LEGO 8883, not measured on the Mould King |
| Track, lever block and rod | see `track.part.txt` and `rod.part.txt` | LDraw models by users, not measured |
| Motor no load / stalled | 405 rpm / 11 N·cm | published for the LEGO motor at 9 V; unknown for Mould King |
| Push force with stalled motor | about 27 N | calculated from 11 N·cm |

The switch snaps over: first a firm push is needed, then it jumps to the other side by itself. That force has not been measured.

## Failed prints and what they taught
1. **First lid, with small snap edges:** came loose. Even a short tap was too long; at the end the gear climbed the teeth and pushed the slider and lid up.
2. **Second lid, with a spring strip (about 2 N):** stayed on, but the slider ratcheted over the gear before the switch snapped over. The push at the top and the resistance at the bottom tilt the slider up. **So don't make the hold-down springy again without measuring the snap-over force.**
3. **Third lid, rigid with two hooks under the base:** sits 0.15 mm above the slider. The motor now stalls against the end stop; pulses must therefore be short. It holds, but the tongue at the front fits poorly (probably its flat top sagged: the lid prints upside down) and nothing held the rear end down.

## Fourth lid and its base (current, not printed)
- The tongue and the roof of its pocket slope, so neither prints flat over air.
- The slope pushes the lid to the rear when the slider pushes up. Two stops on the lips, in front of the motor ribs, take that. Don't remove them.
- Two ridges on the lips click into notches near the rear, to keep the seam shut. The hooks still carry the load.
- The hooks are 20 mm wide (was 16), with a filled inner corner and less play. Their front edge stays at x = -14: at -12 they touch the track.
- The base has a 0.25 mm bevel on its bottom edge, so a first layer that spreads does not push the hooks outward.

## Calculated, not tested
- Slider blade (`test_blade`): 1.85 times the 27 N push force, required 1.5.
- Lid (`test_lid`): 2.24 times an estimated 35 N upward, required 1.5. A poor print can break around 25 N.
- A stricter trial (hooks only push, no friction; not kept in `source/`) gave 1.82 and 1.9 mm of bending, over the 1 mm limit. The third lid gave at most 1.16 and at least 3.5 mm.
- Fatigue, heat and wear are not in these calculations.

## Still to test
- Does the fourth lid close well: the tongue at the front, the ridges at the rear?
- Can the lid be opened well (pull the ridges outward), and do its hooks keep holding after long use?
- How warm does the motor get after many throws?
- Can a train pass through the switch from the wrong side? It would have to push the motor back.
- The right-hand version has never been printed.

## Pulse in Seinhuis
- Tested (25 December 2026, left drive, A Series box): 60% power and 50 ms throws the switch.
- At 60% power the stroke without load takes about 60 ms by calculation.
- Start with the app's default, 50 ms and 60%. If the switch doesn't snap over, first raise the power in steps of 10%, then the time in steps of 20 ms.
- For the rest of the pulse the motor stands still under power and gets warm.
