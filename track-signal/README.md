# Track signal

A 3D-printed signal after the Dutch ones, for beside LEGO® track: a black shield with green at the
top, yellow in the middle and red at the bottom, each with its own 3 mm LED and hood, on a grey mast.
It stands about 12 cm high. The foot clips onto two studs of a track tie and stands on the ground beside the track.

<p>
  <img src="images/track-signal.png" alt="The signal beside a piece of track" width="400">
  <img src="images/front.png" alt="The signal as the train sees it" width="400">
</p>

The images are renders, not photos. **Nothing has been printed yet.** Print one and try it before you make more.

## Printing

`print-files/track-signal.3mf` holds all four parts with their settings. PETG, 0.2 mm layers, no
supports, cross hatch infill (set in the 3MF for Bambu Studio).

| Part | Color | Lies on | PETG | Size (mm) |
|---|---|---|---|---|
| `head` | black | its back, hoods up | about 5 g | 46 x 16 x 15 |
| `cover` | black | its outside | about 1 g | 31.7 x 10.1 x 3.3 |
| `mast` | grey | its front, channel up | about 3 g | 83.6 x 11 x 6 |
| `foot` | grey | its top, holes up | about 6 g | 39.7 x 31.8 x 8.2 |

Print the black and the grey parts separately, or assign two filaments and print by object.

If something does not fit, change the line in `source/` and run `./export.sh` (it needs the program
described in [`../switch-drive/CLAUDE.md`](../switch-drive/CLAUDE.md)):

| Fit | Drawn | Line |
|---|---|---|
| LED in its hole | 3.2 mm, rim 4.3 mm | `led_d`, `led_rim` in `head.part.txt` |
| Mast in the head and the foot | 0.2 mm play, ribs for grip | `fit` in `head.part.txt` and `foot.part.txt`, `rib_out` in `mast.part.txt` |
| Foot on studs | as on the [sensor holder](../mh-b-sensor-holder/README.md) | `stud_grip` in `foot.part.txt` |
| Height | 68 mm of mast | `mast_h` in `mast.part.txt` |

## Also needed

- Three 3 mm LEDs, diffused: green, yellow and red. On a 3.3 V pin, take a green one with a forward
  voltage of about 2 to 2.2 V; the bright green kind needs about 3 V and hardly lights up.
- Three resistors of 220 Ω (for 3.3 V).
- Four thin wires, at most about 1.5 mm thick with their insulation, and heat-shrink tube.

## Putting it together

<img src="images/section.png" alt="The signal cut through the middle" width="400">

1. Try each LED first, with its resistor.
2. Wire the LEDs outside the head, as described in [Wiring the LEDs](#wiring-the-leds), and test all three colors again.
3. Push the LEDs into the head from behind, up to their rim: green at the top, red nearest the mast.
4. Bring the four wires down through the neck. Push the mast into the neck, its open side to the back, up to
   its shoulder, and press the wires into the channel.
5. Bring the wires down through the foot, and push the mast into it. The head looks along the track. Put the
   resistors at the other end of the wires, in the three plus wires.
6. Test the LEDs, then press the cover into the back of the head. A drop of glue helps if the mast is loose.
7. Lead the wires out under the foot, away from the track, and press the foot onto the two studs of a tie.

### Wiring the LEDs

The long legs of the LEDs do part of the wiring: the three minus legs become one shared wire.

1. Mark the plus, the long leg, before you cut anything. Afterwards only the flat side of the rim
   shows it: that is usually the minus.
2. Make a jig of cardboard or wood with three 3 mm holes, 9 mm apart. Put the LEDs in it in their order,
   with all minus legs on the same side. Do not solder in the printed head: PETG goes soft.
3. Bend the minus legs square, about 2 mm behind the rim, towards the mast. Hold the leg with
   pliers next to the LED, so that the LED does not crack. Each leg now reaches the next LED.
4. Solder the minus legs together, cut off what sticks out below the red LED, and solder the
   ground wire there.
5. Cut the plus legs to 4 to 5 mm, bend them towards the mast too, and solder a wire to each. Put
   heat-shrink tube over every plus leg: plus and minus are only 2.5 mm apart.

```
 minus  plus
  │      ╷
  ├─ G ──┴── green wire
  │      ╷
  ├─ Y ──┴── yellow wire
  │      ╷
  ├─ R ──┴── red wire
  │
  └── ground wire
```

Keep everything flat and in the middle: there is about 6 mm between the LEDs and the cover, and
about 4.7 mm between the ribs of the cover. Solder for 2 to 3 seconds at a time, and let the LED cool in between.

### Placing the signal

Place the signal to the right of the track as the train drives, a little past the place where the train stops.
The foot is symmetrical, so the signal can look either way. The head is 40 mm from the middle of
the track, for straight track. Push your widest train past by hand first.

On a baseplate, the foot also fits over the studs beside the track, if the track is on that baseplate.

To use it, connect it to an ESP32 or ESP8266 with the [sensor board firmware](../sensor-board/README.md#leds-and-signals), and
add it in Seinhuis TMS as in the [user guide](../Seinhuis-TMS/docs/user-guide.md#a-signal-with-leds-on-a-board).

License: [CC BY 4.0](LICENSE). LEGO® is a trademark of the LEGO Group, which does not sponsor,
authorize or endorse this project.
