# MH-B sensor holder

A 3D-printed block that holds an MH-B (FC-51) infrared sensor beside straight LEGO® track,
looking across the rails. The sensor lies flat in a tray with a pin through its screw hole.
Behind it is a channel for the plugs, and a place to tie down the cable.

It is made to disappear in a LEGO city: a block of 4 x 8 studs with a studded lid, four bricks
high from the ground. Instead of the printed lid, a LEGO plate 4 x 8 (3035) in any color should
fit. Build on top of it, and on the studs in front.

<p>
  <img src="images/mh-b-sensor-holder.png" alt="The holder with its lid, clipped to a track tie" width="400">
  <img src="images/without-lid.png" alt="The holder without its lid, with the sensor in the tray" width="400">
</p>

The images are renders, not photos. All three parts have been printed and fit well (30 December 2026).
The size of the sensor board was drawn from a seller's figures and the place of its hole from a
photo, so another board can differ.

## Measure first

These boards differ. Measure yours, and change the line in `source/holder.part.txt` if it is off:

| Measure | Drawn | Fits | Line |
|---|---|---|---|
| Board length, without LEDs and pins | 31.3 mm | see the hole | `board_l` |
| Board width | 14.2 mm | up to 14.8 mm | `board_w` |
| Middle of the hole to the edge with the pins | 7.5 mm | up to 8.5 mm | `hole_back` |
| Hole | 3 mm | 3 mm or more | `pin_d` (2.8 mm) |

A board that is longer in front of the hole only sticks out a little further.
After a change, run `./export.sh`; it needs the program described in
[`../switch-drive/CLAUDE.md`](../switch-drive/CLAUDE.md).

## Printing

`print-files/mh-b-sensor-holder.3mf` holds all three parts with their settings. PETG, 0.2 mm layers, no
supports, cross hatch infill (set in the 3MF for Bambu Studio), studs up.

| Part | Walls | Infill | PETG | Size (mm) |
|---|---|---|---|---|
| `holder` | 3 | 15% | about 29 g | 31.8 x 95.7 x 33.7 |
| `lid` | 3 | 25% | about 7 g | 31.8 x 63.8 x 4.9 |
| `plate` | 3 | 25% | about 2 g | 31.8 x 15.8 x 4.9 |

Print the lid in the color of its surroundings, or skip it and use a LEGO plate.

**Fit of the studs.** On a Bambu Lab P2S with PETG the holes grip LEGO well as drawn, and studs of
5.0 mm fit well (4.8 mm, the size of a LEGO stud, came out too loose). They are drawn at 5.05 mm
for a little more grip. To take the lid off, push it up from the opening at the back. Another printer or filament can differ:
- Studs: print `print-files/stud-test.3mf`. It has pairs of 4.9, 5.0, 5.1 and 5.2 mm, starting
  at the cut corner. Press a LEGO brick 1 x 2 on each pair and set `stud_d` in all three parts to
  the best one.
- Holes: print the plate and press it on LEGO. Change `stud_grip` if it is too tight or too loose.
- PETG can leave strings in the holes. Remove them first; drying the filament helps.

## Putting it together

Also needed: a small cable tie (up to 4.5 mm wide).

1. Lay the sensor in the tray, parts up and LEDs towards the track, with the pin through the hole.
2. Push the plugs on from behind.
3. Put the cable tie under the bar in the floor of the channel, at the back, and pull it around
   the cable, so that a pull on the cable does not lift the sensor.
4. Press the plate (or a LEGO plate 2 x 4, 3020) under the far end, and the near end onto the two studs of a tie, outside
   the rail.
5. Turn the screw on the sensor until it sees a train but nothing behind it.
6. Press the lid on.

Leave the view of the LEDs free: on the studs in front, build no higher than about one brick.

The LEDs are drawn about 28 mm above the ties and 25 mm from the side of a train six studs
wide. For another height change `board_z` and `top_z`
by the same amount, in steps of 3.2 mm. Wider trains and curves leave less room: push the
widest train past by hand first.

License: [CC BY 4.0](LICENSE). LEGO® is a trademark of the LEGO Group, which does not sponsor,
authorize or endorse this project.
