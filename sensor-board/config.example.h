// Copy this file to config.h (same folder) and fill it in. config.h is not committed:
// it holds your wifi and board passwords.
#pragma once

// Your wifi network (2.4 GHz; an ESP32 has no 5 GHz).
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

// One line per sensor: { sensor number, GPIO pin }. The sensor number (0 to 31) is the
// "Sensor number" of that sensor in Settings. Pins 34-39 have no pull-up of their own:
// use them only with a resistor to 3.3 V. Avoid 0, 2, 12 and 15 (boot) and 6-11 (flash).
#define SENSORS { {0, 13}, {1, 14}, {2, 25}, {3, 26}, {4, 27}, {5, 32}, {6, 33} }

// true for hall sensors that pull the line to ground when a magnet is there (open collector,
// like the A1120 and A3144). false for a sensor that drives the line high.
#define SENSOR_ACTIVE_LOW true

// A new level must hold this long before it counts (filters spikes on long wires).
#define SENSOR_STABLE_MS 3
// After a hit, the same sensor stays quiet this long. The server's "Ignore repeats within"
// does the real filtering; keep this well below it.
#define SENSOR_HOLDOFF_MS 150

// A LED that shows the connection: off = no wifi, blinking = no server, on = connected;
// it goes out briefly on every hit. -1 for none. Many ESP32 boards have one on pin 2.
#define STATUS_LED_PIN 2
