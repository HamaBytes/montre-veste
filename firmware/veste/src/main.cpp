/*
 * Projet 13 - Détection de chute
 * NŒUD 2 = VESTE : LED RGB de la carte (vert / jaune / rouge) + voix et bips (DFPlayer Mini)
 *
 * Rôle : s'abonner à p13/node2/cmd et obéir. Ce nœud ne décide RIEN :
 * c'est Node-RED qui décide (une seule vopio run -e test_voix -t upload -t monitorie de commande, cf. contrat).
 *
 *   Topic               Sens          QoS/retain   Contenu
 *   p13/node2/cmd       -> nœud 2     1 / retain   {"led":"green|yellow|red|off","voice":"off|check|help"}
 *   p13/node2/status    nœud 2 ->     1 / retain   {"online":true,"voice":true}   LWT : {"online":false}
 *
 * Points clés à savoir expliquer :
 *  - loop() ne bloque jamais (pas de delay()) : tout est rythmé par millis().
 *  - Wi-Fi et MQTT se reconnectent tout seuls (test T6 du plan).
 *  - LWT : si le nœud disparaît, le BROKER publie {"online":false} à sa place.
 *  - cmd est "retain" : à chaque (re)connexion, le broker renvoie la dernière
 *    commande, donc la LED retrouve le bon état après un redémarrage.
 *  - Le haut-parleur est la seule sortie sonore. S'il tombe en panne, la veste
 *    est muette : la LED le montre et le status dit "voice":false.
 *  - Test sans broker : taper g / y / r / o / 1 / 2 / t (ou un JSON) dans le
 *    moniteur série.
 *  - Simulation : env "wokwi" (Wokwi-GUEST + test.mosquitto.org, topics
 *    préfixés "hama7/"). Vraie carte : env "esp32-c3-devkitm-1".
 */

#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include "led.h"
#include "voice.h"

// ======================= CONFIGURATION (à modifier) =======================
#ifdef WOKWI
// ---- Simulation Wokwi (env:wokwi) ----
const char* WIFI_SSID     = "Wokwi-GUEST";        // Wi-Fi simulé, sans mot de passe
const char* WIFI_PASSWORD = "";
const char* MQTT_HOST     = "test.mosquitto.org"; // broker public (plan gratuit Wokwi)
const uint16_t MQTT_PORT  = 1883;
const char* MQTT_USER     = nullptr;              // broker public : anonyme
const char* MQTT_PASS     = nullptr;
// Broker public = partagé avec le monde entier : on préfixe les topics
// pour ne pas recevoir les messages des autres. Change "hama7" si tu veux.
#define TOPIC_PREFIX "hama7/"
#else
// ---- Vraie carte : réglages lus dans montre_veste/.env ----
#include "config_local.h"                          // généré par ../config_env.py
const char* WIFI_SSID     = CFG_WIFI_SSID;
const char* WIFI_PASSWORD = CFG_WIFI_PASSWORD;
const char* MQTT_HOST     = CFG_MQTT_HOST;
const uint16_t MQTT_PORT  = CFG_MQTT_PORT;
const char* MQTT_USER     = CFG_MQTT_USER;         // nullptr = broker anonyme
const char* MQTT_PASS     = CFG_MQTT_PASS;
#define TOPIC_PREFIX CFG_TOPIC_PREFIX
#endif
// Volume de la voix, 0 à 30. Le haut-parleur ne supporte que 0,2 W et le
// DFPlayer peut fournir beaucoup plus : rester bas. Pour chercher le bon
// niveau, taper + ou - dans le moniteur série, puis reporter la valeur ici.
const int VOICE_VOLUME = 8;

// Broker perdu : 2 bips courts après 1 min, puis chaque minute. Sans broker,
// aucune alarme ne peut arriver à la veste.
const uint32_t LOST_AFTER_MS = 60000, LOST_EVERY_MS = 60000;
const uint32_t VOICE_START_MS = 8000;   // redémarrage du DFPlayer à 5 s (voice.h) + 3 s au plus
// ==========================================================================

// Broches de l'ESP32-C3. À éviter pour un montage : 2, 8, 9 (lues au démarrage),
// 18, 19 (USB), 20, 21 (moniteur série, et texte de démarrage : il gênerait le DFPlayer).
// La LED est sur la carte : voir include/led.h.
const int PIN_DF_RX = 3;    // <- TX du DFPlayer
const int PIN_DF_TX = 10;   // -> RX du DFPlayer, à travers 1 kΩ
#if !CONFIG_IDF_TARGET_ESP32C3
#error "La veste est câblée pour un ESP32-C3 : choisir l'environnement esp32-c3-devkitm-1"
#endif

// Topics
const char* TOPIC_CMD    = TOPIC_PREFIX "p13/node2/cmd";
const char* TOPIC_STATUS = TOPIC_PREFIX "p13/node2/status";

WiFiClient   wifiClient;
PubSubClient mqtt(wifiClient);
String clientId;  // unique, construit à partir de l'adresse MAC

// ---------------------------- État courant ---------------------------------
enum LedState { LED_OFF, LED_GREEN, LED_YELLOW, LED_RED, LED_BLUE, LED_VIOLET };

LedState ledState = LED_OFF;

Voice voice;

uint32_t selfTestUntil = 0;  // >0 pendant l'auto-test

// ============================ Sorties matérielles ==========================

void showLed(LedState s) {
  switch (s) {
    case LED_GREEN:  writeRgb(0, 255, 0);   break;
    case LED_YELLOW: writeRgb(255, 90, 0);  break;  // rouge + un peu de vert = jaune (à ajuster à l'œil)
    case LED_RED:    writeRgb(255, 0, 0);   break;
    case LED_BLUE:   writeRgb(0, 0, 255);   break;
    case LED_VIOLET: writeRgb(200, 0, 255); break;
    default:         writeRgb(0, 0, 0);     break;
  }
}

// =========================== Appliquer une commande ========================

LedState parseLed(const char* s) {
  if (!strcmp(s, "green"))  return LED_GREEN;
  if (!strcmp(s, "yellow")) return LED_YELLOW;
  if (!strcmp(s, "red"))    return LED_RED;
  return LED_OFF;           // "off"
}

VoiceMsg parseVoice(const char* s) {
  if (!strcmp(s, "check")) return VOICE_CHECK;
  if (!strcmp(s, "help"))  return VOICE_HELP;
  return VOICE_OFF;        // "off"
}

// Traite un JSON du contrat. Utilisé par MQTT ET par le moniteur série.
// Un champ absent = on garde l'état actuel. Une valeur inconnue = refusée.
void handleCommandJson(const char* json, size_t len) {
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, json, len);
  if (err) {
    Serial.printf("[CMD] JSON invalide (%s) : ignoré\n", err.c_str());
    return;
  }

  const char* led = doc["led"];        // nullptr si absent
  const char* voi = doc["voice"];

  if (led) {
    if (strcmp(led, "green") && strcmp(led, "yellow") && strcmp(led, "red") && strcmp(led, "off"))
      Serial.printf("[CMD] led=\"%s\" inconnu : ignoré\n", led);
    else ledState = parseLed(led);
  }
  if (voi) {
    if (strcmp(voi, "off") && strcmp(voi, "check") && strcmp(voi, "help"))
      Serial.printf("[CMD] voice=\"%s\" inconnu : ignoré\n", voi);
    else voice.want(parseVoice(voi));
  }

  selfTestUntil = 0;  // une vraie commande interrompt l'auto-test
  Serial.printf("[CMD] -> led=%d\n", ledState);
}

// Appelée par PubSubClient à chaque message reçu
void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  Serial.printf("[MQTT] %s : %.*s\n", topic, (int)length, (char*)payload);
  if (!strcmp(topic, TOPIC_CMD)) handleCommandJson((const char*)payload, length);
}

// ================================ Réseau ===================================

void setupWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);   // l'ESP32 retente seul si le Wi-Fi tombe
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.printf("[WiFi] Connexion à %s...\n", WIFI_SSID);
}

void publishStatus() {
  mqtt.publish(TOPIC_STATUS, voice.ready() ? "{\"online\":true,\"voice\":true}"
                                           : "{\"online\":true,\"voice\":false}", true);  // retain
}

// Tentative de connexion MQTT, au plus une fois toutes les 3 s (non bloquant
// entre deux tentatives ; une tentative elle-même dure < 1 s en général).
void maintainMqtt() {
  static unsigned long lastTry = 0;
  if (mqtt.connected() || WiFi.status() != WL_CONNECTED) return;
  if (millis() - lastTry < 3000) return;
  lastTry = millis();
  Serial.printf("[MQTT] Connexion à %s:%u ...\n", MQTT_HOST, MQTT_PORT);
  bool ok = mqtt.connect(clientId.c_str(), MQTT_USER, MQTT_PASS,
                         TOPIC_STATUS, 1, true, "{\"online\":false}");
  // connect(id, user, pass, willTopic, willQos, willRetain, willMessage)
  // => le "testament" (LWT) est déposé chez le broker AU MOMENT de la connexion.
  if (!ok) {
    // -2 = broker injoignable (mauvaise IP, pare-feu, Mosquitto pas en 0.0.0.0)
    Serial.printf("[MQTT] Échec, rc=%d. Nouvel essai dans 3 s\n", mqtt.state());
    return;
  }
  Serial.println("[MQTT] Connecté");
  publishStatus();
  mqtt.subscribe(TOPIC_CMD, 1);                            // QoS 1
  // Le broker renvoie tout de suite le dernier cmd "retain" -> état restauré.
}

// ============================ Motifs non bloquants =========================

void updateOutputs() {
  unsigned long now = millis();

  // 1) Auto-test au démarrage : R -> V -> B, 400 ms chacun (+ 2 bips courts)
  if (selfTestUntil) {
    if (now >= selfTestUntil) { selfTestUntil = 0; }
    else {
      unsigned long t = 1200 - (selfTestUntil - now);  // temps écoulé
      if      (t < 400)  showLed(LED_RED);
      else if (t < 800)  showLed(LED_GREEN);
      else               showLed(LED_BLUE);
      return;
    }
  }

  // 2) Couleur commandée. Les pannes s'ajoutent SANS effacer l'état :
  //    flash bleu = pas de broker, flash violet = pas de son (100 ms / 2 s).
  bool mute = !voice.ready() && now > VOICE_START_MS;
  uint32_t t = now % 2000;
  if (!mqtt.connected() && t < 100)               showLed(LED_BLUE);
  else if (mute && t >= 1000 && t < 1100)         showLed(LED_VIOLET);
  // Alarme sans voix : la LED est le seul signal, elle clignote (2 fois par
  // seconde ; ne pas dépasser 3, risque pour les personnes épileptiques).
  else if (mute && voice.wanted() && now % 500 >= 250) showLed(LED_OFF);
  else                                            showLed(ledState);
}

// Broker perdu depuis longtemps et pas d'alarme en cours : bips de rappel.
// Une alarme en cours continue hors ligne : la couper serait dangereux.
void remindLostBroker() {
  static uint32_t lostAt = 0, reminders = 0;    // lostAt = 0 au démarrage : pas encore connecté
  uint32_t now = millis();
  if (mqtt.connected()) { lostAt = now; reminders = 0; return; }
  if (now - lostAt < LOST_AFTER_MS + reminders * LOST_EVERY_MS) return;
  reminders++;
  if (!voice.wanted()) voice.chirp();
}

void startSelfTest() {
  selfTestUntil = millis() + 1200;
  voice.chirp();
}

// ====================== Test local via le moniteur série ===================
//  g / y / r / o  : LED vert / jaune / rouge / éteinte
//  1 / 2 / 0 / 3  : "levez-vous" / "au secours" / silence / 2 bips courts
//  + / -          : volume de la voix (perdu au redémarrage)
//  t              : relancer l'auto-test
//  {"led":"red","voice":"help"} : même JSON que MQTT
void handleSerial() {
  static String line;
  while (Serial.available()) {
    char c = Serial.read();
    if (c != '\n' && c != '\r') { line += c; continue; }
    line.trim();
    if (line.length() == 0) continue;

    if (line[0] == '{')       handleCommandJson(line.c_str(), line.length());
    else if (line == "g")     ledState = LED_GREEN;
    else if (line == "y")     ledState = LED_YELLOW;
    else if (line == "r")     ledState = LED_RED;
    else if (line == "o")     ledState = LED_OFF;
    else if (line == "1")     voice.want(VOICE_CHECK);
    else if (line == "2")     voice.want(VOICE_HELP);
    else if (line == "0")     voice.want(VOICE_OFF);
    else if (line == "3")     voice.chirp();
    else if (line == "+")     voice.setVolume(voice.volume() + 1);   // actif au prochain message
    else if (line == "-")     voice.setVolume(voice.volume() - 1);
    else if (line == "t")     startSelfTest();
    else Serial.println("Commandes : g y r o 1 2 0 3 + - t ou un JSON du contrat");

    Serial.printf("[SERIE] led=%d voix=%s volume=%d/30 | WiFi=%s MQTT=%s\n",
                  ledState, voice.ready() ? "prête" : "absente", voice.volume(),
                  WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "non",
                  mqtt.connected() ? "oui" : "non");
    line = "";
  }
}

// ================================ setup / loop =============================

void setup() {
  Serial.begin(115200);
  delay(200);  // seul delay() du programme : laisser le port série démarrer
  Serial.println("\n=== P13 Nœud 2 - Veste ===");

  Serial1.begin(9600, SERIAL_8N1, PIN_DF_RX, PIN_DF_TX);
  voice.begin(Serial1, VOICE_VOLUME);

  startSelfTest();

  // ID MQTT unique : deux clients avec le même ID s'éjectent l'un l'autre
  clientId = "p13-node2-" + String((uint32_t)ESP.getEfuseMac(), HEX);

  setupWifi();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(onMqttMessage);
  mqtt.setKeepAlive(10);     // broker déclare le nœud mort après ~15 s sans nouvelles -> LWT
  mqtt.setSocketTimeout(2);  // une tentative ratée bloque au plus ~2 s
}

void loop() {
  // Affiche les changements d'état Wi-Fi (utile pour le test T6)
  static wl_status_t lastWifi = WL_IDLE_STATUS;
  wl_status_t w = WiFi.status();
  if (w != lastWifi) {
    lastWifi = w;
    if (w == WL_CONNECTED) Serial.printf("[WiFi] OK, IP=%s RSSI=%d dBm\n",
                                         WiFi.localIP().toString().c_str(), WiFi.RSSI());
    else Serial.println("[WiFi] Déconnecté, reconnexion auto...");
  }

  maintainMqtt();
  mqtt.loop();       // reçoit les messages + envoie les PING (keepalive)
  handleSerial();
  remindLostBroker();
  voice.update();
  updateOutputs();

  // Prévenir quand la voix apparaît ou disparaît
  static bool lastVoice = false;
  if (voice.ready() != lastVoice && mqtt.connected()) {
    lastVoice = voice.ready();
    publishStatus();
  }
}
