// Copy this file to config.h (same folder) and fill it in. config.h is not committed:
// it holds your wifi and board passwords.
#pragma once

// Your wifi network (2.4 GHz; these boards have no 5 GHz).
#define WIFI_SSID "your-network"
#define WIFI_PASSWORD "your-wifi-password"

// The computer that runs Seinhuis TMS: its name as the server prints it at startup
// (for example "raspberrypi.local") or its IP address. MQTT_PORT is the server's MQTT_PORT.
#define MQTT_HOST "raspberrypi.local"
#define MQTT_PORT 1883

// As in Seinhuis TMS, Settings > General:
// BOARD_NAME is the device's "Board name" (a-z, 0-9 and "-", at most 32),
// BOARD_PASSWORD is the MQTT board's "Board password" under Driver settings.
#define BOARD_NAME "loop"
#define BOARD_PASSWORD "change-me-to-the-board-password"

// Password for updating this board over wifi (OTA), at least 8 characters. Not the board
// password: whoever has this one can put other firmware on the board. "" turns it off.
#define OTA_PASSWORD ""

// One line per sensor: { sensor number, GPIO pin }. The sensor number (0 to 31) is the
// "Sensor number" of that sensor in Settings.
#if defined(ESP8266)
// The GPIO number, not the D number on the board.
// D1 mini and NodeMCU: D1 = 5, D2 = 4, D5 = 14, D6 = 12, D7 = 13.
// Large Wemos D1 R1 (TX next to D1): D3 = 5, D4 = 4, D5 = 14, D6 = 12, D7 = 13.
// GPIO 16 also works, with a resistor to 3.3 V. Avoid the others.
#define SENSORS { {0, 5}, {1, 4}, {2, 14}, {3, 12}, {4, 13} }
#else
// ESP32: pins 34-39 have no pull-up of their own: use them only with a resistor to 3.3 V.
// Avoid 0, 2, 12 and 15 (boot) and 6-11 (flash).
#define SENSORS { {0, 13}, {1, 14}, {2, 25}, {3, 26}, {4, 27}, {5, 32}, {6, 33} }
#endif

// LEDs that Seinhuis TMS switches, such as those of a signal: { light number, GPIO pin }. The light
// number (0 to 31) is the "Light number" of that light in Settings; it has nothing to do with
// the sensor numbers. Each LED needs its own resistor (220 ohm), from the pin to its long leg, and its short leg
// to ground. A board may have sensors, lights or both: leave out the line it does not need.
// Example for a D1 mini, a signal on D1 (green), D2 (yellow) and D0 (red), with the sensors on D5,
// D6 and D7: SENSORS { {0, 14}, {1, 12}, {2, 13} } above, and
// #define LIGHTS { {0, 5}, {1, 4}, {2, 16} }
// Only if your LEDs are between 3.3 V and the pin, so that they are on when the pin is low:
// #define LIGHT_ACTIVE_LOW true

// true for hall sensors that pull the line to ground when a magnet is there (open collector,
// like the A1120 and A3144). false for a sensor that drives the line high.
#define SENSOR_ACTIVE_LOW true

// A new level must hold this long before it counts (filters spikes on long wires).
#define SENSOR_STABLE_MS 3
// After a hit, the same sensor stays quiet this long. The server's "Ignore repeats within"
// does the real filtering; keep this well below it.
#define SENSOR_HOLDOFF_MS 150

// A LED that shows the connection: off = no wifi, blinking = no server, on = connected;
// it goes out briefly on every hit. -1 for none. Many ESP32 and ESP8266 boards have one on pin 2.
#define STATUS_LED_PIN 2
// Only if the LED works the wrong way round: true if it is on when its pin is low. Without
// this line it is true for an ESP8266 and false for an ESP32.
// #define STATUS_LED_ACTIVE_LOW true
