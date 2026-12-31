# D1 mini housing

A 3D-printed housing for a WeMos D1 mini (ESP8266, micro-USB), such as the one that runs the
[sensor board](../sensor-board/README.md) firmware. It is also a base to build on: a box of 6 x 8
studs, four bricks high, with studs on its walls and holes for a baseplate underneath.

- **With the lid** it is a plain block with studs on top. A LEGO® plate 6 x 8 (3036) in any color
  should fit instead.
- **Without the lid** the walls go on as brick walls of one stud thick, for a signal box or
  another building around the board.

<p>
  <img src="images/d1-mini-housing.png" alt="The housing with its lid" width="400">
  <img src="images/section.png" alt="The housing cut open, with the board in its holder" width="400">
</p>

The images are renders, not photos. **Only the board test has been printed.** The first one did not hold the
board (see [what it taught](#first-board-test)); the second one, which the files now hold, passed its test on
31 December 2026. The whole housing and the lid have not been printed yet.
The board's thickness was measured on a real one; the places of its parts were read from photos.

## Solder the pins on the right side

The board lies with the flat wifi module down. Put the pin headers on **the side with the USB socket
and the reset button**, pointing away from the board, and solder them on the side of the wifi module.
Use plain male headers. With plugs of 14 mm there is about 7 mm left under the lid for the wires to bend.

## Printing

PETG, 0.2 mm layers, no supports, cross hatch infill (set in the 3MF for Bambu Studio), studs up.
`print-files/d1-mini-housing.3mf` holds the housing and the lid.

| Part | Walls | Infill | PETG | Size (mm) |
|---|---|---|---|---|
| `board-test` | 3 | 15% | about 13 g | 35 x 46.9 x 20.8 |
| `housing` | 3 | 15% | about 42 g | 47.8 x 63.8 x 40.1 |
| `lid` | 3 | 25% | about 10 g | 47.8 x 63.8 x 4.9 |

**Board test first.** `print-files/board-test.3mf` is the holder for the board and the USB opening,
cut out of the housing. Try the board and your USB cable in it, and change these lines in
`source/housing.part.txt` if needed:

| What you see | Line |
|---|---|
| Board too long or too wide | `board_l`, `board_w` |
| Finger or lip does not reach over the board, or presses on it | `board_t` (1 mm) |
| USB plug sits too far to one side | `usb_x` (1 mm from the middle, towards the reset button) |
| USB plug does not go in all the way | `plug_w`, `plug_h` (13 x 10 mm) |

After a change, run `./export.sh`; it needs the program described in
[`../switch-drive/CLAUDE.md`](../switch-drive/CLAUDE.md). It does not redraw `images/insert-board.png`.

The studs and their holes have the sizes that fit well on the
[MH-B sensor holder](../mh-b-sensor-holder/README.md#printing). For another printer or filament, use the
stud test there. In the lid and in the bottom 12 holes grip; the others are wider, so that both come off again.

## Putting it together

Also needed: a small cable tie (up to 4.5 mm wide).

![Inserting the board in four steps, with one side wall left out](images/insert-board.png)

1. Load the firmware over USB and check that it works.
2. Hold the board with the pins up. Slide the end with the antenna under the lip, then press the USB
   end down until the finger clicks over the edge. To take it out, bend the finger outward.
3. Bring the sensor cables in through the opening at the back and push the plugs on the pins.
4. Put the cable tie through the tunnel in front of that opening and pull it around the cables, so
   that a pull on them does not reach the pins.
5. Plug in the USB cable and press the lid on. To take it off, pry it up at the notch in either
   long side.

The reset button can be reached with the lid off. Keep the antenna end free of metal.

## First board test

It rocked, came up easily and then slid sideways over the guides. Causes, and what changed:

- The wifi module sticks out about 0.7 mm past the antenna end of the board. It hit the foot of the lip,
  so the USB end came to lie on top of its stops. That foot now stands 1.6 mm back.
- The module is thicker than drawn (4 mm under the board, not 3), and the board lay on it. Now the
  board rests on its four corners and the module hangs free.
- The guides ended level with the top of the board. They are now 2 mm higher and longer.
- The lip is wider (20.8 mm), so the board cannot twist up on the side of the reset button. There is no room for a
  second finger there. The hook of the finger reaches 1.1 mm instead of 0.9 mm.
- The USB socket is 1 mm off the middle. The opening moved with it.

License: [CC BY 4.0](LICENSE). LEGO® is a trademark of the LEGO Group, which does not sponsor,
authorize or endorse this project.
