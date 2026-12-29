// Test du modèle sur PC, avec deux enregistrements RÉELS :
//   g++ -std=c++17 -Iinclude test/test_fall_model.cpp -o /tmp/tm && /tmp/tm
#include <stdio.h>
#include "fall_model.h"
#include "fall_examples.h"

// Rejoue un exemple comme le firmware : buffer circulaire, choc > 2,5 g, 1 s de capture
static float play(const int16_t e[WIN][6]) {
  Sample ring[WIN], w[WIN];
  int head = 0, left = -1;
  for (int i = 0; i < 3 * WIN; i++) {
    // 2 s calmes avant, l'exemple, puis la dernière position tenue immobile
    int k = i < WIN ? 0 : (i < 2 * WIN ? i - WIN : WIN - 1);
    ring[head] = exampleSample(e, k);
    float a = accNorm(ring[head]);
    head = (head + 1) % WIN;
    if (left < 0 && i >= WIN && a > 2.5f) { left = HALF; continue; }
    if (left > 0 && --left == 0) {
      for (int j = 0; j < WIN; j++) w[j] = ring[(head + j) % WIN];
      return fallProbability(w);
    }
  }
  return -1;   // aucun choc vu
}

int main() {
  float fall = play(EXAMPLE_FALL), table = play(EXAMPLE_TABLE);
  bool ok = fall >= FALL_MODEL_MIN && table >= 0 && table < FALL_MODEL_MIN;
  printf("vraie chute : %.3f   coup sur la table : %.3f   -> %s\n", fall, table, ok ? "ok" : "FAIL");
  return !ok;
}
