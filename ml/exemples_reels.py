"""Écrit firmware/montre/include/fall_examples.h : une vraie chute et un vrai
coup sur la table (WEDA-FALL), à rejouer sur la montre pour les démonstrations.

  python3 exemples_reels.py --weda DOSSIER/dataset
"""
import argparse, os
import numpy as np, torch
from donnees import *
from modele import Reseau, predire

ICI = os.path.dirname(os.path.abspath(__file__))
SORTIE = f"{ICI}/../firmware/montre/include/fall_examples.h"
CHOIX = (("EXAMPLE_FALL", "F01", "une vraie chute en avant (glissade en marchant)"),
         ("EXAMPLE_TABLE", "D09", "un vrai coup de main sur la table"))

ap = argparse.ArgumentParser(); ap.add_argument("--weda", required=True)
recs = lire_weda(ap.parse_args().weda)
m = Reseau(); m.load_state_dict(torch.load(f"{ICI}/modele.pt")); m.eval()

with open(SORTIE, "w") as f:
    f.write("""/*
 * Deux enregistrements RÉELS de 2 s à 50 Hz, pour les démonstrations.
 * FICHIER GÉNÉRÉ par ml/exemples_reels.py.
 * Source : WEDA-FALL, J. Marques et P. Moreno, Sensors 2023 (licence ODC-By).
 * Valeurs brutes comme dans le MPU6050 : accel / 4096 = g, gyro / 65.5 = °/s.
 * Le choc (> 2,5 g) arrive à l'échantillon 50.
 */
#pragma once
#include <stdint.h>
#include "motion.h"

""")
    for nom, geste, texte in CHOIX:
        # exemple typique : probabilité médiane parmi les fenêtres sans choc avant le centre
        cand = []
        for r in recs:
            if r["geste"] == geste:
                w = fenetres(r)[:1]
                if len(w) and (np.linalg.norm(w[0][:50, :3], axis=1) < 2.4).all():
                    cand.append((float(predire(m, w)[0]), r["nom"], w[0]))
        cand.sort(key=lambda c: c[0])
        p, src, w = cand[len(cand) // 2]
        v = np.c_[np.clip(w[:, :3], -4, 4) * 4096, np.clip(w[:, 3:], -500, 500) * 65.5].round().astype(int)
        f.write(f"// {texte} ({src})\nstatic const int16_t {nom}[WIN][6] = {{\n")
        f.writelines("  {" + ", ".join(map(str, l)) + "},\n" for l in v)
        f.write("};\n\n")
        print(nom, src, f"probabilité {p:.3f}")
    f.write("""inline Sample exampleSample(const int16_t e[WIN][6], int i) {
  const int16_t* v = e[i];
  return {v[0] / 4096.0f, v[1] / 4096.0f, v[2] / 4096.0f, v[3] / 65.5f, v[4] / 65.5f, v[5] / 65.5f};
}
""")
