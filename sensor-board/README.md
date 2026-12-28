# Sensor board

Firmware for an ESP32 that reports track sensors to Seinhuis TMS. Each sensor is a hall
sensor under or between the rails; a small magnet under the train makes it switch as the
train passes. The board sends a `hit` over MQTT, and the server uses it to correct the
timings of the running train (see the user guide, [Sensors](../Seinhuis-TMS/docs/user-guide.md#9-sensors)).

One board takes up to 32 sensors. With wires of a few metres, one board can serve a whole
small layout; use a second board for a part that is far away.

## Parts

Per board:
- An ESP32 board (ESP32-WROOM-32 "DevKit"; an ESP32-C3 or -S3 also works, with other pins).
- A 5 V USB power supply and cable.

Per sensor:
- A digital hall switch (see [Which sensors work](#which-sensors-work)). Two good choices:
  - **TI DRV5033AJ** in TO-92 (`DRV5033AJQLPG`): works at 3.3 V and reacts to either pole
    of a magnet, so you cannot fit a magnet the wrong way round. It switches on at about
    6.9 mT, so use a 5 × 2 mm magnet or two stacked 4 × 2 mm. Sold by Mouser and DigiKey.
    (The more sensitive FA version is hard to find in TO-92.)
  - **A3144** (bare 3-pin part): cheap and easy to get, but it needs 5 V (see
    [5 V sensors](#5-v-sensors)) and reacts to the south pole only, so mark that side of
    every magnet. It needs a stronger field: try one with your magnet before buying many.
- 3-core cable (power, ground, signal) to the board.
- A 100 nF capacitor across power and ground, at the sensor.
- For wires longer than about a metre: a 10 kΩ resistor from the signal to 3.3 V at the
  board, and 1 kΩ in series with the signal into the pin.

Per train: one or two small neodymium disc magnets (see [Magnets](#magnets)).

## Which sensors work

A sensor works with this board when it watches the field all the time and its output only
pulls the signal to ground ("open collector" or "open drain" in its datasheet).

At 3.3 V (wire VCC to 3.3 V):

| Sensor | Supply | Reacts to | Switches on at | Package |
|---|---|---|---|---|
| **TI DRV5033** (AJ, FA) | 2.7 V and up | either pole | about 6.9 mT (AJ), 3.5 mT (FA) | TO-92 (AJ), SOT-23 |
| Allegro A1120 | 3-24 V | south pole only | 5 mT at most | TO-92 |
| TI DRV5023 (FA) | 2.5-38 V | south pole only | about 3.5 mT | TO-92, SOT-23 |
| Honeywell SS341RT | 3-28 V | north pole only | about 7.5 mT | SOT-23 only (needs an adapter board) |

At 5 V (wire VCC to the board's 5 V pin, see [5 V sensors](#5-v-sensors)):

| Sensor | Supply | Reacts to | Notes |
|---|---|---|---|
| Melexis US5881 | 3.5-24 V | south pole (TO-92) | Not enough at 3.3 V. |
| A3144 | 4.5 V and up | south pole | Cheap. Buy the bare 3-pin part, never a "KY-003" module. |

With a sensor that reacts to one pole only, mark that side of every magnet and fit it
facing down.

Do not use:
- Low-power hall sensors that look only now and then, such as the TI DRV5032 (5 to 80 times
  a second) or the AH180. A magnet passes a sensor in about 30 ms, so they miss trains.
- Latching hall sensors, such as the US1881: they stay on until the other pole comes by.

Without a hall sensor, these work as they are (no firmware change):
- A reed switch: a glass tube that closes near a magnet. No power: one wire to the pin, one to
  ground. The glass breaks easily, and it needs a stronger magnet lying along it.
- An infrared reflective sensor (a TCRT5000 module): sees the underside of the train, so
  no magnet. Strong light can fool it; set it with the screw on the module. Most modules pull
  their output up to their supply, so run the module at 3.3 V.
- A light gate across the track: an infrared LED on one side, a receiver on the other.

## Magnets

Buy N52 (or N45) neodymium discs, nickel-plated:
- **4 × 2 mm** (diameter × height): fits inside the underside of a LEGO 1 × 1 round plate or
  brick, which is made to grip a stud of 4.8 mm. A drop of glue keeps it there.
- **5 × 2 mm** does not fit there: 5 mm is wider than the 4.8 mm hole, and forcing it can
  crack the part. Use it in a 3D-printed holder instead.
- Stronger (more distance): two discs stacked, or 5 × 3 mm in a printed holder.

How far a magnet reaches with at least 10 mT, which is enough for a sensor that switches on
at 5 mT or less (the A1120, the DRV5033FA in most cases). For the DRV5033AJ the distances
are about 2 mm shorter; for an A3144, try your magnet first. Worked out from the magnet's size on its axis, so take it as a guide,
not a promise:

| Magnet | Up to about |
|---|---|
| 4 × 2 mm | 6 mm |
| 2 × (4 × 2 mm) stacked | 8 mm |
| 5 × 2 mm | 8 mm |
| 2 × (5 × 2 mm) stacked | 10 mm |

A pack of 20 is enough for three trains with spares. For a sensor that reacts to one pole
only, that pole faces down (towards the sensor): magnets stick to each other north to
south, so mark one side of the whole stack before you take them apart, and test each with
a sensor and the serial monitor.

## Where to buy

Checked in December 2026; stock and prices change, so check before ordering.
- [Tinytronics](https://www.tinytronics.nl/) (Netherlands): the bare
  [3144 Hall Effect Sensor](https://www.tinytronics.nl/en/sensors/magnetic-field/3144-hall-effect-switch),
  neodymium magnets of [4 × 2 mm](https://www.tinytronics.nl/en/tools-and-mounting/installation-and-mounting-material/magnets/xmp-neodymium-magnet-4x2mm-n52)
  and [5 × 2 mm](https://www.tinytronics.nl/nl/gereedschap-en-montage/installatie-en-montagemateriaal/magneten/xmp-neodymium-magneet-5x2mm-n52)
  (N52), resistors, capacitors and cable: one order for the A3144 option. Not their
  "Hall Effect Switch Module": a 5 V module that may come with an analog SS49E.
- [Mouser](https://www.mouser.com/c/sensors/magnetic-sensors/?m=Texas+Instruments&series=DRV5033)
  and [DigiKey](https://www.digikey.com/en/products/base-product/texas-instruments/296/DRV5033/21594):
  the `DRV5033AJQLPG`. Both deliver to the Netherlands and ship free from €75; below that
  shipping (about €20-25) costs more than ten sensors.
- ESP32 boards: any ESP32-WROOM-32 development board, for example from
  [Bitsandparts](https://www.bitsandparts.nl/ESP32-WROOM-Ontwikkelboard-WiFi-Bluetooth-USB-C-CH340-p1922241),
  [Openelab](https://openelab.io/nl/products/esp32-wroom-32-wifi-bluetooth) or
  [Otronic](https://www.otronic.nl/en/esp32-wroom-4mb-devkit-v1-board-with-wif-149997564.html). Boards with a CH340 or CP2102 USB
  chip work the same; your computer may need the driver for that chip.

## Wiring

```
 hall sensor                         ESP32
 ┌─────────┐
 │  VCC  ──┼──────────────────────── 3.3 V   (5 V sensors: 5 V)
 │  GND  ──┼──────────────────────── GND
 │  OUT  ──┼──────[1 kΩ]──────┬───── GPIO (for example 13)
 └─────────┘                  └[10 kΩ]─ 3.3 V
   100 nF between VCC and GND, close to the sensor
```

The output of an open-collector sensor is pulled to ground while a magnet is near it, and
pulled up to 3.3 V the rest of the time. For short wires the ESP32's own pull-up is
enough and the two resistors can be left out. Never pull the signal up to 5 V.

Pins on an ESP32-WROOM-32:
- Good: 4, 5, 13, 14, 16-19, 21-23, 25-27, 32, 33.
- 34-39: input only, without their own pull-up: only with the 10 kΩ resistor.
- Avoid 0, 2, 12 and 15 (they decide how the board boots) and 6-11 (flash memory).

### 5 V sensors

A sensor that needs 5 V works too, when it is wired so that the ESP32 pin never sees 5 V
(its pins are made for 3.3 V):
- Power the sensor from the board's 5 V pin, and share the ground with the ESP32.
- Its output must be open collector or open drain: it only connects the signal to ground.
- Pull the signal up to 3.3 V (the ESP32's own pull-up, or 10 kΩ to 3.3 V), never to 5 V.
  The pin then sees 0 V with a magnet and 3.3 V without.

Extra parts are needed for:
- Modules with their own pull-up to their supply (the KY-003 and many TCRT5000 modules):
  run the module at 3.3 V if its sensor works there (a TCRT5000 module usually does; the
  A3144 on a KY-003 does not), or remove the pull-up resistor from the module. A divider
  behind such a pull-up leaves too little voltage for the ESP32 to read reliably.
- Sensors whose output drives the line high itself ("push-pull") at 5 V: a divider of
  10 kΩ from the output to the pin and 20 kΩ from the pin to ground (5 V becomes about
  3.3 V), instead of the 1 kΩ and 10 kΩ above. For these, set `SENSOR_ACTIVE_LOW` to match
  the sensor's output.

A 5 V hall sensor takes about 5 mA, so ten of them (50 mA) are no problem for the 5 V pin,
which passes the USB supply through.

## Placing sensors and magnets

- Put a sensor a little before the stop point of a block, on plain track (not a switch,
  crossing or buffer). Its square in the track drawing must be inside the block; the server
  does not check a sensor on or after the stop point.
- Between the rails, on the sleepers, the sensor is a few millimetres below the train.
  Under the track it is about 8-10 mm away; then use a stacked or larger magnet.
- Keep the sensor and its holder below the top of the rails, and out of the way of the
  moving parts of switches and of anything that hangs under the trains.
- Put the magnet under the front of the locomotive, in the middle between the rails, as
  low as it can go without touching the track or a switch. A
  train that reverses passes its sensors a train length later: check on your layout that
  it still falls within the server's window (a hand check in the sensors spec).

## Setting up

1. In Seinhuis TMS, **Settings** > **General**:
   - Under **Driver settings**, give **MQTT board** a **Board password** (8 to 64 characters).
   - Under **Devices**, **Add device** with driver **MQTT board**, and give it a **Board name**,
     for example `loop`.
   - Under **Sensors**, add each sensor in **New sensor**: choose this device and set its
     **Sensor number**.
2. Copy `config.example.h` to `config.h` and fill it in: wifi, the server's name or IP
   address (as the server prints it at startup), the same board name and password, and one
   `{ sensor number, pin }` per sensor.
3. Install the Arduino IDE (or `arduino-cli`) with the ESP32 core by Espressif, and the
   library **PubSubClient** by Nick O'Leary.
4. Open `sensor-board.ino`, choose your board (for example "ESP32 Dev Module") and its port,
   and upload.

With `arduino-cli`:

```bash
arduino-cli core install esp32:esp32
arduino-cli lib install PubSubClient
arduino-cli compile --fqbn esp32:esp32:esp32 sensor-board
arduino-cli upload --fqbn esp32:esp32:esp32 -p <port> sensor-board
```

## Checking it

- Open the serial monitor at 115200 baud. The board prints its sensors and pins, its IP
  address, "Connected to …", and a line for every hit.
- The status LED (pin 2 on many boards): off = no wifi, slow blinking = no server, fast
  blinking = an error in `config.h` (see the serial monitor), on = connected. It goes out
  briefly on every hit.
- In Settings the device shows **online**. On the **Drive** page a sensor's dot flashes when
  you hold a magnet over it.
- "state 4" or "state 5" in the serial monitor: the server refused the board name or
  password. Check both against Settings.

## Notes

- A hit that happens while the board is not connected is not sent later: the server times
  a hit when it arrives, so a late hit would put the train in the wrong place.
- The board sends one hit per pass. The server ignores repeats within its own **Ignore
  repeats within** time (2000 ms by default), which covers a second magnet or a long train.
- The logic that turns samples into hits is in `sensor_logic.h` and is tested on a computer:
  `sh test/run.sh`.
