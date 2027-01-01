// Pure logic of the sensor board: no Arduino calls, so it can be tested on a computer.
#pragma once

#include <stdint.h>
#include <stdio.h>
#include <string.h>

namespace sensorboard {

// Turns the samples of one input into hits. A hit is the moment the input becomes active
// after it was inactive, once the new level has held for `stableMs` (so a short spike on a
// long wire is not a hit). After a hit the input stays quiet for `holdoffMs`, so a magnet
// that flickers the sensor on its way past gives one hit. The server ignores repeats within
// its own, longer time ("Ignore repeats within"); this only keeps the board from flooding it.
class PassDetector {
 public:
  PassDetector(uint32_t stableMs, uint32_t holdoffMs) : stableMs_(stableMs), holdoffMs_(holdoffMs) {}

  // Feed one sample. `active` is true while the magnet is there. `now` is in milliseconds and
  // may wrap around. Returns true for exactly one sample per pass.
  bool sample(bool active, uint32_t now) {
    if (!started_) {
      // Whatever the input shows at power-up is the starting level, never a hit: a train
      // standing on a sensor when the board starts has not just passed it.
      started_ = true;
      raw_ = stable_ = active;
      rawSince_ = now;
      return false;
    }
    if (active != raw_) {
      raw_ = active;
      rawSince_ = now;
    }
    if (raw_ == stable_ || now - rawSince_ < stableMs_) return false;
    stable_ = raw_;
    if (!stable_) return false;
    if (hasHit_ && now - lastHit_ < holdoffMs_) return false;
    hasHit_ = true;
    lastHit_ = now;
    return true;
  }

 private:
  uint32_t stableMs_;
  uint32_t holdoffMs_;
  bool started_ = false;
  bool raw_ = false;
  bool stable_ = false;
  uint32_t rawSince_ = 0;
  bool hasHit_ = false;
  uint32_t lastHit_ = 0;
};

// The board name the server accepts: 1 to 32 of a-z, 0-9 and "-".
inline bool validBoardName(const char* name) {
  size_t length = strlen(name);
  if (length < 1 || length > 32) return false;
  for (size_t i = 0; i < length; i++) {
    char c = name[i];
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false;
  }
  return true;
}

// Sensor numbers the server accepts: 0 to 31.
inline bool validSensorNumber(int number) { return number >= 0 && number <= 31; }

// The password for updates over wifi: empty turns them off, else at least 8 characters.
inline bool validOtaPassword(const char* password) {
  size_t length = strlen(password);
  return length == 0 || length >= 8;
}

// Why a sensor cannot be on this ESP8266 pin, or nullptr if it can.
inline const char* esp8266PinError(int pin) {
  if (pin < 0 || pin > 16) return "an ESP8266 has pins 0 to 16 (use the GPIO number, not the D number)";
  if (pin >= 6 && pin <= 11) return "pins 6-11 belong to the flash memory";
  if (pin == 1) return "pin 1 (TX) is used by the serial monitor";
  if (pin == 15) return "pin 15 (D8) is held low so the board can boot";
  return nullptr;
}

// What to watch out for on an ESP8266 pin that does work, or nullptr if nothing.
inline const char* esp8266PinNote(int pin) {
  if (pin == 0 || pin == 2) return "the board does not boot while a magnet is at this sensor";
  if (pin == 3) return "shared with USB (RX), whose chip may hold the signal high";
  if (pin == 16) return "no pull-up; it needs a resistor to 3.3 V";
  return nullptr;
}

// Writes "seinhuis/<board>/sensor/<n>/hit". Returns false if it does not fit.
inline bool hitTopic(char* out, size_t size, const char* board, int number) {
  int written = snprintf(out, size, "seinhuis/%s/sensor/%d/hit", board, number);
  return written > 0 && (size_t)written < size;
}

// Why a light cannot be on this ESP8266 pin, or nullptr if it can.
inline const char* esp8266LightPinError(int pin) {
  if (pin == 0 || pin == 2) return "with a LED on pin 0 or 2 the board may not boot";
  if (pin == 15) return nullptr;  // a LED to ground holds it low, as it should be
  return esp8266PinError(pin);
}

// Writes "seinhuis/<board>/light/+/set", for every light of the board. Returns false if it does not fit.
inline bool lightTopics(char* out, size_t size, const char* board) {
  int written = snprintf(out, size, "seinhuis/%s/light/+/set", board);
  return written > 0 && (size_t)written < size;
}

// Writes "seinhuis/<board>/light/<n>/state". Returns false if it does not fit.
inline bool lightStateTopic(char* out, size_t size, const char* board, int number) {
  int written = snprintf(out, size, "seinhuis/%s/light/%d/state", board, number);
  return written > 0 && (size_t)written < size;
}

// The light number in "seinhuis/<board>/light/<n>/set", or -1 for any other topic.
inline int lightNumber(const char* topic, const char* board) {
  char expected[64];
  for (int number = 0; number <= 31; number++) {
    int written = snprintf(expected, sizeof expected, "seinhuis/%s/light/%d/set", board, number);
    if (written > 0 && (size_t)written < sizeof expected && strcmp(topic, expected) == 0) return number;
  }
  return -1;
}

// Reads "on" or "off" into `on`. Returns false, and leaves `on` alone, for anything else.
inline bool lightPayload(const char* payload, size_t length, bool& on) {
  bool isOn = length == 2 && memcmp(payload, "on", 2) == 0;
  if (!isOn && !(length == 3 && memcmp(payload, "off", 3) == 0)) return false;
  on = isOn;
  return true;
}

// Writes "seinhuis/<board>/status". Returns false if it does not fit.
inline bool statusTopic(char* out, size_t size, const char* board) {
  int written = snprintf(out, size, "seinhuis/%s/status", board);
  return written > 0 && (size_t)written < size;
}

// "pi.local" -> "pi" in `out`, for an mDNS lookup. Returns false if the name does not end in
// ".local" (then it is an IP address or a normal DNS name).
inline bool mdnsName(char* out, size_t size, const char* host) {
  const char* suffix = ".local";
  size_t length = strlen(host);
  size_t suffixLength = strlen(suffix);
  if (length <= suffixLength || strcmp(host + length - suffixLength, suffix) != 0) return false;
  size_t nameLength = length - suffixLength;
  if (nameLength + 1 > size) return false;
  memcpy(out, host, nameLength);
  out[nameLength] = '\0';
  return true;
}

}  // namespace sensorboard
