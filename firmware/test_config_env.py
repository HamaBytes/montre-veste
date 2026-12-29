"""python3 firmware/test_config_env.py : config_env.py sans PlatformIO ni vrai Wi-Fi."""
import contextlib
import io
import os
import subprocess
import tempfile
from unittest import mock

SOURCE = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "config_env.py"), encoding="utf-8").read()


class Env(dict):
    def subst(self, _):
        return self["dir"]

    def Exit(self, code):
        raise SystemExit(code)


def nmcli(password="s3cret:#1", freq=2437, wifi=True):
    def run(command, **_):
        c = " ".join(command)
        out = ""
        if "UUID,TYPE" in c:
            out = "u0:bridge\n" + ("u1:802-11-wireless\n" if wifi else "")
        elif "802-11-wireless.ssid" in c:
            out = "Maison: 1\n"
        elif ".psk" in c:
            out = password + "\n"
        elif "key-mgmt" in c:
            out = "wpa-psk\n"
        elif "FREQ,SSID" in c:
            out = "%d MHz:Maison: 1\n2412 MHz:Voisin\n" % freq
        elif "DEVICE,TYPE,STATE" in c:
            out = "wlan0:wifi:connected\np2p-dev-wlan0:wifi-p2p:disconnected\n"
        elif "IP4.ADDRESS" in c:
            out = "192.168.1.20/24\n"
        return subprocess.CompletedProcess(command, 0, out.encode())
    return run


def build(dotenv, fake):
    """(config_local.h ou None si arrêt, messages affichés)"""
    with tempfile.TemporaryDirectory() as root:
        project = os.path.join(root, "firmware", "montre")
        os.makedirs(project)
        with open(os.path.join(root, ".env"), "w", encoding="utf-8") as f:
            f.write(dotenv)
        shown = io.StringIO()
        scope = {"env": Env(PIOENV="carte", dir=project), "Import": lambda _: None}
        with mock.patch("subprocess.run", fake), mock.patch("os.name", "posix"), \
                contextlib.redirect_stdout(shown), contextlib.redirect_stderr(shown):
            try:
                exec(SOURCE, scope)
            except SystemExit:
                return None, shown.getvalue()
        with open(os.path.join(project, "include", "config_local.h"), encoding="utf-8") as f:
            return f.read(), shown.getvalue()


AUTO = "WIFI_SSID=''\nWIFI_PASSWORD=''\nMQTT_HOST='localhost'\n"

header, shown = build(AUTO, nmcli())
assert '"Maison: 1"' in header and '"s3cret:#1"' in header and '"192.168.1.20"' in header
assert "s3cret" not in shown and "5 GHz" not in shown

header, shown = build("WIFI_SSID='Autre'\nWIFI_PASSWORD='abc'\nMQTT_HOST='10.0.0.5'\n", nmcli())
assert '"Autre"' in header and '"abc"' in header and '"10.0.0.5"' in header

assert "5 GHz" in build(AUTO, nmcli(freq=5180))[1]
assert build(AUTO, nmcli(password=""))[0] is None
assert build(AUTO, nmcli(wifi=False))[0] is None
print("OK")
