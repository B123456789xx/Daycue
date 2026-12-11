# Änderungen (dritte Runde, 12.12.2026)

## Neu
- **Vorab-Abruf per GitHub Actions:** `.github/workflows/pages.yml` und `scripts/fetch-feeds.mjs` holen alle 2 Stunden die Videos
  aller Stammkanäle samt Länge und Aufrufen und veröffentlichen sie als `feeds.json`. Die App lädt dadurch in etwa einer Sekunde,
  auf jedem Gerät gleich, ohne Cloudflare und ohne öffentliche Proxys. Die Längen kommen mit einer Abfrage pro Kanal (Test: alle
  52 Kanäle in 12 Sekunden, 737 von 741 Längen). Die Proxys bleiben als Ausweichweg.
- **Einmalig nötig:** Settings → Pages → Source auf „GitHub Actions“ stellen (siehe README → Veröffentlichen).
- **Neue Stammkanäle für alle Geräte:** Ein in `selection.js` ergänzter Kanal erscheint beim nächsten Öffnen überall; entfernte
  Kanäle bleiben entfernt. Kanäle außerhalb des Vorab-Abrufs sind in den Einstellungen markiert.

## DayCue-Player
- **Nichts führt mehr zu YouTube oder Werbetreibenden:** Der YouTube-Rahmen nimmt keinen einzigen Klick, keine Berührung und
  keinen Tastatur-Fokus mehr an; alles landet bei DayCue. Zusätzlich darf er weder Fenster öffnen noch die Seite umleiten.
  Titel, Kanallogo und „Weitere Videos“, die YouTube nach Start, Pause oder Befehlen kurz einblendet, werden abgedeckt;
  Pause und Videoende verdeckt ein eigener Schirm mit rundem Play-Knopf.
- **Startet direkt:** Nach der Wahl springt die Seite zum Player und das Video läuft. Blockiert der Browser den Autostart,
  erscheint ein DayCue-Startknopf.
- **Neue Bedienung:** Lautstärkeregler (am Handy über die Gerätetasten), Untertitel an/aus (Taste „UT“, Sprache im ⚙-Menü),
  Qualität 360p bis 1080p, Tempo 0,75× bis 2×, Knöpfe 5 s zurück/vor, Tastatur (Leertaste, ←/→ 5 s, ↑/↓ Lautstärke, M, C, F). Alles wird gemerkt.
- **Werbung im Video überspringen:** Sponsor-Abschnitte, Eigenwerbung und Abo-Aufrufe werden automatisch übersprungen
  (Daten der Community-Datenbank SponsorBlock, gelb auf der Zeitleiste). Im ⚙-Menü umstellbar auf „Nur Knopf zeigen“.
  SponsorBlock erfährt dabei nicht, welches Video läuft (nur ein Hash-Anfang wird abgefragt).
- **YouTube-Werbespots vor dem Video:** Startet dein Video nach 4 Sekunden nicht, weil YouTube Werbung zeigt, erscheint oben
  rechts „Werbung? Überspringen-Knopf freigeben“. Dann kannst du YouTubes „Überspringen“ drücken. Links der Werbung öffnen
  trotzdem nichts (der Rahmen darf keine Fenster öffnen). Sobald dein Video läuft, ist die Klicksperre automatisch wieder an.
  Ungetestet mit echter Werbung: In allen Tests über youtube-nocookie kam keine.

## Korrigiert
- **Doppeltes Kontingent lag auf Freitag statt Samstag** (die Liste beginnt mit Sonntag). Die unveränderte Standardeinstellung
  wird automatisch auf Samstag umgestellt; eigene Werte bleiben.
- **Helles Farbschema blitzte beim Öffnen kurz dunkel auf.** Wird jetzt vor dem ersten Zeichnen gesetzt.
- **Cloudflare-Worker** speichert YouTube-Fehlerseiten nicht mehr 5 Minuten zwischen. Wirkt erst, wenn du den Code in
  `cloudflare-worker.js` bei Cloudflare neu einfügst und auf Deploy klickst.
- `sw.js`: Cache-Version erhöht.
