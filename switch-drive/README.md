# Switch drive

A 3D-printed housing that clips onto the baseplate next to a plastic LEGO®
train switch. A motor turns a gear, which moves a slider; the slider pushes the
switch's own rod over. The switch itself is not modified: only its lever is
taken off.

<p>
  <img src="images/assembly-left.png" alt="The drive next to a left-hand switch" width="400">
  <img src="images/without-lid-left.png" alt="The drive without its lid: motor, gear and yellow slider" width="400">
</p>

The images are renders of the design, not photos.

## Parts

<img src="images/drive-left.png" alt="Base, lid and slider of the left-hand drive" width="400">

Print files are in [`print-files/`](print-files/), in `left/` (left switch) and
`right/` (right switch). Each part comes as 3MF (with walls, infill and
orientation set) and as STL. `switch-drive-*.3mf` holds all parts together.

| Part | Walls | Infill | PETG | Size on the bed (mm) |
|---|---|---|---|---|
| `base` | 3 | 25% | about 23 g | 80 x 32 x 31 |
| `lid` | 3 | 25% | about 13 g | 78.7 x 40.3 x 33.8 |
| `slider` (yellow) | 4 | 60% | about 3 g | 33.8 x 20.8 x 14.4 |

PETG, 0.2 mm layers, no supports, cross hatch infill (set in the 3MF for Bambu Studio).

- In Bambu Studio, walls and infill are under Objects > Layers > Range.
- The 3MF has one color. For a yellow slider, assign a second filament to the
  slider and print by object, otherwise the printer changes color every layer.
- Print the base first and check that it fits on your track.

STEP files for editing in other CAD programs are in [`step/`](step/), with
`assembly-*.step` holding the drive together with motor and track.

## Also needed

- Plastic LEGO switch: 53407 (left) or 53404 (right)
- LEGO gear with 8 teeth: 3647 or 10928
- LEGO axle, 2 studs long: 32062
- LEGO plate 2x4: 3020, under the open end of the base
- Mould King M motor (the size of a LEGO Power Functions M motor)
- A motor box and the app: see [`../Seinhuis/`](../Seinhuis/README.md)

## Status

- The left-hand drive has been printed and throws the switch at 60% power and
  a 50 ms pulse.
- That lid and base stay in place. How they hold up after long use is not yet
  known.
- The lid and base in these files are newer: they should close better, but have
  not been printed yet. They do not fit the earlier lid or base.
- The right-hand version is a mirror image and has never been printed.
- Strength figures in the design are calculated, not tested.

## Source

The drive was designed with Claude's 3D Builds. Its source in
[`source/`](source/) is plain text in the Partdown CAD language. The program
that turns it into print files is not included in this repository, so
[`tools/`](tools/) only works where that program is installed. The print and
STEP files can be used without it.

License: [CC BY 4.0](LICENSE).
