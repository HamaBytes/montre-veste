/*
 * Écran OLED SSD1306 128x64 (I2C).
 * Le bouton fait défiler 4 écrans : heure -> pouls -> pas -> oxygène.
 * L'écran s'éteint tout seul ; il se rallume avec le bouton, en levant le
 * poignet, ou dès qu'il y a une alerte ou un message.
 * Une alerte prend toute la place. Texte sans accents : la police de la
 * bibliothèque ne les contient pas.
 */
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_SSD1306.h>
#include <time.h>

// Heure locale, sans attendre. false tant qu'elle n'est pas réglée.
inline bool localClock(struct tm& t) {
  time_t now = time(nullptr);
  if (now < 1700000000) return false;
  localtime_r(&now, &t);
  return true;
}

enum Page { PAGE_TIME, PAGE_BPM, PAGE_STEPS, PAGE_SPO2, PAGE_COUNT };

// Tout ce que l'écran a besoin de savoir
struct View {
  Page     page;
  int      bpm, spo2;        // 0 = pas de mesure
  uint32_t steps;
  uint32_t stepsGoal;
  bool     online;           // connecté au broker
  bool     suspect;          // chute détectée, on observe
  int      secondsLeft;      // avant l'alarme
  bool     confirmed;        // alarme déclenchée
  bool     alertSent;        // ... et reçue par le broker
};

class Screen {
 public:
  bool ok = false;

  void begin(uint8_t addr) {
    // false, false : pas de broche reset, et Wire est déjà démarré
    ok = d_.begin(SSD1306_SWITCHCAPVCC, addr, false, false);
    if (!ok) return;
    d_.setTextColor(SSD1306_WHITE);
    d_.setTextWrap(false);
  }

  // Message temporaire (ping, message du dashboard, fin d'alerte)
  void message(const char* text, uint32_t ms) {
    strlcpy(msg_, text, sizeof(msg_));
    msgStart_ = millis();
    msgMs_ = ms;
  }
  void clearMessage() { msgMs_ = 0; }

  uint32_t onMs = 15000;             // durée d'allumage ; 0 = toujours allumé
  bool isOn() const { return on_; }
  void wake() { lastUse_ = millis(); }

  void draw(const View& v) {
    if (!ok) return;
    if (v.confirmed || v.suspect || (msgMs_ && millis() - msgStart_ < msgMs_)) wake();
    bool on = onMs == 0 || millis() - lastUse_ < onMs;
    if (!on) {
      if (on_) d_.ssd1306_command(SSD1306_DISPLAYOFF);
      on_ = false;
      return;                        // éteint : rien à dessiner, le bus I2C se repose
    }
    d_.clearDisplay();
    if (v.confirmed)                                  drawConfirmed(v);
    else if (v.suspect)                               drawSuspect(v);
    else if (msgMs_ && millis() - msgStart_ < msgMs_) drawMessage();
    else                                              drawPage(v);
    d_.display();   // ~25 ms sur l'I2C à 400 kHz
    if (!on_) d_.ssd1306_command(SSD1306_DISPLAYON);   // après le dessin : pas d'ancienne image
    on_ = true;
  }

 private:
  Adafruit_SSD1306 d_{128, 64, &Wire, -1, 400000, 400000};
  char     msg_[41] = "";
  uint32_t msgStart_ = 0, msgMs_ = 0;
  uint32_t lastUse_ = 0;
  bool     on_ = true;

  void center(const char* text, int y, int size) {   // un caractère = 6x8 px
    d_.setTextSize(size);
    d_.setCursor(max(0, (128 - (int)strlen(text) * 6 * size) / 2), y);
    d_.print(text);
  }

  void drawSuspect(const View& v) {
    char n[8];
    snprintf(n, sizeof(n), "%d", v.secondsLeft);
    center("CHUTE DETECTEE", 0, 1);
    center(n, 16, 4);
    center("Levez-vous et marchez", 56, 1);
  }

  void drawConfirmed(const View& v) {
    if ((millis() / 500) % 2) d_.drawRect(0, 0, 128, 64, SSD1306_WHITE);
    center("ALERTE", 12, 3);
    center(v.alertSent ? "Aide demandee" : "HORS LIGNE: appelez !", 46, 1);
  }

  void drawMessage() {               // 2 lignes de 20 caractères
    char line[21];
    strlcpy(line, msg_, sizeof(line));
    center(line, 20, 1);
    if (strlen(msg_) > 20) center(msg_ + 20, 34, 1);
  }

  // Wi-Fi + broker : quatre barres, barrées d'un trait si hors ligne
  void drawLink(bool online) {
    for (int i = 0; i < 4; i++) d_.fillRect(115 + i * 3, 6 - i * 2, 2, i * 2 + 2, SSD1306_WHITE);
    if (!online) {
      d_.drawLine(112, 0, 126, 7, SSD1306_WHITE);
      d_.drawLine(112, 1, 126, 8, SSD1306_BLACK);
    }
  }

  void drawHeart(int x, int y) {     // 7x6 px
    static const uint8_t ROWS[] = {0b0110110, 0b1111111, 0b1111111, 0b0111110, 0b0011100, 0b0001000};
    for (int r = 0; r < 6; r++)
      for (int c = 0; c < 7; c++)
        if (ROWS[r] >> (6 - c) & 1) d_.drawPixel(x + c, y + r, SSD1306_WHITE);
  }

  // Un tiret par écran, plein pour l'écran affiché
  void drawDots(Page page) {
    for (int i = 0; i < PAGE_COUNT; i++) {
      int x = 64 - PAGE_COUNT * 4 + i * 8;
      if (i == page) d_.fillRect(x, 62, 6, 2, SSD1306_WHITE);
      else           d_.drawPixel(x + 2, 63, SSD1306_WHITE);
    }
  }

  void title(const char* text) {
    d_.setTextSize(1);
    d_.setCursor(0, 0);
    d_.print(text);
  }

  // Cadran : heure en grand, puis pouls et pas
  void drawTime(const View& v) {
    static const char* DAYS[] = {"Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"};
    struct tm t;
    char text[24] = "--:--";
    if (localClock(t)) {
      char date[20];
      snprintf(date, sizeof(date), "%s %02d/%02d", DAYS[t.tm_wday], t.tm_mday, t.tm_mon + 1);
      title(date);
      strftime(text, sizeof(text), "%H:%M", &t);
    } else title("Heure inconnue");
    center(text, 14, 4);

    drawHeart(2, 50);
    d_.setTextSize(1);
    d_.setCursor(12, 49);
    if (v.bpm) d_.print(v.bpm); else d_.print("--");
    snprintf(text, sizeof(text), "%lu pas", (unsigned long)v.steps);
    d_.setCursor(127 - (int)strlen(text) * 6, 49);
    d_.print(text);
  }

  void drawSteps(const View& v) {
    char text[24];
    title("PAS");
    snprintf(text, sizeof(text), "%lu", (unsigned long)v.steps);
    center(text, 13, strlen(text) > 5 ? 3 : 4);
    uint32_t goal = max<uint32_t>(1, v.stepsGoal);
    d_.drawRect(4, 45, 120, 6, SSD1306_WHITE);
    d_.fillRect(6, 47, 116 * min(v.steps, goal) / goal, 2, SSD1306_WHITE);
    if (v.steps >= goal) strlcpy(text, "Objectif atteint !", sizeof(text));
    else snprintf(text, sizeof(text), "objectif %lu", (unsigned long)goal);
    center(text, 53, 1);
  }

  void drawReading(const char* name, int value, const char* unit) {
    char text[8] = "--";
    title(name);
    if (value) snprintf(text, sizeof(text), "%d", value);
    center(text, 14, 4);
    center(value ? unit : "Mesure, ne bougez pas", 50, 1);
  }

  void drawPage(const View& v) {
    switch (v.page) {
      case PAGE_TIME:  drawTime(v); break;
      case PAGE_BPM:   drawReading("POULS", v.bpm, "BPM"); break;
      case PAGE_STEPS: drawSteps(v); break;
      default:         drawReading("OXYGENE", v.spo2, "% SpO2");
    }
    drawLink(v.online);
    drawDots(v.page);
  }
};
