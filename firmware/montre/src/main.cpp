/*
 * Projet 13 - Détection de chute
 * NŒUD 1 = MONTRE : ESP32 + MPU6050 + MAX30100 + OLED (tous en I2C) + bouton
 *
 * Rôle : mesurer, afficher, détecter une chute et décider SEULE, avec le
 * MPU6050, si la personne va bien ensuite. Le bouton ne fait que changer
 * d'écran : heure -> pouls -> pas -> oxygène.
 *
 *   Topic              Sens        Contenu
 *   p13/node1/status   montre ->   {"online":true,"state":"NORMAL","event_id":42,...} toutes les 10 s (retain)
 *                                  LWT : {"online":false}
 *   p13/node1/event    montre ->   {"event_id":42,"state":"SUSPECT",...}
 *   p13/node1/vitals   montre ->   {"bpm":74,"spo2":98,"finger_detected":true}   toutes les 2 s
 *   p13/node1/motion   montre ->   {"steps":4520,"accel":{"x":..,"y":..,"z":..}} toutes les 5 s
 *   p13/node1/window   montre ->   les 2 s de mesures de la chute
 *   p13/node1/cmd      -> montre   réglages ou commandes (voir handleCmdJson)
 *   p13/app/ack        -> montre   {"event_id":42,"by":"app"} : alarme arrêtée
 *
 * Machine à états :
 *   NORMAL ──pic > impact_g──► CAPTURE (encore 1 s pour avoir la fenêtre complète)
 *   CAPTURE ──chute ?──► oui : SUSPECT   non : NORMAL
 *   SUSPECT ──marche régulière (getup_steps pas)──► CANCELLED ► NORMAL   (OK)
 *   SUSPECT ──immobile pendant immobile_s────────► CONFIRMED             (pas OK)
 *   SUSPECT ──bouge sans marcher, getup_s passé──► CONFIRMED             (pas OK)
 *   CONFIRMED ──p13/app/ack──► NORMAL   (seul le dashboard arrête une alarme)
 *
 * « chute ? » est décidé par le modèle TinyML de fall_model.h, la suite par les
 * règles de motion.h ; l'écran dans screen.h, le pouls
 * dans pulse.h. Ce fichier relie le tout.
 *
 * Commandes du moniteur série (115200) :
 *   f = rejouer une vraie chute, puis rester au sol   w = simuler la marche (se relever)
 *   t = rejouer un vrai coup sur la table (ne doit PAS être pris pour une chute)
 *   n = fin de simulation (vrai capteur)        b = bouton (écran suivant)
 *   m = mode collect <-> run    s = état        i = scanner I2C
 */

#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <math.h>
#include <sys/time.h>
#include "motion.h"
#include "fall_examples.h"
#ifndef USE_RULES
#include "fall_model.h"
#endif
#include "screen.h"
#include "pulse.h"

// ======================= CONFIGURATION (à modifier) =======================
#ifdef WOKWI
// ---- Simulation Wokwi (env:wokwi) ----
const char* WIFI_SSID     = "Wokwi-GUEST";
const char* WIFI_PASSWORD = "";
const char* MQTT_HOST     = "test.mosquitto.org";  // broker public
const uint16_t MQTT_PORT  = 1883;
const char* MQTT_USER     = nullptr;               // broker public : anonyme
const char* MQTT_PASS     = nullptr;
const char* TIMEZONE      = "CET-1";
#define TOPIC_PREFIX "hama7/"                      // même préfixe que node_act
#else
// ---- Vraie carte : réglages lus dans montre_veste/.env ----
#include "config_local.h"                          // généré par ../config_env.py
const char* WIFI_SSID     = CFG_WIFI_SSID;
const char* WIFI_PASSWORD = CFG_WIFI_PASSWORD;
const char* MQTT_HOST     = CFG_MQTT_HOST;
const uint16_t MQTT_PORT  = CFG_MQTT_PORT;
const char* MQTT_USER     = CFG_MQTT_USER;         // nullptr = broker anonyme
const char* MQTT_PASS     = CFG_MQTT_PASS;
const char* TIMEZONE      = CFG_TIMEZONE;          // heure affichée
#define TOPIC_PREFIX CFG_TOPIC_PREFIX
#endif
const char*    FW_VERSION = "2.1";

// Réglages de la détection : valeurs de départ dans motion.h (struct Tuning),
// modifiables par p13/node1/cmd et gardées en flash.
Tuning tuning;
// ==========================================================================

// Broches
const int PIN_SDA = 21, PIN_SCL = 22, PIN_BUTTON = 4;

// Topics
const char* T_STATUS  = TOPIC_PREFIX "p13/node1/status";
const char* T_EVENT   = TOPIC_PREFIX "p13/node1/event";
const char* T_WINDOW  = TOPIC_PREFIX "p13/node1/window";
const char* T_VITALS  = TOPIC_PREFIX "p13/node1/vitals";
const char* T_MOTION  = TOPIC_PREFIX "p13/node1/motion";
const char* T_CMD     = TOPIC_PREFIX "p13/node1/cmd";
const char* T_APP_ACK = TOPIC_PREFIX "p13/app/ack";

const uint32_t PERIOD_US = 1000000UL / HZ;  // 20 000 µs entre deux échantillons

// MPU6050 configuré en ±8 g et ±500 °/s (valeurs de la datasheet)
const float ACC_LSB_PER_G    = 4096.0f;
const float GYRO_LSB_PER_DPS = 65.5f;

// Résultat du détecteur : c'est la seule chose que le reste du code utilise
struct DetectorResult {
  bool        isFall;
  const char* label;   // "fall" ou "adl"
  float       score;   // 0..1
  const char* model;   // "tinyml-cnn" ou "threshold"
  float       turnDeg; // rotation du poignet pendant l'événement
};

WiFiClient   wifiClient;
PubSubClient mqtt(wifiClient);
Preferences  prefs;     // mémoire flash (NVS) : event_id et réglages survivent au redémarrage
String       clientId;

// ------------------------------ État global --------------------------------
uint8_t  mpuAddr = 0x68;
bool     imuOk   = false;
uint32_t imuErrors = 0;

Sample   ring[WIN];        // buffer circulaire des 2 dernières secondes
int      ringHead = 0;     // prochaine case à écrire
uint32_t sampleCount = 0;
Sample   window[WIN];      // copie "figée" de la fenêtre de l'événement

Sample lastSample = {0, 0, 1, 0, 0, 0};

StepCounter steps;
AfterFall   afterFall;
WristRaise  wristRaise;
Screen      screen;
Pulse       pulse;
Page        page = PAGE_TIME;

enum State { ST_NORMAL, ST_CAPTURE, ST_SUSPECT, ST_CONFIRMED };
const char* STATE_NAMES[] = {"NORMAL", "CAPTURE", "SUSPECT", "CONFIRMED"};
State    state = ST_NORMAL;
uint32_t eventId = 0;
int      captureLeft = 0;
float    peakG = 0;
DetectorResult lastResult = {false, "adl", 0, "threshold", 0};
bool  alertSent = false;     // le CONFIRMED est bien parti vers le broker
bool  collectMode = false;  // true = sortie CSV (enregistrer des gestes), détection en pause
float maxGSinceStatus = 0;  // résumé envoyé dans le status

// Simulation (commandes f, t et w) : utile dans Wokwi et sans capteur
enum SimPhase { SIM_OFF, SIM_FALL, SIM_TABLE, SIM_WALK };
SimPhase sim = SIM_OFF;
uint32_t simStart = 0;
int      simIndex = 0;      // position dans l'enregistrement rejoué

// En mode collect, rien d'autre que du CSV ne doit sortir sur le port série
#define LOGF(...) do { if (!collectMode) Serial.printf(__VA_ARGS__); } while (0)

// ================================ MPU6050 ==================================
// On lit les registres directement (pas de bibliothèque) : beaucoup de
// modules sont des clones dont WHO_AM_I ≠ 0x68, et certaines bibliothèques
// refusent alors le capteur. Ici on prévient mais on continue.

bool i2cPresent(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;   // 0 = le composant a répondu (ACK)
}

void mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(mpuAddr);
  Wire.write(reg);
  Wire.write(val);
  Wire.endTransmission();
}

// Lit n octets à partir du registre reg. Renvoie le nombre d'octets lus.
int mpuRead(uint8_t reg, uint8_t* buf, int n) {
  Wire.beginTransmission(mpuAddr);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return 0;  // false = "repeated start"
  int got = Wire.requestFrom((int)mpuAddr, n);
  for (int i = 0; i < got; i++) buf[i] = Wire.read();
  return got;
}

void i2cScan() {
  LOGF("[I2C] Scan :");
  int found = 0;
  for (uint8_t a = 1; a < 127; a++)
    if (i2cPresent(a)) { LOGF(" 0x%02X", a); found++; }
  LOGF(found ? "\n" : " rien ! Vérifier VCC/GND/SDA=21/SCL=22\n");
}

bool mpuInit() {
  if      (i2cPresent(0x68)) mpuAddr = 0x68;   // AD0 à GND
  else if (i2cPresent(0x69)) mpuAddr = 0x69;   // AD0 à 3V3
  else return false;

  uint8_t who = 0;
  mpuRead(0x75, &who, 1);                      // registre WHO_AM_I
  LOGF("[IMU] MPU6050 à 0x%02X, WHO_AM_I=0x%02X%s\n", mpuAddr, who,
       who == 0x68 ? "" : " (clone ? on continue)");

  mpuWrite(0x6B, 0x01);  // PWR_MGMT_1 : sortir du sommeil, horloge = gyro X (plus stable)
  mpuWrite(0x1A, 0x03);  // CONFIG : filtre passe-bas ~44 Hz (anti-repliement pour 50 Hz)
  mpuWrite(0x19, 0x04);  // SMPLRT_DIV : 1 kHz / (1+4) = 200 Hz en interne
  mpuWrite(0x1B, 0x08);  // GYRO_CONFIG : ±500 °/s
  mpuWrite(0x1C, 0x10);  // ACCEL_CONFIG : ±8 g (une chute peut dépasser 4 g)
  return true;
}

// Lit les 14 octets accel(6) + température(2) + gyro(6) en une transaction
bool readImu(Sample& s) {
  uint8_t b[14];
  if (mpuRead(0x3B, b, 14) != 14) return false;
  auto w = [&](int i) { return (int16_t)((b[i] << 8) | b[i + 1]); };  // big-endian
  s.ax = w(0)  / ACC_LSB_PER_G;
  s.ay = w(2)  / ACC_LSB_PER_G;
  s.az = w(4)  / ACC_LSB_PER_G;
  s.gx = w(8)  / GYRO_LSB_PER_DPS;
  s.gy = w(10) / GYRO_LSB_PER_DPS;
  s.gz = w(12) / GYRO_LSB_PER_DPS;
  return true;
}

// =========================== Simulation de chute ===========================
// f et t rejouent un VRAI enregistrement de 2 s (fall_examples.h), puis gardent
// la dernière position, immobile. w : marche, une bosse toutes les 550 ms.
void simSample(Sample& s) {
  if (sim == SIM_WALK) {
    float t = millis() - simStart;
    s = {0, 0, 1 + 0.35f * sinf(2 * PI * t / 550.0f), 40, 0, 0};
    return;
  }
  int i = simIndex < WIN ? simIndex++ : WIN - 1;
  s = exampleSample(sim == SIM_FALL ? EXAMPLE_FALL : EXAMPLE_TABLE, i);
  if (simIndex >= WIN && i == WIN - 1) {
    float g = norm3(s.ax, s.ay, s.az);
    s = {s.ax / g, s.ay / g, s.az / g, 0, 0, 0};
  }
}

// Source d'échantillons : simulation si active, sinon le vrai capteur
bool getSample(Sample& s) {
  if (sim != SIM_OFF) { simSample(s); return true; }
  if (!imuOk) return false;
  if (readImu(s)) { imuErrors = 0; return true; }
  if (++imuErrors >= 10) {  // 10 lectures ratées d'affilée = capteur perdu
    imuOk = false;
    LOGF("[IMU] Capteur perdu (câble ?). Nouvel essai toutes les 2 s\n");
  }
  return false;
}

// ================================ Détecteur ================================
// Entrée : 100 échantillons (2 s), impact au centre. Sortie : DetectorResult.
// C'est la seule fonction qui dit « chute » ou « pas chute ».

#ifndef USE_RULES
// Par défaut : le réseau de neurones de fall_model.h (voir ml/README.md)
DetectorResult runDetector(const Sample* w, int n) {
  uint32_t t0 = micros();
  float p = fallProbability(w);
  uint32_t us = micros() - t0;
  bool isFall = p >= FALL_MODEL_MIN;
  LOGF("[ML] probabilité de chute=%.2f -> %s (calcul : %lu µs)\n", p, isFall ? "fall" : "adl", (unsigned long)us);
  return {isFall, isFall ? "fall" : "adl", p, "tinyml-cnn", wristTurnDeg(w, n)};
}

#else
// Compilé avec -DUSE_RULES : les règles écrites à la main (detectFall dans motion.h), pour comparer
DetectorResult runDetector(const Sample* w, int n) {
  FallCheck c = detectFall(w, n, tuning);
  LOGF("[DET] chute libre=%s, calme après=%s, poignet tourné=%.0f°, score=%.1f -> %s\n",
       c.freefall ? "oui" : "non", c.quiet ? "oui" : "non", c.turnDeg, c.score, c.isFall ? "fall" : "adl");
  return {c.isFall, c.isFall ? "fall" : "adl", c.score, "threshold", c.turnDeg};
}
#endif

// ============================ Messages MQTT ================================
// PubSubClient ne publie qu'en QoS 0. Pour ne pas perdre un événement si le
// réseau est coupé, on garde les events non envoyés dans une petite file
// et on les renvoie dès la reconnexion.

struct Pending { const char* topic; char msg[256]; };
const int QMAX = 6;
Pending  queue_[QMAX];
int      qCount = 0;

// Renvoie true si le message est parti tout de suite.
bool publishOrQueue(const char* topic, const char* msg) {
  if (mqtt.connected() && mqtt.publish(topic, msg, false)) return true;
  if (qCount == QMAX) {  // file pleine : on jette le plus ancien
    for (int i = 1; i < QMAX; i++) queue_[i - 1] = queue_[i];
    qCount--;
  }
  queue_[qCount].topic = topic;
  strlcpy(queue_[qCount].msg, msg, sizeof(queue_[qCount].msg));
  qCount++;
  LOGF("[MQTT] Hors ligne : message mis en file (%d)\n", qCount);
  return false;
}

void flushQueue() {
  while (qCount > 0 && mqtt.connected()) {
    if (!mqtt.publish(queue_[0].topic, queue_[0].msg, false)) return;
    for (int i = 1; i < qCount; i++) queue_[i - 1] = queue_[i];
    qCount--;
  }
  if (qCount == 0) alertSent = true;   // un CONFIRMED en attente vient de partir
}

bool publishEvent(const char* st, uint32_t immobileSec, const char* reason = nullptr) {
  JsonDocument d;
  d["event_id"]   = eventId;
  d["ts"]         = millis();
  d["state"]      = st;
  d["impact_g"]   = serialized(String(peakG, 2));
  d["turn_deg"]   = (int)roundf(lastResult.turnDeg);
  JsonObject ml   = d["ml"].to<JsonObject>();
  ml["label"]     = lastResult.label;
  ml["score"]     = serialized(String(lastResult.score, 2));
  ml["model"]     = lastResult.model;          // champ en plus du contrat
  d["immobile_s"] = immobileSec;
  if (reason) d["reason"] = reason;            // got_up / immobile / no_getup
  char buf[256];
  serializeJson(d, buf, sizeof(buf));
  LOGF("[EVENT] %s\n", buf);
  return publishOrQueue(T_EVENT, buf);
}

// Fenêtre de 2 s (~4,5 ko). Construite à la main avec snprintf pour
// maîtriser le nombre de décimales (3 pour g, 1 pour °/s).
void publishWindow() {
  static char buf[5120];
  size_t cap = sizeof(buf);
  int n = snprintf(buf, cap, "{\"event_id\":%lu,\"hz\":%d", (unsigned long)eventId, HZ);

  struct Axis { const char* name; float Sample::* field; int dec; };
  const Axis axes[] = {{"ax", &Sample::ax, 3}, {"ay", &Sample::ay, 3}, {"az", &Sample::az, 3},
                       {"gx", &Sample::gx, 1}, {"gy", &Sample::gy, 1}, {"gz", &Sample::gz, 1}};
  for (const Axis& a : axes) {
    n += snprintf(buf + n, cap - n, ",\"%s\":[", a.name);
    for (int i = 0; i < WIN && n < (int)cap; i++)
      n += snprintf(buf + n, cap - n, "%s%.*f", i ? "," : "", a.dec, window[i].*(a.field));
    if (n < (int)cap) n += snprintf(buf + n, cap - n, "]");
  }
  if (n < (int)cap) n += snprintf(buf + n, cap - n, "}");
  if (n >= (int)cap) { LOGF("[WINDOW] Buffer trop petit\n"); return; }

  if (!mqtt.connected()) { LOGF("[WINDOW] Hors ligne : fenêtre non envoyée\n"); return; }
  bool ok = mqtt.publish(T_WINDOW, (const uint8_t*)buf, n, false);
  LOGF("[WINDOW] %d octets %s\n", n, ok ? "envoyés" : "ÉCHEC (setBufferSize ?)");
}

void publishStatus() {
  if (!mqtt.connected()) return;
  JsonDocument d;
  d["online"]   = true;
  d["fw"]       = FW_VERSION;
  d["rssi"]     = WiFi.RSSI();
  d["bat"]      = nullptr;                       // pas de mesure batterie
  // Résumé (champs en plus du contrat, ignorés par ceux qui ne les lisent pas)
  d["imu"]      = imuOk;
  d["max30100"] = pulse.ok;
  d["oled"]     = screen.ok;
  d["mode"]     = collectMode ? "collect" : "run";
  d["state"]    = STATE_NAMES[state];
  d["event_id"] = eventId;                       // permet à Node-RED et au dashboard de se resynchroniser
  if (state == ST_SUSPECT || state == ST_CONFIRMED)
    d["immobile_s"] = afterFall.stillMs(millis()) / 1000;
  d["max_g"]    = serialized(String(maxGSinceStatus, 2));  // pic des 10 dernières s
  d["uptime_s"] = millis() / 1000;
  char buf[320];
  serializeJson(d, buf, sizeof(buf));
  mqtt.publish(T_STATUS, buf, true);            // retain
  maxGSinceStatus = 0;
}

void publishVitals() {
  if (!mqtt.connected() || !pulse.ok) return;
  char buf[96];
  snprintf(buf, sizeof(buf), "{\"bpm\":%d,\"spo2\":%d,\"finger_detected\":%s,\"timestamp\":%ld}",
           pulse.bpm(), pulse.spo2(), pulse.contact() ? "true" : "false", (long)time(nullptr));
  mqtt.publish(T_VITALS, buf, false);
}

void publishMotion() {
  if (!mqtt.connected() || (!imuOk && sim == SIM_OFF)) return;
  char buf[96];
  snprintf(buf, sizeof(buf), "{\"steps\":%lu,\"accel\":{\"x\":%.2f,\"y\":%.2f,\"z\":%.2f}}",
           (unsigned long)steps.total, lastSample.ax, lastSample.ay, lastSample.az);
  mqtt.publish(T_MOTION, buf, false);
}

// ============================== Pas du jour ================================
// Gardés en flash tous les 50 pas (la flash s'use : pas à chaque pas).
// Remis à zéro au changement de jour, dès que l'heure est connue.

uint32_t stepsSaved = 0;   // dernière valeur écrite
uint32_t stepsBoot = 0;    // valeur relue au démarrage
int      stepsDay = 0;     // jour de ces pas (0 = inconnu)
uint32_t stepsGoal = 5000; // objectif du jour, réglé depuis le dashboard

void saveSteps() {
  prefs.putUInt("steps", steps.total);
  prefs.putInt("stepday", stepsDay);
  stepsSaved = steps.total;
}

void maintainSteps() {
  static bool clockSeen = false;
  struct tm t;
  if (localClock(t)) {
    int today = t.tm_year * 1000 + t.tm_yday;
    if (today != stepsDay) {
      // Au premier réglage de l'heure, on garde les pas faits depuis l'allumage.
      steps.total = clockSeen ? 0 : steps.total - stepsBoot;
      stepsDay = today;
      saveSteps();
    }
    clockSeen = true;
  }
  if (steps.total - stepsSaved >= 50) saveSteps();
}

// =========================== Machine à états ===============================

void newEventId() {
  eventId++;
  prefs.putUInt("eid", eventId);  // survit à un redémarrage (évite les doublons en base)
}

void backToNormal() { state = ST_NORMAL; captureLeft = 0; }

void cancelEvent(const char* reason) {
  publishEvent("CANCELLED", 0, reason);
  screen.message("Tout va bien", 5000);
  backToNormal();
}

void confirmEvent(uint32_t immobileSec, const char* reason) {
  state = ST_CONFIRMED;
  alertSent = publishEvent("CONFIRMED", immobileSec, reason);
}

// Appelée 50 fois par seconde avec un nouvel échantillon
void processSample(const Sample& s) {
  // 1) buffer circulaire : on écrase le plus ancien
  ring[ringHead] = s;
  ringHead = (ringHead + 1) % WIN;
  sampleCount++;

  // 2) grandeurs utiles
  float aMag = norm3(s.ax, s.ay, s.az);
  lastSample = s;
  if (aMag > maxGSinceStatus) maxGSinceStatus = aMag;

  uint32_t now = millis();
  steps.add(s, now);
  if (wristRaise.update(s, now)) screen.wake();

  switch (state) {
    case ST_NORMAL:
      // on attend que le buffer soit plein (2 s après le démarrage)
      if (sampleCount >= (uint32_t)WIN && aMag > tuning.impactG) {
        state = ST_CAPTURE;
        captureLeft = HALF;   // encore 1 s pour avoir 1 s avant + 1 s après
        peakG = aMag;
        LOGF("[DET] Pic %.2f g -> capture\n", aMag);
      }
      break;

    case ST_CAPTURE:
      if (aMag > peakG) peakG = aMag;
      if (--captureLeft > 0) break;
      // fenêtre complète : on la recopie dans l'ordre chronologique
      for (int i = 0; i < WIN; i++) window[i] = ring[(ringHead + i) % WIN];
      lastResult = runDetector(window, WIN);
      if (lastResult.isFall) {
        newEventId();
        state = ST_SUSPECT;
        afterFall.start(now);
        steps.restartRun();   // seuls les pas faits APRÈS la chute comptent
        publishEvent("SUSPECT", 0);
        publishWindow();
      } else {
        backToNormal();       // pas une chute : on oublie
      }
      break;

    case ST_SUSPECT:
      switch (afterFall.update(s, steps.run, now, tuning)) {
        case GOT_UP:   LOGF("[DET] La personne marche : OK\n");
                       cancelEvent("got_up"); break;
        case IMMOBILE: confirmEvent(afterFall.stillMs(now) / 1000, "immobile"); break;
        case NO_GETUP: confirmEvent(afterFall.stillMs(now) / 1000, "no_getup"); break;
        case WAITING:  break;
      }
      break;

    case ST_CONFIRMED:
      // l'aide est demandée : on reste ici jusqu'à l'arrêt depuis le dashboard.
      // On continue seulement à mesurer depuis quand la personne ne bouge plus.
      afterFall.update(s, 0, now, tuning);
      break;
  }
}

// Bouton (GPIO 4 -> GND, INPUT_PULLUP : appuyé = LOW) : écran suivant.
// Pendant une alerte il ne fait rien : la montre décide seule.
void onButton() {
  if (state == ST_SUSPECT || state == ST_CONFIRMED) return;
  bool wasOn = screen.isOn();
  screen.wake();
  if (!wasOn) return;   // écran éteint : le premier appui l'allume, sans changer d'écran
  screen.clearMessage();
  page = (Page)((page + 1) % PAGE_COUNT);
  LOGF("[BOUTON] écran %d\n", page);
}

void drawScreen() {
  View v = {};
  v.page = page;
  v.bpm = pulse.bpm();
  v.spo2 = pulse.spo2();
  v.steps = steps.total;
  v.stepsGoal = stepsGoal;
  v.online = mqtt.connected();
  v.suspect = state == ST_SUSPECT;
  v.secondsLeft = v.suspect ? afterFall.secondsLeft(millis(), tuning) : 0;
  v.confirmed = state == ST_CONFIRMED;
  v.alertSent = alertSent;
  screen.draw(v);
}

bool buttonPressed() {
  static int last = HIGH;
  static uint32_t lastChange = 0;
  int r = digitalRead(PIN_BUTTON);
  if (r != last && millis() - lastChange > 50) {  // anti-rebond 50 ms
    lastChange = millis();
    last = r;
    return r == LOW;  // front descendant = appui
  }
  return false;
}

// ============================ Modes run / collect ===========================

void setCollectMode(bool on) {
  if (on == collectMode) return;
  if (!on) { collectMode = false; LOGF("[MODE] run\n"); }
  else {
    LOGF("[MODE] collect : CSV ax,ay,az,gx,gy,gz à 50 Hz (taper m pour revenir)\n");
    collectMode = true;   // à partir d'ici, seulement du CSV sur le port série
  }
  backToNormal();
  publishStatus();
}

// ============================ Réception MQTT ===============================

// Réglage numérique : vérifié, appliqué, puis gardé en flash
template <class T>
void setting(JsonDocument& doc, const char* key, float lo, float hi, float scale, T& target) {
  if (!doc[key].is<float>()) return;
  float v = doc[key];
  if (v < lo || v > hi) { LOGF("[CMD] %s hors limites (%.1f à %.1f)\n", key, lo, hi); return; }
  target = (T)(v * scale);
  prefs.putFloat(key, v);
}
template <class T>
void loadSetting(const char* key, float scale, T& target) {
  if (prefs.isKey(key)) target = (T)(prefs.getFloat(key) * scale);
}

// Réglages  : {"impact_g":3,"immobile_s":10,"getup_s":30,"getup_steps":5}  {"mode":"run|collect"}
//             {"steps_goal":5000,"screen_s":15}
// Dashboard : {"cmd":"ping"}  {"cmd":"wake"}  {"cmd":"alert","message":"..."}
//             {"cmd":"set_time","epoch":1735046700,"tz_offset_min":60}
void handleCmdJson(const char* json, size_t len) {
  JsonDocument doc;
  if (deserializeJson(doc, json, len)) { LOGF("[CMD] JSON invalide\n"); return; }

  const char* cmd = doc["cmd"] | "";
  if      (!strcmp(cmd, "ping"))  screen.message("Ping recu", 5000);
  else if (!strcmp(cmd, "wake"))  { screen.clearMessage(); screen.wake(); }
  else if (!strcmp(cmd, "alert")) screen.message(doc["message"] | "", 15000);
  else if (!strcmp(cmd, "set_time") && doc["epoch"].is<uint32_t>()) {
    int off = doc["tz_offset_min"] | 0;
    char tz[24];               // notation POSIX : signe inversé, UTC+1 = "LCL-1:00"
    snprintf(tz, sizeof(tz), "LCL%s%d:%02d", off > 0 ? "-" : "+", abs(off) / 60, abs(off) % 60);
    setenv("TZ", tz, 1);
    tzset();
    timeval now = {(time_t)doc["epoch"].as<uint32_t>(), 0};
    settimeofday(&now, nullptr);
  }

  const char* mode = doc["mode"] | "";
  if      (!strcmp(mode, "run"))     setCollectMode(false);
  else if (!strcmp(mode, "collect")) setCollectMode(true);

  setting(doc, "impact_g",    1.2f, 7.5f, 1,    tuning.impactG);      // capteur réglé sur ±8 g
  setting(doc, "immobile_s",  2,    120,  1000, tuning.immobileMs);
  setting(doc, "getup_s",     5,    300,  1000, tuning.noGetupMs);
  setting(doc, "getup_steps", 4,    30,   1,    tuning.getupSteps);
  setting(doc, "steps_goal",  500,  50000, 1,   stepsGoal);
  setting(doc, "screen_s",    0,    600,  1000, screen.onMs);         // 0 = toujours allumé
  LOGF("[CMD] impact_g=%.2f immobile_s=%lu getup_s=%lu getup_steps=%d mode=%s\n", tuning.impactG,
       (unsigned long)tuning.immobileMs / 1000, (unsigned long)tuning.noGetupMs / 1000,
       tuning.getupSteps, collectMode ? "collect" : "run");
}

void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  LOGF("[MQTT] %s : %.*s\n", topic, (int)length, (char*)payload);
  if (!strcmp(topic, T_CMD)) { handleCmdJson((const char*)payload, length); return; }

  if (!strcmp(topic, T_APP_ACK)) {
    // Un proche a annulé l'alerte depuis l'appli : on revient en NORMAL.
    // Pas de nouvel event ici : c'est Node-RED qui l'enregistre.
    JsonDocument doc;
    if (deserializeJson(doc, payload, length)) return;
    uint32_t id = doc["event_id"] | 0;
    if (id == eventId && (state == ST_SUSPECT || state == ST_CONFIRMED)) {
      LOGF("[ACK] Alerte %lu arrêtée depuis le dashboard\n", (unsigned long)id);
      screen.message("Alarme arretee", 5000);
      backToNormal();
    }
  }
}

// ================================ Réseau ===================================

void setupWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTzTime(TIMEZONE, "pool.ntp.org");   // demande l'heure dès que le Wi-Fi est là
  LOGF("[WiFi] Connexion à %s...\n", WIFI_SSID);
}

void maintainMqtt() {
  static uint32_t lastTry = 0, waitMs = 0;
  if (state == ST_CAPTURE) return;   // une connexion bloque jusqu'à 1 s : pas pendant la mesure d'un choc
  if (mqtt.connected() || WiFi.status() != WL_CONNECTED) return;
  if (millis() - lastTry < waitMs) return;
  waitMs = 10000;

  LOGF("[MQTT] Connexion à %s:%u ...\n", MQTT_HOST, MQTT_PORT);
  // LWT déposé chez le broker à la connexion : {"online":false}, QoS 1, retain
  if (!mqtt.connect(clientId.c_str(), MQTT_USER, MQTT_PASS, T_STATUS, 1, true, "{\"online\":false}")) {
    LOGF("[MQTT] Échec, rc=%d. Nouvel essai dans 10 s\n", mqtt.state());
    lastTry = millis();
    return;
  }
  waitMs = 0;
  LOGF("[MQTT] Connecté\n");
  mqtt.subscribe(T_CMD, 1);
  mqtt.subscribe(T_APP_ACK, 1);
  publishStatus();
  flushQueue();
}

// ====================== Commandes du moniteur série ========================

void printState() {
  LOGF("[ETAT] %s | event_id=%lu | pas=%lu | BPM=%d SpO2=%d | imu=%s max30100=%s oled=%s | WiFi=%s | MQTT=%s | file=%d\n",
       STATE_NAMES[state], (unsigned long)eventId, (unsigned long)steps.total, pulse.bpm(), pulse.spo2(),
       imuOk ? "ok" : "absent", pulse.ok ? "ok" : "absent", screen.ok ? "ok" : "absent",
       WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "non",
       mqtt.connected() ? "oui" : "non", qCount);
}

void handleSerial() {
  static String line;
  while (Serial.available()) {
    char c = Serial.read();
    if (c != '\n' && c != '\r') { line += c; continue; }
    line.trim();
    if (line.length() == 0) continue;

    if (collectMode) {                     // en collect, seul 'm' est accepté
      if (line == "m" || line == "run") setCollectMode(false);
    }
    else if (line[0] == '{') handleCmdJson(line.c_str(), line.length());
    else if (line == "f" || line == "t") {
      // Sans capteur, le buffer est vide : on le remplit de mesures calmes
      while (sampleCount < (uint32_t)WIN) processSample({0, 0, 1, 0, 0, 0});
      sim = line == "f" ? SIM_FALL : SIM_TABLE;
      simIndex = 0;
      LOGF(sim == SIM_FALL ? "[SIM] Vraie chute rejouée\n" : "[SIM] Vrai coup sur la table rejoué\n");
    }
    else if (line == "w") { sim = SIM_WALK; simStart = millis(); LOGF("[SIM] Marche simulée\n"); }
    else if (line == "n") { sim = SIM_OFF; LOGF("[SIM] Fin de simulation\n"); }
    else if (line == "b") onButton();
    else if (line == "m") setCollectMode(true);
    else if (line == "s") printState();
    else if (line == "i") i2cScan();
    else LOGF("Commandes : f t w n b m s i, ou un JSON de cmd\n");
    line = "";
  }
}

// ================================ setup / loop =============================

uint32_t nextSampleUs = 0;

void setup() {
  Serial.begin(115200);
  delay(200);
  LOGF("\n=== P13 Nœud 1 - Montre (fw %s) ===\n", FW_VERSION);

  pinMode(PIN_BUTTON, INPUT_PULLUP);

  // Réglages et compteur d'événements gardés en flash
  prefs.begin("p13n1", false);
  eventId   = prefs.getUInt("eid", 0);
  loadSetting("impact_g", 1, tuning.impactG);
  loadSetting("immobile_s", 1000, tuning.immobileMs);
  loadSetting("getup_s", 1000, tuning.noGetupMs);
  loadSetting("getup_steps", 1, tuning.getupSteps);
  loadSetting("steps_goal", 1, stepsGoal);
  loadSetting("screen_s", 1000, screen.onMs);
  steps.total = stepsBoot = stepsSaved = prefs.getUInt("steps", 0);
  stepsDay = prefs.getInt("stepday", 0);

  // I2C à 400 kHz : une lecture de 14 octets prend ~0,4 ms
  Wire.begin(PIN_SDA, PIN_SCL, 400000);
  i2cScan();
  imuOk = mpuInit();
  if (!imuOk) LOGF("[IMU] MPU6050 introuvable ! Commandes f, t et w pour tester quand même\n");

  if      (i2cPresent(0x3C)) screen.begin(0x3C);
  else if (i2cPresent(0x3D)) screen.begin(0x3D);
  LOGF(screen.ok ? "[OLED] ok\n" : "[OLED] écran introuvable (0x3C / 0x3D)\n");
  screen.message("Demarrage...", 1500);
  drawScreen();

  // Après l'écran : la bibliothèque garde l'I2C à 400 kHz
  if (!i2cPresent(0x57))   LOGF("[MAX30100] introuvable (0x57). Bus I2C tiré à 1,8 V par le module ?\n");
  else if (!pulse.begin()) LOGF("[MAX30100] refusé : c'est peut-être un MAX30102\n");
  else                     LOGF("[MAX30100] ok\n");

  clientId = "p13-node1-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  setupWifi();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(onMqttMessage);
  mqtt.setBufferSize(5376);   // défaut 256 octets : trop petit pour la fenêtre (~4,5 ko)
  mqtt.setKeepAlive(10);
  mqtt.setSocketTimeout(1);
  wifiClient.setConnectionTimeout(1000);

  LOGF("Commandes série : f t w n b m s i\n");
  nextSampleUs = micros();
}

void loop() {
  uint32_t nowUs = micros();

  // ---- 1) Échantillonnage à 50 Hz, sans delay() ----
  if ((int32_t)(nowUs - nextSampleUs) >= 0) {
    // Si on a pris beaucoup de retard (ex. connexion MQTT bloquante),
    // on se recale au lieu d'enchaîner des lectures en rafale.
    if ((int32_t)(nowUs - nextSampleUs) > (int32_t)(5 * PERIOD_US)) nextSampleUs = nowUs;
    nextSampleUs += PERIOD_US;

    Sample s;
    if (getSample(s)) {
      if (collectMode)
        Serial.printf("%.4f,%.4f,%.4f,%.2f,%.2f,%.2f\n", s.ax, s.ay, s.az, s.gx, s.gy, s.gz);
      else
        processSample(s);
    }
  }

  // ---- 2) Capteur absent : nouvel essai toutes les 2 s ----
  static uint32_t lastImuTry = 0;
  if (!imuOk && millis() - lastImuTry > 2000) {
    lastImuTry = millis();
    if ((imuOk = mpuInit())) { imuErrors = 0; LOGF("[IMU] Capteur retrouvé\n"); }
  }

  // ---- 3) Pouls, bouton, écran ----
  pulse.update();
  static uint32_t lastDraw = 0;
  bool pressed = buttonPressed() && !collectMode;
  if (pressed) onButton();
  // Pas de dessin pendant CAPTURE (il décalerait une mesure) ni en collect
  if ((pressed || millis() - lastDraw >= 500) && state != ST_CAPTURE && !collectMode) {
    lastDraw = millis();
    drawScreen();
    maintainSteps();
  }

  // ---- 4) Réseau ----
  static wl_status_t lastWifi = WL_IDLE_STATUS;
  wl_status_t w = WiFi.status();
  if (w != lastWifi) {
    lastWifi = w;
    if (w == WL_CONNECTED) LOGF("[WiFi] OK, IP=%s RSSI=%d dBm\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
    else LOGF("[WiFi] Déconnecté, reconnexion auto...\n");
  }
  maintainMqtt();
  mqtt.loop();
  if (qCount && mqtt.connected()) flushQueue();

  // ---- 5) Status + résumé toutes les 10 s ----
  static uint32_t lastStatus = 0;
  // Plus souvent pendant une alerte, pour suivre la durée d'immobilité
  uint32_t statusEvery = state == ST_SUSPECT || state == ST_CONFIRMED ? 2000 : 10000;
  if (millis() - lastStatus >= statusEvery) { lastStatus = millis(); publishStatus(); }
  static uint32_t lastVitals = 0, lastMotion = 0;
  if (millis() - lastVitals >= 2000) { lastVitals = millis(); publishVitals(); }
  if (millis() - lastMotion >= 5000) { lastMotion = millis(); publishMotion(); }

  // ---- 6) Moniteur série ----
  handleSerial();
}
