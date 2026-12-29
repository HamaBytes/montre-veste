"""Lecture des enregistrements : tout est converti en g et deg/s, à 50 Hz.

Trois sources :
  WEDA-FALL  25 personnes (dont 11 de 77 à 95 ans), montre Fitbit
  HIFD       21 personnes, capteur au poignet gauche
  mesures/   VOS enregistrements (mode collect de la montre)
"""
import csv, glob, os
import numpy as np

HZ, WIN, HALF = 50, 100, 50      # mêmes valeurs que motion.h
J = 4                            # marge pour décaler le déclenchement (entraînement)
IMPACT_G = 2.5                   # même seuil que Tuning.impactG


def lire_weda(racine):
    spans = {}
    with open(f"{racine}/fall_timestamps.csv", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            spans[r["filename"]] = (float(r["start_time"]) * HZ, float(r["end_time"]) * HZ)
    recs = []
    for fa in sorted(glob.glob(f"{racine}/50Hz/*/U*_accel.csv")):
        if "vertical" in fa:
            continue
        code, nom = fa.split("/")[-2], os.path.basename(fa)[:-len("_accel.csv")]
        a = np.genfromtxt(fa, delimiter=",", skip_header=1)
        g = np.genfromtxt(fa.replace("_accel", "_gyro"), delimiter=",", skip_header=1)
        n = min(len(a), len(g))
        # Les mesures arrivent par paquets : l'horodatage est saccadé mais la
        # cadence est régulière. On utilise le numéro de la mesure, pas l'heure.
        x = np.c_[a[:n, 1:4] / 9.80665, np.degrees(g[:n, 1:4])]   # m/s² et rad/s à l'origine
        chute = code[0] == "F"
        recs.append(dict(x=x, source="WEDA", personne="W" + nom[1:3], geste=code,
                         nom=f"{code}/{nom}", chute=chute,
                         span=spans.get(f"{code}/{nom}") if chute else None))
    return recs


def lire_hifd(racine):
    import scipy.io
    recs = []
    for f in sorted(glob.glob(f"{racine}/subject_*/*/*.mat")):
        m = {k: np.asarray(v).ravel().astype(float)
             for k, v in scipy.io.loadmat(f).items() if k[0] != "_"}
        w, x, y, z = m["w"], m["x"], m["y"], m["z"]
        # La gravité a été retirée de ces fichiers ; on la remet avec le quaternion.
        haut = np.c_[2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]
        a = np.c_[m["ax"], m["ay"], m["az"]] + haut
        suj, geste = f.split("subject_")[1][:2], os.path.basename(f)[:-4]
        recs.append(dict(x=np.c_[a, m["droll"], m["dpitch"], m["dyaw"]], source="HIFD",
                         personne="H" + suj, geste=geste, nom=f"H{suj}/{geste}",
                         chute="/fall/" in f, span=None))
    return recs


def lire_mesures(racine):
    """mesures/<personne>/chute_*.csv et normal_*.csv, lignes ax,ay,az,gx,gy,gz.
    Un fichier chute_* ne doit contenir qu'UNE chute."""
    recs = []
    for f in sorted(glob.glob(f"{racine}/*/*.csv")):
        pers, nom = f.split("/")[-2], os.path.basename(f)
        if not nom.startswith(("chute_", "normal_")):
            print("ignoré (le nom doit commencer par chute_ ou normal_) :", f)
            continue
        x = np.genfromtxt(f, delimiter=",", invalid_raise=False)
        x = x.reshape(-1, x.shape[-1])
        if x.shape[1] != 6:
            print("ignoré (il faut 6 colonnes) :", f)
            continue
        x = x[~np.isnan(x).any(1)]                # en-tête ou ligne coupée
        recs.append(dict(x=x, source="MESURES", personne="M_" + pers, geste=nom.split("_")[0],
                         nom=f"{pers}/{nom}", chute=nom.startswith("chute_"), span=None))
    return recs


def declenchements(x, seuil=IMPACT_G):
    """Comme le firmware : 1er dépassement du seuil, 1 s de capture, puis on recommence."""
    n = np.linalg.norm(x[:, :3], axis=1)
    out, i = [], WIN
    while i < len(x) - HALF:
        if n[i] > seuil:
            out.append(i)
            i += HALF
        else:
            i += 1
    return out


def fenetres(rec, seuil=IMPACT_G):
    return np.array([rec["x"][i - HALF:i + HALF] for i in declenchements(rec["x"], seuil)]
                    ).reshape(-1, WIN, 6)


def exemples(recs):
    """Fenêtres d'entraînement (avec marge J), étiquettes et poids."""
    X, y, src = [], [], []
    for r in recs:
        x = np.pad(r["x"], ((J, J), (0, 0)), "edge")
        T = set()
        for seuil in (2.0, 2.25, 2.5, 2.75, 3.0, 3.5):   # le seuil peut être réglé
            T |= set(declenchements(r["x"], seuil))
        if r["chute"]:
            if r["span"]:
                debut, fin = r["span"]
            else:                                         # sinon : autour du choc le plus fort
                pic = np.linalg.norm(r["x"][:, :3], axis=1).argmax()
                debut, fin = pic - 40, pic + 25
        for i in sorted(T):
            lab = 0
            if r["chute"]:
                if debut - 10 <= i <= fin + 10:
                    lab = 1
                elif i >= debut - 50:
                    continue                              # ambigu : ni chute ni geste normal
            X.append(x[i - HALF:i + HALF + 2 * J])
            y.append(lab)
            src.append(r["nom"])
    y = np.array(y)
    # Chaque enregistrement compte autant (courir déclenche ~11 fois), et les
    # chutes pèsent autant que les gestes normaux.
    _, inv, nb = np.unique(src, return_inverse=True, return_counts=True)
    p = 1.0 / nb[inv]
    for lab in (0, 1):
        p[y == lab] /= p[y == lab].sum()
    return np.array(X, np.float32), y, p * len(y) / 2
