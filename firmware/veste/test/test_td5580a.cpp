/*
 * Test du haut-parleur avec la bibliothèque TD5580A (lib/TD5580A, GPL-3.0,
 * https://github.com/keith721/TD5580A, commit 89426be). Sans Wi-Fi ni broker.
 *   pio run -e test_td5580a -t upload -t monitor
 *
 * Joue MP3/0001.mp3 une fois. Entrée = rejouer, + / - = volume.
 * La bibliothèque attend 1 s après chaque commande : la veste l'appelle dans une tâche à part (voice.h).
 */
#include <Arduino.h>
#include <TD5580A.h>

const int PIN_DF_RX = 3;    // <- TX du DFPlayer
const int PIN_DF_TX = 10;   // -> RX du DFPlayer, à travers 1 kΩ

TD5580A dfp;
int volume = 8;             // 0 à 30 ; le haut-parleur ne supporte que 0,2 W

void play() {
  Serial.printf("\n[TEST] Lecture de MP3/0001.mp3, volume %d/30\n", volume);
  dfp.setVol(volume);
  dfp.setFolder(1);         // commande 0x12 : joue le fichier 0001 du dossier MP3
  while (Serial1.available()) Serial1.read();   // la bibliothèque déborde si elle lit des parasites
  switch (dfp.qStatus()) {
    case 0x0B: Serial.println("[TEST] OK : le module joue. Rien entendu ? Haut-parleur ou fils SPK_1 / SPK_2."); break;
    case 0x0A: Serial.println("[TEST] ECHEC : le module répond mais ne joue pas. Vérifier MP3/0001.mp3 sur la carte SD."); break;
    default:   Serial.println("[TEST] Pas de réponse. Son entendu : le haut-parleur marche, seul le retour TX du DFPlayer manque.\n"
                            "       Pas de son : vérifier 5V, GND, carte SD, et broche 10 -> 1 kΩ -> RX du DFPlayer."); break;
  }
}

void setup() {
  Serial.begin(115200);
  Serial1.begin(9600, SERIAL_8N1, PIN_DF_RX, PIN_DF_TX);
  delay(3000);              // démarrage du module : 3 s au plus
  Serial.println("\n=== Test du haut-parleur (bibliothèque TD5580A) ===");
  dfp.begin(Serial1);
  dfp.showDebug(true);      // affiche les octets envoyés et reçus
  dfp.reset();
  delay(3000);
  dfp.setSource(2);         // carte SD
  play();
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') play();
    if (c == '+' || c == '-') {
      volume = constrain(volume + (c == '+' ? 1 : -1), 0, 30);
      Serial.printf("[TEST] Volume %d/30 à la prochaine lecture\n", volume);
    }
  }
}
