# Montre + veste : détection de chute (MIOT)

La montre détecte la chute et juge si la personne va bien, Node-RED commande, la veste donne l'alarme, le dashboard affiche. État au 24/12/2026.

```
montre ──► Mosquitto ──► Node-RED ──► veste (LED + voix)               ALARME : ne dépend de rien d'autre
               │
               ├──────► dashboard Angular (en direct, arrêt de l'alarme)
               │                 ▲ API REST (3100) : historique, chutes
               └──────► serveur ─┼─► MongoDB (27018)
                                 └─► ThingsBoard (déjà installé) : vue technique, alarmes
```

- **Angular** = pour la famille ou le soignant. **ThingsBoard** = pour le technicien.
- Si MongoDB, le serveur ou ThingsBoard s'arrête, l'alarme de la veste marche toujours. Si MongoDB seul s'arrête, les mesures attendent en mémoire (environ 2 h) puis sont enregistrées.

| Dossier | Contenu |
|---|---|
| `.env` | **Wi-Fi et broker, une seule fois pour tout le projet** (privé, modèle : `.env.example`) |
| `firmware/montre/` | Nœud 1 : MPU6050, MAX30100, OLED, bouton, modèle TinyML |
| `firmware/veste/` | Nœud 2, sur ESP32-C3 : LED RGB de la carte + voix et bips (DFPlayer Mini), fichiers MP3 dans `carte_sd/` |
| `nodered/` | Le flow qui relie la montre à la veste |
| `serveur/` | MQTT → MongoDB et ThingsBoard, API REST |
| `mosquitto/`, `docker-compose.yml` | Broker (1884, WebSockets 9001), Node-RED (1881), MongoDB (27018) et serveur (3100) |
| `dashboard/` | Application Angular |
| `ml/` | Entraînement et résultats du modèle de chute |
| `simulateur/` | Fausse montre et fausse veste |

## Démo sans matériel

Docker et Node ≥ 22.22.3. Si Node-RED redémarre en boucle avec `EACCES` : `sudo chown -R 1000:1000 nodered`. Garder `MQTT_HOST='localhost'` dans `.env`. Depuis ce dossier, un terminal par bloc :

```bash
docker compose up -d
cd simulateur && npm ci && npm run veste
```
```bash
cd simulateur && npm run montre
```
```bash
cd dashboard && npm ci && npm start      # http://localhost:4200
```

Dans le terminal de la montre : `f` = chute. Ensuite, au choix :

| Touche | La personne | Résultat |
|---|---|---|
| rien | reste immobile | alarme après 10 s |
| `m` | bouge sans se relever | alarme après 30 s |
| `w` | se relève et marche | annulé, veste au vert |

Le bouton **Stop the fall alarm** du dashboard arrête une alarme.

## Dashboard

| Page | Contenu |
|---|---|
| Live | pouls et niveau d'effort, SpO2, anneau d'objectif de pas, distance et calories (estimées), état de chaque composant |
| History | pouls et SpO2 sur 24 h, pas sur 7 jours, liste des chutes |
| Une chute (cliquer dans History) | courbes d'accélération et de rotation, probabilité du modèle, décision, durée d'immobilité, qui a arrêté l'alarme |
| Alerts | alertes de pouls, oxygène, batterie, chute (dans ce navigateur) |
| Control | message sur la montre, heure, profil de la personne, objectif de pas |

**Fall sound** (en haut) : sirène et notification quand une chute est confirmée. La page doit rester ouverte, et avoir reçu un clic. Les notifications ne marchent que sur `localhost` ou en https.
Avec une fausse montre, MongoDB contient de fausses données. Tout effacer avant les vrais essais : `docker exec watch-mongodb mongosh p13 --eval 'db.dropDatabase()'`, puis `docker restart watch-serveur`.

## ThingsBoard

Une seule fois, ThingsBoard démarré :

```bash
cd serveur && npm ci && npm run thingsboard
cd .. && docker compose up -d
```

Le script demande ton compte ThingsBoard (« tenant », pas « sysadmin »), crée l'appareil **Montre P13**, l'alarme **Chute confirmée** et le dashboard technique, puis écrit le jeton dans `.env`. Il ne modifie rien d'autre dans ThingsBoard. Relancer ensuite le dashboard Angular : le lien **ThingsBoard ↗** apparaît.
Message « LICENSE_REQUIRED » : ThingsBoard 4.4 demande une clé (gratuite) à demander une fois dans sa page d'accueil.

## API REST (lecture seule)

| Adresse | Réponse |
|---|---|
| `GET /api/health` | état de MQTT, MongoDB, ThingsBoard |
| `GET /api/falls?limit=50&before=2026-12-24T10:00:00Z` | chutes : date, impact, probabilité du modèle, issue, durée d'immobilité, arrêt de l'alarme |
| `GET /api/falls/<id>` | une chute avec ses 2 s de mesures (accélération, rotation) |
| `GET /api/history?days=8` | pouls, SpO2 et pas, par quart d'heure (90 jours au plus) |

Dans MongoDB, base `p13` : `falls` (un document par chute, gardé) et `minutes` (un document par minute, effacé après 90 jours).
Voir les données : `docker exec -it watch-mongodb mongosh p13`, puis `db.falls.find()`.

## Avec les vraies cartes

1. Connecter le PC à un Wi-Fi 2,4 GHz. Au moment de compiler, les cartes reçoivent ce Wi-Fi et l'adresse du PC. Pour cela, laisser dans `.env` `WIFI_SSID=''` et `MQTT_HOST='localhost'`. Autre Wi-Fi, ou broker sur un autre PC : remplir ces lignes. Si le PC change de Wi-Fi ou d'adresse (DHCP), reflasher les cartes.
2. `docker compose up -d` (à relancer après chaque changement de `.env`). Relancer aussi le dashboard.
3. Ouvrir `firmware/montre` puis `firmware/veste` dans CLion, compiler et flasher l'environnement `az-delivery-devkit-v4` (montre, ESP32) ou `esp32-c3-devkitm-1` (veste, ESP32-C3).
4. Moniteur série de la montre : `f` rejoue une vraie chute, `t` un coup sur la table, `w` se relever, `n` arrête la simulation.

La compilation s'arrête avec un message si le Wi-Fi du PC ou son mot de passe est illisible. Test du script : `python3 firmware/test_config_env.py`.
Avec le broker de l'équipe : reprendre les lignes en fin de `.env`. Le dashboard a aussi besoin de ses WebSockets (`MQTT_WS_PORT`).
Avec Wokwi : `MQTT_HOST='test.mosquitto.org'`, `MQTT_PORT=1883`, `MQTT_WS_PORT=8080`, `TOPIC_PREFIX='hama7/'` (non testé ; broker public, sans données personnelles).

## Règles de Node-RED

| Situation | Veste |
|---|---|
| Normal, personne relevée ou alarme arrêtée | vert |
| `SUSPECT` | jaune + 3 bips et « levez-vous et marchez » |
| `CONFIRMED` | rouge + 3 bips, « au secours » et SOS, en boucle |
| Montre muette depuis plus de 30 s | jaune, sans son |
| Veste sans broker depuis 1 min (décidé par la veste) | flash bleu + 2 bips courts par minute |
| Pas de son : DFPlayer, carte SD ou fichier (décidé par la veste) | flash violet ; pendant une alarme, la couleur clignote |

Une alarme confirmée ne s'arrête que depuis le dashboard, même si la montre redémarre. L'alarme survit aussi à un redémarrage de Node-RED.

## Topics

| Topic | De → vers | Contenu |
|---|---|---|
| `p13/node1/event` | montre → | `{"event_id":42,"state":"SUSPECT\|CONFIRMED\|CANCELLED","reason":"immobile\|no_getup\|got_up",...}` |
| `p13/node1/status` | montre → (retain, LWT) | `{"online":true,"rssi":-61,"bat":null,"state":"NORMAL","event_id":42,"uptime_s":60,...}` |
| `p13/node1/vitals`, `motion` | montre → | `{"bpm":74,"spo2":98,"finger_detected":true}`, `{"steps":4520,"accel":{...}}` |
| `p13/node1/cmd` | dashboard → montre | réglages `impact_g`, `immobile_s`, `getup_s`, `getup_steps`, `steps_goal`, `screen_s`, `mode` ; `ping`, `alert`, `set_time`, `wake` |
| `p13/app/ack` | dashboard → | `{"event_id":42,"by":"app"}` |
| `p13/node2/cmd` | **Node-RED seul** → veste (retain) | `{"led":"red","voice":"help"}` |
| `p13/node2/status` | veste → (retain, LWT) | `{"online":true,"voice":true}` |
| `p13/alert` | Node-RED → (retain) | `{"state":"CONFIRMED","event_id":42}` |

## Prêt / pas prêt

| Partie | État |
|---|---|
| Chute → veste + dashboard | testé avec montre et veste **simulées**, dans le cloud |
| Programme de la montre (écrans, veille, décision, hors ligne) | testé sur PC avec des mouvements **simulés** et une vraie chute enregistrée |
| Modèle TinyML | 95 % des chutes jouées trouvées, 4 % de fausses alertes sur des personnes jamais vues ; **pas encore essayé sur votre montre** |
| Voix de la veste | testée sur PC avec un **faux** DFPlayer ; le vrai module joue un son sur la carte, le programme complet n'y a pas encore tourné |
| MongoDB, API, dashboard, `docker compose` | testés avec les vrais logiciels et la fausse montre ; veste testée avec MongoDB, serveur et ThingsBoard arrêtés |
| ThingsBoard | testé avec la version 4.3.1.1 ; **pas avec la 4.4.1 de ce PC** (elle demande une clé) |
| Firmwares montre et veste | compilés dans le cloud (cœur 3.3.12) ; pas encore sur ce PC ni sur de vraies cartes |
| Seuils au poignet | valeurs de départ, **à régler avec de vrais essais** |

**Pas fait** : mesure de la batterie (il faut un pont diviseur de deux résistances sur une entrée ADC). Le MAX30100 donne un pouls et une SpO2 indicatifs, pas médicaux.

**À décider** : garder ou non potentiomètre, HC-SR04, TM1637 (pas de code). Avec l'enseignant : MongoDB et ThingsBoard à la place de MySQL et d'une page HTML ; bips du haut-parleur à la place du buzzer demandé par le sujet.

**Matériel** : le LM2596 demande ~4,5 V en entrée, pas une LiPo 3,7 V. Haut-parleur 0,2 W : limiter le volume. Certains modules MAX30100 tirent le bus I2C vers 1,8 V.

**Limites** : l'API n'a pas de mot de passe, tout le réseau local peut la lire. Le broker du `docker-compose` accepte tout le réseau local sans mot de passe. Si `MQTT_USER` est rempli, le mot de passe est lisible dans la page du dashboard. Sans Wi-Fi ou sans broker, la veste ne reçoit pas l'alerte.
