# Schichtbuch

Stunden- und Verdiensttracker für Schichtarbeit mit Übersicht der Wunschliste. Web-App (PWA) mit Login;
die Daten liegen in einer Postgres-Datenbank bei Supabase und sind von jedem Gerät aus abrufbar.

## Aufbau

| Datei | Aufgabe |
|---|---|
| `index.html` | Oberfläche (Log, Erfassen, Wunsch, Jahre, Einstellungen, Login) |
| `js/config.js` | Projekt-URL und Publishable Key (einzige Datei, die du anpassen musst) |
| `js/domain.js` | Reine Fachlogik: Dauer, Brutto, Periodensummen, Validierung, Überschneidung, CSV |
| `js/aufgebot.js` | Parser für den kopierten Text der Portalseite „Aufgebote“ |
| `js/portal.js` | Aufgebote, die der Abgleich-Dienst automatisch nach Supabase schreibt (View `mis_v_open_assignment`) |
| `js/wishlist.js` | Mit Ja gemeldete Einträge der Wunschliste, gruppiert pro Job (View `mis_v_wish_yes`) |
| `js/pdf.js` | PDF-Berichte für Lohnperiode und Jahresübersicht |
| `js/repository.js` | Lokaler Cache, Outbox und Synchronisation mit Supabase |
| `js/app.js` | Rendering, Formulare, Login, Sync-Steuerung |
| `vendor/supabase.js` | supabase-js 2.117.3 (lokal eingebunden, kein CDN nötig) |
| `vendor/jspdf*.js` | jsPDF 2.5.2 und jsPDF-AutoTable 3.8.4 für den PDF-Export |
| `sw.js`, `manifest.json`, `icon-*.png` | Installierbarkeit und Offline-Start |
| `supabase/schema.sql` | Tabellen, Row Level Security, Keepalive-Funktion |
| `.github/workflows/keepalive.yml` | Täglicher Ping gegen die Pausierung des Gratis-Projekts |
| `tests/*.test.js` | Unit-Tests (`node --test tests/*.test.js`) |

## Einrichtung

### 1. Supabase-Projekt anlegen
1. Auf supabase.com ein Konto und ein neues Projekt anlegen, Region **Central EU (Frankfurt)** oder **Zürich**, falls angeboten.
2. **SQL Editor → New query**: Inhalt von `supabase/schema.sql` einfügen und ausführen.
3. **Authentication → Users → Add user → Create new user**: deine E-Mail und ein starkes Passwort eintragen, „Auto Confirm User“ aktivieren.
4. **Authentication → Sign In / Providers**: „Allow new users to sign up“ **ausschalten**. Damit kann sich niemand sonst ein Konto anlegen.

### 2. App konfigurieren
Im Dashboard unter **Project Settings → API Keys** den **Publishable key** (`sb_publishable_…`) kopieren,
die Projekt-URL (`https://<ref>.supabase.co`) steht unter **Project Settings → Data API**.
Beide Werte in `js/config.js` eintragen.

Der Publishable Key darf öffentlich im Repository stehen. Niemals den **Secret Key** eintragen.

### 3. Auf GitHub Pages veröffentlichen
Alle Dateien und Ordner (inklusive `.github`) in das Wurzelverzeichnis des Repositorys hochladen.
**Settings → Pages → Deploy from a branch → main / (root)**.

Wenn du dasselbe Repository wie bei der alten Version verwendest, bleibt die Adresse gleich. Dann übernimmt
die App die auf dem jeweiligen Gerät noch vorhandenen Schichten der alten Version beim ersten Login automatisch.

### 4. Alte Daten übernehmen
- Automatisch: siehe oben (gleiche Adresse, Daten noch im Browser vorhanden).
- Von Hand: **Einstellungen → Backup importieren** und die alte `schichtbuch_backup_*.json` wählen.
  Der Import überspringt vorhandene Schichten (gleiche ID oder gleiches Datum + Beginn + Ende) und kann gefahrlos wiederholt werden.

### 5. Auf dem Handy installieren
Adresse in Chrome öffnen → Menü → **App installieren**, dann anmelden.

## Verhalten

- **Quelle der Wahrheit** ist die Datenbank. Der Browser hält nur eine Kopie und eine Liste noch nicht gesendeter Änderungen.
- **Browserdaten gelöscht:** neu anmelden, der Stand wird vollständig geladen. Verloren gehen höchstens Änderungen, die noch nicht gesendet waren (Anzeige „n offen“).
- **Offline:** Erfassen und Bearbeiten funktionieren, gesendet wird beim nächsten Verbindungsaufbau. Die Anmeldung selbst braucht Internet.
- **Mehrere Geräte:** Bei gleichzeitiger Bearbeitung derselben Schicht gewinnt die zuletzt gesendete Version.
- **Geleistet / geplant:** Eine Schicht gilt erst als geleistet, wenn ihr Dienstende erreicht ist; bei Nachtschichten (Ende vor Beginn) ist das am Folgetag. Laufende und künftige Dienste sind geplant. Die Anzeige aktualisiert sich jede Minute.
- **Lohnperiode:** In den Einstellungen festgelegt. „Lohnperiode beginnt am“ 1 = Kalendermonat; bei z. B. 11 läuft die Periode vom 11. bis zum 10. des Folgemonats. Log und Jahre rechnen pro Periode.
- **Auszahlung:** Angezeigt wird der erste Auszahltag am oder nach dem Periodenende (0 = ausblenden). Das ist eine Berechnung, keine Angabe des Arbeitgebers.
- **Geplanter Verdienst:** Im Log je Lohnperiode unter „Geplant“ (noch nicht geleistete Schichten); mit ‹ › durch die kommenden Perioden blättern.

## Aufgebote vom Portal (automatisch)

Läuft der separate Abgleich-Dienst (privates Repository), zeigt **Erfassen → Aufgebote vom Portal** die offenen
Aufgebote mit Zeitpunkt des letzten Portal-Abgleichs. Übernommen wird mit denselben Regeln wie beim Einfügen:
Schichtart und Satz aus den Einstellungen, RESERVE nie, bereits erfasste (zeitliche Überschneidung am selben Tag) gelten als „bereits erfasst“.
Mehrfaches Übernehmen erzeugt keine Duplikate.

**Löschanfragen:** Wird ein Aufgebot im Portal storniert oder fehlt es im Abzug, sendet der Abgleich-Dienst keine Absage selbst,
sondern legt eine Löschanfrage an (View `mis_v_open_request`). Sie erscheint hier mit **Löschen** und **Behalten**:

- **Löschen** entfernt die passende Schicht (gleiche Zeit und Auftragsname am Anfang der Notiz) und gibt die Kalender-Absage frei; der Dienst verschickt sie beim nächsten Lauf.
- **Behalten** lässt Schicht und Kalendertermin stehen; für denselben Termin kommt keine neue Anfrage.

Ohne die Migration `20261211000000_mis_wish_yes_and_requests.sql` gilt die alte Anzeige: stornierte Aufgebote erscheinen als
**storniert (Schicht prüfen)**, gelöscht wird nichts.

Der Bereich erscheint nur, wenn die View existiert und dein Konto in `mis_reader` freigeschaltet ist; sonst bleibt alles wie bisher.

## Wunschliste (automatisch)

Der Tab **Wunsch** zeigt die Angebote, die du in der Wunschliste des Portals mit **Ja** markiert hast, ab heute.
Mehrere Ja-Staffeln am selben Tag und Ort werden zu einem Job zusammengefasst (Zeitfenster vom frühesten Beginn bis zum spätesten Ende).
Zugeordnet wird über Datum und Adresse, weil Wunschliste und Aufgebote im Portal unterschiedliche IDs verwenden und der Auftragsname je Tag wechselt.

| Status | Bedeutung |
|---|---|
| Ja · offen | Antwortfrist läuft, noch kein Aufgebot |
| Frist vorbei | Antwortfrist abgelaufen, noch kein Aufgebot. Kann trotzdem noch zum Aufgebot werden |
| aufgeboten / Reserve | Für denselben Tag und Ort liegt ein Aufgebot vor |
| storniert | Das zugehörige Aufgebot wurde storniert |

„Noch offen“ zeigt nur Jobs ohne Aufgebot, „Alle“ zusätzlich die entschiedenen. „im Schichtbuch erfasst“ heisst: Es gibt eine Schicht, die sich zeitlich überschneidet.
Überschneidungen zwischen Delta-Terminen (Ja gegen Ja oder Ja gegen Aufgebot) sind gewollt und werden nicht als Konflikt markiert.

Voraussetzung ist die View `mis_v_wish_yes` aus dem Abgleich-Dienst mit den Spalten
`offer_id, job_date, auftrag, ort, staffel, funktion, start_hhmm, end_hhmm, answer_due, answered_at, assignment_status, is_reserve, portal_seen_at`
(Details im Kopf von `js/wishlist.js`). Fehlt sie oder ist dein Konto nicht freigeschaltet, zeigt der Tab einen Hinweis.

## Aufgebot aus dem Portal übernehmen (manuell)

**Erfassen → Aufgebot aus dem Portal einfügen**: Im DELTA-Portal die Seite „Aufgebote“ öffnen, alles markieren
(Strg+A bzw. lang tippen → Alles auswählen), kopieren und einfügen. „Prüfen“ zeigt jede Zeile mit Status:

- **neu**: wird übernommen (Einsatzzeit „von … bis ca …“, Schichtart und Satz aus den Einstellungen, Auftrag, Ort, Staffelung und Ankunftszeit in der Notiz)
- **vorhanden**: am selben Tag gibt es bereits eine Schicht, die sich zeitlich überschneidet
- **Reserve**: Einträge mit RESERVE werden nie übernommen
- **ohne Zeit / Schichtart?**: keine Einsatzzeit gefunden bzw. Schichtart nicht in den Einstellungen

Der Import kann beliebig oft wiederholt werden; bereits übernommene Einsätze erscheinen dann als „vorhanden“.
Der eingefügte Text wird nicht gespeichert.

## Jahresübersicht und PDF

- **Jahre:** Summe über alle Jahre und je Jahr, aufgeteilt nach Lohnperioden. Gross angezeigt wird der geleistete Betrag; noch offene Schichten sind separat ausgewiesen.
- **Zuordnung:** „nach Einsatzdatum“ zählt eine Schicht zum Jahr, in dem sie stattfand. „nach Auszahlung“ zählt sie zum Jahr ihres Auszahldatums, so wie es auf dem Lohnausweis erscheint (zum Beispiel wird ein Einsatz im Dezember mit Auszahlung im Januar dem neuen Jahr zugerechnet). Die Wahl wird gespeichert.
- **PDF:** „Als PDF“ im Log (angezeigte Lohnperiode mit allen Schichten) und unter Jahre (alle Jahre mit Perioden). Am Computer öffnet sich das PDF in einem neuen Tab, auf dem Handy wird es heruntergeladen und lässt sich über die Download-Meldung öffnen.

## Brutto/Netto und Beträge verbergen

- **Brutto / Netto:** Umschalter oben in der App. Netto rechnet: Brutto (Stunden × Satz) plus Zuschläge, davon die Abzüge in Prozent. Die Sätze stehen unter **Einstellungen → Lohnabzüge**; voreingestellt sind AHV/IV/EO 5.3 % und ALV 1.1 % (Arbeitnehmeranteile 2026). Zuschläge wie die Ferienentschädigung sowie NBU, Pensionskasse oder Quellensteuer nach der eigenen Lohnabrechnung ergänzen. Das Ergebnis ist eine Schätzung, keine Lohnabrechnung.
- **Auge-Symbol:** verbirgt alle Frankenbeträge als „CHF ***“, auch Stundensätze und PDFs. Stunden und Daten bleiben sichtbar.
- Beide Schalter gelten pro Gerät und bleiben nach dem Neuladen erhalten.

## Betriebshinweise

- **Pausierung:** Supabase pausiert Gratis-Projekte bei zu wenig Datenbankaktivität über 7 Tage. Regelmässige Nutzung oder der
  Keepalive-Workflow verhindern das; garantiert ist es nicht. Ein pausiertes Projekt lässt sich im Dashboard wieder starten, die Daten bleiben erhalten.
- **Backups:** Der Gratis-Plan enthält keine automatischen Datenbank-Backups. Gelegentlich **Backup (.json)** exportieren.
- **Updates der App:** Geänderte Dateien ins Repository hochladen. Der Service Worker lädt bei bestehender Verbindung immer die aktuelle Version.
