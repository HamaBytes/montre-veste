"""Lancé par PlatformIO avant chaque compilation (extra_scripts).

Lit montre_veste/.env et écrit include/config_local.h, pour ne saisir le Wi-Fi
et le broker qu'une fois. config_local.h contient les mots de passe : il est
dans .gitignore.
"""
import json
import os
import sys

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


# La simulation Wokwi a ses propres réglages dans main.cpp
if env["PIOENV"] != "wokwi":  # noqa: F821
    project = env.subst("$PROJECT_DIR")  # noqa: F821
    env_file = os.path.normpath(os.path.join(project, "..", "..", ".env"))
    if not os.path.exists(env_file):
        stop("Fichier manquant : %s (copier .env.example en .env)" % env_file)
    cfg = read_env(env_file)

    if cfg.get("MQTT_HOST", "") in ("", "localhost", "127.0.0.1"):
        stop("MQTT_HOST dans .env : mettre l'IP du PC du broker (hostname -I). "
             "Pour l'ESP32, 'localhost' serait l'ESP32 lui-même.")
    if cfg.get("WIFI_SSID", "") in ("", "TON_WIFI"):
        stop("WIFI_SSID n'est pas rempli dans .env")

    def text(key):
        return json.dumps(cfg.get(key, ""), ensure_ascii=False)

    def text_or_null(key):  # pas d'identifiant = connexion anonyme
        return text(key) if cfg.get(key) else "nullptr"

    header = "\n".join([
        "// Généré par firmware/config_env.py à partir de .env : ne pas modifier ici.",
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
