/*
 * Voix de la veste : DFPlayer Mini (lecteur MP3 commandé par port série).
 * C'est la SEULE sortie sonore de la veste : les bips sont dans les fichiers.
 *
 * Carte microSD (FAT32) :
 *   mp3/0001.mp3 = 3 bips + « levez-vous »
 *   mp3/0002.mp3 = 3 bips + « au secours » + SOS en morse
 *   mp3/0003.mp3 = 2 bips courts (démarrage, broker perdu)
 *
 * Envoi : bibliothèque TD5580A (lib/TD5580A). Elle attend 1 s après chaque commande,
 * donc elle tourne dans sa propre tâche ; une alarme part 1 à 3 s après la demande.
 * Réception : ici, car celle de la bibliothèque ne voit pas les annonces du module.
 * Trame reçue (10 octets, 9600 bauds) :
 *   7E FF 06 <code> <réponse ?> <param haut> <param bas> <somme haut> <somme bas> EF
 *
 * Puce TD5580A (clone du YX5200) : elle annonce la carte SD (0x3F) une seule fois,
 * 1 à 3 s après sa mise sous tension, et ne répond pas si on le lui redemande.
 * Annonce manquée ou module muet : on le redémarre par la commande 0x0C.
 *
 * Rien ici ne bloque. Si le module, la carte SD ou un fichier manque, ready()
 * devient false : main.cpp le montre avec la LED et sur p13/node2/status.
 */
#pragma once
#include <Arduino.h>
#include <TD5580A.h>

enum VoiceMsg { VOICE_OFF = 0, VOICE_CHECK = 1, VOICE_HELP = 2, VOICE_CHIRP = 3 };  // = numéro du fichier

class Voice {
 public:
  void begin(Stream& port, uint8_t volume) {
    port_ = &port;
    setVolume(volume);
    player_.begin(port);
    xTaskCreate(senderTask, "voix", 4096, this, 1, &task_);
  }

  // 0 à 30. Renvoyé avant chaque lecture : le module démarre toujours au maximum.
  void setVolume(int v) { volume_ = constrain(v, 0, 30); }
  int  volume() const { return volume_; }

  // Message à répéter jusqu'à nouvel ordre. Redemander le même ne le relance pas.
  void want(VoiceMsg m) {
    if (m == want_) return;
    want_ = m;
    if (playing_) { send(CMD_STOP_PLAY, 0); playing_ = false; }
    nextPlay_ = millis();
  }

  // Les 2 bips courts, une seule fois. Une alarme passe toujours avant.
  void chirp() { chirp_ = true; }

  bool answering() const { return lastReply_; }    // le module a déjà répondu : câblage bon
  bool ready() const { return ready_ && !badFile_; }   // module, carte SD et fichier bons
  bool cardFound() const { return ready_; }            // module et carte SD seulement
  bool wanted() const { return want_ != VOICE_OFF; }   // une alarme est en cours
  bool speaking() const { return playing_; }

  void update() {
    if (!port_) return;
    uint32_t now = millis();
    while (port_->available()) readByte(port_->read());
    flush();

    if (playing_) {
      uint32_t t = now - playStart_;
      // Aucune réponse : module débranché
      if (t > NO_REPLY_MS && (int32_t)(lastReply_ - playStart_) < 0) { fail("pas de réponse"); return; }
      if (t > NO_REPLY_MS) badFile_ = false;   // lecture en cours sans erreur : le fichier est bon
      if (t > MAX_MSG_MS) finish(now);         // certains clones n'annoncent pas la fin
      return;
    }
    // Au repos : vérifier régulièrement que le module est là, sinon le redémarrer
    if (now - lastPoll_ >= (ready_ ? POLL_MS : RESET_MS)) {
      if (ready_ && (int32_t)(lastReply_ - lastPoll_) < 0) fail("pas de réponse");
      lastPoll_ = now;
      send(ready_ ? QRY_STATUS : CMD_RESET, 0);
    }
    if (!ready_ || (int32_t)(now - nextPlay_) < 0) return;
    if (want_ != VOICE_OFF) play(now, want_);
    else if (chirp_)        play(now, VOICE_CHIRP);
  }

 private:
  static const uint32_t POLL_MS = 3000;
  static const uint32_t RESET_MS = 5000;     // plus long que le démarrage du module (3 s au plus)
  static const uint32_t NO_REPLY_MS = 4000;  // la question part jusqu'à 3,1 s après play()
  static const uint32_t MAX_MSG_MS = 13000;  // plus long que le plus long fichier (0002 : 10,1 s)
  static const uint32_t PAUSE_MS = 2500;     // entre deux « levez-vous »
  static const uint32_t PAUSE_HELP_MS = 1000;  // entre deux « au secours »

  struct Cmd { uint8_t code; uint16_t param; };
  Stream*  port_ = nullptr;
  TD5580A  player_{};
  TaskHandle_t  task_ = nullptr;
  volatile bool busy_ = false;               // la bibliothèque envoie, ou attend sa seconde
  VoiceMsg want_ = VOICE_OFF;
  int      volume_ = 0;
  bool     ready_ = false, playing_ = false, chirp_ = false;
  bool     badFile_ = false;                 // le dernier fichier demandé n'a pas pu être lu
  uint32_t playStart_ = 0, nextPlay_ = 0, lastReply_ = 0, lastPoll_ = 0;
  Cmd      queue_[6];
  int      count_ = 0;
  uint8_t  rx_[10];
  int      rxLen_ = 0;

  void play(uint32_t now, VoiceMsg m) {
    count_ = 0;                              // les anciennes demandes ne servent plus
    send(CMD_SET_VOL, volume_);
    send(CMD_SET_FOLDER, m);                 // 0x12 : joue le fichier m du dossier MP3
    send(QRY_STATUS, 0);                     // force une réponse, même des clones
    playing_ = true;
    playStart_ = now;
    chirp_ = false;
  }
  void finish(uint32_t now) {
    playing_ = badFile_ = false;
    lastPoll_ = now;
    nextPlay_ = now + (want_ == VOICE_HELP ? PAUSE_HELP_MS : PAUSE_MS);
  }
  // Le module répond, mais pas ce fichier : la panne reste affichée jusqu'à une
  // lecture réussie, et on réessaie.
  void unreadable(uint32_t now) {
    bool known = badFile_;
    finish(now);
    if (!known) Serial.println("[VOIX] PANNE, fichier introuvable ou carte illisible");
    badFile_ = true;
  }
  void fail(const char* why) {
    Serial.printf("[VOIX] PANNE, %s : la veste est muette\n", why);
    ready_ = playing_ = false;
    lastPoll_ = millis();
  }

  void send(uint8_t code, uint16_t param) {
    if (count_ < 6) queue_[count_++] = {code, param};
  }
  void flush() {
    if (!count_ || busy_) return;
    Cmd c = queue_[0];
    for (int i = 1; i < count_; i++) queue_[i - 1] = queue_[i];
    count_--;
    busy_ = true;
    xTaskNotify(task_, (uint32_t)c.code << 16 | c.param, eSetValueWithOverwrite);
  }
  static void senderTask(void* self) {
    Voice& v = *static_cast<Voice*>(self);
    for (uint32_t m;;) {
      xTaskNotifyWait(0, 0, &m, portMAX_DELAY);
      v.player_.sendCommand(m >> 16, m >> 8, m);   // bloque 1 s, cette tâche seulement
      v.busy_ = false;
    }
  }
  static uint16_t checksum(const uint8_t* f) {
    uint16_t s = 0;
    for (int i = 1; i <= 6; i++) s += f[i];
    return -s;
  }

  void readByte(uint8_t b) {
    if (rxLen_ == 0 && b != 0x7E) return;    // attendre un début de trame
    rx_[rxLen_++] = b;
    if (rxLen_ < 10) return;
    rxLen_ = 0;
    uint16_t sum = (rx_[7] << 8) | rx_[8];
    if (rx_[9] == 0xEF && sum == checksum(rx_)) onReply(rx_[3], (rx_[5] << 8) | rx_[6]);
  }

  void onReply(uint8_t code, uint16_t param) {
    uint32_t now = millis();
    lastReply_ = now;
    switch (code) {
      case 0x3F:                             // supports présents (bit 1 = carte SD)
        if (param & 0x02) {
          if (!ready_) {
            Serial.printf("[VOIX] DFPlayer prêt, volume %d/30\n", volume_);
            badFile_ = false;                // peut-être une autre carte SD
          }
          ready_ = true;
          // Reçu pendant une lecture : le module vient de redémarrer, elle est perdue
          if (playing_ && now - playStart_ > 800) finish(now);
        } else if (ready_) fail("carte SD absente");
        break;
      case 0x42:                             // état ; 8 = aucun support
        if (ready_ && (param & 0xFF) == 8) fail("carte SD absente");
        break;
      case 0x3B: if (ready_) fail("carte SD retirée"); break;
      case 0x3D:                             // fin du fichier (parfois envoyé deux fois)
        if (playing_ && now - playStart_ > 800) finish(now);
        break;
      case 0x40:                             // erreur, ex. fichier introuvable
        if (playing_) unreadable(now);
        break;
    }
  }
};
