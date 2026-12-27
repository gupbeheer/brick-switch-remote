# Sensor board

Firmware for an ESP32 that reports track sensors to Seinhuis TMS. Each sensor is a hall
sensor under or between the rails; a small magnet under the train makes it switch as the
train passes. The board sends a `hit` over MQTT, and the server uses it to correct the
timings of the running train (see the user guide, [Sensors](../controller/docs/user-guide.md#9-sensors)).

One board takes up to 32 sensors. With wires of a few metres, one board can serve a whole
small layout; use a second board for a part that is far away.

## Parts

Per board:
- An ESP32 board (ESP32-WROOM-32 "DevKit"; an ESP32-C3 or -S3 also works, with other pins).
- A 5 V USB power supply and cable.

Per sensor:
- A digital hall switch that watches the field all the time, works at 3.3 V and has an
  open-collector (or open-drain) output: the **Allegro A1120** (A1120EUA-T or A1120LUA-T,
  3-pin through-hole). It runs on 3 to 24 V and switches on at 5 mT at most, with the
  south pole of a magnet facing its marked side. Mark the south side of every magnet.
- Not suitable: low-power hall sensors that look only now and then, such as the TI DRV5032
  (5 to 80 times a second). A magnet passes a sensor in about 30 ms, so they miss trains.
- The cheap A3144 works too, but needs 4.5 V or more (feed it from the board's 5 V pin and
  keep the pull-up at 3.3 V). Use the bare 3-pin part, not a "KY-003" module: those pull
  their output up to 5 V, which can damage the ESP32.
- 3-core cable (power, ground, signal) to the board.
- A 100 nF capacitor across power and ground, at the sensor.
- For wires longer than about a metre: a 10 kΩ resistor from the signal to 3.3 V at the
  board, and 1 kΩ in series with the signal into the pin.

Per train: one or two small neodymium disc magnets (see [Magnets](#magnets)).

## Magnets

Buy N52 (or N45) neodymium discs, nickel-plated:
- **4 × 2 mm** (diameter × height): fits inside the underside of a LEGO 1 × 1 round plate or
  brick, which is made to grip a stud of 4.8 mm. A drop of glue keeps it there.
- **5 × 2 mm** does not fit there: 5 mm is wider than the 4.8 mm hole, and forcing it can
  crack the part. Use it in a 3D-printed holder instead.
- Stronger (more distance): two discs stacked, or 5 × 3 mm in a printed holder.

How far a magnet reaches, for the A1120 (needs 5 mT; aim for twice that). Worked out from
the magnet's size on its axis, so take it as a guide, not a promise:

| Magnet | Up to about |
|---|---|
| 4 × 2 mm | 6 mm |
| 2 × (4 × 2 mm) stacked | 8 mm |
| 5 × 2 mm | 8 mm |
| 2 × (5 × 2 mm) stacked | 10 mm |

A pack of 20 is enough for three trains with spares. Put the south pole facing down
(towards the sensor): magnets stick to each other north to south, so mark one side of the
whole stack before you take them apart, and test each with a sensor and the serial monitor.

## Wiring

```
 hall sensor                         ESP32
 ┌─────────┐
 │  VCC  ──┼──────────────────────── 3.3 V   (A3144: 5 V)
 │  GND  ──┼──────────────────────── GND
 │  OUT  ──┼──────[1 kΩ]──────┬───── GPIO (for example 13)
 └─────────┘                  └[10 kΩ]─ 3.3 V
   100 nF between VDD and GND, close to the sensor
```

The output of an open-collector sensor is pulled to ground while a magnet is near it, and
pulled up to 3.3 V the rest of the time. For short wires the ESP32's own pull-up is
enough and the two resistors can be left out. Never pull the signal up to 5 V.

Pins on an ESP32-WROOM-32:
- Good: 4, 5, 13, 14, 16-19, 21-23, 25-27, 32, 33.
- 34-39: input only, without their own pull-up: only with the 10 kΩ resistor.
- Avoid 0, 2, 12 and 15 (they decide how the board boots) and 6-11 (flash memory).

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
