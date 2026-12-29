"""Enregistre la montre branchée en USB, pour entraîner le modèle avec VOS gestes.
Aucune installation nécessaire. Fermer d'abord le moniteur série.

  python3 enregistrer.py sami chute            # 10 s, UNE chute sur un matelas
  python3 enregistrer.py sami normal 30        # 30 s de gestes sans chute
"""
import glob, os, select, sys, termios, time

def main():
    if len(sys.argv) < 3 or sys.argv[2] not in ("chute", "normal"):
        sys.exit(__doc__)
    pers, genre = sys.argv[1], sys.argv[2]
    duree = float(sys.argv[3]) if len(sys.argv) > 3 else 10
    ports = sys.argv[4:5] or sorted(glob.glob("/dev/ttyUSB*") + glob.glob("/dev/ttyACM*"))
    if not ports:
        sys.exit("Montre introuvable : aucun /dev/ttyUSB* ni /dev/ttyACM*")
    fd = os.open(ports[0], os.O_RDWR | os.O_NOCTTY)
    t = termios.tcgetattr(fd)
    t[0] = t[1] = t[3] = 0                                   # données brutes
    t[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
    t[4] = t[5] = termios.B115200
    termios.tcsetattr(fd, termios.TCSANOW, t)

    reste = b""
    def lignes(sec):
        """Lignes ax,ay,az,gx,gy,gz reçues pendant sec secondes."""
        nonlocal reste
        out, fin = [], time.time() + sec
        while time.time() < fin:
            if select.select([fd], [], [], .1)[0]:
                *l, reste = (reste + os.read(fd, 4096)).split(b"\n")
                for x in l:
                    try:
                        v = [float(k) for k in x.decode().strip().split(",")]
                    except ValueError:
                        continue
                    if len(v) == 6:
                        out.append(",".join(map(str, v)))
        return out

    print("Préparation (la carte peut redémarrer)...")
    lignes(5)
    for _ in range(3):
        if lignes(1):
            break
        os.write(fd, b"m\n")                                 # mode collect
        lignes(.5)
    else:
        sys.exit("La montre n'envoie pas de mesures (capteur branché ? moniteur série fermé ?)")
    for i in (3, 2, 1):
        print(i, flush=True); lignes(1)
    print(f"PARTEZ ! ({duree:.0f} s)", flush=True)
    data = lignes(duree)
    os.write(fd, b"m\n")                                     # retour au mode normal
    if len(data) < duree * 45:
        sys.exit(f"Seulement {len(data)} mesures au lieu de {duree * 50:.0f} : recommencez.")
    dos = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mesures", pers)
    os.makedirs(dos, exist_ok=True)
    f = os.path.join(dos, f"{genre}_{time.strftime('%m%d_%H%M%S')}.csv")
    open(f, "w").write("\n".join(data) + "\n")
    print(f"{len(data)} mesures -> {f}")

main()
