# Sensor board

Firmware for an ESP32 or ESP8266 that reports track sensors to Seinhuis TMS. Each sensor is a hall
sensor under or between the rails; a small magnet under the train makes it switch as the
train passes. The board sends a `hit` over MQTT, and the server uses it to correct the
timings of the running train (see the user guide, [Sensors](../Seinhuis-TMS/docs/user-guide.md#9-sensors)).
It can also switch LEDs, such as those of a [signal](../track-signal/README.md): see [LEDs and signals](#leds-and-signals).

An ESP32 takes up to 32 sensors, as far as it has pins; an ESP8266 takes 5, or 6 with a
resistor (see [ESP8266 pins](#esp8266-pins)). With wires of a few metres, one board can serve a whole
small layout; use a second board for a part that is far away.

## Parts

Per board:
- An ESP32 board (ESP32-WROOM-32 "DevKit"; an ESP32-C3 or -S3 also works, with other pins),
  or an ESP8266 board such as a NodeMCU or Wemos D1 mini. An ESP-01 has too few pins.
  There is a printed [housing](../d1-mini-housing/README.md) for a D1 mini.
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
- An infrared obstacle sensor (an MH-B module, also sold as FC-51 or "Flying Fish"): sees
  the side of the train from beside the track, so no magnet. See
  [MH-B infrared modules](#mh-b-infrared-modules).
- A light gate across the track: an infrared LED on one side, a receiver on the other.

### MH-B infrared modules

A small board with three pins (VCC, GND, OUT), a clear and a black LED at the front and a
screw to set the distance. Not yet tried with this firmware, so test one before you build
them in.
- Wire VCC to 3.3 V, not 5 V: most of these modules pull OUT up to their supply. Sellers
  give 3.3 V or 3.6 V as the lowest supply, so check that yours works at 3.3 V.
- OUT goes low when it sees something, so keep `SENSOR_ACTIVE_LOW` at `true`.
- Put it beside the track, pointing across the rails; there is a printed
  [holder](../mh-b-sensor-holder/README.md) for it. It sees about 2 to 30 cm, so between
  the rails it is probably too close to the train.
- Turn the screw until it sees the train but not what is behind it. Dark trains reflect
  less, so set it with your darkest one. Keep it out of sunlight.
- It sees the whole train, not one point: a gap between two cars can give another hit. If a
  train takes longer than 2 seconds to pass, raise **Ignore repeats within** in Settings.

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
 hall sensor                         ESP32 or ESP8266
 ┌─────────┐
 │  VCC  ──┼──────────────────────── 3.3 V   (5 V sensors: 5 V)
 │  GND  ──┼──────────────────────── GND
 │  OUT  ──┼──────[1 kΩ]──────┬───── GPIO (for example 13)
 └─────────┘                  └[10 kΩ]─ 3.3 V
   100 nF between VCC and GND, close to the sensor
```

The output of an open-collector sensor is pulled to ground while a magnet is near it, and
pulled up to 3.3 V the rest of the time. For short wires the board's own pull-up is
enough and the two resistors can be left out. Never pull the signal up to 5 V.

Pins on an ESP32-WROOM-32:
- Good: 4, 5, 13, 14, 16-19, 21-23, 25-27, 32, 33.
- 34-39: input only, without their own pull-up: only with the 10 kΩ resistor.
- Avoid 0, 2, 12 and 15 (they decide how the board boots) and 6-11 (flash memory).

### ESP8266 pins

In `config.h`, use the GPIO number, not the D number printed on the board:

| On the board | GPIO | For a sensor |
|---|---|---|
| D1, D2, D5, D6, D7 | 5, 4, 14, 12, 13 | Good. |
| D0 | 16 | Only with the 10 kΩ resistor: it has no pull-up of its own. |
| D3, D4 | 0, 2 | Avoid: the board does not boot while a magnet is at the sensor. D4 is also the LED. |
| RX | 3 | Avoid: shared with the USB chip, which may hold the signal high. |
| TX, D8 | 1, 15 | Not possible: serial monitor, and held low to boot. |

The table is for a D1 mini and a NodeMCU. The large **Wemos D1 (R1)**, shaped like an Arduino Uno
with TX printed next to D1, numbers its pins differently:

| On a Wemos D1 R1 | GPIO | For a sensor |
|---|---|---|
| D3, D4, D5, D6, D7 | 5, 4, 14, 12, 13 | Good. |
| D2 | 16 | Only with the 10 kΩ resistor. |
| D8, D9 | 0, 2 | Avoid: boot pins; D9 is also the LED. |
| D0 (RX) | 3 | Avoid: shared with the USB chip. |
| D1 (TX), D10 | 1, 15 | Not possible. |

Its D11 to D15 are the same pins as D7, D6, D5, D4 and D3. Compile for it with
`--fqbn esp8266:esp8266:d1`.

GPIO 6-11 belong to the flash memory. Where this page says ESP32 about voltages and
resistors, the same goes for an ESP8266: its pins are made for 3.3 V too.

### 5 V sensors

A sensor that needs 5 V works too, when it is wired so that the ESP32 pin never sees 5 V
(its pins are made for 3.3 V):
- Power the sensor from the board's 5 V pin, and share the ground with the ESP32.
- Its output must be open collector or open drain: it only connects the signal to ground.
- Pull the signal up to 3.3 V (the ESP32's own pull-up, or 10 kΩ to 3.3 V), never to 5 V.
  The pin then sees 0 V with a magnet and 3.3 V without.

Extra parts are needed for:
- Modules with their own pull-up to their supply (the KY-003, MH-B and many TCRT5000 modules):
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

## LEDs and signals

A free pin can switch a LED for Seinhuis TMS. A board may have sensors, LEDs or both. Wire each LED
with its own resistor: pin, 220 Ω, long leg; short leg to ground. That gives about 4 to 6 mA with a
red, yellow or green LED of 2 to 2.2 V. Connect nothing heavier than a LED to a pin.

On a D1 mini with three sensors, one signal still fits:

| D1 mini | GPIO | For |
|---|---|---|
| D5, D6, D7 | 14, 12, 13 | sensors 0, 1, 2 |
| D1 | 5 | light 0, green |
| D2 | 4 | light 1, yellow |
| D0 | 16 | light 2, red |

```cpp
#define SENSORS { {0, 14}, {1, 12}, {2, 13} }
#define LIGHTS { {0, 5}, {1, 4}, {2, 16} }
```

A board with only LEDs leaves `SENSORS` out. A D1 mini then has room for two signals: D1, D2, D0 and D5,
D6, D7. Not for LEDs: D3, D4 and TX. On D3 or D4 a LED can keep the board from booting. On an ESP32, pins 34
to 39 are inputs only.

In Seinhuis TMS, add each LED under **Layout** > **Lights** with its **Light number**, and then a signal
([user guide](../Seinhuis-TMS/docs/user-guide.md#a-signal-with-leds-on-a-board)).

The LEDs are off until the server has set them, and go off when the board loses the server: a dark signal
is better than an old green one. This part has not been tried on a real board yet.

## Setting up

1. In Seinhuis TMS, **Settings**:
   - Under **Hardware** > **MQTT board**, give it a **Board password** (8 to 64 characters).
   - Under **MQTT board**, choose **New device** and give it a **Board name**, for example
     `loop`.
   - Under **Layout** > **Sensors** > **New sensor**, add each sensor: choose this device and
     set its **Sensor number**.
2. Copy `config.example.h` to `config.h` and fill it in: wifi, the server's name or IP
   address (as the server prints it at startup), the same board name and password, and one
   `{ sensor number, pin }` per sensor.
3. Install the Arduino IDE (or `arduino-cli`) with the ESP32 core by Espressif
   or the ESP8266 core by the ESP8266 Community, and the library **PubSubClient** by Nick O'Leary.
4. Open `sensor-board.ino`, choose your board (for example "ESP32 Dev Module" or "LOLIN(WEMOS) D1 R2 & mini") and its port,
   and upload.

With `arduino-cli`:

```bash
arduino-cli core install esp32:esp32
arduino-cli lib install PubSubClient
arduino-cli compile --fqbn esp32:esp32:esp32 sensor-board
arduino-cli upload --fqbn esp32:esp32:esp32 -p <port> sensor-board
```

For an ESP8266 (`d1_mini`, or `nodemcuv2` for a NodeMCU):

```bash
arduino-cli config init
arduino-cli config add board_manager.additional_urls https://arduino.esp8266.com/stable/package_esp8266com_index.json
arduino-cli core update-index
arduino-cli core install esp8266:esp8266
arduino-cli lib install PubSubClient
arduino-cli compile --fqbn esp8266:esp8266:d1_mini sensor-board
arduino-cli upload --fqbn esp8266:esp8266:d1_mini -p <port> sensor-board
```

## Updating over wifi

A board that is built in can get new firmware over wifi (OTA). This is off until you set a
password for it, and the first upload with that password still goes over USB.

1. In `config.h`, give `OTA_PASSWORD` at least 8 characters; not the same as the board
   password.
2. Upload once over USB. On an ESP8266, then press the reset button once: without that, the
   first update over wifi cannot restart the board.
3. The serial monitor shows the IP address and "Updates over wifi are on".

After that, with the board's IP address (`esp32:esp32:esp32` for an ESP32):

```bash
arduino-cli compile --fqbn esp8266:esp8266:d1_mini sensor-board
arduino-cli upload --fqbn esp8266:esp8266:d1_mini -p <ip-address> --protocol network --discovery-timeout 10s sensor-board
```

It asks for the password. "Port not found" means that it did not see the board on the network;
`arduino-cli board list --discovery-timeout 10s` shows the boards it does see. In the Arduino IDE the board shows up under **Port** by its name.

- Stop the trains first: the board is offline during the update and sees no trains.
- `config.h` is part of the firmware, so upload the one that belongs to this board. With more
  boards, keep a copy for each, such as `config-loop.h` (not committed either), and copy the
  right one to `config.h` before you compile.
- A mistake in the wifi name or password, the board name or `OTA_PASSWORD` cuts the board
  off from updates over wifi; then use USB. After any other mistake in `config.h` it can still
  be updated over wifi.
- If the board does not answer, check that the computer is on the same network and that its
  firewall lets the board connect back.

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
