"""Lancé par PlatformIO avant chaque compilation (extra_scripts).

Écrit include/config_local.h à partir de montre_veste/.env. Ce qui n'y est pas
rempli vient du PC qui flashe : son Wi-Fi (WIFI_SSID vide) et son adresse
(MQTT_HOST='localhost'). config_local.h contient les mots de passe : il est
dans .gitignore.
"""
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

Import("env")  # noqa: F821  (fourni par PlatformIO)


def read_env(path):
    values = {}
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            value = value.strip()
            if value[:1] in ("'", '"') and value.find(value[0], 1) > 0:
                value = value[1:value.find(value[0], 1)]
            else:
                value = value.split("#")[0].strip()
            values[key.strip()] = value
    return values


def stop(message):
    sys.stderr.write("\n*** %s\n\n" % message)
    env.Exit(1)  # noqa: F821


def run(*command):
    """Sortie de la commande, vide en cas d'échec. Ne jamais l'afficher : elle peut contenir le mot de passe."""
    try:
        done = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30,
                              env=dict(os.environ, LC_ALL="C"))
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return done.stdout.decode("oem" if os.name == "nt" else "utf-8", "replace") if done.returncode == 0 else ""


def linux_wifi():
    """(nom, mot de passe ou None si illisible, True si vu seulement en 5/6 GHz), ou None sans Wi-Fi."""
    for line in run("nmcli", "-t", "-f", "UUID,TYPE", "connection", "show", "--active").splitlines():
        uuid, kind = line.split(":", 1)
        if kind != "802-11-wireless":
            continue

        def field(name):
            return run("nmcli", "-e", "no", "-s", "-g", name, "connection", "show", uuid).rstrip("\n")

        ssid = field("802-11-wireless.ssid")
        password = field("802-11-wireless-security.psk")
        if not password and field("802-11-wireless-security.key-mgmt"):
            password = None
        seen = [row.split(":", 1) for row in
                run("nmcli", "-e", "no", "-t", "-f", "FREQ,SSID", "device", "wifi", "list").splitlines()]
        bands = [int(freq.split()[0]) for freq, name in seen if name == ssid]
        return ssid, password, bool(bands) and min(bands) > 3000
    return None


def windows_wifi():
    """Comme linux_wifi. Les textes de netsh sont traduits : seuls "SSID" et le XML ne le sont pas."""
    status = run("netsh", "wlan", "show", "interfaces")
    found = re.search(r"^\s*SSID\s*:\s(.*?)\r?$", status, re.M)
    if not found:
        return None
    ssid, password = found.group(1), None
    with tempfile.TemporaryDirectory() as folder:  # le XML contient le mot de passe : effacé aussitôt
        run("netsh", "wlan", "export", "profile", "name=" + ssid, "key=clear", "folder=" + folder)
        for name in os.listdir(folder):
            xml = {tag.tag.split("}")[1]: tag.text or "" for tag in ET.parse(os.path.join(folder, name)).iter()}
            if xml.get("authentication") == "open":
                password = ""
            elif xml.get("protected") == "false":
                password = xml.get("keyMaterial")
    return ssid, password, bool(re.search(r":\s*[56] GHz", status))


def pc_address():
    """Adresse de ce PC sur son Wi-Fi, sinon celle de sa connexion par câble."""
    if os.name == "nt":
        found = run("powershell", "-NoProfile", "-Command",
                    "Get-NetAdapter -Physical | Where-Object {$_.NdisPhysicalMedium -eq 9 -and $_.Status -eq 'Up'}"
                    " | Get-NetIPAddress -AddressFamily IPv4 | ForEach-Object IPAddress").split()
    else:
        devices = [line.split(":")[0] for line in
                   run("nmcli", "-t", "-f", "DEVICE,TYPE,STATE", "device").splitlines()
                   if line.endswith(":wifi:connected")]
        found = [a.split("/")[0] for d in devices
                 for a in run("nmcli", "-g", "IP4.ADDRESS", "device", "show", d).split()]
    if found:
        return found[0]
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))  # n'envoie rien : choisit seulement la carte réseau
            return s.getsockname()[0]
        except OSError:
            return ""


# La simulation Wokwi a ses propres réglages dans main.cpp
if env["PIOENV"] != "wokwi":  # noqa: F821
    project = env.subst("$PROJECT_DIR")  # noqa: F821
    env_file = os.path.normpath(os.path.join(project, "..", "..", ".env"))
    if not os.path.exists(env_file):
        stop("Fichier manquant : %s (copier .env.example en .env)" % env_file)
    cfg = read_env(env_file)

    if cfg.get("WIFI_SSID", "") in ("", "TON_WIFI"):
        wifi = windows_wifi() if os.name == "nt" else linux_wifi()
        if not wifi:
            stop("Ce PC n'est pas connecté en Wi-Fi (ou son Wi-Fi est illisible) : "
                 "le connecter, ou remplir WIFI_SSID et WIFI_PASSWORD dans .env")
        cfg["WIFI_SSID"], cfg["WIFI_PASSWORD"], only_5ghz = wifi
        if cfg["WIFI_PASSWORD"] is None:
            stop("Mot de passe du Wi-Fi '%s' illisible sur ce PC : remplir WIFI_SSID et WIFI_PASSWORD "
                 "dans .env (sous Windows, lancer CLion en administrateur peut suffire)" % wifi[0])
        if only_5ghz:
            sys.stderr.write("\n*** Attention : ce PC reçoit '%s' en 5 GHz, et l'ESP32 ne capte que le 2,4 GHz. "
                             "Si la carte ne se connecte pas, mettre un Wi-Fi 2,4 GHz dans .env\n\n" % wifi[0])
    if cfg.get("MQTT_HOST", "") in ("", "localhost", "127.0.0.1"):
        cfg["MQTT_HOST"] = pc_address()  # pour l'ESP32, 'localhost' serait l'ESP32 lui-même
        if not cfg["MQTT_HOST"]:
            stop("Adresse de ce PC introuvable : mettre l'IP du PC du broker dans MQTT_HOST (.env)")
    print("Carte : Wi-Fi '%s', broker %s" % (cfg["WIFI_SSID"], cfg["MQTT_HOST"]))

    def text(key):
        return json.dumps(cfg.get(key, ""), ensure_ascii=False)

    def text_or_null(key):  # pas d'identifiant = connexion anonyme
        return text(key) if cfg.get(key) else "nullptr"

    header = "\n".join([
        "// Généré par firmware/config_env.py à partir de .env et du PC : ne pas modifier ici.",
        "#pragma once",
        "#define CFG_WIFI_SSID     " + text("WIFI_SSID"),
        "#define CFG_WIFI_PASSWORD " + text("WIFI_PASSWORD"),
        "#define CFG_MQTT_HOST     " + text("MQTT_HOST"),
        "#define CFG_MQTT_PORT     " + str(int(cfg.get("MQTT_PORT") or 1883)),
        "#define CFG_MQTT_USER     " + text_or_null("MQTT_USER"),
        "#define CFG_MQTT_PASS     " + text_or_null("MQTT_PASS"),
        "#define CFG_TOPIC_PREFIX  " + text("TOPIC_PREFIX"),
        "#define CFG_TIMEZONE      " + json.dumps(cfg.get("TIMEZONE") or "CET-1"),
        "",
    ])
    target = os.path.join(project, "include", "config_local.h")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    old = open(target, encoding="utf-8").read() if os.path.exists(target) else None
    if old != header:  # ne pas réécrire pour rien : cela recompilerait tout
        with open(target, "w", encoding="utf-8") as f:
            f.write(header)
