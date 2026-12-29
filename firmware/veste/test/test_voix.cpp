/*
 * Test de la LED de la carte, du DFPlayer, de la carte SD et du haut-parleur, sans Wi-Fi ni broker.
 *   pio run -e test_voix -t upload -t monitor
 *
 * LED : rouge, vert, bleu. Puis joue mp3/0001.mp3 une fois.
 * Entrée = rejouer, 2 = mp3/0002.mp3, 3 = mp3/0003.mp3, l = LED, + / - = volume.
 */
#include <Arduino.h>
#include "led.h"
#include "voice.h"

const int PIN_DF_RX = 10;    // <- TX du DFPlayer
const int PIN_DF_TX = 3;   // -> RX du DFPlayer, à travers 1 kΩ
const int VOLUME = 30;       // le haut-parleur ne supporte que 0,2 W

Voice    voice;
VoiceMsg next = VOICE_CHECK;   // à jouer dès que le module est prêt
uint32_t startedAt = 0;        // >0 pendant la lecture

void testLed() {
  Serial.println("[TEST] LED de la carte : rouge...");  writeRgb(255, 0, 0); delay(1000);
  Serial.println("[TEST]   vert...");                   writeRgb(0, 255, 0); delay(1000);
  Serial.println("[TEST]   bleu...");                   writeRgb(0, 0, 255); delay(1000);
  writeRgb(0, 0, 0);
  Serial.println("[TEST]   Rien vu, ou couleurs inversées ? Voir include/led.h");
}

void diagnose() {
  if (!voice.answering()) {
    Serial.println("[TEST] ECHEC : le DFPlayer ne répond pas.\n"
                   "  - DFPlayer VCC sur 5V, GND commun avec l'ESP32\n"
                   "  - DFPlayer TX -> 3, DFPlayer RX -> 1 kΩ -> 10\n"
                   "  - module figé : couper son alimentation 5 s (débrancher VCC, pas GND)");
  } else {
    Serial.println("[TEST] Câblage série OK, mais pas de carte SD lisible.\n"
                   "  - carte bien enfoncée, FAT32, 32 Go au plus");
  }
}

void setup() {
  Serial.begin(115200);
  // En premier : le module n'annonce la carte SD qu'une fois, 1 à 3 s après l'allumage
  Serial1.begin(9600, SERIAL_8N1, PIN_DF_RX, PIN_DF_TX);
  voice.begin(Serial1, VOLUME);
  delay(1500);                 // laisser le moniteur série s'ouvrir
  Serial.println("\n=== Test de la LED et de la voix de la veste ===");
  testLed();
}

void loop() {
  voice.update();
  uint32_t now = millis();

  static uint32_t lastReport = 0;
  if (!voice.cardFound() && now - lastReport > 10000) {
    lastReport = now;
    diagnose();
  }

  if (voice.cardFound() && next != VOICE_OFF) {
    Serial.printf("[TEST] Module et carte SD OK. Lecture de mp3/%04d.mp3, volume %d/30...\n",
                  next, voice.volume());
    voice.want(next);
    next = VOICE_OFF;
  }
  if (voice.speaking() && !startedAt) startedAt = now;
  if (!voice.speaking() && startedAt) {
    if (voice.ready())
      Serial.printf("[TEST] OK : lecture terminée après %.1f s. Rien entendu ? Vérifier le "
                    "haut-parleur sur SPK_1 et SPK_2.\n", (now - startedAt) / 1000.0);
    else
      Serial.println("[TEST] ECHEC pendant la lecture : voir la ligne [VOIX].");
    startedAt = 0;
    voice.want(VOICE_OFF);     // une seule fois
  }

  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '1') next = VOICE_CHECK;
    if (c == '2') next = VOICE_HELP;
    if (c == '3') next = VOICE_CHIRP;
    if (c == 'l') testLed();
    if (c == '+' || c == '-') {
      voice.setVolume(voice.volume() + (c == '+' ? 1 : -1));
      Serial.printf("[TEST] Volume %d/30 à la prochaine lecture\n", voice.volume());
    }
  }
}
