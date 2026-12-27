#!/usr/bin/env python3
"""Baut aus shared/ und languages/<sprache>/ je eine fertige Website in dist/<sprache>/.

    npm run build          (oder: python3 build.py)       → alle Sprachen
    python3 build.py de    → nur Deutsch

Jeder Ordner dist/<sprache>/ ist für sich vollständig und kann so, wie er ist,
als eigene Website hochgeladen werden.

Aufbau:
    shared/                 Code und Design für alle Sprachen
        index.html          Vorlage mit Platzhaltern {{…}}
    languages/<sprache>/
        sprache.json        Seitenangaben (seite), Oberflächentexte (texte), Farben
        <daten>.json        Wörter (Dateiname steht in sprache.json unter "daten")
        <erklaerungen>.json optional: Bedeutung und Beispielsatz je Wort
        <suchwoerter>.json  optional: weitere Suchbegriffe je Wort (z. B. Hauptwörter)
        dateien/            wird unverändert mitkopiert (z. B. CNAME, vorschau.png)

Nur die Python-Standardbibliothek wird gebraucht.
"""
import html
import json
import pathlib
import re
import shutil
import sys

ORDNER = pathlib.Path(__file__).resolve().parent
SHARED = ORDNER / "shared"
SPRACHEN = ORDNER / "languages"
DIST = ORDNER / "dist"

fehler = []
hinweise = []


def json_laden(pfad):
    try:
        return json.loads(pfad.read_text(encoding="utf-8"))
    except FileNotFoundError:
        fehler.append(f"{pfad.relative_to(ORDNER)} fehlt")
    except json.JSONDecodeError as f:
        fehler.append(f"{pfad.relative_to(ORDNER)} ist kein gültiges JSON: {f}")
    return None


def daten_pruefen(code, daten, farben):
    """Doppelte Wörter, unbekannte Verwandte und Farben je Oberbegriff prüfen."""
    woerter = {}

    def sammeln(k):
        woerter[k["wort"]] = woerter.get(k["wort"], 0) + 1
        for u in k.get("unterbegriffe", []):
            sammeln(u)

    for emo in daten["emotionen"]:
        sammeln(emo)
    doppelt = sorted(w for w, n in woerter.items() if n > 1)
    if doppelt:
        hinweise.append(f"[{code}] doppelte Wörter (das zweite wird ignoriert): {', '.join(doppelt)}")
    unbekannt = set()

    def verwandte(k):
        for v in k.get("verwandte", []):
            if v["wort"] not in woerter:
                unbekannt.add(v["wort"])
        for u in k.get("unterbegriffe", []):
            verwandte(u)

    for emo in daten["emotionen"]:
        verwandte(emo)
    if unbekannt:
        hinweise.append(f"[{code}] verwandte Wörter ohne eigenen Eintrag (werden ignoriert): "
                        f"{', '.join(sorted(unbekannt))}")
    ohne_farbe = [e["oberbegriff"] for e in daten["emotionen"] if e["oberbegriff"] not in farben]
    if ohne_farbe:
        hinweise.append(f"[{code}] keine Farbe in sprache.json für: {', '.join(ohne_farbe)} "
                        "(es wird eine Ersatzfarbe genommen)")
    return set(woerter)


def vorlage_fuellen(vorlage, werte, code):
    def ersetzen(m):
        name = m.group(1)
        if name not in werte:
            fehler.append(f"[{code}] Platzhalter {{{{{name}}}}} hat keinen Wert in sprache.json → seite")
            return ""
        wert = str(werte[name])
        return wert if name.endswith("_html") else html.escape(wert, quote=True)

    return re.sub(r"\{\{(\w+)\}\}", ersetzen, vorlage)


def og_adresse(seite, hat_vorschau, code):
    """Absolute Adresse und Vorschaubild (Messenger brauchen eine vollständige URL)."""
    basis = (seite.get("basis_url") or "").strip()
    if not basis:
        hinweise.append(f"[{code}] keine basis_url in sprache.json: ohne Vorschaubild beim Teilen. "
                        "Sobald die Adresse feststeht, dort eintragen.")
        return ""
    if not basis.endswith("/"):
        basis += "/"
    zeilen = [f'  <meta property="og:url" content="{html.escape(basis)}">']
    if hat_vorschau:
        zeilen += [
            f'  <meta property="og:image" content="{html.escape(basis)}vorschau.png">',
            '  <meta property="og:image:width" content="1200">',
            '  <meta property="og:image:height" content="630">',
            f'  <meta property="og:image:alt" content="{html.escape(seite.get("vorschau_alt", ""))}">',
        ]
    return "\n".join(zeilen)


def sprache_bauen(code, alle_textschluessel):
    quelle = SPRACHEN / code
    konfig = json_laden(quelle / "sprache.json")
    if konfig is None:
        return False
    seite = dict(konfig.get("seite", {}))
    texte = konfig.get("texte", {})
    farben = konfig.get("farben", {})

    fehlend = sorted(alle_textschluessel - set(texte))
    if fehlend:
        fehler.append(f"[{code}] sprache.json → texte: es fehlen {', '.join(fehlend)}")

    daten = json_laden(quelle / konfig.get("daten", "emotionen.json"))
    if daten is None:
        return False
    woerter = daten_pruefen(code, daten, farben)

    erklaerungen = {}
    if konfig.get("erklaerungen"):
        roh = json_laden(quelle / konfig["erklaerungen"])
        if roh is not None:
            erklaerungen = roh.get("woerter", {})
            fremd = sorted(w for w in erklaerungen if w not in woerter)
            if fremd:
                hinweise.append(f"[{code}] Erklärungen für unbekannte Wörter (werden ignoriert): {', '.join(fremd)}")

    suchwoerter = {}
    if konfig.get("suchwoerter"):
        roh = json_laden(quelle / konfig["suchwoerter"])
        if roh is not None:
            suchwoerter = roh.get("woerter", {})
            fremd = sorted(w for w in suchwoerter if w not in woerter)
            if fremd:
                hinweise.append(f"[{code}] Suchbegriffe für unbekannte Wörter (werden ignoriert): {', '.join(fremd)}")
            selbst = sorted({a for liste in suchwoerter.values() for a in liste if a in woerter})
            if selbst:
                hinweise.append(f"[{code}] Suchbegriffe, die selbst Wörter im Netz sind: {', '.join(selbst)}")

    dateien = quelle / "dateien"
    hat_vorschau = (dateien / "vorschau.png").exists()
    seite["sprache"] = konfig.get("sprache", code)
    seite["og_adresse_html"] = og_adresse(seite, hat_vorschau, code)
    vorlage = (SHARED / "index.html").read_text(encoding="utf-8")
    vorlage = re.sub(r"<!-- Vorlage:.*?-->\n", "", vorlage)  # Hinweis nur für die Vorlage selbst
    index = vorlage_fuellen(vorlage, seite, code)
    if fehler:
        return False

    # Ordner frisch aufbauen: gemeinsame Dateien, Sprachdateien, Seite, Daten
    ziel = DIST / code
    if ziel.exists():
        shutil.rmtree(ziel)
    shutil.copytree(SHARED, ziel, ignore=shutil.ignore_patterns(".DS_Store", "index.html"))
    if dateien.exists():
        shutil.copytree(dateien, ziel, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".DS_Store"))
    (ziel / "index.html").write_text(index, encoding="utf-8")

    def js(wert):
        return json.dumps(wert, ensure_ascii=False, separators=(",", ":"))

    sprache_js = {
        "sprache": seite["sprache"],
        "speicher_schluessel": konfig.get("speicher_schluessel"),
        "farben": farben,
        "texte": texte,
    }
    (ziel / "data.js").write_text(
        f"// Automatisch erzeugt von build.py aus languages/{code}/ – nicht von Hand bearbeiten.\n"
        f"window.SEITEN_SPRACHE = {js(sprache_js)};\n"
        f"window.EMOTIONEN_DATEN = {js(daten)};\n"
        f"window.EMOTIONEN_ERKLAERUNGEN = {js(erklaerungen)};\n"
        f"window.EMOTIONEN_SUCHWOERTER = {js(suchwoerter)};\n",
        encoding="utf-8",
    )
    print(f"dist/{code}/ gebaut: {len(woerter)} Wörter, {len(erklaerungen)} mit Erklärung, "
          f"{len(list(ziel.rglob('*')))} Dateien.")
    return True


def main():
    alle = sorted(p.name for p in SPRACHEN.iterdir() if (p / "sprache.json").exists())
    gewuenscht = sys.argv[1:] or alle
    unbekannt = [c for c in gewuenscht if c not in alle]
    if unbekannt:
        sys.exit(f"Unbekannte Sprache: {', '.join(unbekannt)} (vorhanden: {', '.join(alle)})")

    # Jede Sprache braucht dieselben Textschlüssel: Was eine Sprache hat, muss jede haben.
    alle_textschluessel = set()
    for c in alle:
        k = json_laden(SPRACHEN / c / "sprache.json")
        if k:
            alle_textschluessel |= set(k.get("texte", {}))

    ok = True
    for code in gewuenscht:
        fehler.clear()
        if not sprache_bauen(code, alle_textschluessel):
            ok = False
            for f in fehler:
                print("FEHLER:", f, file=sys.stderr)
    for h in hinweise:
        print("Hinweis:", h)
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
