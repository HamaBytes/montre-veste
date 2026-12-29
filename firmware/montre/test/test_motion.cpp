// Test des règles de motion.h sur PC, avec des mouvements SIMULÉS :
//   g++ -std=c++17 -Iinclude test/test_motion.cpp -o /tmp/t && /tmp/t
// Cela vérifie la logique, pas les seuils : ceux-ci demandent de vrais essais.
#include <stdio.h>
#include <stdlib.h>
#include <vector>
#include "motion.h"

static int failed = 0;
#define CHECK(name, cond) do { bool ok = (cond); printf("%s %s\n", ok ? "ok  " : "FAIL", name); failed += !ok; } while (0)

static float rnd(float a) { return a * (2.0f * rand() / RAND_MAX - 1); }
static Sample acc(float x, float y, float z, float g = 0) {
  return {x + rnd(.02f), y + rnd(.02f), z + rnd(.02f), g + rnd(2), rnd(2), rnd(2)};
}

// Fenêtre de 2 s : avant, chute libre éventuelle, choc au centre, après
static FallCheck check(int freefall, bool turned, float shakeAfter, const Tuning& t) {
  std::vector<Sample> w;
  for (int i = 0; i < WIN; i++) {
    if (i < HALF - freefall)  w.push_back(acc(0, 0, 1));
    else if (i < HALF)        w.push_back(acc(0, 0, .2f));
    else if (i < HALF + 3)    w.push_back(acc(0, 0, 4));
    else {
      float k = 1 + shakeAfter * sinf(i * 0.9f);
      w.push_back(turned ? acc(k, 0, 0) : acc(0, 0, k));
    }
  }
  return detectFall(w.data(), WIN, t);
}

// Marche : une bosse par pas
static Sample walk(uint32_t ms, float amp = .35f, float stepMs = 550) {
  return acc(0, 0, 1 + amp * sinf(2 * M_PI * ms / stepMs), 40);
}

struct Result { Verdict v; uint32_t at; };
template <class F> static Result after(F signal) {
  Tuning t; StepCounter steps; AfterFall af;
  uint32_t t0 = 100000;
  af.start(t0);
  for (uint32_t ms = 0; ms < 60000; ms += 20) {
    Sample s = signal(ms);
    steps.add(s, t0 + ms);
    Verdict v = af.update(s, steps.run, t0 + ms, t);
    if (v != WAITING) return {v, ms};
  }
  return {WAITING, 0};
}

int main() {
  Tuning t;
  CHECK("chute complete", check(15, true, 0, t).isFall);
  CHECK("chute sans chute libre nette", check(0, true, 0, t).isFall);
  CHECK("applaudir : pas une chute", !check(0, false, 0, t).isFall);
  CHECK("choc puis bras qui s'agite : pas une chute", !check(0, true, .8f, t).isFall);
  CHECK("bras qui descend vite (40 ms) : pas de chute libre", !check(2, false, 0, t).freefall);

  StepCounter c;
  for (uint32_t ms = 0; ms < 55000; ms += 20) c.add(walk(ms), 1000 + ms);
  printf("     100 pas simules -> %u\n", (unsigned)c.total);
  CHECK("compte ~100 pas", c.total >= 97 && c.total <= 102);
  StepCounter r;
  for (uint32_t ms = 0; ms < 60000; ms += 20) r.add(acc(0, 0, 1), 1000 + ms);
  CHECK("au repos : 0 pas", r.total == 0);
  StepCounter g;   // gestes isolés, espacés de 2 s
  for (uint32_t ms = 0; ms < 60000; ms += 20) g.add(acc(0, 0, ms % 2000 < 200 ? 1.6f : 1), 1000 + ms);
  CHECK("gestes isoles : 0 pas", g.total == 0);

  Result a = after([](uint32_t) { return acc(1, 0, 0); });
  CHECK("reste au sol immobile -> IMMOBILE a 10 s", a.v == IMMOBILE && a.at >= 9900 && a.at <= 10100);
  Result b = after([](uint32_t ms) { return ms < 4000 ? acc(1, 0, 0) : walk(ms); });
  printf("     releve : annule a %.1f s\n", b.at / 1000.0);
  CHECK("se releve et marche -> GOT_UP", b.v == GOT_UP && b.at < 9000);
  // Bras qui bouge au sol : gestes irréguliers
  Result m = after([](uint32_t ms) {
    static uint32_t next = 0, start = 0;
    if (ms >= next) { start = ms; next = ms + 700 + rand() % 2500; }
    return ms - start < 250 ? acc(1.5f, .3f, 0, 120) : acc(1, 0, 0);
  });
  CHECK("agite le bras au sol -> NO_GETUP a 30 s", m.v == NO_GETUP && m.at >= 29900);
  // Cas dangereux connu : bras secoué au sol au rythme d'une marche
  Result d = after([](uint32_t ms) { return walk(ms); });
  printf("     LIMITE : bras secoue regulierement au sol = %s\n", d.v == GOT_UP ? "pris pour une marche" : "ignore");

  // Lever le poignet : le bras pend 2 s, tourne en 0,4 s, puis l'écran reste à plat
  auto raises = [](uint32_t turnMs) {
    WristRaise w;
    int n = 0;
    for (uint32_t ms = 0; ms < 8000; ms += 20) {
      float k = ms < 2000 ? 0 : fminf(1, (ms - 2000) / (float)turnMs);
      n += w.update(acc(1 - k, 0, k), 1000 + ms);
    }
    return n;
  };
  CHECK("lever le poignet : ecran allume une fois", raises(400) == 1);
  CHECK("rotation tres lente (6 s) : rien", raises(6000) == 0);
  WristRaise w1, w2;
  int flat = 0, walking = 0;
  for (uint32_t ms = 0; ms < 60000; ms += 20) {
    flat += w1.update(acc(0, 0, 1), 1000 + ms);
    walking += w2.update(acc(1 + .4f * sinf(ms / 90.0f), .2f, .3f * sinf(ms / 180.0f)), 1000 + ms);
  }
  CHECK("pose a plat sur une table : rien", flat == 0);
  CHECK("marche, bras le long du corps : rien", walking == 0);

  printf(failed ? "%d echec(s)\n" : "tout est ok\n", failed);
  return failed != 0;
}
