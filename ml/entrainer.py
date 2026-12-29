"""Mesure le modèle sur des personnes jamais vues, puis entraîne le modèle final.

  python3 entrainer.py --weda DOSSIER/dataset --hifd DOSSIER

Résultats : resultats.md, modele.pt, puis lancer exporter.py et verifier.py.
"""
import argparse, os
import numpy as np, torch
from concurrent.futures import ProcessPoolExecutor
from donnees import *
from modele import entrainer, predire

ICI = os.path.dirname(os.path.abspath(__file__))
SEUIL = 0.5
torch.set_num_threads(1)


def regles(w):
    """detectFall() de motion.h (sans modèle), pour comparer."""
    n = np.linalg.norm(w[:, :3], axis=1)
    serie = longue = 0
    for v in n[25:50]:
        serie = serie + 1 if v < .6 else 0
        longue = max(longue, serie)
    calme = np.abs(n[-20:] - 1).mean() < .25
    a, b = w[:25, :3].mean(0), w[-20:, :3].mean(0)
    cos = a @ b / max(np.linalg.norm(a) * np.linalg.norm(b), 1e-6)
    tourne = np.degrees(np.arccos(np.clip(cos, -1, 1))) >= 45
    return .2 + .3 * (longue >= 4) + .3 * calme + .2 * tourne


def un_pli(args):
    recs, test = args
    m = entrainer(*exemples([r for r in recs if r["personne"] not in test]))
    return {r["nom"]: float(predire(m, fenetres(r)).max(initial=0))
            for r in recs if r["personne"] in test}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--weda", required=True)
    ap.add_argument("--hifd")
    ap.add_argument("--mesures", default=f"{ICI}/mesures")
    a = ap.parse_args()
    recs = lire_weda(a.weda) + (lire_hifd(a.hifd) if a.hifd else []) + lire_mesures(a.mesures)

    # Validation par personne : 7 groupes, chaque groupe est noté par un modèle
    # qui n'a vu AUCUN enregistrement de ces personnes.
    P = np.random.default_rng(0).permutation(sorted({r["personne"] for r in recs}))
    with ProcessPoolExecutor(4) as ex:
        futur = ex.submit(entrainer, *exemples(recs))          # modèle final : tout le monde
        ml = {}
        for d in ex.map(un_pli, [(recs, set(P[i::7])) for i in range(7)]):
            ml.update(d)
        torch.save(futur.result().state_dict(), f"{ICI}/modele.pt")
    rg = {r["nom"]: max(map(regles, fenetres(r)), default=0) for r in recs}

    lignes = [f"# Résultats (personnes jamais vues, seuil {SEUIL})", "",
              "Un enregistrement est « détecté » si au moins un choc y est classé chute.", "",
              "| Enregistrements | Nombre | Règles | Modèle |", "|---|---|---|---|"]

    def ligne(titre, sel):
        sel = [r for r in recs if sel(r)]
        if sel:
            f = lambda s, t: sum(s[r["nom"]] >= t for r in sel)
            k, l, n = f(rg, .699), f(ml, SEUIL), len(sel)
            lignes.append(f"| {titre} | {n} | {k} ({100*k/n:.0f} %) | {l} ({100*l/n:.0f} %) |")

    agee = lambda r: r["source"] == "WEDA" and int(r["personne"][1:]) > 20
    ligne("**Chutes détectées** (plus = mieux)", lambda r: r["chute"])
    ligne("**Fausses alertes** (moins = mieux)", lambda r: not r["chute"])
    ligne("Fausses alertes, 77 à 95 ans", lambda r: agee(r) and not r["chute"])
    for s in ("WEDA", "HIFD", "MESURES"):
        ligne(f"Chutes, {s}", lambda r: r["chute"] and r["source"] == s)
        ligne(f"Fausses alertes, {s}", lambda r: not r["chute"] and r["source"] == s)
    lignes += ["", "## Fausses alertes par geste", "", "| Geste | Nombre | Règles | Modèle |", "|---|---|---|---|"]
    for s, g in sorted({(r["source"], r["geste"]) for r in recs if not r["chute"]}):
        ligne(f"{s} {g}", lambda r: r["source"] == s and r["geste"] == g and not r["chute"])
    open(f"{ICI}/resultats.md", "w").write("\n".join(lignes) + "\n")
    print("\n".join(lignes))


if __name__ == "__main__":
    main()
