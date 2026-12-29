# Nœud 1 : la montre

ESP32 porté au poignet. Mesure, affiche, détecte la chute et **décide seule** ensuite si la personne va bien.

| Fichier | Rôle |
|---|---|
| `include/fall_model.h` | **Modèle TinyML : ce choc est-il une chute ?** (généré, voir `../../ml/README.md`) |
| `include/fall_examples.h` | Deux vrais enregistrements pour la démo : une chute, un coup sur la table |
| `include/motion.h` | Compteur de pas, OK / pas OK, lever du poignet, et les anciennes règles de chute. **Tous les seuils sont dans `Tuning`** |
| `include/screen.h` | Les écrans OLED |
| `include/pulse.h` | Pouls et SpO2 (MAX30100) |
| `src/main.cpp` | Relie tout : capteur, états, MQTT |
| `test/` | Tests des règles et du modèle sur PC, sans carte |

## Câblage

| Composant | ESP32 |
|---|---|
| MPU6050, MAX30100, OLED : SDA | GPIO 21 |
| MPU6050, MAX30100, OLED : SCL | GPIO 22 |
| VCC / GND des trois modules | 3V3 / GND |
| Bouton | GPIO 4 ↔ GND (pas de résistance) |

Adresses I2C attendues : `0x68` (MPU6050), `0x57` (MAX30100), `0x3C` (OLED). Commande `i` = scanner.
Si `0x57` manque ou si tout le bus tombe quand le MAX30100 est branché : certains modules tirent le bus à 1,8 V.
Si le message dit « peut-être un MAX30102 » : la bibliothèque ne le gère pas.

## Bouton

Il ne fait que changer d'écran : heure (avec pouls et pas) → pouls → pas (avec objectif) → oxygène. Pendant une alerte il n'a aucun effet.
L'heure vient d'Internet (NTP) ou du bouton **Set time** du dashboard.

## L'écran s'éteint tout seul

Après 15 s. Il se rallume avec le bouton (le premier appui ne change pas d'écran), en levant le poignet, ou dès qu'il y a une alerte ou un message.
Le lever du poignet suppose le MPU6050 monté **à plat sous l'écran**. `{"screen_s":0}` le garde toujours allumé.

## Après une chute

| Mesures du MPU6050 | Décision |
|---|---|
| 5 pas réguliers | **OK** : alerte annulée |
| Immobile 10 s | **Pas OK** : alarme |
| Bouge mais ne marche pas, 30 s après la chute | **Pas OK** : alarme |

Un bras qui bouge ne suffit pas à annuler : on peut appeler à l'aide allongé. Une alarme confirmée ne s'arrête que depuis le dashboard.

**Limites**
- Se relever puis rester debout sans marcher déclenche l'alarme.
- Secouer le bras au sol **au rythme d'une marche** peut être pris pour des pas et annuler l'alerte.
- Les seuils sont des valeurs de départ, jamais essayées sur un vrai poignet. À régler avec des chutes sur matelas, applaudir, taper sur une table, s'asseoir vite.

## Régler sans recompiler

```bash
mosquitto_pub -h <IP_BROKER> -p 1884 -t p13/node1/cmd -m '{"impact_g":3,"immobile_s":10,"getup_s":30,"getup_steps":5,"steps_goal":5000,"screen_s":15}'
```
Les valeurs sont gardées en flash. On peut aussi taper le JSON dans le moniteur série.

## Moniteur série (115200)

| Touche | Effet |
|---|---|
| `f` | rejouer une **vraie** chute enregistrée, puis rester au sol |
| `t` | rejouer un **vrai** coup sur la table : la montre doit l'ignorer |
| `w` | simuler la marche (après `f` : se relever) |
| `n` | fin de simulation |
| `b` | bouton |
| `m` | mode collect ⇄ run (CSV `ax,ay,az,gx,gy,gz` à 50 Hz) |
| `s` / `i` | état / scanner I2C |

Essai : `f`, attendre 10 s → `CONFIRMED`. Ou `f`, puis `w` → `CANCELLED`.

## Avant de flasher

Wi-Fi et broker : ceux du PC qui flashe, sauf si `montre_veste/.env` en impose d'autres. Environnements : `az-delivery-devkit-v4` (vraie carte), `wokwi` (simulation, sans MAX30100 : il n'existe pas dans Wokwi), `regles` (vraie carte, sans le modèle, pour comparer).

## TinyML

`runDetector()` dans `main.cpp` est le seul endroit qui dit « chute » ou « pas chute ». Par défaut il appelle le modèle (chute si la probabilité ≥ 0,5). Avec l'environnement `regles`, il appelle les règles écrites à la main.
Le moniteur série affiche la probabilité et le temps de calcul à chaque choc. Résultats, limites et entraînement avec vos propres gestes : `../../ml/README.md`.

## Autres limites

- PubSubClient publie en QoS 0. Les events sont gardés (6 au plus) et renvoyés à la reconnexion.
- Sans broker, chaque essai de connexion (toutes les 10 s) bloque la montre jusqu'à environ 1 s : une chute à cet instant peut être manquée.
- Pouls et SpO2 : indicatifs, pas médicaux, et peu fiables au poignet en mouvement.
