/*
 * LED RGB soudée sur la carte ESP32-C3 (type WS2812, un seul fil de données).
 *
 * GPIO 8 sur la carte officielle ESP32-C3-DevKitM-1. Au démarrage la LED doit
 * faire rouge, vert, bleu. Rien du tout : mauvaise broche. Rouge et vert
 * inversés : mettre LED_COLOR_ORDER_RGB.
 */
#pragma once
#include <Arduino.h>

const int  PIN_LED = 8;
const auto LED_ORDER = LED_COLOR_ORDER_GRB;
const int  LED_PERCENT = 40;      // luminosité, 0 à 100 : elle éblouit à 100

// Couleur en 0..255 par canal
inline void writeRgb(uint8_t r, uint8_t g, uint8_t b) {
  static uint32_t last = 0xFFFFFFFF, lastWrite = 0;
  uint32_t color = (uint32_t)r << 16 | (uint32_t)g << 8 | b;
  // Inutile de renvoyer la même couleur à chaque tour, sauf une fois par
  // seconde : un parasite sur le fil ne laisse pas une fausse couleur.
  if (color == last && millis() - lastWrite < 1000) return;
  last = color;
  lastWrite = millis();
  rgbLedWriteOrdered(PIN_LED, LED_ORDER, r * LED_PERCENT / 100, g * LED_PERCENT / 100, b * LED_PERCENT / 100);
}
