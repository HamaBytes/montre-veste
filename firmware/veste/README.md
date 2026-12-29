# Projet 13 · Nœud 2 (actionneur)

LED RGB de la carte + voix et bips (DFPlayer Mini). S'abonne à `p13/node2/cmd`, publie `p13/node2/status` (+ LWT). Ne décide rien : il obéit à Node-RED.

## 1. Câblage (vraie carte)

Carte : **ESP32-C3-DevKitM-1** (module ESP32-C3-MINI-1). Le numéro écrit à côté de chaque broche est son GPIO.
Ne rien brancher sur 2, 8, 9 (lues au démarrage), 18, 19 (USB), 20, 21 (RX / TX : moniteur série, et texte de démarrage qui gênerait le DFPlayer).

| Composant | ESP32-C3 | Remarque |
|---|---|---|
| LED RGB | rien à câbler | celle de la carte, sur GPIO 8 (carte officielle ; **à vérifier sur la vôtre**, voir §2) |
| DFPlayer VCC / GND | 5V / GND | masse commune avec l'ESP32 |
| DFPlayer RX | GPIO 10 → **1 kΩ** → RX | la résistance réduit le bruit dans le haut-parleur |
| DFPlayer TX | GPIO 3 | réponses du module : sans ce fil, la veste est muette |
| Haut-parleur 8 Ω | SPK_1 et SPK_2 du DFPlayer | **jamais sur GND** |

Pas de buzzer : les bips et le SOS sortent du haut-parleur. La LED est petite : placer la carte pour qu'elle soit visible à travers la veste.

### LED

| LED | Sens |
|---|---|
| vert / jaune / rouge | normal / chute suspectée / chute confirmée |
| flash bleu toutes les 2 s | pas de broker : aucune alarme ne peut arriver |
| flash violet toutes les 2 s | **pas de son** : DFPlayer, carte SD ou fichier en panne |
| jaune ou rouge **clignotant** | alarme en cours, mais pas de son |

La panne de son est aussi publiée : `p13/node2/status` passe à `{"online":true,"voice":false}`, visible sur le dashboard (« Jacket voice ») et dans ThingsBoard.

**Limite** : le haut-parleur est la seule sortie sonore. S'il est débranché du DFPlayer, le module ne le sait pas : rien ne le signale. Écouter les 2 bips à chaque démarrage.

### Voix

1. Formater une microSD (32 Go au plus) en **FAT32**, y copier le dossier `carte_sd/mp3` : la carte contient alors `mp3/0001.mp3`, `0002.mp3` et `0003.mp3`.

| Fichier | Contenu |
|---|---|
| `0001` | 3 bips + « Chute détectée. Si tout va bien, levez-vous et marchez. » |
| `0002` | 3 bips + appel à l'aide + SOS en morse, pour trouver la personne |
| `0003` | 2 bips courts : au démarrage, puis chaque minute si le broker est perdu depuis 1 min |

2. Pour vos propres voix : mêmes noms, 13 s au plus.
3. **Volume** : `VOICE_VOLUME = 8` sur 30 dans `main.cpp`. Le DFPlayer peut sortir jusqu'à 3 W, le haut-parleur n'en supporte que 0,2 : ne pas monter beaucoup. Avec un haut-parleur de 2 à 3 W, on peut mettre 25.

Débranché en plein message, le DFPlayer est déclaré en panne après 15 s environ.
Commandes du DFPlayer : bibliothèque [TD5580A](https://github.com/keith721/TD5580A) (`lib/TD5580A`, **GPL-3.0** : à citer, et à respecter si le firmware est distribué). Elle attend 1 s par commande : une alarme sonore part 1 à 3 s après la demande.
Voix de synthèse : Piper, modèle `fr-siwis-medium` (données SIWIS, CC-BY 4.0, à citer).

## 2. À vérifier avant de flasher

1. **La LED de la carte** : lancer l'environnement `test_voix`. Elle doit faire rouge, vert, bleu. Rien : changer `PIN_LED` dans `include/led.h`. Rouge et vert inversés : `LED_ORDER = LED_COLOR_ORDER_RGB`.
2. Remplir `montre_veste/.env` : `WIFI_SSID`, `WIFI_PASSWORD`, **`MQTT_HOST` = IP du PC du broker** (`hostname -I` sur ce PC). ESP32 et PC sur le même Wi-Fi (2,4 GHz).
3. Chez le collègue : Mosquitto doit écouter sur `0.0.0.0:1883` avec `allow_anonymous true`, et le pare-feu doit laisser passer 1883.

## 3. Environnements PlatformIO

| Env | Usage | Wi-Fi / broker | Topics |
|---|---|---|---|
| `esp32-c3-devkitm-1` | vraie carte | ton Wi-Fi / Mosquitto du collègue | `p13/node2/...` (contrat) |
| `wokwi` | simulation Wokwi (CLion) | `Wokwi-GUEST` / `test.mosquitto.org` | `hama7/p13/node2/...` (préfixe car broker public) |

Le DFPlayer n'existe pas dans Wokwi : la LED y signale donc une panne de son (flash violet).
Simulation : build l'env `wokwi`, puis lancer Wokwi sur `diagram.json` (le `wokwi.toml` pointe sur `.pio/build/wokwi/`).

La carte a deux USB-C : le moniteur série passe par celui relié à la puce USB-série (CH340). S'il n'affiche rien, prendre l'autre.
Si l'envoi échoue : garder **BOOT** appuyé, appuyer sur **RST**, lâcher **BOOT**, puis renvoyer.

## 4. Tests

**LED et voix, sans Wi-Fi ni `.env`** : `pio run -e test_voix -t upload -t monitor` (dans CLion : environnement `test_voix`). LED rouge, vert, bleu, puis joue `0001.mp3` une fois et dit ce qui manque : câblage, carte SD ou fichier.

**A. Sans broker (moniteur série 115200)**
Au démarrage : rouge → vert → bleu, puis 2 bips courts (auto-test). Puis taper :
`g` vert · `y` jaune · `r` rouge · `o` éteint · `t` auto-test · `1` voix « levez-vous » · `2` voix « au secours » · `0` silence · `3` 2 bips courts · `+` / `-` volume · ou un JSON : `{"led":"red","voice":"help"}`
Hors broker, un flash bleu toutes les 2 s apparaît par-dessus la couleur.

**B. Avec Mosquitto (vraie carte)**, depuis n'importe quel PC du réseau (`IP` = PC du broker) :
```bash
# observer tout le projet
mosquitto_sub -h IP -t 'p13/#' -v
# NORMAL / CANCELLED
mosquitto_pub -h IP -t p13/node2/cmd -q 1 -r -m '{"led":"green","voice":"off"}'
# SUSPECT
mosquitto_pub -h IP -t p13/node2/cmd -q 1 -r -m '{"led":"yellow","voice":"check"}'
# CONFIRMED
mosquitto_pub -h IP -t p13/node2/cmd -q 1 -r -m '{"led":"red","voice":"help"}'
```
**C. Simulation Wokwi** : même chose avec `-h test.mosquitto.org` et `-t hama7/p13/node2/cmd`.

**D. LWT (test T5)** : `mosquitto_sub` ouvert, débrancher l'ESP32 → ~15 s plus tard `p13/node2/status {"online":false}`.
**E. Reconnexion (T6)** : couper le Wi-Fi 1 min → la carte revient seule, la LED reprend l'état grâce au `retain`.

## 5. Ce qu'il faut savoir expliquer

| Notion | Où dans le code |
|---|---|
| Non bloquant (`millis()`, pas de `delay`) | `updateOutputs()` |
| Panne de son visible : LED et `"voice":false` | `updateOutputs()`, `publishStatus()` |
| LED adressable : un seul fil porte les 3 couleurs (jaune = R + un peu de G) | `writeRgb()` |
| LWT : déposé à la connexion, publié **par le broker** si le nœud meurt | `maintainMqtt()` |
| `retain` sur `cmd` : état restauré après reboot/reconnexion | `maintainMqtt()` |
| Alarme gardée hors ligne (couper un CONFIRMED serait dangereux) | `remindLostBroker()`, `voice.h` |
| Client ID unique (sinon deux clients s'éjectent) | `setup()` |

Limite connue : PubSubClient publie en QoS 0 seulement (l'abonnement et le LWT sont bien en QoS 1).
