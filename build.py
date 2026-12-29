#!/usr/bin/env python3
"""Baut aus shared/ und languages/<sprache>/ je eine fertige Website in dist/<sprache>/.

    npm run build          (oder: python3 build.py)       → alle Sprachen
    python3 build.py de    → nur Deutsch

Jeder Ordner dist/<sprache>/ ist für sich vollständig und kann so, wie er ist,
als eigene Website hochgeladen werden.

Aufbau:
    shared/                 Code und Design für alle Sprachen
        index.html          Vorlage mit Platzhaltern {{…}} (das Netz)
        wort.html           Vorlage für die Seite je Wort und die Übersicht
        farben.css          Farben für alle Seiten; style.css: Netz, wort.css: Wortseiten
    languages/<sprache>/
        sprache.json        Seitenangaben (seite), Oberflächentexte (texte), Farben,
                            Texte der Wortseiten (wortseiten)
        <daten>.json        Wörter (Dateiname steht in sprache.json unter "daten")
        <erklaerungen>.json optional: Bedeutung und Beispielsatz je Wort
        <suchwoerter>.json  optional: weitere Suchbegriffe je Wort (z. B. Hauptwörter)
        dateien/            wird unverändert mitkopiert (z. B. CNAME, vorschau.png)

Für Suchmaschinen entstehen zusätzlich je Wort eine eigene Seite (…/wort/wehmuetig/),
eine Übersicht aller Wörter (…/wort/), sitemap.xml und robots.txt.

Nur die Python-Standardbibliothek wird gebraucht.
"""
import collections
import html
import json
import pathlib
import re
import shutil
import sys
import urllib.parse

ORDNER = pathlib.Path(__file__).resolve().parent
SHARED = ORDNER / "shared"
SPRACHEN = ORDNER / "languages"
DIST = ORDNER / "dist"
VORLAGEN = ("index.html", "wort.html")  # werden gefüllt, nicht kopiert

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


def eintraege(daten):
    """Alle Einträge der Reihe nach, je mit den Wörtern darüber und dem Oberbegriff-Eintrag."""
    def gehen(k, eltern, wurzel):
        yield k, eltern, wurzel
        for u in k.get("unterbegriffe", []):
            yield from gehen(u, eltern + [k["wort"]], wurzel)

    for emo in daten["emotionen"]:
        yield from gehen(emo, [], emo)


def daten_pruefen(code, daten, farben):
    """Doppelte Wörter, unbekannte Verwandte und Farben je Oberbegriff prüfen."""
    anzahl = collections.Counter(k["wort"] for k, _, _ in eintraege(daten))
    doppelt = sorted(w for w, n in anzahl.items() if n > 1)
    if doppelt:
        hinweise.append(f"[{code}] doppelte Wörter (das zweite wird ignoriert): {', '.join(doppelt)}")
    unbekannt = {v["wort"] for k, _, _ in eintraege(daten) for v in k.get("verwandte", [])} - set(anzahl)
    if unbekannt:
        hinweise.append(f"[{code}] verwandte Wörter ohne eigenen Eintrag (werden ignoriert): "
                        f"{', '.join(sorted(unbekannt))}")
    ohne_farbe = [e["oberbegriff"] for e in daten["emotionen"] if e["oberbegriff"] not in farben]
    if ohne_farbe:
        hinweise.append(f"[{code}] keine Farbe in sprache.json für: {', '.join(ohne_farbe)} "
                        "(es wird eine Ersatzfarbe genommen)")
    return set(anzahl)


def wortangaben_laden(code, ordner, datei, name, woerter):
    """Zusatzdatei mit Angaben je Wort (Erklärungen, Suchbegriffe); optional."""
    angaben = (json_laden(ordner / datei) or {}).get("woerter", {}) if datei else {}
    fremd = sorted(set(angaben) - woerter)
    if fremd:
        hinweise.append(f"[{code}] {name} für unbekannte Wörter (werden ignoriert): {', '.join(fremd)}")
    return angaben


def vorlage_laden(name):
    """Vorlage aus shared/ ohne den Hinweis, der nur für die Vorlage selbst gilt."""
    return re.sub(r"<!-- Vorlage:.*?-->\n", "", (SHARED / name).read_text(encoding="utf-8"))


def vorlage_fuellen(vorlage, werte, code):
    def ersetzen(m):
        name = m.group(1)
        if name not in werte:
            fehler.append(f"[{code}] Platzhalter {{{{{name}}}}} hat keinen Wert in sprache.json → seite")
            return ""
        wert = str(werte[name])
        return wert if name.endswith("_html") else html.escape(wert, quote=True)

    return re.sub(r"\{\{(\w+)\}\}", ersetzen, vorlage)


def verweise(basis, pfad, andere=None):
    """Hauptadresse der Seite und, falls vorhanden, dieselbe Seite in den anderen Sprachen."""
    zeilen = [f'  <link rel="canonical" href="{html.escape(basis + pfad)}">']
    for sprache, adresse in (andere or {}).items():
        zeilen.append(f'  <link rel="alternate" hreflang="{sprache}" href="{html.escape(adresse)}">')
    return "\n".join(zeilen)


def og_adresse(seite, pfad=""):
    """Absolute Adresse und Vorschaubild (Messenger brauchen eine vollständige URL)."""
    basis = html.escape(seite["basis_url"])
    return "\n".join([
        f'  <meta property="og:url" content="{basis}{html.escape(pfad)}">',
        f'  <meta property="og:image" content="{basis}vorschau.png">',
        '  <meta property="og:image:width" content="1200">',
        '  <meta property="og:image:height" content="630">',
        f'  <meta property="og:image:alt" content="{html.escape(seite["vorschau_alt"])}">',
    ])


def wort_adresse(wort):
    """wehmütig → wehmuetig, fed up → fed-up"""
    w = wort.lower()
    for a, b in (("ä", "ae"), ("ö", "oe"), ("ü", "ue"), ("ß", "ss")):
        w = w.replace(a, b)
    return re.sub(r"[^a-z0-9]+", "-", w).strip("-")


def beispiel_html(wort, beispiel, zitat):
    """Beispielsatz in Anführungszeichen, das Wort hervorgehoben (gleiche Regel wie in app.js)."""
    stamm = re.escape(html.escape(re.sub(r"(e|en|er|es|em)$", "", wort), quote=False))
    satz = re.sub(rf"(?<![^\W\d_])({stamm}[^\W\d_]*)", r"<em>\1</em>",
                  html.escape(beispiel, quote=False), count=1, flags=re.I)
    return zitat.replace("{text}", satz)


def wortseiten_bauen(code, konfig, seite, daten, erklaerungen, ziel, andere):
    """Je Wort eine Seite, die Übersicht, sitemap.xml und robots.txt."""
    w_texte = konfig["wortseiten"]
    texte = konfig["texte"]
    farben = konfig["farben"]
    ordner = w_texte["ordner"]
    basis = seite["basis_url"]
    vorlage = vorlage_laden("wort.html")

    def t(name, **werte):
        s = w_texte[name]
        for k, v in werte.items():
            s = s.replace("{" + k + "}", str(v))
        return s

    def e(s):
        return html.escape(str(s), quote=True)

    # Alle Wörter mit ihrem Weg im Netz (bei doppelten zählt wie im Netz das erste)
    alle = {}
    for k, eltern, wurzel in eintraege(daten):
        alle.setdefault(k["wort"], {"k": k, "eltern": eltern, "wurzel": wurzel})

    adressen = {}
    for w in alle:
        a = wort_adresse(w)
        if not a or a in adressen.values():
            fehler.append(f"[{code}] „{w}“ ergibt keine eindeutige Adresse ({a})")
        adressen[w] = a
    if fehler:
        return 0

    def farbe(wurzel):
        name = farben.get(wurzel["oberbegriff"])
        return f' style="--farbe: var(--{name})"' if name else ""

    def json_ld(wert):
        roh = json.dumps(wert, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
        return f'  <script type="application/ld+json">{roh}</script>'

    def schreiben(pfad, werte):
        werte = {**seite, "og_adresse_html": og_adresse(seite, pfad), **werte}
        datei = ziel / pfad / "index.html"
        datei.parent.mkdir(parents=True, exist_ok=True)
        datei.write_text(vorlage_fuellen(vorlage, werte, code), encoding="utf-8")

    def verwandtes_wort(w, wert=None):
        balken = ""
        if wert is not None:
            label = e(t("naehe", wert=str(wert).replace(".", "," if code == "de" else ".")))
            balken = (f'<span class="balken" role="img" aria-label="{label}">'
                      f'<span style="width:{round(wert * 100)}%"></span></span>')
        bedeutung = erklaerungen.get(w, {}).get("bedeutung", "")
        return (f'      <li><div class="zeile"><a href="../{adressen[w]}/">{e(w)}</a>{balken}</div>'
                + (f"<p>{e(bedeutung)}</p>" if bedeutung else "") + "</li>")

    for w, x in alle.items():
        k, wurzel = x["k"], x["wurzel"]
        erkl = erklaerungen.get(w, {})
        bedeutung = erkl.get("bedeutung", "")
        pfad = f"{ordner}/{adressen[w]}/"

        krumen = [(seite["titel"], "../../", ""), (seite["alle_woerter"], "../", f"{ordner}/")]
        krumen += [(wurzel["oberbegriff"] if v == wurzel["wort"] else v, f"../{adressen[v]}/",
                    f"{ordner}/{adressen[v]}/") for v in x["eltern"]]
        teile = [f'    <nav class="pfad" aria-label="{e(t("pfad_label"))}"><ol>'
                 + "".join(f'<li><a href="{h}">{e(n)}</a></li>' for n, h, _ in krumen)
                 + f'<li aria-current="page">{e(w)}</li></ol></nav>',
                 f"    <h1>{e(w)}</h1>",
                 f'    <p class="art">{e(t("art", oberbegriff=wurzel["oberbegriff"]))}</p>']
        if bedeutung:
            teile.append(f'    <section class="erklaerung"><h2>{e(t("bedeutung"))}</h2><p>{e(bedeutung)}</p>')
            if erkl.get("beispiel"):
                teile.append(f'    <h2>{e(t("beispiel"))}</h2><p class="beispiel">'
                             f'{beispiel_html(w, erkl["beispiel"], texte["zitat"])}</p>')
            teile.append("    </section>")
        if erkl.get("hilfe"):
            wege = texte["hilfe_wege_html"]
            teile.append(f'    <aside class="hilfe"><p>{e(erkl["hilfe"])}</p>'
                         + (f"<p>{wege}</p>" if wege else "") + "</aside>")
        anker = urllib.parse.quote(w.replace(" ", "-"))
        teile.append(f'    <a class="knopf" href="../../#{anker}">{e(t("im_netz"))}</a>')

        kinder = [u["wort"] for u in k.get("unterbegriffe", [])]
        if kinder:
            teile += [f'    <h2>{e(t("genauer", wort=w))}</h2>', '    <ul class="woerter">',
                      *(verwandtes_wort(u) for u in kinder), "    </ul>"]
        nah = {v["wort"]: v["wert"] for v in k.get("verwandte", []) if v["wort"] in alle and v["wort"] != w}
        if nah:
            teile += [f'    <h2>{e(t("verwandt"))}</h2>', f'    <p class="nebenbei">{e(t("verwandt_hinweis"))}</p>',
                      '    <ul class="woerter">',
                      *(verwandtes_wort(v, wert) for v, wert in sorted(nah.items(), key=lambda p: -p[1])), "    </ul>"]
        if x["eltern"]:
            oben = x["eltern"][-1]
            rest = [u["wort"] for u in alle[oben]["k"]["unterbegriffe"] if u["wort"] != w and u["wort"] not in nah]
            if rest:
                teile += [f'    <h2>{e(t("geschwister", wort=oben))}</h2>', '    <ul class="liste">',
                          *(f'      <li><a href="../{adressen[u]}/">{e(u)}</a></li>' for u in rest), "    </ul>"]

        begriff = {"@context": "https://schema.org", "@type": "DefinedTerm", "name": w,
                   "inLanguage": seite["sprache"], "url": basis + pfad,
                   "inDefinedTermSet": {"@type": "DefinedTermSet", "name": seite["titel"], "url": basis + f"{ordner}/"}}
        if bedeutung:
            begriff["description"] = bedeutung
        weg = {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": i, "name": n, "item": basis + a}
            for i, (n, a) in enumerate([(n, a) for n, _, a in krumen] + [(w, pfad)], 1)]}
        schreiben(pfad, {
            "kopf_titel": t("titel", wort=w),
            "kopf_beschreibung": t("beschreibung", wort=w, bedeutung=bedeutung).replace("  ", " "),
            "wurzel": "../../", "uebersicht": "../", "farbe_html": farbe(wurzel),
            "verweise_html": verweise(basis, pfad),
            "strukturdaten_html": json_ld(begriff) + "\n" + json_ld(weg),
            "inhalt_html": "\n".join(teile),
        })

    # Übersicht aller Wörter
    n = f"{len(alle):,}".replace(",", "." if code == "de" else ",")
    link = lambda w: f'<li><a href="{adressen[w]}/">{e(w)}</a></li>'
    teile = [f'    <h1>{e(t("uebersicht_h1"))}</h1>', f'    <p>{e(t("uebersicht_text", n=n))}</p>',
             '    <ul class="gruppen">'
             + "".join(f'<li><a class="knopf" href="#{wort_adresse(r["oberbegriff"])}"{farbe(r)}>{e(r["oberbegriff"])}</a></li>'
                       for r in daten["emotionen"]) + "</ul>"]
    gelistet = set()

    def neu(liste):
        frisch = [w for w in liste if w not in gelistet]
        gelistet.update(frisch)
        return frisch

    for r in daten["emotionen"]:
        teile.append(f'    <section class="gruppe" id="{wort_adresse(r["oberbegriff"])}"{farbe(r)}><h2>{e(r["oberbegriff"])}</h2>')
        teile.append('    <ul class="liste">' + "".join(map(link, neu([r["wort"]]))) + "</ul>")
        for z in r.get("unterbegriffe", []):
            neu([z["wort"]])
            teile.append(f'    <h3><a href="{adressen[z["wort"]]}/">{e(z["wort"])}</a></h3>')
            for d in z.get("unterbegriffe", []):
                gruppe = neu([d["wort"]] + [v["wort"] for v in d.get("unterbegriffe", [])])
                teile.append('    <ul class="liste">' + "".join(map(link, gruppe)) + "</ul>")
        teile.append("    </section>")
    if gelistet != set(alle):
        fehler.append(f"[{code}] Übersicht unvollständig: {', '.join(sorted(set(alle) - gelistet))}")
    schreiben(f"{ordner}/", {
        "kopf_titel": t("uebersicht_titel", n=n), "kopf_beschreibung": t("uebersicht_beschreibung", n=n),
        "wurzel": "../", "uebersicht": "./", "farbe_html": "", "strukturdaten_html": "",
        "verweise_html": verweise(basis, f"{ordner}/", andere),
        "inhalt_html": "\n".join(teile),
    })

    pfade = ["", f"{ordner}/"] + [f"{ordner}/{a}/" for a in adressen.values()]
    (ziel / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "".join(f"<url><loc>{html.escape(basis + p)}</loc></url>\n" for p in pfade) + "</urlset>\n", encoding="utf-8")
    (ziel / "robots.txt").write_text(f"User-agent: *\nAllow: /\n\nSitemap: {basis}sitemap.xml\n", encoding="utf-8")
    return len(alle)


def netz_daten(k):
    """Nur, was app.js braucht: So bleibt data.js klein."""
    return {f: [netz_daten(u) for u in k[f]] if f == "unterbegriffe" else k[f]
            for f in ("oberbegriff", "wort", "verwandte", "unterbegriffe") if k.get(f)}


def sprache_bauen(code, konfigs):
    quelle = SPRACHEN / code
    konfig = konfigs[code]
    seite = dict(konfig["seite"])
    texte = konfig["texte"]
    farben = konfig["farben"]

    # Jede Sprache braucht dieselben Textschlüssel: Was eine Sprache hat, muss jede haben.
    fehlend = sorted({s for k in konfigs.values() for s in k["texte"]} - set(texte))
    if fehlend:
        fehler.append(f"[{code}] sprache.json → texte: es fehlen {', '.join(fehlend)}")
    if not re.fullmatch(r"https://\S+/", seite.get("basis_url", "")):
        fehler.append(f"[{code}] sprache.json → seite: basis_url muss mit https:// beginnen und mit / enden")
    dateien = quelle / "dateien"
    if not (dateien / "vorschau.png").exists():
        fehler.append(f"[{code}] dateien/vorschau.png fehlt (Bild beim Teilen)")
    daten = json_laden(quelle / konfig["daten"])
    if fehler:
        return False

    woerter = daten_pruefen(code, daten, farben)
    erklaerungen = wortangaben_laden(code, quelle, konfig.get("erklaerungen"), "Erklärungen", woerter)
    suchwoerter = wortangaben_laden(code, quelle, konfig.get("suchwoerter"), "Suchbegriffe", woerter)
    selbst = sorted({a for liste in suchwoerter.values() for a in liste if a in woerter})
    if selbst:
        hinweise.append(f"[{code}] Suchbegriffe, die selbst Wörter im Netz sind: {', '.join(selbst)}")

    # Startseite und Übersicht in jeder Sprache (für hreflang)
    start = {k["sprache"]: k["seite"]["basis_url"] for k in konfigs.values()}
    uebersicht = {k["sprache"]: f'{k["seite"]["basis_url"]}{k["wortseiten"]["ordner"]}/' for k in konfigs.values()}
    seite["sprache"] = konfig["sprache"]
    seite["wort_ordner"] = konfig["wortseiten"]["ordner"]
    index = vorlage_fuellen(vorlage_laden("index.html"), {
        **seite, "og_adresse_html": og_adresse(seite), "verweise_html": verweise(seite["basis_url"], "", start)}, code)
    if fehler:
        return False

    # Ordner frisch aufbauen: gemeinsame Dateien, Sprachdateien, Seite, Daten
    ziel = DIST / code
    if ziel.exists():
        shutil.rmtree(ziel)
    shutil.copytree(SHARED, ziel, ignore=shutil.ignore_patterns(".DS_Store", *VORLAGEN))
    shutil.copytree(dateien, ziel, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".DS_Store"))
    (ziel / "index.html").write_text(index, encoding="utf-8")

    def js(wert):
        return json.dumps(wert, ensure_ascii=False, separators=(",", ":"))

    sprache_js = {
        "sprache": seite["sprache"],
        "speicher_schluessel": konfig["speicher_schluessel"],
        "wort_ordner": seite["wort_ordner"],
        "farben": farben,
        "texte": texte,
    }
    (ziel / "data.js").write_text(
        f"// Automatisch erzeugt von build.py aus languages/{code}/ – nicht von Hand bearbeiten.\n"
        f"window.SEITEN_SPRACHE = {js(sprache_js)};\n"
        f"window.EMOTIONEN_DATEN = {js({'emotionen': [netz_daten(e) for e in daten['emotionen']]})};\n"
        f"window.EMOTIONEN_ERKLAERUNGEN = {js(erklaerungen)};\n"
        f"window.EMOTIONEN_SUCHWOERTER = {js(suchwoerter)};\n",
        encoding="utf-8",
    )
    seiten = wortseiten_bauen(code, konfig, seite, daten, erklaerungen, ziel, uebersicht)
    if fehler:
        return False
    print(f"dist/{code}/ gebaut: {len(woerter)} Wörter, {len(erklaerungen)} mit Erklärung, "
          f"{seiten} Wortseiten, {sum(p.is_file() for p in ziel.rglob('*'))} Dateien.")
    return True


def main():
    konfigs = {p.parent.name: json_laden(p) for p in sorted(SPRACHEN.glob("*/sprache.json"))}
    if fehler:
        sys.exit("\n".join(f"FEHLER: {f}" for f in fehler))
    gewuenscht = sys.argv[1:] or list(konfigs)
    unbekannt = [c for c in gewuenscht if c not in konfigs]
    if unbekannt:
        sys.exit(f"Unbekannte Sprache: {', '.join(unbekannt)} (vorhanden: {', '.join(konfigs)})")

    ok = True
    for code in gewuenscht:
        fehler.clear()
        if not sprache_bauen(code, konfigs):
            ok = False
            for f in fehler:
                print("FEHLER:", f, file=sys.stderr)
    for h in hinweise:
        print("Hinweis:", h)
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
