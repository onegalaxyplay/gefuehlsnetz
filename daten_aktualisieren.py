#!/usr/bin/env python3
"""Erzeugt data.js aus emotionen.json.

Nach jeder Änderung an emotionen.json einmal ausführen:
    python3 daten_aktualisieren.py

Hintergrund: Browser dürfen per Doppelklick geöffnete Seiten (file://) keine
JSON-Dateien nachladen. data.js wird deshalb als normales <script> eingebunden.
"""
import json
import pathlib
import sys

ordner = pathlib.Path(__file__).resolve().parent
quelle = ordner / "emotionen.json"
ziel = ordner / "data.js"

try:
    daten = json.loads(quelle.read_text(encoding="utf-8"))
except json.JSONDecodeError as fehler:
    sys.exit(f"emotionen.json ist kein gültiges JSON: {fehler}")

# Kurze Plausibilitätsprüfung, damit Tippfehler früh auffallen
woerter = {}
def sammeln(knoten):
    woerter[knoten["wort"]] = woerter.get(knoten["wort"], 0) + 1
    for kind in knoten.get("unterbegriffe", []):
        sammeln(kind)
for emotion in daten["emotionen"]:
    sammeln(emotion)

doppelt = [w for w, n in woerter.items() if n > 1]
unbekannt = set()
def pruefen(knoten):
    for v in knoten.get("verwandte", []):
        if v["wort"] not in woerter:
            unbekannt.add(v["wort"])
    for kind in knoten.get("unterbegriffe", []):
        pruefen(kind)
for emotion in daten["emotionen"]:
    pruefen(emotion)

if doppelt:
    print("Hinweis: doppelte Wörter:", ", ".join(sorted(doppelt)))
if unbekannt:
    print("Hinweis: verwandte Wörter ohne eigenen Eintrag (werden ignoriert):",
          ", ".join(sorted(unbekannt)))

# Erklärungen und Beispielsätze (optional, eigene Datei)
erklaerungen = {}
erkl_datei = ordner / "erklaerungen.json"
if erkl_datei.exists():
    try:
        erklaerungen = json.loads(erkl_datei.read_text(encoding="utf-8")).get("woerter", {})
    except json.JSONDecodeError as fehler:
        sys.exit(f"erklaerungen.json ist kein gültiges JSON: {fehler}")
    ohne_eintrag = sorted(w for w in erklaerungen if w not in woerter)
    if ohne_eintrag:
        print("Hinweis: Erklärungen für unbekannte Wörter (werden ignoriert):", ", ".join(ohne_eintrag))

inhalt = json.dumps(daten, ensure_ascii=False, separators=(",", ":"))
erkl_inhalt = json.dumps(erklaerungen, ensure_ascii=False, separators=(",", ":"))
ziel.write_text(
    "// Automatisch erzeugt aus emotionen.json und erklaerungen.json – nicht von Hand bearbeiten.\n"
    "// Neu erzeugen mit: python3 daten_aktualisieren.py\n"
    f"window.EMOTIONEN_DATEN = {inhalt};\n"
    f"window.EMOTIONEN_ERKLAERUNGEN = {erkl_inhalt};\n",
    encoding="utf-8",
)
print(f"data.js geschrieben: {len(woerter)} Wörter, {len(erklaerungen)} mit Erklärung.")
