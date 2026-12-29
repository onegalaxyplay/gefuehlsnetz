/* Gefühlsnetz
 * Daten und Texte kommen aus data.js (von build.py aus languages/<sprache>/ erzeugt).
 * Aufbau: Daten einlesen → Zustand (sichtbare Wörter, aufgeklappter Pfad)
 *         → kleine Kräfte-Simulation für die Anordnung → Zeichnen.
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------
  // Einstellungen
  // ---------------------------------------------------------------
  // So lange (ms) muss die Maus auf einem Wort ruhen, bis es aufklappt.
  const AUFKLAPP_VERZOEGERUNG = 110;
  // Würde das Aufklappen einen offenen Zweig schließen (Wechsel zu einem
  // Geschwisterwort oder zurück nach oben), muss die Maus länger verweilen.
  // So klappt nichts zu, wenn man auf dem Weg ein anderes Wort nur streift.
  const WECHSEL_VERZOEGERUNG = 350;

  // Sprache: Oberflächentexte und Farben kommen aus languages/<sprache>/sprache.json
  // (vom Build in data.js geschrieben). t('schluessel', { wort }) setzt Werte in {wort} ein.
  const SPRACHE = window.SEITEN_SPRACHE || { texte: {}, farben: {} };
  function t(schluessel, werte = {}) {
    const vorlage = SPRACHE.texte[schluessel];
    if (vorlage == null) { console.warn('Text fehlt:', schluessel); return schluessel; }
    return vorlage.replace(/\{(\w+)\}/g, (_, n) => (n in werte ? werte[n] : ''));
  }
  // Farbe je Oberbegriff, z. B. { "Freude": "freude" } → var(--freude)
  const FARBEN = Object.fromEntries(
    Object.entries(SPRACHE.farben).map(([name, v]) => [name, `var(--${v})`]));
  const ERKLAERUNGEN = window.EMOTIONEN_ERKLAERUNGEN || {};
  const ERSATZFARBEN = ['#4f9a7a', '#b0679c', '#8a8a3a', '#3f8f9d'];

  // Abstände der Kinder zum Elternwort je Ebene des Kindes (in px, zusätzlich
  // zum Platz, den die beiden Wörter selbst brauchen)
  const ABSTAND = { 2: 92, 3: 58, 4: 44 };
  const ABSTAND_LOSE = 60; // Zusatz für lose verwandte Wörter (wert → 0)

  // ---------------------------------------------------------------
  // Daten
  // ---------------------------------------------------------------
  const woerter = new Map(); // wort → Eintrag
  const wurzeln = [];

  function datenEinlesen(daten) {
    let ersatz = 0;
    for (const emo of daten.emotionen) {
      const farbe = FARBEN[emo.oberbegriff] || ERSATZFARBEN[ersatz++ % ERSATZFARBEN.length];

      const einlesen = (k, eltern) => {
        if (woerter.has(k.wort)) return null; // doppelte Wörter ignorieren
        const e = {
          wort: k.wort,
          ebene: eltern ? eltern.ebene + 1 : 1,
          oberbegriff: emo.oberbegriff,
          farbe,
          eltern,
          kinder: [],
          roh: k.verwandte || [],
          verwandte: new Map(),
        };
        woerter.set(k.wort, e);
        for (const kind of k.unterbegriffe || []) {
          const c = einlesen(kind, e);
          if (c) e.kinder.push(c);
        }
        return e;
      };
      const w = einlesen(emo, null);
      if (w) wurzeln.push(w);
    }
    // Verwandtschaften nur zwischen Wörtern, die auch geladen sind
    for (const e of woerter.values()) {
      for (const v of e.roh) {
        if (v.wort !== e.wort && woerter.has(v.wort)) e.verwandte.set(v.wort, v.wert);
      }
    }
  }

  function wert(a, b) {
    return a.verwandte.get(b.wort) ?? b.verwandte.get(a.wort) ?? 0;
  }

  function kette(e) {
    const k = [];
    for (let x = e; x; x = x.eltern) k.unshift(x);
    return k;
  }

  // Zahlen im Format der Sprache: 0,8 (de) bzw. 0.8 (en)
  const zahl = (w) => w.toLocaleString(SPRACHE.sprache, { maximumFractionDigits: 2 });

  // Linienstil aus dem Verwandtschaftswert: eng = kräftig grau und deckend,
  // lose = hellgrau und halbtransparent
  // Die meisten Werte liegen zwischen 0,5 und 0,9: Die Skala ist auf 0,3–0,9
  // gespreizt, damit gerade dort die Unterschiede gut zu sehen sind.
  // Dunkler Modus: enge Verwandte hell statt dunkel
  const dunkelAbfrage = window.matchMedia('(prefers-color-scheme: dark)');
  function linieFaerben(el, w) {
    const enge = Math.min(1, Math.max(0, (w - 0.3) / 0.6));
    const hell = dunkelAbfrage.matches ? 30 + enge * 52 : 78 - enge * 56;
    el.style.stroke = `hsl(40, 4%, ${Math.round(hell)}%)`;
    el.style.strokeWidth = (0.9 + enge * enge * 2.4).toFixed(2);
    el.style.setProperty('--o', (0.45 + enge * 0.55).toFixed(2));
  }

  // ---------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------
  const buehne = document.getElementById('buehne');
  const kopf = buehne.querySelector('.kopf');
  const legende = buehne.querySelector('.legende');
  const svg = document.getElementById('linien');
  const knotenEbene = document.getElementById('knoten');
  const tafel = document.getElementById('infotafel');
  const hinweis = document.getElementById('hinweis');
  const sucheFeld = document.getElementById('suche');
  const sucheListe = document.getElementById('suche-liste');
  const SVGNS = 'http://www.w3.org/2000/svg';

  let W = 0, H = 0;
  // Schmaler Bildschirm (Handy): kleinere Abstände, andere Ränder
  let klein = false;
  let mass = 1;
  let kopfUnten = 73; // Unterkante von Titel und Hinweiszeile (siehe masseLesen)
  let schmalOben = 56, schmalUnten = 6; // Ränder des Netzes im schmalen Layout
  // Gerät ohne Maus (Touchscreen): Tippen statt Hovern
  const touchGeraet = window.matchMedia('(hover: none)').matches;
  let beruehrung = touchGeraet; // war die letzte Eingabe ein Finger?
  // Verschiebung des aufgeklappten Netzes, damit der aktuelle Zweig ins Bild passt
  const verschiebung = { x: 0, y: 0 };
  function masseLesen() {
    const r = buehne.getBoundingClientRect();
    W = r.width;
    H = r.height;
    klein = W < 620;
    mass = klein ? 0.62 : 1;
    // Gemessen statt fest eingetragen: In schmalen Fenstern bricht die Hinweiszeile um
    kopfUnten = kopf.getBoundingClientRect().bottom - r.top;
    // Auf dem Handy ist die Legende ausgeblendet, in schmalen PC-Fenstern nicht
    schmalOben = Math.max(56, kopfUnten + 4);
    schmalUnten = legende.offsetHeight ? r.bottom - legende.getBoundingClientRect().top + 6 : 6;
    buehne.classList.toggle('schmal', klein);
    RAND_X = klein ? 10 : 14;
    RAND_Y = klein ? 7 : 9;
  }

  // Ränder der freien Fläche (oben Titel, unten Legende bzw. auf dem Handy nichts)
  const raender = () => klein
    ? { links: 8, rechts: W - 8, oben: schmalOben + 6, unten: H - schmalUnten - 4 }
    : { links: 40, rechts: W - 40, oben: kopfUnten + 27, unten: H - 80 };

  // ---------------------------------------------------------------
  // Zustand
  // ---------------------------------------------------------------
  const knoten = new Map(); // wort → Knoten (auch solche, die gerade ausblenden)
  const linien = new Map(); // "a|b" → Linie
  let pfad = []; // aufgeklappte Wörter, vom Oberbegriff bis zum zuletzt gewählten
  const pfadEnde = () => pfad[pfad.length - 1];
  let hover = null; // Eintrag unter der Maus
  let gehalten = null; // per Klick festgehaltenes Wort
  // Worauf sich Hervorhebung, Querlinien und Werte beziehen: das Wort unter der
  // Maus, sonst das festgehaltene.
  const fokus = () => hover || gehalten;
  let tafelWort = null; // Eintrag in der Infotafel (null = Anleitung)
  let aufklappTimer = 0;
  let verlassenTimer = 0;

  function heimat(e) {
    const i = wurzeln.indexOf(e);
    const n = wurzeln.length;
    const cx = W / 2, cy = H / 2 + 10;
    if (n === 1) return { x: cx, y: cy };
    const a = -3 * Math.PI / 4 + (2 * Math.PI * i) / n;
    const aktiv = pfad[0];
    // Nichts aufgeklappt: Oberbegriffe locker um die Mitte verteilt
    if (!aktiv) return { x: cx + Math.cos(a) * W * 0.24, y: cy + Math.sin(a) * H * 0.22 };
    // Aufgeklappter Oberbegriff in die Mitte, die anderen weichen in die Ecken aus
    if (aktiv === e) return { x: cx + verschiebung.x, y: cy + verschiebung.y };
    if (klein) {
      // Handy: in die echten Ecken, sonst stehen sie mitten im Netz
      const k = knoten.get(e.wort);
      const hw = k ? k.w / 2 : 50, hh = k ? k.h / 2 : 24;
      return {
        x: Math.cos(a) < 0 ? 8 + hw : W - 8 - hw,
        y: Math.sin(a) < 0 ? schmalOben + 2 + hh : H - schmalUnten - 2 - hh,
      };
    }
    const m = Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
    return {
      x: cx + (Math.cos(a) / m) * (W / 2 - 110),
      y: cy + (Math.sin(a) / m) * (H / 2 - 100),
    };
  }

  // Die Fächerrichtung eines Zweigs: möglichst vom Elternwort weg, aber dorthin,
  // wo am Bildschirm Platz ist. Dazu werden Punkte entlang jeder möglichen Richtung
  // abgetastet: Liegen sie außerhalb oder nahe an anderen Wörtern, gibt es Abzug.
  function freieRichtung(pk, grund, ausnahmen, n) {
    const minX = klein ? 6 : 16, maxX = W - minX, minY = klein ? schmalOben + 2 : kopfUnten + 11, maxY = H - (klein ? schmalUnten + 2 : 64);
    const andere = [...knoten.values()].filter((q) => q !== pk && !q.geht && !ausnahmen.has(q));
    const reichweite = (n > 12 ? [110, 180, 250] : n > 5 ? [100, 160] : [90, 140]).map((r) => r * mass);
    let beste = grund, besterWert = -Infinity;
    for (let s = -8; s <= 8; s++) {
      const t = grund + (s * Math.PI) / 12;
      const ux = Math.cos(t), uy = Math.sin(t);
      let bewertung = -6 * Math.abs(s); // leichte Vorliebe für „vom Elternwort weg“
      for (const r of reichweite) {
        // Punkte quer zur Richtung mitprüfen, weil ein Fächer Breite hat
        for (const quer of [-0.5, 0, 0.5]) {
          const px = pk.x + ux * r - uy * r * quer;
          const py = pk.y + uy * r + ux * r * quer;
          if (px < minX + 50 * mass || px > maxX - 50 * mass || py < minY + 12 || py > maxY - 12) {
            bewertung -= 40;
            continue;
          }
          for (const q of andere) {
            const dx = (q.x - px) / (q.w / 2 + 70), dy = (q.y - py) / (q.h / 2 + 40);
            const d2 = dx * dx + dy * dy;
            if (d2 < 1) bewertung -= 22 * (1 - d2);
          }
        }
      }
      if (bewertung > besterWert) { besterWert = bewertung; beste = t; }
    }
    return beste;
  }

  function knotenErzeugen(e) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `knoten ebene-${Math.min(e.ebene, 4)} neu`;
    if (e.kinder.length) el.classList.add('hat-kinder');
    if (merkliste.includes(e.wort)) el.classList.add('gemerkt');
    el.style.setProperty('--farbe', e.farbe);

    const pille = document.createElement('span');
    pille.className = 'pille';
    if (e.ebene === 1) {
      pille.textContent = e.oberbegriff;
      const unter = document.createElement('span');
      unter.className = 'unterzeile';
      unter.textContent = e.wort;
      pille.appendChild(unter);
      el.setAttribute('aria-label', `${e.oberbegriff} (${e.wort})`);
    } else {
      pille.textContent = e.wort;
    }
    const marke = document.createElement('span');
    marke.className = 'wert-marke';
    pille.appendChild(marke);
    el.appendChild(pille);
    knotenEbene.appendChild(el);

    const k = {
      e, el, marke,
      w: el.offsetWidth, h: el.offsetHeight, // erzwingt auch das Layout für die Einblend-Animation
      x: 0, y: 0, vx: 0, vy: 0,
      winkel: null, abstand: 0,
      fest: false, festRest: 0, geht: false, gehtSeit: 0, fliegt: 0, tx: 0, ty: 0,
    };

    if (e.eltern && knoten.has(e.eltern.wort)) {
      const p = knoten.get(e.eltern.wort);
      k.x = p.x + (Math.random() - 0.5) * 4;
      k.y = p.y + (Math.random() - 0.5) * 4;
    } else {
      const h = heimat(e);
      k.x = h.x;
      k.y = h.y;
    }

    // pointermove statt pointerenter: Nur echte Mausbewegung wählt ein Wort.
    // So übernimmt kein Wort das Hovern, das bloß unter den ruhenden Zeiger gleitet.
    // Finger lösen kein Hovern aus, nur Tippen (siehe tippen).
    el.addEventListener('pointermove', (ev) => {
      if (ev.pointerType !== 'touch' && hover !== e) betreten(e);
    });
    // Fokus nur bei Tastaturbedienung wie Hovern behandeln, nicht beim Antippen
    el.addEventListener('focus', () => { if (el.matches(':focus-visible')) betreten(e); });
    el.addEventListener('blur', () => verlassen(e));
    el.addEventListener('click', () => (beruehrung ? tippen(e) : festhalten(e)));

    requestAnimationFrame(() => el.classList.remove('neu'));
    einfliegen(k);
    return k;
  }

  // Während ein Wort noch einfliegt, reagiert es nicht auf die Maus.
  // Sonst würde es beim Vorbeifliegen unter dem Zeiger das Hovern „stehlen“.
  // Gezählt wird in Animationsschritten statt in Millisekunden, damit es auch
  // bei gedrosselten Animationen (langsamer Rechner, Hintergrund-Tab) stimmt.
  function einfliegen(k) {
    k.el.classList.add('fliegt');
    k.fliegt = 32;
  }

  // Wörter im Pfad, die Unterbegriffe zeigen (das letzte Wort hat oft keine mehr)
  const offeneZweige = () => pfad.filter((p) => p.kinder.length);

  // Welche Wörter sollen gerade zu sehen sein?
  function sollSichtbar() {
    const s = new Set(wurzeln);
    if (klein && pfad.length >= 2) {
      // Handy: nur der Pfad, die Unterbegriffe des tiefsten Wortes und, wenn noch
      // Platz ist, dessen Geschwister. Sonst passt ein großer Zweig nicht aufs Bild.
      for (const p of pfad) s.add(p);
      const [tief, davor] = offeneZweige().reverse();
      for (const c of tief.kinder) s.add(c);
      if (davor && tief.kinder.length + davor.kinder.length <= 20) {
        for (const c of davor.kinder) s.add(c);
      }
      return s;
    }
    for (const p of pfad) for (const c of p.kinder) s.add(c);
    return s;
  }

  function synchronisieren() {
    const soll = sollSichtbar();

    // Neue Wörter einblenden (oder ausblendende zurückholen)
    const neuGruppen = new Set();
    for (const e of soll) {
      let k = knoten.get(e.wort);
      if (!k) {
        k = knotenErzeugen(e);
        knoten.set(e.wort, k);
        if (e.eltern) neuGruppen.add(e.eltern);
      } else if (k.geht) {
        k.geht = false;
        k.el.classList.remove('geht');
        einfliegen(k);
        if (e.eltern) neuGruppen.add(e.eltern);
      }
    }
    // Nicht mehr gewünschte Wörter ausblenden
    for (const k of knoten.values()) {
      if (!soll.has(k.e) && !k.geht) {
        k.geht = true;
        k.gehtSeit = performance.now();
        k.fest = false;
        k.el.classList.add('geht');
      }
    }
    for (const p of neuGruppen) winkelVerteilen(p);

    zustandAktualisieren();
    tafelZeigen();
    anstossen(1);
  }

  // Bleibt der Pfad gleich, ändern sich nur Hervorhebung und Tafel, das Netz ruht weiter
  function pfadOeffnen(neu) {
    if (neu !== pfad) {
      pfad = neu;
      synchronisieren();
    } else {
      tafelZeigen();
      zustandAktualisieren();
    }
  }

  // Die Kinder eines Wortes fächern sich auf der vom Elternwort abgewandten Seite auf.
  // Die engsten Verwandten liegen in der Mitte des Fächers und näher dran.
  function winkelVerteilen(p) {
    const pk = knoten.get(p.wort);
    const kinder = p.kinder.map((c) => knoten.get(c.wort)).filter(Boolean);
    const n = kinder.length;
    if (!pk || !n) return;

    // Bei vielen Wörtern in zwei oder drei Ringen versetzt anordnen
    const ringe = n > 12 ? 3 : n > 6 ? 2 : 1;
    const LUECKE = klein ? 14 : 24; // Mindestabstand zwischen Nachbarn im Fächer
    // Platz, den ein Wort quer zur Richtung t braucht (entlang des Fächerbogens)
    const quer = (k, t) => k.w * Math.abs(Math.sin(t)) + k.h * Math.abs(Math.cos(t));
    const grundAbstand = (k) => ((ABSTAND[Math.min(k.e.ebene, 4)] || 44) +
      (1 - wert(p, k.e)) * ABSTAND_LOSE) * mass;

    let mitte, bogen;
    if (!p.eltern) {
      // der aufgeklappte Oberbegriff steht in der Mitte: voller Kreis
      mitte = -Math.PI / 2;
      bogen = 2 * Math.PI;
    } else {
      const gk = knoten.get(p.eltern.wort);
      const weg = gk ? Math.atan2(pk.y - gk.y, pk.x - gk.x) : 0;
      mitte = freieRichtung(pk, weg, new Set(kinder), n);
      // Fächer so breit, dass die Wörter nebeneinander passen statt sich zu stapeln
      const ux = Math.cos(mitte), uy = Math.sin(mitte);
      let platz = 0, radius = 0;
      for (const k of kinder) {
        platz += quer(k, mitte) + LUECKE;
        radius += freiAbstand(pk, k, ux, uy, 0, 0) + grundAbstand(k);
      }
      platz /= ringe;
      radius /= n;
      // Auf dem Handy stehen keine Geschwisterzweige daneben: der Fächer darf weiter
      // herumgreifen, fast bis zum Elternwort
      const maxBogen = (klein ? 1.6 : n > 12 ? 1.25 : 1.2) * Math.PI;
      bogen = Math.min(maxBogen, Math.max(0.9, platz / radius));
      // Der Fächer darf sich nicht zurück zum Elternwort öffnen, sonst drängen sich
      // die Wörter dort mit dem Elternzweig und Linien laufen unter fremden Wörtern.
      const maxHalb = Math.PI - (klein ? 0.55 : 0.9);
      bogen = Math.min(bogen, 2 * maxHalb);
      let abw = Math.atan2(Math.sin(mitte - weg), Math.cos(mitte - weg));
      const erlaubt = maxHalb - bogen / 2;
      if (Math.abs(abw) > erlaubt) abw = Math.sign(abw) * erlaubt;
      mitte = weg + abw;
    }

    // Reihenfolge: bei vollem Kreis wie in den Daten, sonst engste in die Mitte
    let reihe = kinder;
    if (bogen < 2 * Math.PI) {
      const sortiert = [...kinder].sort((a, b) => wert(p, b.e) - wert(p, a.e));
      reihe = new Array(n);
      const m = Math.floor((n - 1) / 2);
      sortiert.forEach((k, i) => {
        const versatz = Math.ceil(i / 2) * (i % 2 ? -1 : 1);
        reihe[m + versatz] = k;
      });
      reihe = reihe.filter(Boolean);
      if (reihe.length < n) reihe = sortiert; // Sicherheitsnetz
    }

    const voll = bogen >= 2 * Math.PI;
    reihe.forEach((k, i) => {
      const anteil = voll ? i / n : (i + 0.5) / n;
      k.winkel = mitte - (voll ? 0 : bogen / 2) + bogen * anteil;
    });
    // Reicht der Bogen nicht (er ist nach oben begrenzt), rücken alle weiter nach außen
    let platz = 0;
    for (const k of reihe) platz += quer(k, k.winkel) + LUECKE;
    const mindestRadius = platz / ringe / bogen;

    reihe.forEach((k, i) => {
      const stufe = ringe > 1 ? (i % ringe) * (klein ? 32 : 42) : 0;
      k.abstand = grundAbstand(k) + stufe;
      k.mindestAbstand = mindestRadius + stufe;
      // Startpunkt leicht in Zielrichtung, damit sich der Fächer sauber öffnet
      if (k.el.classList.contains('neu')) {
        k.x = pk.x + Math.cos(k.winkel) * 6;
        k.y = pk.y + Math.sin(k.winkel) * 6;
      }
    });
  }

  // ---------------------------------------------------------------
  // Hover, Fokus, Klick
  // ---------------------------------------------------------------
  function betreten(e) {
    const k = knoten.get(e.wort);
    if (!k || k.geht) return;
    clearTimeout(verlassenTimer);
    if (hover && hover !== e) {
      const alt = knoten.get(hover.wort);
      if (alt) alt.fest = false;
    }
    hover = e;
    // Das Wort bleibt kurz stehen, während seine Unterbegriffe herausfliegen.
    // Danach darf das Netz sich verschieben, um Platz zu schaffen. Oberbegriffe
    // gleiten ohnehin in die Mitte.
    k.fest = !!e.eltern;
    k.festRest = 45;
    k.vx = k.vy = 0;
    tafelZeigen(e);
    zustandAktualisieren();

    const neu = kette(e);
    // Ist ein Wort festgehalten, klappt Hovern nur innerhalb seines Zweigs etwas
    // auf. Alles andere wird nur hervorgehoben, der Zweig bleibt offen.
    if (gehalten && !neu.includes(gehalten)) {
      clearTimeout(aufklappTimer);
      return;
    }
    // Geht es nur tiefer (der bisherige Pfad bleibt erhalten), klappt es schnell auf.
    const nurTiefer = pfad.every((x, i) => neu[i] === x);
    const warten = !nurTiefer
      ? WECHSEL_VERZOEGERUNG
      : AUFKLAPP_VERZOEGERUNG * (e.eltern ? 1 : 2);

    clearTimeout(aufklappTimer);
    if (e === pfadEnde()) return;
    aufklappTimer = setTimeout(() => {
      if (hover !== e) return;
      pfad = neu;
      synchronisieren();
    }, warten);
  }

  function verlassen(e) {
    if (hover !== e) return;
    clearTimeout(aufklappTimer);
    const k = knoten.get(e.wort);
    if (k) k.fest = false;
    // kurz warten: beim Wechsel zum nächsten Wort soll nichts flackern
    clearTimeout(verlassenTimer);
    verlassenTimer = setTimeout(() => {
      if (hover === e) {
        hover = null;
        zustandAktualisieren();
        // Infotafel kehrt zum festgehaltenen Wort zurück
        if (gehalten && tafelWort !== gehalten) {
          tafelZeigen(gehalten);
        }
      }
    }, 90);
  }

  // Die Maus wurde auf eine freie Stelle bewegt (oder hat die Fläche verlassen).
  // Bewegt sich nur das Netz unter dem ruhenden Zeiger, bleibt das Wort gewählt.
  function zeigerFrei() {
    if (hover) verlassen(hover);
  }

  // Klick: Wort festhalten. Es bleibt offen und im Fokus, auch wenn die Maus
  // weiterwandert. Ein zweiter Klick auf dasselbe Wort löst es wieder.
  function festhalten(e) {
    clearTimeout(aufklappTimer);
    if (gehalten === e) {
      gehalten = null;
      zeigeHinweis(t('hinweis_geloest', { wort: e.wort }));
    } else {
      gehalten = e;
      zeigeHinweis(t('hinweis_festgehalten', { wort: e.wort }));
    }
    tafelWort = e;
    // Liegt das Wort schon im offenen Pfad, bleibt auch das Tiefere offen
    pfadOeffnen(pfad.includes(e) ? pfad : kette(e));
  }

  // Antippen (Touchscreen): Das Wort wird gewählt und klappt auf. Tippt man ein
  // Wort weiter oben im Pfad an, klappt alles darunter zu. Ein zweites Antippen
  // öffnet die Details in der Leiste.
  function tippen(e) {
    clearTimeout(aufklappTimer);
    hover = null;
    if (gehalten === e) {
      leisteOeffnen(true);
      return;
    }
    gehalten = tafelWort = e;
    pfadOeffnen(e === pfadEnde() ? pfad : kette(e));
  }

  // Leiste mit Suche und Infotafel (nur auf schmalen Bildschirmen)
  const tafelRahmen = document.getElementById('tafel-rahmen');
  const griff = document.getElementById('leiste-griff');
  function leisteOeffnen(auf) {
    const offen = auf && klein;
    tafelRahmen.classList.toggle('offen', offen);
    griff.setAttribute('aria-expanded', offen ? 'true' : 'false');
    if (offen) tafel.scrollTop = 0;
  }
  const leisteUmschalten = () => leisteOeffnen(!tafelRahmen.classList.contains('offen'));

  // Sprung zu einem Wort (aus der Suche oder der Infotafel): Der Weg dorthin
  // klappt auf, das Wort wird festgehalten und leuchtet kurz auf.
  function springeZu(e, still = false) {
    if (!e) return;
    clearTimeout(aufklappTimer);
    clearTimeout(verlassenTimer);
    hover = null;
    gehalten = tafelWort = e;
    pfad = kette(e);
    synchronisieren();
    const k = knoten.get(e.wort);
    if (k) {
      k.el.classList.remove('gefunden');
      void k.el.offsetWidth; // Animation neu starten
      k.el.classList.add('gefunden');
      setTimeout(() => k.el.classList.remove('gefunden'), 1900);
    }
    leisteOeffnen(false);
    if (!still && !beruehrung && !touchGeraet) zeigeHinweis(t('hinweis_festgehalten', { wort: e.wort }));
  }

  // ---------------------------------------------------------------
  // Adresse: Das festgehaltene Wort steht in der URL (…/#wehmütig), so lässt
  // sich jeder Zustand als Link teilen und nach dem Neuladen wiederherstellen.
  // ---------------------------------------------------------------
  let letzteAdresse = '';
  // Leerzeichen als Bindestrich: …/#fed-up statt …/#fed%20up
  const adressForm = (wort) => encodeURIComponent(wort.replace(/ /g, '-'));
  function adresseAktualisieren() {
    const ziel = gehalten ? '#' + adressForm(gehalten.wort) : '';
    if (ziel === letzteAdresse) return;
    letzteAdresse = ziel;
    try {
      // replaceState: kein neuer Eintrag im Verlauf, „Zurück“ verlässt die Seite wie gewohnt
      history.replaceState(null, '', ziel || location.pathname + location.search);
    } catch (_) { /* manche Browser erlauben das bei file:// nicht */ }
  }

  // Wort, das sich nur in Bindestrich oder Leerzeichen unterscheidet. So bleiben
  // alte Links und gemerkte Wörter gültig, wenn sich eine Schreibweise ändert.
  function aehnlichesWort(w) {
    const s = eng(w);
    for (const e of woerter.values()) if (eng(e.wort) === s) return e;
    return null;
  }

  function wortAusAdresse() {
    const roh = location.hash.slice(1);
    if (!roh) return { e: null, roh: '' };
    let w;
    try { w = decodeURIComponent(roh); } catch (_) { w = roh; }
    const kleinWort = w.trim().toLowerCase();
    // auch Oberbegriffe („#Freude“) und andere Großschreibung zulassen
    const e = woerter.get(w) || woerter.get(kleinWort) ||
      wurzeln.find((r) => r.oberbegriff.toLowerCase() === kleinWort) || aehnlichesWort(w);
    return { e, roh: w };
  }

  function adresseLesen() {
    const { e, roh } = wortAusAdresse();
    letzteAdresse = location.hash;
    if (e) {
      if (e !== gehalten) springeZu(e, true);
    } else if (roh) {
      zeigeHinweis(t('hinweis_unbekannt', { wort: roh }));
      adresseAktualisieren();
    } else if (gehalten) {
      zuruecksetzen();
    }
  }

  // Geteilt wird die eigene Seite des Wortes: Nur dort zeigt die Vorschau im
  // Messenger das Wort selbst. (Gleiche Regel wie wort_adresse in build.py)
  function linkFuer(e) {
    const adresse = e.wort.toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return new URL(`${SPRACHE.wort_ordner}/${adresse}/`, location.href.split(/[?#]/)[0]).href;
  }

  // Teilen: auf dem Handy das Teilen-Menü des Systems, sonst Link kopieren
  function teilen(e) {
    const url = linkFuer(e);
    if (touchGeraet && navigator.share) {
      navigator.share({ title: t('teilen_titel', { wort: e.wort }), text: t('teilen_text', { wort: e.wort }), url })
        .catch(() => { /* abgebrochen */ });
      return;
    }
    kopieren(url, t('link_kopiert', { wort: e.wort }));
  }

  // Zufallswort: ohne die zuletzt gezogenen und ohne Wörter mit Hilfe-Hinweis,
  // auf die niemand unvorbereitet stoßen soll
  const zuletztGezogen = [];
  function zufallswort() {
    const auswahl = [...woerter.values()].filter((e) => e.ebene > 1 && e !== tafelWort &&
      !zuletztGezogen.includes(e) && !ERKLAERUNGEN[e.wort]?.hilfe);
    const e = auswahl[Math.floor(Math.random() * auswahl.length)];
    if (!e) return;
    zuletztGezogen.push(e);
    if (zuletztGezogen.length > 50) zuletztGezogen.shift();
    springeZu(e, true);
  }

  function zuruecksetzen() {
    clearTimeout(aufklappTimer);
    leisteOeffnen(false);
    gehalten = hover = tafelWort = null;
    pfad = [];
    for (const k of knoten.values()) k.fest = false;
    synchronisieren();
  }

  let hinweisTimer = 0;
  // Kurze Meldung unten; optional mit Knopf (z. B. „Rückgängig“)
  function zeigeHinweis(meldung, knopfText, aktion) {
    hinweis.textContent = meldung;
    if (knopfText) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hinweis-knopf';
      b.textContent = knopfText;
      b.addEventListener('click', () => { aktion(); hinweis.classList.remove('zeigen'); });
      hinweis.append(' ', b);
    }
    hinweis.classList.toggle('mit-knopf', !!knopfText);
    hinweis.classList.add('zeigen');
    clearTimeout(hinweisTimer);
    hinweisTimer = setTimeout(() => hinweis.classList.remove('zeigen'), knopfText ? 5000 : 1800);
  }

  function kopieren(wort, meldung = t('wort_kopiert', { wort })) {
    const fertig = () => zeigeHinweis(meldung);
    const ersatz = () => {
      const feld = document.createElement('textarea');
      feld.value = wort;
      feld.style.position = 'fixed';
      feld.style.opacity = '0';
      document.body.appendChild(feld);
      feld.select();
      try { document.execCommand('copy'); fertig(); } catch (_) { /* nichts */ }
      feld.remove();
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(wort).then(fertig, ersatz);
    } else {
      ersatz();
    }
  }

  // ---------------------------------------------------------------
  // Hervorhebung und Linien
  // ---------------------------------------------------------------
  function zustandAktualisieren() {
    const imPfad = new Set(pfad);
    const f = fokus();
    for (const k of knoten.values()) {
      const e = k.e;
      const aktiv = f === e;
      const w = f && !aktiv ? f.verwandte.get(e.wort) : undefined;
      const verwandt = w !== undefined;
      k.el.classList.toggle('aktiv', aktiv);
      k.el.classList.toggle('gehalten', gehalten === e);
      k.el.setAttribute('aria-pressed', gehalten === e ? 'true' : 'false');
      k.el.classList.toggle('verwandt', verwandt);
      k.el.classList.toggle('gedimmt', !!f && !aktiv && !verwandt);
      k.el.classList.toggle('im-pfad', imPfad.has(e) && !aktiv);
      if (verwandt) k.marke.textContent = zahl(w);
    }
    linienAbgleichen();
  }

  function linienAbgleichen() {
    const soll = new Map();
    const da = (e) => {
      const k = knoten.get(e.wort);
      return k && !k.geht;
    };
    // Baumlinien: jedes sichtbare Wort mit seinem Elternwort
    for (const k of knoten.values()) {
      if (k.geht || !k.e.eltern || !da(k.e.eltern)) continue;
      soll.set(`${k.e.eltern.wort}|${k.e.wort}`, { a: k.e.eltern, b: k.e, quer: false });
    }
    // Querverbindungen: vom Wort im Fokus zu allen sichtbaren Verwandten
    const f = fokus();
    if (f && da(f)) {
      for (const [wort] of f.verwandte) {
        const v = woerter.get(wort);
        if (!v || !da(v)) continue;
        const s1 = `${f.wort}|${wort}`, s2 = `${wort}|${f.wort}`;
        if (soll.has(s1) || soll.has(s2)) continue;
        soll.set(s1, { a: f, b: v, quer: true });
      }
    }

    for (const [schluessel, d] of soll) {
      let l = linien.get(schluessel);
      if (!l) {
        // Baumlinien gerade, Querverbindungen leicht gebogen (laufen so nicht durch Wörter)
        const el = document.createElementNS(SVGNS, d.quer ? 'path' : 'line');
        el.setAttribute('class', d.quer ? 'linie quer' : 'linie');
        linieFaerben(el, wert(d.a, d.b));
        svg.appendChild(el);
        l = { ...d, el, geht: false, gehtSeit: 0 };
        linien.set(schluessel, l);
        linieSetzen(l);
        requestAnimationFrame(() => {
          if (!l.geht) l.el.classList.add('sichtbar');
        });
      } else if (l.geht) {
        l.geht = false;
        l.el.classList.add('sichtbar');
      }
    }
    for (const [schluessel, l] of linien) {
      if (!soll.has(schluessel) && !l.geht) {
        l.geht = true;
        l.gehtSeit = performance.now();
        l.el.classList.remove('sichtbar');
      }
      const beteiligt = f && (l.a === f || l.b === f);
      l.el.classList.toggle('gedimmt', !!f && !beteiligt);
    }
    adresseAktualisieren();
    anstossen(0);
  }

  function linieSetzen(l) {
    const a = knoten.get(l.a.wort), b = knoten.get(l.b.wort);
    if (!a || !b) return;
    if (l.quer) {
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const dx = b.x - a.x, dy = b.y - a.y;
      const cx = mx - dy * 0.22, cy = my + dx * 0.22;
      l.el.setAttribute('d', `M${a.x.toFixed(1)},${a.y.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`);
      return;
    }
    l.el.setAttribute('x1', a.x.toFixed(1));
    l.el.setAttribute('y1', a.y.toFixed(1));
    l.el.setAttribute('x2', b.x.toFixed(1));
    l.el.setAttribute('y2', b.y.toFixed(1));
  }

  // ---------------------------------------------------------------
  // Anordnung: kleine Kräfte-Simulation
  // ---------------------------------------------------------------
  let RAND_X = 14, RAND_Y = 9; // Mindestabstand zwischen Wörtern (siehe masseLesen)
  let alpha = 0;
  let laeuft = false;
  let letztesBild = 0; // Zeitpunkt des letzten Bildes (siehe schritt)
  let nachschub = 0; // so viele Schritte darf platzSchaffen das Netz noch wach halten

  // Abstand entlang der Richtung (ux, uy), ab dem sich zwei Wörter nicht berühren
  function freiAbstand(a, b, ux, uy, extraX = RAND_X, extraY = RAND_Y) {
    const sx = (a.w + b.w) / 2 + extraX;
    const sy = (a.h + b.h) / 2 + extraY;
    const ax = Math.abs(ux), ay = Math.abs(uy);
    return Math.min(ax > 1e-6 ? sx / ax : Infinity, ay > 1e-6 ? sy / ay : Infinity);
  }

  // Liegt der zuletzt aufgeklappte Zweig (Wort + Unterbegriffe) teilweise außerhalb
  // des Bildes, wird das ganze aufgeklappte Netz sanft verschoben.
  function platzSchaffen() {
    if (handyFokus()) {
      // Handy ab Ebene 2: Die Gruppe wird direkt platziert (siehe simulieren)
      verschiebung.x *= 0.9;
      verschiebung.y *= 0.9;
      return;
    }
    // auch der Kreis um einen aufgeklappten Oberbegriff zählt als Gruppe
    const gruppe = offeneZweige().pop();
    if (!gruppe || !knoten.has(gruppe.wort)) {
      // nichts aufgeklappt: zurück in die Ausgangslage, bis sie erreicht ist
      verschiebung.x *= 0.92;
      verschiebung.y *= 0.92;
      if (Math.abs(verschiebung.x) + Math.abs(verschiebung.y) > 0.5) alpha = Math.max(alpha, 0.1);
      else verschiebung.x = verschiebung.y = 0;
      return;
    }
    const mitglieder = [gruppe, ...gruppe.kinder]
      .map((e) => knoten.get(e.wort))
      .filter((k) => k && !k.geht);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const k of mitglieder) {
      const x = k.fest ? k.x : k.tx, y = k.fest ? k.y : k.ty;
      x0 = Math.min(x0, x - k.w / 2); x1 = Math.max(x1, x + k.w / 2);
      y0 = Math.min(y0, y - k.h / 2); y1 = Math.max(y1, y + k.h / 2);
    }
    const { links, rechts, oben, unten } = raender();
    const noetig = (a0, a1, r0, r1) => {
      if (a1 - a0 > r1 - r0) return (r0 + r1) / 2 - (a0 + a1) / 2;
      if (a0 < r0) return r0 - a0;
      if (a1 > r1) return r1 - a1;
      return 0;
    };
    let dx = noetig(x0, x1, links, rechts);
    let dy = noetig(y0, y1, oben, unten);
    // Passt der Zweig, gleitet das Netz zurück Richtung Mitte, aber nur so weit,
    // dass der Zweig im Bild bleibt.
    const zurueck = (v, a0, a1, r0, r1) => {
      const schritt = -v; // wird unten noch mit 0.05 multipliziert
      return schritt < 0 ? Math.max(schritt, (r0 - a0) / 0.05) : Math.min(schritt, (r1 - a1) / 0.05);
    };
    if (dx === 0) dx = zurueck(verschiebung.x, x0, x1, links, rechts);
    if (dy === 0) dy = zurueck(verschiebung.y, y0, y1, oben, unten);
    const alt = { ...verschiebung };
    // Handy: Das Netz darf beliebig weit aus dem Bild rücken (die Vorfahren dürfen
    // verschwinden), Hauptsache, die aktuelle Gruppe ist ganz zu sehen.
    const grenze = klein ? 0.6 : 0.32;
    verschiebung.x = Math.max(-W * grenze, Math.min(W * grenze, verschiebung.x + dx * 0.05));
    verschiebung.y = Math.max(-H * grenze, Math.min(H * grenze, verschiebung.y + dy * 0.05));
    // Nur begrenzt lange wach halten: Ziel und Rand können sich gegenseitig
    // hin- und herschieben, dann käme das Netz sonst nie zur Ruhe.
    if (nachschub > 0 && Math.abs(verschiebung.x - alt.x) + Math.abs(verschiebung.y - alt.y) > 0.3) {
      alpha = Math.max(alpha, 0.25);
    }
  }

  // Lage eines Kindes relativ zu seinem Elternwort (Ziel im Fächer)
  function versatz(p, k) {
    const ux = Math.cos(k.winkel), uy = Math.sin(k.winkel);
    const d = Math.max(freiAbstand(p, k, ux, uy, 0, 0) + k.abstand, k.mindestAbstand || 0);
    // Hochformat (Handy): den Kreis um den Oberbegriff zur Ellipse strecken,
    // damit er die Höhe nutzt statt seitlich aus dem Bild zu ragen
    const hoch = klein && !p.e.eltern && H > W * 1.2;
    return {
      x: ux * d * (hoch ? 0.8 : 1),
      y: uy * d * (hoch ? Math.min(1.45, (H / W) * 0.8) : 1),
    };
  }

  // Handy: das tiefste aufgeklappte Wort unterhalb der Oberbegriffe und seine Vorfahren
  function handyFokus() {
    if (!klein) return null;
    const tief = offeneZweige().pop();
    if (!tief?.eltern) return null;
    const k = knoten.get(tief.wort);
    if (!k || k.geht) return null;
    return { k, vorfahren: new Set(kette(tief).slice(0, -1)) };
  }

  // Wohin das Wort muss, damit es mitsamt Unterbegriffen mittig in der freien Fläche steht
  function gruppenZiel(pk) {
    let x0 = -pk.w / 2, x1 = pk.w / 2, y0 = -pk.h / 2, y1 = pk.h / 2;
    for (const c of pk.e.kinder) {
      const k = knoten.get(c.wort);
      if (!k || k.geht || k.winkel === null) continue;
      const v = versatz(pk, k);
      x0 = Math.min(x0, v.x - k.w / 2); x1 = Math.max(x1, v.x + k.w / 2);
      y0 = Math.min(y0, v.y - k.h / 2); y1 = Math.max(y1, v.y + k.h / 2);
    }
    const r = raender();
    return { x: (r.links + r.rechts) / 2 - (x0 + x1) / 2, y: (r.oben + r.unten) / 2 - (y0 + y1) / 2 };
  }

  function simulieren() {
    const aktive = [];
    for (const k of knoten.values()) {
      if (k.geht) {
        // zurück zum Elternwort gleiten
        const p = k.e.eltern && knoten.get(k.e.eltern.wort);
        if (p) {
          k.x += (p.x - k.x) * 0.16;
          k.y += (p.y - k.y) * 0.16;
        }
        continue;
      }
      aktive.push(k);
    }

    // Handy ab Ebene 2: Das tiefste aufgeklappte Wort wird direkt so platziert, dass
    // seine Gruppe mittig im Bild steht; die Vorfahren hängen sich hinten an.
    const hand = handyFokus();
    const tiefZiel = hand ? gruppenZiel(hand.k) : null;

    // Zielpunkte: Oberbegriffe zu ihrem Platz, Kinder in ihren Fächer
    for (const k of aktive) {
      if (k.fest) continue;
      let tx, ty, kraft;
      const p = k.e.eltern && knoten.get(k.e.eltern.wort);
      const kindImPfad = hand && hand.vorfahren.has(k.e)
        ? knoten.get(pfad[pfad.indexOf(k.e) + 1].wort) : null;
      if (hand && k === hand.k) {
        tx = tiefZiel.x; ty = tiefZiel.y; kraft = 0.08;
      } else if (kindImPfad && kindImPfad.winkel !== null) {
        const v = versatz(k, kindImPfad);
        tx = kindImPfad.x - v.x; ty = kindImPfad.y - v.y; kraft = 0.08;
      } else if (!p || k.winkel === null) {
        const h = heimat(k.e);
        tx = h.x; ty = h.y; kraft = 0.06;
      } else {
        const v = versatz(p, k);
        tx = p.x + v.x; ty = p.y + v.y; kraft = 0.07;
      }
      k.tx = tx; k.ty = ty;
      k.vx += (tx - k.x) * kraft * alpha;
      k.vy += (ty - k.y) * kraft * alpha;
    }
    platzSchaffen();

    // leichte Abstoßung, damit sich Gruppen nicht ineinander schieben
    for (let i = 0; i < aktive.length; i++) {
      for (let j = i + 1; j < aktive.length; j++) {
        const a = aktive[i], b = aktive[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > 260 * 260) continue;
        const d = Math.sqrt(d2) || 1;
        const f = (1400 / Math.max(d2, 900)) * alpha;
        const fx = (dx / d) * f, fy = (dy / d) * f;
        if (!a.fest) { a.vx -= fx; a.vy -= fy; }
        if (!b.fest) { b.vx += fx; b.vy += fy; }
      }
    }

    for (const k of aktive) {
      if (k.fest) { k.vx = k.vy = 0; continue; }
      k.vx *= 0.62;
      k.vy *= 0.62;
      k.x += k.vx;
      k.y += k.vy;
    }

    // Überlappungen auflösen (sanft begrenzt, damit nichts springt)
    for (let runde = 0; runde < 3; runde++) {
      for (let i = 0; i < aktive.length; i++) {
        for (let j = i + 1; j < aktive.length; j++) {
          const a = aktive[i], b = aktive[j];
          if (a.fest && b.fest) continue;
          let dx = b.x - a.x, dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          if (d < 0.01) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d = Math.hypot(dx, dy); }
          const ux = dx / d, uy = dy / d;
          const s = freiAbstand(a, b, ux, uy);
          if (d >= s) continue;
          const schub = Math.min(s - d, 5);
          if (a.fest) { b.x += ux * schub; b.y += uy * schub; }
          else if (b.fest) { a.x -= ux * schub; a.y -= uy * schub; }
          else {
            a.x -= ux * schub / 2; a.y -= uy * schub / 2;
            b.x += ux * schub / 2; b.y += uy * schub / 2;
          }
        }
      }
    }

    // im sichtbaren Bereich halten (oben Platz für die Überschrift, unten für die Legende)
    const rx = klein ? 6 : 16, oben = klein ? schmalOben : kopfUnten + 11, unten = klein ? schmalUnten : 64;
    const zug = klein ? 0.6 : 0.3; // auf dem Handy fester an den Rand gebunden
    // Handy: Die Vorfahren der tiefsten Gruppe dürfen aus dem Bild rücken. Hielte man
    // sie am Rand fest, könnte die Gruppe selbst nicht in die Mitte gleiten.
    for (const k of aktive) {
      if (k.fest || (hand && hand.vorfahren.has(k.e))) continue;
      const minX = rx + k.w / 2, maxX = W - rx - k.w / 2;
      const minY = oben + k.h / 2, maxY = H - unten - k.h / 2;
      if (k.x < minX) k.x += (minX - k.x) * zug;
      if (k.x > maxX) k.x += (maxX - k.x) * zug;
      if (k.y < minY) k.y += (minY - k.y) * zug;
      if (k.y > maxY) k.y += (maxY - k.y) * zug;
      // Der Zug allein lässt Wörter beim Aufklappen über den Rand hinausschießen.
      // Darum ist kurz vor Titel, Legende und Fensterkante endgültig Schluss.
      const fx = Math.max(minX - (klein ? 4 : 12), Math.min(maxX + (klein ? 4 : 12), k.x));
      const fy = Math.max(minY - (klein ? 2 : 8), Math.min(maxY + (klein ? 2 : 20), k.y));
      if (fx !== k.x) { k.x = fx; k.vx = 0; }
      if (fy !== k.y) { k.y = fy; k.vy = 0; }
    }
  }

  function zeichnen() {
    for (const k of knoten.values()) {
      k.el.style.transform = `translate(${(k.x - k.w / 2).toFixed(1)}px, ${(k.y - k.h / 2).toFixed(1)}px)`;
    }
    for (const l of linien.values()) linieSetzen(l);
  }

  function aufraeumen(jetzt) {
    let offen = false;
    for (const [wort, k] of knoten) {
      if (!k.geht) continue;
      if (jetzt - k.gehtSeit > 450) {
        k.el.remove();
        knoten.delete(wort);
      } else offen = true;
    }
    for (const [schluessel, l] of linien) {
      if (!l.geht) continue;
      const weg = !knoten.has(l.a.wort) || !knoten.has(l.b.wort);
      if (weg || jetzt - l.gehtSeit > 550) {
        l.el.remove();
        linien.delete(schluessel);
      } else offen = true;
    }
    return offen;
  }

  function anstossen(a) {
    alpha = Math.max(alpha, a);
    nachschub = 420;
    if (!laeuft) {
      laeuft = true;
      letztesBild = 0;
      requestAnimationFrame(schritt);
    }
  }

  function schritt(jetzt) {
    // Kommen die Bilder langsam (schwaches Gerät), mehrere Schritte pro Bild rechnen,
    // damit das Netz trotzdem in derselben Zeit an seinem Platz ist.
    const schritte = letztesBild ? Math.max(1, Math.min(5, Math.round((jetzt - letztesBild) / 16.7))) : 1;
    letztesBild = jetzt;
    let fliegen = false;
    for (let i = 0; i < schritte; i++) {
      fliegen = false;
      for (const k of knoten.values()) {
        if (k.fliegt > 0 && --k.fliegt === 0) k.el.classList.remove('fliegt');
        if (k.fliegt > 0) fliegen = true;
        if (k.fest && k.festRest > 0 && --k.festRest === 0) k.fest = false;
      }
      simulieren();
      if (nachschub > 0) nachschub--;
      alpha *= 0.982;
    }
    zeichnen();
    const offen = aufraeumen(jetzt) || fliegen;
    if (alpha > 0.01 || offen) {
      requestAnimationFrame(schritt);
    } else {
      alpha = 0;
      laeuft = false;
    }
  }

  // ---------------------------------------------------------------
  // Infotafel
  // ---------------------------------------------------------------
  // Ohne Angabe wird das gezeigte Wort neu aufgebaut
  function tafelZeigen(e = tafelWort) {
    tafelWort = e;
    if (!e) {
      if (tafel.querySelector('.tafel-leer')) return; // Anleitung steht schon da
      tafel.innerHTML = `
        <div class="tafel-leer">
          <h2>${t('hilfe_titel')}</h2>
          ${touchGeraet ? t('hilfe_touch_html') : t('hilfe_maus_html')}
          <button type="button" class="tafel-knopf" data-aktion="zufall">${t('knopf_zufall')}</button>
        </div>`;
      return;
    }
    tafel.style.setProperty('--farbe', e.farbe);
    const k = kette(e);
    // Pfad als „Brotkrumen“: jedes Wort davor springt per Klick dorthin zurück
    const pfadHtml = k.map((x, i) => {
      const name = escapen(i === 0 ? x.oberbegriff : x.wort);
      return i === k.length - 1 ? name
        : `<button type="button" class="krume" data-wort="${escapen(x.wort)}">${name}</button>`;
    }).join(' › ');
    const verwandte = [...e.verwandte].sort((a, b) => b[1] - a[1]);
    const zeilen = verwandte.map(([wort, w]) => {
      const kn = knoten.get(wort);
      const sichtbar = kn && !kn.geht;
      return `<li class="${sichtbar ? '' : 'ausgeblendet'}" data-wort="${escapen(wort)}"
          title="${sichtbar ? t('liste_springen') : t('liste_ausgeblendet')}">
          <span>${escapen(wort)}</span>
          <span class="balken"><span style="width:${Math.round(w * 100)}%"></span></span>
          <span class="zahl">${zahl(w)}</span>
        </li>`;
    }).join('');
    const genauer = e.kinder.length
      ? t(e.kinder.length === 1 ? 'genauer_eins' : 'genauer_viele', { n: e.kinder.length })
      : t('genauer_keine');

    const gemerkt = merkliste.includes(e.wort);
    const status = touchGeraet ? '' : gehalten === e
      ? `<div class="tafel-status gehalten">
           <span>${t('status_festgehalten')}</span>
           <button type="button" class="tafel-knopf leise" data-aktion="loesen">${t('knopf_loesen')}</button>
         </div>`
      : `<div class="tafel-status">${gehalten
          ? t('status_gehalten_html', { wort: escapen(gehalten.wort) })
          : t('status_klick')}</div>`;

    tafel.innerHTML = `
      ${status}
      <div class="tafel-kategorie">${t('kategorie', { oberbegriff: escapen(e.oberbegriff), ebene: e.ebene })}</div>
      <div class="tafel-wort">${escapen(e.wort)}</div>
      <div class="tafel-pfad">${pfadHtml}<br>${genauer}</div>
      ${erklaerungHtml(e)}
      <div class="tafel-knoepfe">
        <button type="button" class="tafel-knopf" data-aktion="kopieren">${t('knopf_kopieren')}</button>
        <button type="button" class="tafel-knopf" data-aktion="teilen">${t('knopf_teilen')}</button>
        <button type="button" class="tafel-knopf merken${gemerkt ? ' an' : ''}" data-aktion="merken"
                aria-pressed="${gemerkt}">${t(gemerkt ? 'knopf_gemerkt' : 'knopf_merken')}</button>
      </div>
      <div class="tafel-abschnitt">${t('verwandte_titel', { n: verwandte.length })}</div>
      <ul class="verwandte-liste">${zeilen || `<li class="ausgeblendet">${t('verwandte_keine')}</li>`}</ul>
      <div class="tafel-fuss">${t('tafel_fuss')}</div>`;
  }

  // ---------------------------------------------------------------
  // Merkliste: Wörter beim Stöbern sammeln, bleibt im Browser gespeichert
  // ---------------------------------------------------------------
  const MERK_SCHLUESSEL = SPRACHE.speicher_schluessel;
  function merklisteLesen(roh) {
    try {
      const liste = JSON.parse(roh || '[]');
      return Array.isArray(liste) ? liste.filter((w) => typeof w === 'string') : [];
    } catch (_) { return []; } // kaputter Eintrag: leer anfangen
  }
  let merkliste = [];
  try { merkliste = merklisteLesen(localStorage.getItem(MERK_SCHLUESSEL)); } catch (_) { /* Speicher gesperrt */ }
  const merkRahmen = document.getElementById('merkliste');

  function merklisteSetzen(liste) {
    merkliste = liste;
    try { localStorage.setItem(MERK_SCHLUESSEL, JSON.stringify(merkliste)); } catch (_) { /* privat-Modus */ }
    merklisteZeigen();
    tafelZeigen();
  }

  function merkenUmschalten(e) {
    const da = merkliste.includes(e.wort);
    merklisteSetzen(da ? merkliste.filter((w) => w !== e.wort) : [...merkliste, e.wort]);
    zeigeHinweis(t(da ? 'merk_entfernt' : 'merk_gemerkt', { wort: e.wort }));
  }

  function merklisteZeigen() {
    // nur Wörter, die es (noch) gibt
    merkliste = merkliste.filter((w) => woerter.has(w));
    for (const k of knoten.values()) k.el.classList.toggle('gemerkt', merkliste.includes(k.e.wort));
    merkRahmen.hidden = merkliste.length === 0;
    const chips = merkliste.map((w) => {
      const e = woerter.get(w);
      return `<li style="--farbe:${e.farbe}">
          <button type="button" class="merk-wort" data-wort="${escapen(w)}" title="${t('merk_springen', { wort: escapen(w) })}">${escapen(w)}</button>
          <button type="button" class="merk-weg" data-weg="${escapen(w)}" aria-label="${t('merk_entfernen', { wort: escapen(w) })}">×</button>
        </li>`;
    }).join('');
    merkRahmen.innerHTML = `
      <div class="merk-kopf">
        <span>${t('merk_titel')} <span class="merk-zahl">${merkliste.length}</span></span>
        <span class="merk-aktionen">
          <button type="button" class="tafel-knopf leise" data-merk="kopieren" title="${t('merk_kopieren_titel')}">${t('merk_kopieren')}</button>
          <button type="button" class="tafel-knopf leise" data-merk="leeren">${t('merk_leeren')}</button>
        </span>
      </div>
      <ul class="merk-liste">${chips}</ul>`;
  }

  function merklisteEinrichten() {
    merklisteZeigen();
    merkRahmen.addEventListener('click', (ev) => {
      const wort = ev.target.closest('.merk-wort');
      if (wort) { springeZu(woerter.get(wort.dataset.wort)); return; }
      const weg = ev.target.closest('.merk-weg');
      if (weg) { merkenUmschalten(woerter.get(weg.dataset.weg)); return; }
      const aktion = ev.target.closest('[data-merk]')?.dataset.merk;
      if (aktion === 'kopieren') {
        kopieren(merkliste.join(', '), t(merkliste.length === 1 ? 'merk_kopiert_eins' : 'merk_kopiert_viele', { n: merkliste.length }));
      } else if (aktion === 'leeren') {
        const vorher = merkliste;
        merklisteSetzen([]);
        zeigeHinweis(t('merk_geleert'), t('rueckgaengig'), () => merklisteSetzen(vorher));
      }
    });
    // in anderem Tab geändert
    window.addEventListener('storage', (ev) => {
      if (ev.key !== MERK_SCHLUESSEL) return;
      merkliste = merklisteLesen(ev.newValue);
      merklisteZeigen();
      tafelZeigen();
    });
  }

  // ---------------------------------------------------------------
  // Tastatur: Pfeiltasten springen zum nächsten sichtbaren Wort in der Richtung.
  // Das Fokussieren wirkt wie Hovern, also klappt das Wort auch auf.
  // ---------------------------------------------------------------
  const PFEILE = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };

  function fokussiertesWort() {
    for (const k of knoten.values()) if (k.el === document.activeElement) return k.e;
    return null;
  }

  function pfeilWandern(dx, dy) {
    const e = fokussiertesWort();
    const von = e && knoten.get(e.wort);
    if (!von) {
      // noch nichts im Fokus: beim gewählten Wort oder beim ersten Oberbegriff anfangen
      knoten.get((fokus() || wurzeln[0]).wort)?.el.focus();
      return;
    }
    let beste = null;
    let kuerzester = Infinity;
    for (const k of knoten.values()) {
      if (k === von || k.geht) continue;
      const vx = k.x - von.x;
      const vy = k.y - von.y;
      const entlang = vx * dx + vy * dy;
      if (entlang <= 4) continue;
      const quer = Math.abs(vx * dy - vy * dx);
      if (quer > entlang * 1.8) continue; // etwa ±60° um die Richtung
      const weg = entlang + quer * 2;
      if (weg < kuerzester) { kuerzester = weg; beste = k; }
    }
    if (beste) beste.el.focus();
  }

  // Bedeutung und Beispielsatz (aus erklaerungen.json, nicht für jedes Wort vorhanden)
  function erklaerungHtml(e) {
    const x = ERKLAERUNGEN[e.wort];
    if (!x) return '';
    // das Wort im Beispielsatz hervorheben (auch gebeugt: „bangem“, „gebrochener“)
    const stamm = e.wort.replace(/(e|en|er|es|em)$/, '');
    const beispiel = escapen(x.beispiel || '').replace(
      new RegExp(`(^|[^\\p{L}])(${stamm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\p{L}*)`, 'iu'),
      '$1<em>$2</em>');
    return `<div class="tafel-erklaerung">
        ${x.bedeutung ? `<p class="tafel-bedeutung">${escapen(x.bedeutung)}</p>` : ''}
        ${x.beispiel ? `<p class="tafel-beispiel">${t('zitat', { text: beispiel })}</p>` : ''}
      </div>
      ${x.hilfe ? `<div class="tafel-hilfe">
        <p>${escapen(x.hilfe)}</p>
        <p class="tafel-hilfe-wege">${t('hilfe_wege_html')}</p>
      </div>` : ''}`;
  }

  function escapen(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  // ---------------------------------------------------------------
  // Suche
  // ---------------------------------------------------------------
  // Groß-/Kleinschreibung und Umlaute egal: „wehmutig“ findet „wehmütig“.
  // (Die Zeichenzahl bleibt dabei gleich, das braucht die Hervorhebung.)
  // Bindestrich und Leerzeichen gelten als gleich: „fed up“ findet auch „fed-up“
  function normal(s) {
    return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[-\u2010-\u2013]/g, ' ');
  }
  // … und ganz ohne Trennung: „lighthearted“ findet „light-hearted“
  function eng(s) { return normal(s).replace(/\s+/g, ''); }
  // Ende des Treffers im Wort, wenn „laenge“ Zeichen ohne Trennzeichen passen
  function engesEnde(wort, laenge) {
    let i = 0;
    for (const n = normal(wort); i < n.length && laenge > 0; i++) if (n[i] !== ' ') laenge--;
    return i;
  }
  const suchIndex = [];
  const MAX_TREFFER = 8;
  let treffer = [];
  let markiert = 0;

  function suchIndexBauen() {
    const neu = (e, text, umweg = false) =>
      suchIndex.push({ e, text, umweg, normal: normal(text), eng: eng(text) });
    for (const e of woerter.values()) neu(e, e.wort);
    // Oberbegriffe auch unter ihrem Namen („Freude“ → freudig)
    for (const w of wurzeln) neu(w, w.oberbegriff);
    // Weitere Suchbegriffe, z. B. Hauptwörter („anxiety“ → anxious)
    for (const [wort, liste] of Object.entries(window.EMOTIONEN_SUCHWOERTER || {})) {
      const e = woerter.get(wort);
      if (e) for (const a of liste) neu(e, a, true);
    }
  }

  // Reihenfolge: genauer Treffer, dann Wortanfang, dann irgendwo im Wort, jeweils
  // vor den weiteren Suchbegriffen (die nur ab dem Wortanfang zählen);
  // innerhalb davon allgemeinere Wörter (niedrigere Ebene) zuerst.
  function suchen(eingabe) {
    const direkt = sucheGenau(eingabe);
    if (direkt.gesamt) return direkt;
    // Nichts gefunden: Füllwörter weglassen („ich bin traurig“ → „traurig“) …
    const fuell = t('suche_fuellwoerter').split(' ');
    const kern = eingabe.toLowerCase().split(/[\s,.!?]+/).filter((w) => w && !fuell.includes(w)).join(' ');
    // … und ausgeschriebene Umlaute zulassen („wuetend“ → „wütend“)
    // (das „ue“ in „sauer“ oder „neue“ ist kein Umlaut)
    const umlaute = kern.replace(/(aeu)e|([aeq]ue)|([aou])e/g, (_, aeue, kein, vokal) => (aeue ? 'aue' : kein || vokal));
    for (const versuch of [kern, umlaute.replace(/ss/g, 'ß'), umlaute]) {
      const r = sucheGenau(versuch);
      if (r.gesamt) return r;
    }
    return direkt;
  }

  function sucheGenau(eingabe) {
    const q = normal(eingabe).trim();
    if (!q) return { liste: [], gesamt: 0 };
    const qEng = eng(eingabe);
    const beste = new Map();
    for (const s of suchIndex) {
      let pos = s.normal.indexOf(q);
      let laenge = q.length;
      if (pos !== 0 && qEng && s.eng.startsWith(qEng)) {
        pos = 0;
        laenge = engesEnde(s.text, qEng.length);
      }
      if (pos < 0 || (s.umweg && pos > 0)) continue;
      const rang = (pos > 0 ? 4 : laenge === s.normal.length ? 0 : 2) + (s.umweg ? 1 : 0);
      const alt = beste.get(s.e);
      if (!alt || rang < alt.rang) beste.set(s.e, { e: s.e, text: s.text, pos, laenge, rang, umweg: s.umweg });
    }
    const alle = [...beste.values()].sort((a, b) =>
      a.rang - b.rang || a.e.ebene - b.e.ebene || a.text.localeCompare(b.text, 'de'));
    return { liste: alle.slice(0, MAX_TREFFER), gesamt: alle.length };
  }

  function trefferZeigen() {
    const eingabe = sucheFeld.value;
    if (!eingabe.trim()) return listeSchliessen();
    const { liste, gesamt } = suchen(eingabe);
    treffer = liste;
    markiert = 0;
    if (!liste.length) {
      sucheListe.innerHTML = `<li class="leer">${t('suche_leer')}</li>`;
    } else {
      sucheListe.innerHTML = liste.map((x, i) => {
        const vor = escapen(x.text.slice(0, x.pos));
        const mitte = escapen(x.text.slice(x.pos, x.pos + x.laenge));
        const nach = escapen(x.text.slice(x.pos + x.laenge));
        const ort = x.e.ebene === 1
          ? (x.text === x.e.oberbegriff ? t('suche_oberbegriff_wort', { wort: escapen(x.e.wort) }) : t('suche_oberbegriff'))
          : t('kategorie', { oberbegriff: escapen(x.e.oberbegriff), ebene: x.e.ebene });
        return `<li role="option" id="treffer-${i}" data-i="${i}" style="--farbe:${x.e.farbe}">
            <span class="treffer-wort">${x.umweg
              ? `${escapen(x.e.wort)} <small>${vor}<mark>${mitte}</mark>${nach}</small>`
              : `${vor}<mark>${mitte}</mark>${nach}`}</span>
            <span class="treffer-ort">${ort}</span>
          </li>`;
      }).join('') + (gesamt > liste.length
        ? `<li class="mehr">${t('suche_mehr', { n: gesamt - liste.length })}</li>` : '');
    }
    sucheListe.hidden = false;
    sucheFeld.setAttribute('aria-expanded', 'true');
    markierungSetzen(0);
  }

  function markierungSetzen(i) {
    if (!treffer.length) return;
    markiert = (i + treffer.length) % treffer.length;
    for (const li of sucheListe.querySelectorAll('li[data-i]')) {
      li.classList.toggle('markiert', Number(li.dataset.i) === markiert);
    }
    sucheFeld.setAttribute('aria-activedescendant', `treffer-${markiert}`);
  }

  function listeSchliessen() {
    sucheListe.hidden = true;
    sucheListe.innerHTML = '';
    treffer = [];
    sucheFeld.setAttribute('aria-expanded', 'false');
    sucheFeld.removeAttribute('aria-activedescendant');
  }

  function trefferWaehlen(i) {
    const x = treffer[i];
    if (!x) return;
    sucheFeld.value = '';
    listeSchliessen();
    sucheFeld.blur();
    springeZu(x.e);
  }

  function sucheEinrichten() {
    suchIndexBauen();
    sucheFeld.addEventListener('input', trefferZeigen);
    sucheFeld.addEventListener('focus', () => {
      leisteOeffnen(true);
      if (sucheFeld.value.trim()) trefferZeigen();
    });
    sucheFeld.addEventListener('blur', () => setTimeout(listeSchliessen, 120));
    sucheFeld.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') { ev.preventDefault(); markierungSetzen(markiert + 1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); markierungSetzen(markiert - 1); }
      else if (ev.key === 'Enter') { ev.preventDefault(); trefferWaehlen(markiert); }
      else if (ev.key === 'Escape') {
        // Esc leert erst das Feld, beim zweiten Mal verlässt es die Suche
        ev.stopPropagation();
        if (sucheFeld.value) { sucheFeld.value = ''; listeSchliessen(); } else sucheFeld.blur();
      }
    });
    // mousedown statt click, damit das Feld nicht vorher den Fokus verliert
    sucheListe.addEventListener('mousedown', (ev) => {
      const li = ev.target.closest('li[data-i]');
      if (!li) return;
      ev.preventDefault();
      trefferWaehlen(Number(li.dataset.i));
    });
    sucheListe.addEventListener('mousemove', (ev) => {
      const li = ev.target.closest('li[data-i]');
      if (li && Number(li.dataset.i) !== markiert) markierungSetzen(Number(li.dataset.i));
    });
  }

  // Griff der Leiste: Antippen klappt auf und zu, Wischen nach oben oder unten auch.
  function leisteEinrichten() {
    let startY = null;
    griff.addEventListener('pointerdown', (ev) => {
      startY = ev.clientY;
      griff.setPointerCapture(ev.pointerId);
    });
    griff.addEventListener('pointerup', (ev) => {
      if (startY === null) return;
      const dy = ev.clientY - startY;
      startY = null;
      if (Math.abs(dy) > 25) leisteOeffnen(dy < 0); else leisteUmschalten();
    });
    griff.addEventListener('pointercancel', () => { startY = null; });
    // Tastatur (Enter/Leertaste) auf dem Griff
    griff.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        leisteUmschalten();
      }
    });
    // Antippen des Wortes oben in der Leiste klappt sie ebenfalls auf und zu
    tafel.addEventListener('click', (ev) => {
      if (ev.target.closest('.tafel-wort, .tafel-kategorie')) leisteUmschalten();
    });
  }

  // ---------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------
  // Alle Linien einfärben, auch nach einem Wechsel zwischen hellem und dunklem Modus
  function linienNeuFaerben() {
    for (const l of linien.values()) linieFaerben(l.el, wert(l.a, l.b));
    for (const el of legende.querySelectorAll('line')) linieFaerben(el, Number(el.dataset.wert));
  }

  function start() {
    if (!window.EMOTIONEN_DATEN) {
      tafel.innerHTML = '<div class="tafel-leer"><h2>Keine Daten · No data</h2><p>data.js fehlt / is missing: <code>npm run build</code></p></div>';
      return;
    }
    datenEinlesen(window.EMOTIONEN_DATEN);
    merkliste = merkliste.map((w) => (woerter.has(w) ? w : aehnlichesWort(w)?.wort ?? w));
    masseLesen();
    linienNeuFaerben();
    synchronisieren();

    document.getElementById('zuruecksetzen').addEventListener('click', zuruecksetzen);
    document.getElementById('zufall').addEventListener('click', zufallswort);
    tafel.addEventListener('click', (ev) => {
      const zeile = ev.target.closest('li[data-wort], .krume');
      if (zeile) springeZu(woerter.get(zeile.dataset.wort));
      const aktion = ev.target.closest('[data-aktion]')?.dataset.aktion;
      if (aktion === 'zufall') zufallswort();
      if (aktion === 'kopieren') kopieren(tafelWort.wort);
      if (aktion === 'teilen') teilen(tafelWort);
      if (aktion === 'merken') merkenUmschalten(tafelWort);
      if (aktion === 'loesen') festhalten(gehalten);
    });
    sucheEinrichten();
    leisteEinrichten();
    merklisteEinrichten();
    window.addEventListener('hashchange', adresseLesen);
    dunkelAbfrage.addEventListener('change', linienNeuFaerben);
    if (location.hash) adresseLesen();
    buehne.addEventListener('pointermove', (ev) => {
      if (!ev.target.closest('.knoten')) zeigerFrei();
    });
    buehne.addEventListener('pointerleave', zeigerFrei);
    document.addEventListener('keydown', (ev) => {
      const imFeld = ev.target.closest('input');
      if (ev.key === 'Escape' && !imFeld) zuruecksetzen();
      if (imFeld || ev.metaKey || ev.ctrlKey) return;
      // Taste / springt ins Suchfeld (auf manchen Tastaturen nur mit Alt zu tippen)
      if (ev.key === '/') {
        ev.preventDefault();
        sucheFeld.focus();
      }
      if (ev.altKey) return;
      // Pfeile wandern zum nächsten Wort in dieser Richtung
      const imNetz = ev.target === document.body || ev.target.closest('.knoten');
      if (imNetz && PFEILE[ev.key]) {
        ev.preventDefault();
        pfeilWandern(...PFEILE[ev.key]);
      }
      if (imNetz && ev.key === 'Backspace') {
        ev.preventDefault();
        const e = fokussiertesWort() || gehalten;
        if (e?.eltern) knoten.get(e.eltern.wort)?.el.focus();
      }
      const taste = ev.key.toLowerCase();
      if (taste === 'm') {
        const e = fokussiertesWort() || tafelWort;
        if (e) merkenUmschalten(e);
      }
      if (taste === t('taste_zufall')) zufallswort();
    });
    // Merken, ob mit Finger oder Maus bedient wird (manche Geräte können beides)
    document.addEventListener('pointerdown', (ev) => { beruehrung = ev.pointerType === 'touch'; }, true);
    window.addEventListener('resize', () => {
      masseLesen();
      if (!klein) leisteOeffnen(false);
      // Handy und PC haben verschiedene Schriftgrößen: Wörter neu ausmessen
      for (const k of knoten.values()) { k.w = k.el.offsetWidth; k.h = k.el.offsetHeight; }
      synchronisieren(); // Handy und PC zeigen unterschiedlich viele Wörter
      // Fächer mit den neuen Maßen neu ausrichten
      for (const e of pfad) winkelVerteilen(e);
      anstossen(0.6);
    });
  }

  start();
})();
