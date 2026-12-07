# AI Ops – Triple Wheel Prüfung

Ein schlankes, browserbasiertes Werkzeug für die mündliche Abschlussprüfung im Modul **AI Ops**.
Drei verbundene Räder bestimmen

1. **Präsentation** – wer präsentiert,
2. **Thema** – welcher Themenbereich präsentiert wird,
3. **Frage** – wer anschliessend eine fachliche Frage stellt.

Alle bleiben an beiden Präsentationstagen aufmerksam: Jede anwesende Person kann bis zur letzten
Präsentation für die Frage gezogen werden, auch nach der eigenen Präsentation.

- HTML, CSS und Vanilla JavaScript – **kein Framework, kein Build-Prozess, keine Abhängigkeiten**
- **Kein Backend, keine Datenbank, keine Cookies, kein LocalStorage** – der Prüfungszustand liegt nur im Arbeitsspeicher
- Manueller **JSON-Export/-Import** zur Fortsetzung am nächsten Tag, **CSV-Export** für Excel
- Optimiert für Beamer bzw. 16:9-Bildschirme, deutsche Benutzeroberfläche

```
index.html   Markup (Setup, Prüfungsansicht, Dialog)
style.css    Gestaltung (Swiss Graphic Design, dezente Mechanik)
app.js       Logik, SVG-Räder, Animation, Sessions
render.yaml  optionales Render-Blueprint inkl. strikter Security Headers
tests/       Unit-Tests der Auswahllogik (node --test, ohne Abhängigkeiten)
```

---

## Lokal verwenden

Keine Installation nötig: `index.html` in einem aktuellen Browser öffnen (Chrome, Edge, Firefox, Safari).
Ein Doppelklick auf die Datei genügt, da die App keine Module lädt und keine Netzwerkanfragen stellt.

Alternativ über HTTP:

```bash
python3 -m http.server 8000
```

Dann <http://localhost:8000> öffnen.

---

## Ablauf einer Prüfung

### 1 · Setup
1. Liste der Studierenden einfügen, **ein Name pro Zeile** (Copy-and-paste aus Excel oder Moodle funktioniert).
   Leere Zeilen und überzählige Leerzeichen werden entfernt. Doppelte Namen werden erkannt; *Neue Prüfung starten*
   bleibt gesperrt, bis sie bereinigt sind (*Duplikate entfernen* oder eine Initiale ergänzen, falls zwei Personen gleich heissen).
2. Personen abwählen, die an **Tag 1 abwesend** sind.
3. Optional Themen, Anzahl Präsentationstage (Standard 2) und Modus anpassen.
4. **Neue Prüfung starten** – oder **Session laden**, um eine gespeicherte Prüfung fortzusetzen.

### 2 · Geführter Modus (Standard) – der zentrale Button führt durch jede Runde

| Schritt | Zentraler Button | Ablauf |
|---|---|---|
| 01 | **PRÄSENTATION & THEMA DREHEN** | Die Räder «Präsentation» und «Thema» drehen sich. Die gezogene Person präsentiert die eigene Umsetzung zum Thema, alle anderen hören zu und bereiten eine Frage vor. |
| 02 | **FRAGE DREHEN** | Erst nach der Präsentation: Das Rad «Frage» dreht sich (präsentierende Person ausgeschlossen). Danach folgt das Fachgespräch. |
| 03 | **RUNDE ABSCHLIESSEN** | Die Runde wird registriert, die Statistiken werden aktualisiert, die nächste Runde ist bereit. |

**Radnaben:** Die Präsentation ist nach der Ziehung **gesperrt**. **Thema** und **Frage** lassen sich jederzeit
über ihre Radnabe **nochmals drehen** (wird als erneute Drehung in der Historie festgehalten). Der zentrale
Button bleibt dabei unverändert, *Runde abschliessen* ist also weiterhin möglich.

Weitere Korrekturen unter *Übersicht → Steuerung*: Präsentation neu drehen, *Präsentierende Person abwesend → neu drehen*,
offene Runde verwerfen, letzte Runde rückgängig machen.

### 3 · Freier Modus
In den *Einstellungen* wählbar. **ALLE DREHEN** dreht alle nicht gesperrten Räder; jede Radnabe dreht ihr eigenes Rad.
Ergebnisse lassen sich **sperren**, entsperren und neu ziehen. Die Frage kann erst gezogen werden, wenn eine
Präsentation feststeht – präsentierende und fragende Person sind so nie identisch. Runden werden mit
*Runde abschliessen* registriert und in der Historie als *freier Modus* (inkl. erneuter Drehungen) markiert.

### 4 · Tag beenden / Tag 2
*Übersicht → Steuerung → Tag beenden* (oder der zentrale Button, sobald alle Anwesenden präsentiert haben)
zeigt eine Tageszusammenfassung und fordert zum **Speichern der Session** auf.

An Tag 2: App öffnen → **Session laden** → *Tag 2 starten* → Anwesenheit bestätigen.
Präsentationsstatus, Fragenanzahl und Themenverteilung werden über alle Tage kumuliert.

> ⚠️ **Es wird nichts automatisch gespeichert.** Regelmässig **Speichern** (oder Ctrl/Cmd + S). Die Anzeige
> *Nicht gespeichert · n Runden* zeigt, was verloren ginge. Beim Neuladen oder Schliessen des Tabs warnt der
> Browser bei ungespeicherten Änderungen – das ist jedoch nicht auf allen Geräten zuverlässig (z. B. iOS).

### Tastenkürzel
`Leertaste` zentraler Button · `O` Übersicht · `F` Vollbild · `M` Ton an/aus · `Ctrl/Cmd + S` Session speichern

---

## Faire Auswahl – wie die Räder entscheiden

Gezogen wird mit `crypto.getRandomValues()`. **Die Grösse jedes Segments entspricht exakt seiner Auswahlwahrscheinlichkeit**;
nicht auswählbare Optionen erscheinen nicht auf dem Rad. Zuerst wird das Ergebnis gezogen, dann dreht sich das Rad so,
dass genau dieses Segment unter dem Zeiger stehen bleibt. Nach jeder Drehung prüft die App, dass das Segment unter dem
Zeiger dem gezogenen Ergebnis entspricht, andernfalls wird die Ziehung verworfen.

| Rad | Regel |
|---|---|
| **Präsentation** | Gleichverteilt unter den anwesenden Personen, die noch nicht präsentiert haben (ohne Zurücklegen). Alle präsentieren genau einmal. |
| **Thema** | Ausgeglichene Zyklen: gleichverteilt unter den bisher am seltensten gezogenen Themen. Jedes Thema kommt einmal dran, bevor sich eines wiederholt; zu Beginn eines neuen Zyklus wird das zuletzt gezogene Thema übersprungen, damit nie dasselbe Thema zweimal hintereinander folgt. |
| **Frage** | Gewichtet unter allen Anwesenden ausser der präsentierenden Person: |

```
Gewicht = 1 / Faktor^(bisher gestellte Fragen)  ×  (Bonus, falls bereits präsentiert)
```

Standard: *Gewichtungsfaktor Fragen* **2.0**, *Präsentationsbonus* **1.5** – beides in den Einstellungen anpassbar
(Faktor 1–4, Bonus 1–3). Jede anwesende, nicht präsentierende Person hat immer ein Gewicht grösser als null;
niemand wird aufgrund der bisherigen Beteiligung ausgeschlossen.

Abwesende sind für den betreffenden Tag von beiden Personen-Rädern ausgeschlossen.
Statistiken werden erst bei **Runde abschliessen** aktualisiert; während einer Drehung sind weitere Ziehungen gesperrt.

---

## Dateien

**Session (JSON)** – vollständiger Zustand: Schema-Version, Exportzeitpunkt, Studierende mit IDs, Anwesenheit pro Tag,
Rundenhistorie (Präsentation, Thema, Frage, Tag, Modus, erneute Drehungen), aktueller Tag, offene Runde und Einstellungen.
Ein lesbarer `derived`-Block dient nur zur Information; beim Import wird er ignoriert und alle Statistiken werden aus der
Historie neu berechnet. Importierte Dateien werden streng validiert – ungültige Dateien werden abgelehnt, ohne den
aktuellen Stand zu verändern.

**Statistik (CSV)** – UTF-8 mit BOM, Semikolon als Trennzeichen (öffnet direkt in Excel mit Schweizer/deutscher
Ländereinstellung): Name, Anwesenheit pro Tag, Präsentationsstatus, Tag/Runde/Thema der Präsentation,
Fragen pro Tag und total.

> Session- und CSV-Dateien enthalten Personendaten. `.gitignore` schliesst `*.json` und `*.csv` vom Repository aus –
> echte Listen nie committen.

---

## Gestaltung

Die Oberfläche folgt dem FHNW-Styleguide (Bootstrap V5.3.1, Referenz unter `docs/fhnw-bootstrap-v5/`):
Schwarz, FHNW-Gelb `#FDE703` und die warmen Grautöne, eckige Formen, Schrift Inter, Buttons schwarz → gelb beim Hover,
Tabs mit gelber Unterstreichung, Überschriften mit gelbem bzw. grauem Strich. Bootstrap selbst, jQuery und die
CDN-Ressourcen der Vorlage werden **nicht** eingebunden. Nur die Design-Tokens sind in `style.css` übernommen, damit die
App ohne externe Abhängigkeiten und mit strikter CSP läuft. Inter liegt lokal unter `fonts/` (SIL Open Font License,
`fonts/OFL.txt`).

Die Farben der drei Räder (Blau/Ocker/Grün) bleiben bewusst eigenständig, damit sie auf dem Beamer klar
unterscheidbar sind. Die Farbe des Rahmens ist die CSS-Variable `--frame` in `style.css` (z. B. `#C4412E` für den
ursprünglichen roten Rahmen).

## Datenschutz

Alle Daten werden ausschliesslich im Browser-Tab verarbeitet. Die App lädt keine externen Schriften, Skripte oder
Tracker und überträgt nichts. Mit `render.yaml` ausgeliefert, verhindert der Header
`Content-Security-Policy: connect-src 'none'` Netzwerkanfragen der Seite auch technisch.

---

## Deployment auf Render (kostenlose Static Site)

1. Diesen Ordner in ein GitHub-Repository pushen (`index.html` im Wurzelverzeichnis).
2. Auf <https://dashboard.render.com> eine der beiden Varianten wählen:
   - **New → Blueprint** und das Repository auswählen – `render.yaml` richtet alles inkl. Security Headers ein.
   - Oder **New → Static Site** und das Repository auswählen, mit:
     - **Build Command:** *(leer lassen oder `echo ok`)*
     - **Publish Directory:** `.`
3. Jeder Push auf den Standard-Branch löst automatisch ein neues Deployment aus.

Weder Backend noch Umgebungsvariablen oder Build-Werkzeuge sind nötig.

---

## Entwicklung & Tests

Die Auswahllogik in `app.js` (`Logic`) besteht aus reinen Funktionen ohne DOM-Zugriff und wird mit dem in Node
eingebauten Test-Runner geprüft (Node ≥ 18, keine Pakete):

```bash
node --test tests/logic.test.js
```

Abgedeckt sind u. a. Parsing und Duplikate, die Gewichtungsformel, die Segmentgeometrie (das gezogene Segment
landet in 20'000 Zufallsfällen immer unter dem Zeiger), eine Monte-Carlo-Prüfung der Häufigkeiten, «jede Person
präsentiert genau einmal», die Themenbalance, die Phasen-State-Machine, Anwesenheit, Undo, mehrere Tage,
JSON-Export/-Import inkl. Validierung sowie das CSV-Escaping.
