// Tests for sensor_logic.h on a computer: `sh test/run.sh` from the sensor-board folder.
#include <stdio.h>
#include <string.h>

#include <initializer_list>

#include "../sensor_logic.h"

using sensorboard::PassDetector;

static int failures = 0;

#define CHECK(condition)                                               \
  do {                                                                 \
    if (!(condition)) {                                                \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #condition);      \
      failures++;                                                      \
    }                                                                  \
  } while (0)

// Feeds `active` from `from` to `to` (exclusive), one sample per ms; returns the number of hits.
static int run(PassDetector& detector, bool active, unsigned from, unsigned to) {
  int hits = 0;
  for (unsigned t = from; t < to; t++) hits += detector.sample(active, t) ? 1 : 0;
  return hits;
}

static void onePassGivesOneHit() {
  PassDetector d(3, 100);
  CHECK(run(d, false, 0, 50) == 0);
  CHECK(run(d, true, 50, 80) == 1);
  CHECK(run(d, false, 80, 200) == 0);
}

static void theHitComesWhenTheLevelHasHeld() {
  PassDetector d(3, 100);
  run(d, false, 0, 10);
  CHECK(!d.sample(true, 10));
  CHECK(!d.sample(true, 11));
  CHECK(!d.sample(true, 12));
  CHECK(d.sample(true, 13));
}

static void aShortSpikeIsNoHit() {
  PassDetector d(3, 100);
  run(d, false, 0, 10);
  CHECK(run(d, true, 10, 12) == 0);
  CHECK(run(d, false, 12, 100) == 0);
}

static void flickerWithinTheHoldoffIsOneHit() {
  PassDetector d(3, 100);
  run(d, false, 0, 10);
  int hits = run(d, true, 10, 20) + run(d, false, 20, 30) + run(d, true, 30, 40) + run(d, false, 40, 50);
  CHECK(hits == 1);
}

static void twoPassesAfterTheHoldoffAreTwoHits() {
  PassDetector d(3, 100);
  run(d, false, 0, 10);
  int hits = run(d, true, 10, 30) + run(d, false, 30, 200) + run(d, true, 200, 220);
  CHECK(hits == 2);
}

static void activeAtPowerUpIsNoHit() {
  PassDetector d(3, 100);
  CHECK(run(d, true, 0, 50) == 0);
  CHECK(run(d, false, 50, 200) == 0);
  CHECK(run(d, true, 200, 220) == 1);
}

static void millisWrappingAroundStillWorks() {
  PassDetector d(3, 100);
  unsigned start = 0xFFFFFFFFu - 20;
  int hits = 0;
  for (unsigned i = 0; i < 10; i++) hits += d.sample(false, start + i) ? 1 : 0;
  for (unsigned i = 10; i < 40; i++) hits += d.sample(true, start + i) ? 1 : 0;  // crosses 0
  CHECK(hits == 1);
}

static void boardNames() {
  CHECK(sensorboard::validBoardName("b1"));
  CHECK(sensorboard::validBoardName("loop-north"));
  CHECK(!sensorboard::validBoardName(""));
  CHECK(!sensorboard::validBoardName("Loop"));
  CHECK(!sensorboard::validBoardName("a/b"));
  CHECK(!sensorboard::validBoardName("abcdefghijklmnopqrstuvwxyz0123456"));  // 33
  CHECK(sensorboard::validBoardName("abcdefghijklmnopqrstuvwxyz012345"));    // 32
}

static void sensorNumbers() {
  CHECK(sensorboard::validSensorNumber(0));
  CHECK(sensorboard::validSensorNumber(31));
  CHECK(!sensorboard::validSensorNumber(-1));
  CHECK(!sensorboard::validSensorNumber(32));
}

static void topics() {
  char out[64];
  CHECK(sensorboard::hitTopic(out, sizeof out, "b1", 3));
  CHECK(strcmp(out, "seinhuis/b1/sensor/3/hit") == 0);
  CHECK(sensorboard::statusTopic(out, sizeof out, "b1"));
  CHECK(strcmp(out, "seinhuis/b1/status") == 0);
  char tiny[8];
  CHECK(!sensorboard::hitTopic(tiny, sizeof tiny, "b1", 3));
}

static void mdnsNames() {
  char out[40];
  CHECK(sensorboard::mdnsName(out, sizeof out, "raspberrypi.local"));
  CHECK(strcmp(out, "raspberrypi") == 0);
  CHECK(!sensorboard::mdnsName(out, sizeof out, "192.168.0.10"));
  CHECK(!sensorboard::mdnsName(out, sizeof out, ".local"));
  CHECK(!sensorboard::mdnsName(out, sizeof out, "pi.lan"));
}

static void otaPasswords() {
  CHECK(sensorboard::validOtaPassword(""));  // off
  CHECK(!sensorboard::validOtaPassword("1234567"));
  CHECK(sensorboard::validOtaPassword("12345678"));
}

static void esp8266Pins() {
  for (int pin : {4, 5, 12, 13, 14}) {
    CHECK(sensorboard::esp8266PinError(pin) == nullptr);
    CHECK(sensorboard::esp8266PinNote(pin) == nullptr);
  }
  for (int pin : {-1, 1, 6, 7, 8, 9, 10, 11, 15, 17}) CHECK(sensorboard::esp8266PinError(pin) != nullptr);
  for (int pin : {0, 2, 3, 16}) {
    CHECK(sensorboard::esp8266PinError(pin) == nullptr);
    CHECK(sensorboard::esp8266PinNote(pin) != nullptr);
  }
}

static void lightTopics() {
  char out[64];
  CHECK(sensorboard::lightTopics(out, sizeof out, "yard"));
  CHECK(strcmp(out, "seinhuis/yard/light/+/set") == 0);
  CHECK(!sensorboard::lightTopics(out, 10, "yard"));
  CHECK(sensorboard::lightStateTopic(out, sizeof out, "yard", 7));
  CHECK(strcmp(out, "seinhuis/yard/light/7/state") == 0);
  CHECK(!sensorboard::lightStateTopic(out, 10, "yard", 7));
  CHECK(sensorboard::lightNumber("seinhuis/yard/light/0/set", "yard") == 0);
  CHECK(sensorboard::lightNumber("seinhuis/yard/light/31/set", "yard") == 31);
  for (const char* topic : {"seinhuis/yard/light/32/set", "seinhuis/yard/light//set", "seinhuis/yard/light/1x/set",
                            "seinhuis/yard/light/001/set", "seinhuis/yard/light/1/state", "seinhuis/yard/light/1",
                            "seinhuis/yard/switch/1/set", "seinhuis/yard2/light/1/set", "seinhuis/yar/light/1/set", ""}) {
    CHECK(sensorboard::lightNumber(topic, "yard") == -1);
  }
}

static void lightPayloads() {
  bool on = false;
  CHECK(sensorboard::lightPayload("on", 2, on) && on);
  CHECK(sensorboard::lightPayload("off", 3, on) && !on);
  // A payload has no end mark: only its length counts.
  CHECK(sensorboard::lightPayload("onward", 2, on) && on);
  CHECK(!sensorboard::lightPayload("one", 3, on) && on);
  CHECK(!sensorboard::lightPayload("", 0, on) && on);
}

static void esp8266LightPins() {
  for (int pin : {3, 4, 5, 12, 13, 14, 15, 16}) CHECK(sensorboard::esp8266LightPinError(pin) == nullptr);
  for (int pin : {-1, 0, 1, 2, 6, 7, 8, 9, 10, 11, 17}) CHECK(sensorboard::esp8266LightPinError(pin) != nullptr);
}

int main() {
  onePassGivesOneHit();
  theHitComesWhenTheLevelHasHeld();
  aShortSpikeIsNoHit();
  flickerWithinTheHoldoffIsOneHit();
  twoPassesAfterTheHoldoffAreTwoHits();
  activeAtPowerUpIsNoHit();
  millisWrappingAroundStillWorks();
  boardNames();
  sensorNumbers();
  topics();
  mdnsNames();
  otaPasswords();
  esp8266Pins();
  lightTopics();
  lightPayloads();
  esp8266LightPins();
  if (failures > 0) {
    printf("%d check(s) failed\n", failures);
    return 1;
  }
  printf("all checks passed\n");
  return 0;
}
