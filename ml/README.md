# Détection de chute par machine learning (TinyML)

Le modèle tourne **sur l'ESP32**. Il remplace seulement la question « ce choc est-il une chute ? ».

```
MPU6050 50 Hz → choc > 2,5 g → fenêtre de 2 s → MODÈLE → SUSPECT → règle « relevé / immobile » → alarme
                (déclencheur)                  (≥ 0,5)            (AfterFall, inchangée)
```

## Résultats

Validation sur des personnes que le modèle n'a **jamais vues** (46 personnes, détail dans `resultats.md`) :

| | Règles actuelles | Modèle |
|---|---|---|
| Chutes détectées | 61 % (275/454) | **95 %** (432/454) |
| Fausses alertes (gestes du quotidien) | 21 % (181/864) | **4 %** (38/864) |
| Fausses alertes chez les 77 à 95 ans | 15 % (23/157) | **1 %** (2/157) |

**À dire honnêtement au professeur :**
- Les chutes sont jouées par des jeunes, sur matelas. Aucune vraie chute de personne âgée.
- Un « geste » du quotidien = un enregistrement de quelques secondes, fait exprès pour piéger (applaudir, taper la table). Ce n'est pas un taux par jour.
- Les règles comparées ont leurs valeurs de départ, non réglées.
- **Changer de capteur coûte cher** : entraîné sur WEDA-FALL seul, le modèle n'a trouvé que 69 à 73 % des chutes de HIFD (2 % de fausses alertes). Notre MPU6050 est encore un autre capteur : vos propres essais sont indispensables avant de citer un chiffre pour **votre** montre.
- Encore difficile : s'effondrer sur une chaise (19 % de fausses alertes), sauter (14 %), taper la table (12 %).

## Comment ça marche

1. **6 courbes** calculées depuis les 6 axes : force totale, rotation, vertical, horizontal, poignet tourné, secousse. Elles ne dépendent pas du sens de montage du MPU6050, ni du poignet gauche ou droit.
2. **3 convolutions** : des filtres glissent sur les courbes et réagissent à des formes (creux de chute libre, pic, calme après). Personne n'a écrit ces formes : l'entraînement les a trouvées.
3. **Moyenne + maximum** de chaque filtre, puis 2 couches → une probabilité entre 0 et 1.

4 237 nombres = 17 ko de flash, environ 7,5 ko de RAM, aucune bibliothèque.

*Pourquoi ±4 g ?* La Fitbit de WEDA-FALL sature à 4 g par axe. On coupe donc nos mesures à 4 g, pour que le modèle voie la même chose qu'à l'entraînement.
*Pourquoi séparer par personne ?* Si la même personne est dans l'entraînement et dans le test, le modèle la reconnaît et le score est gonflé.

## Fichiers

| Fichier | Rôle |
|---|---|
| `../firmware/montre/include/fall_model.h` | le modèle en C++ (généré) |
| `../firmware/montre/include/fall_examples.h` | une vraie chute + un vrai coup sur la table, pour la démo (généré) |
| `donnees.py`, `modele.py` | lecture des données, courbes et réseau |
| `entrainer.py` | mesure + entraînement → `modele.pt`, `resultats.md` |
| `exporter.py`, `verifier.py` | → C++, puis contrôle Python = C++ |
| `enregistrer.py` | enregistrer vos gestes avec la montre |

## Ajouter vos enregistrements (le plus utile maintenant)

Montre branchée en USB, moniteur série fermé, aucune installation :

```bash
python3 enregistrer.py sami chute        # 10 s, UNE chute, sur un matelas épais
python3 enregistrer.py sami normal 30    # applaudir, s'asseoir vite, taper la table, enfiler une veste...
```

Objectif : 4 personnes ou plus, environ 10 chutes et 5 minutes de gestes chacune. Jeunes volontaires seulement, avec quelqu'un à côté.

## Réentraîner (environ 1 minute)

```bash
sudo apt install python3-venv
python3 -m venv .venv && .venv/bin/pip install numpy scipy torch
git clone --depth 1 https://github.com/joaojtmarques/WEDA-FALL.git /tmp/weda
git clone --depth 1 https://github.com/nhoyh/HR_IMU_falldetection_dataset.git /tmp/hifd
.venv/bin/python entrainer.py --weda /tmp/weda/dataset --hifd /tmp/hifd
.venv/bin/python exporter.py
.venv/bin/python verifier.py --weda /tmp/weda/dataset --hifd /tmp/hifd
```
`mesures/` est ajouté automatiquement. Lire la ligne « Chutes, MESURES » de `resultats.md` : c'est **votre** vrai score.

## Sources à citer

- **WEDA-FALL** : J. Marques, P. Moreno, *Online Fall Detection Using Wrist Devices*, Sensors 23(3):1146, 2023. Licence ODC-By.
- **HIFD** : *Cluster-Analysis-Based User-Adaptive Fall Detection…*, IEEE Access, 2020, github.com/nhoyh/HR_IMU_falldetection_dataset. Aucune licence indiquée : convient à un projet d'étude, à vérifier avant tout usage commercial. Pour s'en passer : `entrainer.py` sans `--hifd`.
