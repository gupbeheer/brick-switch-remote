// Seinhuis TMS sensor board: an ESP32 or ESP8266 that reports hall sensors (or light gates) to the
// Seinhuis TMS server over MQTT, and switches LEDs, such as those of a signal, for it. See README.md for parts, wiring and setup.
//
// Topics (fixed by the server, docs/specs/2026-12-27-seinhuis-tms-part4-sensors-design.md):
//   seinhuis/<board>/status            "online" / "offline" (last will), QoS 1, retained
//   seinhuis/<board>/sensor/<n>/hit    "hit", QoS 0, not retained
//   seinhuis/<board>/light/<n>/set     "on" / "off", from the server, QoS 1, not retained
//   seinhuis/<board>/light/<n>/state   "on" / "off", once it is switched, QoS 0, retained
//
// Needs the ESP32 or ESP8266 Arduino core and the PubSubClient library (by Nick O'Leary).

#include <ArduinoOTA.h>
#include <PubSubClient.h>
#if defined(ESP8266)
#include <ESP8266WiFi.h>
#else
#include <ESPmDNS.h>
#include <WiFi.h>
#endif

#if __has_include("config.h")
#include "config.h"
#else
#error "Copy config.example.h to config.h and fill it in."
#endif

#include "sensor_logic.h"

// Updates over wifi are off unless config.h sets a password for them.
#ifndef OTA_PASSWORD
#define OTA_PASSWORD ""
#endif

// The LED on most ESP8266 boards is on when its pin is low.
#ifndef STATUS_LED_ACTIVE_LOW
#if defined(ESP8266)
#define STATUS_LED_ACTIVE_LOW true
#else
#define STATUS_LED_ACTIVE_LOW false
#endif
#endif

// A board can have sensors, lights or both.
#ifndef SENSORS
#define SENSORS {}
#endif
#ifndef LIGHTS
#define LIGHTS {}
#endif
#ifndef LIGHT_ACTIVE_LOW
#define LIGHT_ACTIVE_LOW false
#endif

using sensorboard::PassDetector;

struct SensorPin {
  int number;
  int pin;
};

struct LightPin {
  int number;
  int pin;
};

static const SensorPin sensorPins[] = SENSORS;
static const size_t sensorCount = sizeof(sensorPins) / sizeof(sensorPins[0]);
static PassDetector* detectors[sizeof(sensorPins) / sizeof(sensorPins[0])];

static const LightPin lightPins[] = LIGHTS;
static const size_t lightCount = sizeof(lightPins) / sizeof(lightPins[0]);
static bool lightsLit = false;  // one or more may be on

static WiFiClient network;
static PubSubClient mqtt(network);
static char statusTopic[64];
static char hitTopics[sizeof(sensorPins) / sizeof(sensorPins[0])][64];
static bool configOk = true;
static bool otaStarted = false;
static uint32_t lastConnectTry = 0;
static uint32_t ledOffUntil = 0;

static void fail(const char* message) {
  Serial.print("Config error: ");
  Serial.println(message);
  configOk = false;
}

static bool checkConfig() {
  if (!sensorboard::validBoardName(BOARD_NAME)) fail("BOARD_NAME may only have a-z, 0-9 and -, at most 32");
  if (strlen(BOARD_PASSWORD) < 8) fail("BOARD_PASSWORD needs at least 8 characters, as in Settings");
  if (!sensorboard::validOtaPassword(OTA_PASSWORD)) fail("OTA_PASSWORD needs at least 8 characters, or \"\" for no updates over wifi");
  if (!sensorboard::statusTopic(statusTopic, sizeof statusTopic, BOARD_NAME)) fail("BOARD_NAME is too long");
  for (size_t i = 0; i < sensorCount; i++) {
    const SensorPin& s = sensorPins[i];
    if (!sensorboard::validSensorNumber(s.number)) fail("sensor numbers must be 0 to 31");
    for (size_t j = 0; j < i; j++) {
      if (sensorPins[j].number == s.number) fail("a sensor number is used twice");
      if (sensorPins[j].pin == s.pin) fail("a pin is used twice");
    }
#if defined(ESP8266)
    if (const char* error = sensorboard::esp8266PinError(s.pin)) fail(error);
    if (s.pin == STATUS_LED_PIN) fail("a sensor is on STATUS_LED_PIN; set that to -1");
    if (const char* note = sensorboard::esp8266PinNote(s.pin)) Serial.printf("Note: pin %d: %s\n", s.pin, note);
#elif CONFIG_IDF_TARGET_ESP32
    if (s.pin >= 6 && s.pin <= 11) fail("pins 6-11 belong to the flash memory");
    if (s.pin >= 34 && s.pin <= 39) {
      Serial.printf("Note: pin %d has no pull-up; it needs a resistor to 3.3 V\n", s.pin);
    }
#endif
    if (!sensorboard::hitTopic(hitTopics[i], sizeof hitTopics[i], BOARD_NAME, s.number)) fail("BOARD_NAME is too long");
  }
  for (size_t i = 0; i < lightCount; i++) {
    const LightPin& l = lightPins[i];
    if (!sensorboard::validSensorNumber(l.number)) fail("light numbers must be 0 to 31");
    for (size_t j = 0; j < i; j++) {
      if (lightPins[j].number == l.number) fail("a light number is used twice");
      if (lightPins[j].pin == l.pin) fail("a pin is used twice");
    }
    for (size_t j = 0; j < sensorCount; j++) {
      if (sensorPins[j].pin == l.pin) fail("a pin has both a sensor and a light");
    }
    if (l.pin == STATUS_LED_PIN) fail("a light is on STATUS_LED_PIN; set that to -1");
#if defined(ESP8266)
    if (const char* error = sensorboard::esp8266LightPinError(l.pin)) fail(error);
#elif CONFIG_IDF_TARGET_ESP32
    if (l.pin >= 6 && l.pin <= 11) fail("pins 6-11 belong to the flash memory");
    if (l.pin >= 34 && l.pin <= 39) fail("pins 34-39 are inputs only, so no light");
#endif
  }
  return configOk;
}

static void setLight(const LightPin& light, bool on) {
  digitalWrite(light.pin, on != LIGHT_ACTIVE_LOW ? HIGH : LOW);
  if (on) lightsLit = true;
}

// Without the server nobody keeps the signals right, and a dark signal is safer than an old green
// one. The server sends every light again once the board is back.
static void lightsOff() {
  for (size_t i = 0; i < lightCount; i++) setLight(lightPins[i], false);
  lightsLit = false;
}

static void onMessage(char* topic, byte* payload, unsigned int length) {
  int number = sensorboard::lightNumber(topic, BOARD_NAME);
  bool on;
  if (number < 0 || !sensorboard::lightPayload((const char*)payload, length, on)) return;
  for (size_t i = 0; i < lightCount; i++) {
    if (lightPins[i].number != number) continue;
    setLight(lightPins[i], on);
    // `topic` and `payload` are gone after this: PubSubClient has one buffer for both ways.
    char state[64];
    if (sensorboard::lightStateTopic(state, sizeof state, BOARD_NAME, number)) mqtt.publish(state, on ? "on" : "off", true);
    Serial.printf("Light %d %s\n", number, on ? "on" : "off");
    return;
  }
  Serial.printf("Light %d is not in LIGHTS\n", number);
}

static void setLed(bool on) {
  if (STATUS_LED_PIN >= 0) digitalWrite(STATUS_LED_PIN, on != STATUS_LED_ACTIVE_LOW ? HIGH : LOW);
}

static void showConnection(uint32_t now) {
  if (STATUS_LED_PIN < 0) return;
  if (!configOk) {
    setLed((now / 100) % 2 == 0);  // fast blink: fix config.h
  } else if (WiFi.status() != WL_CONNECTED) {
    setLed(false);
  } else if (!mqtt.connected()) {
    setLed((now / 500) % 2 == 0);
  } else {
    setLed((int32_t)(now - ledOffUntil) >= 0);
  }
}

// The server's address: an mDNS lookup for "<name>.local", else an IP address or DNS name.
static bool resolveServer(IPAddress& address) {
#if defined(ESP8266)
  // This core's normal lookup also finds ".local" names.
  return WiFi.hostByName(MQTT_HOST, address, 2000) == 1;
#else
  char name[64];
  if (sensorboard::mdnsName(name, sizeof name, MQTT_HOST)) {
    address = MDNS.queryHost(name, 2000);
    return address != IPAddress(0, 0, 0, 0);
  }
  return WiFi.hostByName(MQTT_HOST, address) == 1;
#endif
}

static void connectServer() {
  IPAddress address;
  if (!resolveServer(address)) {
    Serial.printf("Cannot find %s on the network\n", MQTT_HOST);
    return;
  }
  mqtt.setServer(address, MQTT_PORT);
  char clientId[48];
  snprintf(clientId, sizeof clientId, "seinhuis-%s", BOARD_NAME);
  // The last will tells the server the board went away when the connection drops.
  if (mqtt.connect(clientId, BOARD_NAME, BOARD_PASSWORD, statusTopic, 1, true, "offline")) {
    // Before "online": the server answers that with the state of every light.
    char topics[64];
    if (lightCount > 0 && sensorboard::lightTopics(topics, sizeof topics, BOARD_NAME)) mqtt.subscribe(topics, 1);
    mqtt.publish(statusTopic, "online", true);
    Serial.printf("Connected to %s as %s\n", MQTT_HOST, BOARD_NAME);
  } else {
    // 4 or 5: the server refused the board name or password (check Settings).
    Serial.printf("Server refused or did not answer (state %d)\n", mqtt.state());
  }
}

// Updates over wifi. Needs a valid name and password, but no other correct setting: a board
// with a mistake in its pins can still be repaired this way.
static void startOta() {
  if (strlen(OTA_PASSWORD) == 0) return;
  if (!sensorboard::validOtaPassword(OTA_PASSWORD) || !sensorboard::validBoardName(BOARD_NAME)) return;
  ArduinoOTA.setHostname(BOARD_NAME);
  ArduinoOTA.setPassword(OTA_PASSWORD);
  ArduinoOTA.onStart([]() {
    Serial.println("Update over wifi started");
    if (configOk) lightsOff();
    // The board does not see trains during an update, so tell the server it is away.
    if (mqtt.connected()) {
      mqtt.publish(statusTopic, "offline", true);
      mqtt.disconnect();
    }
  });
  ArduinoOTA.onEnd([]() { Serial.println("Update done, restarting"); });
  // After an error the old firmware goes on, and loop() connects to the server again.
  ArduinoOTA.onError([](ota_error_t error) { Serial.printf("Update failed (error %d)\n", (int)error); });
  ArduinoOTA.begin();
  otaStarted = true;
  Serial.printf("Updates over wifi are on, as %s\n", BOARD_NAME);
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("Seinhuis sensor board");
  if (STATUS_LED_PIN >= 0) pinMode(STATUS_LED_PIN, OUTPUT);
  checkConfig();

  // With an error in config.h the sensors stay off, but wifi starts so it can be updated.
  for (size_t i = 0; configOk && i < sensorCount; i++) {
#if defined(ESP8266)
    pinMode(sensorPins[i].pin, sensorPins[i].pin == 16 ? INPUT : INPUT_PULLUP);  // 16 has no pull-up
#else
    pinMode(sensorPins[i].pin, INPUT_PULLUP);
#endif
    detectors[i] = new PassDetector(SENSOR_STABLE_MS, SENSOR_HOLDOFF_MS);
    Serial.printf("Sensor %d on pin %d\n", sensorPins[i].number, sensorPins[i].pin);
  }

  for (size_t i = 0; configOk && i < lightCount; i++) {
    setLight(lightPins[i], false);  // first, so it does not flash
    pinMode(lightPins[i].pin, OUTPUT);
    setLight(lightPins[i], false);
    Serial.printf("Light %d on pin %d\n", lightPins[i].number, lightPins[i].pin);
  }
  mqtt.setCallback(onMessage);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
#if defined(ESP8266)
  network.setTimeout(2000);  // milliseconds; the same for making the connection
#endif
  mqtt.setSocketTimeout(2);  // seconds; keeps a reconnect from blocking the sensors long
  mqtt.setKeepAlive(15);
}

void loop() {
  uint32_t now = millis();
  showConnection(now);
  static bool wifiShown = false;
  if (WiFi.status() == WL_CONNECTED) {
    if (!wifiShown) {
#if defined(ESP8266)
      wifiShown = true;
#else
      wifiShown = MDNS.begin(BOARD_NAME);
#endif
      Serial.print("Wifi connected, IP ");
      Serial.println(WiFi.localIP());
      if (!otaStarted) startOta();
    }
    if (otaStarted) ArduinoOTA.handle();
  }
  if (!configOk) {
    delay(10);
    return;
  }
  // Before a reconnect, which can take seconds.
  if (lightsLit && !mqtt.connected()) lightsOff();
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqtt.connected() && now - lastConnectTry >= 2000) {
      lastConnectTry = now;
      connectServer();
    }
  }
  mqtt.loop();

  for (size_t i = 0; i < sensorCount; i++) {
    bool level = digitalRead(sensorPins[i].pin) == HIGH;
    bool active = SENSOR_ACTIVE_LOW ? !level : level;
    if (!detectors[i]->sample(active, now)) continue;
    ledOffUntil = now + 80;
    if (mqtt.connected()) {
      mqtt.publish(hitTopics[i], "hit", false);
      Serial.printf("Hit: sensor %d\n", sensorPins[i].number);
    } else {
      // Not sent later: the server times a hit when it arrives, so a late hit would put
      // the train in the wrong place. Without hits the server stops the train as lost.
      Serial.printf("Hit on sensor %d not sent: not connected\n", sensorPins[i].number);
    }
  }
  delay(1);
}
