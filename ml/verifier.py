"""Le C++ de fall_model.h donne-t-il les mêmes réponses que Python ? (il faut g++)

  python3 verifier.py --weda DOSSIER/dataset --hifd DOSSIER
"""
import argparse, os, subprocess, tempfile
import numpy as np, torch
from donnees import *
from modele import Reseau, predire

ICI = os.path.dirname(os.path.abspath(__file__))
CPP = r'''
#include <stdio.h>
#include <chrono>
#include "fall_model.h"
int main() {
  Sample w[WIN];
  while (fread(w, sizeof(w), 1, stdin) == 1) { float p = fallProbability(w); fwrite(&p, 4, 1, stdout); }
}'''

ap = argparse.ArgumentParser()
ap.add_argument("--weda"); ap.add_argument("--hifd"); ap.add_argument("--mesures", default=f"{ICI}/mesures")
a = ap.parse_args()
recs = (lire_weda(a.weda) if a.weda else []) + (lire_hifd(a.hifd) if a.hifd else []) + lire_mesures(a.mesures)
W = [fenetres(r) for r in recs]

# + la chute simulée par la commande « f » du firmware (deux positions de départ)
def simulee(apres):
    w = np.zeros((100, 6)); w[:, 2] = 1
    w[35:50, 2] = .2; w[50:53, 2] = 4; w[50:53, 3] = 300
    w[53:, :3] = apres
    return w
sim = np.array([simulee([1, 0, 0])])
W = np.concatenate(W + [sim]).astype(np.float32)

m = Reseau(); m.load_state_dict(torch.load(f"{ICI}/modele.pt"))
py = predire(m.eval(), W)
with tempfile.TemporaryDirectory() as d:
    open(f"{d}/v.cpp", "w").write(CPP)
    subprocess.run(["g++", "-std=c++17", "-Wall", "-Wextra", "-O2", f"-I{ICI}/../firmware/montre/include",
                    f"{d}/v.cpp", "-o", f"{d}/v"], check=True)
    cpp = np.frombuffer(subprocess.run([f"{d}/v"], input=W.tobytes(), stdout=subprocess.PIPE, check=True).stdout, np.float32)
ecart = np.abs(py - cpp).max()
print(f"{len(W)} fenêtres, plus grand écart Python / C++ : {ecart:.6f}")
print(f"Décisions différentes : {((py >= .5) != (cpp >= .5)).sum()}")
print(f"Commande « f » du firmware : probabilité {cpp[-1]:.2f}")
assert len(cpp) == len(W) and ecart < 1e-3
