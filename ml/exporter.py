"""modele.pt -> firmware/montre/include/fall_model.h (C++ pur, aucune bibliothèque)."""
import os, torch
from modele import Reseau

ICI = os.path.dirname(os.path.abspath(__file__))
SORTIE = f"{ICI}/../firmware/montre/include/fall_model.h"

TETE = r'''/*
 * TinyML : probabilité de chute calculée SUR l'ESP32, sans bibliothèque.
 * FICHIER GÉNÉRÉ par ml/exporter.py : ne pas modifier les nombres à la main.
 *
 *   float p = fallProbability(window);   // 100 échantillons, choc au centre
 *   bool  chute = p >= FALL_MODEL_MIN;
 *
 * Petit réseau de neurones (CNN 1D, @N@ nombres) entraîné sur les chutes et les
 * gestes de 46 personnes (jeux publics WEDA-FALL et HIFD, voir ml/README.md) :
 *   1. 6 courbes de 2 s, indépendantes du sens de montage du capteur
 *   2. 3 convolutions : chacune cherche des petites formes dans les courbes
 *   3. moyenne + maximum de chaque forme, puis 2 couches qui décident
 */
#pragma once
#include <math.h>
#include "motion.h"

const float FALL_MODEL_MIN = 0.5f;   // à partir de cette probabilité : chute
static_assert(WIN == 100 && HZ == 50, "modele entraine pour 2 s a 50 Hz");

namespace fallnet {
'''
CORPS = r'''
inline float clip(float v, float m) { return v > m ? m : (v < -m ? -m : v); }

// Étape 1 : les 6 courbes (mêmes calculs que courbes() dans ml/modele.py)
inline void curves(const Sample* w, float* out) {
  auto acc = [&](int i, float a[3]) {              // ±4 g : limite des données d'entraînement
    a[0] = clip(w[i].ax, 4); a[1] = clip(w[i].ay, 4); a[2] = clip(w[i].az, 4);
  };
  float a[3], prev[3], up[3] = {0, 0, 0}, lp[3];
  for (int i = 0; i < 25; i++) { acc(i, a); for (int k = 0; k < 3; k++) up[k] += a[k] / 25; }
  float len = fmaxf(norm3(up[0], up[1], up[2]), 1e-3f);
  for (int k = 0; k < 3; k++) lp[k] = up[k] /= len;       // direction de la gravité avant le choc

  for (int i = 0; i < WIN; i++) {
    acc(i, a);
    float n = norm3(a[0], a[1], a[2]);
    float v = a[0] * up[0] + a[1] * up[1] + a[2] * up[2];
    for (int k = 0; k < 3; k++) lp[k] += 0.1f * (a[k] - lp[k]);
    float c = (lp[0] * up[0] + lp[1] * up[1] + lp[2] * up[2]) / fmaxf(norm3(lp[0], lp[1], lp[2]), 1e-3f);
    out[0 * WIN + i] = n - 1;                                                          // force totale
    out[1 * WIN + i] = norm3(clip(w[i].gx, 500), clip(w[i].gy, 500), clip(w[i].gz, 500)) / 250;  // rotation
    out[2 * WIN + i] = v - 1;                                                          // vertical
    out[3 * WIN + i] = sqrtf(fmaxf(n * n - v * v, 0));                                 // horizontal
    out[4 * WIN + i] = 1 - c;                                                          // poignet tourné
    out[5 * WIN + i] = i ? norm3(a[0] - prev[0], a[1] - prev[1], a[2] - prev[2]) : 0;  // secousse
    for (int k = 0; k < 3; k++) prev[k] = a[k];
  }
}

// Étape 2 : convolution 1D, un point sur deux, négatifs mis à zéro (ReLU)
inline void conv(const float* in, int ci, int n, const float* W, const float* b, int k, float* out, int co) {
  int m = (n + 1) / 2;
  for (int o = 0; o < co; o++)
    for (int t = 0; t < m; t++) {
      float s = b[o];
      for (int c = 0; c < ci; c++)
        for (int j = 0; j < k; j++) {
          int p = 2 * t + j - k / 2;
          if (p >= 0 && p < n) s += W[(o * ci + c) * k + j] * in[c * n + p];
        }
      out[o * m + t] = s > 0 ? s : 0;
    }
}
}  // namespace fallnet

// static : 6,3 ko de mémoire fixe au lieu de remplir la pile (8 ko) de l'ESP32.
// À appeler depuis une seule tâche.
inline float fallProbability(const Sample* w) {
  using namespace fallnet;
  static float x[6 * 100], h1[12 * 50], h2[16 * 25], h3[24 * 13 > 0 ? 24 * 13 : 1];
  curves(w, x);
  conv(x, 6, 100, C1W, C1B, 7, h1, 12);
  conv(h1, 12, 50, C2W, C2B, 5, h2, 16);
  conv(h2, 16, 25, C3W, C3B, 5, h3, 24);

  float f[48];                                     // étape 3 : moyenne et maximum
  for (int c = 0; c < 24; c++) {
    float sum = 0, mx = 0;
    for (int t = 0; t < 13; t++) { float v = h3[c * 13 + t]; sum += v; if (v > mx) mx = v; }
    f[c] = sum / 13; f[24 + c] = mx;
  }
  float z = F2B[0];
  for (int o = 0; o < 16; o++) {
    float s = F1B[o];
    for (int i = 0; i < 48; i++) s += F1W[o * 48 + i] * f[i];
    if (s > 0) z += F2W[o] * s;
  }
  return 1 / (1 + expf(-z));                       // 0..1
}
'''.replace("h3[24 * 13 > 0 ? 24 * 13 : 1]", "h3[24 * 13]").replace("6,3 ko", "7,5 ko")

m = Reseau()
m.load_state_dict(torch.load(f"{ICI}/modele.pt"))
nb = sum(p.numel() for p in m.parameters())
with open(SORTIE, "w") as f:
    f.write(TETE.replace("@N@", str(nb)))
    for nom, couche in (("C1", m.c1), ("C2", m.c2), ("C3", m.c3), ("F1", m.f1), ("F2", m.f2)):
        for suf, p in (("W", couche.weight), ("B", couche.bias)):
            v = [f"{x:.6g}" for x in p.detach().flatten().tolist()]
            v = [x + ("" if "." in x or "e" in x else ".") + "f" for x in v]
            f.write(f"static const float {nom}{suf}[{len(v)}] = {{\n")
            for i in range(0, len(v), 12):
                f.write("  " + ", ".join(v[i:i + 12]) + ",\n")
            f.write("};\n")
    f.write(CORPS)
print(f"{nb} nombres = {nb * 4 / 1024:.1f} ko -> {os.path.normpath(SORTIE)}")
