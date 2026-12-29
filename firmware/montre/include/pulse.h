/*
 * MAX30100 : pouls (BPM) et oxygène du sang (SpO2).
 * Mesure indicative, PAS médicale. Au poignet, le signal est plus faible
 * qu'au bout du doigt et disparaît dès que le bras bouge.
 */
#pragma once
#include <Arduino.h>
#include <MAX30100_PulseOximeter.h>

class Pulse {
 public:
  bool ok = false;

  // Le composant doit répondre avec l'identifiant 0x11. Un MAX30102 (0x15),
  // souvent vendu à sa place, n'est pas compatible avec cette bibliothèque.
  bool begin() {
    ok = pox_.begin();
    if (ok) pox_.setOnBeatDetectedCallback([]() { lastBeat() = millis(); });
    return ok;
  }

  // À appeler souvent : le capteur ne garde que 16 mesures (160 ms).
  void update() {
    static uint32_t last = 0;
    if (!ok || millis() - last < 10) return;
    last = millis();
    pox_.update();
  }

  // Peau détectée = un battement vu dans les 5 dernières secondes
  bool contact() const { return ok && lastBeat() && millis() - lastBeat() < 5000; }

  // 0 = pas de mesure valable
  int bpm() {
    int v = (int)roundf(pox_.getHeartRate());
    return contact() && v >= 30 && v <= 220 ? v : 0;
  }
  int spo2() {
    int v = pox_.getSpO2();
    return contact() && v >= 50 && v <= 100 ? v : 0;
  }

 private:
  PulseOximeter pox_;
  static uint32_t& lastBeat() { static uint32_t t = 0; return t; }
};
