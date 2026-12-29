"""Le modèle : 6 courbes de 2 s -> petit réseau de neurones (CNN 1D) -> probabilité de chute.

fall_model.h refait EXACTEMENT ces calculs en C++. Si vous changez quelque
chose ici, changez-le aussi dans exporter.py (verifier.py détecte un écart).
"""
import numpy as np, torch, torch.nn as nn
from scipy.signal import lfilter


def courbes(w):
    """w (N,100,6) -> (N,6,100). Aucune courbe ne dépend du sens de montage du
    MPU6050 dans la montre, ni du poignet gauche ou droit."""
    a = np.clip(w[..., :3], -4, 4)                 # la montre Fitbit sature à ±4 g
    g = np.clip(w[..., 3:], -500, 500)             # notre MPU6050 sature à ±500 °/s
    n = np.linalg.norm(a, axis=-1)
    haut = a[:, :25].mean(1)                       # gravité avant le choc (-1 s à -0,5 s)
    haut = haut / np.maximum(np.linalg.norm(haut, axis=1, keepdims=True), 1e-3)
    v = (a * haut[:, None]).sum(-1)                # accélération verticale
    h = np.sqrt(np.maximum(n * n - v * v, 0))      # accélération horizontale
    # gravité filtrée : s += 0,1 * (a - s), départ = haut
    s = lfilter([.1], [1, -.9], a, axis=1, zi=.9 * haut[:, None])[0]
    cos = (s * haut[:, None]).sum(-1) / np.maximum(np.linalg.norm(s, axis=-1), 1e-3)
    d = np.zeros_like(n)                           # secousse entre deux mesures
    d[:, 1:] = np.linalg.norm(a[:, 1:] - a[:, :-1], axis=-1)
    return np.stack([n - 1, np.linalg.norm(g, axis=-1) / 250, v - 1, h, 1 - cos, d],
                    1).astype(np.float32)


class Reseau(nn.Module):
    def __init__(self):
        super().__init__()
        self.c1 = nn.Conv1d(6, 12, 7, stride=2, padding=3)     # 100 -> 50
        self.c2 = nn.Conv1d(12, 16, 5, stride=2, padding=2)    # 50 -> 25
        self.c3 = nn.Conv1d(16, 24, 5, stride=2, padding=2)    # 25 -> 13
        self.f1 = nn.Linear(48, 16)
        self.f2 = nn.Linear(16, 1)
        self.drop = nn.Dropout(.3)

    def forward(self, x):
        for c in (self.c1, self.c2, self.c3):
            x = torch.relu(c(x))
        x = torch.cat([x.mean(2), x.amax(2)], 1)
        return self.f2(self.drop(torch.relu(self.f1(self.drop(x)))))[:, 0]


def entrainer(X, y, poids, graine=0, epoques=40):
    torch.manual_seed(graine)
    rng = np.random.default_rng(graine)
    m, N, B = Reseau(), len(X), 128
    pas = -(-N // B)
    opt = torch.optim.AdamW(m.parameters(), 2e-3, weight_decay=1e-2)
    sch = torch.optim.lr_scheduler.OneCycleLR(opt, 6e-3, total_steps=epoques * pas)
    y = torch.tensor(y, dtype=torch.float32)
    poids = torch.tensor(poids, dtype=torch.float32)
    marge = X.shape[1] - 100
    for _ in range(epoques):
        # Petites variations à chaque passage : déclenchement décalé, capteur
        # mal étalonné, bruit. Le modèle ne peut pas apprendre par coeur.
        dec = rng.integers(0, marge + 1, N)
        w = X[np.arange(N)[:, None], dec[:, None] + np.arange(100)].copy()
        w[..., :3] *= rng.uniform(.93, 1.07, (N, 1, 1))
        w[..., 3:] *= rng.uniform(.85, 1.15, (N, 1, 1))
        w += rng.standard_normal(w.shape, np.float32) * np.float32([.03] * 3 + [4] * 3)
        c, ordre = torch.from_numpy(courbes(w)), rng.permutation(N)
        m.train()
        for b in range(0, N, B):
            i = ordre[b:b + B]
            perte = nn.functional.binary_cross_entropy_with_logits(
                m(c[i]), y[i] * .96 + .02, weight=poids[i])
            opt.zero_grad(); perte.backward(); opt.step(); sch.step()
    return m.eval()


def predire(m, w):
    if not len(w):
        return np.zeros(0)
    with torch.no_grad():
        return torch.sigmoid(m(torch.from_numpy(courbes(np.asarray(w))))).numpy()
