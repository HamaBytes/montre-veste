/*
 * Tout ce qui se calcule à partir du MPU6050 porté AU POIGNET :
 *   1. detectFall()   : ce choc ressemble-t-il à une chute ?
 *   2. StepCounter    : compter les pas
 *   3. AfterFall      : après la chute, la personne va-t-elle bien ?
 *   4. WristRaise     : la personne lève-t-elle le poignet pour lire l'heure ?
 *
 * Aucun appel Arduino ici : le temps est reçu en paramètre (ms), donc ces
 * règles se testent sur PC, sans carte.
 *
 * Toutes les valeurs de "Tuning" sont des valeurs de DÉPART. Elles doivent
 * être réglées avec de vrais essais (chutes sur matelas, applaudir, taper
 * sur une table, s'asseoir vite).
 */
#pragma once
#include <math.h>
#include <stdint.h>

const int HZ   = 50;       // échantillons par seconde
const int WIN  = 2 * HZ;   // fenêtre analysée : 2 s, impact au centre
const int HALF = WIN / 2;

struct Sample { float ax, ay, az, gx, gy, gz; };  // g et °/s

struct Tuning {
  // --- 1. Détection de la chute ---
  float impactG       = 2.5f;   // pic (g) qui lance l'analyse
  float freefallG     = 0.6f;   // |a| sous ce seuil = chute libre...
  int   freefallN     = 4;      // ...pendant au moins 4 échantillons (80 ms)
  float turnDeg       = 45.0f;  // le poignet a changé d'orientation
  float quietG        = 0.25f;  // écart moyen à 1 g après le choc : bras calme
  float scoreMin      = 0.7f;   // score à partir duquel on déclare SUSPECT

  // --- 3. Après la chute ---
  int      getupSteps  = 5;     // autant de pas réguliers = la personne s'est relevée
  uint32_t immobileMs  = 10000; // immobile aussi longtemps = pas OK
  uint32_t noGetupMs   = 30000; // bouge mais ne marche pas = pas OK
  float    stillG      = 0.15f; // immobile si | |a| - 1 g | < 0,15 g ...
  float    stillDps    = 25.0f; // ... et rotation < 25 °/s
};

inline float norm3(float x, float y, float z) { return sqrtf(x * x + y * y + z * z); }
inline float accNorm(const Sample& s) { return norm3(s.ax, s.ay, s.az); }

// Moyenne de l'accélération sur [from, to[ ≈ direction de la gravité
inline void meanAcc(const Sample* w, int from, int to, float out[3]) {
  out[0] = out[1] = out[2] = 0;
  for (int i = from; i < to; i++) { out[0] += w[i].ax; out[1] += w[i].ay; out[2] += w[i].az; }
  for (int k = 0; k < 3; k++) out[k] /= (to - from);
}

// Angle (°) entre deux vecteurs
inline float angleDeg(const float a[3], const float b[3]) {
  float na = norm3(a[0], a[1], a[2]), nb = norm3(b[0], b[1], b[2]);
  if (na < 1e-3f || nb < 1e-3f) return 0;
  float c = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (na * nb);
  if (c > 1) c = 1;
  if (c < -1) c = -1;
  return acosf(c) * 180.0f / 3.14159265f;
}

// Rotation du poignet entre le début et la fin de la fenêtre
inline float wristTurnDeg(const Sample* w, int n) {
  float before[3], after[3];
  meanAcc(w, 0, HZ / 2, before);          // de -1 s à -0,5 s
  meanAcc(w, n - HZ * 2 / 5, n, after);   // les 0,4 dernières secondes
  return angleDeg(before, after);
}

// ============================ 1. Chute ou pas ? ============================

struct FallCheck { bool isFall; float score; bool freefall; float turnDeg; bool quiet; };

// Au poignet, l'orientation seule ne prouve rien (on bouge le bras tout le
// temps). On additionne des indices :
//   impact 0,2 + chute libre 0,3 + bras calme ensuite 0,3 + poignet tourné 0,2
// Exemples : applaudir = 0,5 (non) ; chute sans chute libre nette = 0,7 (oui).
inline FallCheck detectFall(const Sample* w, int n, const Tuning& t) {
  FallCheck r;
  int run = 0, longest = 0;                       // chute libre dans la 1/2 s avant l'impact
  for (int i = n / 2 - HZ / 2; i < n / 2; i++) {
    run = accNorm(w[i]) < t.freefallG ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  r.freefall = longest >= t.freefallN;

  float dev = 0;                                  // agitation des 0,4 dernières secondes
  int m = HZ * 2 / 5;
  for (int i = n - m; i < n; i++) dev += fabsf(accNorm(w[i]) - 1.0f);
  r.quiet = dev / m < t.quietG;

  r.turnDeg = wristTurnDeg(w, n);
  r.score = 0.2f + (r.freefall ? 0.3f : 0) + (r.quiet ? 0.3f : 0) + (r.turnDeg >= t.turnDeg ? 0.2f : 0);
  r.isFall = r.score >= t.scoreMin - 0.001f;      // marge : les float ne tombent pas juste
  return r;
}

// ============================ 2. Compteur de pas ===========================

// Un pas = une bosse de |a|. Pour ignorer les gestes isolés, on ne compte
// qu'à partir de 4 bosses RÉGULIÈRES (comme une marche), puis on rattrape.
class StepCounter {
 public:
  uint32_t total = 0;   // pas du jour
  int      run   = 0;   // bosses régulières d'affilée

  // Renvoie true si le total a changé.
  bool add(const Sample& s, uint32_t now) {
    float a = accNorm(s);
    fast_ += 0.25f * (a - fast_);                 // enlève les vibrations
    slow_ += 0.02f * (a - slow_);                 // niveau moyen (~1 g)
    float bump = fast_ - slow_;

    if (run && now - last_ > MAX_MS) run = 0;     // arrêt de la marche
    if (bump < LOW_G) armed_ = true;              // il faut redescendre avant une nouvelle bosse
    if (!armed_ || bump < HIGH_G) return false;
    armed_ = false;

    uint32_t dt = now - last_;
    if (dt < MIN_MS) return false;                // trop rapide pour un pas
    bool regular = run < 2 || fabsf((float)dt - (float)lastDt_) < 0.35f * lastDt_;
    last_ = now;
    lastDt_ = dt;
    run = regular ? run + 1 : 1;
    if (run < 4) return false;
    total += run == 4 ? 4 : 1;
    return true;
  }

  void restartRun() { run = 0; }

 private:
  static constexpr float    HIGH_G = 0.10f, LOW_G = 0.02f;
  static constexpr uint32_t MIN_MS = 280, MAX_MS = 1300;
  float    fast_ = 1, slow_ = 1;
  bool     armed_ = true;
  uint32_t last_ = 0, lastDt_ = 0;
};

// ====================== 3. Après la chute : OK ou pas ? ====================

enum Verdict {
  WAITING,     // on observe encore
  GOT_UP,      // OK : marche régulière -> alerte annulée
  IMMOBILE,    // pas OK : ne bouge plus
  NO_GETUP,    // pas OK : bouge, mais ne s'est pas relevé à temps
};

// Un bras qui bouge ne prouve PAS que la personne est debout : on peut
// appeler à l'aide allongé. Seule une marche régulière annule l'alerte.
class AfterFall {
 public:
  void start(uint32_t now) { since_ = now; stillSince_ = now; }

  Verdict update(const Sample& s, int stepRun, uint32_t now, const Tuning& t) {
    bool still = fabsf(accNorm(s) - 1.0f) < t.stillG && norm3(s.gx, s.gy, s.gz) < t.stillDps;
    if (!still) stillSince_ = now;

    if (stepRun >= t.getupSteps)            return GOT_UP;
    if (now - stillSince_ >= t.immobileMs)  return IMMOBILE;
    if (now - since_ >= t.noGetupMs)        return NO_GETUP;
    return WAITING;
  }

  uint32_t stillMs(uint32_t now) const { return now - stillSince_; }

  // Secondes avant l'alarme si rien ne change (affichées sur l'écran)
  int secondsLeft(uint32_t now, const Tuning& t) const {
    int32_t a = (int32_t)(stillSince_ + t.immobileMs - now);
    int32_t b = (int32_t)(since_ + t.noGetupMs - now);
    int32_t m = a < b ? a : b;
    return m <= 0 ? 0 : (m + 999) / 1000;
  }

 private:
  uint32_t since_ = 0, stillSince_ = 0;
};

// ------------------------------- 4. WristRaise ------------------------------
// Bras le long du corps : la gravité est dans le plan de l'écran (|az| petit).
// Montre sous les yeux : l'écran est à plat (|az| proche de 1 g).
// Suppose le MPU6050 monté À PLAT sous l'écran ; |az| accepte les deux faces.
class WristRaise {
 public:
  // Vrai une seule fois, quand le poignet vient de se lever puis se stabilise
  bool update(const Sample& s, uint32_t now) {
    z_ += 0.2f * (fabsf(s.az) - z_);              // lissage (~0,1 s)
    if (z_ < DOWN_G) { downAt_ = now; wasDown_ = true; }
    if (z_ < UP_G) { flat_ = 0; return false; }
    if (!wasDown_ || now - downAt_ > MOVE_MS) { wasDown_ = false; return false; }
    if (++flat_ < HOLD_N) return false;
    wasDown_ = false;
    return true;
  }

 private:
  static constexpr float DOWN_G = 0.5f;          // au-delà de 60° d'inclinaison
  static constexpr float UP_G   = 0.8f;          // à moins de 37° de l'horizontale
  static const uint32_t MOVE_MS = 1500;          // geste franc, pas une dérive lente
  static const int      HOLD_N  = 10;            // écran tenu à plat 0,2 s
  float    z_ = 1;
  int      flat_ = 0;
  bool     wasDown_ = false;
  uint32_t downAt_ = 0;
};
